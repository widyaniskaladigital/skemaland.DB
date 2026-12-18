import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDriverDefinition, loadDriverModule } from './driverManager.ts';
import type {
  DatabaseMode,
  DatabaseProject,
  DbConnectionInput,
  DbConnectionSummary,
  DbEngine,
  DbScriptObject,
  NoSqlCollection,
  NoSqlFieldSpec,
  NoSqlSchemaMutationPayload,
  QueryResult,
  RelationCardinality,
  SchemaRelation,
  ScriptMutationPayload,
  SqlColumn,
  SqlColumnDraft,
  SqlSchemaMutationPayload,
  SqlTable,
} from '../src/types/db.ts';
import {
  assertSafeIdentifier,
  buildColumnDefinitionSql,
  buildCreateTableSql,
  buildDefaultNoSqlValue,
  buildDropTableSql,
  buildNoSqlValidatorScript,
  formatColumnType,
  parseColumnTypeSpec,
  quoteIdent,
  sanitizeNoSqlDocument,
} from '../src/utils/schemaMutations.ts';

// Minimal runtime driver interfaces so server/dbManager stays lightweight without static npm driver deps
interface PgPoolLike {
  query: (sql: string, params?: unknown[]) => Promise<{
    rows: Record<string, unknown>[];
    fields?: { name: string }[];
    rowCount?: number | null;
  }>;
  end: () => Promise<void>;
}

interface MysqlConnLike {
  query: (sql: string, params?: unknown[]) => Promise<[unknown, { name: string }[] | undefined]>;
  end: () => Promise<void>;
}

interface MongoCursorLike {
  project: (p: Record<string, unknown>) => MongoCursorLike;
  sort: (s: Record<string, unknown>) => MongoCursorLike;
  limit: (n: number) => MongoCursorLike;
  toArray: () => Promise<Record<string, unknown>[]>;
}

interface MongoCollectionLike {
  find: (filter: Record<string, unknown>) => MongoCursorLike;
  aggregate: (pipeline: Record<string, unknown>[]) => { toArray: () => Promise<Record<string, unknown>[]> };
  estimatedDocumentCount: () => Promise<number>;
  indexes: () => Promise<Record<string, unknown>[]>;
  insertOne: (doc: Record<string, unknown>) => Promise<{ insertedId?: unknown }>;
  replaceOne: (
    filter: Record<string, unknown>,
    doc: Record<string, unknown>,
  ) => Promise<{ matchedCount?: number; modifiedCount?: number }>;
  updateMany: (filter: Record<string, unknown>, update: Record<string, unknown>) => Promise<unknown>;
  deleteOne: (filter: Record<string, unknown>) => Promise<{ deletedCount?: number }>;
  createIndex: (keys: Record<string, 1 | -1>, opts?: Record<string, unknown>) => Promise<string>;
}

interface MongoDbLike {
  command: (cmd: Record<string, unknown>) => Promise<Record<string, unknown>>;
  listCollections: () => {
    toArray: () => Promise<{ name: string; type?: string; options?: Record<string, unknown> }[]>;
  };
  createCollection: (name: string, opts?: Record<string, unknown>) => Promise<unknown>;
  dropCollection: (name: string) => Promise<boolean>;
  renameCollection: (fromName: string, toName: string) => Promise<unknown>;
  collection: (name: string) => MongoCollectionLike;
}

interface MongoClientLike {
  connect: () => Promise<void>;
  close: () => Promise<void>;
  db: (name?: string) => MongoDbLike;
}

interface RedisClientLike {
  connect: () => Promise<void>;
  quit: () => Promise<void>;
  ping: () => Promise<string>;
  select: (dbIndex: number) => Promise<void>;
  info: (section?: string) => Promise<string>;
  scan: (cursor: number, opts?: { MATCH?: string; COUNT?: number }) => Promise<{ cursor: number; keys: string[] }>;
  type: (key: string) => Promise<string>;
  get: (key: string) => Promise<string | null>;
  hGetAll: (key: string) => Promise<Record<string, string>>;
  lRange: (key: string, start: number, stop: number) => Promise<string[]>;
  sMembers: (key: string) => Promise<string[]>;
  sendCommand: (args: string[]) => Promise<unknown>;
}

interface ClickHouseClientLike {
  query: (opts: { query: string; format?: string }) => Promise<{
    json: <T = Record<string, unknown>>() => Promise<T[]>;
  }>;
  command: (opts: { query: string }) => Promise<unknown>;
  close: () => Promise<void>;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

function ensureDataDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function resolveSafeSqlitePath(inputPath?: string): string {
  ensureDataDirs();
  if (!inputPath || !inputPath.trim()) {
    throw new Error('Path file database SQLite (.db / .sqlite) wajib diisi atau diunggah.');
  }
  if (inputPath === ':memory:') return ':memory:';

  const normalized = path.resolve(DATA_DIR, path.basename(inputPath));
  if (!normalized.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Lokasi file SQLite harus berada di dalam direktori data/ aplikasi.');
  }
  return normalized;
}

interface StoredConnection {
  id: string;
  input: DbConnectionInput;
  summary: DbConnectionSummary;
}

const connectionStore = new Map<string, StoredConnection>();
const customScriptStore = new Map<string, DbScriptObject[]>();

function getCustomScriptBucketKey(connectionId: string, dbName?: string): string {
  return `${connectionId}::${dbName || 'default'}`;
}

function getCustomScripts(connectionId: string, dbName?: string): DbScriptObject[] {
  return customScriptStore.get(getCustomScriptBucketKey(connectionId, dbName)) || [];
}

function upsertCustomScript(connectionId: string, dbName: string | undefined, script: DbScriptObject) {
  const key = getCustomScriptBucketKey(connectionId, dbName);
  const list = [...(customScriptStore.get(key) || [])];
  const idx = list.findIndex(
    (s) => s.id === script.id || (s.kind === script.kind && s.name.toLowerCase() === script.name.toLowerCase()),
  );
  if (idx >= 0) list[idx] = script;
  else list.push(script);
  customScriptStore.set(key, list);
}

function removeCustomScript(connectionId: string, dbName: string | undefined, scriptId: string, kind: string, name: string) {
  const key = getCustomScriptBucketKey(connectionId, dbName);
  const list = customScriptStore.get(key);
  if (!list) return;
  customScriptStore.set(
    key,
    list.filter(
      (s) => s.id !== scriptId && !(s.kind === kind && s.name.toLowerCase() === name.toLowerCase()),
    ),
  );
}

function mergeScriptsWithCustom(
  nativeScripts: DbScriptObject[],
  connectionId: string,
  dbName?: string,
): DbScriptObject[] {
  const custom = getCustomScripts(connectionId, dbName);
  if (custom.length === 0) return nativeScripts;
  const merged = [...nativeScripts];
  for (const cs of custom) {
    const idx = merged.findIndex(
      (s) => s.kind === cs.kind && s.name.toLowerCase() === cs.name.toLowerCase(),
    );
    if (idx >= 0) merged[idx] = cs;
    else merged.push(cs);
  }
  return merged;
}

export function listConnections(): DbConnectionSummary[] {
  return Array.from(connectionStore.values()).map((c) => c.summary);
}

export function deleteConnection(id: string): boolean {
  for (const key of Array.from(customScriptStore.keys())) {
    if (key.startsWith(`${id}::`)) customScriptStore.delete(key);
  }
  return connectionStore.delete(id);
}

function getEngineMode(engine: DbEngine): DatabaseMode {
  return getDriverDefinition(engine).mode;
}

function getEngineAdapter(engine: DbEngine) {
  return getDriverDefinition(engine).adapter;
}

function validateConnectionInput(input: DbConnectionInput) {
  if (!input.name || !input.name.trim()) {
    throw new Error('Nama koneksi wajib diisi.');
  }
  const def = getDriverDefinition(input.engine);
  if (def.adapter === 'files') {
    throw new Error('Untuk CSV/JSON Files, gunakan menu Impor Data.');
  }

  if (input.connectionString) {
    const uri = input.connectionString.trim();
    if (def.adapter === 'postgres' && !/^postgres(ql)?:\/\//i.test(uri)) {
      throw new Error('Connection URI PostgreSQL/Cockroach/Timescale harus diawali postgresql:// atau postgres://');
    }
    if (def.adapter === 'mysql' && !/^mysql:\/\//i.test(uri)) {
      throw new Error('Connection URI MySQL/MariaDB/TiDB harus diawali mysql://');
    }
    if (def.adapter === 'mongodb' && !/^mongodb(\+srv)?:\/\//i.test(uri)) {
      throw new Error('Connection URI MongoDB harus diawali mongodb:// atau mongodb+srv://');
    }
    if (def.adapter === 'redis' && !/^redis(s)?:\/\//i.test(uri)) {
      throw new Error('Connection URI Redis harus diawali redis:// atau rediss://');
    }
    if (def.adapter === 'clickhouse' && !/^https?:\/\//i.test(uri)) {
      throw new Error('Connection URI ClickHouse harus diawali http:// atau https://');
    }
  } else if (def.adapter !== 'sqlite') {
    // Database name is strictly OPTIONAL! Only host is required when not using URI
    if (!input.host || !input.host.trim()) {
      throw new Error('Host server wajib diisi jika tidak menggunakan Connection URI.');
    }
  }

  if (input.port !== undefined && (input.port < 0 || input.port > 65535)) {
    throw new Error('Port harus berada di antara 1 sampai 65535.');
  }
}

function replaceUriDatabase(uri: string, targetDb: string): string {
  try {
    const parsed = new URL(uri);
    parsed.pathname = `/${encodeURIComponent(targetDb)}`;
    return parsed.toString();
  } catch {
    return uri;
  }
}

async function withPgPool<T>(
  input: DbConnectionInput,
  targetDatabase: string | undefined,
  fn: (pool: PgPoolLike, activeDb: string) => Promise<T>,
): Promise<T> {
  const pgMod = loadDriverModule<{ Pool: new (cfg: Record<string, unknown>) => PgPoolLike }>(
    input.engine,
  );
  const dbName = targetDatabase || input.database || 'postgres';
  const pool = input.connectionString
    ? new pgMod.Pool({
        connectionString: targetDatabase
          ? replaceUriDatabase(input.connectionString, targetDatabase)
          : input.connectionString,
        ssl: input.ssl ? { rejectUnauthorized: false } : undefined,
        connectionTimeoutMillis: 6000,
      })
    : new pgMod.Pool({
        host: input.host,
        port: input.port || getDriverDefinition(input.engine).defaultPort || 5432,
        database: dbName,
        user: input.username,
        password: input.password,
        ssl: input.ssl ? { rejectUnauthorized: false } : undefined,
        connectionTimeoutMillis: 6000,
      });

  try {
    return await fn(pool, dbName);
  } finally {
    await pool.end().catch(() => {});
  }
}

async function withMysqlConn<T>(
  input: DbConnectionInput,
  targetDatabase: string | undefined,
  fn: (conn: MysqlConnLike, activeDb?: string) => Promise<T>,
): Promise<T> {
  const mysqlMod = loadDriverModule<{
    createConnection: (cfg: Record<string, unknown>) => Promise<MysqlConnLike>;
  }>(input.engine, 'promise');

  const dbName = targetDatabase || input.database || undefined;
  const conn = input.connectionString
    ? await mysqlMod.createConnection({
        uri: targetDatabase
          ? replaceUriDatabase(input.connectionString, targetDatabase)
          : input.connectionString,
        connectTimeout: 6000,
        multipleStatements: false,
      })
    : await mysqlMod.createConnection({
        host: input.host,
        port: input.port || getDriverDefinition(input.engine).defaultPort || 3306,
        ...(dbName ? { database: dbName } : {}),
        user: input.username,
        password: input.password,
        ssl: input.ssl ? { rejectUnauthorized: false } : undefined,
        connectTimeout: 6000,
        multipleStatements: false,
      });

  try {
    return await fn(conn, dbName);
  } finally {
    await conn.end().catch(() => {});
  }
}

async function withMongoDb<T>(
  input: DbConnectionInput,
  targetDatabase: string | undefined,
  fn: (client: MongoClientLike, activeDb: string) => Promise<T>,
): Promise<T> {
  const mongoMod = loadDriverModule<{
    MongoClient: new (uri: string, opts?: Record<string, unknown>) => MongoClientLike;
  }>(input.engine);

  const uri =
    input.connectionString ||
    `mongodb://${input.username ? `${encodeURIComponent(input.username)}:${encodeURIComponent(input.password || '')}@` : ''}${input.host || 'localhost'}:${input.port || 27017}/${input.database || ''}`;

  const client = new mongoMod.MongoClient(uri, { serverSelectionTimeoutMS: 6000 });
  await client.connect();
  try {
    const dbFromUri = (() => {
      try {
        const parsed = new URL(
          uri.replace('mongodb+srv://', 'https://').replace('mongodb://', 'http://'),
        );
        return parsed.pathname.replace(/^\//, '');
      } catch {
        return '';
      }
    })();
    const activeDb = targetDatabase || input.database || dbFromUri || 'admin';
    return await fn(client, activeDb);
  } finally {
    await client.close().catch(() => {});
  }
}

async function withRedisClient<T>(
  input: DbConnectionInput,
  targetDatabase: string | undefined,
  fn: (client: RedisClientLike, dbIndex: number) => Promise<T>,
): Promise<T> {
  const redisMod = loadDriverModule<{
    createClient: (opts: Record<string, unknown>) => RedisClientLike;
  }>(input.engine);

  const url =
    input.connectionString ||
    `redis${input.ssl ? 's' : ''}://${input.username || input.password ? `${encodeURIComponent(input.username || 'default')}:${encodeURIComponent(input.password || '')}@` : ''}${input.host || 'localhost'}:${input.port || 6379}`;

  const client = redisMod.createClient({
    url,
    socket: { connectTimeout: 6000 },
  });
  await client.connect();
  try {
    const idxMatch = (targetDatabase || input.database || 'db0').match(/\d+/);
    const dbIndex = idxMatch ? Number(idxMatch[0]) : 0;
    if (dbIndex > 0) await client.select(dbIndex);
    return await fn(client, dbIndex);
  } finally {
    await client.quit().catch(() => {});
  }
}

async function withClickHouseClient<T>(
  input: DbConnectionInput,
  targetDatabase: string | undefined,
  fn: (client: ClickHouseClientLike, activeDb: string) => Promise<T>,
): Promise<T> {
  const chMod = loadDriverModule<{
    createClient: (opts: Record<string, unknown>) => ClickHouseClientLike;
  }>(input.engine);

  const url =
    input.connectionString ||
    `http${input.ssl ? 's' : ''}://${input.host || 'localhost'}:${input.port || 8123}`;

  const activeDb = targetDatabase || input.database || 'default';
  const client = chMod.createClient({
    url,
    username: input.username || 'default',
    password: input.password || '',
    database: activeDb,
    request_timeout: 6000,
  });

  try {
    return await fn(client, activeDb);
  } finally {
    await client.close().catch(() => {});
  }
}

async function fetchDatabasesForInput(input: DbConnectionInput): Promise<string[]> {
  const adapter = getEngineAdapter(input.engine);

  if (adapter === 'sqlite') {
    return [path.basename(resolveSafeSqlitePath(input.filePath || input.database))];
  }

  if (adapter === 'postgres') {
    return withPgPool(input, undefined, async (pool) => {
      const res = await pool.query(
        `SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname`,
      );
      const list = res.rows.map((r) => String(r.datname)).filter(Boolean);
      return list.length > 0 ? list : [input.database || 'postgres'];
    });
  }

  if (adapter === 'mysql') {
    return withMysqlConn(input, undefined, async (conn) => {
      const [rows] = await conn.query('SHOW DATABASES');
      const raw = Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
      const all = raw.map((r) => String(Object.values(r)[0])).filter(Boolean);
      const filtered = all.filter(
        (d) => !['information_schema', 'performance_schema', 'mysql', 'sys'].includes(d.toLowerCase()),
      );
      return filtered.length > 0 ? filtered : all;
    });
  }

  if (adapter === 'mongodb') {
    return withMongoDb(input, 'admin', async (client) => {
      try {
        const res = await client.db('admin').command({ listDatabases: 1, nameOnly: true });
        const dbs = Array.isArray(res.databases)
          ? (res.databases as { name: string }[]).map((d) => d.name)
          : [];
        const userDbs = dbs.filter((d) => !['admin', 'local', 'config'].includes(d));
        return userDbs.length > 0 ? userDbs : dbs;
      } catch {
        return input.database ? [input.database] : ['test'];
      }
    });
  }

  if (adapter === 'clickhouse') {
    return withClickHouseClient(input, undefined, async (client) => {
      const rs = await client.query({ query: 'SHOW DATABASES', format: 'JSONEachRow' });
      const rows = await rs.json<{ name: string }>();
      const list = rows.map((r) => r.name).filter((n) => !['system', 'INFORMATION_SCHEMA', 'information_schema'].includes(n));
      return list.length > 0 ? list : ['default'];
    });
  }

  // Redis
  return withRedisClient(input, 'db0', async (client) => {
    const info = await client.info('keyspace');
    const found = Array.from(info.matchAll(/^(db\d+):/gm)).map((m) => m[1]);
    return Array.from(new Set(['db0', ...found]));
  });
}

export async function testAndSaveConnection(input: DbConnectionInput): Promise<DbConnectionSummary> {
  validateConnectionInput(input);
  const adapter = getEngineAdapter(input.engine);

  if (adapter === 'sqlite') {
    const safePath = resolveSafeSqlitePath(input.filePath || input.database);
    const db = new DatabaseSync(safePath);
    db.prepare('SELECT 1 AS ok').get();
    db.close();
  } else if (adapter === 'postgres') {
    await withPgPool(input, undefined, async (pool) => {
      await pool.query('SELECT 1 AS ok');
    });
  } else if (adapter === 'mysql') {
    await withMysqlConn(input, undefined, async (conn) => {
      await conn.query('SELECT 1 AS ok');
    });
  } else if (adapter === 'mongodb') {
    await withMongoDb(input, undefined, async (client, dbName) => {
      await client.db(dbName).command({ ping: 1 });
    });
  } else if (adapter === 'clickhouse') {
    await withClickHouseClient(input, undefined, async (client) => {
      await client.query({ query: 'SELECT 1 AS ok', format: 'JSONEachRow' });
    });
  } else if (adapter === 'redis') {
    await withRedisClient(input, undefined, async (client) => {
      await client.ping();
    });
  }

  const databases = await fetchDatabasesForInput(input);
  const activeDb = input.database?.trim() || databases[0] || undefined;

  const id = input.id || `conn-${Date.now()}`;
  const summary: DbConnectionSummary = {
    id,
    name: input.name.trim(),
    engine: input.engine,
    mode: getEngineMode(input.engine),
    host: input.host || (input.connectionString ? 'URI' : undefined),
    port: input.port || getDriverDefinition(input.engine).defaultPort || undefined,
    database: activeDb,
    databases,
    ssl: input.ssl,
    connected: true,
    lastCheckedAt: new Date().toISOString(),
  };

  connectionStore.set(id, {
    id,
    input: { ...input, id, database: activeDb },
    summary,
  });
  return summary;
}

export function saveUploadedSqliteFile(fileName: string, base64Content: string): string {
  ensureDataDirs();
  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, '_') || `upload_${Date.now()}.db`;
  const targetPath = path.resolve(UPLOADS_DIR, safeName);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    throw new Error('Nama file SQLite tidak valid.');
  }
  const buffer = Buffer.from(base64Content, 'base64');
  fs.writeFileSync(targetPath, buffer);
  return path.relative(DATA_DIR, targetPath);
}

