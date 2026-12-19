import type { DatabaseMode, DatabaseProject, DbEngine, SqlTable } from '../types/db';
import { collectCollectionFields } from './nosqlEngine';

export type AutocompleteItemKind =
  | 'table'
  | 'column'
  | 'collection'
  | 'field'
  | 'view'
  | 'function'
  | 'keyword'
  | 'operator'
  | 'snippet'
  | 'database';

export interface SmartCompletionItem {
  label: string;
  insertText: string;
  isSnippet?: boolean;
  kind: AutocompleteItemKind;
  detail: string;
  documentation?: string;
  sortText: string;
  filterText?: string;
}

export interface DialectProfile {
  engine: DbEngine | 'local';
  mode: DatabaseMode;
  label: string;
  monacoLanguage: 'pgsql' | 'mysql' | 'sql' | 'json';
  keywords: string[];
  functions: { name: string; signature: string; doc: string }[];
  notes: string;
}

export interface QueryDiagnostic {
  severity: 'error' | 'warning' | 'info';
  message: string;
  line: number;
  startColumn: number;
  endColumn: number;
}

export interface SmartDialectSnippet {
  id: string;
  label: string;
  description: string;
  code: string;
}

const CORE_SQL_KEYWORDS = [
  'SELECT',
  'DISTINCT',
  'FROM',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'IN',
  'BETWEEN',
  'LIKE',
  'IS NULL',
  'IS NOT NULL',
  'AS',
  'INNER JOIN',
  'LEFT JOIN',
  'RIGHT JOIN',
  'FULL JOIN',
  'CROSS JOIN',
  'ON',
  'GROUP BY',
  'HAVING',
  'ORDER BY',
  'ASC',
  'DESC',
  'LIMIT',
  'OFFSET',
  'UNION',
  'UNION ALL',
  'WITH',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'EXISTS',
  'INSERT INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE FROM',
  'CREATE TABLE',
  'ALTER TABLE',
  'DROP TABLE',
  'CREATE VIEW',
  'CREATE INDEX',
  'EXPLAIN',
];

const ENGINE_EXTRA_KEYWORDS: Record<string, string[]> = {
  postgres: [
    'ILIKE',
    'SIMILAR TO',
    'RETURNING',
    'DISTINCT ON',
    'ON CONFLICT',
    'DO NOTHING',
    'DO UPDATE SET',
    'LATERAL',
    'FILTER (WHERE',
    'NULLS FIRST',
    'NULLS LAST',
    'EXPLAIN ANALYZE',
    'JSONB',
    'TEXT[]',
    'SERIAL',
    'BIGSERIAL',
    'CREATE OR REPLACE FUNCTION',
    'CREATE MATERIALIZED VIEW',
  ],
  mysql: [
    'SHOW TABLES',
    'SHOW DATABASES',
    'SHOW CREATE TABLE',
    'DESCRIBE',
    'ON DUPLICATE KEY UPDATE',
    'STRAIGHT_JOIN',
    'SQL_CALC_FOUND_ROWS',
    'ENGINE=InnoDB',
    'AUTO_INCREMENT',
    'REGEXP',
    'RLIKE',
    'CREATE PROCEDURE',
    'DELIMITER //',
  ],
  sqlite: [
    'PRAGMA table_info',
    'PRAGMA foreign_keys',
    'AUTOINCREMENT',
    'GLOB',
    'WITHOUT ROWID',
    'INSERT OR REPLACE INTO',
    'INSERT OR IGNORE INTO',
    'EXPLAIN QUERY PLAN',
  ],
  clickhouse: [
    'PREWHERE',
    'ARRAY JOIN',
    'GLOBAL IN',
    'FINAL',
    'SAMPLE',
    'FORMAT JSONEachRow',
    'FORMAT PrettyCompact',
    'SETTINGS',
    'ENGINE = MergeTree()',
    'ORDER BY tuple()',
    'SHOW TABLES',
    'SHOW DATABASES',
    'DESCRIBE TABLE',
  ],
};

const CORE_SQL_FUNCTIONS: { name: string; signature: string; doc: string }[] = [
  { name: 'COUNT', signature: 'COUNT(${1:*})', doc: 'Menghitung jumlah baris' },
  { name: 'SUM', signature: 'SUM(${1:column})', doc: 'Menjumlahkan nilai kolom numerik' },
  { name: 'AVG', signature: 'AVG(${1:column})', doc: 'Menghitung rata-rata nilai kolom' },
  { name: 'MIN', signature: 'MIN(${1:column})', doc: 'Nilai minimum kolom' },
  { name: 'MAX', signature: 'MAX(${1:column})', doc: 'Nilai maksimum kolom' },
  { name: 'COALESCE', signature: 'COALESCE(${1:col}, ${2:fallback})', doc: 'Mengembalikan nilai non-NULL pertama' },
  { name: 'NULLIF', signature: 'NULLIF(${1:a}, ${2:b})', doc: 'Mengembalikan NULL jika a = b' },
  { name: 'CAST', signature: 'CAST(${1:expr} AS ${2:VARCHAR})', doc: 'Konversi tipe data ekspresi' },
  { name: 'LOWER', signature: 'LOWER(${1:text})', doc: 'Konversi string ke huruf kecil' },
  { name: 'UPPER', signature: 'UPPER(${1:text})', doc: 'Konversi string ke huruf besar' },
  { name: 'TRIM', signature: 'TRIM(${1:text})', doc: 'Menghapus spasi di awal & akhir string' },
  { name: 'SUBSTRING', signature: 'SUBSTRING(${1:text}, ${2:1}, ${3:10})', doc: 'Mengambil potongan string' },
  { name: 'ROUND', signature: 'ROUND(${1:num}, ${2:2})', doc: 'Membulatkan angka desimal' },
  { name: 'ROW_NUMBER', signature: 'ROW_NUMBER() OVER (PARTITION BY ${1:col} ORDER BY ${2:id})', doc: 'Window function nomor urut baris' },
];

