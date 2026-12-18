import type {
  DatabaseMode,
  DatabaseProject,
  DbEngine,
  DbScriptKind,
  DbScriptObject,
  NoSqlCollection,
  NoSqlFieldSpec,
  NoSqlSchemaMutationPayload,
  ScriptMutationPayload,
  SqlColumn,
  SqlColumnDraft,
  SqlSchemaMutationPayload,
  SqlTable,
} from '../types/db';

const SAFE_IDENT_RX = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SAFE_LENGTH_RX = /^\d+(?:\s*,\s*\d+)?$/;

export const SQL_BASE_TYPES = [
  'INTEGER',
  'BIGINT',
  'SMALLINT',
  'VARCHAR',
  'CHAR',
  'TEXT',
  'DECIMAL',
  'NUMERIC',
  'REAL',
  'DOUBLE',
  'BOOLEAN',
  'DATE',
  'DATETIME',
  'TIMESTAMP',
  'UUID',
  'JSON',
  'JSONB',
  'BLOB',
] as const;

export const ALLOWED_SQL_TYPE_SET = new Set<string>([
  ...SQL_BASE_TYPES,
  'INT',
  'FLOAT',
  'FLOAT4',
  'FLOAT8',
  'INT4',
  'INT8',
  'SERIAL',
  'BIGSERIAL',
  'TINYINT',
  'MEDIUMINT',
  'BIT',
  'TIME',
  'TIMESTAMPTZ',
  'LONGTEXT',
  'MEDIUMTEXT',
  'TINYTEXT',
  'LONGBLOB',
  'MEDIUMBLOB',
  'TINYBLOB',
  'ENUM',
  'SET',
  'YEAR',
  'NVARCHAR',
  'NCHAR',
  'VARBINARY',
  'BINARY',
  'BYTEA',
  'MONEY',
  'INET',
  'CIDR',
  'CHARACTER VARYING',
  'STRING',
  'UINT64',
  'INT64',
  'FLOAT64',
]);

export function assertSafeIdentifier(name: string, label = 'Identifier'): string {
  const clean = name.trim();
  if (!SAFE_IDENT_RX.test(clean)) {
    throw new Error(
      `${label} "${name}" tidak valid. Gunakan huruf, angka, atau underscore (diawali huruf/_).`,
    );
  }
  return clean;
}

export function sanitizeNoSqlDocument(doc: Record<string, unknown>): Record<string, unknown> {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('Dokumen NoSQL harus berupa objek JSON.');
  }
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(doc)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (key.startsWith('$')) {
      throw new Error(`Nama field "${key}" tidak diizinkan diawali "$".`);
    }
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      clean[key] = sanitizeNoSqlDocument(val as Record<string, unknown>);
    } else if (Array.isArray(val)) {
      clean[key] = val.map((item) =>
        item !== null && typeof item === 'object' && !Array.isArray(item)
          ? sanitizeNoSqlDocument(item as Record<string, unknown>)
          : item,
      );
    } else {
      clean[key] = val;
    }
  }
  return clean;
}

export function parseColumnTypeSpec(rawType: string): {
  baseType: string;
  length: string;
  formatted: string;
} {
  const trimmed = (rawType || 'TEXT').trim();
  const parenMatch = trimmed.match(/^([A-Za-z0-9_ ]+?)\s*\(\s*([^)]+)\s*\)$/);
  if (parenMatch) {
    let base = parenMatch[1].trim().toUpperCase();
    if (base === 'CHARACTER VARYING') base = 'VARCHAR';
    const rawLen = parenMatch[2].replace(/\s+/g, '');
    const length = SAFE_LENGTH_RX.test(rawLen) ? rawLen : '';
    const formatted = length ? `${base}(${length})` : base;
    return { baseType: base, length, formatted };
  }
  let base = trimmed.toUpperCase();
  if (base === 'CHARACTER VARYING') base = 'VARCHAR';
  if (base === 'INT4' || base === 'INT') base = 'INTEGER';
  return { baseType: base, length: '', formatted: base };
}

export function formatColumnType(rawBaseType: string, rawLength?: string): string {
  const parsed = parseColumnTypeSpec(rawBaseType);
  const base = parsed.baseType;
  if (!ALLOWED_SQL_TYPE_SET.has(base)) {
    throw new Error(`Tipe data SQL "${rawBaseType}" tidak dikenali atau tidak diizinkan.`);
  }
  const len = (rawLength !== undefined ? rawLength : parsed.length).trim().replace(/\s+/g, '');
  if (len) {
    if (!SAFE_LENGTH_RX.test(len)) {
      throw new Error(`Panjang tipe data "${len}" harus berupa angka (misal: 120 atau 12,2).`);
    }
    return `${base}(${len})`;
  }
  return base;
}

