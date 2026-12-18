import type { DatabaseProject, RelationCardinality, SchemaEntityNode, SchemaRelation } from '../types/db';
import { computeErdLayout } from './erdLayout';

function inferFieldType(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (Array.isArray(val)) return 'Array';
  if (typeof val === 'boolean') return 'Boolean';
  if (typeof val === 'number') return Number.isInteger(val) ? 'Integer' : 'Float';
  if (typeof val === 'object') return 'Object';
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val)) return 'Date';
  return 'String';
}

export function detectSqlRelations(project: DatabaseProject): SchemaRelation[] {
  if (project.relations && project.relations.length > 0) {
    return project.relations;
  }

  const relations: SchemaRelation[] = [];
  for (const table of project.tables) {
    const fkCols = table.columns.filter((c) => Boolean(c.references));
    // Heuristic N:M detection if table has 2+ FKs and its PK is composite or small junction table
    const isJunction = fkCols.length >= 2 && table.columns.length <= fkCols.length + 2;

    for (const col of fkCols) {
      if (!col.references) continue;
      const cardinality: RelationCardinality = isJunction
        ? 'N:M'
        : col.unique || col.primaryKey
          ? '1:1'
          : '1:N';

      relations.push({
        id: `${table.name}.${col.name}->${col.references.table}.${col.references.column}`,
        fromTable: table.name,
        fromColumn: col.name,
        toTable: col.references.table,
        toColumn: col.references.column,
        cardinality,
        kind: 'fk',
      });
    }
  }
  return relations;
}

export function detectNoSqlRelations(project: DatabaseProject): SchemaRelation[] {
  if (project.relations && project.relations.length > 0) {
    return project.relations;
  }

  const relations: SchemaRelation[] = [];
  const seenEdges = new Set<string>();
  const colNames = project.collections.map((c) => c.name);

  for (const col of project.collections) {
    // 1. Explicit schema references declared on NoSQL fieldSchema
    for (const fs of col.fieldSchema || []) {
      if (fs.refCollection && colNames.includes(fs.refCollection) && fs.refCollection !== col.name) {
        const id = `${col.name}.${fs.name}->${fs.refCollection}._id`;
        if (!seenEdges.has(id)) {
          seenEdges.add(id);
          relations.push({
            id,
            fromTable: col.name,
            fromColumn: fs.name,
            toTable: fs.refCollection,
            toColumn: '_id',
            cardinality: fs.unique ? '1:1' : fs.type === 'Array' ? 'N:M' : '1:N',
            kind: 'fk',
          });
        }
      }
    }

    // 2. Document-inferred references (userId, customer_id, tagIds)
    const sampleDocs = col.documents.slice(0, 25);
    const seenKeys = new Set<string>();
    for (const doc of sampleDocs) {
      for (const [key, val] of Object.entries(doc)) {
        if (seenKeys.has(key)) continue;
        const idMatch = key.match(/^([a-zA-Z0-9]+?)(?:_?ids?|_?Id|_?Ids)$/);
        if (idMatch && key !== '_id' && key !== 'id') {
          const stem = idMatch[1].toLowerCase();
          const targetCol = colNames.find(
            (cn) =>
              cn.toLowerCase() === stem ||
              cn.toLowerCase() === `${stem}s` ||
              cn.toLowerCase() === `${stem}es`,
          );
          if (targetCol && targetCol !== col.name) {
            seenKeys.add(key);
            const id = `${col.name}.${key}->${targetCol}._id`;
            if (seenEdges.has(id)) continue;
            seenEdges.add(id);

            const vals = sampleDocs
              .map((d) => d[key])
              .filter((v) => v !== undefined && v !== null);
            const allScalar = vals.every((v) => !Array.isArray(v));
            const uniqueCount = new Set(vals.map((v) => String(v))).size;
            const cardinality: RelationCardinality =
              Array.isArray(val)
                ? 'N:M'
                : allScalar && vals.length > 1 && uniqueCount === vals.length
                  ? '1:1'
                  : '1:N';

            relations.push({
              id,
              fromTable: col.name,
              fromColumn: key,
              toTable: targetCol,
              toColumn: '_id',
              cardinality,
              kind: 'inferred',
            });
          }
        }
      }
    }
  }
  return relations;
}