export async function listServerDatabases(connectionId: string): Promise<string[]> {
  const stored = connectionStore.get(connectionId);
  if (!stored) throw new Error('Koneksi server database tidak ditemukan.');
  const dbs = await fetchDatabasesForInput(stored.input);
  stored.summary.databases = dbs;
  return dbs;
}

export async function introspectConnection(
  connectionId: string,
  requestedDatabase?: string,
): Promise<DatabaseProject> {
  const stored = connectionStore.get(connectionId);
  if (!stored) {
    throw new Error('Koneksi server database tidak ditemukan atau sesi server dimulai ulang.');
  }

  const { input, summary } = stored;
  const adapter = getEngineAdapter(input.engine);
  const databases = await fetchDatabasesForInput(input);
  summary.databases = databases;

  const activeDb =
    (requestedDatabase && requestedDatabase.trim()) ||
    input.database ||
    databases[0] ||
    'default';

  input.database = activeDb;
  summary.database = activeDb;

  if (adapter === 'sqlite') {
    const dbPath = resolveSafeSqlitePath(input.filePath || input.database);
    const db = new DatabaseSync(dbPath);
    try {
      const tableRows = db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
        )
        .all() as { name: string }[];

      const tables: SqlTable[] = [];
      const relations: SchemaRelation[] = [];

      for (let idx = 0; idx < tableRows.length; idx++) {
        const tName = tableRows[idx].name;
        const safeIdent = `"${tName.replace(/"/g, '""')}"`;
        const colsRaw = db.prepare(`PRAGMA table_info(${safeIdent})`).all() as {
          name: string;
          type: string;
          notnull: number;
          pk: number;
        }[];
        const fksRaw = db.prepare(`PRAGMA foreign_key_list(${safeIdent})`).all() as {
          table: string;
          from: string;
          to: string;
        }[];
        const idxList = db.prepare(`PRAGMA index_list(${safeIdent})`).all() as {
          name: string;
          unique: number;
        }[];

        const uniqueCols = new Set<string>();
        for (const ix of idxList) {
          if (ix.unique === 1) {
            const ixCols = db
              .prepare(`PRAGMA index_info("${ix.name.replace(/"/g, '""')}")`)
              .all() as { name: string }[];
            if (ixCols.length === 1) uniqueCols.add(ixCols[0].name);
          }
        }

        const columns: SqlColumn[] = colsRaw.map((c) => {
          const fk = fksRaw.find((f) => f.from === c.name);
          const parsedType = parseColumnTypeSpec(c.type || 'TEXT');
          return {
            name: c.name,
            type: parsedType.formatted,
            length: parsedType.length || undefined,
            primaryKey: c.pk > 0,
            unique: uniqueCols.has(c.name) || c.pk > 0,
            nullable: c.notnull === 0,
            references: fk ? { table: fk.table, column: fk.to } : undefined,
          };
        });

        const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM ${safeIdent}`).get() as { cnt: number };
        const previewRows = db.prepare(`SELECT * FROM ${safeIdent} LIMIT 50`).all() as Record<
          string,
          unknown
        >[];

        tables.push({
          name: tName,
          columns,
          rows: previewRows,
          rowCount: countRow.cnt,
          position: { x: 40 + (idx % 3) * 320, y: 40 + Math.floor(idx / 3) * 260 },
        });

        const isJunction = fksRaw.length >= 2 && columns.length <= fksRaw.length + 2;
        for (const fk of fksRaw) {
          const colMeta = columns.find((c) => c.name === fk.from);
          const cardinality: RelationCardinality = isJunction
            ? 'N:M'
            : colMeta?.unique || colMeta?.primaryKey
              ? '1:1'
              : '1:N';
          relations.push({
            id: `${tName}.${fk.from}->${fk.table}.${fk.to}`,
            fromTable: tName,
            fromColumn: fk.from,
            toTable: fk.table,
            toColumn: fk.to,
            cardinality,
            kind: 'fk',
          });
        }
      }

      const scriptRows = db
        .prepare(
          `SELECT name, type, tbl_name, sql FROM sqlite_master WHERE type IN ('trigger', 'view') AND sql IS NOT NULL ORDER BY type, name`,
        )
        .all() as { name: string; type: string; tbl_name: string; sql: string }[];

      const scripts: DbScriptObject[] = mergeScriptsWithCustom(
        scriptRows.map((s, idx) => ({
          id: `sqlite-scr-${idx}-${s.name}`,
          name: s.name,
          kind: s.type === 'trigger' ? 'trigger' : 'view',
          targetTable: s.tbl_name,
          language: 'sql',
          definition: s.sql,
        })),
        connectionId,
        activeDb,
      );

      const firstTable = tables[0]?.name;
      return {
        id: `server-${connectionId}`,
        name: summary.name,
        description: `SQLite (${activeDb})`,
        mode: 'sql',
        source: 'server',
        connectionId,
        engine: input.engine,
        databases,
        activeDatabase: activeDb,
        createdAt: summary.lastCheckedAt,
        tables,
        collections: [],
        relations,
        scripts,
        starterQueries: firstTable
          ? [
              {
                id: 'sqlite-live-1',
                label: `Lihat ${firstTable}`,
                mode: 'sql',
                query: `SELECT * FROM ${firstTable} LIMIT 50;`,
              },
            ]
          : [],
      };
    } finally {
      db.close();
    }
  }

  if (adapter === 'postgres') {
    return withPgPool(input, activeDb, async (pool) => {
      const tableRes = await pool.query(`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
        ORDER BY table_name
        LIMIT 500
      `);

      const colRes = await pool.query(`
        SELECT table_name, column_name, data_type, udt_name, character_maximum_length, numeric_precision, numeric_scale, is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public'
        ORDER BY table_name, ordinal_position
      `);

      const consRes = await pool.query(`
        SELECT
          tc.table_name,
          tc.constraint_type,
          kcu.column_name,
          ccu.table_name AS foreign_table_name,
          ccu.column_name AS foreign_column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
        LEFT JOIN information_schema.constraint_column_usage ccu
          ON tc.constraint_name = ccu.constraint_name AND tc.table_schema = ccu.table_schema
        WHERE tc.table_schema = 'public'
      `);

      const tables: SqlTable[] = [];
      const relations: SchemaRelation[] = [];

      const pkSet = new Set<string>();
      const uqSet = new Set<string>();
      const fkMap = new Map<string, { table: string; column: string }>();

      for (const r of consRes.rows) {
        const key = `${r.table_name}.${r.column_name}`;
        if (r.constraint_type === 'PRIMARY KEY') pkSet.add(key);
        if (r.constraint_type === 'UNIQUE') uqSet.add(key);
        if (r.constraint_type === 'FOREIGN KEY' && r.foreign_table_name) {
          fkMap.set(key, {
            table: String(r.foreign_table_name),
            column: String(r.foreign_column_name),
          });
        }
      }

      for (let idx = 0; idx < tableRes.rows.length; idx++) {
        const tName = String(tableRes.rows[idx].table_name);
        const tCols = colRes.rows.filter((c) => c.table_name === tName);
        const columns: SqlColumn[] = tCols.map((c) => {
          const cName = String(c.column_name);
          const key = `${tName}.${cName}`;
          const fk = fkMap.get(key);
          const rawDataType = String(c.data_type || 'TEXT').toUpperCase();
          const base = rawDataType === 'CHARACTER VARYING' ? 'VARCHAR' : rawDataType;
          let lengthStr = '';
          if (c.character_maximum_length !== null && c.character_maximum_length !== undefined) {
            lengthStr = String(c.character_maximum_length);
          } else if (
            (base === 'NUMERIC' || base === 'DECIMAL') &&
            c.numeric_precision !== null &&
            c.numeric_precision !== undefined
          ) {
            const scale = c.numeric_scale !== null && c.numeric_scale !== undefined ? Number(c.numeric_scale) : 0;
            lengthStr = scale > 0 ? `${c.numeric_precision},${scale}` : String(c.numeric_precision);
          }
          const formattedType = lengthStr ? `${base}(${lengthStr})` : base;
          return {
            name: cName,
            type: formattedType,
            length: lengthStr || undefined,
            primaryKey: pkSet.has(key),
            unique: uqSet.has(key) || pkSet.has(key),
            nullable: c.is_nullable === 'YES',
            references: fk,
          };
        });

        const safeIdent = `"${tName.replace(/"/g, '""')}"`;
        const preview = await pool.query(`SELECT * FROM ${safeIdent} LIMIT 30`).catch(() => ({ rows: [] }));
        const countRes = await pool
          .query(`SELECT COUNT(*)::int AS cnt FROM ${safeIdent}`)
          .catch(() => ({ rows: [{ cnt: preview.rows.length }] }));

        tables.push({
          name: tName,
          columns,
          rows: preview.rows,
          rowCount: Number(countRes.rows[0]?.cnt ?? preview.rows.length),
          position: { x: 40 + (idx % 3) * 320, y: 40 + Math.floor(idx / 3) * 260 },
        });

        const fks = columns.filter((c) => Boolean(c.references));
        const isJunction = fks.length >= 2 && columns.length <= fks.length + 2;
        for (const col of fks) {
          const cardinality: RelationCardinality = isJunction
            ? 'N:M'
            : col.unique || col.primaryKey
              ? '1:1'
              : '1:N';
          relations.push({
            id: `${tName}.${col.name}->${col.references!.table}.${col.references!.column}`,
            fromTable: tName,
            fromColumn: col.name,
            toTable: col.references!.table,
            toColumn: col.references!.column,
            cardinality,
            kind: 'fk',
          });
        }
      }

      const scripts: DbScriptObject[] = [];
      const viewRes = await pool
        .query(`SELECT viewname, definition FROM pg_views WHERE schemaname = 'public' ORDER BY viewname`)
        .catch(() => ({ rows: [] }));
      for (const v of viewRes.rows) {
        scripts.push({
          id: `pg-view-${v.viewname}`,
          name: String(v.viewname),
          kind: 'view',
          language: 'sql',
          definition: `CREATE OR REPLACE VIEW ${v.viewname} AS\n${v.definition}`,
        });
      }

      const trigRes = await pool
        .query(`
          SELECT trigger_name, event_object_table, action_timing, event_manipulation, action_statement
          FROM information_schema.triggers
          WHERE trigger_schema = 'public'
        `)
        .catch(() => ({ rows: [] }));
      for (const tr of trigRes.rows) {
        scripts.push({
          id: `pg-trg-${tr.trigger_name}-${tr.event_object_table}`,
          name: String(tr.trigger_name),
          kind: 'trigger',
          targetTable: String(tr.event_object_table),
          timing: `${tr.action_timing} ${tr.event_manipulation}`,
          language: 'sql',
          definition: `CREATE TRIGGER ${tr.trigger_name}\n${tr.action_timing} ${tr.event_manipulation} ON ${tr.event_object_table}\n${tr.action_statement};`,
        });
      }

      const procRes = await pool
        .query(`
          SELECT p.proname AS name, p.prokind AS kind, pg_get_functiondef(p.oid) AS definition
          FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
          LIMIT 200
        `)
        .catch(() => ({ rows: [] }));
      for (const pr of procRes.rows) {
        scripts.push({
          id: `pg-fn-${pr.name}`,
          name: String(pr.name),
          kind: pr.kind === 'p' ? 'procedure' : 'function',
          language: 'sql',
          definition: String(pr.definition || ''),
        });
      }

      const mergedScripts = mergeScriptsWithCustom(scripts, connectionId, activeDb);
      const firstTable = tables[0]?.name;
      return {
        id: `server-${connectionId}`,
        name: summary.name,
        description: `${getDriverDefinition(input.engine).name} · ${activeDb}`,
        mode: 'sql',
        source: 'server',
        connectionId,
        engine: input.engine,
        databases,
        activeDatabase: activeDb,
        createdAt: summary.lastCheckedAt,
        tables,
        collections: [],
        relations,
        scripts: mergedScripts,
        starterQueries: firstTable
          ? [
              {
                id: 'pg-live-1',
                label: `Lihat ${firstTable}`,
                mode: 'sql',
                query: `SELECT * FROM "${firstTable}" LIMIT 50;`,
              },
            ]
          : [],
      };
    });
  }

  if (adapter === 'mysql') {
    return withMysqlConn(input, activeDb, async (conn) => {
      const [tblRows] = await conn.query(
        `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME LIMIT 500`,
        [activeDb],
      );
      const [colRows] = await conn.query(
        `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, COLUMN_KEY, IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION`,
        [activeDb],
      );
      const [fkRows] = await conn.query(
        `SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
        [activeDb],
      );

      const tblList = tblRows as Record<string, unknown>[];
      const colList = colRows as Record<string, unknown>[];
      const fkList = fkRows as Record<string, unknown>[];

      const tables: SqlTable[] = [];
      const relations: SchemaRelation[] = [];

      for (let idx = 0; idx < tblList.length; idx++) {
        const tName = String(tblList[idx].TABLE_NAME);
        const tCols = colList.filter((c) => c.TABLE_NAME === tName);
        const tFks = fkList.filter((f) => f.TABLE_NAME === tName);

        const columns: SqlColumn[] = tCols.map((c) => {
          const cName = String(c.COLUMN_NAME);
          const fk = tFks.find((f) => f.COLUMN_NAME === cName);
          const parsedType = parseColumnTypeSpec(String(c.COLUMN_TYPE || c.DATA_TYPE || 'TEXT'));
          return {
            name: cName,
            type: parsedType.formatted,
            length: parsedType.length || undefined,
            primaryKey: c.COLUMN_KEY === 'PRI',
            unique: c.COLUMN_KEY === 'UNI' || c.COLUMN_KEY === 'PRI',
            nullable: c.IS_NULLABLE === 'YES',
            references: fk
              ? {
                  table: String(fk.REFERENCED_TABLE_NAME),
                  column: String(fk.REFERENCED_COLUMN_NAME),
                }
              : undefined,
          };
        });

        const safeIdent = `\`${tName.replace(/`/g, '``')}\``;
        const [previewRows] = await conn.query(`SELECT * FROM ${safeIdent} LIMIT 30`).catch(() => [[]]);
        const [countRows] = await conn.query(`SELECT COUNT(*) AS cnt FROM ${safeIdent}`).catch(() => [[{ cnt: 0 }]]);
        const rowsArr = Array.isArray(previewRows) ? (previewRows as Record<string, unknown>[]) : [];
        const cnt = Array.isArray(countRows)
          ? Number((countRows[0] as Record<string, unknown>)?.cnt ?? rowsArr.length)
          : rowsArr.length;

        tables.push({
          name: tName,
          columns,
          rows: rowsArr,
          rowCount: cnt,
          position: { x: 40 + (idx % 3) * 320, y: 40 + Math.floor(idx / 3) * 260 },
        });

        const fks = columns.filter((c) => Boolean(c.references));
        const isJunction = fks.length >= 2 && columns.length <= fks.length + 2;
        for (const col of fks) {
          const cardinality: RelationCardinality = isJunction
            ? 'N:M'
            : col.unique || col.primaryKey
              ? '1:1'
              : '1:N';
          relations.push({
            id: `${tName}.${col.name}->${col.references!.table}.${col.references!.column}`,
            fromTable: tName,
            fromColumn: col.name,
            toTable: col.references!.table,
            toColumn: col.references!.column,
            cardinality,
            kind: 'fk',
          });
        }
      }

      const scripts: DbScriptObject[] = [];
      const [routineRows] = await conn
        .query(
          `SELECT ROUTINE_NAME, ROUTINE_TYPE, ROUTINE_DEFINITION FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ?`,
          [activeDb],
        )
        .catch(() => [[]]);
      for (const r of routineRows as Record<string, unknown>[]) {
        scripts.push({
          id: `mysql-rt-${r.ROUTINE_NAME}`,
          name: String(r.ROUTINE_NAME),
          kind: String(r.ROUTINE_TYPE).toUpperCase() === 'PROCEDURE' ? 'procedure' : 'function',
          language: 'sql',
          definition: String(r.ROUTINE_DEFINITION || '-- Definisi tidak tersedia --'),
        });
      }

      const [trigRows] = await conn
        .query(
          `SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ?`,
          [activeDb],
        )
        .catch(() => [[]]);
      for (const tr of trigRows as Record<string, unknown>[]) {
        scripts.push({
          id: `mysql-trg-${tr.TRIGGER_NAME}`,
          name: String(tr.TRIGGER_NAME),
          kind: 'trigger',
          targetTable: String(tr.EVENT_OBJECT_TABLE),
          timing: `${tr.ACTION_TIMING} ${tr.EVENT_MANIPULATION}`,
          language: 'sql',
          definition: `CREATE TRIGGER ${tr.TRIGGER_NAME}\n${tr.ACTION_TIMING} ${tr.EVENT_MANIPULATION} ON ${tr.EVENT_OBJECT_TABLE}\nFOR EACH ROW\n${tr.ACTION_STATEMENT};`,
        });
      }

      const [viewRows] = await conn
        .query(
          `SELECT TABLE_NAME, VIEW_DEFINITION FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ?`,
          [activeDb],
        )
        .catch(() => [[]]);
      for (const vw of viewRows as Record<string, unknown>[]) {
        scripts.push({
          id: `mysql-view-${vw.TABLE_NAME}`,
          name: String(vw.TABLE_NAME),
          kind: 'view',
          language: 'sql',
          definition: `CREATE VIEW ${vw.TABLE_NAME} AS\n${vw.VIEW_DEFINITION};`,
        });
      }

      const mergedScripts = mergeScriptsWithCustom(scripts, connectionId, activeDb);
      const firstTable = tables[0]?.name;
      return {
        id: `server-${connectionId}`,
        name: summary.name,
        description: `${getDriverDefinition(input.engine).name} · ${activeDb}`,
        mode: 'sql',
        source: 'server',
        connectionId,
        engine: input.engine,
        databases,
        activeDatabase: activeDb,
        createdAt: summary.lastCheckedAt,
        tables,
        collections: [],
        relations,
        scripts: mergedScripts,
        starterQueries: firstTable
          ? [
              {
                id: 'mysql-live-1',
                label: `Lihat ${firstTable}`,
                mode: 'sql',
                query: `SELECT * FROM \`${firstTable}\` LIMIT 50;`,
              },
            ]
          : [],
      };
    });
  }

  if (adapter === 'clickhouse') {
    return withClickHouseClient(input, activeDb, async (client) => {
      const tblRs = await client.query({
        query: `SELECT name FROM system.tables WHERE database = '${activeDb.replace(/'/g, "\\'")}' AND engine != 'View' ORDER BY name LIMIT 500`,
        format: 'JSONEachRow',
      });
      const tblRows = await tblRs.json<{ name: string }>();

      const colRs = await client.query({
        query: `SELECT table, name, type, is_in_primary_key FROM system.columns WHERE database = '${activeDb.replace(/'/g, "\\'")}' ORDER BY table, position`,
        format: 'JSONEachRow',
      });
      const colRows = await colRs.json<{ table: string; name: string; type: string; is_in_primary_key: number }>();

      const tables: SqlTable[] = [];
      for (let idx = 0; idx < tblRows.length; idx++) {
        const tName = tblRows[idx].name;
        const cols = colRows
          .filter((c) => c.table === tName)
          .map((c) => ({
            name: c.name,
            type: c.type,
            primaryKey: c.is_in_primary_key === 1,
          }));
        const safeTbl = `\`${activeDb.replace(/`/g, '')}\`.\`${tName.replace(/`/g, '')}\``;
        const previewRs = await client
          .query({ query: `SELECT * FROM ${safeTbl} LIMIT 30`, format: 'JSONEachRow' })
          .catch(() => null);
        const rows = previewRs ? await previewRs.json() : [];
        tables.push({
          name: tName,
          columns: cols,
          rows,
          rowCount: rows.length,
          position: { x: 40 + (idx % 3) * 320, y: 40 + Math.floor(idx / 3) * 260 },
        });
      }

      const firstTable = tables[0]?.name;
      return {
        id: `server-${connectionId}`,
        name: summary.name,
        description: `ClickHouse · ${activeDb}`,
        mode: 'sql',
        source: 'server',
        connectionId,
        engine: input.engine,
        databases,
        activeDatabase: activeDb,
        createdAt: summary.lastCheckedAt,
        tables,
        collections: [],
        relations: [],
        scripts: mergeScriptsWithCustom([], connectionId, activeDb),
        starterQueries: firstTable
          ? [
              {
                id: 'ch-live-1',
                label: `Lihat ${firstTable}`,
                mode: 'sql',
                query: `SELECT * FROM ${firstTable} LIMIT 50`,
              },
            ]
          : [],
      };
    });
  }

  if (adapter === 'redis') {
    return withRedisClient(input, activeDb, async (client) => {
      const scanRes = await client.scan(0, { MATCH: '*', COUNT: 60 });
      const groups = new Map<string, Record<string, unknown>[]>();
      for (const key of scanRes.keys) {
        const prefix = key.includes(':') ? key.split(':')[0] : 'keys';
        const keyType = await client.type(key);
        let value: unknown = null;
        if (keyType === 'string') value = await client.get(key);
        else if (keyType === 'hash') value = await client.hGetAll(key);
        else if (keyType === 'list') value = await client.lRange(key, 0, 20);
        else if (keyType === 'set') value = await client.sMembers(key);

        if (!groups.has(prefix)) groups.set(prefix, []);
        groups.get(prefix)!.push({ _id: key, type: keyType, value });
      }

      const collections: NoSqlCollection[] = Array.from(groups.entries()).map(
        ([name, documents], idx) => ({
          name,
          documents,
          documentCount: documents.length,
          position: { x: 40 + (idx % 3) * 330, y: 40 + Math.floor(idx / 3) * 260 },
        }),
      );

      const firstCol = collections[0]?.name;
      return {
        id: `server-${connectionId}`,
        name: summary.name,
        description: `Redis · ${activeDb}`,
        mode: 'nosql',
        source: 'server',
        connectionId,
        engine: input.engine,
        databases,
        activeDatabase: activeDb,
        createdAt: summary.lastCheckedAt,
        tables: [],
        collections,
        scripts: mergeScriptsWithCustom([], connectionId, activeDb),
        starterQueries: firstCol
          ? [
              {
                id: 'redis-live-1',
                label: `Scan ${firstCol}:*`,
                mode: 'nosql',
                query: JSON.stringify({ collection: firstCol, pattern: `${firstCol}:*`, limit: 50 }, null, 2),
              },
            ]
          : [],
      };
    });
  }

  // MongoDB
  return withMongoDb(input, activeDb, async (client) => {
    const db = client.db(activeDb);
    const colInfos = await db.listCollections().toArray();
    const collections: NoSqlCollection[] = [];
    const scripts: DbScriptObject[] = [];

    for (let idx = 0; idx < colInfos.length; idx++) {
      const info = colInfos[idx];
      const colName = info.name;
      const opts =
        'options' in info && info.options && typeof info.options === 'object'
          ? (info.options as Record<string, unknown>)
          : {};

      if (info.type === 'view') {
        scripts.push({
          id: `mongo-view-${colName}`,
          name: colName,
          kind: 'pipeline',
          targetTable: String(opts.viewOn || ''),
          language: 'json',
          definition: JSON.stringify(opts, null, 2),
        });
        continue;
      }

      const col = db.collection(colName);
      const docs = await col.find({}).limit(25).toArray();
      const docCount = await col.estimatedDocumentCount();

      const validatorSchema =
        opts.validator &&
        typeof opts.validator === 'object' &&
        (opts.validator as Record<string, unknown>).$jsonSchema &&
        typeof (opts.validator as Record<string, unknown>).$jsonSchema === 'object'
          ? ((opts.validator as Record<string, unknown>).$jsonSchema as Record<string, unknown>)
          : null;

      const fieldSchema: NoSqlFieldSpec[] = [];
      if (validatorSchema && validatorSchema.properties && typeof validatorSchema.properties === 'object') {
        const reqSet = new Set(
          Array.isArray(validatorSchema.required)
            ? validatorSchema.required.map((r) => String(r))
            : [],
        );
        for (const [fName, ruleRaw] of Object.entries(
          validatorSchema.properties as Record<string, Record<string, unknown>>,
        )) {
          const bson = String(ruleRaw?.bsonType || 'string').toLowerCase();
          const mappedType =
            bson === 'number' || bson === 'int' || bson === 'double'
              ? 'Number'
              : bson === 'bool'
                ? 'Boolean'
                : bson === 'array'
                  ? 'Array'
                  : bson === 'object'
                    ? 'Object'
                    : bson === 'date'
                      ? 'Date'
                      : 'String';
          fieldSchema.push({
            name: fName,
            type: mappedType,
            length: ruleRaw?.maxLength !== undefined ? String(ruleRaw.maxLength) : undefined,
            required: reqSet.has(fName),
          });
        }
      }

      collections.push({
        name: colName,
        documents: docs,
        documentCount: docCount,
        fieldSchema: fieldSchema.length > 0 ? fieldSchema : undefined,
        position: { x: 40 + (idx % 3) * 330, y: 40 + Math.floor(idx / 3) * 260 },
      });

      if (opts.validator) {
        scripts.push({
          id: `mongo-val-${colName}`,
          name: `${colName}_validator`,
          kind: 'validator',
          targetTable: colName,
          language: 'json',
          definition: JSON.stringify(opts.validator, null, 2),
        });
      }

      const indexes = await col.indexes().catch(() => []);
      for (const ix of indexes) {
        if (ix.name === '_id_') continue;
        scripts.push({
          id: `mongo-idx-${colName}-${String(ix.name)}`,
          name: String(ix.name),
          kind: 'index',
          targetTable: colName,
          language: 'json',
          definition: JSON.stringify(ix, null, 2),
        });
      }
    }

    const firstCol = collections[0]?.name;
    return {
      id: `server-${connectionId}`,
      name: summary.name,
      description: `MongoDB · ${activeDb}`,
      mode: 'nosql',
      source: 'server',
      connectionId,
      engine: input.engine,
      databases,
      activeDatabase: activeDb,
      createdAt: summary.lastCheckedAt,
      tables: [],
      collections,
      scripts: mergeScriptsWithCustom(scripts, connectionId, activeDb),
      starterQueries: firstCol
        ? [
            {
              id: 'mongo-live-1',
              label: `Lihat ${firstCol}`,
              mode: 'nosql',
              query: JSON.stringify({ collection: firstCol, filter: {}, limit: 25 }, null, 2),
            },
          ]
        : [],
    };
  });
}