export function quoteIdent(name: string, dialect: 'sqlite' | 'postgres' | 'mysql' | 'clickhouse'): string {
  const safe = assertSafeIdentifier(name);
  if (dialect === 'mysql' || dialect === 'clickhouse') {
    return `\`${safe}\``;
  }
  return `"${safe}"`;
}

function mapSqlTypeForDialect(
  formattedType: string,
  dialect: 'sqlite' | 'postgres' | 'mysql' | 'clickhouse',
  isAutoPk: boolean,
): string {
  const { baseType, length } = parseColumnTypeSpec(formattedType);
  if (dialect === 'sqlite') {
    if (isAutoPk && (baseType === 'INTEGER' || baseType === 'BIGINT')) {
      return 'INTEGER PRIMARY KEY AUTOINCREMENT';
    }
    return length ? `${baseType}(${length})` : baseType;
  }
  if (dialect === 'postgres') {
    if (isAutoPk && (baseType === 'INTEGER' || baseType === 'BIGINT')) {
      return baseType === 'BIGINT' ? 'BIGSERIAL PRIMARY KEY' : 'SERIAL PRIMARY KEY';
    }
    const pgBase =
      baseType === 'DATETIME'
        ? 'TIMESTAMP'
        : baseType === 'BLOB' || baseType === 'LONGBLOB' || baseType === 'MEDIUMBLOB' || baseType === 'TINYBLOB'
          ? 'BYTEA'
          : baseType === 'LONGTEXT' || baseType === 'MEDIUMTEXT' || baseType === 'TINYTEXT'
            ? 'TEXT'
            : baseType === 'ENUM' || baseType === 'SET'
              ? 'VARCHAR(64)'
              : baseType;
    if (pgBase.includes('(')) return pgBase;
    return length ? `${pgBase}(${length})` : pgBase;
  }
  if (dialect === 'mysql') {
    if (baseType === 'VARCHAR' && !length) return 'VARCHAR(255)';
    if (baseType === 'CHAR' && !length) return 'CHAR(36)';
    return length ? `${baseType}(${length})` : baseType;
  }
  // ClickHouse fallback
  if (baseType === 'INTEGER') return 'Int32';
  if (baseType === 'BIGINT') return 'Int64';
  if (baseType === 'REAL' || baseType === 'DOUBLE') return 'Float64';
  if (baseType === 'BOOLEAN') return 'Bool';
  return 'String';
}

export function buildColumnDefinitionSql(
  col: SqlColumnDraft,
  dialect: 'sqlite' | 'postgres' | 'mysql' | 'clickhouse',
): string {
  const colName = quoteIdent(col.name, dialect);
  const formattedType = formatColumnType(col.type, col.length);
  const { baseType } = parseColumnTypeSpec(formattedType);
  const isSinglePk = Boolean(col.primaryKey);

  if (dialect === 'sqlite' && isSinglePk && (baseType === 'INTEGER' || baseType === 'BIGINT')) {
    return `${colName} INTEGER PRIMARY KEY AUTOINCREMENT`;
  }
  if (dialect === 'postgres' && isSinglePk && (baseType === 'INTEGER' || baseType === 'BIGINT')) {
    return `${colName} ${baseType === 'BIGINT' ? 'BIGSERIAL PRIMARY KEY' : 'SERIAL PRIMARY KEY'}`;
  }

  const mappedType = mapSqlTypeForDialect(formattedType, dialect, false);
  const parts = [colName, mappedType];

  if (dialect === 'mysql' && isSinglePk && (baseType === 'INTEGER' || baseType === 'BIGINT')) {
    parts.push('NOT NULL AUTO_INCREMENT PRIMARY KEY');
  } else {
    if (isSinglePk) {
      parts.push('PRIMARY KEY');
    } else if (col.nullable === false) {
      parts.push('NOT NULL');
    }
    if (col.unique && !isSinglePk) {
      parts.push('UNIQUE');
    }
  }

  if (col.references && col.references.table && col.references.column && dialect !== 'clickhouse') {
    const refTbl = quoteIdent(col.references.table, dialect);
    const refCol = quoteIdent(col.references.column, dialect);
    parts.push(`REFERENCES ${refTbl}(${refCol})`);
  }

  return parts.join(' ');
}

export function buildCreateTableSql(
  tableName: string,
  columns: SqlColumnDraft[],
  dialect: 'sqlite' | 'postgres' | 'mysql' | 'clickhouse',
): string {
  if (!columns || columns.length === 0) {
    throw new Error('Tabel minimal harus memiliki 1 kolom.');
  }
  const tbl = quoteIdent(tableName, dialect);
  const colDefs = columns.map((c) => `  ${buildColumnDefinitionSql(c, dialect)}`);
  if (dialect === 'clickhouse') {
    const pk = columns.find((c) => c.primaryKey)?.name || columns[0].name;
    return `CREATE TABLE ${tbl} (\n${colDefs.join(',\n')}\n) ENGINE = MergeTree() ORDER BY ${quoteIdent(pk, dialect)};`;
  }
  return `CREATE TABLE ${tbl} (\n${colDefs.join(',\n')}\n);`;
}