const DIALECT_EXTRA_FUNCTIONS: Record<string, { name: string; signature: string; doc: string }[]> = {
  postgres: [
    { name: 'DATE_TRUNC', signature: "DATE_TRUNC('${1:day}', ${2:created_at})", doc: 'Memotong timestamp ke unit waktu PostgreSQL' },
    { name: 'NOW', signature: 'NOW()', doc: 'Timestamp saat ini dengan zona waktu' },
    { name: 'STRING_AGG', signature: "STRING_AGG(${1:col}, '${2:, }')", doc: 'Menggabungkan nilai baris menjadi satu string' },
    { name: 'JSONB_EXTRACT_PATH_TEXT', signature: "JSONB_EXTRACT_PATH_TEXT(${1:payload}, '${2:key}')", doc: 'Ekstrak field teks dari kolom JSONB' },
    { name: 'GENERATE_SERIES', signature: 'GENERATE_SERIES(${1:1}, ${2:10})', doc: 'Menghasilkan deret angka/tanggal' },
    { name: 'TIME_BUCKET', signature: "TIME_BUCKET('${1:1 hour}', ${2:ts})", doc: 'Bucket waktu TimescaleDB / analitik' },
  ],
  mysql: [
    { name: 'IFNULL', signature: 'IFNULL(${1:col}, ${2:fallback})', doc: 'Alternatif MySQL untuk COALESCE 2 argumen' },
    { name: 'DATE_FORMAT', signature: "DATE_FORMAT(${1:created_at}, '${2:%Y-%m-%d}')", doc: 'Format tanggal/waktu MySQL' },
    { name: 'GROUP_CONCAT', signature: "GROUP_CONCAT(${1:col} SEPARATOR '${2:, }')", doc: 'Gabungkan nilai grup menjadi string' },
    { name: 'JSON_EXTRACT', signature: "JSON_EXTRACT(${1:payload}, '$.${2:key}')", doc: 'Ambil nilai dari kolom JSON MySQL' },
    { name: 'CONCAT_WS', signature: "CONCAT_WS('${1: }', ${2:col1}, ${3:col2})", doc: 'Gabung string dengan pemisah' },
    { name: 'NOW', signature: 'NOW()', doc: 'Tanggal & waktu server MySQL saat ini' },
  ],
  sqlite: [
    { name: 'STRFTIME', signature: "STRFTIME('${1:%Y-%m-%d}', ${2:created_at})", doc: 'Format tanggal/waktu SQLite' },
    { name: 'IFNULL', signature: 'IFNULL(${1:col}, ${2:fallback})', doc: 'Nilai pengganti jika NULL' },
    { name: 'JSON_EXTRACT', signature: "JSON_EXTRACT(${1:payload}, '$.${2:key}')", doc: 'Ekstrak field JSON di SQLite' },
    { name: 'TYPEOF', signature: 'TYPEOF(${1:col})', doc: 'Menampilkan tipe runtime nilai SQLite' },
    { name: 'GROUP_CONCAT', signature: "GROUP_CONCAT(${1:col}, '${2:, }')", doc: 'Menggabungkan string per grup' },
  ],
  clickhouse: [
    { name: 'toStartOfHour', signature: 'toStartOfHour(${1:created_at})', doc: 'Membulatkan timestamp ke awal jam (ClickHouse)' },
    { name: 'toStartOfDay', signature: 'toStartOfDay(${1:created_at})', doc: 'Membulatkan timestamp ke awal hari (ClickHouse)' },
    { name: 'uniqExact', signature: 'uniqExact(${1:user_id})', doc: 'Menghitung jumlah nilai unik akurat' },
    { name: 'countIf', signature: 'countIf(${1:condition})', doc: 'Menghitung baris yang memenuhi kondisi' },
    { name: 'quantile', signature: 'quantile(${1:0.95})(${2:latency_ms})', doc: 'Menghitung persentil/kuantil distribusi' },
    { name: 'JSONExtractString', signature: "JSONExtractString(${1:payload}, '${2:key}')", doc: 'Ekstrak string dari JSON mentah ClickHouse' },
  ],
};

const MQL_OPERATORS: { op: string; snippet: string; doc: string }[] = [
  { op: '$eq', snippet: '"$eq": ${1:value}', doc: 'Cocok sama persis dengan nilai' },
  { op: '$ne', snippet: '"$ne": ${1:value}', doc: 'Tidak sama dengan nilai' },
  { op: '$gt', snippet: '"$gt": ${1:0}', doc: 'Lebih besar dari (>)' },
  { op: '$gte', snippet: '"$gte": ${1:0}', doc: 'Lebih besar atau sama dengan (>=)' },
  { op: '$lt', snippet: '"$lt": ${1:100}', doc: 'Lebih kecil dari (<)' },
  { op: '$lte', snippet: '"$lte": ${1:100}', doc: 'Lebih kecil atau sama dengan (<=)' },
  { op: '$in', snippet: '"$in": [${1:"a", "b"}]', doc: 'Nilai ada di dalam array' },
  { op: '$nin', snippet: '"$nin": [${1:"a", "b"}]', doc: 'Nilai tidak ada di dalam array' },
  { op: '$regex', snippet: '"$regex": "${1:pattern}"', doc: 'Pencocokan pola regular expression' },
  { op: '$exists', snippet: '"$exists": ${1:true}', doc: 'Cek keberadaan field pada dokumen' },
  { op: '$and', snippet: '"$and": [\n  { "${1:field}": ${2:"val"} }\n]', doc: 'Semua kondisi harus terpenuhi' },
  { op: '$or', snippet: '"$or": [\n  { "${1:field}": ${2:"val"} }\n]', doc: 'Salah satu kondisi terpenuhi' },
  { op: '$match', snippet: '"$match": {\n  "${1:field}": ${2:"val"}\n}', doc: 'Stage pipeline filter dokumen' },
  { op: '$group', snippet: '"$group": {\n  "_id": "$${1:field}",\n  "total": { "$sum": 1 }\n}', doc: 'Stage pipeline pengelompokan & agregasi' },
  { op: '$sort', snippet: '"$sort": { "${1:field}": -1 }', doc: 'Stage pipeline pengurutan' },
  { op: '$limit', snippet: '"$limit": ${1:25}', doc: 'Stage pipeline batasi jumlah dokumen' },
  { op: '$project', snippet: '"$project": { "${1:field}": 1 }', doc: 'Stage pipeline pilih/proyeksi field' },
  { op: '$unwind', snippet: '"$unwind": "$${1:array_field}"', doc: 'Memecah array menjadi dokumen terpisah' },
  { op: '$sum', snippet: '"$sum": ${1:1}', doc: 'Accumulator penjumlahan pada $group' },
  { op: '$avg', snippet: '"$avg": "$${1:numeric_field}"', doc: 'Accumulator rata-rata pada $group' },
  { op: '$min', snippet: '"$min": "$${1:numeric_field}"', doc: 'Accumulator nilai minimum pada $group' },
  { op: '$max', snippet: '"$max": "$${1:numeric_field}"', doc: 'Accumulator nilai maksimum pada $group' },
];

const REDIS_COMMANDS: { cmd: string; argsHint: string; doc: string }[] = [
  { cmd: 'GET', argsHint: '["key"]', doc: 'Ambil nilai string berdasarkan key' },
  { cmd: 'SET', argsHint: '["key", "value"]', doc: 'Simpan nilai string ke key' },
  { cmd: 'HGETALL', argsHint: '["hash:key"]', doc: 'Ambil seluruh field & nilai hash' },
  { cmd: 'HGET', argsHint: '["hash:key", "field"]', doc: 'Ambil 1 field dari hash' },
  { cmd: 'LRANGE', argsHint: '["list:key", "0", "20"]', doc: 'Ambil rentang elemen list' },
  { cmd: 'SMEMBERS', argsHint: '["set:key"]', doc: 'Ambil seluruh anggota set' },
  { cmd: 'ZRANGE', argsHint: '["zset:key", "0", "20"]', doc: 'Ambil rentang sorted set' },
  { cmd: 'TTL', argsHint: '["key"]', doc: 'Cek sisa masa aktif (detik)' },
  { cmd: 'TYPE', argsHint: '["key"]', doc: 'Cek tipe data key Redis' },
  { cmd: 'SCAN', argsHint: '["0", "MATCH", "*", "COUNT", "50"]', doc: 'Iterasi keyspace secara aman' },
  { cmd: 'DBSIZE', argsHint: '[]', doc: 'Jumlah total key pada DB aktif' },
  { cmd: 'INFO', argsHint: '["keyspace"]', doc: 'Informasi statistik server Redis' },
];

