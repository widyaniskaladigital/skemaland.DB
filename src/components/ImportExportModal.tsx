import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Database, Download, FileUp, Loader2, Upload, X } from 'lucide-react';
import type {
  DatabaseMode,
  DatabaseProject,
  DbConnectionSummary,
  QueryResult,
} from '../types/db';
import {
  detectImportFormat,
  exportMultiDatabaseNoSql,
  exportMultiDatabaseSql,
  exportNoSqlBundle,
  exportSqlBundle,
  exportToCsv,
  exportToJson,
  parseCsvToTable,
  parseDbmlToDataset,
  parseNoSqlBundle,
  parseSqlBundle,
  type ParsedDatabaseBundle,
  type TransferContentMode,
  type TransferScope,
} from '../utils/importExport';
import { projectToDbml } from '../utils/dbml';

export interface ImportApplyRequest {
  format: 'sql' | 'nosql' | 'csv' | 'dbml';
  importScope: Exclude<TransferScope, 'result'>;
  contentMode: TransferContentMode;
  destination: 'merge_active' | 'new_local' | 'apply_server';
  targetProjectId?: string;
  databases: ParsedDatabaseBundle[];
  modeHint: DatabaseMode;
}

export interface ImportExportPreset {
  seq: number;
  tab: 'import' | 'export';
  exportScope?: TransferScope;
  exportFormat?: 'sql' | 'json' | 'csv' | 'dbml';
  selectedSingleEntity?: string;
  selectedEntities?: string[];
  selectedSingleDbKey?: string;
  selectedMultiDbKeys?: string[];
  importTarget?: {
    projectId: string;
    connectionId?: string;
    label: string;
    mode: DatabaseMode;
    source: 'server' | 'local';
    databaseName?: string;
  };
}

interface DatabaseCandidate {
  key: string;
  label: string;
  sublabel: string;
  mode: DatabaseMode;
  project?: DatabaseProject;
  connectionId?: string;
  databaseName: string;
}

interface ImportExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: DatabaseProject;
  allProjects: DatabaseProject[];
  serverConnections: DbConnectionSummary[];
  lastResult: QueryResult | null;
  preset?: ImportExportPreset | null;
  onFetchDatabaseSnapshot?: (
    connectionId: string,
    database: string,
  ) => Promise<DatabaseProject | null>;
  onApplyImport: (req: ImportApplyRequest) => Promise<{ ok: boolean; message: string }>;
}