export function buildDropTableSql(
  tableName: string,
  dialect: 'sqlite' | 'postgres' | 'mysql' | 'clickhouse',
): string {
  return `DROP TABLE IF EXISTS ${quoteIdent(tableName, dialect)};`;
}

export function buildDefaultNoSqlValue(spec: NoSqlFieldSpec): unknown {
  const t = spec.type.toLowerCase();
  if (t.includes('num') || t.includes('int') || t.includes('float')) return 0;
  if (t.includes('bool')) return true;
  if (t.includes('date')) return new Date().toISOString().slice(0, 10);
  if (t.includes('arr')) return [];
  if (t.includes('obj')) return {};
  if (spec.refCollection) return `${spec.refCollection.slice(0, 3)}_01`;
  return spec.name.toLowerCase().includes('status') ? 'aktif' : `contoh_${spec.name}`;
}

export function buildNoSqlValidatorScript(
  collectionName: string,
  fields: NoSqlFieldSpec[],
): DbScriptObject | null {
  const required = fields.filter((f) => f.required || f.name === '_id').map((f) => f.name);
  const props: Record<string, Record<string, unknown>> = {};

  for (const f of fields) {
    if (f.name === '_id') continue;
    const t = f.type.toLowerCase();
    const rule: Record<string, unknown> = {};
    if (t.includes('int') || t.includes('num')) rule.bsonType = 'number';
    else if (t.includes('bool')) rule.bsonType = 'bool';
    else if (t.includes('arr')) rule.bsonType = 'array';
    else if (t.includes('obj')) rule.bsonType = 'object';
    else {
      rule.bsonType = 'string';
      if (f.length && /^\d+$/.test(f.length.trim())) {
        rule.maxLength = Number(f.length.trim());
      }
    }
    props[f.name] = rule;
  }

  if (required.length === 0 && Object.keys(props).length === 0) return null;

  return {
    id: `ns-val-${collectionName}`,
    name: `${collectionName}_validator`,
    kind: 'validator',
    targetTable: collectionName,
    language: 'json',
    description: `Aturan validasi $jsonSchema untuk koleksi ${collectionName}.`,
    definition: JSON.stringify(
      {
        $jsonSchema: {
          bsonType: 'object',
          required,
          properties: props,
        },
      },
      null,
      2,
    ),
  };
}

function columnsDraftToSqlColumns(columns: SqlColumnDraft[]): SqlColumn[] {
  return columns.map((c) => {
    const formatted = formatColumnType(c.type, c.length);
    const { length } = parseColumnTypeSpec(formatted);
    return {
      name: assertSafeIdentifier(c.name, 'Nama kolom'),
      type: formatted,
      length: length || undefined,
      primaryKey: Boolean(c.primaryKey),
      unique: Boolean(c.unique || c.primaryKey),
      nullable: c.primaryKey ? false : c.nullable !== false,
      references:
        c.references && c.references.table && c.references.column
          ? {
              table: assertSafeIdentifier(c.references.table, 'Tabel referensi'),
              column: assertSafeIdentifier(c.references.column, 'Kolom referensi'),
            }
          : undefined,
    };
  });
}

