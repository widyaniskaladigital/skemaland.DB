import type {
  DatabaseMode,
  DatabaseProject,
  DbConnectionSummary,
  NoSqlCollection,
  SqlColumn,
} from '../types/db';
import { collectCollectionFields } from './nosqlEngine';

export interface TreeFieldNode {
  name: string;
  typeLabel: string;
  pk: boolean;
  fk?: string;
  unique?: boolean;
}

export interface TreeEntityNode {
  name: string;
  mode: DatabaseMode;
  count: number;
  fields: TreeFieldNode[];
}

export interface TreeDatabaseNode {
  name: string;
  isActive: boolean;
  isLoaded: boolean;
  mode: DatabaseMode;
  entities: TreeEntityNode[];
  scriptsCount: number;
}

export interface TreeConnectionNode {
  id: string;
  projectId: string;
  connectionId?: string;
  label: string;
  sublabel?: string;
  mode: DatabaseMode;
  engineLabel: string;
  source: 'server' | 'local';
  isActive: boolean;
  isLive: boolean;
  databases: TreeDatabaseNode[];
}

export function deriveFallbackDatabaseName(project: Pick<DatabaseProject, 'name' | 'mode' | 'activeDatabase'>): string {
  if (project.activeDatabase && project.activeDatabase.trim()) {
    return project.activeDatabase.trim();
  }
  const slug = project.name
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = slug || 'workspace';
  return project.mode === 'sql' ? `${base}.db` : `${base}_nosql`;
}

export function formatSqlColumnTypeLabel(col: SqlColumn): string {
  const hasInlineLength = /\([^)]+\)/.test(col.type);
  if (!hasInlineLength && col.length) {
    return `${col.type}(${col.length})`;
  }
  if (!hasInlineLength && col.maxObservedLength) {
    return `${col.type} · max ${col.maxObservedLength}`;
  }
  return col.type;
}

export function inferNoSqlFieldTypeLabel(collection: NoSqlCollection, fieldName: string): string {
  const fs = collection.fieldSchema?.find((item) => item.name === fieldName);
  if (fs) {
    const hasInlineLength = /\([^)]+\)/.test(fs.type);
    return !hasInlineLength && fs.length ? `${fs.type}(${fs.length})` : fs.type;
  }

  for (const doc of collection.documents) {
    if (!doc || typeof doc !== 'object') continue;
    const val = fieldName.includes('.')
      ? fieldName.split('.').reduce<unknown>((acc, key) => {
          if (acc && typeof acc === 'object' && key in (acc as Record<string, unknown>)) {
            return (acc as Record<string, unknown>)[key];
          }
          return undefined;
        }, doc)
      : (doc as Record<string, unknown>)[fieldName];
    if (val === undefined || val === null) continue;
    if (Array.isArray(val)) return 'Array';
    if (typeof val === 'number') return 'Number';
    if (typeof val === 'boolean') return 'Boolean';
    if (typeof val === 'object') return 'Object';
    if (typeof val === 'string') return `String(${val.length})`;
  }

  return 'Any';
}

export function formatConnectionNodeLabel(
  proj: Pick<DatabaseProject, 'name' | 'mode' | 'source' | 'engine'>,
  conn?: Pick<DbConnectionSummary, 'host' | 'engine' | 'isLocalSqlite' | 'name'>,
): { label: string; sublabel?: string; engineLabel: string } {
  const engineLabel = (proj.engine || conn?.engine || proj.mode).toUpperCase();

  if (proj.source === 'server') {
    if (conn?.isLocalSqlite || proj.engine === 'sqlite') {
      return {
        label: `${proj.name} (${engineLabel})`,
        sublabel: 'SQLite Lokal',
        engineLabel,
      };
    }
    const hostPart = conn?.host?.trim();
    if (hostPart) {
      const showSub = proj.name && proj.name.toLowerCase() !== hostPart.toLowerCase();
      return {
        label: `${hostPart} (${engineLabel})`,
        sublabel: showSub ? proj.name : undefined,
        engineLabel,
      };
    }
    return {
      label: `${proj.name} (${engineLabel})`,
      engineLabel,
    };
  }

  // Local Sandbox / AI project
  const cleanName = proj.name.replace(/\s*\((sql|nosql)\)\s*$/i, '').trim() || proj.name;
  return {
    label: `${cleanName} (${proj.mode.toUpperCase()})`,
    sublabel: 'Lokal',
    engineLabel,
  };
}

