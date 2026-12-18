import type {
  DatabaseProject,
  NoSqlFieldSpec,
  RelationCardinality,
  SchemaRelation,
  SqlColumnDraft,
} from '../types/db';
import {
  buildSchemaNodes,
  detectNoSqlRelations,
  detectSqlRelations,
} from './schemaHelpers';
import {
  assertSafeIdentifier,
  buildColumnDefinitionSql,
  buildCreateTableSql,
  buildDropTableSql,
  formatColumnType,
  parseColumnTypeSpec,
  quoteIdent,
} from './schemaMutations';

export interface ParsedDbmlColumn {
  name: string;
  type: string;
  length?: string;
  primaryKey: boolean;
  unique: boolean;
  nullable: boolean;
  note?: string;
  references?: {
    table: string;
    column: string;
    cardinality: RelationCardinality;
  };
}

export interface ParsedDbmlTable {
  name: string;
  note?: string;
  columns: ParsedDbmlColumn[];
}

export interface DbmlParseResult {
  tables: ParsedDbmlTable[];
  relations: SchemaRelation[];
  warnings: string[];
  enums?: string[];
}

export interface DbmlSyncPlan {
  createTables: { name: string; columns: SqlColumnDraft[] }[];
  addColumns: { tableName: string; column: SqlColumnDraft }[];
  updateColumns: { tableName: string; column: SqlColumnDraft }[];
  dropTables: string[];
  sqlStatements: string[];
  nosqlCreateCollections: { name: string; fields: NoSqlFieldSpec[] }[];
  nosqlAddFields: { collectionName: string; fields: NoSqlFieldSpec[] }[];
  nosqlDropCollections: string[];
}

export const DBDIAGRAM_SAMPLE_TEMPLATE = `// Contoh DBML standar dbdiagram.io (1:1, 1:N, Enum, Indexes)
Enum order_status {
  pending
  paid
  shipped
  cancelled
}

Table users as U {
  id integer [pk, increment]
  username varchar(60) [unique, not null]
  email varchar(120) [unique, not null]
  created_at timestamp [default: \`now()\`]
}

Table user_profiles {
  id integer [pk, increment]
  user_id integer [unique, not null, ref: - U.id]
  full_name varchar(120) [not null]
  phone varchar(30)
}

Table orders {
  id integer [pk, increment]
  user_id integer [not null]
  status order_status [not null, default: 'pending']
  total decimal(12,2) [not null]
  created_at timestamp
}

Ref fk_orders_user: orders.user_id > U.id [delete: cascade, update: no action]`;

function formatTypeForDbml(rawType: string, explicitLength?: string): string {
  const { baseType, length } = parseColumnTypeSpec(rawType);
  const len = explicitLength || length;
  let lower = baseType.toLowerCase();
  if (lower === 'double precision') lower = 'double';
  else if (lower === 'character varying') lower = 'varchar';
  else if (lower === 'timestamp without time zone') lower = 'timestamp';
  else if (lower === 'timestamp with time zone') lower = 'timestamptz';
  return len ? `${lower}(${len})` : lower;
}

function makeEdgeKey(fromTable: string, fromCol: string, toTable: string, toCol: string): string {
  return `${fromTable.toLowerCase()}.${fromCol.toLowerCase()}->${toTable.toLowerCase()}.${toCol.toLowerCase()}`;
}