export function mutateLocalSqlProject(
  project: DatabaseProject,
  payload: SqlSchemaMutationPayload,
): { project: DatabaseProject; message: string } {
  if (payload.action === 'createTable') {
    const tableName = assertSafeIdentifier(payload.tableName, 'Nama tabel');
    if (project.tables.some((t) => t.name.toLowerCase() === tableName.toLowerCase())) {
      throw new Error(`Tabel "${tableName}" sudah ada.`);
    }
    const cols = columnsDraftToSqlColumns(payload.columns);
    if (cols.length === 0) throw new Error('Tabel minimal memiliki 1 kolom.');

    const newTable: SqlTable = {
      name: tableName,
      columns: cols,
      rows: [],
      rowCount: 0,
      position: {
        x: 40 + (project.tables.length % 3) * 320,
        y: 40 + Math.floor(project.tables.length / 3) * 260,
      },
    };
    return {
      project: {
        ...project,
        tables: [...project.tables, newTable],
        relations: undefined,
      },
      message: `Tabel "${tableName}" berhasil dibuat (${cols.length} kolom).`,
    };
  }

  if (payload.action === 'alterTable') {
    const targetName = assertSafeIdentifier(payload.tableName, 'Nama tabel');
    const existing = project.tables.find((t) => t.name === targetName);
    if (!existing) throw new Error(`Tabel "${targetName}" tidak ditemukan.`);
    const nextName = payload.newTableName
      ? assertSafeIdentifier(payload.newTableName, 'Nama tabel baru')
      : targetName;

    if (
      nextName.toLowerCase() !== targetName.toLowerCase() &&
      project.tables.some((t) => t.name.toLowerCase() === nextName.toLowerCase())
    ) {
      throw new Error(`Tabel "${nextName}" sudah ada.`);
    }

    const nextCols = columnsDraftToSqlColumns(payload.columns);
    if (nextCols.length === 0) throw new Error('Tabel minimal memiliki 1 kolom.');

    const renameMap = new Map<string, string>();
    payload.columns.forEach((c) => {
      if (c.previousName && c.previousName !== c.name) {
        renameMap.set(c.previousName, c.name);
      }
    });

    const nextRows = existing.rows.map((row) => {
      const updated: Record<string, unknown> = {};
      for (const col of nextCols) {
        const oldName = Array.from(renameMap.entries()).find(([, n]) => n === col.name)?.[0];
        if (oldName && oldName in row) updated[col.name] = row[oldName];
        else if (col.name in row) updated[col.name] = row[col.name];
        else updated[col.name] = null;
      }
      return updated;
    });

    const updatedTables = project.tables.map((t) => {
      if (t.name === targetName) {
        return {
          ...t,
          name: nextName,
          columns: nextCols,
          rows: nextRows,
          rowCount: nextRows.length,
        };
      }
      if (nextName !== targetName) {
        return {
          ...t,
          columns: t.columns.map((c) =>
            c.references?.table === targetName
              ? { ...c, references: { ...c.references, table: nextName } }
              : c,
          ),
        };
      }
      return t;
    });

    return {
      project: { ...project, tables: updatedTables, relations: undefined },
      message: `Struktur tabel "${nextName}" berhasil diperbarui.`,
    };
  }

  if (payload.action === 'dropTable') {
    const targetName = assertSafeIdentifier(payload.tableName, 'Nama tabel');
    const updatedTables = project.tables
      .filter((t) => t.name !== targetName)
      .map((t) => ({
        ...t,
        columns: t.columns.map((c) =>
          c.references?.table === targetName ? { ...c, references: undefined } : c,
        ),
      }));
    return {
      project: { ...project, tables: updatedTables, relations: undefined },
      message: `Tabel "${targetName}" telah dihapus.`,
    };
  }

  if (payload.action === 'insertRow') {
    const targetName = assertSafeIdentifier(payload.tableName, 'Nama tabel');
    const target = project.tables.find((t) => t.name === targetName);
    if (!target) throw new Error(`Tabel "${targetName}" tidak ditemukan.`);

    const newRow: Record<string, unknown> = {};
    for (const col of target.columns) {
      let val = payload.row[col.name];
      if (val === undefined) {
        if (col.primaryKey && /^(INT|INTEGER|BIGINT|SERIAL|BIGSERIAL)/i.test(col.type)) {
          const maxId = target.rows.reduce((m, r) => {
            const n = Number(r[col.name]);
            return !Number.isNaN(n) && n > m ? n : m;
          }, 0);
          val = maxId + 1;
        } else {
          val = null;
        }
      }
      newRow[col.name] = val;
    }

    const pkCol = target.columns.find((c) => c.primaryKey);
    if (pkCol && newRow[pkCol.name] !== null && newRow[pkCol.name] !== undefined) {
      const dup = target.rows.some(
        (r) => String(r[pkCol.name]) === String(newRow[pkCol.name]),
      );
      if (dup) {
        throw new Error(`Nilai Primary Key ${pkCol.name}="${String(newRow[pkCol.name])}" sudah ada.`);
      }
    }

    const updatedTables = project.tables.map((t) =>
      t.name === targetName
        ? {
            ...t,
            rows: [...t.rows, newRow],
            rowCount: (t.rowCount ?? t.rows.length) + 1,
          }
        : t,
    );
    return {
      project: { ...project, tables: updatedTables },
      message: `1 baris ditambahkan ke tabel "${targetName}".`,
    };
  }

  if (payload.action === 'updateRow') {
    const targetName = assertSafeIdentifier(payload.tableName, 'Nama tabel');
    const target = project.tables.find((t) => t.name === targetName);
    if (!target) throw new Error(`Tabel "${targetName}" tidak ditemukan.`);

    const matchesKey = (row: Record<string, unknown>, idx: number): boolean => {
      const keys = Object.entries(payload.keyColumns || {});
      if (keys.length > 0) {
        return keys.every(([k, v]) =>
          v === null || v === undefined
            ? row[k] === null || row[k] === undefined
            : String(row[k]) === String(v),
        );
      }
      return payload.rowIndex !== undefined && idx === payload.rowIndex;
    };

    let updatedCount = 0;
    const nextRows = target.rows.map((r, idx) => {
      if (!matchesKey(r, idx) || updatedCount > 0) return r;
      updatedCount++;
      const merged: Record<string, unknown> = { ...r };
      for (const col of target.columns) {
        if (col.name in payload.row) {
          merged[col.name] = payload.row[col.name];
        }
      }
      return merged;
    });

    if (updatedCount === 0) {
      throw new Error('Baris target tidak ditemukan untuk diperbarui.');
    }

    const updatedTables = project.tables.map((t) =>
      t.name === targetName ? { ...t, rows: nextRows, rowCount: nextRows.length } : t,
    );
    return {
      project: { ...project, tables: updatedTables },
      message: `Baris pada tabel "${targetName}" berhasil diperbarui.`,
    };
  }

  if (payload.action === 'deleteRow') {
    const targetName = assertSafeIdentifier(payload.tableName, 'Nama tabel');
    const target = project.tables.find((t) => t.name === targetName);
    if (!target) throw new Error(`Tabel "${targetName}" tidak ditemukan.`);

    const matchesKey = (row: Record<string, unknown>, idx: number): boolean => {
      const keys = Object.entries(payload.keyColumns || {});
      if (keys.length > 0) {
        return keys.every(([k, v]) =>
          v === null || v === undefined
            ? row[k] === null || row[k] === undefined
            : String(row[k]) === String(v),
        );
      }
      return payload.rowIndex !== undefined && idx === payload.rowIndex;
    };

    let removed = false;
    const nextRows = target.rows.filter((r, idx) => {
      if (!removed && matchesKey(r, idx)) {
        removed = true;
        return false;
      }
      return true;
    });

    if (!removed) {
      throw new Error('Baris target tidak ditemukan untuk dihapus.');
    }

    const updatedTables = project.tables.map((t) =>
      t.name === targetName ? { ...t, rows: nextRows, rowCount: nextRows.length } : t,
    );
    return {
      project: { ...project, tables: updatedTables },
      message: `1 baris dihapus dari tabel "${targetName}".`,
    };
  }

  // applyDbmlPlan
  let nextTables = [...project.tables];
  for (const dropName of payload.dropTables || []) {
    const safeDrop = assertSafeIdentifier(dropName, 'Nama tabel');
    nextTables = nextTables.filter((t) => t.name !== safeDrop);
  }
  for (const tblSpec of payload.createTables) {
    const safeName = assertSafeIdentifier(tblSpec.name, 'Nama tabel');
    const cols = columnsDraftToSqlColumns(tblSpec.columns);
    if (!nextTables.some((t) => t.name.toLowerCase() === safeName.toLowerCase())) {
      nextTables.push({
        name: safeName,
        columns: cols,
        rows: [],
        rowCount: 0,
        position: {
          x: 40 + (nextTables.length % 3) * 320,
          y: 40 + Math.floor(nextTables.length / 3) * 260,
        },
      });
    }
  }
  for (const addCol of payload.addColumns) {
    const safeTbl = assertSafeIdentifier(addCol.tableName, 'Nama tabel');
    const [col] = columnsDraftToSqlColumns([addCol.column]);
    nextTables = nextTables.map((t) => {
      if (t.name.toLowerCase() !== safeTbl.toLowerCase()) return t;
      if (t.columns.some((c) => c.name.toLowerCase() === col.name.toLowerCase())) return t;
      return {
        ...t,
        columns: [...t.columns, col],
        rows: t.rows.map((r) => ({ ...r, [col.name]: null })),
      };
    });
  }
  for (const updCol of payload.updateColumns || []) {
    const safeTbl = assertSafeIdentifier(updCol.tableName, 'Nama tabel');
    const [col] = columnsDraftToSqlColumns([updCol.column]);
    nextTables = nextTables.map((t) => {
      if (t.name.toLowerCase() !== safeTbl.toLowerCase()) return t;
      return {
        ...t,
        columns: t.columns.map((c) =>
          c.name.toLowerCase() === col.name.toLowerCase() ? col : c,
        ),
      };
    });
  }

  return {
    project: { ...project, tables: nextTables, relations: undefined },
    message: `DBML diterapkan: +${payload.createTables.length} tabel baru, +${payload.addColumns.length} kolom baru${(payload.updateColumns?.length || 0) > 0 ? `, ~${payload.updateColumns!.length} kolom diperbarui` : ''}.`,
  };
}

