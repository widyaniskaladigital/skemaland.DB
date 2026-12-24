interface TauriInternals {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export function isTauriNativeRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.__TAURI_INTERNALS__?.invoke === 'function'
  );
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function dispatchToTauri(url: string, init?: RequestInit): Promise<Response> {
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (!invoke) {
    throw new Error('Runtime native Rust/Tauri tidak tersedia.');
  }

  const method = (init?.method || 'GET').toUpperCase();
  const parsed = new URL(url, 'http://localhost');
  const pathname = parsed.pathname;
  const body =
    typeof init?.body === 'string' && init.body.length > 0
      ? (JSON.parse(init.body) as Record<string, unknown>)
      : {};

  try {
    if (pathname === '/api/drivers' && method === 'GET') {
      return jsonResponse(await invoke('drivers_list'));
    }
    if (pathname === '/api/drivers/install' && method === 'POST') {
      return jsonResponse(await invoke('drivers_install', { driverId: body.driverId }));
    }
    if (pathname.startsWith('/api/drivers/') && method === 'DELETE') {
      const driverId = decodeURIComponent(pathname.slice('/api/drivers/'.length));
      return jsonResponse(await invoke('drivers_uninstall', { driverId }));
    }
    if (pathname === '/api/db/connections' && method === 'GET') {
      return jsonResponse(await invoke('db_list_connections'));
    }
    if (pathname === '/api/db/connect' && method === 'POST') {
      return jsonResponse(await invoke('db_connect', { input: body }));
    }
    if (pathname === '/api/db/upload-sqlite' && method === 'POST') {
      return jsonResponse(await invoke('db_upload_sqlite', body));
    }
    if (pathname.startsWith('/api/db/databases/') && method === 'GET') {
      const connectionId = decodeURIComponent(pathname.slice('/api/db/databases/'.length));
      return jsonResponse(await invoke('db_list_databases', { connectionId }));
    }
    if (pathname.startsWith('/api/db/introspect/') && method === 'GET') {
      const connectionId = decodeURIComponent(pathname.slice('/api/db/introspect/'.length));
      const database = parsed.searchParams.get('database') || undefined;
      return jsonResponse(await invoke('db_introspect', { connectionId, database }));
    }
    if (pathname === '/api/db/query' && method === 'POST') {
      return jsonResponse(await invoke('db_query', body));
    }
    if (pathname.startsWith('/api/db/connections/') && method === 'DELETE') {
      const connectionId = decodeURIComponent(pathname.slice('/api/db/connections/'.length));
      return jsonResponse(await invoke('db_delete_connection', { connectionId }));
    }
    if (pathname.startsWith('/api/db/database/') && method === 'DELETE') {
      const parts = pathname.slice('/api/db/database/'.length).split('/');
      const connectionId = decodeURIComponent(parts[0] || '');
      const databaseName = decodeURIComponent(parts[1] || '');
      return jsonResponse(await invoke('db_drop_database', { connectionId, databaseName }));
    }
    if (pathname === '/api/db/schema/sql' && method === 'POST') {
      return jsonResponse(await invoke('db_mutate_sql', body));
    }
    if (pathname === '/api/db/schema/nosql' && method === 'POST') {
      return jsonResponse(await invoke('db_mutate_nosql', body));
    }
    if (pathname === '/api/db/scripts' && method === 'POST') {
      return jsonResponse(await invoke('db_mutate_script', body));
    }
    if (pathname === '/api/ai/status' && method === 'GET') {
      return jsonResponse({
        geminiConfigured: false,
        customKeyConfigured: false,
        defaultGeminiModel: 'gemini-helium',
        recommendedGeminiModels: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
      });
    }
    if (pathname === '/api/ai/assist' && method === 'POST') {
      return jsonResponse(await invoke('ai_assist', { request: body }));
    }

    return jsonResponse({ error: `Route native tidak dikenal: ${method} ${pathname}` }, 404);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse({ error: message }, 400);
  }
}

/**
 * Unified transport: routes to native Rust/Tauri commands on Desktop/Android
 * (zero Node.js dependency) and standard HTTP fetch on Web.
 */
export async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  if (isTauriNativeRuntime() && input.startsWith('/api/')) {
    return dispatchToTauri(input, init);
  }
  return fetch(input, init);
}
