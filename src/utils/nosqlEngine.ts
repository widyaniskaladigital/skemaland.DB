import type { NoSqlBuilderState, NoSqlCollection, QueryResult } from '../types/db';

export interface NoSqlQueryPayload {
  collection: string;
  filter?: Record<string, unknown>;
  projection?: Record<string, 0 | 1>;
  sort?: Record<string, 1 | -1>;
  limit?: number;
  pipeline?: Record<string, unknown>[];
}

export function getNestedValue(obj: unknown, dotPath: string): unknown {
  if (obj === null || obj === undefined) return undefined;
  const parts = dotPath.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function matchesFilter(doc: Record<string, unknown>, filter: Record<string, unknown>): boolean {
  for (const [key, condition] of Object.entries(filter)) {
    if (key === '$and' && Array.isArray(condition)) {
      if (!condition.every((sub) => typeof sub === 'object' && sub !== null && matchesFilter(doc, sub as Record<string, unknown>))) {
        return false;
      }
      continue;
    }
    if (key === '$or' && Array.isArray(condition)) {
      if (!condition.some((sub) => typeof sub === 'object' && sub !== null && matchesFilter(doc, sub as Record<string, unknown>))) {
        return false;
      }
      continue;
    }

    const docVal = getNestedValue(doc, key);
    if (condition !== null && typeof condition === 'object' && !Array.isArray(condition)) {
      const ops = condition as Record<string, unknown>;
      const hasOp = Object.keys(ops).some((k) => k.startsWith('$'));
      if (hasOp) {
        for (const [op, target] of Object.entries(ops)) {
          switch (op) {
            case '$eq':
              if (docVal !== target) return false;
              break;
            case '$ne':
              if (docVal === target) return false;
              break;
            case '$gt':
              if (!(Number(docVal) > Number(target))) return false;
              break;
            case '$gte':
              if (!(Number(docVal) >= Number(target))) return false;
              break;
            case '$lt':
              if (!(Number(docVal) < Number(target))) return false;
              break;
            case '$lte':
              if (!(Number(docVal) <= Number(target))) return false;
              break;
            case '$in':
              if (!Array.isArray(target)) return false;
              if (Array.isArray(docVal)) {
                if (!docVal.some((v) => target.includes(v))) return false;
              } else if (!target.includes(docVal)) {
                return false;
              }
              break;
            case '$nin':
              if (!Array.isArray(target)) return false;
              if (target.includes(docVal)) return false;
              break;
            case '$regex': {
              const rx = new RegExp(String(target), 'i');
              if (docVal === undefined || docVal === null || !rx.test(String(docVal))) return false;
              break;
            }
            case '$exists':
              if (Boolean(target) !== (docVal !== undefined)) return false;
              break;
            default:
              throw new Error(`Operator NoSQL tidak dikenal: ${op}`);
          }
        }
        continue;
      }
    }

    if (Array.isArray(docVal)) {
      if (!docVal.includes(condition)) return false;
    } else if (docVal !== condition) {
      return false;
    }
  }
  return true;
}

function applySort(docs: Record<string, unknown>[], sortObj: Record<string, number>): Record<string, unknown>[] {
  const sortEntries = Object.entries(sortObj);
  return [...docs].sort((a, b) => {
    for (const [field, dir] of sortEntries) {
      const va = getNestedValue(a, field);
      const vb = getNestedValue(b, field);
      if (va === vb) continue;
      if (va === undefined || va === null) return 1;
      if (vb === undefined || vb === null) return -1;
      if (typeof va === 'number' && typeof vb === 'number') {
        return (va - vb) * (dir >= 0 ? 1 : -1);
      }
      return String(va).localeCompare(String(vb)) * (dir >= 0 ? 1 : -1);
    }
    return 0;
  });
}

function applyProjection(docs: Record<string, unknown>[], projection: Record<string, unknown>): Record<string, unknown>[] {
  const includeKeys = Object.entries(projection)
    .filter(([, v]) => v === 1 || v === true)
    .map(([k]) => k);
  const excludeKeys = Object.entries(projection)
    .filter(([, v]) => v === 0 || v === false)
    .map(([k]) => k);

  return docs.map((doc) => {
    if (includeKeys.length > 0) {
      const projected: Record<string, unknown> = {};
      if (projection._id !== 0 && projection._id !== false && '_id' in doc) projected._id = doc._id;
      for (const k of includeKeys) {
        const val = getNestedValue(doc, k);
        if (val !== undefined) projected[k] = val;
      }
      return projected;
    }
    const copy = { ...doc };
    for (const k of excludeKeys) {
      delete copy[k];
    }
    return copy;
  });
}

function runAggregationPipeline(
  initialDocs: Record<string, unknown>[],
  pipeline: Record<string, unknown>[],
): Record<string, unknown>[] {
  let docs = initialDocs.map((d) => ({ ...d }));

  for (const stage of pipeline) {
    if ('$match' in stage && stage.$match && typeof stage.$match === 'object') {
      docs = docs.filter((d) => matchesFilter(d, stage.$match as Record<string, unknown>));
    } else if ('$sort' in stage && stage.$sort && typeof stage.$sort === 'object') {
      docs = applySort(docs, stage.$sort as Record<string, number>);
    } else if ('$skip' in stage && typeof stage.$skip === 'number') {
      docs = docs.slice(Math.max(0, stage.$skip));
    } else if ('$limit' in stage && typeof stage.$limit === 'number') {
      docs = docs.slice(0, Math.max(0, stage.$limit));
    } else if ('$project' in stage && stage.$project && typeof stage.$project === 'object') {
      docs = applyProjection(docs, stage.$project as Record<string, unknown>);
    } else if ('$count' in stage && typeof stage.$count === 'string') {
      docs = [{ [stage.$count]: docs.length }];
    } else if ('$unwind' in stage) {
      const rawPath = typeof stage.$unwind === 'string'
        ? stage.$unwind
        : (stage.$unwind as { path?: string })?.path || '';
      const fieldPath = rawPath.replace(/^\$/, '');
      const unwound: Record<string, unknown>[] = [];
      for (const doc of docs) {
        const val = getNestedValue(doc, fieldPath);
        if (Array.isArray(val)) {
          for (const item of val) {
            unwound.push({ ...doc, [fieldPath]: item });
          }
        }
      }
      docs = unwound;
    } else if ('$group' in stage && stage.$group && typeof stage.$group === 'object') {
      const spec = stage.$group as Record<string, unknown>;
      const idExpr = spec._id;
      const groups = new Map<string, { keyVal: unknown; items: Record<string, unknown>[] }>();

      const resolveGroupKey = (doc: Record<string, unknown>): unknown => {
        if (idExpr === null || idExpr === undefined) return null;
        if (typeof idExpr === 'string' && idExpr.startsWith('$')) {
          return getNestedValue(doc, idExpr.slice(1)) ?? null;
        }
        if (typeof idExpr === 'object') {
          const composite: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(idExpr as Record<string, unknown>)) {
            composite[k] = typeof v === 'string' && v.startsWith('$')
              ? getNestedValue(doc, v.slice(1)) ?? null
              : v;
          }
          return composite;
        }
        return idExpr;
      };

      for (const doc of docs) {
        const keyVal = resolveGroupKey(doc);
        const keyHash = JSON.stringify(keyVal);
        if (!groups.has(keyHash)) {
          groups.set(keyHash, { keyVal, items: [] });
        }
        groups.get(keyHash)!.items.push(doc);
      }

      const groupedDocs: Record<string, unknown>[] = [];
      for (const { keyVal, items } of groups.values()) {
        const out: Record<string, unknown> = { _id: keyVal };
        for (const [outField, accRaw] of Object.entries(spec)) {
          if (outField === '_id') continue;
          if (!accRaw || typeof accRaw !== 'object') continue;
          const accObj = accRaw as Record<string, unknown>;
          if ('$sum' in accObj) {
            const expr = accObj.$sum;
            if (typeof expr === 'number') {
              out[outField] = items.length * expr;
            } else if (typeof expr === 'string' && expr.startsWith('$')) {
              const f = expr.slice(1);
              out[outField] = items.reduce((s, d) => s + (Number(getNestedValue(d, f)) || 0), 0);
            } else {
              out[outField] = 0;
            }
          } else if ('$avg' in accObj) {
            const f = String(accObj.$avg || '').replace(/^\$/, '');
            const nums = items.map((d) => Number(getNestedValue(d, f))).filter((n) => !Number.isNaN(n));
            out[outField] = nums.length > 0 ? Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2)) : 0;
          } else if ('$min' in accObj) {
            const f = String(accObj.$min || '').replace(/^\$/, '');
            const nums = items.map((d) => Number(getNestedValue(d, f))).filter((n) => !Number.isNaN(n));
            out[outField] = nums.length > 0 ? Math.min(...nums) : null;
          } else if ('$max' in accObj) {
            const f = String(accObj.$max || '').replace(/^\$/, '');
            const nums = items.map((d) => Number(getNestedValue(d, f))).filter((n) => !Number.isNaN(n));
            out[outField] = nums.length > 0 ? Math.max(...nums) : null;
          }
        }
        groupedDocs.push(out);
      }
      docs = groupedDocs;
    }
  }

  return docs;
}