export function mutateLocalScripts(
  project: DatabaseProject,
  payload: ScriptMutationPayload,
): { project: DatabaseProject; message: string } {
  const existing = [...(project.scripts || [])];
  if (payload.action === 'saveScript') {
    const cleanName = assertSafeIdentifier(payload.script.name, 'Nama objek skrip');
    if (!payload.script.definition.trim()) {
      throw new Error('Definisi skrip tidak boleh kosong.');
    }
    const nextScript: DbScriptObject = {
      ...payload.script,
      id: payload.script.id || `scr-${Date.now().toString(36)}`,
      name: cleanName,
    };
    const idx = existing.findIndex(
      (s) =>
        s.id === nextScript.id ||
        (s.kind === nextScript.kind && s.name.toLowerCase() === cleanName.toLowerCase()),
    );
    const nextScripts =
      idx >= 0
        ? existing.map((s, i) => (i === idx ? nextScript : s))
        : [...existing, nextScript];
    return {
      project: { ...project, scripts: nextScripts },
      message: `${nextScript.kind.toUpperCase()} "${cleanName}" berhasil disimpan.`,
    };
  }

  const nextScripts = existing.filter(
    (s) =>
      s.id !== payload.scriptId &&
      !(s.kind === payload.kind && s.name.toLowerCase() === payload.name.toLowerCase()),
  );
  return {
    project: { ...project, scripts: nextScripts },
    message: `${payload.kind.toUpperCase()} "${payload.name}" dihapus.`,
  };
}

