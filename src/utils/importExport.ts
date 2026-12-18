import type {
  DatabaseMode,
  DatabaseProject,
  DbScriptKind,
  DbScriptObject,
  NoSqlCollection,
  NoSqlFieldSpec,
  SqlColumn,
  SqlTable,
} from '../types/db';
import { parseLiteralValue } from './sqlEngine';
import { parseDbml } from './dbml';

export type TransferScope =
  | 'result'
  | 'single_entity'
  | 'multi_entities'
  | 'single_database'
  | 'multi_databases';

export type TransferContentMode = 'all' | 'schema_only' | 'data_only';

export interface SqlExportOptions {
  scope?: Exclude<TransferScope, 'result'>;
  contentMode: TransferContentMode;
  includeScripts?: boolean;
  selectedEntities?: string[];
  databaseName?: string;
  includeDatabaseHeader?: boolean;
}

export interface NoSqlExportOptions {
  scope: Exclude<TransferScope, 'result'>;
  contentMode: TransferContentMode;
  includeScripts?: boolean;
  selectedEntities?: string[];
  databaseName?: string;
}

export interface ParsedDatabaseBundle {
  databaseName: string;
  tables: SqlTable[];
  collections: NoSqlCollection[];
  scripts: DbScriptObject[];
}

export interface ParsedImportBundleResult {
  format: 'sql' | 'nosql' | 'csv' | 'dbml';
  isMultiDatabase: boolean;
  databases: ParsedDatabaseBundle[];
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function splitSqlTupleValues(tuple: string): string[] {
  const values: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;

  for (let i = 0; i < tuple.length; i++) {
    const ch = tuple[i];
    const next = tuple[i + 1];

    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i++;
      } else if (ch === '\\' && next !== undefined) {
        current += next;
        i++;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (inDoubleQuote) {
      current += ch;
      if (ch === '"' && next === '"') {
        current += next;
        i++;
      } else if (ch === '"') {
        inDoubleQuote = false;
      }
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
    } else if (ch === '"') {
      inDoubleQuote = true;
      current += ch;
    } else if (ch === '(') {
      parenDepth++;
      current += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
    } else if (ch === '{') {
      braceDepth++;
      current += ch;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      current += ch;
    } else if (ch === '[') {
      bracketDepth++;
      current += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      current += ch;
    } else if (ch === ',' && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      values.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }

  if (current.trim().length > 0 || values.length > 0) {
    values.push(current.trim());
  }
  return values;
}

function splitInsertTuples(valuesClause: string): string[] {
  const tuples: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let depth = 0;

  for (let i = 0; i < valuesClause.length; i++) {
    const ch = valuesClause[i];
    const next = valuesClause[i + 1];

    if (inSingleQuote) {
      if (depth > 0) current += ch;
      if (ch === "'" && next === "'") {
        if (depth > 0) current += next;
        i++;
      } else if (ch === '\\' && next !== undefined) {
        if (depth > 0) current += next;
        i++;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (inDoubleQuote) {
      if (depth > 0) current += ch;
      if (ch === '"' && next === '"') {
        if (depth > 0) current += next;
        i++;
      } else if (ch === '"') {
        inDoubleQuote = false;
      }
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      if (depth > 0) current += ch;
    } else if (ch === '"') {
      inDoubleQuote = true;
      if (depth > 0) current += ch;
    } else if (ch === '(') {
      if (depth > 0) current += ch;
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        tuples.push(current.trim());
        current = '';
      } else if (depth > 0) {
        current += ch;
      }
    } else if (depth > 0) {
      current += ch;
    }
  }

  return tuples;
}

function inferSqlType(values: unknown[]): SqlColumn['type'] {
  const nonEmpty = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (nonEmpty.length === 0) return 'TEXT';
  if (nonEmpty.every((v) => typeof v === 'boolean' || v === 'true' || v === 'false')) return 'BOOLEAN';
  if (nonEmpty.every((v) => /^-?\d+$/.test(String(v)))) return 'INTEGER';
  if (nonEmpty.every((v) => /^-?\d+(\.\d+)?$/.test(String(v)))) return 'REAL';
  if (nonEmpty.every((v) => /^\d{4}-\d{2}-\d{2}/.test(String(v)))) return 'DATE';
  return 'TEXT';
}

function inferNoSqlFieldType(values: unknown[]): NoSqlFieldSpec['type'] {
  const nonEmpty = values.filter((v) => v !== null && v !== undefined);
  if (nonEmpty.length === 0) return 'String';
  if (nonEmpty.every((v) => Array.isArray(v))) return 'Array';
  if (nonEmpty.every((v) => typeof v === 'boolean')) return 'Boolean';
  if (nonEmpty.every((v) => typeof v === 'number')) return 'Number';
  if (nonEmpty.every((v) => typeof v === 'object')) return 'Object';
  return 'String';
}

function inferNoSqlFieldSchemaFromDocs(docs: Record<string, unknown>[]): NoSqlFieldSpec[] {
  const keys = new Set<string>();
  docs.forEach((d) => {
    if (d && typeof d === 'object') {
      Object.keys(d).forEach((k) => keys.add(k));
    }
  });
  return Array.from(keys).map((name) => ({
    name,
    type: inferNoSqlFieldType(docs.map((d) => d[name])),
    required: name === '_id',
    unique: name === '_id',
  }));
}

function coerceByType(val: string, type: SqlColumn['type']): unknown {
  if (val === '' || /^null$/i.test(val)) return null;
  if (type === 'INTEGER' || type === 'REAL') {
    const n = Number(val);
    return Number.isNaN(n) ? val : n;
  }
  if (type === 'BOOLEAN') {
    return val.toLowerCase() === 'true';
  }
  return val;
}

export function parseCsvToTable(csvText: string, tableName: string): SqlTable {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 1) {
    throw new Error('File CSV kosong.');
  }

  const headers = parseCsvLine(lines[0]).map((h, i) => h || `col_${i + 1}`);
  const rawRows = lines.slice(1).map((line) => parseCsvLine(line));

  const columns: SqlColumn[] = headers.map((header, colIdx) => {
    const colSamples = rawRows.map((r) => r[colIdx]);
    const type = inferSqlType(colSamples);
    return {
      name: header,
      type,
      primaryKey: colIdx === 0 && header.toLowerCase() === 'id',
    };
  });

  const rows: Record<string, unknown>[] = rawRows.map((r) => {
    const obj: Record<string, unknown> = {};
    columns.forEach((col, idx) => {
      obj[col.name] = coerceByType(r[idx] ?? '', col.type);
    });
    return obj;
  });

  return {
    name: tableName.replace(/[^A-Za-z0-9_]/g, '_') || 'imported_table',
    columns,
    rows,
  };
}

export function parseJsonToDataset(
  jsonText: string,
  fallbackName = 'imported_collection',
): { tables: SqlTable[]; collections: NoSqlCollection[] } {
  const bundle = parseNoSqlBundle(jsonText, {
    contentMode: 'all',
    fallbackCollectionName: fallbackName,
  });
  const firstDb = bundle.databases[0];
  return {
    tables: firstDb?.tables || [],
    collections: firstDb?.collections || [],
  };
}

function collectionsToTablesFallback(collections: NoSqlCollection[]): SqlTable[] {
  return collections.map((col) => {
    const keys = new Set<string>();
    (col.fieldSchema || []).forEach((fs) => keys.add(fs.name));
    col.documents.forEach((d) => Object.keys(d).forEach((k) => keys.add(k)));
    return {
      name: col.name,
      columns: Array.from(keys).map((k, idx) => {
        const fs = col.fieldSchema?.find((f) => f.name === k);
        const mappedType = fs
          ? fs.type === 'Number'
            ? 'REAL'
            : fs.type === 'Boolean'
              ? 'BOOLEAN'
              : fs.type === 'Date'
                ? 'DATE'
                : fs.type === 'Array' || fs.type === 'Object'
                  ? 'JSON'
                  : 'TEXT'
          : inferSqlType(col.documents.map((d) => d[k]));
        return {
          name: k,
          type: mappedType,
          length: fs?.length,
          primaryKey: idx === 0 && (k === '_id' || k === 'id'),
          unique: fs?.unique,
          nullable: fs ? !fs.required : true,
          references: fs?.refCollection ? { table: fs.refCollection, column: '_id' } : undefined,
        };
      }),
      rows: col.documents,
      rowCount: col.documentCount ?? col.documents.length,
      position: col.position,
    };
  });
}

function tablesToCollectionsFallback(tables: SqlTable[]): NoSqlCollection[] {
  return tables.map((tbl) => ({
    name: tbl.name,
    documents: tbl.rows,
    documentCount: tbl.rowCount ?? tbl.rows.length,
    fieldSchema: tbl.columns.map((c) => ({
      name: c.name,
      type: /INT|DEC|NUM|REAL|FLOAT|DOUBLE/i.test(c.type)
        ? 'Number'
        : /BOOL/i.test(c.type)
          ? 'Boolean'
          : /DATE|TIME/i.test(c.type)
            ? 'Date'
            : /JSON|OBJ/i.test(c.type)
              ? 'Object'
              : 'String',
      length: c.length,
      required: !c.nullable || Boolean(c.primaryKey),
      unique: Boolean(c.unique || c.primaryKey),
      refCollection: c.references?.table,
    })),
    position: tbl.position,
  }));
}

/**
 * Splits raw SQL scripts into individual top-level statements,
 * respecting strings, comments, PostgreSQL dollar quotes ($$...$$),
 * MySQL DELIMITER directives, and BEGIN...END blocks for triggers/procedures/functions.
 */
export function splitSqlStatements(rawSql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let delimiter = ';';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag: string | null = null;
  let compoundDepth = 0;

  const sql = rawSql.replace(/\r\n/g, '\n');

  const isCompoundRoutine = (text: string) =>
    /^\s*(?:CREATE\s+(?:OR\s+REPLACE\s+)?(?:DEFINER\s*=\s*\S+\s+)?(?:TRIGGER|PROCEDURE|FUNCTION)\b)/i.test(
      text,
    );

  const flushStatement = () => {
    const cleaned = current.trim();
    if (cleaned) {
      // Remove leading pure-comment lines only if the whole statement is comments
      const nonComment = cleaned
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/--.*$/gm, '')
        .trim();
      if (nonComment) {
        statements.push(cleaned);
      }
    }
    current = '';
    compoundDepth = 0;
  };

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Check DELIMITER directive at line start when at top level
    if (
      !inSingleQuote &&
      !inDoubleQuote &&
      !inBacktick &&
      !inLineComment &&
      !inBlockComment &&
      !dollarTag &&
      current.trim() === ''
    ) {
      const rest = sql.slice(i);
      const delimMatch = rest.match(/^DELIMITER\s+(\S+)[ \t]*(?:\n|$)/i);
      if (delimMatch) {
        delimiter = delimMatch[1];
        i += delimMatch[0].length - 1;
        continue;
      }
    }

    if (inLineComment) {
      current += ch;
      if (ch === '\n') inLineComment = false;
      continue;
    }

    if (inBlockComment) {
      current += ch;
      if (ch === '*' && next === '/') {
        current += next;
        i++;
        inBlockComment = false;
      }
      continue;
    }

    if (dollarTag) {
      if (sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length - 1;
        dollarTag = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i++;
      } else if (ch === '\\' && next !== undefined) {
        current += next;
        i++;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (inDoubleQuote) {
      current += ch;
      if (ch === '"' && next === '"') {
        current += next;
        i++;
      } else if (ch === '"') {
        inDoubleQuote = false;
      }
      continue;
    }

    if (inBacktick) {
      current += ch;
      if (ch === '`') inBacktick = false;
      continue;
    }

    // Enter comments
    if (ch === '-' && next === '-') {
      inLineComment = true;
      current += ch;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      current += ch;
      continue;
    }

    // Enter dollar-quoted string ($tag$ or $$)
    if (ch === '$') {
      const tagMatch = sql.slice(i).match(/^(\$[A-Za-z0-9_]*\$)/);
      if (tagMatch) {
        dollarTag = tagMatch[1];
        current += dollarTag;
        i += dollarTag.length - 1;
        continue;
      }
    }

    // Enter quotes
    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      continue;
    }
    if (ch === '"') {
      inDoubleQuote = true;
      current += ch;
      continue;
    }
    if (ch === '`') {
      inBacktick = true;
      current += ch;
      continue;
    }

    // Track compound BEGIN / END depth for SQLite/MySQL routines when delimiter is ';'
    if (delimiter === ';' && /[A-Za-z_]/.test(ch)) {
      const prevChar = i > 0 ? sql[i - 1] : ' ';
      if (!/[A-Za-z0-9_]/.test(prevChar)) {
        const wordMatch = sql.slice(i).match(/^([A-Za-z_][A-Za-z0-9_]*)/);
        if (wordMatch) {
          const word = wordMatch[1].toUpperCase();
          if (isCompoundRoutine(current)) {
            if (word === 'BEGIN' || word === 'CASE') {
              compoundDepth++;
            } else if (word === 'END') {
              const afterWord = sql.slice(i + wordMatch[1].length);
              if (!/^\s+(?:IF|LOOP|WHILE|REPEAT)\b/i.test(afterWord)) {
                compoundDepth = Math.max(0, compoundDepth - 1);
              }
            }
          }
          current += wordMatch[1];
          i += wordMatch[1].length - 1;
          continue;
        }
      }
    }

    // Check custom or ';' delimiter
    if (sql.startsWith(delimiter, i) && (delimiter !== ';' || compoundDepth === 0)) {
      if (delimiter === ';') {
        flushStatement();
      } else {
        flushStatement();
      }
      i += delimiter.length - 1;
      continue;
    }

    current += ch;
  }

  flushStatement();
  return statements;
}

function stripLeadingComments(stmt: string): string {
  return stmt
    .replace(/^(?:\s*(?:--.*(?:\n|$)|\/\*[\s\S]*?\*\/\s*))+/g, '')
    .trim();
}

function extractTargetTableFromScript(kind: DbScriptKind, body: string): string | undefined {
  if (kind === 'trigger') {
    const m = body.match(/\bON\s+(?:[`"]?[A-Za-z0-9_]+[`"]?\.)?[`"]?([A-Za-z0-9_]+)[`"]?/i);
    return m?.[1];
  }
  if (kind === 'view') {
    const m = body.match(/\bFROM\s+(?:[`"]?[A-Za-z0-9_]+[`"]?\.)?[`"]?([A-Za-z0-9_]+)[`"]?/i);
    return m?.[1];
  }
  return undefined;
}

export function parseSqlBundle(
  sqlText: string,
  options?: {
    contentMode?: TransferContentMode;
    includeScripts?: boolean;
    targetTableName?: string;
    targetDatabaseName?: string;
  },
): ParsedImportBundleResult {
  const contentMode = options?.contentMode ?? 'all';
  const includeScripts =
    options?.includeScripts ?? (contentMode === 'all' || contentMode === 'schema_only');

  const rawStatements = splitSqlStatements(sqlText);
  const dbBuckets = new Map<
    string,
    {
      tableMap: Map<string, SqlTable>;
      scripts: DbScriptObject[];
    }
  >();

  let currentDbName = options?.targetDatabaseName?.trim() || 'default_db';
  let sawExplicitDatabaseStmt = false;

  const ensureBucket = (name: string) => {
    const clean = name.replace(/[`"]/g, '').trim() || 'default_db';
    if (!dbBuckets.has(clean)) {
      dbBuckets.set(clean, { tableMap: new Map(), scripts: [] });
    }
    return dbBuckets.get(clean)!;
  };

  for (const rawStmt of rawStatements) {
    const stmt = stripLeadingComments(rawStmt);
    if (!stmt) continue;

    // Database boundary statements: CREATE DATABASE / USE / \c
    const createDbMatch = stmt.match(
      /^CREATE\s+(?:DATABASE|SCHEMA)\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?([A-Za-z0-9_.-]+)[`"]?/i,
    );
    if (createDbMatch) {
      currentDbName = createDbMatch[1];
      sawExplicitDatabaseStmt = true;
      ensureBucket(currentDbName);
      continue;
    }

    const useDbMatch = stmt.match(/^(?:USE|\\c|\\connect)\s+[`"]?([A-Za-z0-9_.-]+)[`"]?/i);
    if (useDbMatch) {
      currentDbName = useDbMatch[1];
      sawExplicitDatabaseStmt = true;
      ensureBucket(currentDbName);
      continue;
    }

    const bucket = ensureBucket(currentDbName);

    // CREATE VIEW
    const viewMatch = stmt.match(
      /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"]?[A-Za-z0-9_]+[`"]?\.)?[`"]?([A-Za-z0-9_]+)[`"]?\s+AS\b/i,
    );
    if (viewMatch) {
      if (contentMode !== 'data_only' && includeScripts) {
        const name = viewMatch[1];
        bucket.scripts.push({
          id: `imp-view-${name}-${bucket.scripts.length + 1}`,
          name,
          kind: 'view',
          targetTable: extractTargetTableFromScript('view', stmt),
          language: 'sql',
          definition: `${stmt};`,
          description: `View SQL "${name}" (hasil impor).`,
        });
      }
      continue;
    }

    // CREATE TRIGGER
    const triggerMatch = stmt.match(
      /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:DEFINER\s*=\s*\S+\s+)?TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"]?[A-Za-z0-9_]+[`"]?\.)?[`"]?([A-Za-z0-9_]+)[`"]?\s+(BEFORE|AFTER|INSTEAD\s+OF)\s+(INSERT|UPDATE|DELETE)/i,
    );
    if (triggerMatch) {
      if (contentMode !== 'data_only' && includeScripts) {
        const name = triggerMatch[1];
        bucket.scripts.push({
          id: `imp-trg-${name}-${bucket.scripts.length + 1}`,
          name,
          kind: 'trigger',
          targetTable: extractTargetTableFromScript('trigger', stmt),
          timing: `${triggerMatch[2].toUpperCase()} ${triggerMatch[3].toUpperCase()}`,
          language: 'sql',
          definition: `${stmt};`,
          description: `Trigger SQL "${name}" (hasil impor).`,
        });
      }
      continue;
    }

    // CREATE FUNCTION
    const fnMatch = stmt.match(
      /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:DEFINER\s*=\s*\S+\s+)?FUNCTION\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"]?[A-Za-z0-9_]+[`"]?\.)?[`"]?([A-Za-z0-9_]+)[`"]?\s*\(/i,
    );
    if (fnMatch) {
      if (contentMode !== 'data_only' && includeScripts) {
        const name = fnMatch[1];
        bucket.scripts.push({
          id: `imp-fn-${name}-${bucket.scripts.length + 1}`,
          name,
          kind: 'function',
          language: 'sql',
          definition: `${stmt};`,
          description: `Stored Function "${name}" (hasil impor).`,
        });
      }
      continue;
    }

    // CREATE PROCEDURE
    const procMatch = stmt.match(
      /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:DEFINER\s*=\s*\S+\s+)?PROCEDURE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"]?[A-Za-z0-9_]+[`"]?\.)?[`"]?([A-Za-z0-9_]+)[`"]?\s*\(/i,
    );
    if (procMatch) {
      if (contentMode !== 'data_only' && includeScripts) {
        const name = procMatch[1];
        bucket.scripts.push({
          id: `imp-proc-${name}-${bucket.scripts.length + 1}`,
          name,
          kind: 'procedure',
          language: 'sql',
          definition: `${stmt};`,
          description: `Stored Procedure "${name}" (hasil impor).`,
        });
      }
      continue;
    }

