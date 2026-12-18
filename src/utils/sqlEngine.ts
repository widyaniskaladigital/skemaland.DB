import type { DbScriptKind, DbScriptObject, QueryResult, SqlBuilderState, SqlColumn, SqlTable } from '../types/db';

interface SelectColumnSpec {
  raw: string;
  alias?: string;
  agg?: 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX';
  arg?: string;
}

interface ConditionNode {
  left: string;
  op: '=' | '!=' | '<>' | '>' | '<' | '>=' | '<=' | 'LIKE' | 'IN' | 'IS NULL' | 'IS NOT NULL';
  right: unknown;
}

function stripOuterParens(str: string): string {
  const s = str.trim();
  if (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let valid = true;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') depth--;
      if (depth === 0 && i < s.length - 1) {
        valid = false;
        break;
      }
    }
    if (valid) return s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let quote: "'" | '"' | null = null;
  const upperInput = input.toUpperCase();
  const upperDelim = delimiter.toUpperCase();

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      current += ch;
      if (ch === quote && input[i - 1] !== '\\') {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(') {
      depth++;
      current += ch;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if (depth === 0 && upperInput.startsWith(upperDelim, i)) {
      parts.push(current.trim());
      current = '';
      i += delimiter.length - 1;
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) {
    parts.push(current.trim());
  }
  return parts;
}

export function parseLiteralValue(raw: string): unknown {
  const s = raw.trim();
  if (/^NULL$/i.test(s)) return null;
  if (/^TRUE$/i.test(s)) return true;
  if (/^FALSE$/i.test(s)) return false;
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1).replace(/\\'/g, "'").replace(/''/g, "'");
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    return Number(s);
  }
  return s;
}

function resolveField(row: Record<string, unknown>, fieldName: string): unknown {
  if (fieldName in row) return row[fieldName];
  const lower = fieldName.toLowerCase();
  for (const key of Object.keys(row)) {
    if (key.toLowerCase() === lower) return row[key];
  }
  const short = lower.includes('.') ? lower.split('.').pop()! : lower;
  for (const key of Object.keys(row)) {
    const keyShort = key.toLowerCase().includes('.') ? key.toLowerCase().split('.').pop()! : key.toLowerCase();
    if (keyShort === short) return row[key];
  }
  return undefined;
}

function evaluateCondition(row: Record<string, unknown>, cond: ConditionNode): boolean {
  const val = resolveField(row, cond.left);
  if (cond.op === 'IS NULL') return val === null || val === undefined;
  if (cond.op === 'IS NOT NULL') return val !== null && val !== undefined;

  if (cond.op === 'IN') {
    const list = Array.isArray(cond.right) ? cond.right : [];
    return list.some((item) => String(item).toLowerCase() === String(val ?? '').toLowerCase());
  }

  if (cond.op === 'LIKE') {
    if (val === null || val === undefined) return false;
    const pattern = String(cond.right ?? '')
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/%/g, '.*')
      .replace(/_/g, '.');
    return new RegExp(`^${pattern}$`, 'i').test(String(val));
  }

  const target = cond.right;
  const bothNum =
    typeof val === 'number' ||
    typeof target === 'number' ||
    (!Number.isNaN(Number(val)) && !Number.isNaN(Number(target)) && val !== '' && target !== '' && typeof val !== 'boolean');

  if (bothNum && val !== null && target !== null && val !== undefined && target !== undefined) {
    const nVal = Number(val);
    const nTarget = Number(target);
    if (!Number.isNaN(nVal) && !Number.isNaN(nTarget)) {
      switch (cond.op) {
        case '=':
          return nVal === nTarget;
        case '!=':
        case '<>':
          return nVal !== nTarget;
        case '>':
          return nVal > nTarget;
        case '<':
          return nVal < nTarget;
        case '>=':
          return nVal >= nTarget;
        case '<=':
          return nVal <= nTarget;
      }
    }
  }

  const sVal = val === null || val === undefined ? '' : String(val).toLowerCase();
  const sTarget = target === null || target === undefined ? '' : String(target).toLowerCase();
  switch (cond.op) {
    case '=':
      return sVal === sTarget;
    case '!=':
    case '<>':
      return sVal !== sTarget;
    case '>':
      return sVal > sTarget;
    case '<':
      return sVal < sTarget;
    case '>=':
      return sVal >= sTarget;
    case '<=':
      return sVal <= sTarget;
  }
  return false;
}