function buildEntitiesForProject(proj: DatabaseProject): TreeEntityNode[] {
  if (proj.mode === 'sql') {
    return proj.tables.map((tbl) => ({
      name: tbl.name,
      mode: 'sql',
      count: tbl.rowCount ?? tbl.rows.length,
      fields: tbl.columns.map((c) => ({
        name: c.name,
        typeLabel: formatSqlColumnTypeLabel(c),
        pk: Boolean(c.primaryKey),
        fk: c.references ? `${c.references.table}.${c.references.column}` : undefined,
        unique: Boolean(c.unique),
      })),
    }));
  }

  return proj.collections.map((c) => {
    const docKeys = collectCollectionFields(c);
    const allNames = Array.from(
      new Set([...(c.fieldSchema || []).map((fs) => fs.name), ...docKeys]),
    );
    return {
      name: c.name,
      mode: 'nosql',
      count: c.documentCount ?? c.documents.length,
      fields: allNames.map((f) => {
        const fs = c.fieldSchema?.find((item) => item.name === f);
        return {
          name: f,
          typeLabel: inferNoSqlFieldTypeLabel(c, f),
          pk: f === '_id' || f === 'id',
          fk: fs?.refCollection ? `${fs.refCollection}._id` : undefined,
          unique: Boolean(fs?.unique),
        };
      }),
    };
  });
}

export function buildConnectionTree(
  projects: DatabaseProject[],
  serverConnections: DbConnectionSummary[],
  activeProjectId: string,
): TreeConnectionNode[] {
  const connById = new Map<string, DbConnectionSummary>();
  for (const conn of serverConnections) {
    connById.set(conn.id, conn);
  }

  const seenConnectionIds = new Set<string>();
  const nodes: TreeConnectionNode[] = [];

  for (const proj of projects) {
    const conn = proj.connectionId ? connById.get(proj.connectionId) : undefined;
    if (proj.connectionId) {
      seenConnectionIds.add(proj.connectionId);
    }

    const isProjActive = proj.id === activeProjectId;
    const { label, sublabel, engineLabel } = formatConnectionNodeLabel(proj, conn);
    const entities = buildEntitiesForProject(proj);
    const scriptsCount = proj.scripts?.length ?? 0;

    const rawDbList =
      proj.databases && proj.databases.length > 0
        ? proj.databases
        : conn?.databases && conn.databases.length > 0
          ? conn.databases
          : [deriveFallbackDatabaseName(proj)];

    const activeDb = proj.activeDatabase || conn?.database || rawDbList[0];

    const databases: TreeDatabaseNode[] = rawDbList.map((dbName) => {
      const isLoadedDb =
        proj.source === 'local'
          ? dbName === activeDb
          : dbName === activeDb && (proj.tables.length > 0 || proj.collections.length > 0 || isProjActive);
      return {
        name: dbName,
        isActive: isProjActive && dbName === activeDb,
        isLoaded: isLoadedDb,
        mode: proj.mode,
        entities: isLoadedDb ? entities : [],
        scriptsCount: isLoadedDb ? scriptsCount : 0,
      };
    });

    nodes.push({
      id: proj.id,
      projectId: proj.id,
      connectionId: proj.connectionId,
      label,
      sublabel,
      mode: proj.mode,
      engineLabel,
      source: proj.source,
      isActive: isProjActive,
      isLive: proj.source === 'server',
      databases,
    });
  }

  // Include any saved server connections not yet introspected into serverProjects
  for (const conn of serverConnections) {
    if (seenConnectionIds.has(conn.id)) continue;
    const pseudoProj: Pick<DatabaseProject, 'name' | 'mode' | 'source' | 'engine' | 'activeDatabase'> = {
      name: conn.name,
      mode: conn.mode,
      source: 'server',
      engine: conn.engine,
      activeDatabase: conn.database,
    };
    const { label, sublabel, engineLabel } = formatConnectionNodeLabel(pseudoProj, conn);
    const dbNames =
      conn.databases && conn.databases.length > 0
        ? conn.databases
        : [conn.database || deriveFallbackDatabaseName(pseudoProj)];

    nodes.push({
      id: `conn-${conn.id}`,
      projectId: `srv-${conn.id}`,
      connectionId: conn.id,
      label,
      sublabel,
      mode: conn.mode,
      engineLabel,
      source: 'server',
      isActive: false,
      isLive: true,
      databases: dbNames.map((dbName) => ({
        name: dbName,
        isActive: false,
        isLoaded: false,
        mode: conn.mode,
        entities: [],
        scriptsCount: 0,
      })),
    });
  }

  return nodes;
}
