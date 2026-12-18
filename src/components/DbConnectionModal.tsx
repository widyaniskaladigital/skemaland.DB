import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  FileUp,
  Loader2,
  RefreshCw,
  Search,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppLanguage,
  DatabaseProject,
  DbConnectionInput,
  DbConnectionSummary,
  DbEngine,
  DriverCategory,
  DriverInfo,
} from '../types/db';
import { t } from '../utils/i18n';
import { apiFetch } from '../utils/runtimeBridge';

interface DbConnectionModalProps {
  isOpen: boolean;
  onClose: () => void;
  language: AppLanguage;
  connections: DbConnectionSummary[];
  activeConnectionId?: string;
  onConnected: (summary: DbConnectionSummary, project: DatabaseProject) => void;
  onSelectConnection: (connectionId: string) => void;
  onDeleteConnection: (connectionId: string) => void;
  onOpenImportModal: () => void;
}

const CATEGORIES: DriverCategory[] = [
  'All',
  'Popular',
  'SQL',
  'NoSQL',
  'Analytical',
  'Files',
  'Embedded',
  'Timeseries',
];

export const DbConnectionModal: React.FC<DbConnectionModalProps> = ({
  isOpen,
  onClose,
  language,
  connections,
  activeConnectionId,
  onConnected,
  onSelectConnection,
  onDeleteConnection,
  onOpenImportModal,
}) => {
  const [step, setStep] = useState<'catalog' | 'driver' | 'connect'>('catalog');
  const [drivers, setDrivers] = useState<DriverInfo[]>([]);
  const [driversLoading, setDriversLoading] = useState(false);

  const [category, setCategory] = useState<DriverCategory>('All');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'score' | 'title'>('score');
  const [onlyInstalled, setOnlyInstalled] = useState(false);
  const [selectedEngine, setSelectedEngine] = useState<DbEngine>('postgres');

  // Connection form state (database is strictly OPTIONAL!)
  const [authMode, setAuthMode] = useState<'fields' | 'uri'>('fields');
  const [name, setName] = useState('');
  const [host, setHost] = useState('localhost');
  const [port, setPort] = useState<number>(5432);
  const [database, setDatabase] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [connectionString, setConnectionString] = useState('');
  const [ssl, setSsl] = useState(false);
  const [sqliteFilePath, setSqliteFilePath] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const fetchDrivers = async () => {
    setDriversLoading(true);
    try {
      const res = await apiFetch('/api/drivers');
      const data = await res.json();
      if (Array.isArray(data.drivers)) {
        setDrivers(data.drivers);
      }
    } catch {
      // ignore
    } finally {
      setDriversLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setStep('catalog');
      setError(null);
      setStatusMsg(null);
      void fetchDrivers();
    }
  }, [isOpen]);

  const filteredDrivers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = drivers.filter((d) => {
      if (category !== 'All' && !d.categories.includes(category)) return false;
      if (onlyInstalled && !d.installed) return false;
      if (
        q &&
        !d.name.toLowerCase().includes(q) &&
        !(d.npmPackage || '').toLowerCase().includes(q) &&
        !d.description.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    return [...list].sort((a, b) =>
      sortBy === 'title' ? a.name.localeCompare(b.name) : b.score - a.score,
    );
  }, [drivers, category, search, sortBy, onlyInstalled]);

  const selectedDriver = useMemo(
    () => drivers.find((d) => d.id === selectedEngine) || drivers[0],
    [drivers, selectedEngine],
  );

  if (!isOpen) return null;

  const handleSelectCard = (drv: DriverInfo) => {
    setSelectedEngine(drv.id);
    setPort(drv.defaultPort);
    setError(null);
    setStatusMsg(null);
    setAuthMode(drv.adapter === 'mongodb' || drv.adapter === 'redis' ? 'uri' : 'fields');
  };

  const handleProceedFromCatalog = () => {
    if (!selectedDriver) return;
    if (selectedDriver.id === 'files') {
      onClose();
      onOpenImportModal();
      return;
    }
    setError(null);
    setStatusMsg(null);
    if (!selectedDriver.installed) {
      setStep('driver');
    } else {
      setStep('connect');
    }
  };

  const handleDownloadDriver = async (engineToInstall: DbEngine) => {
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await apiFetch('/api/drivers/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ driverId: engineToInstall }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Gagal mengunduh driver.');
      }
      if (Array.isArray(data.drivers)) setDrivers(data.drivers);
      setStatusMsg(`Driver ${data.driver?.name || engineToInstall} berhasil diunduh.`);
      setStep('connect');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengunduh driver.');
    } finally {
      setBusy(false);
    }
  };

  const handleUninstallDriver = async (engineToRemove: DbEngine) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/drivers/${encodeURIComponent(engineToRemove)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Gagal menghapus driver.');
      if (Array.isArray(data.drivers)) setDrivers(data.drivers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus driver.');
    } finally {
      setBusy(false);
    }
  };

  const handleSqliteFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const base64 = btoa(binary);

      const res = await apiFetch('/api/db/upload-sqlite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim() || file.name.replace(/\.[^.]+$/, ''),
          fileName: file.name,
          base64,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Gagal mengunggah file SQLite.');
      }
      onConnected(data.connection, data.project);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membaca file SQLite.');
    } finally {
      setBusy(false);
    }
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDriver) return;
    setBusy(true);
    setError(null);
    setStatusMsg(null);

    const payload: DbConnectionInput = {
      name: name.trim() || `${selectedDriver.name} Server`,
      engine: selectedDriver.id,
      ssl,
    };

    if (selectedDriver.adapter === 'sqlite') {
      payload.filePath = sqliteFilePath.trim();
      payload.database = payload.filePath;
    } else if (authMode === 'uri') {
      payload.connectionString = connectionString.trim();
      if (database.trim()) payload.database = database.trim();
    } else {
      payload.host = host.trim();
      payload.port = port;
      if (database.trim()) payload.database = database.trim();
      if (username.trim()) payload.username = username.trim();
      if (password) payload.password = password;
    }

    try {
      const res = await apiFetch('/api/db/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Koneksi ke server gagal.');
      }
      onConnected(data.connection, data.project);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghubungi server database.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55"
      role="dialog"
      aria-modal="true"
      aria-labelledby="db-wizard-title"
    >
      <div
        className="w-full max-w-4xl rounded-xl border shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Modal Header */}
        <div
          className="flex items-center justify-between px-5 py-4 border-b shrink-0"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Server className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            <div className="min-w-0">
              <h2 id="db-wizard-title" className="text-base font-bold truncate">
                {t(language, 'wizardDbTitle')}
              </h2>
              <p className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                {step === 'catalog'
                  ? t(language, 'selectDbStep')
                  : step === 'driver'
                    ? t(language, 'downloadDriverStep')
                    : `${t(language, 'connectionSettingsStep')} · ${selectedDriver?.name || ''}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog koneksi database"
            className="p-1.5 rounded-lg hover:bg-slate-500/10 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Active Server Connections Strip */}
        {connections.length > 0 && step === 'catalog' && (
          <div
            className="px-5 py-2.5 border-b flex items-center gap-2 overflow-x-auto shrink-0"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <span className="text-[11px] font-semibold shrink-0" style={{ color: 'var(--text-muted)' }}>
              Tersambung:
            </span>
            {connections.map((conn) => {
              const isActive = conn.id === activeConnectionId;
              return (
                <div
                  key={conn.id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs shrink-0"
                  style={{
                    backgroundColor: isActive ? 'var(--accent-soft)' : 'var(--surface-subtle)',
                    borderColor: isActive ? 'var(--accent-primary)' : 'var(--border-hairline)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectConnection(conn.id);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    <span className="font-medium">{conn.name}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectConnection(conn.id);
                      onClose();
                    }}
                    aria-label={`Muat ulang ${conn.name}`}
                    className="p-0.5 hover:opacity-80 cursor-pointer"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    <RefreshCw className="w-3 h-3" />
                  </button>
                  {!conn.isLocalSqlite && (
                    <button
                      type="button"
                      onClick={() => onDeleteConnection(conn.id)}
                      aria-label={`Putus ${conn.name}`}
                      className="p-0.5 hover:text-red-500 cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Step 1: Database & Driver Catalog (like the video) */}
        {step === 'catalog' && (
          <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
            {/* Left Categories */}
            <div
              className="md:w-44 border-b md:border-b-0 md:border-r p-2.5 flex md:flex-col gap-1 overflow-x-auto shrink-0"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              {CATEGORIES.map((cat) => {
                const active = category === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategory(cat)}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium text-left whitespace-nowrap transition-colors cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                      color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                    }}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>

            {/* Right Search + Grid */}
            <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
              <div
                className="p-3.5 border-b flex flex-wrap items-center justify-between gap-2.5 shrink-0"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="relative flex-1 min-w-[200px]">
                  <Search
                    className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2"
                    style={{ color: 'var(--text-muted)' }}
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Ketik nama database atau driver untuk memfilter..."
                    aria-label="Filter database atau driver"
                    className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>

                <div className="flex items-center gap-3 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span style={{ color: 'var(--text-muted)' }}>Urut:</span>
                    <button
                      type="button"
                      onClick={() => setSortBy('title')}
                      className="px-2 py-1 rounded border cursor-pointer"
                      style={{
                        backgroundColor:
                          sortBy === 'title' ? 'var(--accent-soft)' : 'var(--surface-subtle)',
                        borderColor:
                          sortBy === 'title' ? 'var(--accent-primary)' : 'var(--border-hairline)',
                        color: sortBy === 'title' ? 'var(--accent-text)' : 'var(--text-secondary)',
                      }}
                    >
                      Title
                    </button>
                    <button
                      type="button"
                      onClick={() => setSortBy('score')}
                      className="px-2 py-1 rounded border cursor-pointer"
                      style={{
                        backgroundColor:
                          sortBy === 'score' ? 'var(--accent-soft)' : 'var(--surface-subtle)',
                        borderColor:
                          sortBy === 'score' ? 'var(--accent-primary)' : 'var(--border-hairline)',
                        color: sortBy === 'score' ? 'var(--accent-text)' : 'var(--text-secondary)',
                      }}
                    >
                      Score
                    </button>
                  </div>

                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={onlyInstalled}
                      onChange={(e) => setOnlyInstalled(e.target.checked)}
                    />
                    <span style={{ color: 'var(--text-secondary)' }}>Sudah Terpasang</span>
                  </label>
                </div>
              </div>

              {/* Driver Tiles Grid */}
              <div className="flex-1 overflow-y-auto p-4">
                {driversLoading && drivers.length === 0 ? (
                  <div className="py-12 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                    Memuat katalog driver...
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                    {filteredDrivers.map((drv) => {
                      const isSelected = selectedDriver?.id === drv.id;
                      const initials = drv.name
                        .split(/\s+/)
                        .map((w) => w[0])
                        .join('')
                        .slice(0, 2)
                        .toUpperCase();
                      return (
                        <button
                          key={drv.id}
                          type="button"
                          onClick={() => handleSelectCard(drv)}
                          onDoubleClick={handleProceedFromCatalog}
                          className="p-3 rounded-xl border text-left flex flex-col items-center justify-between gap-2 transition-colors hover:opacity-95 cursor-pointer"
                          style={{
                            backgroundColor: isSelected
                              ? 'var(--accent-soft)'
                              : 'var(--surface-subtle)',
                            borderColor: isSelected
                              ? 'var(--accent-primary)'
                              : 'var(--border-hairline)',
                          }}
                        >
                          <div
                            className="w-11 h-11 rounded-xl flex items-center justify-center text-white font-bold text-sm shadow-sm"
                            style={{ backgroundColor: drv.accentColor }}
                          >
                            {initials}
                          </div>
                          <div className="text-center space-y-0.5 w-full">
                            <div
                              className="text-xs font-semibold truncate"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {drv.name}
                            </div>
                            <div
                              className="text-[10px] font-mono-tabular truncate"
                              style={{
                                color: drv.installed ? '#10b981' : 'var(--text-muted)',
                              }}
                            >
                              {drv.installed ? 'Terpasang' : `Unduh ${drv.sizeHint}`}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Selected Driver Detail Bar */}
              {selectedDriver && (
                <div
                  className="px-4 py-2.5 border-t flex flex-wrap items-center justify-between gap-2 text-xs shrink-0"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-semibold">{selectedDriver.name}</span>
                    <span style={{ color: 'var(--text-muted)' }}>
                      {' '}
                      · {selectedDriver.description}
                    </span>
                  </div>
                  {!selectedDriver.builtIn && selectedDriver.installed && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleUninstallDriver(selectedDriver.id)}
                      className="text-[11px] font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer shrink-0"
                    >
                      Hapus Driver
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Step 2: On-Demand Driver Download */}
        {step === 'driver' && selectedDriver && (
          <div className="flex-1 overflow-y-auto p-6 space-y-5">
            <div
              className="rounded-xl border p-5 space-y-4"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <h3 className="text-sm font-bold">
                    Unduh Driver {selectedDriver.name}
                  </h3>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {selectedDriver.description}
                  </p>
                </div>
                <span
                  className="text-xs font-mono-tabular shrink-0"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {selectedDriver.sizeHint}
                </span>
              </div>

              <div
                className="p-3 rounded-lg border text-xs font-mono-tabular flex items-center justify-between gap-3"
                style={{
                  backgroundColor: 'var(--surface-panel)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <span>Paket driver: {selectedDriver.npmPackage}</span>
                <span style={{ color: 'var(--text-muted)' }}>
                  Folder lokal: data/drivers/
                </span>
              </div>

              {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
              {statusMsg && (
                <p className="text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{statusMsg}</span>
                </p>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleDownloadDriver(selectedDriver.id)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white rounded-lg disabled:opacity-60 cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                >
                  {busy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>{busy ? 'Mengunduh driver...' : 'Unduh & Pasang Driver'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Step 3: Server Connection Settings (Database name is OPTIONAL!) */}
        {step === 'connect' && selectedDriver && (
          <form onSubmit={handleConnect} className="flex-1 overflow-y-auto p-6 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="conn-name"
                  className="block text-xs font-medium"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Nama Koneksi
                </label>
                <input
                  id="conn-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={`Contoh: Server ${selectedDriver.name}`}
                  className="w-full px-3 py-2 text-xs rounded-lg border outline-none"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              {selectedDriver.supportsUri && (
                <div className="space-y-1">
                  <span
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Metode Kredensial
                  </span>
                  <div
                    className="flex items-center gap-1 p-1 rounded-lg border"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setAuthMode('fields')}
                      className="flex-1 py-1 text-xs font-medium rounded-md cursor-pointer"
                      style={{
                        backgroundColor:
                          authMode === 'fields' ? 'var(--surface-panel)' : 'transparent',
                        color: authMode === 'fields' ? 'var(--accent-primary)' : 'var(--text-muted)',
                      }}
                    >
                      Host &amp; Port
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuthMode('uri')}
                      className="flex-1 py-1 text-xs font-medium rounded-md cursor-pointer"
                      style={{
                        backgroundColor:
                          authMode === 'uri' ? 'var(--surface-panel)' : 'transparent',
                        color: authMode === 'uri' ? 'var(--accent-primary)' : 'var(--text-muted)',
                      }}
                    >
                      Connection URI
                    </button>
                  </div>
                </div>
              )}
            </div>

            {selectedDriver.adapter === 'sqlite' ? (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label
                    htmlFor="sqlite-path"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Nama File SQLite (di folder data/)
                  </label>
                  <input
                    id="sqlite-path"
                    type="text"
                    value={sqliteFilePath}
                    onChange={(e) => setSqliteFilePath(e.target.value)}
                    placeholder="database.db"
                    className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>

                <label
                  className="flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium rounded-lg border border-dashed cursor-pointer hover:opacity-85"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <FileUp className="w-4 h-4" />
                  <span>Atau Unggah File .db / .sqlite dari Perangkat</span>
                  <input
                    type="file"
                    accept=".db,.sqlite,.sqlite3"
                    onChange={handleSqliteFileUpload}
                    className="sr-only"
                  />
                </label>
              </div>
            ) : authMode === 'uri' ? (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label
                    htmlFor="conn-uri"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Connection String / URI (tanpa wajib nama database)
                  </label>
                  <input
                    id="conn-uri"
                    type="password"
                    value={connectionString}
                    onChange={(e) => setConnectionString(e.target.value)}
                    placeholder={selectedDriver.placeholderUri}
                    className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="uri-default-db"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Database Awal (Opsional — kosongkan untuk melihat semua database)
                  </label>
                  <input
                    id="uri-default-db"
                    type="text"
                    value={database}
                    onChange={(e) => setDatabase(e.target.value)}
                    placeholder="Kosongkan untuk daftar semua database server"
                    className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="conn-host"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Host / IP Server
                  </label>
                  <input
                    id="conn-host"
                    type="text"
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder="localhost atau db.example.com"
                    className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="conn-port"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Port
                  </label>
                  <input
                    id="conn-port"
                    type="number"
                    value={port}
                    onChange={(e) => setPort(Number(e.target.value) || 0)}
                    className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>

                <div className="space-y-1 sm:col-span-2">
                  <label
                    htmlFor="conn-db"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Database Awal (Opsional — kosongkan untuk menampilkan semua database)
                  </label>
                  <input
                    id="conn-db"
                    type="text"
                    value={database}
                    onChange={(e) => setDatabase(e.target.value)}
                    placeholder="Opsional (otomatis daftar semua database di server)"
                    className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="conn-user"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Username
                  </label>
                  <input
                    id="conn-user"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="postgres / root / default"
                    className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="conn-pass"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Password (disimpan di sesi server)
                  </label>
                  <input
                    id="conn-pass"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3 py-2 text-xs rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              </div>
            )}

            {selectedDriver.adapter !== 'sqlite' && (
              <label
                className="inline-flex items-center gap-2 text-xs cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <input
                  type="checkbox"
                  checked={ssl}
                  onChange={(e) => setSsl(e.target.checked)}
                />
                <span>Gunakan koneksi terenkripsi SSL / TLS</span>
              </label>
            )}

            {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

            <div className="flex items-center justify-between gap-3 pt-2">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Setelah terhubung, SkemaLens menampilkan daftar semua database lalu daftar tabel/koleksinya.
              </span>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white rounded-lg disabled:opacity-60 cursor-pointer shrink-0"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Database className="w-3.5 h-3.5" />
                )}
                <span>Tes &amp; Hubungkan</span>
              </button>
            </div>
          </form>
        )}

        {/* Wizard Footer Navigation */}
        <div
          className="px-5 py-3 border-t flex items-center justify-between gap-3 shrink-0"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer"
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-secondary)',
            }}
          >
            Cancel
          </button>

          <div className="flex items-center gap-2">
            {step !== 'catalog' && (
              <button
                type="button"
                onClick={() => setStep('catalog')}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer"
                style={{
                  backgroundColor: 'var(--surface-panel)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              >
                &lt; Back
              </button>
            )}

            {step === 'catalog' && (
              <button
                type="button"
                disabled={!selectedDriver}
                onClick={handleProceedFromCatalog}
                className="px-4 py-1.5 text-xs font-semibold text-white rounded-lg disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              >
                Next &gt;
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