export function projectToDbml(project: DatabaseProject): string {
  const lines: string[] = [];
  lines.push(`// SkemaLens DBML — ${project.name} (${(project.engine || project.mode).toUpperCase()})`);
  if (project.activeDatabase) {
    lines.push(`// Database aktif: ${project.activeDatabase}`);
  }
  lines.push('');

  if (project.mode === 'sql') {
    const relations = detectSqlRelations(project);
    const definedTableCols = new Map<string, Set<string>>();
    for (const t of project.tables) {
      definedTableCols.set(
        t.name.toLowerCase(),
        new Set(t.columns.map((c) => c.name.toLowerCase())),
      );
    }
    const emittedEdges = new Set<string>();
    const omittedRefs: string[] = [];
    const omittedSet = new Set<string>();

    const hasTarget = (tbl: string, col: string) => {
      const cols = definedTableCols.get(tbl.toLowerCase());
      if (!cols) return false;
      return cols.size === 0 || cols.has(col.toLowerCase());
    };

    for (const table of project.tables) {
      lines.push(`Table ${table.name} {`);
      for (const col of table.columns) {
        const dbmlType = formatTypeForDbml(col.type, col.length);
        const attrs: string[] = [];
        if (col.primaryKey) attrs.push('pk');
        if (col.unique && !col.primaryKey) attrs.push('unique');
        if (col.nullable === false && !col.primaryKey) attrs.push('not null');
        if (col.references) {
          const edgeKey = makeEdgeKey(
            table.name,
            col.name,
            col.references.table,
            col.references.column,
          );
          if (hasTarget(col.references.table, col.references.column)) {
            if (!emittedEdges.has(edgeKey)) {
              const rel = relations.find(
                (r) =>
                  r.fromTable.toLowerCase() === table.name.toLowerCase() &&
                  r.fromColumn.toLowerCase() === col.name.toLowerCase(),
              );
              const sym = rel?.cardinality === '1:1' ? '-' : '>';
              attrs.push(`ref: ${sym} ${col.references.table}.${col.references.column}`);
              emittedEdges.add(edgeKey);
            }
          } else if (!omittedSet.has(edgeKey)) {
            omittedSet.add(edgeKey);
            omittedRefs.push(
              `${table.name}.${col.name} -> ${col.references.table}.${col.references.column}`,
            );
          }
        }
        const attrBlock = attrs.length > 0 ? ` [${attrs.join(', ')}]` : '';
        lines.push(`  ${col.name} ${dbmlType}${attrBlock}`);
      }
      lines.push('}');
      lines.push('');
    }

    const extraRefLines: string[] = [];
    for (const rel of relations) {
      const edgeKey = makeEdgeKey(rel.fromTable, rel.fromColumn, rel.toTable, rel.toColumn);
      if (emittedEdges.has(edgeKey)) continue;
      if (
        !hasTarget(rel.fromTable, rel.fromColumn) ||
        !hasTarget(rel.toTable, rel.toColumn)
      ) {
        if (!omittedSet.has(edgeKey)) {
          omittedSet.add(edgeKey);
          omittedRefs.push(
            `${rel.fromTable}.${rel.fromColumn} -> ${rel.toTable}.${rel.toColumn}`,
          );
        }
        continue;
      }
      emittedEdges.add(edgeKey);
      const sym = rel.cardinality === '1:1' ? '-' : rel.cardinality === 'N:M' ? '<>' : '>';
      extraRefLines.push(
        `Ref: ${rel.fromTable}.${rel.fromColumn} ${sym} ${rel.toTable}.${rel.toColumn}`,
      );
    }

    if (extraRefLines.length > 0) {
      lines.push("// Ringkasan Relasi (1:1 '-', 1:N '>', N:M '<>')");
      lines.push(...extraRefLines);
    }

    if (omittedRefs.length > 0) {
      lines.push('');
      lines.push(
        `// Catatan: ${omittedRefs.length} relasi ke tabel yang belum dimuat dilewati agar valid di dbdiagram.io:`,
      );
      for (const item of omittedRefs) {
        lines.push(`//   ${item}`);
      }
    }
    return lines.join('\n').trim();
  }

  // NoSQL mode DBML representation
  const nodes = buildSchemaNodes(project);
  const relations = detectNoSqlRelations(project);
  const definedNodeFields = new Map<string, Set<string>>();
  for (const n of nodes) {
    definedNodeFields.set(
      n.name.toLowerCase(),
      new Set(n.fields.map((f) => f.name.replace(/\./g, '_').toLowerCase())),
    );
  }
  const emittedEdges = new Set<string>();
  const omittedRefs: string[] = [];
  const omittedSet = new Set<string>();

  const hasNoSqlTarget = (colName: string, fieldName: string) => {
    const fields = definedNodeFields.get(colName.toLowerCase());
    if (!fields) return false;
    return fields.size === 0 || fields.has(fieldName.replace(/\./g, '_').toLowerCase());
  };

  for (const node of nodes) {
    lines.push(`Table ${node.name} [note: 'NoSQL Collection (${node.rowCount} docs)'] {`);
    for (const field of node.fields) {
      const dbmlType = formatTypeForDbml(
        field.type.split(' | ')[0] || 'string',
        field.length || (field.maxObservedLength ? String(field.maxObservedLength) : undefined),
      );
      const attrs: string[] = [];
      if (field.isPrimaryKey) attrs.push('pk');
      if (field.isUnique && !field.isPrimaryKey) attrs.push('unique');
      if (field.foreignKey) {
        const cleanField = field.name.replace(/\./g, '_');
        const edgeKey = makeEdgeKey(
          node.name,
          cleanField,
          field.foreignKey.table,
          field.foreignKey.column,
        );
        if (hasNoSqlTarget(field.foreignKey.table, field.foreignKey.column)) {
          if (!emittedEdges.has(edgeKey)) {
            const sym = field.foreignKey.cardinality === '1:1' ? '-' : '>';
            attrs.push(`ref: ${sym} ${field.foreignKey.table}.${field.foreignKey.column}`);
            emittedEdges.add(edgeKey);
          }
        } else if (!omittedSet.has(edgeKey)) {
          omittedSet.add(edgeKey);
          omittedRefs.push(
            `${node.name}.${cleanField} -> ${field.foreignKey.table}.${field.foreignKey.column}`,
          );
        }
      }
      const attrBlock = attrs.length > 0 ? ` [${attrs.join(', ')}]` : '';
      lines.push(`  ${field.name.replace(/\./g, '_')} ${dbmlType}${attrBlock}`);
    }
    lines.push('}');
    lines.push('');
  }

  const extraNoSqlRefs: string[] = [];
  for (const rel of relations) {
    const cleanFromCol = rel.fromColumn.replace(/\./g, '_');
    const cleanToCol = rel.toColumn.replace(/\./g, '_');
    const edgeKey = makeEdgeKey(rel.fromTable, cleanFromCol, rel.toTable, cleanToCol);
    if (emittedEdges.has(edgeKey)) continue;
    if (!hasNoSqlTarget(rel.fromTable, cleanFromCol) || !hasNoSqlTarget(rel.toTable, cleanToCol)) {
      if (!omittedSet.has(edgeKey)) {
        omittedSet.add(edgeKey);
        omittedRefs.push(`${rel.fromTable}.${cleanFromCol} -> ${rel.toTable}.${cleanToCol}`);
      }
      continue;
    }
    emittedEdges.add(edgeKey);
    const sym = rel.cardinality === '1:1' ? '-' : rel.cardinality === 'N:M' ? '<>' : '>';
    extraNoSqlRefs.push(`Ref: ${rel.fromTable}.${cleanFromCol} ${sym} ${rel.toTable}.${cleanToCol}`);
  }

  if (extraNoSqlRefs.length > 0) {
    lines.push('// Relasi Koleksi NoSQL');
    lines.push(...extraNoSqlRefs);
  }
  if (omittedRefs.length > 0) {
    lines.push('');
    lines.push(
      `// Catatan: ${omittedRefs.length} relasi koleksi yang targetnya belum dimuat dilewati:`,
    );
    for (const item of omittedRefs) {
      lines.push(`//   ${item}`);
    }
  }
  return lines.join('\n').trim();
}