export async function executeServerQuery(
  connectionId: string,
  rawQuery: string,
  targetDatabase?: string,
): Promise<QueryResult> {
  const stored = connectionStore.get(connectionId);
  if (!stored) {
    throw new Error('Koneksi database tidak aktif.');
  }

  const start = performance.now();
  const { input } = stored;
  const adapter = getEngineAdapter(input.engine);
  const activeDb = targetDatabase || input.database;

  try {
    if (adapter === 'sqlite') {
      const dbPath = resolveSafeSqlitePath(input.filePath || input.database);
      const db = new DatabaseSync(dbPath);
      try {
        const cleaned = rawQuery.trim();
        const isReader = /^(SELECT|PRAGMA|EXPLAIN|WITH)\b/i.test(cleaned);
        if (isReader) {
          const rows = db.prepare(cleaned).all() as Record<string, unknown>[];
          const cols = rows.length > 0 ? Object.keys(rows[0]) : [];
          return {
            columns: cols,
            rows,
            message: `${rows.length} baris diambil dari SQLite.`,
            executionTimeMs: Number((performance.now() - start).toFixed(2)),
            queryType: 'select',
          };
        }
        db.exec(cleaned);
        return {
          columns: ['status'],
          rows: [{ status: 'Perintah SQL berhasil dijalankan di SQLite' }],
          message: 'Perintah SQL berhasil dijalankan di SQLite.',
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: /^(CREATE|ALTER|DROP)\b/i.test(cleaned) ? 'ddl' : 'mutation',
        };
      } finally {
        db.close();
      }
    }

    if (adapter === 'postgres') {
      return await withPgPool(input, activeDb, async (pool) => {
        const res = await pool.query(rawQuery);
        const rows = Array.isArray(res.rows) ? res.rows : [];
        const cols =
          res.fields && res.fields.length > 0
            ? res.fields.map((f) => f.name)
            : rows[0]
              ? Object.keys(rows[0])
              : [];
        return {
          columns: cols,
          rows,
          affectedRows: res.rowCount ?? rows.length,
          message: `${rows.length} baris dikembalikan oleh ${getDriverDefinition(input.engine).name}.`,
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: rows.length > 0 || cols.length > 0 ? 'select' : 'mutation',
        };
      });
    }

    if (adapter === 'mysql') {
      return await withMysqlConn(input, activeDb, async (conn) => {
        const [result, fields] = await conn.query(rawQuery);
        if (Array.isArray(result)) {
          const rows = result as Record<string, unknown>[];
          const cols =
            Array.isArray(fields) && fields.length > 0
              ? fields.map((f) => f.name)
              : rows[0]
                ? Object.keys(rows[0])
                : [];
          return {
            columns: cols,
            rows,
            message: `${rows.length} baris dikembalikan oleh ${getDriverDefinition(input.engine).name}.`,
            executionTimeMs: Number((performance.now() - start).toFixed(2)),
            queryType: 'select',
          };
        }
        const header = result as { affectedRows?: number; insertId?: number };
        return {
          columns: ['affectedRows', 'insertId'],
          rows: [{ affectedRows: header.affectedRows ?? 0, insertId: header.insertId ?? 0 }],
          affectedRows: header.affectedRows ?? 0,
          message: `${header.affectedRows ?? 0} baris terpengaruh.`,
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: 'mutation',
        };
      });
    }

    if (adapter === 'clickhouse') {
      return await withClickHouseClient(input, activeDb, async (client) => {
        const cleaned = rawQuery.trim();
        if (/^(SELECT|SHOW|DESCRIBE|WITH)\b/i.test(cleaned)) {
          const rs = await client.query({ query: cleaned, format: 'JSONEachRow' });
          const rows = await rs.json();
          const cols = rows[0] ? Object.keys(rows[0]) : [];
          return {
            columns: cols,
            rows,
            message: `${rows.length} baris dikembalikan oleh ClickHouse.`,
            executionTimeMs: Number((performance.now() - start).toFixed(2)),
            queryType: 'select',
          };
        }
        await client.command({ query: cleaned });
        return {
          columns: ['status'],
          rows: [{ status: 'Perintah ClickHouse berhasil dijalankan' }],
          message: 'Perintah ClickHouse berhasil dijalankan.',
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: 'ddl',
        };
      });
    }

    if (adapter === 'redis') {
      const parsed = JSON.parse(rawQuery.trim()) as {
        pattern?: string;
        command?: string;
        args?: string[];
        limit?: number;
      };
      return await withRedisClient(input, activeDb, async (client) => {
        if (parsed.command) {
          const res = await client.sendCommand([parsed.command, ...(parsed.args || [])]);
          return {
            columns: ['result'],
            rows: [{ result: res }],
            message: `Perintah Redis ${parsed.command} selesai.`,
            executionTimeMs: Number((performance.now() - start).toFixed(2)),
            queryType: 'nosql_find',
          };
        }
        const scanRes = await client.scan(0, {
          MATCH: parsed.pattern || '*',
          COUNT: Math.min(200, parsed.limit || 50),
        });
        const rows: Record<string, unknown>[] = [];
        for (const k of scanRes.keys) {
          const tp = await client.type(k);
          let val: unknown = null;
          if (tp === 'string') val = await client.get(k);
          else if (tp === 'hash') val = await client.hGetAll(k);
          rows.push({ _id: k, type: tp, value: val });
        }
        return {
          columns: ['_id', 'type', 'value'],
          rows,
          message: `${rows.length} key Redis ditemukan.`,
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: 'nosql_find',
        };
      });
    }

    // MongoDB
    const jsonText = rawQuery.trim();
    if (jsonText.includes('$where') || jsonText.includes('$function')) {
      throw new Error('Operator JavaScript ($where / $function) tidak diizinkan demi keamanan.');
    }
    const parsed = JSON.parse(jsonText) as {
      collection?: string;
      filter?: Record<string, unknown>;
      projection?: Record<string, 0 | 1>;
      sort?: Record<string, 1 | -1>;
      limit?: number;
      pipeline?: Record<string, unknown>[];
    };
    if (!parsed.collection) {
      throw new Error('Query MongoDB harus menyertakan field "collection".');
    }

    return await withMongoDb(input, activeDb, async (client, dbName) => {
      const col = client.db(dbName).collection(parsed.collection!);
      if (Array.isArray(parsed.pipeline)) {
        const docs = await col.aggregate(parsed.pipeline).toArray();
        const cols = Array.from(new Set(docs.flatMap((d) => Object.keys(d))));
        return {
          columns: cols,
          rows: docs,
          message: `${docs.length} dokumen dikembalikan oleh pipeline MongoDB (${dbName}).`,
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: 'nosql_aggregate',
        };
      }

      const cursor = col.find(parsed.filter || {});
      if (parsed.projection) cursor.project(parsed.projection);
      if (parsed.sort) cursor.sort(parsed.sort);
      cursor.limit(Math.min(500, parsed.limit || 50));
      const docs = await cursor.toArray();
      const cols = Array.from(new Set(docs.flatMap((d) => Object.keys(d))));
      return {
        columns: cols,
        rows: docs,
        message: `${docs.length} dokumen dikembalikan oleh MongoDB (${dbName}).`,
        executionTimeMs: Number((performance.now() - start).toFixed(2)),
        queryType: 'nosql_find',
      };
    });
  } catch (err) {
    return {
      columns: [],
      rows: [],
      message: 'Eksekusi ke server database gagal.',
      executionTimeMs: Number((performance.now() - start).toFixed(2)),
      queryType: getEngineMode(input.engine) === 'nosql' ? 'nosql_find' : 'select',
      error: err instanceof Error ? err.message : 'Kesalahan koneksi/query database.',
    };
  }
}

