use base64::{engine::general_purpose::STANDARD as BASE64_STD, Engine as _};
use mongodb::{bson, Client as MongoClient};
use reqwest::Client as HttpClient;
use rusqlite::{types::ValueRef, Connection as SqliteConn};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::{Column as SqlxColumn, MySqlPool, PgPool, Row as SqlxRow, TypeInfo};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Instant,
};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbConnectionInput {
    pub id: Option<String>,
    pub name: String,
    pub engine: String,
    pub connection_string: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: Option<String>,
    pub username: Option<String>,
    pub password: Option<String>,
    pub ssl: Option<bool>,
    pub file_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbConnectionSummary {
    pub id: String,
    pub name: String,
    pub engine: String,
    pub mode: String,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: Option<String>,
    pub databases: Vec<String>,
    pub ssl: Option<bool>,
    pub connected: bool,
    pub last_checked_at: String,
    pub is_local_sqlite: bool,
}

#[derive(Debug, Clone)]
pub struct StoredConnection {
    pub input: DbConnectionInput,
    pub summary: DbConnectionSummary,
}

pub struct AppDbState {
    pub data_dir: PathBuf,
    pub connections: Mutex<HashMap<String, StoredConnection>>,
    pub scripts: Mutex<HashMap<String, Vec<Value>>>,
}

impl AppDbState {
    pub fn new(data_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&data_dir);
        Self {
            data_dir,
            connections: Mutex::new(HashMap::new()),
            scripts: Mutex::new(HashMap::new()),
        }
    }
}

fn adapter_for(engine: &str) -> &'static str {
    match engine {
        "sqlite" | "files" => "sqlite",
        "postgres" | "cockroachdb" | "timescaledb" => "postgres",
        "mysql" | "mariadb" | "tidb" => "mysql",
        "mongodb" => "mongodb",
        "redis" => "redis",
        "clickhouse" => "clickhouse",
        _ => "sqlite",
    }
}

fn mode_for(engine: &str) -> &'static str {
    match engine {
        "mongodb" | "redis" => "nosql",
        _ => "sql",
    }
}