    // CREATE TABLE (supports balanced parenthesized body + any trailing MySQL/PG options like ENGINE, AUTO_INCREMENT, ROW_FORMAT)
    const createHeaderMatch = stmt.match(
      /^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[`"]?[A-Za-z0-9_]+[`"]?\.)?[`"]?([A-Za-z0-9_]+)[`"]?\s*\(/i,
    );
    if (createHeaderMatch) {
      if (contentMode === 'data_only') {
        continue;
      }
      const tableName = createHeaderMatch[1];
      const openIdx = stmt.indexOf('(', createHeaderMatch[0].length - 1);
      let closeIdx = -1;
      let depth = 0;
      let q: "'" | '"' | '`' | null = null;
      for (let i = openIdx; i < stmt.length; i++) {
        const ch = stmt[i];
        if (q) {
          if (ch === q && stmt[i - 1] !== '\\') q = null;
          continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
          q = ch;
        } else if (ch === '(') {
          depth++;
        } else if (ch === ')') {
          depth--;
          if (depth === 0) {
            closeIdx = i;
            break;
          }
        }
      }
      if (closeIdx > openIdx) {
        const body = stmt.slice(openIdx + 1, closeIdx);
        const defs = splitSqlTupleValues(body)
          .map((d) => d.trim())
          .filter(Boolean);

        const columns: SqlColumn[] = [];
        for (const def of defs) {
          const fkMatch = def.match(
            /FOREIGN\s+KEY\s*\([`"]?([A-Za-z0-9_]+)[`"]?\)\s*REFERENCES\s+(?:[`"]?[A-Za-z0-9_]+[`"]?\.)?[`"]?([A-Za-z0-9_]+)[`"]?\s*\([`"]?([A-Za-z0-9_]+)[`"]?\)/i,
          );
          if (fkMatch) {
            const targetCol = columns.find((c) => c.name === fkMatch[1]);
            if (targetCol) {
              targetCol.references = { table: fkMatch[2], column: fkMatch[3] };
            }
            continue;
          }
          const pkTableMatch = def.match(/^(?:CONSTRAINT\s+\S+\s+)?PRIMARY\s+KEY\s*\(([^)]+)\)/i);
          if (pkTableMatch) {
            const pkCols = pkTableMatch[1]
              .split(',')
              .map((p) => p.replace(/[`"\s]/g, '').toLowerCase());
            columns.forEach((c) => {
              if (pkCols.includes(c.name.toLowerCase())) c.primaryKey = true;
            });
            continue;
          }
          const uqTableMatch = def.match(/^(?:CONSTRAINT\s+\S+\s+)?UNIQUE\s+(?:KEY|INDEX)?\s*(?:[`"]?[A-Za-z0-9_]+[`"]?\s*)?\(([^)]+)\)/i);
          if (uqTableMatch) {
            const uqCols = uqTableMatch[1]
              .split(',')
              .map((p) => p.replace(/[`"\s]/g, '').toLowerCase());
            if (uqCols.length === 1) {
              columns.forEach((c) => {
                if (c.name.toLowerCase() === uqCols[0]) c.unique = true;
              });
            }
            continue;
          }
          if (/^(PRIMARY\s+KEY|CONSTRAINT|UNIQUE|INDEX|KEY\s+|FULLTEXT\s+|SPATIAL\s+|CHECK\s*\()/i.test(def)) continue;

          const matchCol = def.match(
            /^[`"]?([A-Za-z0-9_]+)[`"]?\s+([A-Za-z0-9_]+(?:\s*\([^)]+\))?)(.*)$/i,
          );
          const name = (matchCol ? matchCol[1] : def.split(/\s+/)[0]).replace(/[`"]/g, '');
          const rawTypeToken = (matchCol ? matchCol[2] : def.split(/\s+/)[1] || 'TEXT').trim();
          const typeMatch = rawTypeToken.match(/^([A-Za-z0-9_]+)\s*(?:\(([^)]+)\))?$/);
          const baseUpper = (typeMatch?.[1] || rawTypeToken).toUpperCase();
          const explicitLenRaw = typeMatch?.[2]?.replace(/\s+/g, '');
          const explicitLen = explicitLenRaw && /^\d+(?:,\d+)?$/.test(explicitLenRaw) ? explicitLenRaw : undefined;

          let type: SqlColumn['type'] = baseUpper || 'TEXT';
          if (baseUpper === 'INT') type = 'INTEGER';
          else if (baseUpper === 'BOOL') type = 'BOOLEAN';

          const inlineRef = def.match(
            /REFERENCES\s+(?:[`"]?[A-Za-z0-9_]+[`"]?\.)?[`"]?([A-Za-z0-9_]+)[`"]?\s*\([`"]?([A-Za-z0-9_]+)[`"]?\)/i,
          );
          columns.push({
            name,
            type,
            length: explicitLen,
            primaryKey: /PRIMARY\s+KEY/i.test(def),
            unique: /\bUNIQUE\b/i.test(def),
            nullable: !/\bNOT\s+NULL\b/i.test(def),
            references: inlineRef ? { table: inlineRef[1], column: inlineRef[2] } : undefined,
          });
        }
        bucket.tableMap.set(tableName.toLowerCase(), {
          name: tableName,
          columns,
          rows: [],
          rowCount: 0,
        });
        continue;
      }
    }

    // ALTER TABLE ... ADD [CONSTRAINT ...] FOREIGN KEY (...) REFERENCES ...
    const alterFkMatch = stmt.match(
      /^ALTER\s+TABLE\s+(?:ONLY\s+)?(?:[`"]?[A-Za-z0-9_]+[`"]?\.)?[`"]?([A-Za-z0-9_]+)[`"]?\s+([\s\S]+)$/i,
    );
    if (alterFkMatch && contentMode !== 'data_only') {
      const tbl = bucket.tableMap.get(alterFkMatch[1].toLowerCase());
      if (tbl) {
        const fkRegex =
          /FOREIGN\s+KEY\s*\([`"]?([A-Za-z0-9_]+)[`"]?\)\s*REFERENCES\s+(?:[`"]?[A-Za-z0-9_]+[`"]?\.)?[`"]?([A-Za-z0-9_]+)[`"]?\s*\([`"]?([A-Za-z0-9_]+)[`"]?\)/gi;
        let m: RegExpExecArray | null;
        while ((m = fkRegex.exec(alterFkMatch[2])) !== null) {
          const col = tbl.columns.find((c) => c.name.toLowerCase() === m![1].toLowerCase());
          if (col && !col.references) {
            col.references = { table: m[2], column: m[3] };
          }
        }
      }
      continue;
    }

    // INSERT INTO
    const insertMatch = stmt.match(
      /^INSERT\s+(?:IGNORE\s+)?INTO\s+(?:[`"]?[A-Za-z0-9_]+[`"]?\.)?[`"]?([A-Za-z0-9_]+)[`"]?\s*(?:\(([^)]+)\))?\s*VALUES\s*([\s\S]+)$/i,
    );
    if (insertMatch) {
      if (contentMode === 'schema_only') {
        continue;
      }
      const rawTName = insertMatch[1];
      const tName =
        contentMode === 'data_only' && options?.targetTableName?.trim()
          ? options.targetTableName.trim()
          : rawTName;

      let table = bucket.tableMap.get(tName.toLowerCase());
      const colNames = insertMatch[2]
        ? insertMatch[2].split(',').map((c) => c.replace(/[`"]/g, '').trim())
        : table?.columns.map((c) => c.name) || [];

      const tuples = splitInsertTuples(insertMatch[3]);
      const parsedRows: Record<string, unknown>[] = [];
      for (const tuple of tuples) {
        const vals = splitSqlTupleValues(tuple).map((v) => parseLiteralValue(v));
        const row: Record<string, unknown> = {};
        if (colNames.length > 0) {
          colNames.forEach((col, i) => {
            row[col] = vals[i] ?? null;
          });
        } else {
          vals.forEach((v, i) => {
            row[`col_${i + 1}`] = v;
          });
        }
        parsedRows.push(row);
      }

      if (!table) {
        const effectiveCols =
          colNames.length > 0
            ? colNames
            : Object.keys(parsedRows[0] || {});
        table = {
          name: tName,
          columns: effectiveCols.map((n, idx) => ({
            name: n,
            type: inferSqlType(parsedRows.map((r) => r[n])),
            primaryKey: idx === 0 && n === 'id',
          })),
          rows: [],
          rowCount: 0,
        };
        bucket.tableMap.set(tName.toLowerCase(), table);
      }

      table.rows.push(...parsedRows);
      table.rowCount = table.rows.length;
    }
  }

  const databases: ParsedDatabaseBundle[] = Array.from(dbBuckets.entries())
    .map(([dbName, data]) => {
      const tables = Array.from(data.tableMap.values());
      return {
        databaseName: dbName,
        tables,
        collections: tablesToCollectionsFallback(tables),
        scripts: data.scripts,
      };
    })
    .filter((db) => db.tables.length > 0 || db.scripts.length > 0 || sawExplicitDatabaseStmt);

  return {
    format: 'sql',
    isMultiDatabase: databases.length > 1 || (sawExplicitDatabaseStmt && databases.length >= 1),
    databases,
  };
}

export function parseSqlScript(sqlText: string): SqlTable[] {
  const res = parseSqlBundle(sqlText, { contentMode: 'all' });
  return res.databases.flatMap((d) => d.tables);
}

function normalizeImportedCollection(
  rawCol: Record<string, unknown>,
  contentMode: TransferContentMode,
  fallbackName: string,
): NoSqlCollection {
  const name = String(rawCol.name || rawCol.collection || fallbackName);
  const rawDocs = Array.isArray(rawCol.documents)
    ? rawCol.documents.map((item, idx) =>
        typeof item === 'object' && item !== null
          ? (item as Record<string, unknown>)
          : { _id: idx + 1, value: item },
      )
    : [];
  const rawFieldSchema = Array.isArray(rawCol.fieldSchema)
    ? (rawCol.fieldSchema as NoSqlFieldSpec[])
    : undefined;

  const docs = contentMode === 'schema_only' ? [] : rawDocs;
  const fieldSchema =
    contentMode === 'data_only'
      ? rawFieldSchema
      : rawFieldSchema && rawFieldSchema.length > 0
        ? rawFieldSchema
        : rawDocs.length > 0
          ? inferNoSqlFieldSchemaFromDocs(rawDocs)
          : undefined;

  return {
    name,
    documents: docs,
    documentCount: docs.length,
    fieldSchema,
    position:
      rawCol.position && typeof rawCol.position === 'object'
        ? (rawCol.position as { x: number; y: number })
        : undefined,
  };
}

function normalizeImportedScripts(
  rawScripts: unknown,
  contentMode: TransferContentMode,
  includeScripts: boolean,
): DbScriptObject[] {
  if (contentMode === 'data_only' || !includeScripts || !Array.isArray(rawScripts)) {
    return [];
  }
  return rawScripts
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
    .map((s, idx) => ({
      id: String(s.id || `imp-scr-${Date.now().toString(36)}-${idx}`),
      name: String(s.name || `script_${idx + 1}`),
      kind: (s.kind as DbScriptKind) || 'validator',
      targetTable: s.targetTable ? String(s.targetTable) : undefined,
      timing: s.timing ? String(s.timing) : undefined,
      language: (s.language === 'sql' ? 'sql' : 'json') as 'sql' | 'json',
      definition: String(s.definition || ''),
      description: s.description ? String(s.description) : undefined,
    }))
    .filter((s) => s.definition.trim().length > 0);
}

export function parseNoSqlBundle(
  jsonText: string,
  options?: {
    contentMode?: TransferContentMode;
    includeScripts?: boolean;
    fallbackCollectionName?: string;
    fallbackDatabaseName?: string;
  },
): ParsedImportBundleResult {
  const contentMode = options?.contentMode ?? 'all';
  const includeScripts =
    options?.includeScripts ?? (contentMode === 'all' || contentMode === 'schema_only');
  const fallbackColName = options?.fallbackCollectionName?.trim() || 'imported_collection';
  const fallbackDbName = options?.fallbackDatabaseName?.trim() || 'imported_nosql_db';

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    // Support NDJSON (one JSON object per line, e.g. mongoexport default)
    const lines = jsonText
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length > 0 && lines.every((l) => l.startsWith('{') && l.endsWith('}'))) {
      parsed = lines.map((l) => JSON.parse(l));
    } else {
      throw new Error('Format JSON/NDJSON NoSQL tidak valid.');
    }
  }

  // Case 1: Array of documents -> 1 collection
  if (Array.isArray(parsed)) {
    const docs: Record<string, unknown>[] = parsed.map((item, idx) =>
      typeof item === 'object' && item !== null
        ? (item as Record<string, unknown>)
        : { _id: idx + 1, value: item },
    );
    const col = normalizeImportedCollection(
      { name: fallbackColName, documents: docs },
      contentMode,
      fallbackColName,
    );
    return {
      format: 'nosql',
      isMultiDatabase: false,
      databases: [
        {
          databaseName: fallbackDbName,
          collections: [col],
          tables: collectionsToTablesFallback([col]),
          scripts: [],
        },
      ],
    };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Format JSON NoSQL harus berupa array dokumen atau objek koleksi/database.');
  }

  const obj = parsed as Record<string, unknown>;

  // Case 2: Multi-database SkemaLens bundle { databases: [...] }
  if (Array.isArray(obj.databases)) {
    const databases: ParsedDatabaseBundle[] = obj.databases
      .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
      .map((dbObj, idx) => {
        const dbName = String(dbObj.database || dbObj.name || `db_${idx + 1}`);
        let cols: NoSqlCollection[] = [];
        if (Array.isArray(dbObj.collections)) {
          cols = dbObj.collections
            .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
            .map((c, cIdx) => normalizeImportedCollection(c, contentMode, `col_${cIdx + 1}`));
        } else if (dbObj.collections && typeof dbObj.collections === 'object') {
          cols = Object.entries(dbObj.collections as Record<string, unknown>)
            .filter(([, val]) => Array.isArray(val))
            .map(([colName, val]) =>
              normalizeImportedCollection({ name: colName, documents: val }, contentMode, colName),
            );
        }
        const scripts = normalizeImportedScripts(dbObj.scripts, contentMode, includeScripts);
        return {
          databaseName: dbName,
          collections: cols,
          tables: collectionsToTablesFallback(cols),
          scripts,
        };
      });

    if (databases.length === 0) {
      throw new Error('Bundel multi-database JSON tidak memiliki data database.');
    }

    return {
      format: 'nosql',
      isMultiDatabase: databases.length > 1,
      databases,
    };
  }

  // Case 3: Single collection structured bundle { collection: "...", documents: [...], fieldSchema, scripts }
  if (typeof obj.collection === 'string' && (Array.isArray(obj.documents) || Array.isArray(obj.fieldSchema))) {
    const col = normalizeImportedCollection(
      {
        name: obj.collection,
        documents: obj.documents,
        fieldSchema: obj.fieldSchema,
      },
      contentMode,
      fallbackColName,
    );
    const scripts = normalizeImportedScripts(obj.scripts, contentMode, includeScripts);
    return {
      format: 'nosql',
      isMultiDatabase: false,
      databases: [
        {
          databaseName: String(obj.database || fallbackDbName),
          collections: [col],
          tables: collectionsToTablesFallback([col]),
          scripts,
        },
      ],
    };
  }

  // Case 4: Project/Database bundle { tables?, collections?, scripts? }
  if (Array.isArray(obj.tables) || Array.isArray(obj.collections)) {
    const cols: NoSqlCollection[] = Array.isArray(obj.collections)
      ? obj.collections
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
          .map((c, idx) => normalizeImportedCollection(c, contentMode, `col_${idx + 1}`))
      : [];

    const rawTables: SqlTable[] = Array.isArray(obj.tables)
      ? (obj.tables as SqlTable[]).map((t) => ({
          ...t,
          rows: contentMode === 'schema_only' ? [] : t.rows || [],
          rowCount: contentMode === 'schema_only' ? 0 : (t.rows || []).length,
        }))
      : collectionsToTablesFallback(cols);

    const finalCols = cols.length > 0 ? cols : tablesToCollectionsFallback(rawTables);
    const scripts = normalizeImportedScripts(obj.scripts, contentMode, includeScripts);

    return {
      format: 'nosql',
      isMultiDatabase: false,
      databases: [
        {
          databaseName: String(obj.database || obj.name || fallbackDbName),
          tables: rawTables,
          collections: finalCols,
          scripts,
        },
      ],
    };
  }

  // Case 5: Dictionary of { collectionName: [...] }
  const cols: NoSqlCollection[] = [];
  for (const [key, value] of Object.entries(obj)) {
    if (Array.isArray(value)) {
      cols.push(normalizeImportedCollection({ name: key, documents: value }, contentMode, key));
    }
  }
  if (cols.length > 0) {
    return {
      format: 'nosql',
      isMultiDatabase: false,
      databases: [
        {
          databaseName: fallbackDbName,
          collections: cols,
          tables: collectionsToTablesFallback(cols),
          scripts: [],
        },
      ],
    };
  }

  // Case 6: Single JSON document object -> wrap into 1-document array
  const singleCol = normalizeImportedCollection(
    { name: fallbackColName, documents: [obj] },
    contentMode,
    fallbackColName,
  );
  return {
    format: 'nosql',
    isMultiDatabase: false,
    databases: [
      {
        databaseName: fallbackDbName,
        collections: [singleCol],
        tables: collectionsToTablesFallback([singleCol]),
        scripts: [],
      },
    ],
  };
}

export function exportToCsv(columns: string[], rows: Record<string, unknown>[]): string {
  const escape = (val: unknown) => {
    if (val === null || val === undefined) return '';
    const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const header = columns.map(escape).join(',');
  const body = rows.map((row) => columns.map((col) => escape(row[col])).join(',')).join('\n');
  return `${header}\n${body}`;
}

export function exportToJson(data: unknown): string {
  return JSON.stringify(data, null, 2);
}

function formatSqlColumnDef(col: SqlColumn): string {
  const hasLen = /\([^)]+\)/.test(col.type);
  const fullType = !hasLen && col.length ? `${col.type}(${col.length})` : col.type;
  const parts = [`  ${col.name} ${fullType}`];
  if (col.primaryKey) parts.push('PRIMARY KEY');
  else {
    if (col.nullable === false) parts.push('NOT NULL');
    if (col.unique) parts.push('UNIQUE');
  }
  if (col.references) {
    parts.push(`REFERENCES ${col.references.table}(${col.references.column})`);
  }
  return parts.join(' ');
}

function formatSqlInsertLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'object') return `'${JSON.stringify(v).replace(/'/g, "''")}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
}

export function exportSqlBundle(project: DatabaseProject, options: SqlExportOptions): string {
  const dbName = options.databaseName || project.activeDatabase || project.name;
  const scopeLabel = options.scope || 'single_database';
  const shouldIncludeScripts =
    options.contentMode === 'all'
      ? options.includeScripts !== false
      : options.contentMode === 'schema_only'
        ? Boolean(options.includeScripts)
        : false;

  const lines: string[] = [
    `-- SkemaLens SQL Export: ${dbName}`,
    `-- Mode Konten: ${options.contentMode.toUpperCase()} | Cakupan: ${scopeLabel}`,
    '',
  ];

  if (options.includeDatabaseHeader && dbName) {
    const safeDb = dbName.replace(/[`";\s]+/g, '_');
    lines.push(`CREATE DATABASE IF NOT EXISTS \`${safeDb}\`;`);
    lines.push(`USE \`${safeDb}\`;`);
    lines.push('');
  }

  const allTables: SqlTable[] =
    project.tables.length > 0
      ? project.tables
      : collectionsToTablesFallback(project.collections);

  const selectedSet =
    options.selectedEntities && options.selectedEntities.length > 0
      ? new Set(options.selectedEntities.map((n) => n.toLowerCase()))
      : null;

  const tables = selectedSet
    ? allTables.filter((t) => selectedSet.has(t.name.toLowerCase()))
    : allTables;

  for (const table of tables) {
    if (options.contentMode !== 'data_only') {
      const colDefs = table.columns.map(formatSqlColumnDef);
      lines.push(`CREATE TABLE IF NOT EXISTS ${table.name} (\n${colDefs.join(',\n')}\n);`);
      lines.push('');
    }

    if (options.contentMode !== 'schema_only' && table.rows.length > 0) {
      const colNames = table.columns.map((c) => c.name);
      for (const row of table.rows) {
        const vals = colNames.map((cn) => formatSqlInsertLiteral(row[cn]));
        lines.push(`INSERT INTO ${table.name} (${colNames.join(', ')}) VALUES (${vals.join(', ')});`);
      }
      lines.push('');
    }
  }

  if (shouldIncludeScripts && project.scripts && project.scripts.length > 0) {
    const sqlScripts = project.scripts.filter((s) => {
      const isSql =
        s.language === 'sql' ||
        s.kind === 'view' ||
        s.kind === 'trigger' ||
        s.kind === 'function' ||
        s.kind === 'procedure';
      if (!isSql) return false;
      if (selectedSet && (scopeLabel === 'single_entity' || scopeLabel === 'multi_entities')) {
        return s.targetTable ? selectedSet.has(s.targetTable.toLowerCase()) : false;
      }
      return true;
    });

    if (sqlScripts.length > 0) {
      lines.push('-- ==========================================');
      lines.push('-- Fungsi, Procedure, Trigger & View');
      lines.push('-- ==========================================');
      lines.push('');
      for (const scr of sqlScripts) {
        lines.push(`-- [${scr.kind.toUpperCase()}] ${scr.name}${scr.targetTable ? ` (ON ${scr.targetTable})` : ''}`);
        const def = scr.definition.trim();
        lines.push(def.endsWith(';') ? def : `${def};`);
        lines.push('');
      }
    }
  }

  return lines.join('\n').trim() + '\n';
}

export function exportMultiDatabaseSql(
  projects: DatabaseProject[],
  options: Omit<SqlExportOptions, 'scope' | 'includeDatabaseHeader'>,
): string {
  if (projects.length === 0) {
    return '-- Tidak ada database yang dipilih untuk diekspor.\n';
  }
  return projects
    .map((proj) =>
      exportSqlBundle(proj, {
        ...options,
        scope: 'multi_databases',
        includeDatabaseHeader: true,
        databaseName: proj.activeDatabase || proj.name,
      }),
    )
    .join('\n\n');
}

export function exportProjectToSql(project: DatabaseProject): string {
  return exportSqlBundle(project, {
    scope: 'single_database',
    contentMode: 'all',
    includeScripts: true,
  });
}

function buildNoSqlExportPayloadForDb(
  project: DatabaseProject,
  options: NoSqlExportOptions,
): Record<string, unknown> {
  const dbName = options.databaseName || project.activeDatabase || project.name;
  const allCols: NoSqlCollection[] =
    project.collections.length > 0
      ? project.collections
      : tablesToCollectionsFallback(project.tables);

  const selectedSet =
    options.selectedEntities && options.selectedEntities.length > 0
      ? new Set(options.selectedEntities.map((n) => n.toLowerCase()))
      : null;

  const cols = selectedSet
    ? allCols.filter((c) => selectedSet.has(c.name.toLowerCase()))
    : allCols;

  const includeScripts =
    options.contentMode === 'all'
      ? options.includeScripts !== false
      : options.contentMode === 'schema_only'
        ? Boolean(options.includeScripts)
        : false;

  const filteredScripts = includeScripts
    ? (project.scripts || []).filter((s) => {
        const isNoSql =
          s.language === 'json' ||
          s.kind === 'validator' ||
          s.kind === 'index' ||
          s.kind === 'pipeline' ||
          s.kind === 'view';
        if (!isNoSql) return false;
        if (selectedSet && (options.scope === 'single_entity' || options.scope === 'multi_entities')) {
          return s.targetTable ? selectedSet.has(s.targetTable.toLowerCase()) : false;
        }
        return true;
      })
    : [];

  if (options.contentMode === 'data_only') {
    const colDict: Record<string, unknown> = {};
    cols.forEach((c) => {
      colDict[c.name] = c.documents;
    });
    return {
      database: dbName,
      collections: colDict,
    };
  }

  return {
    database: dbName,
    mode: 'nosql',
    collections: cols.map((c) => ({
      name: c.name,
      ...(options.contentMode !== 'data_only'
        ? {
            fieldSchema:
              c.fieldSchema && c.fieldSchema.length > 0
                ? c.fieldSchema
                : inferNoSqlFieldSchemaFromDocs(c.documents),
          }
        : {}),
      ...(options.contentMode !== 'schema_only' ? { documents: c.documents } : {}),
    })),
    ...(includeScripts ? { scripts: filteredScripts } : {}),
  };
}

export function exportNoSqlBundle(project: DatabaseProject, options: NoSqlExportOptions): string {
  const allCols: NoSqlCollection[] =
    project.collections.length > 0
      ? project.collections
      : tablesToCollectionsFallback(project.tables);

  const selectedSet =
    options.selectedEntities && options.selectedEntities.length > 0
      ? new Set(options.selectedEntities.map((n) => n.toLowerCase()))
      : null;

  const cols = selectedSet
    ? allCols.filter((c) => selectedSet.has(c.name.toLowerCase()))
    : allCols;

  if (options.contentMode === 'data_only') {
    if (options.scope === 'single_entity') {
      return exportToJson(cols[0]?.documents || []);
    }
    const dict: Record<string, unknown> = {};
    cols.forEach((c) => {
      dict[c.name] = c.documents;
    });
    return exportToJson(dict);
  }

  const dbPayload = buildNoSqlExportPayloadForDb(project, options);
  return exportToJson({
    format: 'skemalens-nosql',
    scope: options.scope,
    contentMode: options.contentMode,
    ...dbPayload,
  });
}

export function exportMultiDatabaseNoSql(
  projects: DatabaseProject[],
  options: Omit<NoSqlExportOptions, 'scope'>,
): string {
  const databases = projects.map((proj) =>
    buildNoSqlExportPayloadForDb(proj, {
      ...options,
      scope: 'multi_databases',
      databaseName: proj.activeDatabase || proj.name,
    }),
  );

  return exportToJson({
    format: 'skemalens-nosql',
    scope: 'multi_databases',
    contentMode: options.contentMode,
    databases,
  });
}

export function parseDbmlToDataset(dbmlText: string): {
  tables: SqlTable[];
  collections: NoSqlCollection[];
} {
  const parsed = parseDbml(dbmlText);
  if (parsed.tables.length === 0) {
    throw new Error('Tidak ditemukan blok Table { ... } yang valid pada script DBML.');
  }
  const tables: SqlTable[] = parsed.tables.map((t, idx) => ({
    name: t.name,
    columns: t.columns.map((c) => ({
      name: c.name,
      type: c.type,
      length: c.length,
      primaryKey: c.primaryKey,
      unique: c.unique,
      nullable: c.nullable,
      references: c.references
        ? { table: c.references.table, column: c.references.column }
        : undefined,
    })),
    rows: [],
    rowCount: 0,
    position: {
      x: 40 + (idx % 3) * 320,
      y: 40 + Math.floor(idx / 3) * 260,
    },
  }));
  const collections: NoSqlCollection[] = parsed.tables.map((t, idx) => ({
    name: t.name,
    documents: [],
    documentCount: 0,
    fieldSchema: t.columns.map((c) => ({
      name: c.name,
      type: /INT|DEC|NUM|REAL|FLOAT|DOUBLE/i.test(c.type)
        ? 'Number'
        : /BOOL/i.test(c.type)
          ? 'Boolean'
          : /DATE|TIME/i.test(c.type)
            ? 'Date'
            : /JSON|OBJ/i.test(c.type)
              ? 'Object'
              : 'String',
      length: c.length,
      required: !c.nullable || c.primaryKey,
      unique: c.unique,
      refCollection: c.references?.table,
    })),
    position: {
      x: 40 + (idx % 3) * 330,
      y: 40 + Math.floor(idx / 3) * 260,
    },
  }));
  return { tables, collections };
}

export function detectImportFormat(text: string): DatabaseMode | 'csv' | 'dbml' {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'nosql';
  if (
    /^(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(?:CREATE\s+(?:OR\s+REPLACE\s+)?(?:DATABASE|SCHEMA|TABLE|VIEW|TRIGGER|FUNCTION|PROCEDURE)|USE\s+|INSERT\s+INTO|SELECT\b|DELIMITER\b)/i.test(
      trimmed,
    )
  ) {
    return 'sql';
  }
  if (
    /(?:^|\n)\s*(?:Table\s+\S+[\s\S]*?\{|Enum\s+\S+[\s\S]*?\{|Project\s+\S+[\s\S]*?\{|TableGroup\s+\S+[\s\S]*?\{|Ref(?:\s+[A-Za-z0-9_]+)?\s*:)/im.test(
      trimmed,
    )
  ) {
    return 'dbml';
  }
  return 'csv';
}