function sqliteAlterTableRebuild(
  db: DatabaseSync,
  tableName: string,
  newTableName: string | undefined,
  columns: SqlColumnDraft[],
) {
  const safeOld = assertSafeIdentifier(tableName, 'Nama tabel');
  const safeNew = newTableName
    ? assertSafeIdentifier(newTableName, 'Nama tabel baru')
    : safeOld;
  if (!columns || columns.length === 0) {
    throw new Error('Tabel minimal harus memiliki 1 kolom.');
  }

  const existingCols = db
    .prepare(`PRAGMA table_info(${quoteIdent(safeOld, 'sqlite')})`)
    .all() as { name: string }[];
  const existingSet = new Set(existingCols.map((c) => c.name));

  const tempName = `__tmp_rebuild_${safeOld}_${Date.now().toString(36)}`;
  const createTempSql = buildCreateTableSql(tempName, columns, 'sqlite');

  const copyPairs: { dest: string; src: string }[] = [];
  for (const col of columns) {
    const destName = assertSafeIdentifier(col.name, 'Nama kolom');
    const srcCandidate = col.previousName || col.name;
    if (existingSet.has(srcCandidate)) {
      copyPairs.push({ dest: destName, src: srcCandidate });
    }
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN TRANSACTION;');
  try {
    db.exec(createTempSql);
    if (copyPairs.length > 0) {
      const destCols = copyPairs.map((p) => quoteIdent(p.dest, 'sqlite')).join(', ');
      const srcCols = copyPairs.map((p) => quoteIdent(p.src, 'sqlite')).join(', ');
      db.exec(
        `INSERT INTO ${quoteIdent(tempName, 'sqlite')} (${destCols}) SELECT ${srcCols} FROM ${quoteIdent(safeOld, 'sqlite')};`,
      );
    }
    db.exec(`DROP TABLE ${quoteIdent(safeOld, 'sqlite')};`);
    db.exec(
      `ALTER TABLE ${quoteIdent(tempName, 'sqlite')} RENAME TO ${quoteIdent(safeNew, 'sqlite')};`,
    );
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback error
    }
    throw err;
  } finally {
    try {
      db.exec('PRAGMA foreign_keys = ON;');
    } catch {
      // ignore
    }
  }
}