function parseSingleCondition(expr: string): ConditionNode {
  const clean = stripOuterParens(expr);
  const nullMatch = clean.match(/^([A-Za-z0-9_.]+)\s+IS\s+(NOT\s+)?NULL$/i);
  if (nullMatch) {
    return {
      left: nullMatch[1],
      op: nullMatch[2] ? 'IS NOT NULL' : 'IS NULL',
      right: null,
    };
  }

  const inMatch = clean.match(/^([A-Za-z0-9_.]+)\s+IN\s*\((.+)\)$/i);
  if (inMatch) {
    const items = splitTopLevel(inMatch[2], ',').map(parseLiteralValue);
    return { left: inMatch[1], op: 'IN', right: items };
  }

  const likeMatch = clean.match(/^([A-Za-z0-9_.]+)\s+LIKE\s+(.+)$/i);
  if (likeMatch) {
    return { left: likeMatch[1], op: 'LIKE', right: parseLiteralValue(likeMatch[2]) };
  }

  const compMatch = clean.match(/^([A-Za-z0-9_.]+)\s*(=|!=|<>|>=|<=|>|<)\s*(.+)$/);
  if (!compMatch) {
    throw new Error(`Klausa kondisi tidak valid: "${clean}"`);
  }
  return {
    left: compMatch[1],
    op: compMatch[2] as ConditionNode['op'],
    right: parseLiteralValue(compMatch[3]),
  };
}

function evaluateWhere(row: Record<string, unknown>, whereClause: string): boolean {
  if (!whereClause.trim()) return true;
  const orBranches = splitTopLevel(stripOuterParens(whereClause), ' OR ');
  return orBranches.some((branch) => {
    const andParts = splitTopLevel(stripOuterParens(branch), ' AND ');
    return andParts.every((part) => evaluateCondition(row, parseSingleCondition(part)));
  });
}

function parseSelectSpec(rawExpr: string): SelectColumnSpec {
  const asMatch = rawExpr.match(/^(.+?)\s+AS\s+([A-Za-z0-9_]+)$/i);
  const expr = asMatch ? asMatch[1].trim() : rawExpr.trim();
  const alias = asMatch ? asMatch[2].trim() : undefined;

  const aggMatch = expr.match(/^(COUNT|SUM|AVG|MIN|MAX)\s*\(\s*([^)]+)\s*\)$/i);
  if (aggMatch) {
    const aggUpper = aggMatch[1].toUpperCase();
    const agg = aggUpper as NonNullable<SelectColumnSpec['agg']>;
    const arg = aggMatch[2].trim();
    return {
      raw: expr,
      alias: alias || `${aggUpper.toLowerCase()}_${arg === '*' ? 'all' : arg.split('.').pop()}`,
      agg,
      arg,
    };
  }
  return { raw: expr, alias };
}

function computeAggregate(
  groupRows: Record<string, unknown>[],
  spec: SelectColumnSpec,
): unknown {
  if (!spec.agg || !spec.arg) return null;
  if (spec.agg === 'COUNT') {
    if (spec.arg === '*') return groupRows.length;
    return groupRows.filter((r) => {
      const v = resolveField(r, spec.arg!);
      return v !== null && v !== undefined;
    }).length;
  }

  const nums = groupRows
    .map((r) => Number(resolveField(r, spec.arg!)))
    .filter((n) => !Number.isNaN(n));
  if (nums.length === 0) return 0;

  switch (spec.agg) {
    case 'SUM':
      return nums.reduce((a, b) => a + b, 0);
    case 'AVG':
      return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2));
    case 'MIN':
      return Math.min(...nums);
    case 'MAX':
      return Math.max(...nums);
  }
}