pub fn built_in_rust_drivers() -> Vec<Value> {
    vec![
        json!({
            "id": "sqlite",
            "name": "SQLite (Native Rust Bundled)",
            "engine": "sqlite",
            "mode": "sql",
            "adapter": "sqlite",
            "categories": ["All", "Popular", "SQL", "Embedded", "Files"],
            "defaultPort": 0,
            "description": "Engine SQLite native rusqlite tertanam langsung di biner Rust (tanpa Node/driver eksternal).",
            "sizeHint": "Built-in Native",
            "builtIn": true,
            "installed": true,
            "score": 100,
            "supportsUri": false,
            "placeholderUri": "workspace_lokal.db",
            "accentColor": "#0ea5e9"
        }),
        json!({
            "id": "postgres",
            "name": "PostgreSQL (Native Rust sqlx)",
            "engine": "postgres",
            "mode": "sql",
            "adapter": "postgres",
            "categories": ["All", "Popular", "SQL"],
            "defaultPort": 5432,
            "description": "Konektor PostgreSQL native Rust dengan TLS rustls.",
            "sizeHint": "Built-in Native",
            "builtIn": true,
            "installed": true,
            "score": 98,
            "supportsUri": true,
            "placeholderUri": "postgres://user:pass@localhost:5432/postgres",
            "accentColor": "#336791"
        }),
        json!({
            "id": "mysql",
            "name": "MySQL (Native Rust sqlx)",
            "engine": "mysql",
            "mode": "sql",
            "adapter": "mysql",
            "categories": ["All", "Popular", "SQL"],
            "defaultPort": 3306,
            "description": "Konektor MySQL native Rust tanpa dependency Node.",
            "sizeHint": "Built-in Native",
            "builtIn": true,
            "installed": true,
            "score": 95,
            "supportsUri": true,
            "placeholderUri": "mysql://root:pass@localhost:3306/app",
            "accentColor": "#00758f"
        }),
        json!({
            "id": "mariadb",
            "name": "MariaDB (Native Rust sqlx)",
            "engine": "mariadb",
            "mode": "sql",
            "adapter": "mysql",
            "categories": ["All", "SQL"],
            "defaultPort": 3306,
            "description": "Kompatibel MariaDB native Rust.",
            "sizeHint": "Built-in Native",
            "builtIn": true,
            "installed": true,
            "score": 88,
            "supportsUri": true,
            "placeholderUri": "mysql://root:pass@localhost:3306/app",
            "accentColor": "#c0765a"
        }),
        json!({
            "id": "mongodb",
            "name": "MongoDB (Native Rust Driver)",
            "engine": "mongodb",
            "mode": "nosql",
            "adapter": "mongodb",
            "categories": ["All", "Popular", "NoSQL"],
            "defaultPort": 27017,
            "description": "Driver resmi MongoDB Rust untuk koleksi & agregasi NoSQL.",
            "sizeHint": "Built-in Native",
            "builtIn": true,
            "installed": true,
            "score": 96,
            "supportsUri": true,
            "placeholderUri": "mongodb://localhost:27017/admin",
            "accentColor": "#10aa50"
        }),
        json!({
            "id": "redis",
            "name": "Redis (Native Rust Driver)",
            "engine": "redis",
            "mode": "nosql",
            "adapter": "redis",
            "categories": ["All", "NoSQL"],
            "defaultPort": 6379,
            "description": "Klien Redis native Rust untuk Desktop & Android.",
            "sizeHint": "Built-in Native",
            "builtIn": true,
            "installed": true,
            "score": 86,
            "supportsUri": true,
            "placeholderUri": "redis://localhost:6379/0",
            "accentColor": "#dc382d"
        }),
        json!({
            "id": "clickhouse",
            "name": "ClickHouse (HTTP Native Rust)",
            "engine": "clickhouse",
            "mode": "sql",
            "adapter": "clickhouse",
            "categories": ["All", "SQL", "Analytical"],
            "defaultPort": 8123,
            "description": "Konektor analitik ClickHouse via HTTP/JSON native Rust.",
            "sizeHint": "Built-in Native",
            "builtIn": true,
            "installed": true,
            "score": 84,
            "supportsUri": true,
            "placeholderUri": "http://localhost:8123/default",
            "accentColor": "#facc15"
        }),
    ]
}

fn resolve_sqlite_path(data_dir: &Path, input: &DbConnectionInput) -> Result<PathBuf, String> {
    let raw = input
        .file_path
        .as_deref()
        .or(input.database.as_deref())
        .unwrap_or("local_workspace.db")
        .trim();
    let candidate = Path::new(raw);
    if candidate.is_absolute() {
        Ok(candidate.to_path_buf())
    } else {
        Ok(data_dir.join(raw))
    }
}

fn sqlite_val_to_json(val: ValueRef<'_>) -> Value {
    match val {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => json!(i),
        ValueRef::Real(f) => json!(f),
        ValueRef::Text(bytes) => json!(String::from_utf8_lossy(bytes).to_string()),
        ValueRef::Blob(bytes) => json!(format!("<BLOB {} bytes>", bytes.len())),
    }
}

fn build_pg_uri(input: &DbConnectionInput, db_override: Option<&str>) -> String {
    if let Some(uri) = &input.connection_string {
        if !uri.trim().is_empty() {
            return uri.trim().to_string();
        }
    }
    let user = input.username.as_deref().unwrap_or("postgres");
    let pass = input.password.as_deref().unwrap_or("");
    let host = input.host.as_deref().unwrap_or("127.0.0.1");
    let port = input.port.unwrap_or(5432);
    let db = db_override
        .or(input.database.as_deref())
        .unwrap_or("postgres");
    let auth = if pass.is_empty() {
        user.to_string()
    } else {
        format!("{}:{}", user, pass)
    };
    let ssl_q = if input.ssl.unwrap_or(false) {
        "?sslmode=require"
    } else {
        ""
    };
    format!("postgres://{}@{}:{}/{}{}", auth, host, port, db, ssl_q)
}