function toSqliteBindValue(val: unknown): string | number | bigint | Uint8Array | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number' || typeof val === 'bigint' || val instanceof Uint8Array) return val;
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function toPgMysqlBindValue(val: unknown): unknown {
  if (val === undefined) return null;
  if (val !== null && typeof val === 'object') return JSON.stringify(val);
  return val;
}

function formatClickHouseLiteral(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  const s = typeof val === 'object' ? JSON.stringify(val) : String(val);
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

export async function mutateSqlServerSchema(
  connectionId: string,
  payload: SqlSchemaMutationPayload,
  targetDatabase?: string,
): Promise<{ message: string; project: DatabaseProject }> {
  const stored = connectionStore.get(connectionId);
  if (!stored) {
    throw new Error('Koneksi server database tidak ditemukan.');
  }

  const { input } = stored;
  const adapter = getEngineAdapter(input.engine);
  const activeDb = targetDatabase || input.database;

  if (adapter === 'mongodb' || adapter === 'redis' || adapter === 'files') {
    throw new Error('Mutasi skema SQL hanya tersedia untuk koneksi database SQL.');
  }

  const dialect = adapter as 'sqlite' | 'postgres' | 'mysql' | 'clickhouse';
  let message = 'Skema SQL berhasil diperbarui.';

  if (adapter === 'sqlite') {
    const dbPath = resolveSafeSqlitePath(input.filePath || input.database);
    const db = new DatabaseSync(dbPath);
    try {
      if (payload.action === 'createTable') {
        const sql = buildCreateTableSql(payload.tableName, payload.columns, 'sqlite');
        db.exec(sql);
        message = `Tabel "${payload.tableName}" berhasil dibuat di SQLite.`;
      } else if (payload.action === 'alterTable') {
        sqliteAlterTableRebuild(db, payload.tableName, payload.newTableName, payload.columns);
        message = `Tabel "${payload.newTableName || payload.tableName}" berhasil diperbarui di SQLite.`;
      } else if (payload.action === 'dropTable') {
        db.exec(buildDropTableSql(payload.tableName, 'sqlite'));
        message = `Tabel "${payload.tableName}" dihapus dari SQLite.`;
      } else if (payload.action === 'insertRow') {
        const safeTbl = quoteIdent(payload.tableName, 'sqlite');
        const entries = Object.entries(payload.row).filter(([, v]) => v !== undefined);
        if (entries.length === 0) {
          db.exec(`INSERT INTO ${safeTbl} DEFAULT VALUES;`);
        } else {
          const colsSql = entries.map(([k]) => quoteIdent(k, 'sqlite')).join(', ');
          const placeholders = entries.map(() => '?').join(', ');
          const vals = entries.map(([, v]) => toSqliteBindValue(v));
          db.prepare(`INSERT INTO ${safeTbl} (${colsSql}) VALUES (${placeholders})`).run(...vals);
        }
        message = `1 baris ditambahkan ke tabel "${payload.tableName}" di SQLite.`;
      } else if (payload.action === 'updateRow') {
        const safeTbl = quoteIdent(payload.tableName, 'sqlite');
        const setEntries = Object.entries(payload.row).filter(([, v]) => v !== undefined);
        if (setEntries.length === 0) {
          throw new Error('Tidak ada kolom yang diperbarui.');
        }
        const setSql = setEntries.map(([k]) => `${quoteIdent(k, 'sqlite')} = ?`).join(', ');
        const setVals = setEntries.map(([, v]) => toSqliteBindValue(v));

        const keyEntries = Object.entries(payload.keyColumns || {});
        if (keyEntries.length > 0) {
          const whereParts: string[] = [];
          const whereVals: (string | number | bigint | Uint8Array | null)[] = [];
          for (const [k, v] of keyEntries) {
            if (v === null || v === undefined) {
              whereParts.push(`${quoteIdent(k, 'sqlite')} IS NULL`);
            } else {
              whereParts.push(`${quoteIdent(k, 'sqlite')} = ?`);
              whereVals.push(toSqliteBindValue(v));
            }
          }
          db.prepare(
            `UPDATE ${safeTbl} SET ${setSql} WHERE rowid = (SELECT rowid FROM ${safeTbl} WHERE ${whereParts.join(' AND ')} LIMIT 1)`,
          ).run(...setVals, ...whereVals);
        } else {
          const offset = Math.max(0, payload.rowIndex ?? 0);
          db.prepare(
            `UPDATE ${safeTbl} SET ${setSql} WHERE rowid = (SELECT rowid FROM ${safeTbl} LIMIT 1 OFFSET ?)`,
          ).run(...setVals, offset);
        }
        message = `Baris pada tabel "${payload.tableName}" berhasil diperbarui di SQLite.`;
      } else if (payload.action === 'deleteRow') {
        const safeTbl = quoteIdent(payload.tableName, 'sqlite');
        const keyEntries = Object.entries(payload.keyColumns || {});
        if (keyEntries.length > 0) {
          const whereParts: string[] = [];
          const whereVals: (string | number | bigint | Uint8Array | null)[] = [];
          for (const [k, v] of keyEntries) {
            if (v === null || v === undefined) {
              whereParts.push(`${quoteIdent(k, 'sqlite')} IS NULL`);
            } else {
              whereParts.push(`${quoteIdent(k, 'sqlite')} = ?`);
              whereVals.push(toSqliteBindValue(v));
            }
          }
          db.prepare(
            `DELETE FROM ${safeTbl} WHERE rowid = (SELECT rowid FROM ${safeTbl} WHERE ${whereParts.join(' AND ')} LIMIT 1)`,
          ).run(...whereVals);
        } else {
          const offset = Math.max(0, payload.rowIndex ?? 0);
          db.prepare(
            `DELETE FROM ${safeTbl} WHERE rowid = (SELECT rowid FROM ${safeTbl} LIMIT 1 OFFSET ?)`,
          ).run(offset);
        }
        message = `1 baris dihapus dari tabel "${payload.tableName}" di SQLite.`;
      } else {
        db.exec('BEGIN TRANSACTION;');
        try {
          for (const dropTbl of payload.dropTables || []) {
            db.exec(buildDropTableSql(dropTbl, 'sqlite'));
          }
          for (const tbl of payload.createTables) {
            if (tbl.columns.length > 0) {
              db.exec(buildCreateTableSql(tbl.name, tbl.columns, 'sqlite'));
            }
          }
          for (const addCol of payload.addColumns) {
            const safeTbl = quoteIdent(addCol.tableName, 'sqlite');
            const colSql = buildColumnDefinitionSql(
              { ...addCol.column, primaryKey: false },
              'sqlite',
            );
            db.exec(`ALTER TABLE ${safeTbl} ADD COLUMN ${colSql};`);
          }
          db.exec('COMMIT;');
        } catch (err) {
          try {
            db.exec('ROLLBACK;');
          } catch {
            // ignore
          }
          throw err;
        }

        if (payload.updateColumns && payload.updateColumns.length > 0) {
          const grouped = new Map<string, SqlColumnDraft[]>();
          for (const uc of payload.updateColumns) {
            if (!grouped.has(uc.tableName)) grouped.set(uc.tableName, []);
            grouped.get(uc.tableName)!.push(uc.column);
          }
          for (const [tblName, updates] of grouped.entries()) {
            const safeIdent = quoteIdent(tblName, 'sqlite');
            const colsRaw = db.prepare(`PRAGMA table_info(${safeIdent})`).all() as {
              name: string;
              type: string;
              notnull: number;
              pk: number;
            }[];
            const fksRaw = db.prepare(`PRAGMA foreign_key_list(${safeIdent})`).all() as {
              table: string;
              from: string;
              to: string;
            }[];
            const mergedCols: SqlColumnDraft[] = colsRaw.map((c) => {
              const upd = updates.find((u) => u.name.toLowerCase() === c.name.toLowerCase());
              if (upd) return { ...upd, previousName: c.name };
              const fk = fksRaw.find((f) => f.from === c.name);
              const parsed = parseColumnTypeSpec(c.type || 'TEXT');
              return {
                name: c.name,
                previousName: c.name,
                type: parsed.baseType,
                length: parsed.length || undefined,
                primaryKey: c.pk > 0,
                nullable: c.notnull === 0,
                references: fk ? { table: fk.table, column: fk.to } : undefined,
              };
            });
            sqliteAlterTableRebuild(db, tblName, tblName, mergedCols);
          }
        }

        message = `DBML diterapkan: +${payload.createTables.length} tabel baru, +${payload.addColumns.length} kolom baru${(payload.updateColumns?.length || 0) > 0 ? `, ~${payload.updateColumns!.length} kolom diperbarui` : ''}.`;
      }
    } finally {
      db.close();
    }
  } else if (adapter === 'postgres') {
    await withPgPool(input, activeDb, async (pool) => {
      if (payload.action === 'createTable') {
        await pool.query(buildCreateTableSql(payload.tableName, payload.columns, 'postgres'));
        message = `Tabel "${payload.tableName}" berhasil dibuat di PostgreSQL.`;
      } else if (payload.action === 'dropTable') {
        await pool.query(buildDropTableSql(payload.tableName, 'postgres'));
        message = `Tabel "${payload.tableName}" dihapus dari PostgreSQL.`;
      } else if (payload.action === 'insertRow') {
        const safeTbl = quoteIdent(payload.tableName, 'postgres');
        const entries = Object.entries(payload.row).filter(([, v]) => v !== undefined);
        if (entries.length === 0) {
          await pool.query(`INSERT INTO ${safeTbl} DEFAULT VALUES`);
        } else {
          const colsSql = entries.map(([k]) => quoteIdent(k, 'postgres')).join(', ');
          const paramsSql = entries.map((_, i) => `$${i + 1}`).join(', ');
          await pool.query(
            `INSERT INTO ${safeTbl} (${colsSql}) VALUES (${paramsSql})`,
            entries.map(([, v]) => toPgMysqlBindValue(v)),
          );
        }
        message = `1 baris ditambahkan ke tabel "${payload.tableName}" di PostgreSQL.`;
      } else if (payload.action === 'updateRow') {
        const safeTbl = quoteIdent(payload.tableName, 'postgres');
        const setEntries = Object.entries(payload.row).filter(([, v]) => v !== undefined);
        if (setEntries.length === 0) throw new Error('Tidak ada kolom yang diperbarui.');
        const params: unknown[] = [];
        const setSql = setEntries
          .map(([k, v]) => {
            params.push(toPgMysqlBindValue(v));
            return `${quoteIdent(k, 'postgres')} = $${params.length}`;
          })
          .join(', ');
        const keyEntries = Object.entries(payload.keyColumns || {});
        if (keyEntries.length > 0) {
          const whereParts = keyEntries.map(([k, v]) => {
            if (v === null || v === undefined) return `${quoteIdent(k, 'postgres')} IS NULL`;
            params.push(toPgMysqlBindValue(v));
            return `${quoteIdent(k, 'postgres')} = $${params.length}`;
          });
          await pool.query(
            `UPDATE ${safeTbl} SET ${setSql} WHERE ctid = (SELECT ctid FROM ${safeTbl} WHERE ${whereParts.join(' AND ')} LIMIT 1)`,
            params,
          );
        } else {
          params.push(Math.max(0, payload.rowIndex ?? 0));
          await pool.query(
            `UPDATE ${safeTbl} SET ${setSql} WHERE ctid = (SELECT ctid FROM ${safeTbl} LIMIT 1 OFFSET $${params.length})`,
            params,
          );
        }
        message = `Baris pada tabel "${payload.tableName}" diperbarui di PostgreSQL.`;
      } else if (payload.action === 'deleteRow') {
        const safeTbl = quoteIdent(payload.tableName, 'postgres');
        const params: unknown[] = [];
        const keyEntries = Object.entries(payload.keyColumns || {});
        if (keyEntries.length > 0) {
          const whereParts = keyEntries.map(([k, v]) => {
            if (v === null || v === undefined) return `${quoteIdent(k, 'postgres')} IS NULL`;
            params.push(toPgMysqlBindValue(v));
            return `${quoteIdent(k, 'postgres')} = $${params.length}`;
          });
          await pool.query(
            `DELETE FROM ${safeTbl} WHERE ctid = (SELECT ctid FROM ${safeTbl} WHERE ${whereParts.join(' AND ')} LIMIT 1)`,
            params,
          );
        } else {
          params.push(Math.max(0, payload.rowIndex ?? 0));
          await pool.query(
            `DELETE FROM ${safeTbl} WHERE ctid = (SELECT ctid FROM ${safeTbl} LIMIT 1 OFFSET $${params.length})`,
            params,
          );
        }
        message = `1 baris dihapus dari tabel "${payload.tableName}" di PostgreSQL.`;
      } else if (payload.action === 'alterTable') {
        let curTable = assertSafeIdentifier(payload.tableName, 'Nama tabel');
        if (payload.newTableName && payload.newTableName !== curTable) {
          const nextSafe = assertSafeIdentifier(payload.newTableName, 'Nama tabel baru');
          await pool.query(
            `ALTER TABLE ${quoteIdent(curTable, 'postgres')} RENAME TO ${quoteIdent(nextSafe, 'postgres')};`,
          );
          curTable = nextSafe;
        }
        const colRes = await pool.query(
          `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
          [curTable],
        );
        const existingNames = new Set(colRes.rows.map((r) => String(r.column_name)));
        const keptNames = new Set<string>();

        for (const col of payload.columns) {
          const safeCol = assertSafeIdentifier(col.name, 'Nama kolom');
          if (col.previousName && existingNames.has(col.previousName) && col.previousName !== safeCol) {
            await pool.query(
              `ALTER TABLE ${quoteIdent(curTable, 'postgres')} RENAME COLUMN ${quoteIdent(col.previousName, 'postgres')} TO ${quoteIdent(safeCol, 'postgres')};`,
            );
            existingNames.delete(col.previousName);
            existingNames.add(safeCol);
          }
          if (!existingNames.has(safeCol)) {
            await pool.query(
              `ALTER TABLE ${quoteIdent(curTable, 'postgres')} ADD COLUMN ${buildColumnDefinitionSql({ ...col, primaryKey: false }, 'postgres')};`,
            );
          } else {
            const formatted = formatColumnType(col.type, col.length);
            const safeFormatted = formatted === 'DATETIME' ? 'TIMESTAMP' : formatted === 'BLOB' ? 'BYTEA' : formatted;
            if (!col.primaryKey) {
              await pool.query(
                `ALTER TABLE ${quoteIdent(curTable, 'postgres')} ALTER COLUMN ${quoteIdent(safeCol, 'postgres')} TYPE ${safeFormatted};`,
              );
            }
          }
          keptNames.add(safeCol);
        }

        for (const oldName of existingNames) {
          if (!keptNames.has(oldName)) {
            await pool.query(
              `ALTER TABLE ${quoteIdent(curTable, 'postgres')} DROP COLUMN ${quoteIdent(oldName, 'postgres')};`,
            );
          }
        }
        message = `Struktur tabel "${curTable}" diperbarui di PostgreSQL.`;
      } else {
        for (const dropTbl of payload.dropTables || []) {
          await pool.query(buildDropTableSql(dropTbl, 'postgres'));
        }
        for (const tbl of payload.createTables) {
          if (tbl.columns.length > 0) {
            await pool.query(buildCreateTableSql(tbl.name, tbl.columns, 'postgres'));
          }
        }
        for (const addCol of payload.addColumns) {
          await pool.query(
            `ALTER TABLE ${quoteIdent(addCol.tableName, 'postgres')} ADD COLUMN ${buildColumnDefinitionSql({ ...addCol.column, primaryKey: false }, 'postgres')};`,
          );
        }
        for (const updCol of payload.updateColumns || []) {
          const safeTbl = quoteIdent(updCol.tableName, 'postgres');
          const safeCol = quoteIdent(updCol.column.name, 'postgres');
          const formatted = formatColumnType(updCol.column.type, updCol.column.length);
          const safeFormatted = formatted === 'DATETIME' ? 'TIMESTAMP' : formatted === 'BLOB' ? 'BYTEA' : formatted;
          if (!updCol.column.primaryKey) {
            await pool
              .query(`ALTER TABLE ${safeTbl} ALTER COLUMN ${safeCol} TYPE ${safeFormatted};`)
              .catch(() => {});
          }
          if (updCol.column.references) {
            await pool
              .query(
                `ALTER TABLE ${safeTbl} ADD FOREIGN KEY (${safeCol}) REFERENCES ${quoteIdent(updCol.column.references.table, 'postgres')}(${quoteIdent(updCol.column.references.column, 'postgres')});`,
              )
              .catch(() => {});
          }
        }
        message = `DBML diterapkan ke PostgreSQL: +${payload.createTables.length} tabel, +${payload.addColumns.length} kolom.`;
      }
    });
  } else if (adapter === 'mysql') {
    await withMysqlConn(input, activeDb, async (conn) => {
      if (payload.action === 'createTable') {
        await conn.query(buildCreateTableSql(payload.tableName, payload.columns, 'mysql'));
        message = `Tabel "${payload.tableName}" berhasil dibuat di MySQL.`;
      } else if (payload.action === 'dropTable') {
        await conn.query(buildDropTableSql(payload.tableName, 'mysql'));
        message = `Tabel "${payload.tableName}" dihapus dari MySQL.`;
      } else if (payload.action === 'insertRow') {
        const safeTbl = quoteIdent(payload.tableName, 'mysql');
        const entries = Object.entries(payload.row).filter(([, v]) => v !== undefined);
        const colsSql = entries.map(([k]) => quoteIdent(k, 'mysql')).join(', ');
        const placeholders = entries.map(() => '?').join(', ');
        await conn.query(
          `INSERT INTO ${safeTbl} (${colsSql}) VALUES (${placeholders})`,
          entries.map(([, v]) => toPgMysqlBindValue(v)),
        );
        message = `1 baris ditambahkan ke tabel "${payload.tableName}" di MySQL.`;
      } else if (payload.action === 'updateRow') {
        const safeTbl = quoteIdent(payload.tableName, 'mysql');
        const setEntries = Object.entries(payload.row).filter(([, v]) => v !== undefined);
        if (setEntries.length === 0) throw new Error('Tidak ada kolom yang diperbarui.');
        const params: unknown[] = setEntries.map(([, v]) => toPgMysqlBindValue(v));
        const setSql = setEntries.map(([k]) => `${quoteIdent(k, 'mysql')} = ?`).join(', ');
        const keyEntries = Object.entries(payload.keyColumns || {});
        if (keyEntries.length === 0) {
          throw new Error('Pilih tabel dengan kolom unik/kunci untuk memperbarui baris di MySQL.');
        }
        const whereParts = keyEntries.map(([k, v]) => {
          if (v === null || v === undefined) return `${quoteIdent(k, 'mysql')} IS NULL`;
          params.push(toPgMysqlBindValue(v));
          return `${quoteIdent(k, 'mysql')} = ?`;
        });
        await conn.query(
          `UPDATE ${safeTbl} SET ${setSql} WHERE ${whereParts.join(' AND ')} LIMIT 1`,
          params,
        );
        message = `Baris pada tabel "${payload.tableName}" diperbarui di MySQL.`;
      } else if (payload.action === 'deleteRow') {
        const safeTbl = quoteIdent(payload.tableName, 'mysql');
        const keyEntries = Object.entries(payload.keyColumns || {});
        if (keyEntries.length === 0) {
          throw new Error('Key kolom diperlukan untuk menghapus baris di MySQL.');
        }
        const params: unknown[] = [];
        const whereParts = keyEntries.map(([k, v]) => {
          if (v === null || v === undefined) return `${quoteIdent(k, 'mysql')} IS NULL`;
          params.push(toPgMysqlBindValue(v));
          return `${quoteIdent(k, 'mysql')} = ?`;
        });
        await conn.query(
          `DELETE FROM ${safeTbl} WHERE ${whereParts.join(' AND ')} LIMIT 1`,
          params,
        );
        message = `1 baris dihapus dari tabel "${payload.tableName}" di MySQL.`;
      } else if (payload.action === 'alterTable') {
        let curTable = assertSafeIdentifier(payload.tableName, 'Nama tabel');
        if (payload.newTableName && payload.newTableName !== curTable) {
          const nextSafe = assertSafeIdentifier(payload.newTableName, 'Nama tabel baru');
          await conn.query(
            `RENAME TABLE ${quoteIdent(curTable, 'mysql')} TO ${quoteIdent(nextSafe, 'mysql')};`,
          );
          curTable = nextSafe;
        }
        const [colRows] = await conn.query(
          `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
          [activeDb, curTable],
        );
        const existingNames = new Set(
          (colRows as Record<string, unknown>[]).map((r) => String(r.COLUMN_NAME)),
        );
        const keptNames = new Set<string>();

        for (const col of payload.columns) {
          const safeCol = assertSafeIdentifier(col.name, 'Nama kolom');
          if (col.previousName && existingNames.has(col.previousName) && col.previousName !== safeCol) {
            await conn.query(
              `ALTER TABLE ${quoteIdent(curTable, 'mysql')} CHANGE COLUMN ${quoteIdent(col.previousName, 'mysql')} ${buildColumnDefinitionSql(col, 'mysql')};`,
            );
            existingNames.delete(col.previousName);
            existingNames.add(safeCol);
          } else if (!existingNames.has(safeCol)) {
            await conn.query(
              `ALTER TABLE ${quoteIdent(curTable, 'mysql')} ADD COLUMN ${buildColumnDefinitionSql({ ...col, primaryKey: false }, 'mysql')};`,
            );
          } else if (!col.primaryKey) {
            await conn.query(
              `ALTER TABLE ${quoteIdent(curTable, 'mysql')} MODIFY COLUMN ${buildColumnDefinitionSql(col, 'mysql')};`,
            );
          }
          keptNames.add(safeCol);
        }
        for (const oldName of existingNames) {
          if (!keptNames.has(oldName)) {
            await conn.query(
              `ALTER TABLE ${quoteIdent(curTable, 'mysql')} DROP COLUMN ${quoteIdent(oldName, 'mysql')};`,
            );
          }
        }
        message = `Struktur tabel "${curTable}" diperbarui di MySQL.`;
      } else {
        for (const dropTbl of payload.dropTables || []) {
          await conn.query(buildDropTableSql(dropTbl, 'mysql'));
        }
        for (const tbl of payload.createTables) {
          if (tbl.columns.length > 0) {
            await conn.query(buildCreateTableSql(tbl.name, tbl.columns, 'mysql'));
          }
        }
        for (const addCol of payload.addColumns) {
          await conn.query(
            `ALTER TABLE ${quoteIdent(addCol.tableName, 'mysql')} ADD COLUMN ${buildColumnDefinitionSql({ ...addCol.column, primaryKey: false }, 'mysql')};`,
          );
        }
        for (const updCol of payload.updateColumns || []) {
          if (!updCol.column.primaryKey) {
            await conn
              .query(
                `ALTER TABLE ${quoteIdent(updCol.tableName, 'mysql')} MODIFY COLUMN ${buildColumnDefinitionSql(updCol.column, 'mysql')};`,
              )
              .catch(() => {});
          }
        }
        message = `DBML diterapkan ke MySQL: +${payload.createTables.length} tabel, +${payload.addColumns.length} kolom.`;
      }
    });
  } else if (adapter === 'clickhouse') {
    await withClickHouseClient(input, activeDb, async (client) => {
      if (payload.action === 'createTable') {
        await client.command({
          query: buildCreateTableSql(payload.tableName, payload.columns, dialect),
        });
        message = `Tabel "${payload.tableName}" dibuat di ClickHouse.`;
      } else if (payload.action === 'dropTable') {
        await client.command({
          query: buildDropTableSql(payload.tableName, dialect),
        });
        message = `Tabel "${payload.tableName}" dihapus dari ClickHouse.`;
      } else if (payload.action === 'insertRow') {
        const safeTbl = quoteIdent(payload.tableName, 'clickhouse');
        const entries = Object.entries(payload.row).filter(([, v]) => v !== undefined);
        const colsSql = entries.map(([k]) => quoteIdent(k, 'clickhouse')).join(', ');
        const valsSql = entries.map(([, v]) => formatClickHouseLiteral(v)).join(', ');
        await client.command({ query: `INSERT INTO ${safeTbl} (${colsSql}) VALUES (${valsSql})` });
        message = `1 baris ditambahkan ke "${payload.tableName}" di ClickHouse.`;
      } else if (payload.action === 'updateRow') {
        const safeTbl = quoteIdent(payload.tableName, 'clickhouse');
        const setEntries = Object.entries(payload.row).filter(([, v]) => v !== undefined);
        const keyEntries = Object.entries(payload.keyColumns || {});
        if (keyEntries.length === 0) throw new Error('Key kolom wajib ada untuk mutasi ClickHouse.');
        const setSql = setEntries
          .map(([k, v]) => `${quoteIdent(k, 'clickhouse')} = ${formatClickHouseLiteral(v)}`)
          .join(', ');
        const whereSql = keyEntries
          .map(([k, v]) =>
            v === null || v === undefined
              ? `${quoteIdent(k, 'clickhouse')} IS NULL`
              : `${quoteIdent(k, 'clickhouse')} = ${formatClickHouseLiteral(v)}`,
          )
          .join(' AND ');
        await client.command({ query: `ALTER TABLE ${safeTbl} UPDATE ${setSql} WHERE ${whereSql}` });
        message = `Mutasi UPDATE dikirim ke ClickHouse.`;
      } else if (payload.action === 'deleteRow') {
        const safeTbl = quoteIdent(payload.tableName, 'clickhouse');
        const keyEntries = Object.entries(payload.keyColumns || {});
        if (keyEntries.length === 0) throw new Error('Key kolom wajib ada untuk menghapus di ClickHouse.');
        const whereSql = keyEntries
          .map(([k, v]) =>
            v === null || v === undefined
              ? `${quoteIdent(k, 'clickhouse')} IS NULL`
              : `${quoteIdent(k, 'clickhouse')} = ${formatClickHouseLiteral(v)}`,
          )
          .join(' AND ');
        await client.command({ query: `ALTER TABLE ${safeTbl} DELETE WHERE ${whereSql}` });
        message = `Mutasi DELETE dikirim ke ClickHouse.`;
      } else if (payload.action === 'applyDbmlPlan') {
        for (const dropTbl of payload.dropTables || []) {
          await client.command({ query: buildDropTableSql(dropTbl, dialect) });
        }
        for (const tbl of payload.createTables) {
          if (tbl.columns.length > 0) {
            await client.command({ query: buildCreateTableSql(tbl.name, tbl.columns, dialect) });
          }
        }
        for (const addCol of payload.addColumns) {
          await client.command({
            query: `ALTER TABLE ${quoteIdent(addCol.tableName, 'clickhouse')} ADD COLUMN ${buildColumnDefinitionSql(addCol.column, 'clickhouse')};`,
          });
        }
        message = `DBML diterapkan ke ClickHouse.`;
      }
    });
  }

  const project = await introspectConnection(connectionId, activeDb);
  return { message, project };
}

export async function mutateServerScript(
  connectionId: string,
  payload: ScriptMutationPayload,
  targetDatabase?: string,
): Promise<{ message: string; project: DatabaseProject }> {
  const stored = connectionStore.get(connectionId);
  if (!stored) {
    throw new Error('Koneksi server database tidak ditemukan.');
  }
  const { input } = stored;
  const adapter = getEngineAdapter(input.engine);
  const activeDb = targetDatabase || input.database;
  let message = 'Skrip objek database berhasil diperbarui.';

  if (adapter === 'sqlite') {
    const dbPath = resolveSafeSqlitePath(input.filePath || input.database);
    const db = new DatabaseSync(dbPath);
    try {
      if (payload.action === 'saveScript') {
        const cleanName = assertSafeIdentifier(payload.script.name, 'Nama objek skrip');
        const def = payload.script.definition.trim();
        if (!def) throw new Error('Definisi skrip tidak boleh kosong.');
        if (payload.script.kind === 'view' || payload.script.kind === 'trigger') {
          const dropKw = payload.script.kind === 'view' ? 'VIEW' : 'TRIGGER';
          db.exec(`DROP ${dropKw} IF EXISTS ${quoteIdent(cleanName, 'sqlite')};`);
          db.exec(def);
          message = `${dropKw} "${cleanName}" diterapkan di SQLite.`;
        } else {
          upsertCustomScript(connectionId, activeDb, { ...payload.script, name: cleanName });
          message = `${payload.script.kind.toUpperCase()} "${cleanName}" disimpan ke katalog skrip koneksi.`;
        }
      } else {
        const cleanName = assertSafeIdentifier(payload.name, 'Nama objek skrip');
        removeCustomScript(connectionId, activeDb, payload.scriptId, payload.kind, cleanName);
        if (payload.kind === 'view' || payload.kind === 'trigger') {
          const dropKw = payload.kind === 'view' ? 'VIEW' : 'TRIGGER';
          db.exec(`DROP ${dropKw} IF EXISTS ${quoteIdent(cleanName, 'sqlite')};`);
        }
        message = `${payload.kind.toUpperCase()} "${cleanName}" dihapus.`;
      }
    } finally {
      db.close();
    }
  } else if (adapter === 'postgres') {
    await withPgPool(input, activeDb, async (pool) => {
      if (payload.action === 'saveScript') {
        const cleanName = assertSafeIdentifier(payload.script.name, 'Nama objek skrip');
        const def = payload.script.definition.trim();
        if (!def) throw new Error('Definisi skrip tidak boleh kosong.');
        if (payload.script.kind === 'trigger' && payload.script.targetTable) {
          await pool
            .query(`DROP TRIGGER IF EXISTS ${quoteIdent(cleanName, 'postgres')} ON ${quoteIdent(payload.script.targetTable, 'postgres')};`)
            .catch(() => {});
        }
        await pool.query(def);
        message = `${payload.script.kind.toUpperCase()} "${cleanName}" berhasil diterapkan di PostgreSQL.`;
      } else {
        const cleanName = assertSafeIdentifier(payload.name, 'Nama objek skrip');
        removeCustomScript(connectionId, activeDb, payload.scriptId, payload.kind, cleanName);
        if (payload.kind === 'view') {
          await pool.query(`DROP VIEW IF EXISTS ${quoteIdent(cleanName, 'postgres')};`);
        } else if (payload.kind === 'trigger' && payload.targetTable) {
          await pool.query(
            `DROP TRIGGER IF EXISTS ${quoteIdent(cleanName, 'postgres')} ON ${quoteIdent(payload.targetTable, 'postgres')};`,
          );
        } else if (payload.kind === 'procedure') {
          await pool.query(`DROP PROCEDURE IF EXISTS ${quoteIdent(cleanName, 'postgres')};`);
        } else if (payload.kind === 'function') {
          await pool.query(`DROP FUNCTION IF EXISTS ${quoteIdent(cleanName, 'postgres')};`);
        }
        message = `${payload.kind.toUpperCase()} "${cleanName}" dihapus dari PostgreSQL.`;
      }
    });
  } else if (adapter === 'mysql') {
    await withMysqlConn(input, activeDb, async (conn) => {
      if (payload.action === 'saveScript') {
        const cleanName = assertSafeIdentifier(payload.script.name, 'Nama objek skrip');
        const def = payload.script.definition.trim();
        if (!def) throw new Error('Definisi skrip tidak boleh kosong.');
        const dropKw = payload.script.kind.toUpperCase();
        if (['VIEW', 'TRIGGER', 'PROCEDURE', 'FUNCTION'].includes(dropKw)) {
          await conn.query(`DROP ${dropKw} IF EXISTS ${quoteIdent(cleanName, 'mysql')}`).catch(() => {});
        }
        await conn.query(def);
        message = `${dropKw} "${cleanName}" berhasil diterapkan di MySQL.`;
      } else {
        const cleanName = assertSafeIdentifier(payload.name, 'Nama objek skrip');
        removeCustomScript(connectionId, activeDb, payload.scriptId, payload.kind, cleanName);
        const dropKw = payload.kind.toUpperCase();
        if (['VIEW', 'TRIGGER', 'PROCEDURE', 'FUNCTION'].includes(dropKw)) {
          await conn.query(`DROP ${dropKw} IF EXISTS ${quoteIdent(cleanName, 'mysql')}`);
        }
        message = `${dropKw} "${cleanName}" dihapus dari MySQL.`;
      }
    });
  } else if (adapter === 'clickhouse') {
    await withClickHouseClient(input, activeDb, async (client) => {
      if (payload.action === 'saveScript') {
        const cleanName = assertSafeIdentifier(payload.script.name, 'Nama objek skrip');
        const def = payload.script.definition.trim();
        if (!def) throw new Error('Definisi skrip tidak boleh kosong.');
        if (payload.script.kind === 'view') {
          await client.command({ query: def });
          message = `VIEW "${cleanName}" diterapkan di ClickHouse.`;
        } else {
          upsertCustomScript(connectionId, activeDb, { ...payload.script, name: cleanName });
          message = `${payload.script.kind.toUpperCase()} "${cleanName}" disimpan.`;
        }
      } else {
        const cleanName = assertSafeIdentifier(payload.name, 'Nama objek skrip');
        removeCustomScript(connectionId, activeDb, payload.scriptId, payload.kind, cleanName);
        if (payload.kind === 'view') {
          await client.command({ query: `DROP VIEW IF EXISTS ${quoteIdent(cleanName, 'clickhouse')}` });
        }
        message = `${payload.kind.toUpperCase()} "${cleanName}" dihapus.`;
      }
    });
  } else if (adapter === 'mongodb') {
    await withMongoDb(input, activeDb, async (client, dbName) => {
      const db = client.db(dbName);
      if (payload.action === 'saveScript') {
        const cleanName = assertSafeIdentifier(payload.script.name, 'Nama skrip');
        const parsed = JSON.parse(payload.script.definition) as Record<string, unknown>;
        const targetCol = payload.script.targetTable || (typeof parsed.collection === 'string' ? parsed.collection : '');

        if (payload.script.kind === 'validator' && targetCol) {
          await db.command({ collMod: targetCol, validator: parsed });
          message = `Validator "${cleanName}" diterapkan ke koleksi "${targetCol}" di MongoDB.`;
        } else if (payload.script.kind === 'index' && targetCol) {
          const keys = (parsed.keys && typeof parsed.keys === 'object' ? parsed.keys : parsed) as Record<string, 1 | -1>;
          const options = (parsed.options && typeof parsed.options === 'object' ? parsed.options : { name: cleanName }) as Record<string, unknown>;
          await db.collection(targetCol).createIndex(keys, options);
          message = `Index "${cleanName}" dibuat pada koleksi "${targetCol}".`;
        } else if (payload.script.kind === 'view') {
          const viewOn = String(parsed.viewOn || targetCol || '');
          const pipeline = Array.isArray(parsed.pipeline) ? (parsed.pipeline as Record<string, unknown>[]) : [];
          if (!viewOn) throw new Error('Definisi View MongoDB wajib menyertakan field "viewOn".');
          await db.dropCollection(cleanName).catch(() => false);
          await db.createCollection(cleanName, { viewOn, pipeline });
          message = `View "${cleanName}" dibuat pada koleksi "${viewOn}".`;
        } else {
          upsertCustomScript(connectionId, activeDb, {
            ...payload.script,
            name: cleanName,
            targetTable: targetCol || payload.script.targetTable,
          });
          message = `Pipeline "${cleanName}" disimpan.`;
        }
      } else {
        const cleanName = assertSafeIdentifier(payload.name, 'Nama skrip');
        removeCustomScript(connectionId, activeDb, payload.scriptId, payload.kind, cleanName);
        if (payload.kind === 'view') {
          await db.dropCollection(cleanName).catch(() => false);
        } else if (payload.kind === 'index' && payload.targetTable) {
          await db.command({ dropIndexes: payload.targetTable, index: cleanName }).catch(() => ({}));
        } else if (payload.kind === 'validator' && payload.targetTable) {
          await db.command({ collMod: payload.targetTable, validator: {} }).catch(() => ({}));
        }
        message = `${payload.kind.toUpperCase()} "${cleanName}" dihapus.`;
      }
    });
  } else if (adapter === 'redis') {
    if (payload.action === 'saveScript') {
      const cleanName = assertSafeIdentifier(payload.script.name, 'Nama skrip Redis');
      upsertCustomScript(connectionId, activeDb, { ...payload.script, name: cleanName });
      message = `Skrip Redis "${cleanName}" disimpan.`;
    } else {
      removeCustomScript(connectionId, activeDb, payload.scriptId, payload.kind, payload.name);
      message = `Skrip Redis "${payload.name}" dihapus.`;
    }
  }

  const project = await introspectConnection(connectionId, activeDb);
  return { message, project };
}

function buildMongoIdFilter(engine: DbEngine, documentId: string): Record<string, unknown> {
  if (/^[0-9a-fA-F]{24}$/.test(documentId)) {
    try {
      const mongoMod = loadDriverModule<{ ObjectId?: new (id: string) => unknown }>(engine);
      if (mongoMod.ObjectId) {
        return { _id: new mongoMod.ObjectId(documentId) };
      }
    } catch {
      // Fallback to literal string _id
    }
  }
  return { _id: documentId };
}

export async function mutateNoSqlServerSchema(
  connectionId: string,
  payload: NoSqlSchemaMutationPayload,
  targetDatabase?: string,
): Promise<{ message: string; project: DatabaseProject }> {
  const stored = connectionStore.get(connectionId);
  if (!stored) {
    throw new Error('Koneksi server database tidak ditemukan.');
  }

  const { input } = stored;
  const adapter = getEngineAdapter(input.engine);
  const activeDb = targetDatabase || input.database;

  if (adapter !== 'mongodb' && adapter !== 'redis') {
    throw new Error('Mutasi koleksi NoSQL hanya tersedia untuk koneksi MongoDB atau Redis.');
  }

  let message = 'Koleksi NoSQL berhasil diperbarui.';

  if (adapter === 'mongodb') {
    await withMongoDb(input, activeDb, async (client, dbName) => {
      const db = client.db(dbName);
      if (payload.action === 'createCollection') {
        const colName = assertSafeIdentifier(payload.collectionName, 'Nama koleksi');
        const validator = buildNoSqlValidatorScript(colName, payload.fields);
        const opts: Record<string, unknown> = {};
        if (validator) {
          opts.validator = JSON.parse(validator.definition);
        }
        await db.createCollection(colName, opts);
        const col = db.collection(colName);
        for (const f of payload.fields.filter((x) => x.unique && x.name !== '_id')) {
          await col.createIndex({ [f.name]: 1 }, { unique: true }).catch(() => '');
        }
        const seedDoc = payload.initialDocument
          ? sanitizeNoSqlDocument(payload.initialDocument)
          : (() => {
              const obj: Record<string, unknown> = { _id: `${colName.slice(0, 4)}_01` };
              for (const f of payload.fields) {
                if (f.name !== '_id') obj[f.name] = buildDefaultNoSqlValue(f);
              }
              return obj;
            })();
        await col.insertOne(seedDoc);
        message = `Koleksi "${colName}" dibuat di MongoDB (${dbName}).`;
      } else if (payload.action === 'updateCollection') {
        const oldName = assertSafeIdentifier(payload.collectionName, 'Nama koleksi');
        const nextName = payload.newName
          ? assertSafeIdentifier(payload.newName, 'Nama koleksi baru')
          : oldName;
        if (nextName !== oldName) {
          await db.renameCollection(oldName, nextName);
        }
        const col = db.collection(nextName);
        if (payload.renameFields && payload.renameFields.length > 0) {
          const renameMap: Record<string, string> = {};
          for (const r of payload.renameFields) {
            if (r.from !== '_id' && r.to !== '_id') renameMap[r.from] = r.to;
          }
          if (Object.keys(renameMap).length > 0) {
            await col.updateMany({}, { $rename: renameMap });
          }
        }
        if (payload.removeFields && payload.removeFields.length > 0) {
          const unsetMap: Record<string, string> = {};
          for (const rm of payload.removeFields) {
            if (rm !== '_id') unsetMap[rm] = '';
          }
          if (Object.keys(unsetMap).length > 0) {
            await col.updateMany({}, { $unset: unsetMap });
          }
        }
        if (payload.addFields && payload.addFields.length > 0) {
          for (const add of payload.addFields) {
            await col.updateMany(
              { [add.name]: { $exists: false } },
              { $set: { [add.name]: add.defaultValue } },
            );
          }
        }
        const validator = buildNoSqlValidatorScript(nextName, payload.fields);
        if (validator) {
          await db
            .command({
              collMod: nextName,
              validator: JSON.parse(validator.definition),
            })
            .catch(() => ({}));
        }
        for (const f of payload.fields.filter((x) => x.unique && x.name !== '_id')) {
          await col.createIndex({ [f.name]: 1 }, { unique: true }).catch(() => '');
        }
        message = `Koleksi "${nextName}" diperbarui di MongoDB (${dbName}).`;
      } else if (payload.action === 'dropCollection') {
        const colName = assertSafeIdentifier(payload.collectionName, 'Nama koleksi');
        await db.dropCollection(colName);
        message = `Koleksi "${colName}" dihapus dari MongoDB (${dbName}).`;
      } else if (payload.action === 'insertDocument') {
        const colName = assertSafeIdentifier(payload.collectionName, 'Nama koleksi');
        const cleanDoc = sanitizeNoSqlDocument(payload.document);
        await db.collection(colName).insertOne(cleanDoc);
        message = `Dokumen ditambahkan ke koleksi "${colName}".`;
      } else if (payload.action === 'updateDocument') {
        const colName = assertSafeIdentifier(payload.collectionName, 'Nama koleksi');
        const cleanDoc = sanitizeNoSqlDocument(payload.document);
        delete cleanDoc._id;
        await db
          .collection(colName)
          .replaceOne(buildMongoIdFilter(input.engine, payload.documentId), cleanDoc);
        message = `Dokumen "${payload.documentId}" diperbarui di MongoDB.`;
      } else {
        const colName = assertSafeIdentifier(payload.collectionName, 'Nama koleksi');
        await db
          .collection(colName)
          .deleteOne(buildMongoIdFilter(input.engine, payload.documentId));
        message = `Dokumen "${payload.documentId}" dihapus dari MongoDB.`;
      }
    });
  } else {
    // Redis namespace management
    await withRedisClient(input, activeDb, async (client) => {
      if (payload.action === 'createCollection') {
        const colName = assertSafeIdentifier(payload.collectionName, 'Prefix koleksi');
        const pairs: string[] = [];
        for (const f of payload.fields) {
          if (f.name === '_id') continue;
          pairs.push(f.name, String(buildDefaultNoSqlValue(f) ?? ''));
        }
        if (pairs.length === 0) pairs.push('name', colName);
        await client.sendCommand(['HSET', `${colName}:01`, ...pairs]);
        message = `Namespace Redis "${colName}:*" dibuat.`;
      } else if (payload.action === 'dropCollection') {
        const colName = assertSafeIdentifier(payload.collectionName, 'Prefix koleksi');
        const scanRes = await client.scan(0, { MATCH: `${colName}:*`, COUNT: 200 });
        if (scanRes.keys.length > 0) {
          await client.sendCommand(['DEL', ...scanRes.keys]);
        }
        message = `Namespace Redis "${colName}:*" (${scanRes.keys.length} key) dihapus.`;
      } else if (payload.action === 'insertDocument' || payload.action === 'updateDocument') {
        const colName = assertSafeIdentifier(payload.collectionName, 'Prefix koleksi');
        const cleanDoc = sanitizeNoSqlDocument(payload.document);
        const keyId =
          payload.action === 'updateDocument'
            ? payload.documentId
            : String(cleanDoc._id || `${colName}:${Date.now().toString(36)}`);
        const pairs: string[] = [];
        for (const [k, v] of Object.entries(cleanDoc)) {
          if (k === '_id') continue;
          pairs.push(k, typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''));
        }
        if (pairs.length > 0) {
          await client.sendCommand(['HSET', keyId, ...pairs]);
        }
        message = `Key Redis "${keyId}" disimpan.`;
      } else if (payload.action === 'deleteDocument') {
        await client.sendCommand(['DEL', payload.documentId]);
        message = `Key Redis "${payload.documentId}" dihapus.`;
      }
    });
  }

  const project = await introspectConnection(connectionId, activeDb);
  return { message, project };
}