export function executeSqlQuery(
  rawSql: string,
  tablesInput: SqlTable[],
  scriptsInput: DbScriptObject[] = [],
): { result: QueryResult; updatedTables?: SqlTable[]; updatedScripts?: DbScriptObject[] } {
  const start = performance.now();
  const tables = tablesInput.map((t) => ({
    ...t,
    columns: [...t.columns],
    rows: t.rows.map((r) => ({ ...r })),
  }));
  const scripts = scriptsInput.map((s) => ({ ...s }));

  const cleaned = rawSql
    .replace(/--.*$/gm, '')
    .trim()
    .replace(/;+$/, '')
    .trim();

  if (!cleaned) {
    return {
      result: {
        columns: [],
        rows: [],
        message: 'Query kosong.',
        executionTimeMs: 0,
        queryType: 'select',
        error: 'Masukkan perintah SQL terlebih dahulu.',
      },
    };
  }

  try {
    // Handle CREATE TABLE
    if (/^CREATE\s+TABLE\s+/i.test(cleaned)) {
      const match = cleaned.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_]+)\s*\(([\s\S]+)\)$/i);
      if (!match) {
        throw new Error('Sintaks CREATE TABLE tidak valid. Contoh: CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT)');
      }
      const tableName = match[1];
      if (tables.some((t) => t.name.toLowerCase() === tableName.toLowerCase())) {
        throw new Error(`Tabel "${tableName}" sudah ada.`);
      }
      const colDefs = splitTopLevel(match[2], ',');
      const columns: SqlColumn[] = [];
      for (const def of colDefs) {
        if (/^(PRIMARY\s+KEY|FOREIGN\s+KEY|CONSTRAINT)/i.test(def)) continue;
        const colMatch = def
          .trim()
          .match(/^["`]?([A-Za-z0-9_]+)["`]?\s+([A-Za-z0-9_]+(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?)([\s\S]*)$/);
        if (!colMatch) continue;
        const colName = colMatch[1];
        const formattedType = colMatch[2].replace(/\s+/g, '').toUpperCase();
        const rest = colMatch[3] || '';
        const lenMatch = formattedType.match(/\(([^)]+)\)/);
        const refMatch = rest.match(/REFERENCES\s+["`]?([A-Za-z0-9_]+)["`]?\s*\(\s*["`]?([A-Za-z0-9_]+)["`]?\s*\)/i);
        columns.push({
          name: colName,
          type: formattedType,
          length: lenMatch ? lenMatch[1] : undefined,
          primaryKey: /PRIMARY\s+KEY/i.test(rest),
          unique: /UNIQUE/i.test(rest) || /PRIMARY\s+KEY/i.test(rest),
          nullable: !/NOT\s+NULL/i.test(rest) && !/PRIMARY\s+KEY/i.test(rest),
          references: refMatch ? { table: refMatch[1], column: refMatch[2] } : undefined,
        });
      }
      const newTable: SqlTable = {
        name: tableName,
        columns,
        rows: [],
        rowCount: 0,
        position: { x: 60 + tables.length * 40, y: 60 + (tables.length % 3) * 120 },
      };
      const updatedTables = [...tables, newTable];
      return {
        updatedTables,
        result: {
          columns: ['status', 'table_name', 'columns'],
          rows: [{ status: 'Dibuat', table_name: tableName, columns: columns.length }],
          affectedRows: 0,
          message: `Tabel "${tableName}" berhasil dibuat dengan ${columns.length} kolom.`,
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: 'ddl',
        },
      };
    }

    // Handle CREATE [OR REPLACE] VIEW
    if (/^CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+/i.test(cleaned)) {
      const viewMatch = cleaned.match(
        /^CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([A-Za-z0-9_]+)["`]?\s+AS\s+([\s\S]+)$/i,
      );
      if (!viewMatch) {
        throw new Error('Sintaks CREATE VIEW tidak valid. Contoh: CREATE VIEW v_aktif AS SELECT * FROM users;');
      }
      const viewName = viewMatch[1];
      const selectBody = viewMatch[2].trim();
      const targetMatch = selectBody.match(/\bFROM\s+["`]?([A-Za-z0-9_]+)["`]?/i);
      const newScript: DbScriptObject = {
        id: `scr-view-${viewName.toLowerCase()}`,
        name: viewName,
        kind: 'view',
        targetTable: targetMatch ? targetMatch[1] : undefined,
        language: 'sql',
        definition: `${cleaned};`,
        description: targetMatch ? `View dari tabel ${targetMatch[1]}` : 'View SQL',
      };
      const existingIdx = scripts.findIndex(
        (s) => s.kind === 'view' && s.name.toLowerCase() === viewName.toLowerCase(),
      );
      const updatedScripts =
        existingIdx >= 0
          ? scripts.map((s, idx) => (idx === existingIdx ? newScript : s))
          : [...scripts, newScript];

      return {
        updatedScripts,
        result: {
          columns: ['status', 'view_name', 'target_table'],
          rows: [{ status: 'Disimpan', view_name: viewName, target_table: newScript.targetTable || '-' }],
          affectedRows: 0,
          message: `View "${viewName}" berhasil disimpan. Anda dapat menjalankan SELECT * FROM ${viewName}.`,
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: 'ddl',
        },
      };
    }

    // Handle CREATE [OR REPLACE] PROCEDURE | FUNCTION | TRIGGER
    if (/^CREATE\s+(?:OR\s+REPLACE\s+)?(?:PROCEDURE|FUNCTION|TRIGGER)\s+/i.test(cleaned)) {
      const objMatch = cleaned.match(
        /^CREATE\s+(?:OR\s+REPLACE\s+)?(PROCEDURE|FUNCTION|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([A-Za-z0-9_]+)["`]?([\s\S]*)$/i,
      );
      if (!objMatch) {
        throw new Error('Sintaks CREATE PROCEDURE/FUNCTION/TRIGGER tidak valid.');
      }
      const kind = objMatch[1].toLowerCase() as DbScriptKind;
      const objName = objMatch[2];
      const onTableMatch = cleaned.match(/\bON\s+["`]?([A-Za-z0-9_]+)["`]?/i);
      const timingMatch = cleaned.match(/\b(BEFORE|AFTER|INSTEAD\s+OF)\s+(INSERT|UPDATE|DELETE)/i);

      const newScript: DbScriptObject = {
        id: `scr-${kind}-${objName.toLowerCase()}`,
        name: objName,
        kind,
        targetTable: onTableMatch ? onTableMatch[1] : undefined,
        timing: timingMatch ? `${timingMatch[1].toUpperCase()} ${timingMatch[2].toUpperCase()}` : undefined,
        language: 'sql',
        definition: `${cleaned};`,
        description: `${objMatch[1].toUpperCase()} "${objName}"`,
      };
      const existingIdx = scripts.findIndex(
        (s) => s.kind === kind && s.name.toLowerCase() === objName.toLowerCase(),
      );
      const updatedScripts =
        existingIdx >= 0
          ? scripts.map((s, idx) => (idx === existingIdx ? newScript : s))
          : [...scripts, newScript];

      return {
        updatedScripts,
        result: {
          columns: ['status', 'kind', 'name'],
          rows: [{ status: 'Disimpan', kind: kind.toUpperCase(), name: objName }],
          affectedRows: 0,
          message: `${objMatch[1].toUpperCase()} "${objName}" berhasil disimpan ke Skrip DB.`,
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: 'ddl',
        },
      };
    }

    // Handle DROP VIEW | TRIGGER | PROCEDURE | FUNCTION
    if (/^DROP\s+(?:VIEW|TRIGGER|PROCEDURE|FUNCTION)\s+/i.test(cleaned)) {
      const dropMatch = cleaned.match(
        /^DROP\s+(VIEW|TRIGGER|PROCEDURE|FUNCTION)\s+(?:IF\s+EXISTS\s+)?["`]?([A-Za-z0-9_]+)["`]?$/i,
      );
      if (!dropMatch) {
        throw new Error('Sintaks DROP VIEW/TRIGGER/PROCEDURE/FUNCTION tidak valid.');
      }
      const kind = dropMatch[1].toLowerCase() as DbScriptKind;
      const objName = dropMatch[2];
      const updatedScripts = scripts.filter(
        (s) => !(s.kind === kind && s.name.toLowerCase() === objName.toLowerCase()),
      );
      return {
        updatedScripts,
        result: {
          columns: ['status', 'kind', 'name'],
          rows: [{ status: 'Dihapus', kind: kind.toUpperCase(), name: objName }],
          affectedRows: 0,
          message: `${dropMatch[1].toUpperCase()} "${objName}" telah dihapus.`,
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: 'ddl',
        },
      };
    }

    // Handle CALL procedure_name(...)
    if (/^CALL\s+/i.test(cleaned)) {
      const callMatch = cleaned.match(/^CALL\s+["`]?([A-Za-z0-9_]+)["`]?\s*\(([\s\S]*)\)$/i);
      const procName = callMatch ? callMatch[1] : cleaned.replace(/^CALL\s+/i, '').trim();
      const proc = scripts.find(
        (s) => (s.kind === 'procedure' || s.kind === 'function') && s.name.toLowerCase() === procName.toLowerCase(),
      );
      if (!proc) {
        throw new Error(`Procedure "${procName}" tidak ditemukan di Skrip DB.`);
      }
      const innerSelect = proc.definition.match(/(SELECT\s+[\s\S]+?)(?:;|\s+END\b|$)/i);
      if (innerSelect) {
        const sub = executeSqlQuery(innerSelect[1], tables, scripts);
        return {
          ...sub,
          result: {
            ...sub.result,
            message: `Procedure "${proc.name}" dijalankan (${sub.result.rows.length} baris).`,
          },
        };
      }
      return {
        result: {
          columns: ['procedure', 'status'],
          rows: [{ procedure: proc.name, status: 'Dieksekusi' }],
          affectedRows: 0,
          message: `Procedure "${proc.name}" berhasil dijalankan.`,
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: 'mutation',
        },
      };
    }

    // Handle INSERT INTO
    if (/^INSERT\s+INTO\s+/i.test(cleaned)) {
      const match = cleaned.match(
        /^INSERT\s+INTO\s+([A-Za-z0-9_]+)\s*(?:\(([^)]+)\))?\s*VALUES\s*([\s\S]+)$/i,
      );
      if (!match) {
        throw new Error('Sintaks INSERT INTO tidak valid.');
      }
      const tableName = match[1];
      const targetTable = tables.find((t) => t.name.toLowerCase() === tableName.toLowerCase());
      if (!targetTable) throw new Error(`Tabel "${tableName}" tidak ditemukan.`);

      const colNames = match[2]
        ? splitTopLevel(match[2], ',').map((c) => c.replace(/[`"]/g, '').trim())
        : targetTable.columns.map((c) => c.name);

      const tupleMatches = splitTopLevel(match[3], '),').map((t) =>
        t.replace(/^\(/, '').replace(/\)$/, '').trim(),
      );

      let inserted = 0;
      for (const tuple of tupleMatches) {
        const vals = splitTopLevel(tuple, ',').map(parseLiteralValue);
        const newRow: Record<string, unknown> = {};
        colNames.forEach((col, idx) => {
          newRow[col] = vals[idx] ?? null;
        });
        targetTable.rows.push(newRow);
        inserted++;
      }
      targetTable.rowCount = targetTable.rows.length;

      return {
        updatedTables: tables,
        result: {
          columns: colNames,
          rows: targetTable.rows.slice(-inserted),
          affectedRows: inserted,
          message: `${inserted} baris berhasil ditambahkan ke tabel "${targetTable.name}".`,
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: 'mutation',
        },
      };
    }

    // Handle DELETE FROM
    if (/^DELETE\s+FROM\s+/i.test(cleaned)) {
      const match = cleaned.match(/^DELETE\s+FROM\s+([A-Za-z0-9_]+)(?:\s+WHERE\s+([\s\S]+))?$/i);
      if (!match) throw new Error('Sintaks DELETE FROM tidak valid.');
      const targetTable = tables.find((t) => t.name.toLowerCase() === match[1].toLowerCase());
      if (!targetTable) throw new Error(`Tabel "${match[1]}" tidak ditemukan.`);
      const before = targetTable.rows.length;
      const whereClause = match[2] || '';
      targetTable.rows = whereClause
        ? targetTable.rows.filter((r) => !evaluateWhere(r, whereClause))
        : [];
      const deleted = before - targetTable.rows.length;
      targetTable.rowCount = targetTable.rows.length;
      return {
        updatedTables: tables,
        result: {
          columns: ['tabel', 'baris_terhapus'],
          rows: [{ tabel: targetTable.name, baris_terhapus: deleted }],
          affectedRows: deleted,
          message: `${deleted} baris dihapus dari tabel "${targetTable.name}".`,
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: 'mutation',
        },
      };
    }

    // Handle UPDATE
    if (/^UPDATE\s+/i.test(cleaned)) {
      const match = cleaned.match(
        /^UPDATE\s+([A-Za-z0-9_]+)\s+SET\s+([\s\S]+?)(?:\s+WHERE\s+([\s\S]+))?$/i,
      );
      if (!match) throw new Error('Sintaks UPDATE tidak valid.');
      const targetTable = tables.find((t) => t.name.toLowerCase() === match[1].toLowerCase());
      if (!targetTable) throw new Error(`Tabel "${match[1]}" tidak ditemukan.`);

      const assignments = splitTopLevel(match[2], ',').map((pair) => {
        const eqIdx = pair.indexOf('=');
        if (eqIdx === -1) throw new Error(`Assignment SET tidak valid: ${pair}`);
        return {
          col: pair.slice(0, eqIdx).trim(),
          val: parseLiteralValue(pair.slice(eqIdx + 1).trim()),
        };
      });
      const whereClause = match[3] || '';
      let updated = 0;
      targetTable.rows = targetTable.rows.map((r) => {
        if (!whereClause || evaluateWhere(r, whereClause)) {
          updated++;
          const copy = { ...r };
          for (const a of assignments) {
            copy[a.col] = a.val;
          }
          return copy;
        }
        return r;
      });
      targetTable.rowCount = targetTable.rows.length;

      return {
        updatedTables: tables,
        result: {
          columns: ['tabel', 'baris_diperbarui'],
          rows: [{ tabel: targetTable.name, baris_diperbarui: updated }],
          affectedRows: updated,
          message: `${updated} baris diperbarui di tabel "${targetTable.name}".`,
          executionTimeMs: Number((performance.now() - start).toFixed(2)),
          queryType: 'mutation',
        },
      };
    }

    // Handle SELECT
    const normalized = cleaned.replace(/\s+/g, ' ').trim();
    const selectMatch = normalized.match(
      /^SELECT\s+(DISTINCT\s+)?(.+?)\s+FROM\s+([A-Za-z0-9_]+)(?:\s+(?:AS\s+)?([A-Za-z0-9_]+))?(.*)$/i,
    );
    if (!selectMatch) {
      throw new Error('Sintaks SELECT tidak dikenali. Gunakan format: SELECT ... FROM nama_tabel ...');
    }

    const isDistinct = Boolean(selectMatch[1]);
    const selectColsRaw = selectMatch[2].trim();
    const baseTableName = selectMatch[3].trim();
    const baseAlias = selectMatch[4] && !/^(JOIN|INNER|LEFT|WHERE|GROUP|ORDER|LIMIT)$/i.test(selectMatch[4])
      ? selectMatch[4].trim()
      : baseTableName;
    let remainder = selectMatch[4] && baseAlias === baseTableName
      ? `${selectMatch[4]} ${selectMatch[5] || ''}`.trim()
      : (selectMatch[5] || '').trim();

    let baseTable = tables.find((t) => t.name.toLowerCase() === baseTableName.toLowerCase());
    if (!baseTable) {
      const viewScript = scripts.find(
        (s) => s.kind === 'view' && s.name.toLowerCase() === baseTableName.toLowerCase(),
      );
      if (viewScript) {
        const asMatch = viewScript.definition.match(/\bAS\s+(SELECT\s+[\s\S]+)$/i);
        const viewQuery = (asMatch ? asMatch[1] : viewScript.definition).trim();
        const viewSub = executeSqlQuery(viewQuery, tables, scripts.filter((s) => s.id !== viewScript.id));
        if (viewSub.result.error) {
          throw new Error(`View "${viewScript.name}" gagal dijalankan: ${viewSub.result.error}`);
        }
        baseTable = {
          name: viewScript.name,
          columns: viewSub.result.columns.map((c) => ({ name: c, type: 'TEXT' })),
          rows: viewSub.result.rows,
          rowCount: viewSub.result.rows.length,
        };
      }
    }
    if (!baseTable) {
      throw new Error(`Tabel atau View "${baseTableName}" tidak ditemukan.`);
    }

    // Build initial combined rows with qualified keys
    let workingRows: Record<string, unknown>[] = baseTable.rows.map((row) => {
      const qualified: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        qualified[`${baseTable.name}.${k}`] = v;
        if (baseAlias !== baseTable.name) {
          qualified[`${baseAlias}.${k}`] = v;
        }
        if (!(k in qualified)) {
          qualified[k] = v;
        }
      }
      return qualified;
    });

    // Parse JOIN clauses sequentially
    const joinRegex = /^(INNER\s+JOIN|LEFT\s+JOIN|JOIN)\s+([A-Za-z0-9_]+)(?:\s+(?:AS\s+)?([A-Za-z0-9_]+))?\s+ON\s+([A-Za-z0-9_.]+)\s*=\s*([A-Za-z0-9_.]+)(.*)$/i;
    while (joinRegex.test(remainder)) {
      const jm = remainder.match(joinRegex)!;
      const isLeft = /^LEFT/i.test(jm[1]);
      const joinTableName = jm[2];
      const joinAlias =
        jm[3] && !/^(WHERE|GROUP|ORDER|LIMIT|JOIN|INNER|LEFT)$/i.test(jm[3])
          ? jm[3]
          : joinTableName;
      const leftOn = jm[4];
      const rightOn = jm[5];
      remainder = (jm[6] || '').trim();

      const joinTable = tables.find((t) => t.name.toLowerCase() === joinTableName.toLowerCase());
      if (!joinTable) {
        throw new Error(`Tabel JOIN "${joinTableName}" tidak ditemukan.`);
      }

      const nextRows: Record<string, unknown>[] = [];
      for (const wRow of workingRows) {
        let matchedAny = false;
        for (const jRow of joinTable.rows) {
          const jQualified: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(jRow)) {
            jQualified[`${joinTable.name}.${k}`] = v;
            if (joinAlias !== joinTable.name) {
              jQualified[`${joinAlias}.${k}`] = v;
            }
          }
          const merged = { ...wRow, ...jQualified };
          const lVal = resolveField(merged, leftOn);
          const rVal = resolveField(merged, rightOn);
          if (lVal !== undefined && rVal !== undefined && String(lVal) === String(rVal)) {
            matchedAny = true;
            for (const [k, v] of Object.entries(jRow)) {
              if (!(k in merged)) merged[k] = v;
            }
            nextRows.push(merged);
          }
        }
        if (isLeft && !matchedAny) {
          const nullFill: Record<string, unknown> = { ...wRow };
          for (const col of joinTable.columns) {
            nullFill[`${joinTable.name}.${col.name}`] = null;
          }
          nextRows.push(nullFill);
        }
      }
      workingRows = nextRows;
    }

    // Extract WHERE, GROUP BY, ORDER BY, LIMIT
    let whereClause = '';
    let groupByClause = '';
    let orderByClause = '';
    let limitCount: number | null = null;

    const limitMatch = remainder.match(/^(.*?)\s*\bLIMIT\s+(\d+)\s*$/i);
    if (limitMatch) {
      remainder = limitMatch[1].trim();
      limitCount = Number(limitMatch[2]);
    }

    const orderMatch = remainder.match(/^(.*?)\s*\bORDER\s+BY\s+(.+?)$/i);
    if (orderMatch) {
      remainder = orderMatch[1].trim();
      orderByClause = orderMatch[2].trim();
    }

    const groupMatch = remainder.match(/^(.*?)\s*\bGROUP\s+BY\s+(.+?)$/i);
    if (groupMatch) {
      remainder = groupMatch[1].trim();
      groupByClause = groupMatch[2].trim();
    }

    const whereMatch = remainder.match(/^\bWHERE\s+(.+)$/i);
    if (whereMatch) {
      whereClause = whereMatch[1].trim();
    } else if (remainder.trim().length > 0) {
      throw new Error(`Klausa SQL tidak dikenali di sekitar: "${remainder}"`);
    }

    // Apply WHERE
    if (whereClause) {
      workingRows = workingRows.filter((r) => evaluateWhere(r, whereClause));
    }

    // Parse SELECT columns
    const specs: SelectColumnSpec[] =
      selectColsRaw === '*'
        ? []
        : splitTopLevel(selectColsRaw, ',').map(parseSelectSpec);

    const hasAggregates = specs.some((s) => Boolean(s.agg));

    let projectedRows: Record<string, unknown>[] = [];
    let outputColumns: string[] = [];

    if (groupByClause || hasAggregates) {
      const groupCols = groupByClause
        ? splitTopLevel(groupByClause, ',').map((c) => c.trim())
        : [];
      const groups = new Map<string, Record<string, unknown>[]>();

      for (const row of workingRows) {
        const key =
          groupCols.length > 0
            ? groupCols.map((gc) => String(resolveField(row, gc) ?? 'NULL')).join('||')
            : '__ALL__';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(row);
      }

      if (groups.size === 0 && groupCols.length === 0) {
        groups.set('__ALL__', []);
      }

      for (const [, groupRows] of groups.entries()) {
        const outRow: Record<string, unknown> = {};
        const sampleRow = groupRows[0] || {};
        for (const spec of specs) {
          const outKey =
            spec.alias || (spec.raw.includes('.') ? spec.raw.split('.').pop()! : spec.raw);
          if (spec.agg) {
            outRow[outKey] = computeAggregate(groupRows, spec);
          } else {
            outRow[outKey] = resolveField(sampleRow, spec.raw) ?? null;
          }
        }
        projectedRows.push(outRow);
      }
      outputColumns = specs.map(
        (s) => s.alias || (s.raw.includes('.') ? s.raw.split('.').pop()! : s.raw),
      );
    } else if (selectColsRaw === '*') {
      // Deduplicate un-aliased base columns cleanly
      const colSet = new Set<string>();
      for (const col of baseTable.columns) colSet.add(col.name);
      if (workingRows.length > 0) {
        for (const k of Object.keys(workingRows[0])) {
          if (!k.includes('.')) colSet.add(k);
        }
      }
      outputColumns = Array.from(colSet);
      projectedRows = workingRows.map((row) => {
        const out: Record<string, unknown> = {};
        for (const col of outputColumns) {
          out[col] = resolveField(row, col) ?? null;
        }
        return out;
      });
    } else {
      outputColumns = specs.map(
        (s) => s.alias || (s.raw.includes('.') ? s.raw.split('.').pop()! : s.raw),
      );
      projectedRows = workingRows.map((row) => {
        const out: Record<string, unknown> = {};
        specs.forEach((spec, idx) => {
          const outKey = outputColumns[idx];
          out[outKey] = resolveField(row, spec.raw) ?? null;
        });
        return out;
      });
    }

    if (isDistinct) {
      const seen = new Set<string>();
      projectedRows = projectedRows.filter((r) => {
        const sig = JSON.stringify(r);
        if (seen.has(sig)) return false;
        seen.add(sig);
        return true;
      });
    }

    // Apply ORDER BY
    if (orderByClause) {
      const orderSpecs = splitTopLevel(orderByClause, ',').map((item) => {
        const parts = item.trim().split(/\s+/);
        return {
          field: parts[0],
          dir: (parts[1] || 'ASC').toUpperCase() === 'DESC' ? -1 : 1,
        };
      });
      projectedRows.sort((a, b) => {
        for (const os of orderSpecs) {
          const va = resolveField(a, os.field);
          const vb = resolveField(b, os.field);
          if (va === vb) continue;
          if (va === null || va === undefined) return 1;
          if (vb === null || vb === undefined) return -1;
          if (typeof va === 'number' && typeof vb === 'number') {
            return (va - vb) * os.dir;
          }
          return String(va).localeCompare(String(vb)) * os.dir;
        }
        return 0;
      });
    }

    if (limitCount !== null) {
      projectedRows = projectedRows.slice(0, limitCount);
    }

    return {
      result: {
        columns: outputColumns,
        rows: projectedRows,
        message: `${projectedRows.length} baris ditampilkan.`,
        executionTimeMs: Number((performance.now() - start).toFixed(2)),
        queryType: 'select',
      },
    };
  } catch (err) {
    return {
      result: {
        columns: [],
        rows: [],
        message: 'Eksekusi SQL gagal.',
        executionTimeMs: Number((performance.now() - start).toFixed(2)),
        queryType: 'select',
        error: err instanceof Error ? err.message : 'Kesalahan sintaks SQL.',
      },
    };
  }
}

