import { useCallback, useEffect, useMemo, useState } from 'react';
import { Database, FolderPlus, Server, Sparkles, Upload } from 'lucide-react';
import type {
  AiProjectProposal,
  AiProviderConfig,
  AiQuerySuggestion,
  AppLanguage,
  ChartConfig,
  DatabaseMode,
  DatabaseProject,
  DbConnectionSummary,
  DisplayFormat,
  NoSqlSchemaMutationPayload,
  QueryResult,
  ScriptMutationPayload,
  SqlSchemaMutationPayload,
  ThemeConfig,
} from './types/db';
import { SEED_PROJECTS } from './data/seedProjects';
import { executeSqlQuery } from './utils/sqlEngine';
import { executeNoSqlQuery } from './utils/nosqlEngine';
import {
  mutateLocalNoSqlProject,
  mutateLocalScripts,
  mutateLocalSqlProject,
} from './utils/schemaMutations';
import { TopBar, MobileTabStrip, type WorkspaceTab } from './components/TopBar';
import {
  SchemaSidebar,
  type TreeCheckedDatabaseItem,
  type TreeCheckedEntityItem,
  type TreeImportTarget,
} from './components/SchemaSidebar';
import { QueryWorkspace } from './components/QueryWorkspace';
import { DataVisualizer } from './components/DataVisualizer';
import { SchemaDiagram, type SchemaSubView } from './components/SchemaDiagram';
import {
  ImportExportModal,
  type ImportApplyRequest,
  type ImportExportPreset,
} from './components/ImportExportModal';
import { AiCoBuilderModal } from './components/AiCoBuilderModal';
import { DbConnectionModal } from './components/DbConnectionModal';
import { SetupConfigWizard } from './components/SetupConfigWizard';
import { InteractiveThemeLayer } from './components/InteractiveThemeLayer';
import { apiFetch } from './utils/runtimeBridge';

const STORAGE_PROJECTS_KEY = 'db_workbench_local_projects_v1';
const STORAGE_THEME_KEY = 'db_workbench_theme_v3';
const STORAGE_LANG_KEY = 'db_workbench_lang_v1';
const STORAGE_AI_CONFIG_KEY = 'db_workbench_ai_config_v1';
const STORAGE_SETUP_DONE_KEY = 'db_workbench_setup_done_v1';

const LEGACY_DUMMY_IDS = new Set(['proj-ecommerce-nusantara', 'proj-telemetri-nosql']);

const EMPTY_WORKSPACE_FALLBACK: DatabaseProject = {
  id: '__empty__',
  name: 'Workspace Kosong',
  description: 'Belum ada koneksi atau proyek database aktif.',
  mode: 'sql',
  source: 'local',
  createdAt: '',
  tables: [],
  collections: [],
  scripts: [],
  starterQueries: [],
};

function loadInitialLocalProjects(): DatabaseProject[] {
  try {
    const raw = localStorage.getItem(STORAGE_PROJECTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((p) => p && p.source !== 'server' && !LEGACY_DUMMY_IDS.has(p.id))
          .map((p) => ({ ...p, source: 'local' as const }));
      }
    }
  } catch {
    // ignore corrupted local storage
  }
  return SEED_PROJECTS;
}

function loadInitialTheme(): ThemeConfig {
  try {
    const raw = localStorage.getItem(STORAGE_THEME_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.mode && parsed?.preset) return parsed;
    }
  } catch {
    // ignore
  }
  return {
    mode: 'light',
    preset: 'anime',
    density: 'comfortable',
    backdropPreset: 'shonen_flame',
    panelOpacity: 0.88,
    backdropBlur: 10,
    animationStyle: 'shonen_sparks',
    animationSpeed: 'normal',
    interactiveCursor: true,
  };
}

function loadInitialLanguage(): AppLanguage {
  try {
    const raw = localStorage.getItem(STORAGE_LANG_KEY);
    if (raw === 'id' || raw === 'en' || raw === 'ja' || raw === 'es') return raw;
  } catch {
    // ignore
  }
  return 'id';
}

function loadInitialAiConfig(): AiProviderConfig {
  try {
    const raw = localStorage.getItem(STORAGE_AI_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.provider && parsed?.model) return parsed;
    }
  } catch {
    // ignore
  }
  return {
    provider: 'gemini',
    model: 'gemini-helium',
    temperature: 0.5,
    thinkingLevel: 'medium',
    maxTokens: 2048,
    timeoutSec: 45,
    responseLanguage: 'auto',
  };
}

function loadInitialSetupOpen(): boolean {
  return false;
}

function getDefaultQueryForProject(proj: DatabaseProject): string {
  const starter = proj.starterQueries.find((q) => q.mode === proj.mode);
  if (starter) return starter.query;
  if (proj.mode === 'sql') {
    const firstTable = proj.tables[0]?.name;
    return firstTable ? `SELECT * FROM ${firstTable} LIMIT 25;` : '';
  }
  const firstCol = proj.collections[0]?.name;
  return firstCol
    ? JSON.stringify({ collection: firstCol, filter: {}, limit: 25 }, null, 2)
    : '';
}

function hexToSoftRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(79, 70, 229, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const SURFACE_PALETTE: Record<
  ThemeConfig['preset'],
  {
    light: { canvas: string; panel: string; subtle: string };
    dark: { canvas: string; panel: string; subtle: string };
  }
> = {
  anime: {
    light: { canvas: '#fffaf6', panel: '#ffffff', subtle: '#fff1eb' },
    dark: { canvas: '#0b0d18', panel: '#131729', subtle: '#1b213b' },
  },
  indigo: {
    light: { canvas: '#f8fafc', panel: '#ffffff', subtle: '#f1f5f9' },
    dark: { canvas: '#0b1120', panel: '#111827', subtle: '#1e293b' },
  },
  emerald: {
    light: { canvas: '#f8fafc', panel: '#ffffff', subtle: '#f0fdfa' },
    dark: { canvas: '#091312', panel: '#0f1d1c', subtle: '#172b29' },
  },
  amber: {
    light: { canvas: '#faf8f5', panel: '#ffffff', subtle: '#f4efe8' },
    dark: { canvas: '#141210', panel: '#1c1917', subtle: '#292524' },
  },
  cobalt: {
    light: { canvas: '#f8fafc', panel: '#ffffff', subtle: '#eff6ff' },
    dark: { canvas: '#090d16', panel: '#0f1624', subtle: '#172236' },
  },
};

export function App() {
  const [serverConnections, setServerConnections] = useState<DbConnectionSummary[]>([]);
  const [serverProjects, setServerProjects] = useState<DatabaseProject[]>([]);
  const [localProjects, setLocalProjects] = useState<DatabaseProject[]>(loadInitialLocalProjects);

  const projects = useMemo(
    () => [...serverProjects, ...localProjects],
    [serverProjects, localProjects],
  );

  const [activeProjectId, setActiveProjectId] = useState<string>(
    () => loadInitialLocalProjects()[0]?.id ?? '',
  );
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('query');
  const [schemaSubView, setSchemaSubView] = useState<SchemaSubView>('erd');
  const [displayFormat, setDisplayFormat] = useState<DisplayFormat>('table');
  const [language, setLanguage] = useState<AppLanguage>(loadInitialLanguage);
  const [theme, setTheme] = useState<ThemeConfig>(loadInitialTheme);
  const [aiConfig, setAiConfig] = useState<AiProviderConfig>(loadInitialAiConfig);

  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [dbConnModalOpen, setDbConnModalOpen] = useState(false);
  const [importExportOpen, setImportExportOpen] = useState(false);
  const [importExportPreset, setImportExportPreset] = useState<ImportExportPreset | null>(null);
  const [setupWizardOpen, setSetupWizardOpen] = useState<boolean>(loadInitialSetupOpen);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [pendingEntityAction, setPendingEntityAction] = useState<{
    seq: number;
    mode: 'create' | 'edit';
    entityName?: string;
  } | null>(null);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) || projects[0] || null,
    [projects, activeProjectId],
  );

  const [queryText, setQueryText] = useState<string>(() => {
    const first = loadInitialLocalProjects()[0];
    return first ? getDefaultQueryForProject(first) : '';
  });

  const [queryResult, setQueryResult] = useState<QueryResult | null>(() => {
    const first = loadInitialLocalProjects()[0];
    if (!first) return null;
    const q = getDefaultQueryForProject(first);
    if (!q) return null;
    return first.mode === 'sql'
      ? executeSqlQuery(q, first.tables, first.scripts || []).result
      : executeNoSqlQuery(q, first.collections);
  });

  const [chartConfig, setChartConfig] = useState<ChartConfig>({
    type: 'bar',
    xField: '',
    yField: '',
    aggregation: 'raw',
  });

  // Persist ONLY local sandbox/AI projects (never server credentials)
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PROJECTS_KEY, JSON.stringify(localProjects));
    } catch {
      // ignore storage quota errors
    }
  }, [localProjects]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_LANG_KEY, language);
    } catch {
      // ignore
    }
  }, [language]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_AI_CONFIG_KEY, JSON.stringify(aiConfig));
    } catch {
      // ignore
    }
  }, [aiConfig]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_THEME_KEY, JSON.stringify(theme));
    } catch {
      // ignore storage quota errors on large custom backgrounds
    }
    const root = document.documentElement;
    root.classList.toggle('dark', theme.mode === 'dark');
    root.setAttribute('data-theme-preset', theme.preset);
    if (theme.customAccent) {
      root.style.setProperty('--accent-primary', theme.customAccent);
      root.style.setProperty(
        '--accent-soft',
        hexToSoftRgba(theme.customAccent, theme.mode === 'dark' ? 0.2 : 0.1),
      );
      root.style.setProperty(
        '--accent-text',
        theme.mode === 'dark' ? '#f8fafc' : theme.customAccent,
      );
    } else {
      root.style.removeProperty('--accent-primary');
      root.style.removeProperty('--accent-soft');
      root.style.removeProperty('--accent-text');
    }

    const backdropPreset = theme.backdropPreset || 'none';
    const hasBackdrop =
      backdropPreset !== 'none' &&
      (backdropPreset !== 'custom_image' || Boolean(theme.customBackgroundUrl));
    const panelOpacity = Math.min(1, Math.max(0.55, theme.panelOpacity ?? 0.88));
    const glassActive = hasBackdrop && panelOpacity < 0.99;

    if (glassActive) {
      const presetPal = SURFACE_PALETTE[theme.preset] || SURFACE_PALETTE.anime;
      const modePal = theme.mode === 'dark' ? presetPal.dark : presetPal.light;
      root.style.setProperty(
        '--surface-canvas',
        hexToSoftRgba(modePal.canvas, Math.max(0.18, Number((panelOpacity - 0.35).toFixed(2)))),
      );
      root.style.setProperty('--surface-panel', hexToSoftRgba(modePal.panel, panelOpacity));
      root.style.setProperty(
        '--surface-subtle',
        hexToSoftRgba(modePal.subtle, Math.min(0.96, Number((panelOpacity + 0.04).toFixed(2)))),
      );
      root.style.setProperty('--panel-blur', `${theme.backdropBlur ?? 10}px`);
      root.classList.add('glass-theme-active');
    } else {
      root.style.removeProperty('--surface-canvas');
      root.style.removeProperty('--surface-panel');
      root.style.removeProperty('--surface-subtle');
      root.style.setProperty('--panel-blur', '0px');
      root.classList.remove('glass-theme-active');
    }
  }, [theme]);

  const refreshConnectionSchema = useCallback(
    async (connectionId: string, makeActive = false, targetDatabase?: string) => {
      try {
        const dbParam = targetDatabase
          ? `?database=${encodeURIComponent(targetDatabase)}`
          : '';
        const res = await apiFetch(
          `/api/db/introspect/${encodeURIComponent(connectionId)}${dbParam}`,
        );
        const data = await res.json();
        if (!res.ok || !data.project) return null;
        const serverProj = data.project as DatabaseProject;
        setServerProjects((prev) => {
          const exists = prev.some((p) => p.id === serverProj.id);
          return exists
            ? prev.map((p) => (p.id === serverProj.id ? serverProj : p))
            : [serverProj, ...prev];
        });
        if (makeActive) {
          setActiveProjectId(serverProj.id);
          const nextQ = getDefaultQueryForProject(serverProj);
          setQueryText(nextQ);
          setDisplayFormat(serverProj.mode === 'nosql' ? 'json' : 'table');
          if (nextQ) {
            const qRes = await apiFetch('/api/db/query', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                connectionId,
                database: serverProj.activeDatabase,
                query: nextQ,
              }),
            });
            const qData = await qRes.json();
            if (qData.result) setQueryResult(qData.result);
          } else {
            setQueryResult(null);
          }
        }
        return serverProj;
      } catch {
        return null;
      }
    },
    [],
  );

  // Load real server DB connections on startup (starts ultra-light with local SQLite workspace)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch('/api/db/connections');
        const data = await res.json();
        if (cancelled || !Array.isArray(data.connections)) return;
        const conns = data.connections as DbConnectionSummary[];
        setServerConnections(conns);
        if (conns.length > 0) {
          await refreshConnectionSchema(conns[0].id, true);
        }
      } catch {
        // Fallback smoothly to local projects
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshConnectionSchema]);

  const runQuery = useCallback(
    async (overrideQuery?: string, projectOverride?: DatabaseProject): Promise<QueryResult> => {
      const targetProj = projectOverride || activeProject;
      if (!targetProj) {
        return {
          columns: [],
          rows: [],
          message: 'Belum ada database atau proyek aktif.',
          executionTimeMs: 0,
          queryType: 'select',
          error: 'Belum ada database atau proyek aktif.',
        };
      }
      const q = overrideQuery !== undefined ? overrideQuery : queryText;

      if (targetProj.source === 'server' && targetProj.connectionId) {
        try {
          const res = await apiFetch('/api/db/query', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              connectionId: targetProj.connectionId,
              database: targetProj.activeDatabase,
              query: q,
            }),
          });
          const data = await res.json();
          const result: QueryResult = data.result || {
            columns: [],
            rows: [],
            message: data.error || 'Gagal menjalankan query server.',
            executionTimeMs: 0,
            queryType: targetProj.mode === 'sql' ? 'select' : 'nosql_find',
            error: data.error || 'Gagal menjalankan query server.',
          };
          setQueryResult(result);
          if (!result.error && (result.queryType === 'ddl' || result.queryType === 'mutation')) {
            await refreshConnectionSchema(
              targetProj.connectionId,
              false,
              targetProj.activeDatabase,
            );
          }
          return result;
        } catch (err) {
          const errRes: QueryResult = {
            columns: [],
            rows: [],
            message: err instanceof Error ? err.message : 'Koneksi server terputus.',
            executionTimeMs: 0,
            queryType: targetProj.mode === 'sql' ? 'select' : 'nosql_find',
            error: err instanceof Error ? err.message : 'Koneksi server terputus.',
          };
          setQueryResult(errRes);
          return errRes;
        }
      }

      if (targetProj.mode === 'sql') {
        const { result, updatedTables, updatedScripts } = executeSqlQuery(
          q,
          targetProj.tables,
          targetProj.scripts || [],
        );
        setQueryResult(result);
        if (updatedTables || updatedScripts) {
          setLocalProjects((prev) =>
            prev.map((p) =>
              p.id === targetProj.id
                ? {
                    ...p,
                    tables: updatedTables ?? p.tables,
                    scripts: updatedScripts ?? p.scripts,
                  }
                : p,
            ),
          );
        }
        return result;
      }

      const result = executeNoSqlQuery(q, targetProj.collections);
      setQueryResult(result);
      return result;
    },
    [activeProject, queryText, refreshConnectionSchema],
  );

  const handleSelectProject = (id: string) => {
    const next = projects.find((p) => p.id === id);
    if (!next) return;
    setActiveProjectId(id);
    const nextQuery = getDefaultQueryForProject(next);
    setQueryText(nextQuery);
    setDisplayFormat(next.mode === 'nosql' ? 'json' : 'table');
    if (nextQuery) {
      void runQuery(nextQuery, next);
    } else {
      setQueryResult(null);
    }
  };

  const handleSelectDatabase = async (dbName: string, connectionId?: string) => {
    const targetConnId = connectionId || activeProject?.connectionId;
    if (!targetConnId) return;
    await refreshConnectionSchema(targetConnId, true, dbName);
  };

  const handleConnected = (summary: DbConnectionSummary, project: DatabaseProject) => {
    setServerConnections((prev) => [summary, ...prev.filter((c) => c.id !== summary.id)]);
    setServerProjects((prev) => [project, ...prev.filter((p) => p.id !== project.id)]);
    setActiveProjectId(project.id);
    const nextQ = getDefaultQueryForProject(project);
    setQueryText(nextQ);
    setDisplayFormat(project.mode === 'nosql' ? 'json' : 'table');
    setActiveTab('query');
    if (nextQ) {
      void runQuery(nextQ, project);
    } else {
      setQueryResult(null);
    }
  };

  const handleSelectConnection = async (connectionId: string) => {
    await refreshConnectionSchema(connectionId, true);
    setActiveTab('query');
  };

  const handleDeleteConnection = async (connectionId: string) => {
    try {
      await apiFetch(`/api/db/connections/${encodeURIComponent(connectionId)}`, {
        method: 'DELETE',
      });
      setServerConnections((prev) => prev.filter((c) => c.id !== connectionId));
      const remainingServer = serverProjects.filter((p) => p.connectionId !== connectionId);
      setServerProjects(remainingServer);
      if (activeProject?.connectionId === connectionId) {
        const fallback = remainingServer[0] || localProjects[0];
        if (fallback) {
          handleSelectProject(fallback.id);
        } else {
          setActiveProjectId('');
          setQueryText('');
          setQueryResult(null);
        }
      }
    } catch {
      // ignore
    }
  };

  const handleRefreshLiveSchema = async () => {
    if (activeProject?.source === 'server' && activeProject.connectionId) {
      await refreshConnectionSchema(
        activeProject.connectionId,
        false,
        activeProject.activeDatabase,
      );
    }
  };

  const handleSwitchMode = (mode: DatabaseMode) => {
    if (!activeProject || activeProject.source === 'server' || activeProject.mode === mode) return;
    let nextTables = activeProject.tables;
    let nextCollections = activeProject.collections;

    if (mode === 'nosql' && nextCollections.length === 0 && nextTables.length > 0) {
      nextCollections = nextTables.map((t) => ({
        name: t.name,
        position: t.position,
        documents: t.rows,
      }));
    } else if (mode === 'sql' && nextTables.length === 0 && nextCollections.length > 0) {
      nextTables = nextCollections.map((c) => {
        const keys = Array.from(new Set(c.documents.flatMap((d) => Object.keys(d))));
        return {
          name: c.name,
          position: c.position,
          columns: keys.map((k, idx) => ({
            name: k,
            type: 'TEXT' as const,
            primaryKey: idx === 0 && (k === '_id' || k === 'id'),
          })),
          rows: c.documents,
        };
      });
    }

    const updatedProj: DatabaseProject = {
      ...activeProject,
      mode,
      tables: nextTables,
      collections: nextCollections,
    };

    setLocalProjects((prev) => prev.map((p) => (p.id === activeProject.id ? updatedProj : p)));
    const nextQuery = getDefaultQueryForProject(updatedProj);
    setQueryText(nextQuery);
    setDisplayFormat(mode === 'nosql' ? 'json' : 'table');
    if (nextQuery) {
      void runQuery(nextQuery, updatedProj);
    } else {
      setQueryResult(null);
    }
  };

  const handleCreateNewProject = (name: string, mode: DatabaseMode) => {
    const newProj: DatabaseProject = {
      id: `proj-${Date.now()}`,
      name,
      description: 'Proyek database baru',
      mode,
      source: 'local',
      createdAt: new Date().toISOString(),
      tables: [],
      collections: [],
      scripts: [],
      starterQueries: [],
    };
    setLocalProjects((prev) => [...prev, newProj]);
    setActiveProjectId(newProj.id);
    setQueryText('');
    setQueryResult(null);
    setDisplayFormat(mode === 'nosql' ? 'json' : 'table');
  };

  const handleDeleteProject = (id: string) => {
    const remainingLocal = localProjects.filter((p) => p.id !== id);
    setLocalProjects(remainingLocal);
    const nextFallback = serverProjects[0] || remainingLocal[0];
    if (nextFallback) {
      handleSelectProject(nextFallback.id);
    } else {
      setActiveProjectId('');
      setQueryText('');
      setQueryResult(null);
    }
  };

  const handleQuickInspectEntity = (entityName: string, projectId?: string) => {
    const targetProj = (projectId ? projects.find((p) => p.id === projectId) : undefined) || activeProject;
    if (!targetProj) return;
    if (targetProj.id !== activeProject?.id) {
      setActiveProjectId(targetProj.id);
      setDisplayFormat(targetProj.mode === 'nosql' ? 'json' : 'table');
    }
    const q =
      targetProj.mode === 'sql'
        ? `SELECT * FROM ${entityName} LIMIT 50;`
        : JSON.stringify({ collection: entityName, filter: {}, limit: 50 }, null, 2);
    setQueryText(q);
    setActiveTab('query');
    void runQuery(q, targetProj);
  };

  const fetchDatabaseSnapshot = useCallback(
    async (connectionId: string, database: string): Promise<DatabaseProject | null> => {
      try {
        const res = await apiFetch(
          `/api/db/introspect/${encodeURIComponent(connectionId)}?database=${encodeURIComponent(database)}`,
        );
        const data = await res.json();
        return res.ok && data.project ? (data.project as DatabaseProject) : null;
      } catch {
        return null;
      }
    },
    [],
  );

  const handleDeleteEntityFromTree = useCallback(
    async (
      entityName: string,
      mode: DatabaseMode,
      projectId?: string,
    ): Promise<{ ok: boolean; message: string }> => {
      const targetProj =
        (projectId ? projects.find((p) => p.id === projectId) : undefined) || activeProject;
      if (!targetProj) {
        return { ok: false, message: 'Proyek database tidak ditemukan.' };
      }

      if (targetProj.source === 'server' && targetProj.connectionId) {
        try {
          const endpoint = mode === 'sql' ? '/api/db/schema/sql' : '/api/db/schema/nosql';
          const payload =
            mode === 'sql'
              ? { action: 'dropTable', tableName: entityName }
              : { action: 'dropCollection', collectionName: entityName };
          const res = await apiFetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              connectionId: targetProj.connectionId,
              database: targetProj.activeDatabase,
              payload,
            }),
          });
          const data = await res.json();
          if (!res.ok || data.error) {
            return {
              ok: false,
              message: data.error || `Gagal menghapus "${entityName}" di server.`,
            };
          }
          if (data.project) {
            const updatedProj = data.project as DatabaseProject;
            setServerProjects((prev) =>
              prev.map((p) => (p.id === updatedProj.id ? updatedProj : p)),
            );
            if (targetProj.id === activeProject?.id) {
              const nextQ = getDefaultQueryForProject(updatedProj);
              setQueryText(nextQ);
              if (nextQ) void runQuery(nextQ, updatedProj);
              else setQueryResult(null);
            }
          }
          return { ok: true, message: data.message || `"${entityName}" berhasil dihapus.` };
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Koneksi server terputus.',
          };
        }
      }

      try {
        const res =
          mode === 'sql'
            ? mutateLocalSqlProject(targetProj, { action: 'dropTable', tableName: entityName })
            : mutateLocalNoSqlProject(targetProj, {
                action: 'dropCollection',
                collectionName: entityName,
              });
        setLocalProjects((prev) =>
          prev.map((p) => (p.id === targetProj.id ? res.project : p)),
        );
        if (targetProj.id === activeProject?.id) {
          const nextQ = getDefaultQueryForProject(res.project);
          setQueryText(nextQ);
          if (nextQ) void runQuery(nextQ, res.project);
          else setQueryResult(null);
        }
        return { ok: true, message: res.message };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : `Gagal menghapus "${entityName}".`,
        };
      }
    },
    [activeProject, projects, runQuery],
  );

  const handleApplyImport = useCallback(
    async (req: ImportApplyRequest): Promise<{ ok: boolean; message: string }> => {
      if (req.databases.length === 0) {
        return { ok: false, message: 'Tidak ada dataset yang dapat diimpor.' };
      }

      let targetProj: DatabaseProject | null =
        (req.targetProjectId ? projects.find((p) => p.id === req.targetProjectId) : undefined) ||
        activeProject;
      if (!targetProj && req.targetProjectId?.startsWith('srv-')) {
        const connId = req.targetProjectId.slice(4);
        targetProj = await refreshConnectionSchema(connId, false, req.databases[0]?.databaseName);
      }

      // 1. Apply directly into live server database
      if (
        req.destination === 'apply_server' &&
        targetProj?.source === 'server' &&
        targetProj.connectionId
      ) {
        const connId = targetProj.connectionId;
        const dbName = targetProj.activeDatabase || req.databases[0]?.databaseName;
        const bundle = req.databases[0];
        let createdEntities = 0;
        let insertedRecords = 0;
        let savedScripts = 0;

        try {
          if (targetProj.mode === 'sql') {
            if (req.contentMode !== 'data_only') {
              for (const tbl of bundle.tables) {
                const exists = targetProj.tables.some(
                  (t) => t.name.toLowerCase() === tbl.name.toLowerCase(),
                );
                if (!exists && tbl.columns.length > 0) {
                  const res = await apiFetch('/api/db/schema/sql', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      connectionId: connId,
                      database: dbName,
                      payload: {
                        action: 'createTable',
                        tableName: tbl.name,
                        columns: tbl.columns.map((c) => ({
                          name: c.name,
                          type: c.type,
                          length: c.length,
                          primaryKey: c.primaryKey,
                          unique: c.unique,
                          nullable: c.nullable,
                          references: c.references,
                        })),
                      },
                    }),
                  });
                  const data = await res.json();
                  if (!res.ok || data.error) {
                    throw new Error(data.error || `Gagal membuat tabel "${tbl.name}" di server.`);
                  }
                  createdEntities++;
                }
              }

              for (const scr of bundle.scripts) {
                const res = await apiFetch('/api/db/scripts', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    connectionId: connId,
                    database: dbName,
                    payload: { action: 'saveScript', script: scr, executeOnServer: true },
                  }),
                });
                const data = await res.json();
                if (!res.ok || data.error) {
                  throw new Error(data.error || `Gagal menyimpan skrip "${scr.name}" di server.`);
                }
                savedScripts++;
              }
            }

            if (req.contentMode !== 'schema_only') {
              for (const tbl of bundle.tables) {
                for (const row of tbl.rows) {
                  const res = await apiFetch('/api/db/schema/sql', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      connectionId: connId,
                      database: dbName,
                      payload: { action: 'insertRow', tableName: tbl.name, row },
                    }),
                  });
                  const data = await res.json();
                  if (!res.ok || data.error) {
                    throw new Error(
                      data.error || `Gagal menyisipkan baris ke "${tbl.name}" di server.`,
                    );
                  }
                  insertedRecords++;
                }
              }
            }
          } else {
            if (req.contentMode !== 'data_only') {
              for (const col of bundle.collections) {
                const exists = targetProj.collections.some(
                  (c) => c.name.toLowerCase() === col.name.toLowerCase(),
                );
                if (!exists) {
                  const res = await apiFetch('/api/db/schema/nosql', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      connectionId: connId,
                      database: dbName,
                      payload: {
                        action: 'createCollection',
                        collectionName: col.name,
                        fields: col.fieldSchema || [],
                        initialDocument:
                          req.contentMode === 'all' ? col.documents[0] : undefined,
                      },
                    }),
                  });
                  const data = await res.json();
                  if (!res.ok || data.error) {
                    throw new Error(
                      data.error || `Gagal membuat koleksi "${col.name}" di server.`,
                    );
                  }
                  createdEntities++;
                }
              }

              for (const scr of bundle.scripts) {
                const res = await apiFetch('/api/db/scripts', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    connectionId: connId,
                    database: dbName,
                    payload: { action: 'saveScript', script: scr, executeOnServer: true },
                  }),
                });
                const data = await res.json();
                if (!res.ok || data.error) {
                  throw new Error(
                    data.error || `Gagal menyimpan skrip "${scr.name}" di server.`,
                  );
                }
                savedScripts++;
              }
            }

            if (req.contentMode !== 'schema_only') {
              for (const col of bundle.collections) {
                const exists = targetProj.collections.some(
                  (c) => c.name.toLowerCase() === col.name.toLowerCase(),
                );
                const startIdx = !exists && req.contentMode === 'all' ? 1 : 0;
                for (let i = startIdx; i < col.documents.length; i++) {
                  const res = await apiFetch('/api/db/schema/nosql', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      connectionId: connId,
                      database: dbName,
                      payload: {
                        action: 'insertDocument',
                        collectionName: col.name,
                        document: col.documents[i],
                      },
                    }),
                  });
                  const data = await res.json();
                  if (!res.ok || data.error) {
                    throw new Error(
                      data.error || `Gagal menambah dokumen ke "${col.name}" di server.`,
                    );
                  }
                  insertedRecords++;
                }
              }
            }
          }

          await refreshConnectionSchema(connId, true, dbName);
          return {
            ok: true,
            message: `Impor ke server selesai (+${createdEntities} entitas, +${insertedRecords} rekod, +${savedScripts} skrip).`,
          };
        } catch (err) {
          await refreshConnectionSchema(connId, false, dbName);
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Gagal menerapkan impor ke server.',
          };
        }
      }

      // 2. Merge into target local sandbox database
      if (
        req.destination === 'merge_active' &&
        req.importScope !== 'multi_databases' &&
        targetProj &&
        targetProj.source === 'local'
      ) {
        const bundle = req.databases[0];
        const nextMode = req.modeHint || targetProj.mode;

        let nextTables = [...targetProj.tables];
        if (bundle.tables.length > 0) {
          for (const impTbl of bundle.tables) {
            const existingIdx = nextTables.findIndex(
              (t) => t.name.toLowerCase() === impTbl.name.toLowerCase(),
            );
            if (req.contentMode === 'data_only') {
              if (existingIdx >= 0) {
                const existing = nextTables[existingIdx];
                const mergedRows = [...existing.rows, ...impTbl.rows];
                nextTables[existingIdx] = {
                  ...existing,
                  rows: mergedRows,
                  rowCount: mergedRows.length,
                };
              } else {
                nextTables.push(impTbl);
              }
            } else if (req.contentMode === 'schema_only') {
              if (existingIdx >= 0) {
                const existing = nextTables[existingIdx];
                nextTables[existingIdx] = {
                  ...existing,
                  columns: impTbl.columns,
                };
              } else {
                nextTables.push({ ...impTbl, rows: [], rowCount: 0 });
              }
            } else {
              if (existingIdx >= 0) nextTables[existingIdx] = impTbl;
              else nextTables.push(impTbl);
            }
          }
        }

        let nextCols = [...targetProj.collections];
        if (bundle.collections.length > 0) {
          for (const impCol of bundle.collections) {
            const existingIdx = nextCols.findIndex(
              (c) => c.name.toLowerCase() === impCol.name.toLowerCase(),
            );
            if (req.contentMode === 'data_only') {
              if (existingIdx >= 0) {
                const existing = nextCols[existingIdx];
                const mergedDocs = [...existing.documents, ...impCol.documents];
                nextCols[existingIdx] = {
                  ...existing,
                  documents: mergedDocs,
                  documentCount: mergedDocs.length,
                };
              } else {
                nextCols.push(impCol);
              }
            } else if (req.contentMode === 'schema_only') {
              if (existingIdx >= 0) {
                const existing = nextCols[existingIdx];
                nextCols[existingIdx] = {
                  ...existing,
                  fieldSchema: impCol.fieldSchema || existing.fieldSchema,
                };
              } else {
                nextCols.push({ ...impCol, documents: [], documentCount: 0 });
              }
            } else {
              if (existingIdx >= 0) nextCols[existingIdx] = impCol;
              else nextCols.push(impCol);
            }
          }
        }

        let nextScripts = [...(targetProj.scripts || [])];
        if (req.contentMode !== 'data_only' && bundle.scripts.length > 0) {
          for (const scr of bundle.scripts) {
            const idx = nextScripts.findIndex(
              (s) => s.kind === scr.kind && s.name.toLowerCase() === scr.name.toLowerCase(),
            );
            if (idx >= 0) nextScripts[idx] = scr;
            else nextScripts.push(scr);
          }
        }

        const updated: DatabaseProject = {
          ...targetProj,
          mode: nextMode,
          tables: nextTables,
          collections: nextCols,
          scripts: nextScripts,
          relations: undefined,
        };

        setLocalProjects((prev) => prev.map((p) => (p.id === targetProj.id ? updated : p)));
        setActiveProjectId(updated.id);
        const firstImported =
          updated.mode === 'sql' ? bundle.tables[0]?.name : bundle.collections[0]?.name;
        if (firstImported) {
          const q =
            updated.mode === 'sql'
              ? `SELECT * FROM ${firstImported} LIMIT 50;`
              : JSON.stringify({ collection: firstImported, filter: {}, limit: 50 }, null, 2);
          setQueryText(q);
          setDisplayFormat(updated.mode === 'nosql' ? 'json' : 'table');
          void runQuery(q, updated);
        }

        const entityCount =
          nextMode === 'sql' ? bundle.tables.length : bundle.collections.length;
        const rowCount =
          nextMode === 'sql'
            ? bundle.tables.reduce((acc, t) => acc + t.rows.length, 0)
            : bundle.collections.reduce((acc, c) => acc + c.documents.length, 0);
        return {
          ok: true,
          message: `Berhasil digabung ke "${targetProj.name}" (${entityCount} entitas, ${rowCount} rekod, ${bundle.scripts.length} skrip).`,
        };
      }

      // 3. Create new local sandbox project(s) — works for 1 DB or Multi Database
      const now = Date.now();
      const createdProjects: DatabaseProject[] = req.databases.map((dbBundle, idx) => ({
        id: `proj-import-${now}-${idx}`,
        name: dbBundle.databaseName || `Dataset Impor ${idx + 1}`,
        description: `Impor ${req.format.toUpperCase()} (${req.contentMode})`,
        mode: req.modeHint,
        source: 'local',
        activeDatabase: dbBundle.databaseName,
        createdAt: new Date().toISOString(),
        tables: dbBundle.tables,
        collections: dbBundle.collections,
        scripts: dbBundle.scripts,
        starterQueries: [],
      }));

      setLocalProjects((prev) => [...prev, ...createdProjects]);
      const firstProj = createdProjects[0];
      if (firstProj) {
        setActiveProjectId(firstProj.id);
        const nextQ = getDefaultQueryForProject(firstProj);
        setQueryText(nextQ);
        setDisplayFormat(firstProj.mode === 'nosql' ? 'json' : 'table');
        if (nextQ) void runQuery(nextQ, firstProj);
        else setQueryResult(null);
      }

      return {
        ok: true,
        message: `${createdProjects.length} database lokal baru berhasil diimpor (${createdProjects.reduce((a, p) => a + (p.mode === 'sql' ? p.tables.length : p.collections.length), 0)} entitas, ${createdProjects.reduce((a, p) => a + (p.scripts?.length || 0), 0)} skrip).`,
      };
    },
    [activeProject, projects, refreshConnectionSchema, runQuery],
  );

  const handleDeleteDatabase = useCallback(
    async (item: TreeCheckedDatabaseItem): Promise<{ ok: boolean; message: string }> => {
      if (item.source === 'server' && item.connectionId) {
        try {
          const res = await apiFetch(
            `/api/db/database/${encodeURIComponent(item.connectionId)}/${encodeURIComponent(item.databaseName)}`,
            { method: 'DELETE' },
          );
          const data = await res.json();
          if (!res.ok || data.error) {
            return {
              ok: false,
              message: data.error || `Gagal menghapus database "${item.databaseName}".`,
            };
          }
          if (data.connection) {
            const updatedConn = data.connection as DbConnectionSummary;
            setServerConnections((prev) =>
              prev.map((c) => (c.id === item.connectionId ? updatedConn : c)),
            );
          }
          if (data.project) {
            const updatedProj = data.project as DatabaseProject;
            setServerProjects((prev) => {
              const exists = prev.some((p) => p.id === updatedProj.id);
              return exists
                ? prev.map((p) => (p.id === updatedProj.id ? updatedProj : p))
                : [updatedProj, ...prev];
            });
            if (activeProject?.connectionId === item.connectionId) {
              setActiveProjectId(updatedProj.id);
              const nextQ = getDefaultQueryForProject(updatedProj);
              setQueryText(nextQ);
              setDisplayFormat(updatedProj.mode === 'nosql' ? 'json' : 'table');
              if (nextQ) void runQuery(nextQ, updatedProj);
              else setQueryResult(null);
            }
          } else {
            const remainingServer = serverProjects.filter(
              (p) =>
                !(
                  p.connectionId === item.connectionId &&
                  (p.activeDatabase || p.name) === item.databaseName
                ),
            );
            setServerProjects(remainingServer);
            if (
              activeProject?.connectionId === item.connectionId &&
              (activeProject.activeDatabase || activeProject.name) === item.databaseName
            ) {
              const fallback = remainingServer[0] || localProjects[0];
              if (fallback) {
                setActiveProjectId(fallback.id);
                const nextQ = getDefaultQueryForProject(fallback);
                setQueryText(nextQ);
                setDisplayFormat(fallback.mode === 'nosql' ? 'json' : 'table');
                if (nextQ) void runQuery(nextQ, fallback);
                else setQueryResult(null);
              } else {
                setActiveProjectId('');
                setQueryText('');
                setQueryResult(null);
              }
            }
          }
          return {
            ok: true,
            message: data.message || `Database "${item.databaseName}" berhasil dihapus.`,
          };
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Koneksi server terputus.',
          };
        }
      }

      const target = localProjects.find((p) => p.id === item.projectId);
      if (!target) {
        return { ok: false, message: `Database lokal "${item.databaseName}" tidak ditemukan.` };
      }
      const remainingLocal = localProjects.filter((p) => p.id !== item.projectId);
      setLocalProjects(remainingLocal);
      if (activeProject?.id === item.projectId) {
        const fallback = serverProjects[0] || remainingLocal[0];
        if (fallback) {
          setActiveProjectId(fallback.id);
          const nextQ = getDefaultQueryForProject(fallback);
          setQueryText(nextQ);
          setDisplayFormat(fallback.mode === 'nosql' ? 'json' : 'table');
          if (nextQ) void runQuery(nextQ, fallback);
          else setQueryResult(null);
        } else {
          setActiveProjectId('');
          setQueryText('');
          setQueryResult(null);
        }
      }
      return { ok: true, message: `Database "${target.name}" berhasil dihapus.` };
    },
    [activeProject, localProjects, runQuery, serverProjects],
  );

  const handleBulkDeleteChecked = useCallback(
    async (
      dbs: TreeCheckedDatabaseItem[],
      entities: TreeCheckedEntityItem[],
    ): Promise<{ ok: boolean; message: string }> => {
      const dbKeys = new Set(dbs.map((d) => `${d.projectId}::${d.databaseName}`));
      const remainingEntities = entities.filter(
        (e) => !dbKeys.has(`${e.projectId}::${e.databaseName}`),
      );

      let successCount = 0;
      const errors: string[] = [];

      for (const ent of remainingEntities) {
        const res = await handleDeleteEntityFromTree(ent.entityName, ent.mode, ent.projectId);
        if (res.ok) successCount++;
        else errors.push(res.message);
      }

      for (const db of dbs) {
        const res = await handleDeleteDatabase(db);
        if (res.ok) successCount++;
        else errors.push(res.message);
      }

      if (errors.length > 0) {
        return {
          ok: successCount > 0,
          message: `${successCount} item dihapus, ${errors.length} gagal: ${errors[0]}`,
        };
      }
      return {
        ok: true,
        message: `${successCount} item terpilih berhasil dihapus.`,
      };
    },
    [handleDeleteDatabase, handleDeleteEntityFromTree],
  );

  const handleExportChecked = useCallback(
    (dbs: TreeCheckedDatabaseItem[], entities: TreeCheckedEntityItem[]) => {
      const toKey = (
        source: 'server' | 'local',
        projectId: string,
        databaseName: string,
        connectionId?: string,
      ) =>
        source === 'server' && connectionId
          ? `srv:${connectionId}::${databaseName}`
          : `loc:${projectId}`;

      const dbKeyList = Array.from(
        new Set(dbs.map((d) => toKey(d.source, d.projectId, d.databaseName, d.connectionId))),
      );
      const entityDbKeys = Array.from(
        new Set(entities.map((e) => toKey(e.source, e.projectId, e.databaseName, e.connectionId))),
      );
      const combinedDbKeys = Array.from(new Set([...dbKeyList, ...entityDbKeys]));

      if (dbs.length === 1 && entities.length === 0) {
        const db = dbs[0];
        const loaded = projects.find((p) => p.id === db.projectId);
        if (loaded && loaded.id !== activeProject?.id) {
          setActiveProjectId(loaded.id);
        }
        setImportExportPreset({
          seq: Date.now(),
          tab: 'export',
          exportScope: 'single_database',
          exportFormat: db.mode === 'nosql' ? 'json' : 'sql',
          selectedSingleDbKey: dbKeyList[0],
        });
      } else if (
        dbs.length > 1 ||
        (dbs.length >= 1 && entityDbKeys.some((k) => !dbKeyList.includes(k))) ||
        entityDbKeys.length > 1
      ) {
        const allNoSql =
          (dbs.length > 0 || entities.length > 0) &&
          dbs.every((d) => d.mode === 'nosql') &&
          entities.every((e) => e.mode === 'nosql');
        setImportExportPreset({
          seq: Date.now(),
          tab: 'export',
          exportScope: 'multi_databases',
          exportFormat: allNoSql ? 'json' : 'sql',
          selectedMultiDbKeys: combinedDbKeys,
        });
      } else if (entities.length === 1) {
        const ent = entities[0];
        const loaded = projects.find((p) => p.id === ent.projectId);
        if (loaded && loaded.id !== activeProject?.id) {
          setActiveProjectId(loaded.id);
        }
        setImportExportPreset({
          seq: Date.now(),
          tab: 'export',
          exportScope: 'single_entity',
          exportFormat: ent.mode === 'nosql' ? 'json' : 'sql',
          selectedSingleEntity: ent.entityName,
          selectedEntities: [ent.entityName],
        });
      } else if (entities.length > 1) {
        const first = entities[0];
        const loaded = projects.find((p) => p.id === first.projectId);
        if (loaded && loaded.id !== activeProject?.id) {
          setActiveProjectId(loaded.id);
        }
        setImportExportPreset({
          seq: Date.now(),
          tab: 'export',
          exportScope: 'multi_entities',
          exportFormat: entities.every((e) => e.mode === 'nosql') ? 'json' : 'sql',
          selectedEntities: entities.map((e) => e.entityName),
          selectedSingleEntity: first.entityName,
        });
      }

      setImportExportOpen(true);
    },
    [activeProject, projects],
  );

  const handleOpenImportForTarget = useCallback(
    (target: TreeImportTarget) => {
      if (target.source === 'server' && target.connectionId) {
        const loaded = projects.find(
          (p) =>
            p.connectionId === target.connectionId &&
            (!target.databaseName || p.activeDatabase === target.databaseName),
        );
        if (!loaded) {
          void refreshConnectionSchema(target.connectionId, true, target.databaseName);
        } else if (loaded.id !== activeProject?.id) {
          setActiveProjectId(loaded.id);
        }
      } else {
        const loaded = projects.find((p) => p.id === target.projectId);
        if (loaded && loaded.id !== activeProject?.id) {
          setActiveProjectId(loaded.id);
        }
      }

      setImportExportPreset({
        seq: Date.now(),
        tab: 'import',
        importTarget: target,
      });
      setImportExportOpen(true);
    },
    [activeProject, projects, refreshConnectionSchema],
  );

  const handleApplyAiQuery = (suggestion: AiQuerySuggestion) => {
    if (!activeProject) return;
    const updatedProj: DatabaseProject =
      activeProject.source === 'local' && suggestion.mode !== activeProject.mode
        ? { ...activeProject, mode: suggestion.mode }
        : activeProject;
    if (activeProject.source === 'local' && suggestion.mode !== activeProject.mode) {
      setLocalProjects((prev) => prev.map((p) => (p.id === activeProject.id ? updatedProj : p)));
    }
    setQueryText(suggestion.query);
    setActiveTab('query');
    void runQuery(suggestion.query, updatedProj);
    if (suggestion.chartConfig) {
      setChartConfig((prev) => ({
        ...prev,
        ...suggestion.chartConfig,
      }));
    }
  };

  const handleApplyAiProject = (proposal: AiProjectProposal) => {
    const newProj: DatabaseProject = {
      id: `proj-ai-${Date.now()}`,
      name: proposal.name,
      description: proposal.description,
      mode: proposal.mode,
      source: 'local',
      createdAt: new Date().toISOString(),
      tables: proposal.tables,
      collections: proposal.collections,
      scripts: proposal.scripts || [],
      starterQueries: proposal.starterQueries,
    };
    setLocalProjects((prev) => [...prev, newProj]);
    setActiveProjectId(newProj.id);
    const nextQ = getDefaultQueryForProject(newProj);
    setQueryText(nextQ);
    setDisplayFormat(newProj.mode === 'nosql' ? 'json' : 'table');
    setActiveTab('query');
    if (nextQ) {
      void runQuery(nextQ, newProj);
    } else {
      setQueryResult(null);
    }
  };

  const handleExecuteSchemaScript = async (
    script: string,
  ): Promise<{ ok: boolean; message: string }> => {
    const res = await runQuery(script);
    if (res.error) {
      return { ok: false, message: res.error };
    }
    return {
      ok: true,
      message: res.message || 'Skrip berhasil dijalankan pada database aktif.',
    };
  };

  const handleMutateSqlSchema = useCallback(
    async (payload: SqlSchemaMutationPayload): Promise<{ ok: boolean; message: string }> => {
      if (!activeProject) {
        return { ok: false, message: 'Buat atau hubungkan database terlebih dahulu.' };
      }
      if (activeProject.source === 'server' && activeProject.connectionId) {
        try {
          const res = await apiFetch('/api/db/schema/sql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              connectionId: activeProject.connectionId,
              database: activeProject.activeDatabase,
              payload,
            }),
          });
          const data = await res.json();
          if (!res.ok || data.error) {
            return { ok: false, message: data.error || 'Gagal memperbarui skema SQL di server.' };
          }
          if (data.project) {
            const updatedProj = data.project as DatabaseProject;
            setServerProjects((prev) =>
              prev.map((p) => (p.id === updatedProj.id ? updatedProj : p)),
            );
            if (
              payload.action === 'insertRow' ||
              payload.action === 'updateRow' ||
              payload.action === 'deleteRow'
            ) {
              void runQuery(queryText, updatedProj);
            }
          }
          return { ok: true, message: data.message || 'Skema SQL server berhasil diperbarui.' };
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Koneksi server terputus.',
          };
        }
      }

      try {
        const { project: updatedProj, message } = mutateLocalSqlProject(activeProject, payload);
        setLocalProjects((prev) =>
          prev.map((p) => (p.id === activeProject.id ? updatedProj : p)),
        );
        if (
          payload.action === 'insertRow' ||
          payload.action === 'updateRow' ||
          payload.action === 'deleteRow'
        ) {
          void runQuery(queryText, updatedProj);
        }
        return { ok: true, message };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : 'Gagal memperbarui tabel lokal.',
        };
      }
    },
    [activeProject, queryText, runQuery],
  );

  const handleMutateNoSqlSchema = useCallback(
    async (payload: NoSqlSchemaMutationPayload): Promise<{ ok: boolean; message: string }> => {
      if (!activeProject) {
        return { ok: false, message: 'Buat atau hubungkan database terlebih dahulu.' };
      }
      if (activeProject.source === 'server' && activeProject.connectionId) {
        try {
          const res = await apiFetch('/api/db/schema/nosql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              connectionId: activeProject.connectionId,
              database: activeProject.activeDatabase,
              payload,
            }),
          });
          const data = await res.json();
          if (!res.ok || data.error) {
            return {
              ok: false,
              message: data.error || 'Gagal memperbarui koleksi NoSQL di server.',
            };
          }
          if (data.project) {
            const updatedProj = data.project as DatabaseProject;
            setServerProjects((prev) =>
              prev.map((p) => (p.id === updatedProj.id ? updatedProj : p)),
            );
            if (
              payload.action === 'insertDocument' ||
              payload.action === 'updateDocument' ||
              payload.action === 'deleteDocument'
            ) {
              void runQuery(queryText, updatedProj);
            }
          }
          return { ok: true, message: data.message || 'Koleksi NoSQL server berhasil diperbarui.' };
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Koneksi server terputus.',
          };
        }
      }

      try {
        const { project: updatedProj, message } = mutateLocalNoSqlProject(activeProject, payload);
        setLocalProjects((prev) =>
          prev.map((p) => (p.id === activeProject.id ? updatedProj : p)),
        );
        if (
          payload.action === 'insertDocument' ||
          payload.action === 'updateDocument' ||
          payload.action === 'deleteDocument'
        ) {
          void runQuery(queryText, updatedProj);
        }
        return { ok: true, message };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : 'Gagal memperbarui koleksi lokal.',
        };
      }
    },
    [activeProject, queryText, runQuery],
  );

  const handleMutateScript = useCallback(
    async (payload: ScriptMutationPayload): Promise<{ ok: boolean; message: string }> => {
      if (!activeProject) {
        return { ok: false, message: 'Buat atau hubungkan database terlebih dahulu.' };
      }
      if (activeProject.source === 'server' && activeProject.connectionId) {
        try {
          const res = await apiFetch('/api/db/scripts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              connectionId: activeProject.connectionId,
              database: activeProject.activeDatabase,
              payload,
            }),
          });
          const data = await res.json();
          if (!res.ok || data.error) {
            return {
              ok: false,
              message: data.error || 'Gagal memperbarui skrip objek di server.',
            };
          }
          if (data.project) {
            const updatedProj = data.project as DatabaseProject;
            setServerProjects((prev) =>
              prev.map((p) => (p.id === updatedProj.id ? updatedProj : p)),
            );
          }
          return { ok: true, message: data.message || 'Skrip objek server berhasil diperbarui.' };
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Koneksi server terputus.',
          };
        }
      }

      try {
        const { project: updatedProj, message } = mutateLocalScripts(activeProject, payload);
        setLocalProjects((prev) =>
          prev.map((p) => (p.id === activeProject.id ? updatedProj : p)),
        );
        return { ok: true, message };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : 'Gagal menyimpan skrip objek lokal.',
        };
      }
    },
    [activeProject],
  );

  const markSetupDone = () => {
    try {
      localStorage.setItem(STORAGE_SETUP_DONE_KEY, 'true');
    } catch {
      // ignore
    }
    setSetupWizardOpen(false);
  };

  return (
    <div
      className="h-screen w-screen overflow-hidden flex flex-col relative"
      style={{
        color: 'var(--text-primary)',
      }}
    >
      <InteractiveThemeLayer theme={theme} />
      <div
        className="flex-1 min-h-0 flex flex-col relative z-10"
        style={{
          backgroundColor: 'var(--surface-canvas)',
        }}
      >
      <TopBar
        language={language}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        activeProjectName={activeProject?.name || 'Belum ada koneksi'}
        activeDatabase={activeProject?.activeDatabase}
        activeMode={activeProject?.mode || 'sql'}
        isLiveServer={activeProject?.source === 'server'}
        onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
        onOpenDbConnectionModal={() => setDbConnModalOpen(true)}
        onOpenAiCoBuilder={() => setAiModalOpen(true)}
      />

      <MobileTabStrip
        language={language}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <SchemaSidebar
          language={language}
          projects={projects}
          serverConnections={serverConnections}
          activeProject={activeProject}
          onSelectProject={handleSelectProject}
          onSelectConnection={(connectionId) => {
            void handleSelectConnection(connectionId);
          }}
          onSelectDatabase={(dbName, connectionId) => {
            void handleSelectDatabase(dbName, connectionId);
          }}
          onSwitchMode={handleSwitchMode}
          onCreateNewProject={handleCreateNewProject}
          onDeleteProject={handleDeleteProject}
          onQuickInspectEntity={handleQuickInspectEntity}
          onOpenDbConnectionModal={() => setDbConnModalOpen(true)}
          onRefreshLiveSchema={() => {
            void handleRefreshLiveSchema();
          }}
          onOpenScriptsView={(projectId) => {
            if (projectId && projectId !== activeProject?.id) {
              handleSelectProject(projectId);
            }
            setSchemaSubView('scripts');
            setActiveTab('schema');
          }}
          onOpenImportForTarget={handleOpenImportForTarget}
          onOpenSetupWizard={() => setSetupWizardOpen(true)}
          onCreateEntity={(projectId) => {
            if (projectId && projectId !== activeProject?.id) {
              handleSelectProject(projectId);
            }
            setSchemaSubView('erd');
            setActiveTab('schema');
            setPendingEntityAction({ seq: Date.now(), mode: 'create' });
          }}
          onEditEntity={(entityName, projectId) => {
            if (projectId && projectId !== activeProject?.id) {
              handleSelectProject(projectId);
            }
            setSchemaSubView('erd');
            setActiveTab('schema');
            setPendingEntityAction({ seq: Date.now(), mode: 'edit', entityName });
          }}
          onDeleteEntity={handleDeleteEntityFromTree}
          onDeleteDatabase={handleDeleteDatabase}
          onExportChecked={handleExportChecked}
          onBulkDeleteChecked={handleBulkDeleteChecked}
          theme={theme}
          mobileOpen={mobileSidebarOpen}
          onCloseMobile={() => setMobileSidebarOpen(false)}
        />

        <main className="flex-1 min-w-0 h-full overflow-hidden">
          {!activeProject ? (
            <div className="h-full overflow-y-auto flex items-center justify-center p-6">
              <div
                className="max-w-xl w-full rounded-2xl border p-6 sm:p-8 space-y-6"
                style={{
                  backgroundColor: 'var(--surface-panel)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <div className="space-y-2">
                  <div
                    className="inline-flex items-center gap-2 text-xs font-semibold"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    <Database className="w-4 h-4" />
                    <span>Siap Terhubung ke Data Asli</span>
                  </div>
                  <h1 className="text-xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
                    Mulai Jelajahi Database Anda
                  </h1>
                  <p className="text-xs sm:text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    Workspace ini bersih tanpa data dummy. Hubungkan ke server SQL/NoSQL Anda, impor file SQL/CSV/JSON, atau rancang skema baru bersama AI.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setDbConnModalOpen(true)}
                    className="flex items-start gap-3 p-4 rounded-xl border text-left transition-colors hover:opacity-90 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      borderColor: 'var(--accent-primary)',
                    }}
                  >
                    <Server className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--accent-primary)' }} />
                    <div className="space-y-0.5">
                      <div className="text-xs font-bold" style={{ color: 'var(--accent-text)' }}>
                        Hubungkan Server DB
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        PostgreSQL, MySQL, MongoDB, Redis, ClickHouse, atau SQLite.
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setImportExportPreset(null);
                      setImportExportOpen(true);
                    }}
                    className="flex items-start gap-3 p-4 rounded-xl border text-left transition-colors hover:bg-slate-500/5 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <Upload className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--accent-primary)' }} />
                    <div className="space-y-0.5">
                      <div className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                        Impor SQL / CSV / JSON
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        Muat skrip skema SQL atau file data lokal secara langsung.
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      handleCreateNewProject('Skema SQL Baru', 'sql');
                      setActiveTab('schema');
                    }}
                    className="flex items-start gap-3 p-4 rounded-xl border text-left transition-colors hover:bg-slate-500/5 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <FolderPlus className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--accent-primary)' }} />
                    <div className="space-y-0.5">
                      <div className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                        Buat Proyek Kosong
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        Mulai merancang tabel SQL atau koleksi NoSQL di ERD &amp; DBML.
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAiModalOpen(true)}
                    className="flex items-start gap-3 p-4 rounded-xl border text-left transition-colors hover:bg-slate-500/5 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <Sparkles className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--accent-primary)' }} />
                    <div className="space-y-0.5">
                      <div className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                        Rancang via AI Co-Builder
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        Susun struktur skema, relasi, dan skrip DB secara kolaboratif.
                      </div>
                    </div>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {activeTab === 'query' && (
                <QueryWorkspace
                  project={activeProject}
                  queryText={queryText}
                  onChangeQueryText={setQueryText}
                  onRunQuery={(q) => {
                    void runQuery(q);
                  }}
                  result={queryResult}
                  displayFormat={displayFormat}
                  onChangeDisplayFormat={setDisplayFormat}
                  onGoToVisualize={() => setActiveTab('visualize')}
                  onMutateSqlSchema={handleMutateSqlSchema}
                  onMutateNoSqlSchema={handleMutateNoSqlSchema}
                  isDark={theme.mode === 'dark'}
                />
              )}

              {activeTab === 'visualize' && (
                <DataVisualizer
                  result={queryResult}
                  chartConfig={chartConfig}
                  onChangeChartConfig={setChartConfig}
                />
              )}

              {activeTab === 'schema' && (
                <SchemaDiagram
                  project={activeProject}
                  subView={schemaSubView}
                  onChangeSubView={setSchemaSubView}
                  onInspectEntity={handleQuickInspectEntity}
                  onLoadQueryInEditor={(q) => {
                    setQueryText(q);
                    setActiveTab('query');
                  }}
                  onExecuteScript={handleExecuteSchemaScript}
                  onMutateSqlSchema={handleMutateSqlSchema}
                  onMutateNoSqlSchema={handleMutateNoSqlSchema}
                  onMutateScript={handleMutateScript}
                  aiConfig={aiConfig}
                  pendingEntityAction={pendingEntityAction}
                />
              )}
            </>
          )}
        </main>
      </div>

      <SetupConfigWizard
        isOpen={setupWizardOpen}
        onClose={markSetupDone}
        language={language}
        theme={theme}
        aiConfig={aiConfig}
        onApplyConfig={(nextLang, nextTheme, nextAi) => {
          setLanguage(nextLang);
          setTheme(nextTheme);
          setAiConfig(nextAi);
          markSetupDone();
        }}
      />

      <DbConnectionModal
        isOpen={dbConnModalOpen}
        onClose={() => setDbConnModalOpen(false)}
        language={language}
        connections={serverConnections}
        activeConnectionId={activeProject?.connectionId}
        onConnected={handleConnected}
        onSelectConnection={(id) => {
          void handleSelectConnection(id);
        }}
        onDeleteConnection={(id) => {
          void handleDeleteConnection(id);
        }}
        onOpenImportModal={() => {
          setImportExportPreset(null);
          setImportExportOpen(true);
        }}
      />

      <ImportExportModal
        isOpen={importExportOpen}
        onClose={() => setImportExportOpen(false)}
        project={activeProject || EMPTY_WORKSPACE_FALLBACK}
        allProjects={projects}
        serverConnections={serverConnections}
        lastResult={queryResult}
        preset={importExportPreset}
        onFetchDatabaseSnapshot={fetchDatabaseSnapshot}
        onApplyImport={handleApplyImport}
      />

      <AiCoBuilderModal
        isOpen={aiModalOpen}
        onClose={() => setAiModalOpen(false)}
        activeProject={activeProject || EMPTY_WORKSPACE_FALLBACK}
        aiConfig={aiConfig}
        onApplyQuery={handleApplyAiQuery}
        onApplyProject={handleApplyAiProject}
      />
      </div>
    </div>
  );
}

export default App;