fn build_mysql_uri(input: &DbConnectionInput, db_override: Option<&str>) -> String {
    if let Some(uri) = &input.connection_string {
        if !uri.trim().is_empty() {
            return uri.trim().to_string();
        }
    }
    let user = input.username.as_deref().unwrap_or("root");
    let pass = input.password.as_deref().unwrap_or("");
    let host = input.host.as_deref().unwrap_or("127.0.0.1");
    let port = input.port.unwrap_or(3306);
    let db = db_override.or(input.database.as_deref()).unwrap_or("mysql");
    let auth = if pass.is_empty() {
        user.to_string()
    } else {
        format!("{}:{}", user, pass)
    };
    format!("mysql://{auth}@{host}:{port}/{db}")
}

fn build_mongo_uri(input: &DbConnectionInput) -> String {
    if let Some(uri) = &input.connection_string {
        if !uri.trim().is_empty() {
            return uri.trim().to_string();
        }
    }
    let host = input.host.as_deref().unwrap_or("127.0.0.1");
    let port = input.port.unwrap_or(27017);
    let db = input.database.as_deref().unwrap_or("admin");
    match (&input.username, &input.password) {
        (Some(u), Some(p)) if !u.is_empty() => format!("mongodb://{u}:{p}@{host}:{port}/{db}"),
        _ => format!("mongodb://{host}:{port}/{db}"),
    }
}

fn build_redis_uri(input: &DbConnectionInput) -> String {
    if let Some(uri) = &input.connection_string {
        if !uri.trim().is_empty() {
            return uri.trim().to_string();
        }
    }
    let host = input.host.as_deref().unwrap_or("127.0.0.1");
    let port = input.port.unwrap_or(6379);
    let db = input.database.as_deref().unwrap_or("0");
    match (&input.username, &input.password) {
        (Some(u), Some(p)) if !p.is_empty() => format!("redis://{u}:{p}@{host}:{port}/{db}"),
        (None, Some(p)) if !p.is_empty() => format!("redis://:{p}@{host}:{port}/{db}"),
        _ => format!("redis://{host}:{port}/{db}"),
    }
}