export function buildScriptTemplate(
  mode: DatabaseMode,
  engine: DbEngine | undefined,
  kind: DbScriptKind,
  rawName: string,
  targetEntity?: string,
  timing = 'AFTER INSERT',
): { language: 'sql' | 'json'; definition: string; description: string } {
  const name = rawName.trim() || `obj_${kind}`;
  const target = targetEntity?.trim() || (mode === 'sql' ? 'nama_tabel' : 'nama_koleksi');

  if (mode === 'nosql') {
    if (engine === 'redis') {
      if (kind === 'pipeline') {
        return {
          language: 'json',
          description: `Perintah Redis / Lua script untuk ${target}.`,
          definition: JSON.stringify(
            {
              collection: target,
              pattern: `${target}:*`,
              command: 'SCAN',
              args: ['0', 'MATCH', `${target}:*`, 'COUNT', '50'],
            },
            null,
            2,
          ),
        };
      }
      return {
        language: 'json',
        description: `Konfigurasi keyspace / aturan ${kind} Redis untuk ${target}.`,
        definition: JSON.stringify(
          {
            collection: target,
            keyPattern: `${target}:*`,
            ttlSeconds: 3600,
          },
          null,
          2,
        ),
      };
    }

    if (kind === 'validator') {
      return {
        language: 'json',
        description: `Aturan validasi $jsonSchema untuk koleksi ${target}.`,
        definition: JSON.stringify(
          {
            $jsonSchema: {
              bsonType: 'object',
              required: ['_id'],
              properties: {
                _id: { bsonType: 'string' },
                status: { bsonType: 'string', maxLength: 40 },
              },
            },
          },
          null,
          2,
        ),
      };
    }
    if (kind === 'index') {
      return {
        language: 'json',
        description: `Definisi index pada koleksi ${target}.`,
        definition: JSON.stringify(
          {
            collection: target,
            keys: { createdAt: -1 },
            options: { name, unique: false },
          },
          null,
          2,
        ),
      };
    }
    if (kind === 'view') {
      return {
        language: 'json',
        description: `Read-only View berbasis Aggregation Pipeline pada koleksi ${target}.`,
        definition: JSON.stringify(
          {
            viewOn: target,
            pipeline: [
              { $match: {} },
              { $sort: { _id: -1 } },
              { $limit: 50 },
            ],
          },
          null,
          2,
        ),
      };
    }
    return {
      language: 'json',
      description: `Aggregation Pipeline pada koleksi ${target}.`,
      definition: JSON.stringify(
        {
          collection: target,
          pipeline: [
            { $match: {} },
            { $sort: { _id: -1 } },
            { $limit: 25 },
          ],
        },
        null,
        2,
      ),
    };
  }

  // SQL dialects
  const isPg = engine === 'postgres' || engine === 'cockroachdb' || engine === 'timescaledb';
  const isMysql = engine === 'mysql' || engine === 'mariadb' || engine === 'tidb';
  const isCh = engine === 'clickhouse';

  if (kind === 'view') {
    if (isCh) {
      return {
        language: 'sql',
        description: `View analitik ClickHouse dari ${target}.`,
        definition: `CREATE OR REPLACE VIEW ${name} AS\nSELECT *\nFROM ${target}\nLIMIT 100;`,
      };
    }
    return {
      language: 'sql',
      description: `View ringkasan untuk tabel ${target}.`,
      definition: `${isPg || isMysql ? 'CREATE OR REPLACE VIEW' : 'CREATE VIEW IF NOT EXISTS'} ${name} AS\nSELECT *\nFROM ${target}\nLIMIT 100;`,
    };
  }

  if (kind === 'trigger') {
    if (isPg) {
      return {
        language: 'sql',
        description: `Trigger PostgreSQL (${timing}) pada tabel ${target}.`,
        definition: `CREATE OR REPLACE FUNCTION ${name}_fn()\nRETURNS TRIGGER AS $$\nBEGIN\n  RETURN NEW;\nEND;\n$$ LANGUAGE plpgsql;\n\nCREATE TRIGGER ${name}\n${timing} ON ${target}\nFOR EACH ROW\nEXECUTE FUNCTION ${name}_fn();`,
      };
    }
    if (isMysql) {
      return {
        language: 'sql',
        description: `Trigger MySQL (${timing}) pada tabel ${target}.`,
        definition: `CREATE TRIGGER ${name}\n${timing} ON ${target}\nFOR EACH ROW\nBEGIN\n  -- Tambahkan logika trigger di sini\nEND;`,
      };
    }
    return {
      language: 'sql',
      description: `Trigger SQLite (${timing}) pada tabel ${target}.`,
      definition: `CREATE TRIGGER IF NOT EXISTS ${name}\n${timing} ON ${target}\nFOR EACH ROW\nBEGIN\n  SELECT 1;\nEND;`,
    };
  }

  if (kind === 'function') {
    if (isPg) {
      return {
        language: 'sql',
        description: `Stored Function PostgreSQL "${name}".`,
        definition: `CREATE OR REPLACE FUNCTION ${name}(p_input INTEGER)\nRETURNS INTEGER AS $$\nBEGIN\n  RETURN p_input * 2;\nEND;\n$$ LANGUAGE plpgsql;`,
      };
    }
    if (isMysql) {
      return {
        language: 'sql',
        description: `Stored Function MySQL "${name}".`,
        definition: `CREATE FUNCTION ${name}(p_input INT)\nRETURNS INT\nDETERMINISTIC\nBEGIN\n  RETURN p_input * 2;\nEND;`,
      };
    }
    return {
      language: 'sql',
      description: `Definisi Function "${name}" (referensi logika aplikasi / SQL).`,
      definition: `-- Function: ${name}(p_input)\nSELECT p_input AS result;`,
    };
  }

  // procedure
  if (isPg) {
    return {
      language: 'sql',
      description: `Stored Procedure PostgreSQL "${name}".`,
      definition: `CREATE OR REPLACE PROCEDURE ${name}()\nLANGUAGE plpgsql\nAS $$\nBEGIN\n  RAISE NOTICE 'Menjalankan prosedur ${name}';\nEND;\n$$;`,
    };
  }
  if (isMysql) {
    return {
      language: 'sql',
      description: `Stored Procedure MySQL "${name}".`,
      definition: `CREATE PROCEDURE ${name}()\nBEGIN\n  SELECT * FROM ${target} LIMIT 25;\nEND;`,
    };
  }
  return {
    language: 'sql',
    description: `Stored Procedure "${name}" (dapat dijalankan via CALL ${name}()).`,
    definition: `CREATE PROCEDURE ${name}()\nBEGIN\n  SELECT * FROM ${target} LIMIT 25;\nEND;`,
  };
}