function parseInlineLength(rawType: string): string | undefined {
  const m = rawType.match(/\(\s*([^)]+)\s*\)/);
  return m ? m[1].replace(/\s+/g, '') : undefined;
}

export function buildSchemaNodes(project: DatabaseProject): SchemaEntityNode[] {
  if (project.mode === 'sql') {
    const rels = detectSqlRelations(project);
    const rawNodes: SchemaEntityNode[] = project.tables.map((table) => ({
      name: table.name,
      kind: 'sql',
      rowCount: table.rowCount ?? table.rows.length,
      position: table.position ?? { x: 0, y: 0 },
      fields: table.columns.map((col) => {
        const rel = rels.find(
          (r) => r.fromTable === table.name && r.fromColumn === col.name,
        );
        const maxObservedLength = table.rows.reduce((max, r) => {
          const val = r[col.name];
          if (val === null || val === undefined) return max;
          const len = String(val).length;
          return len > max ? len : max;
        }, 0);
        return {
          name: col.name,
          type: col.type,
          length: col.length || parseInlineLength(col.type),
          maxObservedLength: maxObservedLength > 0 ? maxObservedLength : col.maxObservedLength,
          nullable: col.nullable,
          isPrimaryKey: col.primaryKey,
          isUnique: col.unique,
          foreignKey: col.references
            ? {
                table: col.references.table,
                column: col.references.column,
                cardinality: rel?.cardinality || '1:N',
              }
            : undefined,
        };
      }),
    }));

    const autoPos = computeErdLayout(rawNodes, rels);
    return rawNodes.map((n, idx) => {
      const explicit = project.tables[idx]?.position;
      return {
        ...n,
        position: explicit || autoPos[n.name] || { x: 40, y: 40 },
      };
    });
  }

  const rels = detectNoSqlRelations(project);

  const rawNodes: SchemaEntityNode[] = project.collections.map((col) => {
    const fieldTypes = new Map<string, Set<string>>();
    const maxLenMap = new Map<string, number>();

    for (const fs of col.fieldSchema || []) {
      if (!fieldTypes.has(fs.name)) fieldTypes.set(fs.name, new Set());
      fieldTypes.get(fs.name)!.add(fs.type);
    }

    for (const doc of col.documents) {
      for (const [k, v] of Object.entries(doc)) {
        if (!fieldTypes.has(k)) fieldTypes.set(k, new Set());
        fieldTypes.get(k)!.add(inferFieldType(v));

        let observed = 0;
        if (typeof v === 'string') observed = v.length;
        else if (typeof v === 'number') observed = String(v).length;
        else if (Array.isArray(v)) observed = v.length;
        else if (v && typeof v === 'object') observed = Object.keys(v).length;

        if (observed > (maxLenMap.get(k) || 0)) {
          maxLenMap.set(k, observed);
        }
      }
    }

    const fields = Array.from(fieldTypes.entries()).map(([name, typesSet]) => {
      const schemaSpec = col.fieldSchema?.find((f) => f.name === name);
      const types = Array.from(typesSet).join(' | ');
      const rel = rels.find((r) => r.fromTable === col.name && r.fromColumn === name);
      const obsLen = maxLenMap.get(name);
      return {
        name,
        type: schemaSpec?.length ? `${types}(${schemaSpec.length})` : types,
        length: schemaSpec?.length,
        maxObservedLength: obsLen,
        nullable: schemaSpec ? !schemaSpec.required : true,
        isPrimaryKey: name === '_id' || name === 'id',
        isUnique: schemaSpec?.unique,
        foreignKey: rel
          ? {
              table: rel.toTable,
              column: rel.toColumn,
              cardinality: rel.cardinality,
            }
          : undefined,
      };
    });

    return {
      name: col.name,
      kind: 'nosql',
      rowCount: col.documentCount ?? col.documents.length,
      position: col.position ?? { x: 0, y: 0 },
      fields,
    };
  });

  const autoPos = computeErdLayout(rawNodes, rels);
  return rawNodes.map((n, idx) => {
    const explicit = project.collections[idx]?.position;
    return {
      ...n,
      position: explicit || autoPos[n.name] || { x: 40, y: 40 },
    };
  });
}

export function flattenObjectForTable(obj: Record<string, unknown>, prefix = ''): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(result, flattenObjectForTable(v as Record<string, unknown>, key));
    } else {
      result[key] = v;
    }
  }
  return result;
}