pub async fn connect_and_save(
    state: &AppDbState,
    input: DbConnectionInput,
) -> Result<(DbConnectionSummary, Value), String> {
    let adapter = adapter_for(&input.engine);
    let conn_id = input
        .id
        .clone()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    let databases = match adapter {
        "sqlite" => {
            let p = resolve_sqlite_path(&state.data_dir, &input)?;
            if let Some(parent) = p.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let conn = SqliteConn::open(&p).map_err(|e| format!("Gagal membuka SQLite: {e}"))?;
            drop(conn);
            let db_name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("local.db")
                .to_string();
            vec![db_name]
        }
        "postgres" => {
            let uri = build_pg_uri(&input, None);
            let pool = PgPool::connect(&uri)
                .await
                .map_err(|e| format!("Gagal terhubung PostgreSQL: {e}"))?;
            let rows = sqlx::query(
                "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname",
            )
            .fetch_all(&pool)
            .await
            .map_err(|e| format!("Gagal membaca daftar DB PostgreSQL: {e}"))?;
            pool.close().await;
            rows.iter()
                .filter_map(|r| r.try_get::<String, _>(0).ok())
                .collect()
        }
        "mysql" => {
            let uri = build_mysql_uri(&input, None);
            let pool = MySqlPool::connect(&uri)
                .await
                .map_err(|e| format!("Gagal terhubung MySQL: {e}"))?;
            let rows = sqlx::query("SHOW DATABASES")
                .fetch_all(&pool)
                .await
                .map_err(|e| format!("Gagal membaca daftar DB MySQL: {e}"))?;
            pool.close().await;
            rows.iter()
                .filter_map(|r| r.try_get::<String, _>(0).ok())
                .collect()
        }
        "mongodb" => {
            let uri = build_mongo_uri(&input);
            let client = MongoClient::with_uri_str(&uri)
                .await
                .map_err(|e| format!("Gagal terhubung MongoDB: {e}"))?;
            let names = client
                .list_database_names()
                .await
                .map_err(|e| format!("Gagal membaca daftar DB MongoDB: {e}"))?;
            names
        }
        "redis" => {
            let uri = build_redis_uri(&input);
            let client =
                redis::Client::open(uri).map_err(|e| format!("URI Redis tidak valid: {e}"))?;
            let mut con = client
                .get_multiplexed_async_connection()
                .await
                .map_err(|e| format!("Gagal terhubung Redis: {e}"))?;
            let _: String = redis::cmd("PING")
                .query_async(&mut con)
                .await
                .map_err(|e| format!("Redis PING gagal: {e}"))?;
            vec![input.database.clone().unwrap_or_else(|| "0".to_string())]
        }
        "clickhouse" => {
            let host = input.host.as_deref().unwrap_or("127.0.0.1");
            let port = input.port.unwrap_or(8123);
            let url = format!("http://{}:{}/?query=SHOW%20DATABASES%20FORMAT%20JSON", host, port);
            let resp = HttpClient::new()
                .get(&url)
                .send()
                .await
                .map_err(|e| format!("Gagal terhubung ClickHouse: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("ClickHouse HTTP error {}", resp.status()));
            }
            let payload: Value = resp.json().await.map_err(|e| e.to_string())?;
            payload["data"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v["name"].as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_else(|| vec!["default".to_string()])
        }
        _ => vec![],
    };

    let active_db = input
        .database
        .clone()
        .filter(|d| !d.is_empty())
        .or_else(|| databases.first().cloned());

    let summary = DbConnectionSummary {
        id: conn_id.clone(),
        name: input.name.clone(),
        engine: input.engine.clone(),
        mode: mode_for(&input.engine).to_string(),
        host: input.host.clone(),
        port: input.port,
        database: active_db.clone(),
        databases,
        ssl: input.ssl,
        connected: true,
        last_checked_at: "native-rust".to_string(),
        is_local_sqlite: adapter == "sqlite",
    };

    {
        let mut guard = state.connections.lock().map_err(|e| e.to_string())?;
        guard.insert(
            conn_id.clone(),
            StoredConnection {
                input,
                summary: summary.clone(),
            },
        );
    }

    let project = introspect_connection(state, &conn_id, active_db.as_deref()).await?;
    Ok((summary, project))
}

pub fn save_uploaded_sqlite(
    state: &AppDbState,
    file_name: &str,
    base64_str: &str,
) -> Result<String, String> {
    let bytes = BASE64_STD
        .decode(base64_str.trim())
        .map_err(|e| format!("Decode base64 SQLite gagal: {e}"))?;
    let safe_name = Path::new(file_name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("uploaded.db");
    let target = state.data_dir.join(format!("upload_{}", safe_name));
    fs::write(&target, bytes).map_err(|e| format!("Gagal menyimpan file SQLite: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

pub async fn introspect_connection(
    state: &AppDbState,
    connection_id: &str,
    target_db: Option<&str>,
) -> Result<Value, String> {
    let stored = {
        let guard = state.connections.lock().map_err(|e| e.to_string())?;
        guard
            .get(connection_id)
            .cloned()
            .ok_or_else(|| "Koneksi tidak ditemukan.".to_string())?
    };

    let adapter = adapter_for(&stored.input.engine);
    let active_db = target_db
        .map(String::from)
        .or(stored.summary.database.clone())
        .unwrap_or_else(|| "default".to_string());

    let mut tables: Vec<Value> = Vec::new();
    let mut collections: Vec<Value> = Vec::new();
    let mut scripts: Vec<Value> = Vec::new();

    if adapter == "sqlite" {
        let db_path = resolve_sqlite_path(&state.data_dir, &stored.input)?;
        let conn = SqliteConn::open(&db_path).map_err(|e| e.to_string())?;

        let mut stmt = conn
            .prepare("SELECT name, type, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
            .map_err(|e| e.to_string())?;
        let objects: Vec<(String, String, Option<String>)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();

        for (idx, (name, kind, sql_def)) in objects.iter().enumerate() {
            if kind == "view" || kind == "trigger" {
                scripts.push(json!({
                    "id": format!("sqlite-{}-{}", kind, name),
                    "name": name,
                    "kind": kind,
                    "language": "sql",
                    "definition": sql_def.clone().unwrap_or_default(),
                }));
                continue;
            }
            if kind != "table" {
                continue;
            }

            let quoted = format!("\"{}\"", name.replace('"', "\"\""));
            let mut col_stmt = conn
                .prepare(&format!("PRAGMA table_info({quoted})"))
                .map_err(|e| e.to_string())?;
            let cols: Vec<Value> = col_stmt
                .query_map([], |r| {
                    let cname: String = r.get(1)?;
                    let ctype: String = r.get(2)?;
                    let notnull: i32 = r.get(3)?;
                    let pk: i32 = r.get(5)?;
                    Ok(json!({
                        "name": cname,
                        "type": if ctype.is_empty() { "TEXT".to_string() } else { ctype },
                        "primaryKey": pk > 0,
                        "nullable": notnull == 0 && pk == 0,
                    }))
                })
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();

            let mut row_stmt = conn
                .prepare(&format!("SELECT * FROM {quoted} LIMIT 50"))
                .map_err(|e| e.to_string())?;
            let col_names: Vec<String> = row_stmt
                .column_names()
                .iter()
                .map(|s| s.to_string())
                .collect();
            let rows: Vec<Value> = row_stmt
                .query_map([], |r| {
                    let mut map = Map::new();
                    for (ci, cn) in col_names.iter().enumerate() {
                        let v = r.get_ref(ci)?;
                        map.insert(cn.clone(), sqlite_val_to_json(v));
                    }
                    Ok(Value::Object(map))
                })
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();

            tables.push(json!({
                "name": name,
                "position": { "x": 40 + (idx % 3) * 340, "y": 40 + (idx / 3) * 260 },
                "columns": cols,
                "rows": rows,
                "rowCount": rows.len(),
            }));
        }
    } else if adapter == "postgres" {
        let uri = build_pg_uri(&stored.input, Some(&active_db));
        let pool = PgPool::connect(&uri).await.map_err(|e| e.to_string())?;
        let tbl_rows = sqlx::query(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
        )
        .fetch_all(&pool)
        .await
        .map_err(|e| e.to_string())?;

        for (idx, tr) in tbl_rows.iter().enumerate() {
            let tname: String = tr.try_get(0).unwrap_or_default();
            let col_rows = sqlx::query(
                "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position",
            )
            .bind(&tname)
            .fetch_all(&pool)
            .await
            .unwrap_or_default();

            let cols: Vec<Value> = col_rows
                .iter()
                .map(|cr| {
                    let cn: String = cr.try_get(0).unwrap_or_default();
                    let dt: String = cr.try_get(1).unwrap_or_else(|_| "TEXT".to_string());
                    let is_null: String = cr.try_get(2).unwrap_or_else(|_| "YES".to_string());
                    json!({
                        "name": cn,
                        "type": dt.to_uppercase(),
                        "nullable": is_null == "YES",
                    })
                })
                .collect();

            tables.push(json!({
                "name": tname,
                "position": { "x": 40 + (idx % 3) * 340, "y": 40 + (idx / 3) * 260 },
                "columns": cols,
                "rows": [],
                "rowCount": 0,
            }));
        }
        pool.close().await;
    } else if adapter == "mysql" {
        let uri = build_mysql_uri(&stored.input, Some(&active_db));
        let pool = MySqlPool::connect(&uri).await.map_err(|e| e.to_string())?;
        let tbl_rows = sqlx::query(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE' ORDER BY table_name",
        )
        .bind(&active_db)
        .fetch_all(&pool)
        .await
        .map_err(|e| e.to_string())?;

        for (idx, tr) in tbl_rows.iter().enumerate() {
            let tname: String = tr.try_get(0).unwrap_or_default();
            let col_rows = sqlx::query(
                "SELECT column_name, column_type, is_nullable, column_key FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position",
            )
            .bind(&active_db)
            .bind(&tname)
            .fetch_all(&pool)
            .await
            .unwrap_or_default();

            let cols: Vec<Value> = col_rows
                .iter()
                .map(|cr| {
                    let cn: String = cr.try_get(0).unwrap_or_default();
                    let ct: String = cr.try_get(1).unwrap_or_else(|_| "TEXT".to_string());
                    let is_null: String = cr.try_get(2).unwrap_or_else(|_| "YES".to_string());
                    let key: String = cr.try_get(3).unwrap_or_default();
                    json!({
                        "name": cn,
                        "type": ct.to_uppercase(),
                        "primaryKey": key == "PRI",
                        "unique": key == "UNI",
                        "nullable": is_null == "YES",
                    })
                })
                .collect();

            tables.push(json!({
                "name": tname,
                "position": { "x": 40 + (idx % 3) * 340, "y": 40 + (idx / 3) * 260 },
                "columns": cols,
                "rows": [],
                "rowCount": 0,
            }));
        }
        pool.close().await;
    } else if adapter == "mongodb" {
        let uri = build_mongo_uri(&stored.input);
        let client = MongoClient::with_uri_str(&uri)
            .await
            .map_err(|e| e.to_string())?;
        let db = client.database(&active_db);
        let names = db.list_collection_names().await.unwrap_or_default();
        for (idx, cname) in names.iter().enumerate() {
            let coll = db.collection::<bson::Document>(cname);
            let mut cursor = coll.find(bson::doc! {}).limit(25).await.map_err(|e| e.to_string())?;
            let mut docs: Vec<Value> = Vec::new();
            while cursor.advance().await.unwrap_or(false) {
                if let Ok(doc) = cursor.deserialize_current() {
                    if let Ok(v) = serde_json::to_value(doc) {
                        docs.push(v);
                    }
                }
            }
            collections.push(json!({
                "name": cname,
                "position": { "x": 40 + (idx % 3) * 340, "y": 40 + (idx / 3) * 260 },
                "documents": docs,
                "documentCount": docs.len(),
            }));
        }
    }

    Ok(json!({
        "id": format!("srv-{}", connection_id),
        "name": stored.summary.name,
        "description": format!("Koneksi Rust native ({}) · {}", stored.input.engine, active_db),
        "mode": stored.summary.mode,
        "createdAt": stored.summary.last_checked_at,
        "source": "server",
        "connectionId": connection_id,
        "engine": stored.input.engine,
        "databases": stored.summary.databases,
        "activeDatabase": active_db,
        "tables": tables,
        "collections": collections,
        "scripts": scripts,
        "starterQueries": []
    }))
}

pub async fn execute_server_query(
    state: &AppDbState,
    connection_id: &str,
    query: &str,
    database: Option<&str>,
) -> Result<Value, String> {
    let start = Instant::now();
    let stored = {
        let guard = state.connections.lock().map_err(|e| e.to_string())?;
        guard
            .get(connection_id)
            .cloned()
            .ok_or_else(|| "Koneksi tidak ditemukan.".to_string())?
    };

    let adapter = adapter_for(&stored.input.engine);
    let active_db = database
        .map(String::from)
        .or(stored.summary.database.clone())
        .unwrap_or_else(|| "default".to_string());

    if adapter == "sqlite" {
        let db_path = resolve_sqlite_path(&state.data_dir, &stored.input)?;
        let conn = SqliteConn::open(&db_path).map_err(|e| e.to_string())?;
        let trimmed = query.trim();
        let lower = trimmed.to_lowercase();
        let is_read = lower.starts_with("select")
            || lower.starts_with("pragma")
            || lower.starts_with("with")
            || lower.starts_with("explain");

        if is_read {
            let mut stmt = conn.prepare(trimmed).map_err(|e| e.to_string())?;
            let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
            let rows: Vec<Value> = stmt
                .query_map([], |r| {
                    let mut map = Map::new();
                    for (ci, cn) in cols.iter().enumerate() {
                        map.insert(cn.clone(), sqlite_val_to_json(r.get_ref(ci)?));
                    }
                    Ok(Value::Object(map))
                })
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();

            return Ok(json!({
                "columns": cols,
                "rows": rows,
                "message": format!("{} baris dikembalikan (Rust SQLite).", rows.len()),
                "executionTimeMs": start.elapsed().as_millis() as u64,
                "queryType": "select"
            }));
        } else {
            conn.execute_batch(trimmed).map_err(|e| e.to_string())?;
            let changed = conn.changes();
            return Ok(json!({
                "columns": [],
                "rows": [],
                "affectedRows": changed,
                "message": "Perintah SQLite native berhasil dijalankan.",
                "executionTimeMs": start.elapsed().as_millis() as u64,
                "queryType": if lower.starts_with("create") || lower.starts_with("alter") || lower.starts_with("drop") { "ddl" } else { "mutation" }
            }));
        }
    }

    if adapter == "postgres" {
        let uri = build_pg_uri(&stored.input, Some(&active_db));
        let pool = PgPool::connect(&uri).await.map_err(|e| e.to_string())?;
        let rows = sqlx::query(query).fetch_all(&pool).await.map_err(|e| e.to_string())?;
        let mut cols: Vec<String> = Vec::new();
        let mut out_rows: Vec<Value> = Vec::new();
        for (ri, row) in rows.iter().enumerate() {
            if ri == 0 {
                cols = row.columns().iter().map(|c| c.name().to_string()).collect();
            }
            let mut map = Map::new();
            for col in row.columns() {
                let name = col.name();
                let tname = col.type_info().name();
                let val: Value = if tname == "INT4" || tname == "INT8" || tname == "INT2" {
                    row.try_get::<i64, _>(name)
                        .map(|n| json!(n))
                        .unwrap_or(Value::Null)
                } else if tname == "FLOAT4" || tname == "FLOAT8" || tname == "NUMERIC" {
                    row.try_get::<f64, _>(name)
                        .map(|n| json!(n))
                        .unwrap_or(Value::Null)
                } else if tname == "BOOL" {
                    row.try_get::<bool, _>(name)
                        .map(|b| json!(b))
                        .unwrap_or(Value::Null)
                } else {
                    row.try_get::<String, _>(name)
                        .map(|s| json!(s))
                        .unwrap_or(Value::Null)
                };
                map.insert(name.to_string(), val);
            }
            out_rows.push(Value::Object(map));
        }
        pool.close().await;
        return Ok(json!({
            "columns": cols,
            "rows": out_rows,
            "message": format!("{} baris dari PostgreSQL (Rust sqlx).", out_rows.len()),
            "executionTimeMs": start.elapsed().as_millis() as u64,
            "queryType": "select"
        }));
    }

    if adapter == "mysql" {
        let uri = build_mysql_uri(&stored.input, Some(&active_db));
        let pool = MySqlPool::connect(&uri).await.map_err(|e| e.to_string())?;
        let rows = sqlx::query(query).fetch_all(&pool).await.map_err(|e| e.to_string())?;
        let mut cols: Vec<String> = Vec::new();
        let mut out_rows: Vec<Value> = Vec::new();
        for (ri, row) in rows.iter().enumerate() {
            if ri == 0 {
                cols = row.columns().iter().map(|c| c.name().to_string()).collect();
            }
            let mut map = Map::new();
            for col in row.columns() {
                let name = col.name();
                let val: Value = row
                    .try_get::<String, _>(name)
                    .map(|s| json!(s))
                    .or_else(|_| row.try_get::<i64, _>(name).map(|n| json!(n)))
                    .or_else(|_| row.try_get::<f64, _>(name).map(|n| json!(n)))
                    .unwrap_or(Value::Null);
                map.insert(name.to_string(), val);
            }
            out_rows.push(Value::Object(map));
        }
        pool.close().await;
        return Ok(json!({
            "columns": cols,
            "rows": out_rows,
            "message": format!("{} baris dari MySQL (Rust sqlx).", out_rows.len()),
            "executionTimeMs": start.elapsed().as_millis() as u64,
            "queryType": "select"
        }));
    }

    Err(format!(
        "Eksekusi query untuk engine {} pada mode native Rust sedang disiapkan.",
        stored.input.engine
    ))
}

pub async fn drop_server_database(
    state: &AppDbState,
    connection_id: &str,
    database_name: &str,
) -> Result<Value, String> {
    let protected = [
        "postgres",
        "template0",
        "template1",
        "mysql",
        "information_schema",
        "performance_schema",
        "sys",
        "admin",
        "local",
        "config",
        "system",
    ];
    let clean = database_name.trim();
    if protected.contains(&clean.to_lowercase().as_str()) {
        return Err(format!("Database sistem \"{}\" tidak diizinkan untuk dihapus.", clean));
    }

    let stored = {
        let guard = state.connections.lock().map_err(|e| e.to_string())?;
        guard
            .get(connection_id)
            .cloned()
            .ok_or_else(|| "Koneksi tidak ditemukan.".to_string())?
    };
    let adapter = adapter_for(&stored.input.engine);
    if adapter == "sqlite" {
        let db_path = resolve_sqlite_path(&state.data_dir, &stored.input)?;
        let conn = SqliteConn::open(&db_path).map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT name, type FROM sqlite_master WHERE type IN ('view','trigger','table') AND name NOT LIKE 'sqlite_%'")
            .map_err(|e| e.to_string())?;
        let objs: Vec<(String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        conn.execute_batch("PRAGMA foreign_keys = OFF;").ok();
        for (name, kind) in &objs {
            let q = format!("\"{}\"", name.replace('"', "\"\""));
            let sql = match kind.as_str() {
                "view" => format!("DROP VIEW IF EXISTS {q};"),
                "trigger" => format!("DROP TRIGGER IF EXISTS {q};"),
                _ => format!("DROP TABLE IF EXISTS {q};"),
            };
            conn.execute_batch(&sql).map_err(|e| e.to_string())?;
        }
        conn.execute_batch("PRAGMA foreign_keys = ON;").ok();
        let proj = introspect_connection(state, connection_id, Some(clean)).await?;
        return Ok(json!({
            "message": format!("Database SQLite \"{}\" dikosongkan ({} objek dihapus).", clean, objs.len()),
            "connection": stored.summary,
            "project": proj,
        }));
    }

    Err(format!("Drop database native Rust belum aktif untuk engine {}.", stored.input.engine))
}

pub async fn ai_assist_native(request: Value) -> Result<Value, String> {
    let ai_cfg = &request["aiConfig"];
    let provider = ai_cfg["provider"].as_str().unwrap_or("gemini");
    let model = ai_cfg["model"].as_str().unwrap_or("gemini-4-hydrogen");
    let prompt = request["prompt"].as_str().unwrap_or("");
    let mode = request["mode"].as_str().unwrap_or("sql");

    if provider == "ollama" || provider == "openai_compat" {
        let base_url = ai_cfg["baseUrl"]
            .as_str()
            .unwrap_or("http://localhost:11434/v1")
            .trim_end_matches('/');
        let temp = ai_cfg["temperature"].as_f64().unwrap_or(0.5);
        let client = HttpClient::new();
        let resp = client
            .post(format!("{base_url}/chat/completions"))
            .json(&json!({
                "model": model,
                "temperature": temp,
                "messages": [
                    { "role": "system", "content": format!("Asisten SkemaLens ({mode}). Jawab ringkas dalam JSON valid.") },
                    { "role": "user", "content": prompt }
                ]
            }))
            .send()
            .await
            .map_err(|e| format!("Gagal menghubungi endpoint AI lokal: {e}"))?;
        let data: Value = resp.json().await.map_err(|e| e.to_string())?;
        let text = data["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or("{}");
        return serde_json::from_str(text).or_else(|_| Ok(json!({ "explanation": text })));
    }

    let api_key = std::env::var("GEMINI_API_KEY")
        .map_err(|_| "GEMINI_API_KEY belum tersedia di environment sistem.".to_string())?;
    let client = HttpClient::new();
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
        model, api_key
    );
    let resp = client
        .post(url)
        .json(&json!({
            "contents": [{ "parts": [{ "text": format!("SkemaLens ({mode}): {prompt}") }] }]
        }))
        .send()
        .await
        .map_err(|e| format!("Gagal menghubungi Gemini API: {e}"))?;
    let data: Value = resp.json().await.map_err(|e| e.to_string())?;
    let text = data["candidates"][0]["content"]["parts"][0]["text"]
        .as_str()
        .unwrap_or("Selesai.");
    Ok(json!({ "explanation": text }))
}
