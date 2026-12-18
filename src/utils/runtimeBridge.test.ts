import assert from 'node:assert/strict';
import test from 'node:test';
import { apiFetch, isTauriNativeRuntime } from './runtimeBridge';

test('isTauriNativeRuntime returns false when __TAURI_INTERNALS__ is absent', () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  try {
    delete (globalThis as Record<string, unknown>).window;
    assert.equal(isTauriNativeRuntime(), false);
  } finally {
    if (prevWindow !== undefined) {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
});

test('apiFetch routes /api/* calls to Rust Tauri commands when native runtime is active', async () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];

  (globalThis as Record<string, unknown>).window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        calls.push({ cmd, args });
        if (cmd === 'drivers_list') return { drivers: [{ id: 'postgres', installed: true }] };
        if (cmd === 'db_query') return { result: { columns: ['ok'], rows: [{ ok: 1 }] } };
        if (cmd === 'db_drop_database') return { message: 'dropped' };
        if (cmd === 'ai_assist') return { summary: 'ok' };
        return { ok: true };
      },
    },
  };

  try {
    assert.equal(isTauriNativeRuntime(), true);

    const drvRes = await apiFetch('/api/drivers');
    assert.equal(drvRes.status, 200);
    assert.deepEqual(await drvRes.json(), { drivers: [{ id: 'postgres', installed: true }] });

    const queryRes = await apiFetch('/api/db/query', {
      method: 'POST',
      body: JSON.stringify({ connectionId: 'c1', database: 'app', query: 'SELECT 1;' }),
    });
    assert.equal(queryRes.status, 200);
    assert.deepEqual(await queryRes.json(), { result: { columns: ['ok'], rows: [{ ok: 1 }] } });

    const dropRes = await apiFetch('/api/db/database/conn-1/test%20db', { method: 'DELETE' });
    assert.equal(dropRes.status, 200);
    assert.deepEqual(await dropRes.json(), { message: 'dropped' });

    const aiRes = await apiFetch('/api/ai/assist', {
      method: 'POST',
      body: JSON.stringify({ task: 'query', prompt: 'test' }),
    });
    assert.equal(aiRes.status, 200);

    assert.deepEqual(calls, [
      { cmd: 'drivers_list', args: undefined },
      {
        cmd: 'db_query',
        args: { connectionId: 'c1', database: 'app', query: 'SELECT 1;' },
      },
      {
        cmd: 'db_drop_database',
        args: { connectionId: 'conn-1', databaseName: 'test db' },
      },
      {
        cmd: 'ai_assist',
        args: { request: { task: 'query', prompt: 'test' } },
      },
    ]);
  } finally {
    if (prevWindow !== undefined) {
      (globalThis as Record<string, unknown>).window = prevWindow;
    } else {
      delete (globalThis as Record<string, unknown>).window;
    }
  }
});

test('apiFetch falls back to global fetch in Web mode', async () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevFetch = globalThis.fetch;
  let fetchedUrl = '';

  delete (globalThis as Record<string, unknown>).window;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetchedUrl = String(input);
    return new Response(JSON.stringify({ web: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const res = await apiFetch('/api/db/connections');
    assert.equal(fetchedUrl, '/api/db/connections');
    assert.deepEqual(await res.json(), { web: true });
  } finally {
    globalThis.fetch = prevFetch;
    if (prevWindow !== undefined) {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
});