export function getDialectProfile(
  engine: DbEngine | undefined,
  mode: DatabaseMode,
): DialectProfile {
  if (mode === 'nosql') {
    if (engine === 'redis') {
      return {
        engine: 'redis',
        mode: 'nosql',
        label: 'Redis (Command & Keyspace JSON)',
        monacoLanguage: 'json',
        keywords: REDIS_COMMANDS.map((c) => c.cmd),
        functions: [],
        notes: 'Mendukung filter {"pattern": "...", "limit": 50} atau eksekusi command {"command": "GET", "args": ["..."]}.',
      };
    }
    return {
      engine: engine || 'mongodb',
      mode: 'nosql',
      label: engine === 'mongodb' ? 'MongoDB (MQL JSON)' : 'NoSQL Document (MQL JSON)',
      monacoLanguage: 'json',
      keywords: ['collection', 'filter', 'projection', 'sort', 'limit', 'pipeline'],
      functions: [],
      notes: 'Mendukung query find ({collection, filter, sort, limit}) & aggregation pipeline ($match, $group, $sort).',
    };
  }

  switch (engine) {
    case 'postgres':
    case 'cockroachdb':
    case 'timescaledb': {
      const labelMap: Record<string, string> = {
        postgres: 'PostgreSQL',
        cockroachdb: 'CockroachDB (PG Wire)',
        timescaledb: 'TimescaleDB (PostgreSQL)',
      };
      return {
        engine,
        mode: 'sql',
        label: labelMap[engine] || 'PostgreSQL',
        monacoLanguage: 'pgsql',
        keywords: [...CORE_SQL_KEYWORDS, ...ENGINE_EXTRA_KEYWORDS.postgres],
        functions: [...CORE_SQL_FUNCTIONS, ...DIALECT_EXTRA_FUNCTIONS.postgres],
        notes: 'Dialek PostgreSQL: mendukung ILIKE, RETURNING, DATE_TRUNC, JSONB, dan time_bucket.',
      };
    }
    case 'mysql':
    case 'mariadb':
    case 'tidb': {
      const labelMap: Record<string, string> = {
        mysql: 'MySQL',
        mariadb: 'MariaDB',
        tidb: 'TiDB (MySQL)',
      };
      return {
        engine,
        mode: 'sql',
        label: labelMap[engine] || 'MySQL',
        monacoLanguage: 'mysql',
        keywords: [...CORE_SQL_KEYWORDS, ...ENGINE_EXTRA_KEYWORDS.mysql],
        functions: [...CORE_SQL_FUNCTIONS, ...DIALECT_EXTRA_FUNCTIONS.mysql],
        notes: 'Dialek MySQL/MariaDB: mendukung SHOW TABLES, IFNULL, DATE_FORMAT, GROUP_CONCAT, dan JSON_EXTRACT.',
      };
    }
    case 'clickhouse':
      return {
        engine: 'clickhouse',
        mode: 'sql',
        label: 'ClickHouse SQL',
        monacoLanguage: 'sql',
        keywords: [...CORE_SQL_KEYWORDS, ...ENGINE_EXTRA_KEYWORDS.clickhouse],
        functions: [...CORE_SQL_FUNCTIONS, ...DIALECT_EXTRA_FUNCTIONS.clickhouse],
        notes: 'Dialek ClickHouse: mendukung PREWHERE, ARRAY JOIN, toStartOfHour, uniqExact, dan FORMAT JSONEachRow.',
      };
    case 'sqlite':
    case 'files':
    default:
      return {
        engine: engine || 'local',
        mode: 'sql',
        label: engine === 'sqlite' ? 'SQLite' : 'SQL Lokal / Standar',
        monacoLanguage: 'sql',
        keywords: [...CORE_SQL_KEYWORDS, ...ENGINE_EXTRA_KEYWORDS.sqlite],
        functions: [...CORE_SQL_FUNCTIONS, ...DIALECT_EXTRA_FUNCTIONS.sqlite],
        notes: 'Dialek SQLite/Lokal: mendukung PRAGMA, STRFTIME, JSON_EXTRACT, dan CTE WITH.',
      };
  }
}

function getActiveSqlStatementSlice(fullText: string, offset: number): string {
  const before = fullText.slice(0, offset);
  const lastSemi = before.lastIndexOf(';');
  const start = lastSemi >= 0 ? lastSemi + 1 : 0;
  const nextSemi = fullText.indexOf(';', offset);
  const end = nextSemi >= 0 ? nextSemi : fullText.length;
  return fullText.slice(start, end);
}