export function collectCollectionFields(collection: NoSqlCollection): string[] {
  const fields = new Set<string>();
  const walk = (obj: Record<string, unknown>, prefix: string) => {
    for (const [k, v] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${k}` : k;
      fields.add(path);
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        walk(v as Record<string, unknown>, path);
      }
    }
  };
  for (const doc of collection.documents) {
    walk(doc, '');
  }
  return Array.from(fields);
}

export function executeNoSqlQuery(
  rawJson: string,
  collections: NoSqlCollection[],
  fallbackCollectionName?: string,
): QueryResult {
  const start = performance.now();
  try {
    const parsed = JSON.parse(rawJson.trim() || '{}') as Record<string, unknown>;
    const collectionName =
      (typeof parsed.collection === 'string' && parsed.collection) ||
      (typeof parsed.viewOn === 'string' && parsed.viewOn) ||
      fallbackCollectionName ||
      collections[0]?.name;

    if (!collectionName) {
      throw new Error('Tidak ada koleksi NoSQL yang tersedia.');
    }

    const col = collections.find((c) => c.name.toLowerCase() === collectionName.toLowerCase());
    if (!col) {
      throw new Error(`Koleksi "${collectionName}" tidak ditemukan.`);
    }

    if (Array.isArray(parsed.pipeline)) {
      const docs = runAggregationPipeline(
        col.documents,
        parsed.pipeline as Record<string, unknown>[],
      );
      const colSet = new Set<string>();
      for (const doc of docs) {
        for (const k of Object.keys(doc)) colSet.add(k);
      }
      return {
        columns: Array.from(colSet),
        rows: docs,
        message: `Pipeline agregasi mengembalikan ${docs.length} dokumen dari "${col.name}".`,
        executionTimeMs: Number((performance.now() - start).toFixed(2)),
        queryType: 'nosql_aggregate',
      };
    }

    const filter =
      parsed.filter && typeof parsed.filter === 'object'
        ? (parsed.filter as Record<string, unknown>)
        : 'collection' in parsed
          ? {}
          : parsed;

    let docs = col.documents.filter((doc) => matchesFilter(doc, filter));

    if (parsed.sort && typeof parsed.sort === 'object') {
      docs = applySort(docs, parsed.sort as Record<string, number>);
    }

    const limit = typeof parsed.limit === 'number' && parsed.limit > 0 ? parsed.limit : null;
    if (limit !== null) {
      docs = docs.slice(0, limit);
    }

    const projection =
      parsed.projection && typeof parsed.projection === 'object'
        ? (parsed.projection as Record<string, unknown>)
        : null;

    if (projection && Object.keys(projection).length > 0) {
      docs = applyProjection(docs, projection);
    }

    const colSet = new Set<string>();
    for (const doc of docs) {
      for (const k of Object.keys(doc)) {
        colSet.add(k);
      }
    }

    return {
      columns: Array.from(colSet),
      rows: docs,
      message: `${docs.length} dokumen ditemukan di koleksi "${col.name}".`,
      executionTimeMs: Number((performance.now() - start).toFixed(2)),
      queryType: 'nosql_find',
    };
  } catch (err) {
    return {
      columns: [],
      rows: [],
      message: 'Query NoSQL gagal.',
      executionTimeMs: Number((performance.now() - start).toFixed(2)),
      queryType: 'nosql_find',
      error: err instanceof Error ? err.message : 'Format JSON query tidak valid.',
    };
  }
}

function coerceNoSqlValue(raw: string): unknown {
  const s = raw.trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

export function buildNoSqlFromBuilder(state: NoSqlBuilderState): string {
  const filter: Record<string, unknown> = {};
  for (const rule of state.filters) {
    if (!rule.field || rule.value.trim() === '') continue;
    if (rule.operator === '$eq') {
      filter[rule.field] = coerceNoSqlValue(rule.value);
    } else if (rule.operator === '$in') {
      filter[rule.field] = {
        $in: rule.value.split(',').map((v) => coerceNoSqlValue(v)),
      };
    } else if (rule.operator === '$regex') {
      filter[rule.field] = { $regex: rule.value.trim() };
    } else {
      filter[rule.field] = { [rule.operator]: coerceNoSqlValue(rule.value) };
    }
  }

  const payload: NoSqlQueryPayload = {
    collection: state.collection,
    filter,
  };

  if (state.projection.length > 0) {
    const proj: Record<string, 0 | 1> = {};
    for (const f of state.projection) proj[f] = 1;
    payload.projection = proj;
  }

  if (state.sortField) {
    payload.sort = { [state.sortField]: state.sortDir };
  }

  if (state.limit > 0) {
    payload.limit = state.limit;
  }

  return JSON.stringify(payload, null, 2);
}