export const ImportExportModal: React.FC<ImportExportModalProps> = ({
  isOpen,
  onClose,
  project,
  allProjects,
  serverConnections,
  lastResult,
  preset,
  onFetchDatabaseSnapshot,
  onApplyImport,
}) => {
  const [tab, setTab] = useState<'import' | 'export'>('import');

  // --- Import States ---
  const [importText, setImportText] = useState('');
  const [entityName, setEntityName] = useState('data_impor');
  const [targetDbName, setTargetDbName] = useState('');
  const [importScope, setImportScope] = useState<Exclude<TransferScope, 'result'>>('single_database');
  const [importContentMode, setImportContentMode] = useState<TransferContentMode>('all');
  const [importIncludeScripts, setImportIncludeScripts] = useState(true);
  const [importDestination, setImportDestination] = useState<
    'merge_active' | 'new_local' | 'apply_server'
  >('merge_active');
  const [activeImportTarget, setActiveImportTarget] = useState<
    ImportExportPreset['importTarget'] | null
  >(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);

  // --- Export States ---
  const [exportScope, setExportScope] = useState<TransferScope>('single_database');
  const [exportFormat, setExportFormat] = useState<'sql' | 'json' | 'csv' | 'dbml'>(
    project.mode === 'nosql' ? 'json' : 'sql',
  );
  const [exportContentMode, setExportContentMode] = useState<TransferContentMode>('all');
  const [exportIncludeScripts, setExportIncludeScripts] = useState(true);
  const [selectedSingleEntity, setSelectedSingleEntity] = useState<string>('');
  const [selectedEntities, setSelectedEntities] = useState<string[]>([]);
  const [selectedSingleDbKey, setSelectedSingleDbKey] = useState<string>('');
  const [selectedMultiDbKeys, setSelectedMultiDbKeys] = useState<string[]>([]);
  const [snapshotCache, setSnapshotCache] = useState<Record<string, DatabaseProject>>({});
  const [loadingDbKeys, setLoadingDbKeys] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState(false);

  const effectiveImportMode: DatabaseMode = activeImportTarget?.mode || project.mode;
  const effectiveIsRealProject =
    Boolean(activeImportTarget) || project.id !== '__empty__';
  const effectiveIsLiveServer = activeImportTarget
    ? activeImportTarget.source === 'server'
    : project.id !== '__empty__' && project.source === 'server';

  const entityNames = useMemo(() => {
    if (project.mode === 'sql') {
      return project.tables.map((t) => t.name);
    }
    return project.collections.map((c) => c.name);
  }, [project]);

  const databaseCandidates = useMemo<DatabaseCandidate[]>(() => {
    const list: DatabaseCandidate[] = [];
    const seen = new Set<string>();

    for (const p of allProjects) {
      if (p.id === '__empty__') continue;
      const dbName = p.activeDatabase || p.name;
      const key =
        p.source === 'server' && p.connectionId
          ? `srv:${p.connectionId}::${dbName}`
          : `loc:${p.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        key,
        label: dbName,
        sublabel:
          p.source === 'server'
            ? `${p.name} (${(p.engine || p.mode).toUpperCase()})`
            : `Lokal (${p.mode.toUpperCase()})`,
        mode: p.mode,
        project: p,
        connectionId: p.connectionId,
        databaseName: dbName,
      });
    }

    for (const conn of serverConnections) {
      const dbList =
        conn.databases && conn.databases.length > 0
          ? conn.databases
          : conn.database
            ? [conn.database]
            : [];
      for (const dbName of dbList) {
        const key = `srv:${conn.id}::${dbName}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const cached = snapshotCache[key];
        list.push({
          key,
          label: dbName,
          sublabel: `${conn.name} (${conn.engine.toUpperCase()})`,
          mode: conn.mode,
          project: cached,
          connectionId: conn.id,
          databaseName: dbName,
        });
      }
    }

    return list;
  }, [allProjects, serverConnections, snapshotCache]);

  // Sync defaults or external preset whenever modal opens or preset updates
  useEffect(() => {
    if (!isOpen) return;

    const isReal = project.id !== '__empty__';
    const isServer = isReal && project.source === 'server';

    if (preset) {
      setTab(preset.tab);
      setActiveImportTarget(preset.importTarget || null);
      if (preset.tab === 'import' && preset.importTarget) {
        const tgt = preset.importTarget;
        setImportDestination(tgt.source === 'server' ? 'apply_server' : 'merge_active');
        setTargetDbName(tgt.databaseName || tgt.label);
      } else {
        setImportDestination(isServer ? 'apply_server' : isReal ? 'merge_active' : 'new_local');
        setTargetDbName(project.activeDatabase || (isReal ? project.name : 'database_baru'));
      }

      if (preset.exportScope) setExportScope(preset.exportScope);
      if (preset.exportFormat) setExportFormat(preset.exportFormat);
      else setExportFormat(project.mode === 'nosql' ? 'json' : 'sql');

      if (preset.selectedSingleEntity !== undefined) {
        setSelectedSingleEntity(preset.selectedSingleEntity);
      } else {
        setSelectedSingleEntity(entityNames[0] || '');
      }
      if (preset.selectedEntities !== undefined) {
        setSelectedEntities(preset.selectedEntities);
      } else {
        setSelectedEntities(entityNames);
      }
      if (preset.selectedSingleDbKey !== undefined) {
        setSelectedSingleDbKey(preset.selectedSingleDbKey);
      }
      if (preset.selectedMultiDbKeys !== undefined) {
        setSelectedMultiDbKeys(preset.selectedMultiDbKeys);
      }
    } else {
      setActiveImportTarget(null);
      setExportFormat(project.mode === 'nosql' ? 'json' : 'sql');
      setImportDestination(isServer ? 'apply_server' : isReal ? 'merge_active' : 'new_local');
      setTargetDbName(project.activeDatabase || (isReal ? project.name : 'database_baru'));
      setSelectedSingleEntity(entityNames[0] || '');
      setSelectedEntities(entityNames);

      const activeDbKey =
        project.source === 'server' && project.connectionId
          ? `srv:${project.connectionId}::${project.activeDatabase || project.name}`
          : `loc:${project.id}`;
      const defaultDbKey =
        databaseCandidates.find((d) => d.key === activeDbKey)?.key ||
        databaseCandidates[0]?.key ||
        '';
      setSelectedSingleDbKey(defaultDbKey);
      setSelectedMultiDbKeys(
        databaseCandidates.filter((d) => Boolean(d.project)).map((d) => d.key),
      );
    }

    setImportError(null);
    setImportSuccess(null);
  }, [isOpen, project.id, preset?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-load any selected server DB snapshots if user selects them in 1 Database or Multi Database export
  useEffect(() => {
    if (!isOpen || !onFetchDatabaseSnapshot || tab !== 'export') return;
    const keysToEnsure: string[] = [];
    if (exportScope === 'single_database' && selectedSingleDbKey) {
      keysToEnsure.push(selectedSingleDbKey);
    } else if (exportScope === 'multi_databases') {
      keysToEnsure.push(...selectedMultiDbKeys);
    }

    for (const key of keysToEnsure) {
      const candidate = databaseCandidates.find((d) => d.key === key);
      if (
        candidate &&
        !candidate.project &&
        candidate.connectionId &&
        !loadingDbKeys[key] &&
        !snapshotCache[key]
      ) {
        setLoadingDbKeys((prev) => ({ ...prev, [key]: true }));
        void onFetchDatabaseSnapshot(candidate.connectionId, candidate.databaseName)
          .then((snap) => {
            if (snap) {
              setSnapshotCache((prev) => ({ ...prev, [key]: snap }));
            }
          })
          .finally(() => {
            setLoadingDbKeys((prev) => ({ ...prev, [key]: false }));
          });
      }
    }
  }, [
    isOpen,
    tab,
    exportScope,
    selectedSingleDbKey,
    selectedMultiDbKeys,
    databaseCandidates,
    loadingDbKeys,
    snapshotCache,
    onFetchDatabaseSnapshot,
  ]);

  const detectedFormat = useMemo(() => {
    if (!importText.trim()) return null;
    return detectImportFormat(importText);
  }, [importText]);

  const resolvedTargetProject = useMemo(() => {
    if (exportScope === 'single_database') {
      const candidate = databaseCandidates.find((d) => d.key === selectedSingleDbKey);
      return candidate?.project || snapshotCache[selectedSingleDbKey] || project;
    }
    return project;
  }, [exportScope, databaseCandidates, selectedSingleDbKey, snapshotCache, project]);

  const resolvedMultiProjects = useMemo(() => {
    return selectedMultiDbKeys
      .map((k) => {
        const candidate = databaseCandidates.find((d) => d.key === k);
        return candidate?.project || snapshotCache[k];
      })
      .filter((p): p is DatabaseProject => Boolean(p && p.id !== '__empty__'));
  }, [selectedMultiDbKeys, databaseCandidates, snapshotCache]);

  const exportPreview = useMemo(() => {
    if (exportScope === 'result') {
      const rows = lastResult?.rows || [];
      const cols = lastResult?.columns || [];
      if (exportFormat === 'dbml') {
        return projectToDbml(project);
      }
      if (exportFormat === 'csv') {
        return cols.length > 0 ? exportToCsv(cols, rows) : '';
      }
      if (exportFormat === 'json') {
        return exportToJson(rows);
      }
      if (rows.length === 0) return '-- Tidak ada baris hasil query untuk diekspor.';
      const tableCols = cols.map((c) => `  ${c} TEXT`).join(',\n');
      const inserts = rows
        .map((r) => {
          const vals = cols
            .map((c) => {
              const v = r[c];
              if (v === null || v === undefined) return 'NULL';
              if (typeof v === 'number' || typeof v === 'boolean') return String(v);
              return `'${String(v).replace(/'/g, "''")}'`;
            })
            .join(', ');
          return `INSERT INTO query_result (${cols.join(', ')}) VALUES (${vals});`;
        })
        .join('\n');
      return `CREATE TABLE query_result (\n${tableCols}\n);\n\n${inserts}`;
    }

    const activeEntityFilter =
      exportScope === 'single_entity'
        ? selectedSingleEntity
          ? [selectedSingleEntity]
          : entityNames.slice(0, 1)
        : exportScope === 'multi_entities'
          ? selectedEntities
          : undefined;

    if (exportScope === 'multi_databases') {
      if (resolvedMultiProjects.length === 0) {
        return exportFormat === 'sql'
          ? '-- Pilih minimal 1 database untuk diekspor.'
          : JSON.stringify({ databases: [] }, null, 2);
      }
      if (exportFormat === 'sql') {
        return exportMultiDatabaseSql(resolvedMultiProjects, {
          contentMode: exportContentMode,
          includeScripts: exportIncludeScripts,
        });
      }
      if (exportFormat === 'json') {
        return exportMultiDatabaseNoSql(resolvedMultiProjects, {
          contentMode: exportContentMode,
          includeScripts: exportIncludeScripts,
        });
      }
      if (exportFormat === 'dbml') {
        return resolvedMultiProjects
          .map((p) => `// Database: ${p.activeDatabase || p.name}\n${projectToDbml(p)}`)
          .join('\n\n');
      }
      // CSV fallback: first table/col of first selected DB
      const firstP = resolvedMultiProjects[0];
      const firstT = firstP.tables[0];
      if (firstT) return exportToCsv(firstT.columns.map((c) => c.name), firstT.rows);
      const firstC = firstP.collections[0];
      if (firstC && firstC.documents.length > 0) {
        const cols = Array.from(new Set(firstC.documents.flatMap((d) => Object.keys(d))));
        return exportToCsv(cols, firstC.documents);
      }
      return '';
    }

    const targetProj = resolvedTargetProject;
    const effectiveScope: Exclude<TransferScope, 'result'> = exportScope;

    if (exportFormat === 'dbml') {
      if (activeEntityFilter && activeEntityFilter.length > 0) {
        const set = new Set(activeEntityFilter.map((n) => n.toLowerCase()));
        return projectToDbml({
          ...targetProj,
          tables: targetProj.tables.filter((t) => set.has(t.name.toLowerCase())),
          collections: targetProj.collections.filter((c) => set.has(c.name.toLowerCase())),
        });
      }
      return projectToDbml(targetProj);
    }

    if (exportFormat === 'sql') {
      return exportSqlBundle(targetProj, {
        scope: effectiveScope,
        contentMode: exportContentMode,
        includeScripts: exportIncludeScripts,
        selectedEntities: activeEntityFilter,
        databaseName: targetProj.activeDatabase || targetProj.name,
      });
    }

    if (exportFormat === 'json') {
      return exportNoSqlBundle(targetProj, {
        scope: effectiveScope,
        contentMode: exportContentMode,
        includeScripts: exportIncludeScripts,
        selectedEntities: activeEntityFilter,
        databaseName: targetProj.activeDatabase || targetProj.name,
      });
    }

    // CSV export: use selected entity or first entity
    const targetName = activeEntityFilter?.[0]?.toLowerCase();
    if (targetProj.mode === 'sql' || targetProj.tables.length > 0) {
      const tbl =
        (targetName
          ? targetProj.tables.find((t) => t.name.toLowerCase() === targetName)
          : undefined) || targetProj.tables[0];
      if (tbl) {
        return exportToCsv(
          tbl.columns.map((c) => c.name),
          tbl.rows,
        );
      }
    }
    const col =
      (targetName
        ? targetProj.collections.find((c) => c.name.toLowerCase() === targetName)
        : undefined) || targetProj.collections[0];
    if (col && col.documents.length > 0) {
      const cols = Array.from(new Set(col.documents.flatMap((d) => Object.keys(d))));
      return exportToCsv(cols, col.documents);
    }
    return '';
  }, [
    exportScope,
    exportFormat,
    exportContentMode,
    exportIncludeScripts,
    selectedSingleEntity,
    selectedEntities,
    resolvedTargetProject,
    resolvedMultiProjects,
    lastResult,
    project,
    entityNames,
  ]);

  if (!isOpen) return null;

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const baseName = file.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_]/g, '_');
    if (baseName) setEntityName(baseName);
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      setImportText(content);
      setImportError(null);
      setImportSuccess(null);
      const det = detectImportFormat(content);
      if (det === 'sql') {
        const previewBundle = parseSqlBundle(content, { contentMode: 'all' });
        if (previewBundle.isMultiDatabase) setImportScope('multi_databases');
      } else if (det === 'nosql') {
        try {
          const previewBundle = parseNoSqlBundle(content, { contentMode: 'all' });
          if (previewBundle.isMultiDatabase) setImportScope('multi_databases');
        } catch {
          // ignore pre-scan error
        }
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleApplyImport = async () => {
    setImportError(null);
    setImportSuccess(null);
    const raw = importText.trim();
    if (!raw) {
      setImportError('Tempelkan data SQL, NoSQL JSON, DBML, atau CSV terlebih dahulu.');
      return;
    }

    setImporting(true);
    try {
      const detected = detectImportFormat(raw);
      let req: ImportApplyRequest;

      if (detected === 'dbml') {
        const ds = parseDbmlToDataset(raw);
        req = {
          format: 'dbml',
          importScope,
          contentMode: 'schema_only',
          destination:
            importScope === 'multi_databases' ? 'new_local' : importDestination,
          targetProjectId: activeImportTarget?.projectId,
          modeHint: effectiveImportMode,
          databases: [
            {
              databaseName: targetDbName.trim() || project.activeDatabase || project.name,
              tables: ds.tables,
              collections: ds.collections,
              scripts: [],
            },
          ],
        };
      } else if (detected === 'sql') {
        const bundle = parseSqlBundle(raw, {
          contentMode: importContentMode,
          includeScripts: importIncludeScripts,
          targetTableName:
            importScope === 'single_entity' && importContentMode === 'data_only'
              ? entityName.trim() || undefined
              : undefined,
          targetDatabaseName: targetDbName.trim() || project.activeDatabase || 'imported_sql_db',
        });

        if (
          bundle.databases.length === 0 ||
          bundle.databases.every((d) => d.tables.length === 0 && d.scripts.length === 0)
        ) {
          throw new Error(
            importContentMode === 'data_only'
              ? 'Tidak ditemukan pernyataan INSERT INTO yang valid untuk mode Data Saja.'
              : 'Tidak ditemukan pernyataan CREATE TABLE, INSERT INTO, atau Fungsi/View/Trigger yang valid.',
          );
        }

        const effectiveScope =
          bundle.isMultiDatabase && bundle.databases.length > 1
            ? 'multi_databases'
            : importScope;

        const scopedDatabases =
          effectiveScope === 'single_entity'
            ? bundle.databases.slice(0, 1).map((d) => ({
                ...d,
                tables: d.tables.slice(0, 1),
                collections: d.collections.slice(0, 1),
              }))
            : bundle.databases;

        req = {
          format: 'sql',
          importScope: effectiveScope,
          contentMode: importContentMode,
          destination:
            effectiveScope === 'multi_databases' && importDestination !== 'apply_server'
              ? 'new_local'
              : importDestination,
          targetProjectId: activeImportTarget?.projectId,
          modeHint: 'sql',
          databases: scopedDatabases,
        };
      } else if (detected === 'nosql') {
        const bundle = parseNoSqlBundle(raw, {
          contentMode: importContentMode,
          includeScripts: importIncludeScripts,
          fallbackCollectionName: entityName.trim() || 'imported_collection',
          fallbackDatabaseName: targetDbName.trim() || project.activeDatabase || 'imported_nosql_db',
        });

        const effectiveScope =
          bundle.isMultiDatabase && bundle.databases.length > 1
            ? 'multi_databases'
            : importScope;

        const scopedDatabases =
          effectiveScope === 'single_entity'
            ? bundle.databases.slice(0, 1).map((d) => ({
                ...d,
                collections: d.collections.slice(0, 1),
                tables: d.tables.slice(0, 1),
              }))
            : bundle.databases;

        req = {
          format: 'nosql',
          importScope: effectiveScope,
          contentMode: importContentMode,
          destination:
            effectiveScope === 'multi_databases' && importDestination !== 'apply_server'
              ? 'new_local'
              : importDestination,
          targetProjectId: activeImportTarget?.projectId,
          modeHint: 'nosql',
          databases: scopedDatabases,
        };
      } else {
        const table = parseCsvToTable(raw, entityName || 'imported_csv');
        if (importContentMode === 'schema_only') {
          table.rows = [];
          table.rowCount = 0;
        }
        req = {
          format: 'csv',
          importScope: 'single_entity',
          contentMode: importContentMode,
          destination: importDestination,
          targetProjectId: activeImportTarget?.projectId,
          modeHint: effectiveImportMode,
          databases: [
            {
              databaseName: targetDbName.trim() || project.activeDatabase || 'imported_csv_db',
              tables: [table],
              collections: [{ name: table.name, documents: table.rows, documentCount: table.rows.length }],
              scripts: [],
            },
          ],
        };
      }

      const res = await onApplyImport(req);
      if (!res.ok) {
        setImportError(res.message);
      } else {
        setImportSuccess(res.message);
        setImportText('');
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Gagal mengurai data impor.');
    } finally {
      setImporting(false);
    }
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(exportPreview);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    const ext = exportFormat;
    const mime =
      ext === 'json'
        ? 'application/json'
        : ext === 'csv'
          ? 'text/csv'
          : ext === 'dbml'
            ? 'text/plain'
            : 'application/sql';
    const blob = new Blob([exportPreview], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const scopeSuffix =
      exportScope === 'single_entity' && selectedSingleEntity
        ? selectedSingleEntity
        : exportScope;
    const base = (project.activeDatabase || project.name || 'skemalens')
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_');
    a.download = `${base}_${scopeSuffix}_${exportContentMode}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const toggleEntitySelection = (name: string) => {
    setSelectedEntities((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
  };

  const toggleMultiDbSelection = (key: string) => {
    setSelectedMultiDbKeys((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    );
  };

  const anyLoadingDb = Object.values(loadingDbKeys).some(Boolean);
  const entityLabel =
    (tab === 'import' ? effectiveImportMode : project.mode) === 'nosql' ? 'Koleksi' : 'Tabel';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-export-title"
    >
      <div
        className="w-full max-w-3xl rounded-xl border shadow-xl overflow-hidden flex flex-col max-h-[90vh]"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="flex items-center justify-between px-5 py-3.5 border-b shrink-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center gap-2.5">
            <h2 id="import-export-title" className="text-base font-semibold">
              Impor &amp; Ekspor SQL / NoSQL
            </h2>
            <span
              className="px-2 py-0.5 text-[10px] font-mono-tabular font-semibold rounded uppercase border"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--accent-primary)',
              }}
            >
              {project.mode.toUpperCase()}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog impor dan ekspor"
            className="p-1.5 rounded-lg hover:bg-slate-500/10 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Tabs */}
        <div
          className="flex border-b px-5 gap-6 shrink-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <button
            type="button"
            onClick={() => setTab('import')}
            className="py-3 text-xs font-semibold border-b-2 transition-colors cursor-pointer"
            style={{
              borderColor: tab === 'import' ? 'var(--accent-primary)' : 'transparent',
              color: tab === 'import' ? 'var(--accent-primary)' : 'var(--text-muted)',
            }}
          >
            Impor Data (.sql / .json / .dbml / .csv)
          </button>
          <button
            type="button"
            onClick={() => setTab('export')}
            className="py-3 text-xs font-semibold border-b-2 transition-colors cursor-pointer"
            style={{
              borderColor: tab === 'export' ? 'var(--accent-primary)' : 'transparent',
              color: tab === 'export' ? 'var(--accent-primary)' : 'var(--text-muted)',
            }}
          >
            Ekspor SQL / NoSQL / DBML
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {tab === 'import' ? (
            <>
              {activeImportTarget && (
                <div
                  className="px-3.5 py-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-xs"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent-primary)',
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Database className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                    <span className="truncate font-semibold" style={{ color: 'var(--accent-text)' }}>
                      Target Impor: {activeImportTarget.label}
                      {activeImportTarget.databaseName ? ` / ${activeImportTarget.databaseName}` : ''}
                    </span>
                  </div>
                  <span
                    className="px-2 py-0.5 rounded text-[10px] font-mono-tabular font-semibold uppercase"
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    {activeImportTarget.mode === 'sql'
                      ? 'SQL (.sql / .dbml / .csv)'
                      : 'NoSQL (.json / .ndjson)'}
                  </span>
                </div>
              )}

              {/* Scope & Content Mode Selectors for Import */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <span className="block text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    Cakupan Impor
                  </span>
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-lg border" style={{ backgroundColor: 'var(--surface-subtle)', borderColor: 'var(--border-hairline)' }}>
                    {(
                      [
                        { id: 'single_entity', label: `1 ${entityLabel}` },
                        { id: 'multi_entities', label: `Multi ${entityLabel}` },
                        { id: 'single_database', label: '1 Database' },
                        { id: 'multi_databases', label: 'Multi Database' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setImportScope(opt.id)}
                        className="px-2 py-1.5 text-[11px] font-medium rounded-md cursor-pointer transition-colors"
                        style={{
                          backgroundColor: importScope === opt.id ? 'var(--surface-panel)' : 'transparent',
                          color: importScope === opt.id ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="block text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    Mode Konten Impor
                  </span>
                  <div className="grid grid-cols-3 gap-1 p-1 rounded-lg border" style={{ backgroundColor: 'var(--surface-subtle)', borderColor: 'var(--border-hairline)' }}>
                    {(
                      [
                        { id: 'all', label: 'Semua (+Fungsi)' },
                        { id: 'schema_only', label: 'Kerangka Saja' },
                        { id: 'data_only', label: 'Data Saja' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setImportContentMode(opt.id)}
                        className="px-2 py-1.5 text-[11px] font-medium rounded-md cursor-pointer transition-colors"
                        style={{
                          backgroundColor: importContentMode === opt.id ? 'var(--surface-panel)' : 'transparent',
                          color: importContentMode === opt.id ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Destination & Routine toggle */}
              <div
                className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 rounded-lg border"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    Tujuan:
                  </span>
                  {effectiveIsLiveServer && importScope !== 'multi_databases' && (
                    <button
                      type="button"
                      onClick={() => setImportDestination('apply_server')}
                      className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer"
                      style={{
                        backgroundColor:
                          importDestination === 'apply_server' ? 'var(--accent-primary)' : 'var(--surface-panel)',
                        borderColor: 'var(--border-hairline)',
                        color: importDestination === 'apply_server' ? '#ffffff' : 'var(--text-secondary)',
                      }}
                    >
                      Terapkan ke Server ({activeImportTarget?.label || project.activeDatabase || project.name})
                    </button>
                  )}
                  {effectiveIsRealProject && !effectiveIsLiveServer && importScope !== 'multi_databases' && (
                    <button
                      type="button"
                      onClick={() => setImportDestination('merge_active')}
                      className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer"
                      style={{
                        backgroundColor:
                          importDestination === 'merge_active' ? 'var(--accent-primary)' : 'var(--surface-panel)',
                        borderColor: 'var(--border-hairline)',
                        color: importDestination === 'merge_active' ? '#ffffff' : 'var(--text-secondary)',
                      }}
                    >
                      Gabung ke {activeImportTarget ? activeImportTarget.label : 'DB Aktif'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setImportDestination('new_local')}
                    className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer"
                    style={{
                      backgroundColor:
                        importDestination === 'new_local' || importScope === 'multi_databases'
                          ? 'var(--accent-primary)'
                          : 'var(--surface-panel)',
                      borderColor: 'var(--border-hairline)',
                      color:
                        importDestination === 'new_local' || importScope === 'multi_databases'
                          ? '#ffffff'
                          : 'var(--text-secondary)',
                    }}
                  >
                    {importScope === 'multi_databases' ? 'Buat Proyek per Database' : 'Buat Database Lokal Baru'}
                  </button>
                </div>

                {importContentMode !== 'data_only' && (
                  <label className="flex items-center gap-1.5 text-[11px] cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                    <input
                      type="checkbox"
                      checked={importIncludeScripts}
                      onChange={(e) => setImportIncludeScripts(e.target.checked)}
                    />
                    <span>Sertakan Fungsi / Trigger / View / Validator</span>
                  </label>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="import-entity-name"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Nama {entityLabel} Target
                  </label>
                  <input
                    id="import-entity-name"
                    type="text"
                    list="existing-entity-suggestions"
                    value={entityName}
                    onChange={(e) => setEntityName(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <datalist id="existing-entity-suggestions">
                    {entityNames.map((n) => (
                      <option key={n} value={n} />
                    ))}
                  </datalist>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="import-db-name"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Nama Database (Opsional)
                  </label>
                  <input
                    id="import-db-name"
                    type="text"
                    value={targetDbName}
                    onChange={(e) => setTargetDbName(e.target.value)}
                    placeholder="otomatis_dari_skrip"
                    className="w-full px-3 py-2 text-xs rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>

                <div className="space-y-1">
                  <span
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Unggah File Lokal
                  </span>
                  <label
                    className="flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border cursor-pointer hover:opacity-85"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <FileUp className="w-3.5 h-3.5" />
                    <span>
                      {effectiveImportMode === 'nosql'
                        ? 'Pilih .json / .ndjson / .csv / .dbml'
                        : 'Pilih .sql / .dbml / .csv'}
                    </span>
                    <input
                      type="file"
                      accept={
                        effectiveImportMode === 'nosql'
                          ? '.json,.ndjson,.jsonl,.csv,.dbml,.txt'
                          : '.sql,.dbml,.csv,.json,.txt'
                      }
                      onChange={handleFileUpload}
                      className="sr-only"
                    />
                  </label>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="import-raw-text"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {effectiveImportMode === 'nosql'
                      ? 'Tempelkan JSON / NDJSON NoSQL, DBML, atau CSV'
                      : 'Tempelkan Skrip SQL, DBML, CSV, atau JSON'}
                  </label>
                  {detectedFormat && (
                    <span
                      className="text-[10px] font-mono-tabular px-2 py-0.5 rounded border"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      Terdeteksi: {detectedFormat.toUpperCase()}
                    </span>
                  )}
                </div>
                <textarea
                  id="import-raw-text"
                  rows={8}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder={
                    effectiveImportMode === 'nosql'
                      ? `Contoh NoSQL (1/Multi Koleksi, 1/Multi DB + Validator/Index/Pipeline):\n{"collections":[{"name":"users","documents":[{"_id":"u1","nama":"Sari"}]}]}\n\nAtau JSON Array / NDJSON:\n[{"_id":"p1","title":"Item A","price":15000}]`
                      : `Contoh SQL (1/Multi Tabel, 1/Multi DB + Fungsi/View/Trigger):\nCREATE DATABASE toko_db; USE toko_db;\nCREATE TABLE produk (id INT PRIMARY KEY, nama VARCHAR(120));\nINSERT INTO produk (id, nama) VALUES (1, 'Kopi Arabika');`
                  }
                  className="w-full p-3 text-xs font-mono-tabular rounded-lg border outline-none"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              {importError && (
                <p className="text-xs text-red-600 dark:text-red-400">{importError}</p>
              )}
              {importSuccess && (
                <p className="text-xs text-emerald-700 dark:text-emerald-400">{importSuccess}</p>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => {
                    void handleApplyImport();
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white rounded-lg cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                >
                  {importing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span>{importing ? 'Mengimpor...' : 'Jalankan Impor'}</span>
                </button>
              </div>
            </>
          ) : (
            <>
              {/* Export Scope & Format Controls */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    className="flex flex-wrap items-center gap-1 p-1 rounded-lg border"
                    style={{ backgroundColor: 'var(--surface-subtle)', borderColor: 'var(--border-hairline)' }}
                  >
                    {(
                      [
                        { id: 'result', label: 'Hasil Query' },
                        { id: 'single_entity', label: `1 ${entityLabel}` },
                        { id: 'multi_entities', label: `Multi ${entityLabel}` },
                        { id: 'single_database', label: '1 Database' },
                        { id: 'multi_databases', label: 'Multi Database' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setExportScope(opt.id)}
                        className="px-2.5 py-1.5 text-[11px] font-medium rounded-md cursor-pointer"
                        style={{
                          backgroundColor:
                            exportScope === opt.id ? 'var(--surface-panel)' : 'transparent',
                          color:
                            exportScope === opt.id ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div
                    className="flex items-center gap-1 p-1 rounded-lg border"
                    style={{ backgroundColor: 'var(--surface-subtle)', borderColor: 'var(--border-hairline)' }}
                  >
                    {(['sql', 'json', 'csv', 'dbml'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => setExportFormat(fmt)}
                        className="px-2.5 py-1.5 text-[11px] font-mono-tabular font-semibold rounded-md uppercase cursor-pointer"
                        style={{
                          backgroundColor:
                            exportFormat === fmt ? 'var(--surface-panel)' : 'transparent',
                          color:
                            exportFormat === fmt ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {fmt === 'json' ? 'JSON / NoSQL' : fmt}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Content Mode: All (+Fungsi) / Kerangka Saja / Data Saja */}
                {exportScope !== 'result' && exportFormat !== 'dbml' && (
                  <div
                    className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 rounded-lg border"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-semibold mr-1" style={{ color: 'var(--text-secondary)' }}>
                        Isi Ekspor:
                      </span>
                      {(
                        [
                          { id: 'all', label: 'Semua (All + Fungsi)' },
                          { id: 'schema_only', label: 'Kerangka Saja' },
                          { id: 'data_only', label: 'Data Saja' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setExportContentMode(opt.id)}
                          className="px-2.5 py-1 text-[11px] font-medium rounded-md border cursor-pointer"
                          style={{
                            backgroundColor:
                              exportContentMode === opt.id
                                ? 'var(--accent-primary)'
                                : 'var(--surface-panel)',
                            borderColor: 'var(--border-hairline)',
                            color:
                              exportContentMode === opt.id ? '#ffffff' : 'var(--text-secondary)',
                          }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {exportContentMode !== 'data_only' && (exportFormat === 'sql' || exportFormat === 'json') && (
                      <label className="flex items-center gap-1.5 text-[11px] cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                        <input
                          type="checkbox"
                          checked={exportIncludeScripts}
                          onChange={(e) => setExportIncludeScripts(e.target.checked)}
                        />
                        <span>
                          {exportFormat === 'sql'
                            ? 'Sertakan Fungsi, Procedure, Trigger & View'
                            : 'Sertakan Validator, Index, View & Pipeline'}
                        </span>
                      </label>
                    )}
                  </div>
                )}

                {/* Dynamic Selection Controls per Scope */}
                {exportScope === 'single_entity' && (
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="export-single-entity"
                      className="text-xs font-medium shrink-0"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Pilih {entityLabel}:
                    </label>
                    <select
                      id="export-single-entity"
                      value={selectedSingleEntity}
                      onChange={(e) => setSelectedSingleEntity(e.target.value)}
                      className="flex-1 px-3 py-1.5 text-xs rounded-lg border outline-none"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {entityNames.length === 0 ? (
                        <option value="">Tidak ada {entityLabel.toLowerCase()}</option>
                      ) : (
                        entityNames.map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                )}

                {exportScope === 'multi_entities' && (
                  <div
                    className="p-3 rounded-lg border space-y-2"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                        Pilih {entityLabel} ({selectedEntities.length}/{entityNames.length})
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedEntities(entityNames)}
                          className="underline cursor-pointer"
                          style={{ color: 'var(--accent-primary)' }}
                        >
                          Pilih Semua
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedEntities([])}
                          className="underline cursor-pointer"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Kosongkan
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                      {entityNames.map((n) => {
                        const checked = selectedEntities.includes(n);
                        return (
                          <label
                            key={n}
                            className="inline-flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] font-mono-tabular cursor-pointer"
                            style={{
                              backgroundColor: checked ? 'var(--accent-soft)' : 'var(--surface-panel)',
                              borderColor: checked ? 'var(--accent-primary)' : 'var(--border-hairline)',
                              color: checked ? 'var(--accent-text)' : 'var(--text-secondary)',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleEntitySelection(n)}
                            />
                            <span>{n}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {exportScope === 'single_database' && databaseCandidates.length > 0 && (
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="export-single-db"
                      className="text-xs font-medium shrink-0 flex items-center gap-1.5"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      <Database className="w-3.5 h-3.5" />
                      <span>Pilih Database:</span>
                    </label>
                    <select
                      id="export-single-db"
                      value={selectedSingleDbKey}
                      onChange={(e) => setSelectedSingleDbKey(e.target.value)}
                      className="flex-1 px-3 py-1.5 text-xs rounded-lg border outline-none"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {databaseCandidates.map((db) => (
                        <option key={db.key} value={db.key}>
                          {db.label} — {db.sublabel}
                        </option>
                      ))}
                    </select>
                    {anyLoadingDb && (
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" style={{ color: 'var(--accent-primary)' }} />
                    )}
                  </div>
                )}

                {exportScope === 'multi_databases' && (
                  <div
                    className="p-3 rounded-lg border space-y-2"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                        <span>Pilih Database ({selectedMultiDbKeys.length}/{databaseCandidates.length})</span>
                        {anyLoadingDb && (
                          <Loader2 className="w-3 h-3 animate-spin" style={{ color: 'var(--accent-primary)' }} />
                        )}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedMultiDbKeys(databaseCandidates.map((d) => d.key))}
                          className="underline cursor-pointer"
                          style={{ color: 'var(--accent-primary)' }}
                        >
                          Pilih Semua
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedMultiDbKeys([])}
                          className="underline cursor-pointer"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Kosongkan
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-28 overflow-y-auto">
                      {databaseCandidates.map((db) => {
                        const checked = selectedMultiDbKeys.includes(db.key);
                        const isLoading = Boolean(loadingDbKeys[db.key]);
                        return (
                          <label
                            key={db.key}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border text-[11px] cursor-pointer"
                            style={{
                              backgroundColor: checked ? 'var(--accent-soft)' : 'var(--surface-panel)',
                              borderColor: checked ? 'var(--accent-primary)' : 'var(--border-hairline)',
                              color: checked ? 'var(--accent-text)' : 'var(--text-secondary)',
                            }}
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleMultiDbSelection(db.key)}
                              />
                              <span className="font-semibold truncate">{db.label}</span>
                            </span>
                            <span className="text-[10px] opacity-75 shrink-0">
                              {isLoading ? 'Memuat...' : db.sublabel}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <textarea
                readOnly
                rows={10}
                value={exportPreview}
                aria-label="Pratinjau ekspor data"
                className="w-full p-3 text-xs font-mono-tabular rounded-lg border outline-none"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              />

              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono-tabular" style={{ color: 'var(--text-muted)' }}>
                  {exportPreview.split('\n').length} baris · {exportPreview.length.toLocaleString()} karakter
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border cursor-pointer"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? 'Tersalin' : 'Salin'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white rounded-lg cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Unduh .{exportFormat}</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