const PROTECTED_SYSTEM_DBS = new Set([
  'postgres',
  'template0',
  'template1',
  'mysql',
  'information_schema',
  'performance_schema',
  'sys',
  'admin',
  'local',
  'config',
  'system',
]);

export async function dropServerDatabase(
  connectionId: string,
  databaseName: string,
): Promise<{
  message: string;
  connection: DbConnectionSummary;
  project: DatabaseProject | null;
}> {
  const stored = connectionStore.get(connectionId);
  if (!stored) {
    throw new Error('Koneksi server database tidak ditemukan.');
  }

  const cleanDb = databaseName.trim();
  if (!cleanDb || !/^[A-Za-z0-9_.-]{1,64}$/.test(cleanDb)) {
    throw new Error(`Nama database "${databaseName}" tidak valid.`);
  }
  if (PROTECTED_SYSTEM_DBS.has(cleanDb.toLowerCase())) {
    throw new Error(`Database sistem "${cleanDb}" tidak diizinkan untuk dihapus.`);
  }

  const { input } = stored;
  const adapter = getEngineAdapter(input.engine);
  let message = `Database "${cleanDb}" berhasil dihapus.`;

  if (adapter === 'sqlite') {
    const dbPath = resolveSafeSqlitePath(input.filePath || input.database);
    const db = new DatabaseSync(dbPath);
    try {
      const tableRows = db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type IN ('table','view','trigger') AND name NOT LIKE 'sqlite_%'`,
        )
        .all() as { name: string }[];
      const types = db
        .prepare(
          `SELECT name, type FROM sqlite_master WHERE type IN ('view','trigger','table') AND name NOT LIKE 'sqlite_%'`,
        )
        .all() as { name: string; type: string }[];
      db.exec('PRAGMA foreign_keys = OFF;');
      for (const obj of types) {
        const q = `"${obj.name.replace(/"/g, '""')}"`;
        if (obj.type === 'view') db.exec(`DROP VIEW IF EXISTS ${q};`);
        else if (obj.type === 'trigger') db.exec(`DROP TRIGGER IF EXISTS ${q};`);
        else db.exec(`DROP TABLE IF EXISTS ${q};`);
      }
      db.exec('PRAGMA foreign_keys = ON;');
      customScriptStore.delete(getCustomScriptBucketKey(connectionId, cleanDb));
      message = `Database SQLite "${cleanDb}" dikosongkan (${tableRows.length} objek dihapus).`;
    } finally {
      db.close();
    }
  } else if (adapter === 'postgres') {
    await withPgPool(input, 'postgres', async (pool) => {
      const q = `"${cleanDb.replace(/"/g, '""')}"`;
      await pool.query(`DROP DATABASE IF EXISTS ${q};`);
    });
    customScriptStore.delete(getCustomScriptBucketKey(connectionId, cleanDb));
    message = `Database PostgreSQL "${cleanDb}" berhasil dihapus.`;
  } else if (adapter === 'mysql') {
    await withMysqlConn(input, 'mysql', async (conn) => {
      const q = `\`${cleanDb.replace(/`/g, '``')}\``;
      await conn.query(`DROP DATABASE IF EXISTS ${q}`);
    });
    customScriptStore.delete(getCustomScriptBucketKey(connectionId, cleanDb));
    message = `Database MySQL "${cleanDb}" berhasil dihapus.`;
  } else if (adapter === 'clickhouse') {
    await withClickHouseClient(input, 'default', async (client) => {
      const q = `\`${cleanDb.replace(/`/g, '``')}\``;
      await client.command({ query: `DROP DATABASE IF EXISTS ${q}` });
    });
    customScriptStore.delete(getCustomScriptBucketKey(connectionId, cleanDb));
    message = `Database ClickHouse "${cleanDb}" berhasil dihapus.`;
  } else if (adapter === 'mongodb') {
    await withMongoDb(input, cleanDb, async (client) => {
      await client.db(cleanDb).command({ dropDatabase: 1 });
    });
    customScriptStore.delete(getCustomScriptBucketKey(connectionId, cleanDb));
    message = `Database MongoDB "${cleanDb}" berhasil dihapus.`;
  } else if (adapter === 'redis') {
    await withRedisClient(input, cleanDb, async (client) => {
      await client.sendCommand(['FLUSHDB']);
    });
    customScriptStore.delete(getCustomScriptBucketKey(connectionId, cleanDb));
    message = `Keyspace Redis "${cleanDb}" berhasil dibersihkan (FLUSHDB).`;
  }

  const remainingDbs = await fetchDatabasesForInput(input).catch((): string[] => []);
  stored.summary.databases = remainingDbs;
  const nextActiveDb =
    input.database && input.database !== cleanDb && remainingDbs.includes(input.database)
      ? input.database
      : remainingDbs[0];
  stored.input.database = nextActiveDb;
  stored.summary.database = nextActiveDb;

  const project = nextActiveDb
    ? await introspectConnection(connectionId, nextActiveDb).catch(() => null)
    : null;

  return {
    message,
    connection: stored.summary,
    project,
  };
}