export function mutateLocalNoSqlProject(
  project: DatabaseProject,
  payload: NoSqlSchemaMutationPayload,
): { project: DatabaseProject; message: string } {
  let collections = [...project.collections];
  let scripts = [...(project.scripts || [])];

  if (payload.action === 'createCollection') {
    const colName = assertSafeIdentifier(payload.collectionName, 'Nama koleksi');
    if (collections.some((c) => c.name.toLowerCase() === colName.toLowerCase())) {
      throw new Error(`Koleksi "${colName}" sudah ada.`);
    }

    const doc: Record<string, unknown> = payload.initialDocument
      ? sanitizeNoSqlDocument(payload.initialDocument)
      : { _id: `${colName.slice(0, 4)}_01` };

    if (!payload.initialDocument) {
      for (const f of payload.fields) {
        if (f.name === '_id') continue;
        doc[f.name] = buildDefaultNoSqlValue(f);
      }
    } else if (!('_id' in doc)) {
      doc._id = `${colName.slice(0, 4)}_01`;
    }

    const newCol: NoSqlCollection = {
      name: colName,
      documents: [doc],
      documentCount: 1,
      fieldSchema: payload.fields,
      position: {
        x: 40 + (collections.length % 3) * 330,
        y: 40 + Math.floor(collections.length / 3) * 260,
      },
    };
    collections.push(newCol);

    const valScript = buildNoSqlValidatorScript(colName, payload.fields);
    if (valScript) {
      scripts = [...scripts.filter((s) => s.id !== valScript.id), valScript];
    }

    for (const f of payload.fields.filter((x) => x.unique && x.name !== '_id')) {
      const idxId = `ns-idx-${colName}-${f.name}`;
      scripts = [
        ...scripts.filter((s) => s.id !== idxId),
        {
          id: idxId,
          name: `idx_unique_${colName}_${f.name}`,
          kind: 'index',
          targetTable: colName,
          language: 'json',
          description: `Unique index untuk field ${f.name} pada koleksi ${colName}.`,
          definition: JSON.stringify(
            { collection: colName, keys: { [f.name]: 1 }, options: { unique: true } },
            null,
            2,
          ),
        },
      ];
    }

    return {
      project: { ...project, collections, scripts, relations: undefined },
      message: `Koleksi "${colName}" berhasil dibuat.`,
    };
  }

  if (payload.action === 'updateCollection') {
    const targetName = assertSafeIdentifier(payload.collectionName, 'Nama koleksi');
    const nextName = payload.newName
      ? assertSafeIdentifier(payload.newName, 'Nama koleksi baru')
      : targetName;

    if (
      nextName.toLowerCase() !== targetName.toLowerCase() &&
      collections.some((c) => c.name.toLowerCase() === nextName.toLowerCase())
    ) {
      throw new Error(`Koleksi "${nextName}" sudah ada.`);
    }

    collections = collections.map((col) => {
      if (col.name !== targetName) return col;
      const nextDocs = col.documents.map((doc) => {
        const copy = { ...doc };
        for (const r of payload.renameFields || []) {
          if (r.from in copy && r.from !== r.to) {
            copy[r.to] = copy[r.from];
            delete copy[r.from];
          }
        }
        for (const rm of payload.removeFields || []) {
          if (rm !== '_id') delete copy[rm];
        }
        for (const add of payload.addFields || []) {
          if (!(add.name in copy)) copy[add.name] = add.defaultValue;
        }
        return copy;
      });
      return {
        ...col,
        name: nextName,
        documents: nextDocs,
        documentCount: nextDocs.length,
        fieldSchema: payload.fields,
      };
    });

    const valScript = buildNoSqlValidatorScript(nextName, payload.fields);
    scripts = scripts.filter((s) => !(s.kind === 'validator' && s.targetTable === targetName));
    if (valScript) scripts.push(valScript);

    return {
      project: { ...project, collections, scripts, relations: undefined },
      message: `Koleksi "${nextName}" berhasil diperbarui.`,
    };
  }

  if (payload.action === 'dropCollection') {
    const targetName = assertSafeIdentifier(payload.collectionName, 'Nama koleksi');
    collections = collections.filter((c) => c.name !== targetName);
    scripts = scripts.filter((s) => s.targetTable !== targetName);
    return {
      project: { ...project, collections, scripts, relations: undefined },
      message: `Koleksi "${targetName}" telah dihapus.`,
    };
  }

  if (payload.action === 'insertDocument') {
    const targetName = assertSafeIdentifier(payload.collectionName, 'Nama koleksi');
    const cleanDoc = sanitizeNoSqlDocument(payload.document);
    if (!('_id' in cleanDoc)) {
      cleanDoc._id = `doc_${Date.now().toString(36)}`;
    }
    collections = collections.map((c) =>
      c.name === targetName
        ? {
            ...c,
            documents: [...c.documents, cleanDoc],
            documentCount: (c.documentCount ?? c.documents.length) + 1,
          }
        : c,
    );
    return {
      project: { ...project, collections, relations: undefined },
      message: `Dokumen baru ditambahkan ke "${targetName}".`,
    };
  }

  if (payload.action === 'updateDocument') {
    const targetName = assertSafeIdentifier(payload.collectionName, 'Nama koleksi');
    const cleanDoc = sanitizeNoSqlDocument(payload.document);
    collections = collections.map((c) => {
      if (c.name !== targetName) return c;
      const nextDocs = c.documents.map((d) =>
        String(d._id ?? '') === payload.documentId
          ? { _id: d._id, ...cleanDoc }
          : d,
      );
      return { ...c, documents: nextDocs, documentCount: nextDocs.length };
    });
    return {
      project: { ...project, collections, relations: undefined },
      message: `Dokumen "${payload.documentId}" diperbarui.`,
    };
  }

  // deleteDocument
  const targetName = assertSafeIdentifier(payload.collectionName, 'Nama koleksi');
  collections = collections.map((c) => {
    if (c.name !== targetName) return c;
    const nextDocs = c.documents.filter((d) => String(d._id ?? '') !== payload.documentId);
    return { ...c, documents: nextDocs, documentCount: nextDocs.length };
  });
  return {
    project: { ...project, collections, relations: undefined },
    message: `Dokumen "${payload.documentId}" dihapus dari "${targetName}".`,
  };
}