function extractSqlTableRefsAndAliases(
  statement: string,
  tables: SqlTable[],
): { aliasMap: Map<string, SqlTable>; referencedTables: SqlTable[] } {
  const tableMap = new Map<string, SqlTable>();
  for (const t of tables) {
    tableMap.set(t.name.toLowerCase(), t);
  }

  const aliasMap = new Map<string, SqlTable>();
  const referencedSet = new Map<string, SqlTable>();

  const SQL_STOP_ALIASES = new Set([
    'WHERE',
    'JOIN',
    'INNER',
    'LEFT',
    'RIGHT',
    'FULL',
    'CROSS',
    'ON',
    'GROUP',
    'ORDER',
    'LIMIT',
    'OFFSET',
    'HAVING',
    'UNION',
    'SET',
    'VALUES',
    'SELECT',
    'AND',
    'OR',
    'AS',
  ]);

  const refRegex =
    /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+(?:["'`]?[A-Za-z_][A-Za-z0-9_]*["'`]?\.)?["'`]?([A-Za-z_][A-Za-z0-9_]*)["'`]?(?:\s+(?:AS\s+)?([A-Za-z_][A-Za-z0-9_]*))?/gi;

  let m: RegExpExecArray | null;
  while ((m = refRegex.exec(statement)) !== null) {
    const rawTbl = m[1];
    const tbl = tableMap.get(rawTbl.toLowerCase());
    if (!tbl) continue;
    referencedSet.set(tbl.name.toLowerCase(), tbl);
    aliasMap.set(tbl.name.toLowerCase(), tbl);

    const candidateAlias = m[2];
    if (candidateAlias && !SQL_STOP_ALIASES.has(candidateAlias.toUpperCase())) {
      aliasMap.set(candidateAlias.toLowerCase(), tbl);
    }
  }

  return {
    aliasMap,
    referencedTables: Array.from(referencedSet.values()),
  };
}

function buildSmartJoinSuggestions(
  project: DatabaseProject,
  referencedTables: SqlTable[],
  prefix: string,
): SmartCompletionItem[] {
  if (referencedTables.length === 0) return [];
  const items: SmartCompletionItem[] = [];
  const seen = new Set<string>();
  const refNames = new Set(referencedTables.map((t) => t.name.toLowerCase()));

  // Check outgoing FKs from referenced tables AND incoming FKs from other tables
  for (const baseTbl of referencedTables) {
    for (const col of baseTbl.columns) {
      if (col.references) {
        const targetName = col.references.table;
        if (!refNames.has(targetName.toLowerCase())) {
          const insert = `${targetName} ON ${baseTbl.name}.${col.name} = ${targetName}.${col.references.column}`;
          if (!seen.has(insert.toLowerCase())) {
            seen.add(insert.toLowerCase());
            items.push({
              label: `${targetName} (FK: ${baseTbl.name}.${col.name})`,
              insertText: insert,
              kind: 'snippet',
              detail: `Smart JOIN · ${project.activeDatabase || project.name}`,
              documentation: `Gabung tabel \`${targetName}\` otomatis via foreign key \`${baseTbl.name}.${col.name} -> ${targetName}.${col.references.column}\`.`,
              sortText: `${prefix}${targetName}`,
              filterText: `${targetName} join fk`,
            });
          }
        }
      }
    }

    for (const other of project.tables) {
      if (refNames.has(other.name.toLowerCase())) continue;
      for (const col of other.columns) {
        if (col.references && col.references.table.toLowerCase() === baseTbl.name.toLowerCase()) {
          const insert = `${other.name} ON ${other.name}.${col.name} = ${baseTbl.name}.${col.references.column}`;
          if (!seen.has(insert.toLowerCase())) {
            seen.add(insert.toLowerCase());
            items.push({
              label: `${other.name} (FK: ${other.name}.${col.name})`,
              insertText: insert,
              kind: 'snippet',
              detail: `Smart JOIN · ${project.activeDatabase || project.name}`,
              documentation: `Gabung tabel anak \`${other.name}\` yang merujuk ke \`${baseTbl.name}.${col.references.column}\`.`,
              sortText: `${prefix}${other.name}`,
              filterText: `${other.name} join fk`,
            });
          }
        }
      }
    }
  }

  for (const rel of project.relations || []) {
    const fromIn = refNames.has(rel.fromTable.toLowerCase());
    const toIn = refNames.has(rel.toTable.toLowerCase());
    if (fromIn && !toIn) {
      const insert = `${rel.toTable} ON ${rel.fromTable}.${rel.fromColumn} = ${rel.toTable}.${rel.toColumn}`;
      if (!seen.has(insert.toLowerCase())) {
        seen.add(insert.toLowerCase());
        items.push({
          label: `${rel.toTable} (Relasi ${rel.cardinality})`,
          insertText: insert,
          kind: 'snippet',
          detail: `Smart JOIN · ${project.activeDatabase || project.name}`,
          sortText: `${prefix}${rel.toTable}`,
          filterText: rel.toTable,
        });
      }
    } else if (toIn && !fromIn) {
      const insert = `${rel.fromTable} ON ${rel.fromTable}.${rel.fromColumn} = ${rel.toTable}.${rel.toColumn}`;
      if (!seen.has(insert.toLowerCase())) {
        seen.add(insert.toLowerCase());
        items.push({
          label: `${rel.fromTable} (Relasi ${rel.cardinality})`,
          insertText: insert,
          kind: 'snippet',
          detail: `Smart JOIN · ${project.activeDatabase || project.name}`,
          sortText: `${prefix}${rel.fromTable}`,
          filterText: rel.fromTable,
        });
      }
    }
  }

  return items;
}

export function getSqlCompletionItems(
  project: DatabaseProject,
  fullText: string,
  cursorOffset: number,
): SmartCompletionItem[] {
  const dialect = getDialectProfile(project.engine, 'sql');
  const activeDbLabel = project.activeDatabase || project.name;
  const statement = getActiveSqlStatementSlice(fullText, cursorOffset);
  const textBefore = fullText.slice(0, cursorOffset);
  const { aliasMap, referencedTables } = extractSqlTableRefsAndAliases(statement, project.tables);

  // 1. Check dot-prefix context: e.g. `employees.` or `e.` or `public.employees.`
  const dotMatch = textBefore.match(/(?:([A-Za-z_][A-Za-z0-9_]*)\.)?([A-Za-z_][A-Za-z0-9_]*)\.[A-Za-z0-9_]*$/);
  if (dotMatch) {
    const schemaOrDbPrefix = dotMatch[1];
    const targetIdent = dotMatch[2];
    const resolvedTable =
      aliasMap.get(targetIdent.toLowerCase()) ||
      project.tables.find((t) => t.name.toLowerCase() === targetIdent.toLowerCase());

    if (resolvedTable) {
      return resolvedTable.columns.map((col, idx) => {
        const flags = [
          col.primaryKey ? 'PK' : '',
          col.unique && !col.primaryKey ? 'UK' : '',
          col.references ? `FK -> ${col.references.table}.${col.references.column}` : '',
          col.nullable === false ? 'NOT NULL' : 'NULL',
        ]
          .filter(Boolean)
          .join(' · ');
        return {
          label: col.name,
          insertText: col.name,
          kind: 'column',
          detail: `${resolvedTable.name}.${col.name} (${col.type})`,
          documentation: flags
            ? `Kolom pada tabel \`${resolvedTable.name}\` (${activeDbLabel})\n${flags}`
            : `Kolom pada tabel \`${resolvedTable.name}\` (${activeDbLabel})`,
          sortText: `0_${String(idx).padStart(3, '0')}_${col.name}`,
        };
      });
    }

    // If user typed `<database>.` or `public.` -> list all tables in active DB
    if (
      !schemaOrDbPrefix &&
      (targetIdent.toLowerCase() === 'public' ||
        targetIdent.toLowerCase() === (project.activeDatabase || '').toLowerCase() ||
        (project.databases || []).some((d) => d.toLowerCase() === targetIdent.toLowerCase()))
    ) {
      return project.tables.map((t) => ({
        label: t.name,
        insertText: t.name,
        kind: 'table',
        detail: `Tabel (${t.columns.length} kolom, ${t.rowCount ?? t.rows.length} baris)`,
        sortText: `0_${t.name}`,
      }));
    }
  }

  const items: SmartCompletionItem[] = [];
  const seenKeys = new Set<string>();
  const pushUnique = (item: SmartCompletionItem) => {
    const key = `${item.kind}:${item.label}:${item.insertText}`.toLowerCase();
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    items.push(item);
  };

  // Detect clause immediately before cursor
  const tailBeforeWord = textBefore.replace(/[A-Za-z0-9_]+$/, '').trimEnd();
  const isAfterJoin = /\bJOIN$/i.test(tailBeforeWord);
  const isAfterTableClause = /\b(FROM|JOIN|INTO|UPDATE|TABLE|DESCRIBE|TRUNCATE)$/i.test(tailBeforeWord);
  const isAfterCall = /\bCALL$/i.test(tailBeforeWord);

  const views = (project.scripts || []).filter((s) => s.kind === 'view');
  const routines = (project.scripts || []).filter(
    (s) => s.kind === 'function' || s.kind === 'procedure',
  );

  // 2. Prioritize smart JOIN + Table names in FROM/JOIN/UPDATE/INTO
  if (isAfterJoin) {
    for (const joinItem of buildSmartJoinSuggestions(project, referencedTables, '00_')) {
      pushUnique(joinItem);
    }
  }

  const tableTier = isAfterTableClause ? '01_' : '15_';
  for (const tbl of project.tables) {
    const colPreview = tbl.columns
      .slice(0, 8)
      .map((c) => `${c.name}: ${c.type}`)
      .join(', ');
    pushUnique({
      label: tbl.name,
      insertText: tbl.name,
      kind: 'table',
      detail: `Tabel · ${activeDbLabel} (${tbl.rowCount ?? tbl.rows.length} baris)`,
      documentation: `Kolom (${tbl.columns.length}): ${colPreview}${tbl.columns.length > 8 ? ', ...' : ''}`,
      sortText: `${tableTier}${tbl.name}`,
    });
  }

  for (const v of views) {
    pushUnique({
      label: v.name,
      insertText: v.name,
      kind: 'view',
      detail: `View · ${activeDbLabel}`,
      documentation: v.description || v.definition.slice(0, 220),
      sortText: `${tableTier}v_${v.name}`,
    });
  }

  // 3. Prioritized columns from tables already referenced in current query
  const activeColTier = isAfterTableClause ? '25_' : '02_';
  for (const tbl of referencedTables) {
    for (const col of tbl.columns) {
      const fkText = col.references ? ` · FK -> ${col.references.table}.${col.references.column}` : '';
      pushUnique({
        label: col.name,
        insertText: col.name,
        kind: 'column',
        detail: `${col.type} · ${tbl.name}${col.primaryKey ? ' · PK' : ''}${fkText}`,
        documentation: `Kolom tabel aktif \`${tbl.name}\` pada ${activeDbLabel}`,
        sortText: `${activeColTier}${col.name}_${tbl.name}`,
        filterText: `${col.name} ${tbl.name}.${col.name}`,
      });
      if (referencedTables.length > 1) {
        pushUnique({
          label: `${tbl.name}.${col.name}`,
          insertText: `${tbl.name}.${col.name}`,
          kind: 'column',
          detail: `${col.type}${col.primaryKey ? ' · PK' : ''}${fkText}`,
          sortText: `${activeColTier}q_${tbl.name}_${col.name}`,
        });
      }
    }
  }

  // 4. Other tables' columns (when user hasn't typed FROM yet, e.g. typing SELECT col...)
  if (!isAfterTableClause) {
    const otherColTier = referencedTables.length > 0 ? '35_' : '10_';
    for (const tbl of project.tables) {
      if (referencedTables.some((rt) => rt.name === tbl.name)) continue;
      for (const col of tbl.columns) {
        pushUnique({
          label: col.name,
          insertText: col.name,
          kind: 'column',
          detail: `${col.type} · ${tbl.name}`,
          sortText: `${otherColTier}${col.name}_${tbl.name}`,
          filterText: `${col.name} ${tbl.name}.${col.name}`,
        });
      }
    }
  }

  // 5. Stored procedures / functions from active database
  const routineTier = isAfterCall ? '00_' : '20_';
  for (const fn of routines) {
    pushUnique({
      label: `${fn.name}()`,
      insertText: `${fn.name}(\${1})`,
      isSnippet: true,
      kind: 'function',
      detail: `${fn.kind.toUpperCase()} · ${activeDbLabel}`,
      documentation: fn.description || fn.definition.slice(0, 220),
      sortText: `${routineTier}${fn.name}`,
      filterText: fn.name,
    });
  }

  // 6. Dialect built-in functions
  for (const fn of dialect.functions) {
    pushUnique({
      label: `${fn.name}()`,
      insertText: fn.signature,
      isSnippet: true,
      kind: 'function',
      detail: `Fungsi ${dialect.label}`,
      documentation: fn.doc,
      sortText: `40_${fn.name}`,
      filterText: fn.name,
    });
  }

  // 7. Dialect keywords
  for (const kw of dialect.keywords) {
    pushUnique({
      label: kw,
      insertText: kw,
      kind: 'keyword',
      detail: `Keyword ${dialect.label}`,
      sortText: `50_${kw}`,
    });
  }

  // 8. Database names from active connection
  for (const dbName of project.databases || []) {
    pushUnique({
      label: dbName,
      insertText: dbName,
      kind: 'database',
      detail: `Database (${dialect.label})`,
      sortText: `45_${dbName}`,
    });
  }

  return items;
}

export function getNoSqlCompletionItems(
  project: DatabaseProject,
  fullText: string,
  cursorOffset: number,
): SmartCompletionItem[] {
  const dialect = getDialectProfile(project.engine, 'nosql');
  const activeDbLabel = project.activeDatabase || project.name;
  const textBefore = fullText.slice(0, cursorOffset);
  const items: SmartCompletionItem[] = [];
  const seen = new Set<string>();
  const pushUnique = (item: SmartCompletionItem) => {
    const key = `${item.kind}:${item.label}:${item.insertText}`.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };

  // Detect active collection name in JSON text
  const colMatch = fullText.match(/"collection"\s*:\s*"([^"]*)"/);
  const selectedColName = colMatch?.[1];
  const selectedCol = selectedColName
    ? project.collections.find((c) => c.name.toLowerCase() === selectedColName.toLowerCase())
    : undefined;

  // Check if cursor is inside `"collection": "|` value
  const insideCollectionVal = /"collection"\s*:\s*"[^"]*$/.test(textBefore);
  if (insideCollectionVal) {
    for (const col of project.collections) {
      const fields = collectCollectionFields(col).slice(0, 6).join(', ');
      pushUnique({
        label: col.name,
        insertText: col.name,
        kind: 'collection',
        detail: `Koleksi · ${activeDbLabel} (${col.documentCount ?? col.documents.length} dok)`,
        documentation: fields ? `Field: ${fields}` : undefined,
        sortText: `00_${col.name}`,
      });
    }
    return items;
  }

  // Check if cursor is inside `"command": "|` for Redis
  const insideRedisCommand = dialect.engine === 'redis' && /"command"\s*:\s*"[^"]*$/.test(textBefore);
  if (insideRedisCommand) {
    for (const rc of REDIS_COMMANDS) {
      pushUnique({
        label: rc.cmd,
        insertText: rc.cmd,
        kind: 'keyword',
        detail: `Redis Command · args ${rc.argsHint}`,
        documentation: rc.doc,
        sortText: `00_${rc.cmd}`,
      });
    }
    return items;
  }

  // Suggest top-level query keys adapted to driver (Redis vs MongoDB)
  if (dialect.engine === 'redis') {
    const redisKeys: { key: string; snippet: string; doc: string }[] = [
      { key: '"pattern"', snippet: '"pattern": "${1:*}"', doc: 'Pola wildcard SCAN keyspace Redis' },
      { key: '"command"', snippet: '"command": "${1:GET}"', doc: 'Nama perintah Redis (GET, HGETALL, LRANGE, INFO, dll)' },
      { key: '"args"', snippet: '"args": ["${1:key}"]', doc: 'Array argumen untuk perintah Redis' },
      { key: '"limit"', snippet: '"limit": ${1:50}', doc: 'Batas jumlah key yang dipindai' },
    ];
    for (const rk of redisKeys) {
      pushUnique({
        label: rk.key,
        insertText: rk.snippet,
        isSnippet: true,
        kind: 'keyword',
        detail: `Kunci Query Redis (${activeDbLabel})`,
        documentation: rk.doc,
        sortText: `05_${rk.key}`,
      });
    }
    for (const rc of REDIS_COMMANDS) {
      pushUnique({
        label: `cmd: ${rc.cmd}`,
        insertText: `"command": "${rc.cmd}",\n"args": ${rc.argsHint}`,
        kind: 'snippet',
        detail: `Redis ${rc.cmd}`,
        documentation: rc.doc,
        sortText: `15_${rc.cmd}`,
        filterText: `${rc.cmd} command`,
      });
    }
  } else {
    const mongoKeys: { key: string; snippet: string; doc: string }[] = [
      {
        key: '"collection"',
        snippet: `"collection": "\${1:${project.collections[0]?.name || 'collection_name'}}"`,
        doc: 'Nama koleksi target pada database aktif',
      },
      { key: '"filter"', snippet: '"filter": { ${1} }', doc: 'Kriteria filter dokumen MQL' },
      { key: '"projection"', snippet: '"projection": { "${1:_id}": 1 }', doc: 'Memilih field yang ditampilkan (1) atau disembunyikan (0)' },
      { key: '"sort"', snippet: '"sort": { "${1:_id}": -1 }', doc: 'Urutan hasil (1 = ASC, -1 = DESC)' },
      { key: '"limit"', snippet: '"limit": ${1:25}', doc: 'Batas maksimal dokumen yang dikembalikan' },
      {
        key: '"pipeline"',
        snippet: '"pipeline": [\n  { "$match": { ${1} } },\n  { "$limit": 25 }\n]',
        doc: 'Aggregation Pipeline ($match, $group, $sort, $project, $unwind)',
      },
    ];
    for (const mk of mongoKeys) {
      pushUnique({
        label: mk.key,
        insertText: mk.snippet,
        isSnippet: true,
        kind: 'keyword',
        detail: `Kunci Query ${dialect.label}`,
        documentation: mk.doc,
        sortText: `08_${mk.key}`,
        filterText: mk.key.replace(/"/g, ''),
      });
    }
  }

  // Suggest collection names cleanly
  for (const col of project.collections) {
    pushUnique({
      label: col.name,
      insertText: `"${col.name}"`,
      kind: 'collection',
      detail: `Koleksi · ${activeDbLabel} (${col.documentCount ?? col.documents.length} dok)`,
      sortText: `04_${col.name}`,
      filterText: col.name,
    });
  }

  // Suggest fields from selected collection FIRST, then other collections
  const targetCols = selectedCol
    ? [selectedCol, ...project.collections.filter((c) => c.name !== selectedCol.name)]
    : project.collections;

  for (let cIdx = 0; cIdx < targetCols.length; cIdx++) {
    const col = targetCols[cIdx];
    const isPrimary = selectedCol ? col.name === selectedCol.name : true;
    const tier = isPrimary ? '01_' : '25_';
    const fields = collectCollectionFields(col);
    const schemaMap = new Map((col.fieldSchema || []).map((f) => [f.name.toLowerCase(), f]));

    for (const fieldName of fields) {
      const spec = schemaMap.get(fieldName.toLowerCase());
      const typeLabel = spec ? `${spec.type}${spec.length ? `(${spec.length})` : ''}` : 'Field';
      pushUnique({
        label: `"${fieldName}"`,
        insertText: `"${fieldName}": `,
        kind: 'field',
        detail: `${typeLabel} · ${col.name}`,
        documentation: `Field pada koleksi \`${col.name}\` (${activeDbLabel})`,
        sortText: `${tier}${cIdx}_${fieldName}`,
        filterText: `${fieldName} ${col.name}`,
      });
    }
  }

  // MQL operators (for MongoDB / general NoSQL)
  if (dialect.engine !== 'redis') {
    for (const mql of MQL_OPERATORS) {
      pushUnique({
        label: mql.op,
        insertText: mql.snippet,
        isSnippet: true,
        kind: 'operator',
        detail: `Operator ${dialect.label}`,
        documentation: mql.doc,
        sortText: `12_${mql.op}`,
        filterText: `${mql.op} ${mql.op.replace('$', '')}`,
      });
    }
  }

  // Validators / Indexes / Pipelines from scripts
  for (const sc of project.scripts || []) {
    pushUnique({
      label: sc.name,
      insertText: sc.definition,
      kind: 'snippet',
      detail: `${sc.kind.toUpperCase()} · ${activeDbLabel}`,
      documentation: sc.description,
      sortText: `30_${sc.name}`,
    });
  }

  return items;
}

