import React, { useMemo, useState } from 'react';
import { FolderPlus, Play, Send, Sparkles, X } from 'lucide-react';
import type {
  AiChatMessage,
  AiProjectProposal,
  AiProviderConfig,
  AiQuerySuggestion,
  DatabaseMode,
  DatabaseProject,
} from '../types/db';
import { apiFetch } from '../utils/runtimeBridge';

interface AiCoBuilderModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeProject: DatabaseProject;
  aiConfig?: AiProviderConfig;
  onApplyQuery: (suggestion: AiQuerySuggestion) => void;
  onApplyProject: (proposal: AiProjectProposal) => void;
}

export const AiCoBuilderModal: React.FC<AiCoBuilderModalProps> = ({
  isOpen,
  onClose,
  activeProject,
  aiConfig,
  onApplyQuery,
  onApplyProject,
}) => {
  const [task, setTask] = useState<'project' | 'query'>('project');
  const [targetMode, setTargetMode] = useState<DatabaseMode>(activeProject.mode);
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<AiChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      createdAt: new Date().toISOString(),
      content:
        'Halo! Saya siap membantu merancang proyek database SQL atau NoSQL lengkap beserta data awal, atau menyusun query dan grafik interaktif dari skema Anda.',
    },
  ]);

  const schemaSummary = useMemo(() => {
    if (activeProject.mode === 'sql') {
      return activeProject.tables
        .map(
          (t) =>
            `Tabel ${t.name}: ${t.columns
              .map(
                (c) =>
                  `${c.name} (${c.type}${c.primaryKey ? ', PK' : ''}${
                    c.references ? `, FK -> ${c.references.table}.${c.references.column}` : ''
                  })`,
              )
              .join(', ')}`,
        )
        .join('\n');
    }
    return activeProject.collections
      .map((c) => {
        const sample = c.documents[0] ? JSON.stringify(c.documents[0]) : '{}';
        return `Koleksi ${c.name} (${c.documents.length} dok). Contoh: ${sample}`;
      })
      .join('\n');
  }, [activeProject]);

  if (!isOpen) return null;

  const sendPrompt = async (overridePrompt?: string) => {
    const text = (overridePrompt ?? prompt).trim();
    if (!text || loading) return;

    const userMsg: AiChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };
    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    if (!overridePrompt) setPrompt('');
    setLoading(true);

    try {
      const res = await apiFetch('/api/ai/assist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task,
          prompt: text,
          mode: task === 'query' ? activeProject.mode : targetMode,
          engine: activeProject.engine || activeProject.mode,
          schemaSummary,
          history: nextMessages.map((m) => ({ role: m.role, content: m.content })),
          aiConfig,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: 'assistant',
            content: data.error || 'Terjadi kesalahan saat memproses permintaan AI.',
            error: data.error || 'Error',
            createdAt: new Date().toISOString(),
          },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            content: data.summary || data.explanation || 'Selesai.',
            querySuggestion: data.querySuggestion,
            projectProposal: data.projectProposal,
            createdAt: new Date().toISOString(),
          },
        ]);
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content:
            err instanceof Error
              ? err.message
              : 'Tidak dapat terhubung ke server AI Co-Builder.',
          error: 'Network error',
          createdAt: new Date().toISOString(),
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const quickIdeas =
    task === 'project'
      ? [
          'Sistem manajemen klinik pasien, dokter, dan rekam kunjungan',
          'Aplikasi inventaris gudang barang, pemasok, dan mutasi stok',
          'Platform kursus online dengan modul, siswa, dan progres belajar',
        ]
      : activeProject.mode === 'sql'
        ? [
            'Tampilkan 5 transaksi dengan nilai terbesar beserta nama pelanggan',
            'Hitung total pendapatan berdasarkan status pesanan',
          ]
        : [
            'Cari semua event dengan status error atau latensi di atas 100ms',
            'Tampilkan sesi aktif pengguna urut berdasarkan durasi terlama',
          ];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-cobuilder-title"
    >
      <div
        className="w-full max-w-lg h-full border-l shadow-2xl flex flex-col"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-5 py-4 border-b shrink-0"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
            <h2 id="ai-cobuilder-title" className="text-sm font-bold">
              AI Co-Builder SQL &amp; NoSQL
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup AI Co-Builder"
            className="p-1.5 rounded-lg hover:bg-slate-500/10 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Selector */}
        <div
          className="px-5 py-3 border-b space-y-2.5 shrink-0"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTask('project')}
              className="flex-1 py-1.5 px-3 text-xs font-semibold rounded-lg border transition-colors cursor-pointer"
              style={{
                backgroundColor:
                  task === 'project' ? 'var(--surface-panel)' : 'transparent',
                borderColor:
                  task === 'project' ? 'var(--accent-primary)' : 'transparent',
                color: task === 'project' ? 'var(--accent-primary)' : 'var(--text-secondary)',
              }}
            >
              Buat Proyek Baru
            </button>
            <button
              type="button"
              onClick={() => setTask('query')}
              className="flex-1 py-1.5 px-3 text-xs font-semibold rounded-lg border transition-colors cursor-pointer"
              style={{
                backgroundColor:
                  task === 'query' ? 'var(--surface-panel)' : 'transparent',
                borderColor:
                  task === 'query' ? 'var(--accent-primary)' : 'transparent',
                color: task === 'query' ? 'var(--accent-primary)' : 'var(--text-secondary)',
              }}
            >
              Buat Query ({activeProject.mode.toUpperCase()})
            </button>
          </div>

          {task === 'project' && (
            <div className="flex items-center justify-between text-xs">
              <span style={{ color: 'var(--text-secondary)' }}>Target arsitektur proyek:</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setTargetMode('sql')}
                  className="px-2.5 py-1 rounded-md font-medium border cursor-pointer"
                  style={{
                    backgroundColor:
                      targetMode === 'sql' ? 'var(--accent-primary)' : 'var(--surface-panel)',
                    color: targetMode === 'sql' ? '#ffffff' : 'var(--text-secondary)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  SQL Relasional
                </button>
                <button
                  type="button"
                  onClick={() => setTargetMode('nosql')}
                  className="px-2.5 py-1 rounded-md font-medium border cursor-pointer"
                  style={{
                    backgroundColor:
                      targetMode === 'nosql' ? 'var(--accent-primary)' : 'var(--surface-panel)',
                    color: targetMode === 'nosql' ? '#ffffff' : 'var(--text-secondary)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  NoSQL Dokumen
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Chat Stream */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col gap-2 ${
                msg.role === 'user' ? 'items-end' : 'items-start'
              }`}
            >
              <div
                className="max-w-[90%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed border"
                style={{
                  backgroundColor:
                    msg.role === 'user' ? 'var(--accent-primary)' : 'var(--surface-subtle)',
                  borderColor:
                    msg.role === 'user' ? 'var(--accent-primary)' : 'var(--border-hairline)',
                  color: msg.role === 'user' ? '#ffffff' : 'var(--text-primary)',
                }}
              >
                {msg.content}
              </div>

              {msg.querySuggestion && (
                <div
                  className="w-full rounded-xl border p-3 space-y-2.5"
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  <pre
                    className="text-[11px] font-mono-tabular p-2.5 rounded-lg overflow-x-auto"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {msg.querySuggestion.query}
                  </pre>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyQuery(msg.querySuggestion!);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white rounded-lg cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>Muat &amp; Jalankan Query</span>
                  </button>
                </div>
              )}

              {msg.projectProposal && (
                <div
                  className="w-full rounded-xl border p-3.5 space-y-2.5"
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  <div className="space-y-0.5">
                    <div className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                      {msg.projectProposal.name} ({msg.projectProposal.mode.toUpperCase()})
                    </div>
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {msg.projectProposal.description}
                    </p>
                  </div>
                  <div className="text-[11px] font-mono-tabular" style={{ color: 'var(--text-secondary)' }}>
                    {msg.projectProposal.mode === 'sql'
                      ? `${msg.projectProposal.tables.length} tabel: ${msg.projectProposal.tables
                          .map((t) => `${t.name} (${t.rows.length})`)
                          .join(', ')}`
                      : `${msg.projectProposal.collections.length} koleksi: ${msg.projectProposal.collections
                          .map((c) => `${c.name} (${c.documents.length})`)
                          .join(', ')}`}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyProject(msg.projectProposal!);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white rounded-lg cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    <span>Terapkan Proyek ke Workspace</span>
                  </button>
                </div>
              )}
            </div>
          ))}

          {loading && (
            <div className="text-xs animate-pulse" style={{ color: 'var(--text-muted)' }}>
              AI sedang menyusun skema dan data...
            </div>
          )}
        </div>

        {/* Suggestions & Input */}
        <div
          className="p-4 border-t space-y-2.5 shrink-0"
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="flex flex-wrap gap-1.5">
            {quickIdeas.map((idea) => (
              <button
                key={idea}
                type="button"
                onClick={() => sendPrompt(idea)}
                className="text-[11px] px-2.5 py-1 rounded-md border text-left hover:opacity-80 cursor-pointer"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-secondary)',
                }}
              >
                {idea}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendPrompt();
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                task === 'project'
                  ? 'Jelaskan proyek database yang ingin dibuat...'
                  : 'Tanya atau minta buatkan query...'
              }
              aria-label="Prompt untuk AI Co-Builder"
              className="flex-1 px-3 py-2.5 text-xs rounded-lg border outline-none"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="submit"
              disabled={loading || !prompt.trim()}
              aria-label="Kirim ke AI"
              className="p-2.5 rounded-lg text-white disabled:opacity-50 cursor-pointer"
              style={{ backgroundColor: 'var(--accent-primary)' }}
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
