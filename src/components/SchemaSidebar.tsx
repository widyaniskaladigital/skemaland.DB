import React, { useEffect, useMemo, useState } from 'react';
import {
  Braces,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Database,
  Download,
  FileCode2,
  FolderPlus,
  HardDrive,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppLanguage,
  DatabaseMode,
  DatabaseProject,
  DbConnectionSummary,
  ThemeConfig,
} from '../types/db';
import { t } from '../utils/i18n';
import { buildConnectionTree, deriveFallbackDatabaseName } from '../utils/schemaTree';

export interface TreeCheckedDatabaseItem {
  key: string;
  projectId: string;
  connectionId?: string;
  databaseName: string;
  mode: DatabaseMode;
  source: 'server' | 'local';
}

export interface TreeCheckedEntityItem {
  key: string;
  projectId: string;
  connectionId?: string;
  databaseName: string;
  entityName: string;
  mode: DatabaseMode;
  source: 'server' | 'local';
}

export interface TreeImportTarget {
  projectId: string;
  connectionId?: string;
  label: string;
  mode: DatabaseMode;
  source: 'server' | 'local';
  databaseName?: string;
}

interface SchemaSidebarProps {
  language: AppLanguage;
  projects: DatabaseProject[];
  serverConnections: DbConnectionSummary[];
  activeProject: DatabaseProject | null;
  onSelectProject: (id: string) => void;
  onSelectConnection: (connectionId: string) => void;
  onSelectDatabase: (dbName: string, connectionId?: string) => void;
  onSwitchMode: (mode: DatabaseMode) => void;
  onCreateNewProject: (name: string, mode: DatabaseMode) => void;
  onDeleteProject: (id: string) => void;
  onQuickInspectEntity: (entityName: string, projectId?: string) => void;
  onOpenDbConnectionModal: () => void;
  onRefreshLiveSchema: () => void;
  onOpenScriptsView: (projectId?: string) => void;
  onOpenImportForTarget?: (target: TreeImportTarget) => void;
  onOpenSetupWizard: () => void;
  onCreateEntity?: (projectId?: string) => void;
  onEditEntity?: (entityName: string, projectId?: string) => void;
  onDeleteEntity?: (
    entityName: string,
    mode: DatabaseMode,
    projectId?: string,
  ) => Promise<{ ok: boolean; message: string }>;
  onDeleteDatabase?: (
    item: TreeCheckedDatabaseItem,
  ) => Promise<{ ok: boolean; message: string }>;
  onExportChecked?: (
    databases: TreeCheckedDatabaseItem[],
    entities: TreeCheckedEntityItem[],
  ) => void;
  onBulkDeleteChecked?: (
    databases: TreeCheckedDatabaseItem[],
    entities: TreeCheckedEntityItem[],
  ) => Promise<{ ok: boolean; message: string }>;
  theme: ThemeConfig;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export const SchemaSidebar: React.FC<SchemaSidebarProps> = ({
  language,
  projects,
  serverConnections,
  activeProject,
  onSelectProject,
  onSelectConnection,
  onSelectDatabase,
  onSwitchMode,
  onCreateNewProject,
  onDeleteProject,
  onQuickInspectEntity,
  onOpenDbConnectionModal,
  onRefreshLiveSchema,
  onOpenScriptsView,
  onOpenImportForTarget,
  onOpenSetupWizard,
  onCreateEntity,
  onEditEntity,
  onDeleteEntity,
  onDeleteDatabase,
  onExportChecked,
  onBulkDeleteChecked,
  theme,
  mobileOpen,
  onCloseMobile,
}) => {
  const [expandedConnections, setExpandedConnections] = useState<Record<string, boolean>>({});
  const [expandedDatabases, setExpandedDatabases] = useState<Record<string, boolean>>({});
  const [expandedEntities, setExpandedEntities] = useState<Record<string, boolean>>({});
  const [confirmDeleteEntityKey, setConfirmDeleteEntityKey] = useState<string | null>(null);
  const [deletingEntityKey, setDeletingEntityKey] = useState<string | null>(null);
  const [confirmDeleteDbKey, setConfirmDeleteDbKey] = useState<string | null>(null);
  const [deletingDbKey, setDeletingDbKey] = useState<string | null>(null);
  const [checklistEnabled, setChecklistEnabled] = useState(false);
  const [checkedDbMap, setCheckedDbMap] = useState<Record<string, TreeCheckedDatabaseItem>>({});
  const [checkedEntityMap, setCheckedEntityMap] = useState<Record<string, TreeCheckedEntityItem>>({});
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [treeFeedback, setTreeFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [showNewForm, setShowNewForm] = useState(false);
  const [newProjName, setNewProjName] = useState('');
  const [newProjMode, setNewProjMode] = useState<DatabaseMode>('sql');

  const checkedDatabases = useMemo(() => Object.values(checkedDbMap), [checkedDbMap]);
  const checkedEntities = useMemo(() => Object.values(checkedEntityMap), [checkedEntityMap]);
  const totalChecked = checkedDatabases.length + checkedEntities.length;

  const treeNodes = useMemo(
    () => buildConnectionTree(projects, serverConnections, activeProject?.id || ''),
    [projects, serverConnections, activeProject?.id],
  );

  // Keep the active connection and its active database expanded whenever user switches context
  useEffect(() => {
    if (!activeProject) return;
    const activeDbName =
      activeProject.activeDatabase ||
      activeProject.databases?.[0] ||
      deriveFallbackDatabaseName(activeProject);

    setExpandedConnections((prev) =>
      prev[activeProject.id] ? prev : { ...prev, [activeProject.id]: true },
    );
    const dbKey = `${activeProject.id}::${activeDbName}`;
    setExpandedDatabases((prev) => (prev[dbKey] ? prev : { ...prev, [dbKey]: true }));
  }, [activeProject]);

  const toggleConnectionExpand = (connNodeId: string) => {
    setExpandedConnections((prev) => ({ ...prev, [connNodeId]: !prev[connNodeId] }));
  };

  const toggleDatabaseExpand = (dbKey: string) => {
    setExpandedDatabases((prev) => ({ ...prev, [dbKey]: !prev[dbKey] }));
  };

  const toggleEntityExpand = (entityKey: string) => {
    setExpandedEntities((prev) => ({ ...prev, [entityKey]: !prev[entityKey] }));
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjName.trim()) return;
    onCreateNewProject(newProjName.trim(), newProjMode);
    setNewProjName('');
    setShowNewForm(false);
  };

  const isLiveServer = activeProject?.source === 'server';

  const sidebarContent = (
    <div
      className="flex flex-col h-full w-[272px] shrink-0 border-r select-none"
      style={{
        backgroundColor: 'var(--surface-panel)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      {/* Top Connection Bar & Explorer Actions */}
      <div
        className="p-3 border-b space-y-2.5"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <button
          type="button"
          onClick={() => {
            onOpenDbConnectionModal();
            onCloseMobile();
          }}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors hover:opacity-90 cursor-pointer"
          style={{
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'var(--accent-primary)',
            color: 'var(--accent-text)',
          }}
        >
          <span className="flex items-center gap-2 truncate">
            <Server className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{t(language, 'serverConnections')}</span>
          </span>
          <span className="text-[11px] font-mono-tabular shrink-0">
            {serverConnections.length} {t(language, 'activeCount')}
          </span>
        </button>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span
            className="text-xs font-semibold tracking-tight truncate"
            style={{ color: 'var(--text-secondary)' }}
          >
            {t(language, 'projectsHeader')}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            {isLiveServer && (
              <button
                type="button"
                onClick={onRefreshLiveSchema}
                aria-label="Segarkan skema dari server"
                title="Segarkan Skema Live"
                className="p-1.5 rounded-md transition-colors hover:bg-slate-500/10 cursor-pointer"
                style={{ color: 'var(--accent-primary)' }}
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowNewForm((v) => !v)}
              aria-label="Buat proyek database baru"
              title="Proyek Lokal Baru"
              className="p-1.5 rounded-md transition-colors hover:bg-slate-500/10 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <FolderPlus className="w-4 h-4" />
            </button>
            {activeProject && !isLiveServer && (
              <button
                type="button"
                onClick={() => onDeleteProject(activeProject.id)}
                aria-label={`Hapus proyek ${activeProject.name}`}
                title="Hapus proyek ini"
                className="p-1.5 rounded-md transition-colors hover:text-red-600 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Tutup sidebar"
              className="lg:hidden p-1.5 rounded-md cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {showNewForm && (
          <form
            onSubmit={handleCreate}
            className="p-2.5 rounded-lg border space-y-2"
            style={{
              backgroundColor: 'var(--surface-subtle)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <input
              type="text"
              value={newProjName}
              onChange={(e) => setNewProjName(e.target.value)}
              placeholder="Nama proyek baru..."
              aria-label="Nama proyek baru"
              className="w-full px-2.5 py-1.5 text-xs rounded-md border outline-none"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            />
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setNewProjMode('sql')}
                className="flex-1 py-1 text-xs font-medium rounded-md border cursor-pointer"
                style={{
                  backgroundColor:
                    newProjMode === 'sql' ? 'var(--accent-primary)' : 'var(--surface-panel)',
                  color: newProjMode === 'sql' ? '#ffffff' : 'var(--text-secondary)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                SQL
              </button>
              <button
                type="button"
                onClick={() => setNewProjMode('nosql')}
                className="flex-1 py-1 text-xs font-medium rounded-md border cursor-pointer"
                style={{
                  backgroundColor:
                    newProjMode === 'nosql' ? 'var(--accent-primary)' : 'var(--surface-panel)',
                  color: newProjMode === 'nosql' ? '#ffffff' : 'var(--text-secondary)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                NoSQL
              </button>
            </div>
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setShowNewForm(false)}
                className="px-2.5 py-1 text-xs rounded-md cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-2.5 py-1 text-xs font-medium text-white rounded-md cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              >
                Buat
              </button>
            </div>
          </form>
        )}

        {/* Active Local Project SQL / NoSQL Interactive Mode Toggle */}
        {activeProject && !isLiveServer && (
          <div
            className="flex items-center gap-1 p-1 rounded-lg border"
            style={{
              backgroundColor: 'var(--surface-subtle)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <button
              type="button"
              onClick={() => onSwitchMode('sql')}
              className="flex-1 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer"
              style={{
                backgroundColor:
                  activeProject.mode === 'sql' ? 'var(--surface-panel)' : 'transparent',
                color:
                  activeProject.mode === 'sql' ? 'var(--accent-primary)' : 'var(--text-muted)',
              }}
            >
              {t(language, 'modeSql')}
            </button>
            <button
              type="button"
              onClick={() => onSwitchMode('nosql')}
              className="flex-1 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer"
              style={{
                backgroundColor:
                  activeProject.mode === 'nosql' ? 'var(--surface-panel)' : 'transparent',
                color:
                  activeProject.mode === 'nosql' ? 'var(--accent-primary)' : 'var(--text-muted)',
              }}
            >
              {t(language, 'modeNoSql')}
            </button>
          </div>
        )}
      </div>

      {/* Unified Hierarchical Treeview: Connection (SQL/NoSQL) -> Databases -> Tables/Collections -> Fields */}
      <div
        role="tree"
        aria-label={t(language, 'projectsHeader')}
        className="flex-1 overflow-y-auto px-2 py-2.5 space-y-1"
      >
        {checklistEnabled && totalChecked > 0 && (
          <div
            className="mx-1 mb-2 p-2 rounded-lg border space-y-1.5"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-primary)',
            }}
          >
            <div className="flex items-center justify-between gap-1 text-[11px]">
              <span className="font-semibold truncate" style={{ color: 'var(--accent-text)' }}>
                {totalChecked} item terpilih
              </span>
              <button
                type="button"
                onClick={() => {
                  setCheckedDbMap({});
                  setCheckedEntityMap({});
                  setConfirmBulkDelete(false);
                }}
                className="text-[10px] underline cursor-pointer shrink-0"
                style={{ color: 'var(--text-secondary)' }}
              >
                Reset
              </button>
            </div>

            {!confirmBulkDelete ? (
              <div className="flex items-center gap-1.5">
                {onExportChecked && (
                  <button
                    type="button"
                    onClick={() => {
                      onExportChecked(checkedDatabases, checkedEntities);
                      onCloseMobile();
                    }}
                    className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded text-[11px] font-semibold text-white cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                  >
                    <Download className="w-3 h-3" />
                    <span>Ekspor</span>
                  </button>
                )}
                {onBulkDeleteChecked && (
                  <button
                    type="button"
                    onClick={() => setConfirmBulkDelete(true)}
                    className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded text-[11px] font-semibold bg-red-600 text-white hover:bg-red-700 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Hapus</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-1 text-[11px]">
                <span className="text-red-600 dark:text-red-400 font-semibold truncate">
                  Hapus {totalChecked} item?
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={bulkDeleting}
                    onClick={async () => {
                      if (!onBulkDeleteChecked) return;
                      setBulkDeleting(true);
                      const res = await onBulkDeleteChecked(checkedDatabases, checkedEntities);
                      setBulkDeleting(false);
                      setConfirmBulkDelete(false);
                      setCheckedDbMap({});
                      setCheckedEntityMap({});
                      setTreeFeedback(res);
                    }}
                    className="px-2 py-0.5 rounded bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                  >
                    {bulkDeleting ? '...' : 'Ya'}
                  </button>
                  <button
                    type="button"
                    disabled={bulkDeleting}
                    onClick={() => setConfirmBulkDelete(false)}
                    className="px-1.5 py-0.5 rounded border hover:bg-slate-500/10 cursor-pointer"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    Batal
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        {treeFeedback && (
          <div
            className="mx-1 mb-1.5 px-2.5 py-1.5 rounded-md border text-[11px] flex items-start justify-between gap-1.5"
            style={{
              backgroundColor: treeFeedback.ok ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)',
              borderColor: treeFeedback.ok ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)',
              color: treeFeedback.ok ? '#047857' : '#dc2626',
            }}
          >
            <span className="leading-snug">{treeFeedback.message}</span>
            <button
              type="button"
              onClick={() => setTreeFeedback(null)}
              aria-label="Tutup pesan"
              className="shrink-0 opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}
        {treeNodes.length === 0 ? (
          <div
            className="m-1 p-3 rounded-lg border text-xs space-y-2"
            style={{
              backgroundColor: 'var(--surface-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-muted)',
            }}
          >
            <p className="font-medium" style={{ color: 'var(--text-secondary)' }}>
              Belum ada koneksi atau database.
            </p>
            <p className="text-[11px] leading-relaxed">
              Hubungkan server database (SQL/NoSQL), impor file data, atau buat proyek skema baru.
            </p>
            <button
              type="button"
              onClick={() => setShowNewForm(true)}
              className="w-full py-1.5 px-2.5 rounded-md border text-[11px] font-semibold text-center cursor-pointer hover:opacity-85"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--accent-primary)',
              }}
            >
              + Buat Proyek Lokal
            </button>
          </div>
        ) : (
          treeNodes.map((connNode) => {
          const isConnExpanded = Boolean(expandedConnections[connNode.id]);
          const isLoadedInProjects = projects.some((p) => p.id === connNode.projectId);

          const handleActivateConnection = () => {
            setExpandedConnections((prev) => ({ ...prev, [connNode.id]: true }));
            if (isLoadedInProjects) {
              onSelectProject(connNode.projectId);
            } else if (connNode.connectionId) {
              onSelectConnection(connNode.connectionId);
            }
          };

          return (
            <div key={connNode.id} role="treeitem" aria-expanded={isConnExpanded} className="space-y-0.5">
              {/* Level 1: Connection / Host Parent Node */}
              <div
                className="flex items-center gap-1 rounded-lg px-1 py-1 transition-colors hover:bg-slate-500/10"
                style={{
                  backgroundColor: connNode.isActive ? 'var(--accent-soft)' : 'transparent',
                }}
              >
                <button
                  type="button"
                  onClick={() => toggleConnectionExpand(connNode.id)}
                  aria-label={`Toggle koneksi ${connNode.label}`}
                  className="p-1 rounded hover:bg-slate-500/10 cursor-pointer shrink-0"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {isConnExpanded ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleActivateConnection}
                  className="flex-1 flex items-center justify-between gap-1.5 min-w-0 py-0.5 text-left cursor-pointer"
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    {connNode.isLive ? (
                      <Server
                        className="w-3.5 h-3.5 shrink-0"
                        style={{
                          color: connNode.isActive
                            ? 'var(--accent-primary)'
                            : 'var(--text-secondary)',
                        }}
                      />
                    ) : (
                      <HardDrive
                        className="w-3.5 h-3.5 shrink-0"
                        style={{
                          color: connNode.isActive
                            ? 'var(--accent-primary)'
                            : 'var(--text-secondary)',
                        }}
                      />
                    )}
                    <span className="min-w-0">
                      <span
                        className="block text-xs font-semibold truncate"
                        style={{
                          color: connNode.isActive
                            ? 'var(--accent-text)'
                            : 'var(--text-primary)',
                        }}
                      >
                        {connNode.label}
                      </span>
                      {connNode.sublabel && (
                        <span
                          className="block text-[10px] truncate"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {connNode.sublabel}
                        </span>
                      )}
                    </span>
                  </span>

                  <span className="flex items-center gap-1.5 shrink-0 pr-1">
                    {connNode.isLive && (
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-emerald-500"
                        title="Live Server"
                      />
                    )}
                    <span
                      className="text-[10px] font-mono-tabular"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {connNode.databases.length}
                    </span>
                  </span>
                </button>
              </div>

              {/* Level 2: Databases under Connection */}
              {isConnExpanded && (
                <div
                  role="group"
                  className="ml-3 pl-2 border-l space-y-0.5 py-0.5"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  {/* Import (+) Header Bar: Below Connection DB, Above Database List */}
                  <div className="flex items-center justify-between px-1.5 py-0.5">
                    <span
                      className="text-[10px] font-semibold uppercase tracking-wider truncate"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {t(language, 'databasesList')}
                    </span>
                    {onOpenImportForTarget && (
                      <button
                        type="button"
                        onClick={() => {
                          onOpenImportForTarget({
                            projectId: connNode.projectId,
                            connectionId: connNode.connectionId,
                            label: connNode.label,
                            mode: connNode.mode,
                            source: connNode.source,
                            databaseName:
                              connNode.databases.find((d) => d.isActive)?.name ||
                              connNode.databases[0]?.name,
                          });
                          onCloseMobile();
                        }}
                        title={`Impor ${connNode.mode === 'sql' ? 'SQL / DBML / CSV' : 'NoSQL JSON'} ke ${connNode.label}`}
                        aria-label={`Impor ke ${connNode.label}`}
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold hover:bg-slate-500/10 cursor-pointer shrink-0"
                        style={{ color: 'var(--accent-primary)' }}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Impor</span>
                      </button>
                    )}
                  </div>

                  {connNode.databases.map((dbNode) => {
                    const dbKey = `${connNode.id}::${dbNode.name}`;
                    const isDbExpanded = Boolean(expandedDatabases[dbKey]);
                    const isDbChecked = Boolean(checkedDbMap[dbKey]);

                    const dbItem: TreeCheckedDatabaseItem = {
                      key: dbKey,
                      projectId: connNode.projectId,
                      connectionId: connNode.connectionId,
                      databaseName: dbNode.name,
                      mode: dbNode.mode,
                      source: connNode.source,
                    };

                    const handleActivateDatabase = () => {
                      setExpandedDatabases((prev) => ({ ...prev, [dbKey]: true }));
                      if (connNode.source === 'server' && connNode.connectionId) {
                        onSelectDatabase(dbNode.name, connNode.connectionId);
                      } else {
                        onSelectProject(connNode.projectId);
                      }
                    };

                    const handleToggleDbChevron = () => {
                      const nextOpen = !isDbExpanded;
                      toggleDatabaseExpand(dbKey);
                      if (nextOpen && !dbNode.isLoaded) {
                        if (connNode.source === 'server' && connNode.connectionId) {
                          onSelectDatabase(dbNode.name, connNode.connectionId);
                        } else {
                          onSelectProject(connNode.projectId);
                        }
                      }
                    };

                    return (
                      <div key={dbKey} role="treeitem" aria-expanded={isDbExpanded} className="space-y-0.5">
                        <div
                          className="flex items-center gap-1 rounded-md px-1 py-1 transition-colors hover:bg-slate-500/10"
                          style={{
                            backgroundColor: dbNode.isActive
                              ? 'var(--surface-subtle)'
                              : 'transparent',
                          }}
                        >
                          {checklistEnabled && (
                            <input
                              type="checkbox"
                              checked={isDbChecked}
                              onChange={() => {
                                setConfirmBulkDelete(false);
                                setCheckedDbMap((prev) => {
                                  if (prev[dbKey]) {
                                    const next = { ...prev };
                                    delete next[dbKey];
                                    return next;
                                  }
                                  return { ...prev, [dbKey]: dbItem };
                                });
                              }}
                              aria-label={`Pilih database ${dbNode.name}`}
                              className="w-3 h-3 rounded shrink-0 cursor-pointer"
                              style={{ accentColor: 'var(--accent-primary)' }}
                            />
                          )}

                          <button
                            type="button"
                            onClick={handleToggleDbChevron}
                            aria-label={`Toggle database ${dbNode.name}`}
                            className="p-0.5 rounded hover:bg-slate-500/10 cursor-pointer shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {isDbExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={handleActivateDatabase}
                            className="flex-1 flex items-center justify-between gap-1.5 min-w-0 py-0.5 text-left cursor-pointer"
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              <Database
                                className="w-3.5 h-3.5 shrink-0"
                                style={{
                                  color: dbNode.isActive
                                    ? 'var(--accent-primary)'
                                    : 'var(--text-muted)',
                                }}
                              />
                              <span
                                className="text-xs font-medium truncate"
                                style={{
                                  color: dbNode.isActive
                                    ? 'var(--text-primary)'
                                    : 'var(--text-secondary)',
                                }}
                              >
                                {dbNode.name}
                              </span>
                            </span>
                            {dbNode.isLoaded && (
                              <span
                                className="text-[10px] font-mono-tabular shrink-0"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {dbNode.entities.length}
                              </span>
                            )}
                          </button>

                          {onDeleteDatabase && (
                            <button
                              type="button"
                              onClick={() => {
                                setTreeFeedback(null);
                                setConfirmDeleteDbKey((prev) => (prev === dbKey ? null : dbKey));
                              }}
                              aria-label={`Hapus database ${dbNode.name}`}
                              title={`Hapus database ${dbNode.name}`}
                              className="p-1 rounded opacity-65 hover:opacity-100 hover:text-red-600 cursor-pointer shrink-0"
                              style={{
                                color:
                                  confirmDeleteDbKey === dbKey ? '#dc2626' : 'var(--text-muted)',
                              }}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>

                        {confirmDeleteDbKey === dbKey && onDeleteDatabase && (
                          <div
                            className="ml-4 mr-1 px-2 py-1.5 rounded-md border flex items-center justify-between gap-1.5 text-[11px]"
                            style={{
                              backgroundColor: 'rgba(239, 68, 68, 0.08)',
                              borderColor: 'rgba(239, 68, 68, 0.35)',
                            }}
                          >
                            <span className="truncate font-medium text-red-600 dark:text-red-400">
                              Hapus DB {dbNode.name}?
                            </span>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                disabled={deletingDbKey === dbKey}
                                onClick={async () => {
                                  setDeletingDbKey(dbKey);
                                  const res = await onDeleteDatabase(dbItem);
                                  setDeletingDbKey(null);
                                  setConfirmDeleteDbKey(null);
                                  setCheckedDbMap((prev) => {
                                    const next = { ...prev };
                                    delete next[dbKey];
                                    return next;
                                  });
                                  if (!res.ok) setTreeFeedback(res);
                                }}
                                className="px-2 py-0.5 rounded bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                              >
                                {deletingDbKey === dbKey ? '...' : 'Hapus'}
                              </button>
                              <button
                                type="button"
                                disabled={deletingDbKey === dbKey}
                                onClick={() => setConfirmDeleteDbKey(null)}
                                className="px-1.5 py-0.5 rounded border hover:bg-slate-500/10 cursor-pointer"
                                style={{
                                  borderColor: 'var(--border-hairline)',
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                Batal
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Level 3: Tables (SQL) or Collections (NoSQL) + Scripts inside Database */}
                        {isDbExpanded && (
                          <div
                            role="group"
                            className="ml-3 pl-2 border-l space-y-0.5 py-0.5"
                            style={{ borderColor: 'var(--border-hairline)' }}
                          >
                            {!dbNode.isLoaded ? (
                              <button
                                type="button"
                                onClick={handleActivateDatabase}
                                className="w-full text-left px-2 py-1 text-[11px] rounded hover:bg-slate-500/10 cursor-pointer"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {t(language, 'clickToLoadDb')}
                              </button>
                            ) : (
                              <>
                                {/* Entities Header Row (Tables / Collections + Create button) */}
                                <div className="flex items-center justify-between px-1.5 py-0.5">
                                  <span
                                    className="text-[10px] font-semibold uppercase tracking-wider truncate"
                                    style={{ color: 'var(--text-muted)' }}
                                  >
                                    {dbNode.mode === 'sql'
                                      ? t(language, 'tablesList')
                                      : t(language, 'collectionsList')}
                                  </span>
                                  <div className="flex items-center gap-1 shrink-0">
                                    {onCreateEntity && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          onCreateEntity(connNode.projectId);
                                          onCloseMobile();
                                        }}
                                        title={
                                          dbNode.mode === 'sql'
                                            ? t(language, 'addTable')
                                            : t(language, 'addCollection')
                                        }
                                        aria-label={
                                          dbNode.mode === 'sql'
                                            ? t(language, 'addTable')
                                            : t(language, 'addCollection')
                                        }
                                        className="p-0.5 rounded hover:bg-slate-500/10 cursor-pointer"
                                        style={{ color: 'var(--accent-primary)' }}
                                      >
                                        <Plus className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {dbNode.entities.length === 0 ? (
                                  <div
                                    className="px-2 py-1.5 text-[11px] rounded border"
                                    style={{
                                      borderColor: 'var(--border-hairline)',
                                      color: 'var(--text-muted)',
                                    }}
                                  >
                                    Belum ada {dbNode.mode === 'sql' ? 'tabel' : 'koleksi'}.
                                  </div>
                                ) : (
                                  dbNode.entities.map((entity) => {
                                    const entityKey = `${dbKey}::${entity.name}`;
                                    const isEntityExpanded = Boolean(expandedEntities[entityKey]);
                                    const isEntityChecked = Boolean(checkedEntityMap[entityKey]);

                                    const entityItem: TreeCheckedEntityItem = {
                                      key: entityKey,
                                      projectId: connNode.projectId,
                                      connectionId: connNode.connectionId,
                                      databaseName: dbNode.name,
                                      entityName: entity.name,
                                      mode: entity.mode,
                                      source: connNode.source,
                                    };

                                    return (
                                      <div
                                        key={entityKey}
                                        role="treeitem"
                                        aria-expanded={isEntityExpanded}
                                        className="space-y-0.5"
                                      >
                                        <div className="flex items-center gap-0.5 rounded-md hover:bg-slate-500/10 transition-colors pr-1">
                                          {checklistEnabled && (
                                            <input
                                              type="checkbox"
                                              checked={isEntityChecked}
                                              onChange={() => {
                                                setConfirmBulkDelete(false);
                                                setCheckedEntityMap((prev) => {
                                                  if (prev[entityKey]) {
                                                    const next = { ...prev };
                                                    delete next[entityKey];
                                                    return next;
                                                  }
                                                  return { ...prev, [entityKey]: entityItem };
                                                });
                                              }}
                                              aria-label={`Pilih ${entity.mode === 'sql' ? 'tabel' : 'koleksi'} ${entity.name}`}
                                              className="w-3 h-3 rounded shrink-0 ml-0.5 cursor-pointer"
                                              style={{ accentColor: 'var(--accent-primary)' }}
                                            />
                                          )}
                                          <button
                                            type="button"
                                            onClick={() => toggleEntityExpand(entityKey)}
                                            aria-label={`Lihat field ${entity.name}`}
                                            className="p-1 rounded hover:bg-slate-500/10 cursor-pointer shrink-0"
                                            style={{ color: 'var(--text-muted)' }}
                                          >
                                            {isEntityExpanded ? (
                                              <ChevronDown className="w-3 h-3" />
                                            ) : (
                                              <ChevronRight className="w-3 h-3" />
                                            )}
                                          </button>

                                          <button
                                            type="button"
                                            onClick={() => {
                                              onQuickInspectEntity(entity.name, connNode.projectId);
                                              onCloseMobile();
                                            }}
                                            className="flex-1 flex items-center justify-between gap-1.5 py-1 text-left min-w-0 cursor-pointer"
                                          >
                                            <span className="flex items-center gap-1.5 min-w-0">
                                              {entity.mode === 'sql' ? (
                                                <Table2
                                                  className="w-3.5 h-3.5 shrink-0"
                                                  style={{ color: 'var(--accent-primary)' }}
                                                />
                                              ) : (
                                                <Braces
                                                  className="w-3.5 h-3.5 shrink-0"
                                                  style={{ color: 'var(--accent-primary)' }}
                                                />
                                              )}
                                              <span
                                                className="text-xs font-medium truncate"
                                                style={{ color: 'var(--text-primary)' }}
                                              >
                                                {entity.name}
                                              </span>
                                            </span>
                                            <span
                                              className="text-[11px] font-mono-tabular shrink-0"
                                              style={{ color: 'var(--text-muted)' }}
                                            >
                                              {entity.count}
                                            </span>
                                          </button>

                                          {onEditEntity && (
                                            <button
                                              type="button"
                                              onClick={() => {
                                                onEditEntity(entity.name, connNode.projectId);
                                                onCloseMobile();
                                              }}
                                              aria-label={`Ubah skema ${entity.name}`}
                                              title={`Edit ${entity.name}`}
                                              className="p-1 rounded opacity-70 hover:opacity-100 cursor-pointer shrink-0"
                                              style={{ color: 'var(--text-muted)' }}
                                            >
                                              <Pencil className="w-3 h-3" />
                                            </button>
                                          )}

                                          {onDeleteEntity && (
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setTreeFeedback(null);
                                                setConfirmDeleteEntityKey((prev) =>
                                                  prev === entityKey ? null : entityKey,
                                                );
                                              }}
                                              aria-label={`Hapus ${entity.mode === 'sql' ? 'tabel' : 'koleksi'} ${entity.name}`}
                                              title={`Hapus ${entity.name}`}
                                              className="p-1 rounded opacity-70 hover:opacity-100 hover:text-red-600 cursor-pointer shrink-0"
                                              style={{
                                                color:
                                                  confirmDeleteEntityKey === entityKey
                                                    ? '#dc2626'
                                                    : 'var(--text-muted)',
                                              }}
                                            >
                                              <Trash2 className="w-3 h-3" />
                                            </button>
                                          )}
                                        </div>

                                        {confirmDeleteEntityKey === entityKey && onDeleteEntity && (
                                          <div
                                            className="ml-4 mr-1 px-2 py-1.5 rounded-md border flex items-center justify-between gap-1.5 text-[11px]"
                                            style={{
                                              backgroundColor: 'rgba(239, 68, 68, 0.08)',
                                              borderColor: 'rgba(239, 68, 68, 0.35)',
                                            }}
                                          >
                                            <span className="truncate font-medium text-red-600 dark:text-red-400">
                                              Hapus {entity.name}?
                                            </span>
                                            <div className="flex items-center gap-1 shrink-0">
                                              <button
                                                type="button"
                                                disabled={deletingEntityKey === entityKey}
                                                onClick={async () => {
                                                  setDeletingEntityKey(entityKey);
                                                  const res = await onDeleteEntity(
                                                    entity.name,
                                                    entity.mode,
                                                    connNode.projectId,
                                                  );
                                                  setDeletingEntityKey(null);
                                                  setConfirmDeleteEntityKey(null);
                                                  if (!res.ok) {
                                                    setTreeFeedback(res);
                                                  }
                                                }}
                                                className="px-2 py-0.5 rounded bg-red-600 text-white font-semibold hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                                              >
                                                {deletingEntityKey === entityKey ? '...' : 'Hapus'}
                                              </button>
                                              <button
                                                type="button"
                                                disabled={deletingEntityKey === entityKey}
                                                onClick={() => setConfirmDeleteEntityKey(null)}
                                                className="px-1.5 py-0.5 rounded border hover:bg-slate-500/10 cursor-pointer"
                                                style={{
                                                  borderColor: 'var(--border-hairline)',
                                                  color: 'var(--text-secondary)',
                                                }}
                                              >
                                                Batal
                                              </button>
                                            </div>
                                          </div>
                                        )}

                                        {/* Level 4: Fields / Columns inside Table or Collection */}
                                        {isEntityExpanded && (
                                          <div
                                            role="group"
                                            className="ml-3.5 pl-2 border-l space-y-0.5 py-0.5"
                                            style={{ borderColor: 'var(--border-hairline)' }}
                                          >
                                            {entity.fields.map((field) => (
                                              <div
                                                key={field.name}
                                                role="treeitem"
                                                className="flex items-center justify-between gap-2 text-[11px] py-0.5 px-1 rounded hover:bg-slate-500/5"
                                              >
                                                <span
                                                  className="flex items-center gap-1 min-w-0"
                                                  style={{ color: 'var(--text-secondary)' }}
                                                >
                                                  {field.pk && (
                                                    <KeyRound className="w-3 h-3 text-amber-600 shrink-0" />
                                                  )}
                                                  {field.fk && (
                                                    <Link2
                                                      className="w-3 h-3 shrink-0"
                                                      style={{ color: 'var(--accent-primary)' }}
                                                      aria-label={`Relasi ke ${field.fk}`}
                                                    />
                                                  )}
                                                  <span className="truncate font-mono-tabular">
                                                    {field.name}
                                                  </span>
                                                </span>
                                                <span
                                                  className="text-[10px] font-mono-tabular shrink-0"
                                                  style={{ color: 'var(--text-muted)' }}
                                                >
                                                  {field.typeLabel}
                                                </span>
                                              </div>
                                            ))}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })
                                )}

                                {/* Programmable Objects / Scripts Leaf Node inside Database */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    onOpenScriptsView(connNode.projectId);
                                    onCloseMobile();
                                  }}
                                  className="w-full flex items-center justify-between gap-1.5 px-1.5 py-1.5 mt-1 rounded-md text-[11px] hover:bg-slate-500/10 transition-colors cursor-pointer"
                                  style={{ color: 'var(--text-secondary)' }}
                                >
                                  <span className="flex items-center gap-1.5 min-w-0">
                                    <FileCode2
                                      className="w-3.5 h-3.5 shrink-0"
                                      style={{ color: 'var(--accent-primary)' }}
                                    />
                                    <span className="truncate font-medium">
                                      {dbNode.mode === 'sql'
                                        ? t(language, 'scriptsSql')
                                        : t(language, 'scriptsNoSql')}
                                    </span>
                                  </span>
                                  <span
                                    className="text-[10px] font-mono-tabular shrink-0"
                                    style={{ color: 'var(--text-muted)' }}
                                  >
                                    {dbNode.scriptsCount}
                                  </span>
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })
        )}
      </div>

      {/* Bottom Utility Actions */}
      <div
        className="p-3 border-t space-y-1.5"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <button
          type="button"
          role="switch"
          aria-checked={checklistEnabled}
          onClick={() => {
            setChecklistEnabled((prev) => {
              const next = !prev;
              if (!next) {
                setCheckedDbMap({});
                setCheckedEntityMap({});
                setConfirmBulkDelete(false);
              }
              return next;
            });
          }}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium rounded-lg border transition-colors hover:opacity-90 cursor-pointer"
          style={{
            backgroundColor: checklistEnabled ? 'var(--accent-soft)' : 'var(--surface-subtle)',
            borderColor: checklistEnabled ? 'var(--accent-primary)' : 'var(--border-hairline)',
            color: checklistEnabled ? 'var(--accent-text)' : 'var(--text-primary)',
          }}
        >
          <span className="flex items-center gap-2 truncate">
            <CheckSquare
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: checklistEnabled ? 'var(--accent-primary)' : 'var(--text-muted)' }}
            />
            <span className="truncate">{t(language, 'checklistToggle')}</span>
          </span>
          <span
            className="relative inline-flex items-center w-8 h-4 rounded-full transition-colors shrink-0"
            style={{
              backgroundColor: checklistEnabled ? 'var(--accent-primary)' : 'rgba(148, 163, 184, 0.35)',
            }}
          >
            <span
              className="inline-block w-3 h-3 rounded-full bg-white shadow transition-transform"
              style={{
                transform: checklistEnabled ? 'translateX(17px)' : 'translateX(2px)',
              }}
            />
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            onOpenSetupWizard();
            onCloseMobile();
          }}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium rounded-lg border transition-colors hover:opacity-85 cursor-pointer"
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--text-secondary)',
          }}
        >
          <span className="flex items-center gap-2 truncate">
            <Settings className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            <span className="truncate font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t(language, 'configSettings')}
            </span>
          </span>
          <span className="text-[11px] font-mono-tabular shrink-0" style={{ color: 'var(--text-muted)' }}>
            {language.toUpperCase()} · {theme.preset.toUpperCase()}
          </span>
        </button>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block h-full">{sidebarContent}</aside>

      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{sidebarContent}</div>
        </div>
      )}
    </>
  );
};