export function getSmartCompletionItems(
  project: DatabaseProject,
  fullText: string,
  cursorOffset: number,
): SmartCompletionItem[] {
  return project.mode === 'sql'
    ? getSqlCompletionItems(project, fullText, cursorOffset)
    : getNoSqlCompletionItems(project, fullText, cursorOffset);
}

export function getHoverDocumentation(
  project: DatabaseProject,
  word: string,
  lineText: string,
): string | null {
  if (!word) return null;
  const low = word.toLowerCase();

  if (project.mode === 'sql') {
    // Check qualified `table.col` on line
    const qualifiedMatch = lineText.match(
      new RegExp(`([A-Za-z_][A-Za-z0-9_]*)\\.${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'),
    );
    if (qualifiedMatch) {
      const tbl = project.tables.find((t) => t.name.toLowerCase() === qualifiedMatch[1].toLowerCase());
      const col = tbl?.columns.find((c) => c.name.toLowerCase() === low);
      if (tbl && col) {
        const fk = col.references ? `\n- Foreign Key: \`${col.references.table}.${col.references.column}\`` : '';
        return `**${tbl.name}.${col.name}** — \`${col.type}\`\n- Primary Key: ${col.primaryKey ? 'Ya' : 'Tidak'}\n- Nullable: ${col.nullable === false ? 'NOT NULL' : 'NULL'}${fk}`;
      }
    }

    const tbl = project.tables.find((t) => t.name.toLowerCase() === low);
    if (tbl) {
      const cols = tbl.columns
        .slice(0, 12)
        .map((c) => `- \`${c.name}\`: ${c.type}${c.primaryKey ? ' **(PK)**' : ''}${c.references ? ` -> ${c.references.table}.${c.references.column}` : ''}`)
        .join('\n');
      return `**Tabel \`${tbl.name}\`** (${tbl.rowCount ?? tbl.rows.length} baris · ${tbl.columns.length} kolom)\n\n${cols}${tbl.columns.length > 12 ? '\n- ...' : ''}`;
    }

    const matchingCols = project.tables
      .map((t) => ({ table: t, col: t.columns.find((c) => c.name.toLowerCase() === low) }))
      .filter((x): x is { table: SqlTable; col: NonNullable<typeof x.col> } => Boolean(x.col));
    if (matchingCols.length > 0) {
      return matchingCols
        .slice(0, 5)
        .map(
          ({ table, col }) =>
            `**${table.name}.${col.name}** (\`${col.type}\`)${col.primaryKey ? ' · PK' : ''}${col.references ? ` · FK -> \`${col.references.table}.${col.references.column}\`` : ''}`,
        )
        .join('\n\n');
    }

    const script = (project.scripts || []).find((s) => s.name.toLowerCase() === low);
    if (script) {
      return `**${script.kind.toUpperCase()} \`${script.name}\`**\n\n\`\`\`sql\n${script.definition.slice(0, 300)}\n\`\`\``;
    }
  } else {
    const col = project.collections.find((c) => c.name.toLowerCase() === low);
    if (col) {
      const fields = collectCollectionFields(col).slice(0, 12).map((f) => `- \`${f}\``).join('\n');
      return `**Koleksi \`${col.name}\`** (${col.documentCount ?? col.documents.length} dokumen)\n\n${fields}`;
    }
  }

  return null;
}