export function buildSqlFromBuilder(state: SqlBuilderState): string {
  if (!state.table) return '';

  const parts: string[] = [];
  if (state.aggregateFunc && state.groupBy) {
    const aggTarget = state.aggregateCol || '*';
    const aggAlias = `${state.aggregateFunc.toLowerCase()}_val`;
    parts.push(`SELECT ${state.groupBy}, ${state.aggregateFunc}(${aggTarget}) AS ${aggAlias}`);
  } else if (state.aggregateFunc && !state.groupBy) {
    const aggTarget = state.aggregateCol || '*';
    parts.push(`SELECT ${state.aggregateFunc}(${aggTarget}) AS ${state.aggregateFunc.toLowerCase()}_val`);
  } else if (state.columns.length > 0) {
    parts.push(`SELECT ${state.columns.join(', ')}`);
  } else {
    parts.push('SELECT *');
  }

  parts.push(`FROM ${state.table}`);

  if (state.joinTable && state.joinLocalCol && state.joinForeignCol) {
    const joinKw = state.joinType === 'LEFT' ? 'LEFT JOIN' : 'INNER JOIN';
    parts.push(
      `${joinKw} ${state.joinTable} ON ${state.table}.${state.joinLocalCol} = ${state.joinTable}.${state.joinForeignCol}`,
    );
  }

  const validFilters = state.filters.filter((f) => f.column && f.value.trim() !== '');
  if (validFilters.length > 0) {
    const clauses = validFilters.map((f) => {
      const val = f.value.trim();
      if (f.operator === 'IN') {
        const list = val
          .split(',')
          .map((item) => {
            const t = item.trim();
            return /^-?\d+(\.\d+)?$/.test(t) ? t : `'${t.replace(/'/g, "''")}'`;
          })
          .join(', ');
        return `${f.column} IN (${list})`;
      }
      const formattedVal = /^-?\d+(\.\d+)?$/.test(val)
        ? val
        : `'${val.replace(/'/g, "''")}'`;
      return `${f.column} ${f.operator} ${formattedVal}`;
    });
    parts.push(`WHERE ${clauses.join(' AND ')}`);
  }

  if (state.groupBy) {
    parts.push(`GROUP BY ${state.groupBy}`);
  }

  if (state.orderBy) {
    parts.push(`ORDER BY ${state.orderBy} ${state.orderDir}`);
  }

  if (state.limit > 0) {
    parts.push(`LIMIT ${state.limit}`);
  }

  return `${parts.join('\n')};`;
}