function splitAttrTokens(rawAttrs: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: "'" | '"' | '`' | null = null;
  for (let i = 0; i < rawAttrs.length; i++) {
    const ch = rawAttrs[i];
    if (quote) {
      cur += ch;
      if (ch === quote && rawAttrs[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ',') {
      if (cur.trim()) tokens.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) tokens.push(cur.trim());
  return tokens;
}

function stripDbmlComments(raw: string): string {
  let out = '';
  let quote: "'" | '"' | '`' | null = null;
  let inBlockComment = false;
  let inLineComment = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      } else if (ch === '\n') {
        out += '\n';
      }
      continue;
    }

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      }
      continue;
    }

    if (quote) {
      out += ch;
      if (ch === quote && raw[i - 1] !== '\\') quote = null;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }

    out += ch;
  }
  return out;
}

function normalizeDbmlTableIdentifier(rawIdent: string): string {
  const clean = rawIdent.replace(/["'`]/g, '').trim();
  if (clean.includes('.')) {
    const parts = clean.split('.').filter(Boolean);
    return parts[parts.length - 1] || clean;
  }
  return clean;
}

function normalizeDbmlType(rawTypeSpec: string, enumNames: Set<string>): {
  formatted: string;
  length?: string;
} {
  const trimmed = rawTypeSpec.trim();
  const baseWithoutSchema = trimmed.includes('.') ? trimmed.split('.').pop()!.trim() : trimmed;
  const low = baseWithoutSchema.toLowerCase();

  if (enumNames.has(low)) {
    return { formatted: 'VARCHAR(64)', length: '64' };
  }
  if (/^double\s+precision$/i.test(baseWithoutSchema)) {
    return { formatted: 'DOUBLE' };
  }
  if (/^timestamp(?:\s+with(?:out)?\s+time\s+zone)?$/i.test(baseWithoutSchema) || /^timestamptz$/i.test(baseWithoutSchema)) {
    return { formatted: 'TIMESTAMP' };
  }
  if (/^tinytext|mediumtext|longtext$/i.test(baseWithoutSchema)) {
    return { formatted: 'TEXT' };
  }
  if (/^(?:tinyint|smallint|mediumint|int|integer|bigint)\s+unsigned$/i.test(baseWithoutSchema)) {
    const firstWord = baseWithoutSchema.split(/\s+/)[0];
    const parsed = parseColumnTypeSpec(firstWord);
    return { formatted: parsed.formatted, length: parsed.length || undefined };
  }
  if (/^enum\s*\(/i.test(baseWithoutSchema)) {
    return { formatted: 'VARCHAR(64)', length: '64' };
  }

  const { formatted, length } = parseColumnTypeSpec(baseWithoutSchema);
  return { formatted, length: length || undefined };
}

export function parseDbml(dbmlText: string): DbmlParseResult {
  const stripped = stripDbmlComments(dbmlText);
  const lines = stripped.split(/\r?\n/);
  const tables: ParsedDbmlTable[] = [];
  const standaloneRefs: SchemaRelation[] = [];
  const inlineReverseRefs: SchemaRelation[] = [];
  const warnings: string[] = [];
  const aliasMap = new Map<string, string>();
  const enumNames = new Set<string>();

  let currentTable: ParsedDbmlTable | null = null;
  let pendingTableHeader: { name: string; note?: string } | null = null;
  let inRefBlock = false;
  let skippingBlockDepth = 0;

  const parseRefExpression = (expr: string): SchemaRelation | null => {
    const cleanExpr = expr.replace(/\[[^\]]*\]\s*$/, '').trim();
    const refMatch = cleanExpr.match(
      /^([A-Za-z0-9_."'`.]+)\.([A-Za-z0-9_."'`]+)\s*(<>|[<>-])\s*([A-Za-z0-9_."'`.]+)\.([A-Za-z0-9_."'`]+)$/,
    );
    if (!refMatch) return null;

    const sym = refMatch[3];
    const resolveTbl = (rawTbl: string) => {
      const norm = normalizeDbmlTableIdentifier(rawTbl);
      return aliasMap.get(norm.toLowerCase()) || norm;
    };

    let fromTable = resolveTbl(refMatch[1]);
    let fromColumn = refMatch[2].replace(/["'`]/g, '').trim();
    let toTable = resolveTbl(refMatch[4]);
    let toColumn = refMatch[5].replace(/["'`]/g, '').trim();

    if (sym === '<') {
      fromTable = resolveTbl(refMatch[4]);
      fromColumn = refMatch[5].replace(/["'`]/g, '').trim();
      toTable = resolveTbl(refMatch[1]);
      toColumn = refMatch[2].replace(/["'`]/g, '').trim();
    }

    const cardinality: RelationCardinality =
      sym === '-' ? '1:1' : sym === '<>' ? 'N:M' : '1:N';

    return {
      id: `${fromTable}.${fromColumn}->${toTable}.${toColumn}`,
      fromTable,
      fromColumn,
      toTable,
      toColumn,
      cardinality,
      kind: 'fk',
    };
  };

  for (let i = 0; i < lines.length; i++) {
    const noComment = lines[i].trim();
    if (!noComment) continue;

    if (pendingTableHeader) {
      if (noComment === '{') {
        currentTable = { name: pendingTableHeader.name, note: pendingTableHeader.note, columns: [] };
        pendingTableHeader = null;
        continue;
      }
      pendingTableHeader = null;
    }

    if (inRefBlock) {
      if (noComment === '}') {
        inRefBlock = false;
        continue;
      }
      const parsedRef = parseRefExpression(noComment);
      if (parsedRef) standaloneRefs.push(parsedRef);
      continue;
    }

    if (skippingBlockDepth > 0) {
      if (noComment.includes('{')) skippingBlockDepth++;
      if (noComment.includes('}')) skippingBlockDepth--;
      continue;
    }

    const enumMatch = noComment.match(/^Enum\s+["'`]?([A-Za-z0-9_."'`]+)["'`]?\s*\{?/i);
    if (enumMatch) {
      enumNames.add(normalizeDbmlTableIdentifier(enumMatch[1]).toLowerCase());
      if (noComment.includes('{') && !noComment.includes('}')) skippingBlockDepth = 1;
      else if (!noComment.includes('{')) skippingBlockDepth = 0;
      continue;
    }

    if (/^(Project|TableGroup|Note)\b/i.test(noComment)) {
      if (noComment.includes('{') && !noComment.includes('}')) skippingBlockDepth = 1;
      continue;
    }

    if (currentTable) {
      if (noComment === '}') {
        tables.push(currentTable);
        currentTable = null;
        continue;
      }
      if (/^(indexes|note)\s*\{/i.test(noComment)) {
        skippingBlockDepth = 1;
        continue;
      }
      if (/^note\s*:/i.test(noComment)) {
        const nm = noComment.match(/^note\s*:\s*['"]([^'"]*)['"]/i);
        if (nm) currentTable.note = nm[1];
        continue;
      }

      // Column line: col_name type(len) [attrs]
      const colMatch = noComment.match(
        /^["'`]?([A-Za-z_][A-Za-z0-9_.]*)["'`]?\s+([A-Za-z_][A-Za-z0-9_. ]*(?:\([^)]+\))?)\s*(?:\[([^\]]*)\])?$/,
      );
      if (!colMatch) {
        warnings.push(`Baris ${i + 1} diabaikan: "${noComment}"`);
        continue;
      }

      const colName = colMatch[1];
      const rawTypeSpec = colMatch[2].trim();
      const { formatted, length } = normalizeDbmlType(rawTypeSpec, enumNames);
      const attrRaw = colMatch[3] || '';
      const attrs = attrRaw ? splitAttrTokens(attrRaw) : [];

      let primaryKey = false;
      let unique = false;
      let nullable = true;
      let note: string | undefined;
      let references: ParsedDbmlColumn['references'];

      for (const attr of attrs) {
        const low = attr.toLowerCase();
        if (low === 'pk' || low === 'primary key') {
          primaryKey = true;
          nullable = false;
        } else if (low === 'unique') {
          unique = true;
        } else if (low === 'not null') {
          nullable = false;
        } else if (low === 'null') {
          nullable = true;
        } else if (low === 'increment' || low.startsWith('default:')) {
          // Valid dbdiagram.io attributes
        } else if (low.startsWith('note:')) {
          note = attr.slice(5).trim().replace(/^['"]|['"]$/g, '');
        } else if (low.startsWith('ref:')) {
          const refBody = attr.slice(4).trim();
          const refMatch = refBody.match(
            /^(<>|[<>-])\s*([A-Za-z0-9_."'`.]+)\.([A-Za-z0-9_."'`]+)$/,
          );
          if (refMatch) {
            const sym = refMatch[1];
            const targetTblRaw = normalizeDbmlTableIdentifier(refMatch[2]);
            const targetTbl = aliasMap.get(targetTblRaw.toLowerCase()) || targetTblRaw;
            const targetCol = refMatch[3].replace(/["'`]/g, '').trim();
            if (sym === '<') {
              // In DBML: Table A { id int [ref: < B.a_id] } means B.a_id references A.id
              inlineReverseRefs.push({
                id: `${targetTbl}.${targetCol}->${currentTable.name}.${colName}`,
                fromTable: targetTbl,
                fromColumn: targetCol,
                toTable: currentTable.name,
                toColumn: colName,
                cardinality: '1:N',
                kind: 'fk',
              });
            } else {
              const card: RelationCardinality = sym === '-' ? '1:1' : sym === '<>' ? 'N:M' : '1:N';
              references = {
                table: targetTbl,
                column: targetCol,
                cardinality: card,
              };
            }
          }
        }
      }

      currentTable.columns.push({
        name: colName,
        type: formatted,
        length,
        primaryKey,
        unique: unique || primaryKey,
        nullable,
        note,
        references,
      });
      continue;
    }

    // Table start (same-line { or next-line {), supporting schema.table & `as Alias`
    const tableMatch = noComment.match(
      /^Table\s+([A-Za-z0-9_."'`.]+)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?\s*(?:\[([^\]]*)\])?\s*(\{)?$/i,
    );
    if (tableMatch) {
      const tblName = normalizeDbmlTableIdentifier(tableMatch[1]);
      if (tableMatch[2]) {
        aliasMap.set(tableMatch[2].toLowerCase(), tblName);
      }
      let note: string | undefined;
      if (tableMatch[3]) {
        const nm = tableMatch[3].match(/note\s*:\s*['"]([^'"]+)['"]/i);
        if (nm) note = nm[1];
      }
      if (tableMatch[4] === '{') {
        currentTable = { name: tblName, note, columns: [] };
      } else {
        pendingTableHeader = { name: tblName, note };
      }
      continue;
    }

    // Multiline Ref { ... } block
    if (/^Ref(?:\s+[A-Za-z0-9_]+)?\s*\{$/i.test(noComment)) {
      inRefBlock = true;
      continue;
    }

    // Standalone Ref: tableA.colA > tableB.colB [delete: cascade]
    const standaloneMatch = noComment.match(/^Ref(?:\s+[A-Za-z0-9_]+)?\s*:\s*(.+)$/i);
    if (standaloneMatch) {
      const parsedRef = parseRefExpression(standaloneMatch[1]);
      if (parsedRef) {
        standaloneRefs.push(parsedRef);
      } else {
        warnings.push(`Baris ${i + 1} Ref tidak dikenali: "${noComment}"`);
      }
    }
  }

  // Resolve any aliases in references that appeared before table alias declaration
  for (const tbl of tables) {
    for (const col of tbl.columns) {
      if (col.references) {
        const resolved = aliasMap.get(col.references.table.toLowerCase());
        if (resolved) col.references.table = resolved;
      }
    }
  }
  const allExternalRefs = [...standaloneRefs, ...inlineReverseRefs].map((r) => ({
    ...r,
    fromTable: aliasMap.get(r.fromTable.toLowerCase()) || r.fromTable,
    toTable: aliasMap.get(r.toTable.toLowerCase()) || r.toTable,
  }));

  // Merge standalone / reverse Refs into column references if missing
  for (const ref of allExternalRefs) {
    const tbl = tables.find((t) => t.name.toLowerCase() === ref.fromTable.toLowerCase());
    const col = tbl?.columns.find((c) => c.name.toLowerCase() === ref.fromColumn.toLowerCase());
    if (col && !col.references) {
      col.references = {
        table: ref.toTable,
        column: ref.toColumn,
        cardinality: ref.cardinality,
      };
      if (ref.cardinality === '1:1') col.unique = true;
    }
  }

  // Build deduplicated relation list & warn on duplicate / missing-table references
  const relMap = new Map<string, SchemaRelation>();
  const definedTablesLower = new Set(tables.map((t) => t.name.toLowerCase()));
  const missingTablesWarned = new Set<string>();
  const duplicateWarned = new Set<string>();

  for (const t of tables) {
    const fkCols = t.columns.filter((c) => Boolean(c.references));
    const isJunction = fkCols.length >= 2 && t.columns.length <= fkCols.length + 2;
    for (const c of fkCols) {
      const card: RelationCardinality = isJunction
        ? 'N:M'
        : c.references!.cardinality === '1:1' || c.unique || c.primaryKey
          ? '1:1'
          : '1:N';
      const edgeKey = makeEdgeKey(t.name, c.name, c.references!.table, c.references!.column);
      const id = `${t.name}.${c.name}->${c.references!.table}.${c.references!.column}`;
      if (!definedTablesLower.has(c.references!.table.toLowerCase())) {
        const missKey = c.references!.table.toLowerCase();
        if (!missingTablesWarned.has(missKey)) {
          missingTablesWarned.add(missKey);
          warnings.push(
            `Tabel referensi "${c.references!.table}" belum didefinisikan di skrip DBML ini (direferensikan oleh ${t.name}.${c.name}).`,
          );
        }
      }
      relMap.set(edgeKey, {
        id,
        fromTable: t.name,
        fromColumn: c.name,
        toTable: c.references!.table,
        toColumn: c.references!.column,
        cardinality: card,
        kind: 'fk',
      });
    }
  }
  for (const r of allExternalRefs) {
    const edgeKey = makeEdgeKey(r.fromTable, r.fromColumn, r.toTable, r.toColumn);
    const id = `${r.fromTable}.${r.fromColumn}->${r.toTable}.${r.toColumn}`;
    if (!definedTablesLower.has(r.fromTable.toLowerCase()) && !missingTablesWarned.has(r.fromTable.toLowerCase())) {
      missingTablesWarned.add(r.fromTable.toLowerCase());
      warnings.push(`Tabel "${r.fromTable}" pada Ref "${id}" belum didefinisikan di skrip DBML ini.`);
    }
    if (!definedTablesLower.has(r.toTable.toLowerCase()) && !missingTablesWarned.has(r.toTable.toLowerCase())) {
      missingTablesWarned.add(r.toTable.toLowerCase());
      warnings.push(`Tabel referensi "${r.toTable}" pada Ref "${id}" belum didefinisikan di skrip DBML ini.`);
    }
    if (relMap.has(edgeKey)) {
      if (!duplicateWarned.has(edgeKey)) {
        duplicateWarned.add(edgeKey);
        warnings.push(`Relasi ganda "${id}" digabungkan menjadi satu referensi.`);
      }
    } else {
      relMap.set(edgeKey, { ...r, id });
    }
  }

  return {
    tables,
    relations: Array.from(relMap.values()),
    warnings,
    enums: Array.from(enumNames),
  };
}

function mapDbmlTypeToNoSqlFieldType(typeStr: string): string {
  const low = typeStr.toLowerCase();
  if (low.includes('int') || low.includes('dec') || low.includes('num') || low.includes('float') || low.includes('real') || low.includes('double')) {
    return 'Number';
  }
  if (low.includes('bool')) return 'Boolean';
  if (low.includes('date') || low.includes('time')) return 'Date';
  if (low.includes('arr')) return 'Array';
  if (low.includes('json') || low.includes('obj')) return 'Object';
  return 'String';
}

export function planDbmlSync(
  parsed: DbmlParseResult,
  project: DatabaseProject,
  allowDropMissing = false,
): DbmlSyncPlan {
  const createTables: { name: string; columns: SqlColumnDraft[] }[] = [];
  const addColumns: { tableName: string; column: SqlColumnDraft }[] = [];
  const updateColumns: { tableName: string; column: SqlColumnDraft }[] = [];
  const dropTables: string[] = [];
  const sqlStatements: string[] = [];

  const nosqlCreateCollections: { name: string; fields: NoSqlFieldSpec[] }[] = [];
  const nosqlAddFields: { collectionName: string; fields: NoSqlFieldSpec[] }[] = [];
  const nosqlDropCollections: string[] = [];

  if (project.mode === 'sql') {
    const dialect: 'sqlite' | 'postgres' | 'mysql' | 'clickhouse' =
      project.engine === 'postgres' ||
      project.engine === 'cockroachdb' ||
      project.engine === 'timescaledb'
        ? 'postgres'
        : project.engine === 'mysql' || project.engine === 'mariadb' || project.engine === 'tidb'
          ? 'mysql'
          : project.engine === 'clickhouse'
            ? 'clickhouse'
            : 'sqlite';

    for (const pt of parsed.tables) {
      const safeName = assertSafeIdentifier(pt.name, 'Nama tabel DBML');
      const existing = project.tables.find((t) => t.name.toLowerCase() === safeName.toLowerCase());
      const colDrafts: SqlColumnDraft[] = pt.columns.map((c) => {
        const formatted = formatColumnType(c.type, c.length);
        const { length } = parseColumnTypeSpec(formatted);
        return {
          name: assertSafeIdentifier(c.name, 'Nama kolom DBML'),
          type: formatted,
          length: length || undefined,
          primaryKey: c.primaryKey,
          unique: c.unique,
          nullable: c.nullable,
          references: c.references
            ? { table: c.references.table, column: c.references.column }
            : undefined,
        };
      });

      if (!existing) {
        createTables.push({ name: safeName, columns: colDrafts });
        if (colDrafts.length > 0) {
          sqlStatements.push(buildCreateTableSql(safeName, colDrafts, dialect));
        }
      } else {
        for (const col of colDrafts) {
          const existingCol = existing.columns.find(
            (ec) => ec.name.toLowerCase() === col.name.toLowerCase(),
          );
          if (!existingCol) {
            addColumns.push({ tableName: existing.name, column: col });
            sqlStatements.push(
              `ALTER TABLE ${quoteIdent(existing.name, dialect)} ADD COLUMN ${buildColumnDefinitionSql(
                { ...col, primaryKey: false },
                dialect,
              )};`,
            );
          } else {
            const typeChanged = existingCol.type.toUpperCase() !== col.type.toUpperCase();
            const pkChanged = Boolean(existingCol.primaryKey) !== Boolean(col.primaryKey);
            const uqChanged =
              Boolean(existingCol.unique || existingCol.primaryKey) !==
              Boolean(col.unique || col.primaryKey);
            const refChanged =
              (existingCol.references?.table || '') !== (col.references?.table || '') ||
              (existingCol.references?.column || '') !== (col.references?.column || '');
            if (typeChanged || pkChanged || uqChanged || refChanged) {
              updateColumns.push({ tableName: existing.name, column: col });
              sqlStatements.push(
                `-- Update kolom ${existing.name}.${col.name} -> ${col.type}${col.references ? ` REFERENCES ${col.references.table}(${col.references.column})` : ''}`,
              );
            }
          }
        }
      }
    }

    if (allowDropMissing) {
      for (const existing of project.tables) {
        if (!parsed.tables.some((pt) => pt.name.toLowerCase() === existing.name.toLowerCase())) {
          dropTables.push(existing.name);
          sqlStatements.push(buildDropTableSql(existing.name, dialect));
        }
      }
    }
  } else {
    // NoSQL sync plan
    for (const pt of parsed.tables) {
      const safeName = assertSafeIdentifier(pt.name, 'Nama koleksi DBML');
      const existingCol = project.collections.find(
        (c) => c.name.toLowerCase() === safeName.toLowerCase(),
      );
      const fields: NoSqlFieldSpec[] = pt.columns.map((c) => ({
        name: c.name,
        type: mapDbmlTypeToNoSqlFieldType(c.type),
        length: c.length,
        required: !c.nullable || c.primaryKey,
        unique: c.unique,
        refCollection: c.references?.table,
      }));

      if (!existingCol) {
        nosqlCreateCollections.push({ name: safeName, fields });
      } else {
        const existingFieldNames = new Set<string>(
          (existingCol.fieldSchema || []).map((f) => f.name.toLowerCase()),
        );
        for (const doc of existingCol.documents) {
          for (const k of Object.keys(doc)) existingFieldNames.add(k.toLowerCase());
        }
        const missingFields = fields.filter(
          (f) => !existingFieldNames.has(f.name.toLowerCase()),
        );
        if (missingFields.length > 0) {
          nosqlAddFields.push({ collectionName: existingCol.name, fields: missingFields });
        }
      }
    }

    if (allowDropMissing) {
      for (const col of project.collections) {
        if (!parsed.tables.some((pt) => pt.name.toLowerCase() === col.name.toLowerCase())) {
          nosqlDropCollections.push(col.name);
        }
      }
    }
  }

  return {
    createTables,
    addColumns,
    updateColumns,
    dropTables,
    sqlStatements,
    nosqlCreateCollections,
    nosqlAddFields,
    nosqlDropCollections,
  };
}