function findClosestName(input: string, candidates: string[]): string | null {
  const low = input.toLowerCase();
  let best: string | null = null;
  let bestScore = Infinity;
  for (const cand of candidates) {
    const clow = cand.toLowerCase();
    if (clow.includes(low) || low.includes(clow)) return cand;
    // simple Levenshtein
    const dp: number[][] = Array.from({ length: low.length + 1 }, (_, i) =>
      Array.from({ length: clow.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
    );
    for (let i = 1; i <= low.length; i++) {
      for (let j = 1; j <= clow.length; j++) {
        dp[i][j] =
          low[i - 1] === clow[j - 1]
            ? dp[i - 1][j - 1]
            : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
      }
    }
    const dist = dp[low.length][clow.length];
    if (dist < bestScore && dist <= Math.max(2, Math.floor(clow.length / 2))) {
      bestScore = dist;
      best = cand;
    }
  }
  return best;
}

export function analyzeQueryDiagnostics(
  project: DatabaseProject,
  queryText: string,
): QueryDiagnostic[] {
  const trimmed = queryText.trim();
  if (!trimmed) return [];
  const diagnostics: QueryDiagnostic[] = [];

  if (project.mode === 'nosql') {
    if (trimmed.includes('$where') || trimmed.includes('$function')) {
      diagnostics.push({
        severity: 'error',
        message: 'Operator JavaScript ($where / $function) diblokir demi keamanan server.',
        line: 1,
        startColumn: 1,
        endColumn: 10,
      });
    }
    try {
      const parsed = JSON.parse(trimmed) as { collection?: string; command?: string; pattern?: string };
      if (project.engine !== 'redis' && parsed.collection) {
        const exists = project.collections.some(
          (c) => c.name.toLowerCase() === String(parsed.collection).toLowerCase(),
        );
        if (!exists && project.collections.length > 0) {
          const hint = findClosestName(
            String(parsed.collection),
            project.collections.map((c) => c.name),
          );
          const colLineIdx = queryText.split(/\r?\n/).findIndex((l) => l.includes(String(parsed.collection)));
          diagnostics.push({
            severity: 'warning',
            message: `Koleksi "${parsed.collection}" tidak ditemukan di database aktif.${hint ? ` Maksud Anda "${hint}"?` : ''}`,
            line: colLineIdx >= 0 ? colLineIdx + 1 : 1,
            startColumn: 1,
            endColumn: 40,
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Format JSON tidak valid.';
      let line = 1;
      let col = 1;
      const posMatch = msg.match(/position\s+(\d+)/i);
      if (posMatch) {
        const pos = Number(posMatch[1]);
        const upTo = queryText.slice(0, pos);
        const lines = upTo.split(/\r?\n/);
        line = lines.length;
        col = (lines[lines.length - 1]?.length || 0) + 1;
      }
      diagnostics.push({
        severity: 'error',
        message: `JSON tidak valid: ${msg}`,
        line,
        startColumn: col,
        endColumn: col + 2,
      });
    }
    return diagnostics;
  }

  // SQL diagnostics
  const lines = queryText.split(/\r?\n/);
  const knownNames = new Set([
    ...project.tables.map((t) => t.name.toLowerCase()),
    ...(project.scripts || []).filter((s) => s.kind === 'view').map((s) => s.name.toLowerCase()),
  ]);

  if (knownNames.size > 0 && !/^\s*(CREATE|SHOW|PRAGMA|DESCRIBE|EXPLAIN)/i.test(trimmed)) {
    const tblRefRe = /\b(?:FROM|JOIN|UPDATE|INTO)\s+(?:["'`]?[A-Za-z_][A-Za-z0-9_]*["'`]?\.)?["'`]?([A-Za-z_][A-Za-z0-9_]*)["'`]?/gi;
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const lineStr = lines[lineIdx];
      let m: RegExpExecArray | null;
      tblRefRe.lastIndex = 0;
      while ((m = tblRefRe.exec(lineStr)) !== null) {
        const refName = m[1];
        if (!knownNames.has(refName.toLowerCase())) {
          const hint = findClosestName(
            refName,
            project.tables.map((t) => t.name),
          );
          const colStart = (m.index ?? 0) + m[0].lastIndexOf(refName) + 1;
          diagnostics.push({
            severity: 'warning',
            message: `Tabel/view "${refName}" tidak ada di skema database aktif.${hint ? ` Maksud Anda "${hint}"?` : ''}`,
            line: lineIdx + 1,
            startColumn: colStart,
            endColumn: colStart + refName.length,
          });
        }
      }
    }
  }

  // Safety check: UPDATE / DELETE without WHERE
  if (/^\s*(UPDATE|DELETE)\b/i.test(trimmed) && !/\bWHERE\b/i.test(trimmed)) {
    diagnostics.push({
      severity: 'warning',
      message: 'Perhatian DB Manager: perintah UPDATE / DELETE tanpa klausa WHERE dapat mengubah seluruh baris tabel.',
      line: 1,
      startColumn: 1,
      endColumn: 8,
    });
  }

  return diagnostics;
}

export function formatDatabaseQuery(project: DatabaseProject, queryText: string): string {
  const trimmed = queryText.trim();
  if (!trimmed) return queryText;

  if (project.mode === 'nosql') {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return queryText;
    }
  }

  // Lightweight deterministic SQL formatter (preserves string literals)
  const clauseBreakKeywords = [
    'SELECT',
    'FROM',
    'INNER JOIN',
    'LEFT JOIN',
    'RIGHT JOIN',
    'FULL JOIN',
    'CROSS JOIN',
    'WHERE',
    'GROUP BY',
    'HAVING',
    'ORDER BY',
    'LIMIT',
    'OFFSET',
    'UNION ALL',
    'UNION',
    'VALUES',
    'SET',
  ];

  // Tokenize outside quotes
  let out = '';
  let inQuote: "'" | '"' | '`' | null = null;
  let buf = '';

  const flushPlain = () => {
    if (!buf) return;
    let formatted = buf.replace(/\s+/g, ' ');
    for (const kw of [...CORE_SQL_KEYWORDS].sort((a, b) => b.length - a.length)) {
      const escaped = kw.replace(/\s+/g, '\\s+');
      formatted = formatted.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), kw);
    }
    for (const cb of clauseBreakKeywords) {
      const escaped = cb.replace(/\s+/g, '\\s+');
      formatted = formatted.replace(new RegExp(`\\s*\\b${escaped}\\b\\s*`, 'g'), `\n${cb} `);
    }
    out += formatted;
    buf = '';
  };

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inQuote) {
      out += ch;
      if (ch === inQuote && trimmed[i - 1] !== '\\') inQuote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      flushPlain();
      inQuote = ch;
      out += ch;
      continue;
    }
    buf += ch;
  }
  flushPlain();

  return out
    .replace(/^\n+/, '')
    .replace(/\n{2,}/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

export function getSmartDialectSnippets(project: DatabaseProject): SmartDialectSnippet[] {
  const dialect = getDialectProfile(project.engine, project.mode);

  if (project.mode === 'nosql') {
    const col = project.collections[0];
    const colName = col?.name || 'items';
    const fields = col ? collectCollectionFields(col).filter((f) => f !== '_id') : ['status'];
    const sampleField = fields[0] || 'status';

    if (dialect.engine === 'redis') {
      return [
        {
          id: 'redis-scan',
          label: 'SCAN Keyspace',
          description: 'Pindai daftar key & nilai di Redis DB aktif',
          code: JSON.stringify({ pattern: '*', limit: 50 }, null, 2),
        },
        {
          id: 'redis-get',
          label: 'Command GET',
          description: 'Ambil nilai string untuk satu key tertentu',
          code: JSON.stringify({ command: 'GET', args: [colName] }, null, 2),
        },
        {
          id: 'redis-hgetall',
          label: 'Command HGETALL',
          description: 'Ambil seluruh field hash pada key',
          code: JSON.stringify({ command: 'HGETALL', args: [colName] }, null, 2),
        },
        {
          id: 'redis-info',
          label: 'Server Keyspace INFO',
          description: 'Cek statistik jumlah key & memori Redis',
          code: JSON.stringify({ command: 'INFO', args: ['keyspace'] }, null, 2),
        },
      ];
    }

    return [
      {
        id: 'mongo-find',
        label: `Find · ${colName}`,
        description: 'Cari dokumen dengan filter, proyeksi & sort',
        code: JSON.stringify(
          {
            collection: colName,
            filter: {},
            sort: { _id: -1 },
            limit: 25,
          },
          null,
          2,
        ),
      },
      {
        id: 'mongo-regex',
        label: `Regex Search · ${sampleField}`,
        description: 'Pencarian pola teks case-insensitive pada field',
        code: JSON.stringify(
          {
            collection: colName,
            filter: { [sampleField]: { $regex: '.*' } },
            limit: 25,
          },
          null,
          2,
        ),
      },
      {
        id: 'mongo-agg',
        label: `Aggregation Pipeline · ${colName}`,
        description: 'Kelompokkan dan hitung total dokumen per kategori',
        code: JSON.stringify(
          {
            collection: colName,
            pipeline: [
              { $match: {} },
              { $group: { _id: `$${sampleField}`, total: { $sum: 1 } } },
              { $sort: { total: -1 } },
              { $limit: 20 },
            ],
          },
          null,
          2,
        ),
      },
    ];
  }

  // SQL snippets tailored to real active tables & FKs
  const firstTable = project.tables[0];
  const tblName = firstTable?.name || 'my_table';
  const cols = firstTable?.columns || [];
  const colNames = cols.slice(0, 4).map((c) => c.name);
  const fkCol = cols.find((c) => c.references);

  const snippets: SmartDialectSnippet[] = [
    {
      id: 'sql-select',
      label: `SELECT · ${tblName}`,
      description: 'Ambil 25 baris pertama dari tabel aktif',
      code: `SELECT ${colNames.length > 0 ? colNames.join(', ') : '*'}\nFROM ${tblName}\nLIMIT 25;`,
    },
  ];

  if (fkCol?.references) {
    snippets.push({
      id: 'sql-join-fk',
      label: `Smart JOIN (${tblName} + ${fkCol.references.table})`,
      description: `Gabung otomatis melalui FK ${fkCol.name} -> ${fkCol.references.table}.${fkCol.references.column}`,
      code: `SELECT a.*, b.*\nFROM ${tblName} a\nINNER JOIN ${fkCol.references.table} b ON a.${fkCol.name} = b.${fkCol.references.column}\nLIMIT 50;`,
    });
  }

  const groupCol = cols.find((c) => !c.primaryKey)?.name || cols[0]?.name || 'id';
  snippets.push({
    id: 'sql-agg',
    label: `Agregasi COUNT (${tblName})`,
    description: `Ringkasan jumlah baris berdasarkan ${groupCol}`,
    code: `SELECT ${groupCol}, COUNT(*) AS total\nFROM ${tblName}\nGROUP BY ${groupCol}\nORDER BY total DESC\nLIMIT 20;`,
  });

  const nonPkCols = cols.filter((c) => !c.primaryKey).slice(0, 3);
  if (nonPkCols.length > 0) {
    snippets.push({
      id: 'sql-insert',
      label: `INSERT · ${tblName}`,
      description: 'Template sisipkan baris baru sesuai kolom tabel',
      code: `INSERT INTO ${tblName} (${nonPkCols.map((c) => c.name).join(', ')})\nVALUES (${nonPkCols.map((c) => (/INT|DEC|NUM|FLOAT|REAL|DOUBLE/i.test(c.type) ? '0' : `'nilai'`)).join(', ')});`,
    });
  }

  if (dialect.engine === 'postgres' || dialect.engine === 'timescaledb' || dialect.engine === 'cockroachdb') {
    snippets.push({
      id: 'pg-explain',
      label: 'EXPLAIN ANALYZE (PostgreSQL)',
      description: 'Analisis rencana eksekusi & indeks query',
      code: `EXPLAIN ANALYZE\nSELECT * FROM ${tblName}\nLIMIT 25;`,
    });
  } else if (dialect.engine === 'mysql' || dialect.engine === 'mariadb' || dialect.engine === 'tidb') {
    snippets.push({
      id: 'mysql-show',
      label: 'SHOW CREATE TABLE (MySQL)',
      description: 'Lihat DDL lengkap tabel beserta indeks & FK',
      code: `SHOW CREATE TABLE ${tblName};`,
    });
  } else if (dialect.engine === 'clickhouse') {
    snippets.push({
      id: 'ch-describe',
      label: 'DESCRIBE & Table Stats (ClickHouse)',
      description: 'Periksa struktur kolom & engine MergeTree',
      code: `DESCRIBE TABLE ${tblName};`,
    });
  } else {
    snippets.push({
      id: 'sqlite-pragma',
      label: 'PRAGMA table_info (SQLite)',
      description: 'Inspeksi detail kolom & primary key SQLite',
      code: `PRAGMA table_info(${tblName});`,
    });
  }

  return snippets;
}
