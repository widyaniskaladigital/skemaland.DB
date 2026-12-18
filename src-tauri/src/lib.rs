mod db_bridge;

use db_bridge::{
    ai_assist_native, built_in_rust_drivers, connect_and_save, drop_server_database,
    execute_server_query, introspect_connection, save_uploaded_sqlite, AppDbState,
    DbConnectionInput,
};
use serde_json::{json, Value};
use tauri::{Manager, State};

#[tauri::command]
async fn drivers_list() -> Result<Value, String> {
    Ok(json!({ "drivers": built_in_rust_drivers() }))
}

#[tauri::command]
async fn drivers_install(_driver_id: String) -> Result<Value, String> {
    let drivers = built_in_rust_drivers();
    Ok(json!({ "driver": drivers[0], "drivers": drivers }))
}

#[tauri::command]
async fn drivers_uninstall(_driver_id: String) -> Result<Value, String> {
    let drivers = built_in_rust_drivers();
    Ok(json!({ "driver": drivers[0], "drivers": drivers }))
}

#[tauri::command]
async fn db_list_connections(state: State<'_, AppDbState>) -> Result<Value, String> {
    let guard = state.connections.lock().map_err(|e| e.to_string())?;
    let list: Vec<_> = guard.values().map(|v| v.summary.clone()).collect();
    Ok(json!({ "connections": list }))
}

#[tauri::command]
async fn db_connect(
    state: State<'_, AppDbState>,
    input: DbConnectionInput,
) -> Result<Value, String> {
    let (connection, project) = connect_and_save(&state, input).await?;
    Ok(json!({ "connection": connection, "project": project }))
}

#[tauri::command]
async fn db_upload_sqlite(
    state: State<'_, AppDbState>,
    name: Option<String>,
    file_name: String,
    base64: String,
) -> Result<Value, String> {
    let file_path = save_uploaded_sqlite(&state, &file_name, &base64)?;
    let input = DbConnectionInput {
        id: None,
        name: name.unwrap_or_else(|| file_name.clone()),
        engine: "sqlite".to_string(),
        connection_string: None,
        host: None,
        port: None,
        database: Some(file_name),
        username: None,
        password: None,
        ssl: None,
        file_path: Some(file_path),
    };
    let (connection, project) = connect_and_save(&state, input).await?;
    Ok(json!({ "connection": connection, "project": project }))
}

#[tauri::command]
async fn db_list_databases(
    state: State<'_, AppDbState>,
    connection_id: String,
) -> Result<Value, String> {
    let guard = state.connections.lock().map_err(|e| e.to_string())?;
    let stored = guard
        .get(&connection_id)
        .ok_or_else(|| "Koneksi tidak ditemukan.".to_string())?;
    Ok(json!({ "databases": stored.summary.databases }))
}

#[tauri::command]
async fn db_introspect(
    state: State<'_, AppDbState>,
    connection_id: String,
    database: Option<String>,
) -> Result<Value, String> {
    let project = introspect_connection(&state, &connection_id, database.as_deref()).await?;
    Ok(json!({ "project": project }))
}

#[tauri::command]
async fn db_query(
    state: State<'_, AppDbState>,
    connection_id: String,
    database: Option<String>,
    query: String,
) -> Result<Value, String> {
    let result = execute_server_query(&state, &connection_id, &query, database.as_deref()).await?;
    Ok(json!({ "result": result }))
}

#[tauri::command]
async fn db_delete_connection(
    state: State<'_, AppDbState>,
    connection_id: String,
) -> Result<Value, String> {
    let mut guard = state.connections.lock().map_err(|e| e.to_string())?;
    let removed = guard.remove(&connection_id).is_some();
    Ok(json!({ "removed": removed }))
}

#[tauri::command]
async fn db_drop_database(
    state: State<'_, AppDbState>,
    connection_id: String,
    database_name: String,
) -> Result<Value, String> {
    drop_server_database(&state, &connection_id, &database_name).await
}

#[tauri::command]
async fn db_mutate_sql(
    state: State<'_, AppDbState>,
    connection_id: String,
    database: Option<String>,
    payload: Value,
) -> Result<Value, String> {
    let action = payload["action"].as_str().unwrap_or("");
    if action == "dropTable" {
        if let Some(tbl) = payload["tableName"].as_str() {
            let q = format!("DROP TABLE IF EXISTS \"{}\";", tbl.replace('"', "\"\""));
            let _ = execute_server_query(&state, &connection_id, &q, database.as_deref()).await?;
        }
    }
    let project = introspect_connection(&state, &connection_id, database.as_deref()).await?;
    Ok(json!({ "message": "Skema SQL native berhasil diperbarui.", "project": project }))
}

#[tauri::command]
async fn db_mutate_nosql(
    state: State<'_, AppDbState>,
    connection_id: String,
    database: Option<String>,
    _payload: Value,
) -> Result<Value, String> {
    let project = introspect_connection(&state, &connection_id, database.as_deref()).await?;
    Ok(json!({ "message": "Koleksi NoSQL native berhasil diperbarui.", "project": project }))
}

#[tauri::command]
async fn db_mutate_script(
    state: State<'_, AppDbState>,
    connection_id: String,
    database: Option<String>,
    payload: Value,
) -> Result<Value, String> {
    let key = format!("{}::{}", connection_id, database.as_deref().unwrap_or("default"));
    if let Ok(mut guard) = state.scripts.lock() {
        let entry = guard.entry(key).or_default();
        if payload["action"].as_str() == Some("saveScript") {
            entry.push(payload["script"].clone());
        }
    }
    let project = introspect_connection(&state, &connection_id, database.as_deref()).await?;
    Ok(json!({ "message": "Skrip objek native berhasil disimpan.", "project": project }))
}

#[tauri::command]
async fn ai_assist(request: Value) -> Result<Value, String> {
    ai_assist_native(request).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("skemalens"));
            app.manage(AppDbState::new(data_dir));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            drivers_list,
            drivers_install,
            drivers_uninstall,
            db_list_connections,
            db_connect,
            db_upload_sqlite,
            db_list_databases,
            db_introspect,
            db_query,
            db_delete_connection,
            db_drop_database,
            db_mutate_sql,
            db_mutate_nosql,
            db_mutate_script,
            ai_assist
        ])
        .run(tauri::generate_context!())
        .expect("error while running SkemaLens Tauri application");
}
