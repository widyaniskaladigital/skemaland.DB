import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Braces,
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  FileJson2,
  GitFork,
  KeyRound,
  LayoutGrid,
  Link2,
  MessageSquareCode,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  AiChatMessage,
  AiProviderConfig,
  DatabaseProject,
  DbScriptKind,
  DbScriptObject,
  NoSqlSchemaMutationPayload,
  RelationCardinality,
  SchemaEntityNode,
  ScriptMutationPayload,
  SqlSchemaMutationPayload,
} from '../types/db';
import {
  buildSchemaNodes,
  detectNoSqlRelations,
  detectSqlRelations,
} from '../utils/schemaHelpers';
import {
  computeErdConnector,
  computeErdLayout,
  ERD_CARD_HEADER_HEIGHT,
  ERD_CARD_WIDTH,
  ERD_FIELD_ROW_HEIGHT,
  estimateErdCardHeight,
} from '../utils/erdLayout';
import {
  DBDIAGRAM_SAMPLE_TEMPLATE,
  parseDbml,
  planDbmlSync,
  projectToDbml,
} from '../utils/dbml';
import { buildDefaultNoSqlValue, buildScriptTemplate } from '../utils/schemaMutations';
import { apiFetch } from '../utils/runtimeBridge';
import { ErdEntityModal } from './ErdEntityModal';

export type SchemaSubView = 'erd' | 'dbml' | 'scripts';

interface SchemaDiagramProps {
  project: DatabaseProject;
  subView: SchemaSubView;
  onChangeSubView: (view: SchemaSubView) => void;
  onInspectEntity: (entityName: string) => void;
  onLoadQueryInEditor: (query: string) => void;
  onExecuteScript: (script: string) => Promise<{ ok: boolean; message: string }>;
  onMutateSqlSchema: (payload: SqlSchemaMutationPayload) => Promise<{ ok: boolean; message: string }>;
  onMutateNoSqlSchema: (payload: NoSqlSchemaMutationPayload) => Promise<{ ok: boolean; message: string }>;
  onMutateScript?: (payload: ScriptMutationPayload) => Promise<{ ok: boolean; message: string }>;
  aiConfig?: AiProviderConfig;
  pendingEntityAction?: { seq: number; mode: 'create' | 'edit'; entityName?: string } | null;
}

const NODE_WIDTH = ERD_CARD_WIDTH;

const SCRIPT_KIND_LABELS: Record<DbScriptKind, string> = {
  procedure: 'Procedure',
  function: 'Function',
  trigger: 'Trigger',
  view: 'View',
  validator: 'Validator',
  index: 'Index',
  pipeline: 'Pipeline',
};

export const SchemaDiagram: React.FC<SchemaDiagramProps> = ({
  project,
  subView,
  onChangeSubView,
  onInspectEntity,
  onLoadQueryInEditor,
  onExecuteScript,
  onMutateSqlSchema,
  onMutateNoSqlSchema,
  onMutateScript,
  aiConfig,
  pendingEntityAction,
}) => {
  const initialNodes = useMemo(() => buildSchemaNodes(project), [project]);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [zoom, setZoom] = useState(1);
  const [hoveredEntity, setHoveredEntity] = useState<string | null>(null);

  // ERD entity CRUD modal state
  const [entityModal, setEntityModal] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    entityName?: string;
    nosqlTab?: 'schema' | 'documents';
  }>({ open: false, mode: 'create' });
  const [confirmDeleteEntity, setConfirmDeleteEntity] = useState<string | null>(null);
  const [erdFeedback, setErdFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Bidirectional DBML editor state
  const [dbmlText, setDbmlText] = useState<string>(() => projectToDbml(project));
  const [dbmlAllowDrop, setDbmlAllowDrop] = useState(false);
  const [dbmlApplying, setDbmlApplying] = useState(false);
  const [dbmlFeedback, setDbmlFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const dbmlFileInputRef = useRef<HTMLInputElement | null>(null);
  const lastDbmlSchemaKeyRef = useRef<string>('');

  // Script inspector & manual builder state
  const scripts: DbScriptObject[] = useMemo(() => project.scripts || [], [project.scripts]);
  const [scriptFilter, setScriptFilter] = useState<'all' | DbScriptKind>('all');
  const [selectedScriptId, setSelectedScriptId] = useState<string>(scripts[0]?.id || '');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [scriptEditorMode, setScriptEditorMode] = useState<'view' | 'create' | 'edit'>('view');
  const [editingScriptId, setEditingScriptId] = useState<string | null>(null);
  const [scriptKindDraft, setScriptKindDraft] = useState<DbScriptKind>('view');
  const [scriptNameDraft, setScriptNameDraft] = useState('');
  const [scriptTargetDraft, setScriptTargetDraft] = useState('');
  const [scriptTimingDraft, setScriptTimingDraft] = useState('AFTER INSERT');
  const [scriptDescDraft, setScriptDescDraft] = useState('');
  const [scriptDefDraft, setScriptDefDraft] = useState('');
  const [scriptSaving, setScriptSaving] = useState(false);
  const [scriptFeedback, setScriptFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDeleteScriptId, setConfirmDeleteScriptId] = useState<string | null>(null);

  // AI Schema Collaboration Panel state
  const [aiPanelOpen, setAiPanelOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : true,
  );
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [execFeedback, setExecFeedback] = useState<{ msgId: string; text: string; ok: boolean } | null>(null);
  const [aiMessages, setAiMessages] = useState<AiChatMessage[]>([
    {
      id: 'schema-welcome',
      role: 'assistant',
      createdAt: new Date().toISOString(),
      content:
        'Mari diskusikan arsitektur skema Anda. Saya bisa menganalisis relasi 1:1, 1:N, N:M serta membuat Procedure, Trigger, View (SQL) atau Validator & Index (NoSQL).',
    },
  ]);

  const dragRef = useRef<{
    name: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  useEffect(() => {
    const next: Record<string, { x: number; y: number }> = {};
    initialNodes.forEach((n) => {
      next[n.name] = n.position;
    });
    setPositions(next);
    setHoveredEntity(null);
  }, [initialNodes]);

  useEffect(() => {
    setScriptFilter('all');
    setSelectedScriptId((prev) =>
      scripts.some((s) => s.id === prev) ? prev : scripts[0]?.id || '',
    );
  }, [project.id, project.mode, scripts]);

  useEffect(() => {
    setScriptEditorMode('view');
    setConfirmDeleteScriptId(null);
    setScriptFeedback(null);
  }, [project.id, project.mode]);

  // Keep DBML editor synced when project schema entities/columns change (avoid wiping pasted DBML on row/script edits)
  const dbmlSchemaKey = useMemo(() => {
    const sqlSig = project.tables
      .map(
        (t) =>
          `${t.name}(${t.columns
            .map(
              (c) =>
                `${c.name}:${c.type}:${c.primaryKey ? 1 : 0}:${c.unique ? 1 : 0}:${c.references?.table || ''}.${c.references?.column || ''}`,
            )
            .join(',')})`,
      )
      .join('|');
    const nosqlSig = project.collections
      .map(
        (c) =>
          `${c.name}(${(c.fieldSchema || []).map((f) => `${f.name}:${f.type}:${f.refCollection || ''}`).join(',')})`,
      )
      .join('|');
    return `${project.id}:${project.mode}:${sqlSig}:${nosqlSig}`;
  }, [project.id, project.mode, project.tables, project.collections]);

  useEffect(() => {
    if (lastDbmlSchemaKeyRef.current !== dbmlSchemaKey) {
      lastDbmlSchemaKeyRef.current = dbmlSchemaKey;
      setDbmlText(projectToDbml(project));
      setConfirmDeleteEntity(null);
    }
  }, [dbmlSchemaKey, project]);

  useEffect(() => {
    if (!pendingEntityAction) return;
    setEntityModal({
      open: true,
      mode: pendingEntityAction.mode,
      entityName: pendingEntityAction.entityName,
      nosqlTab: 'schema',
    });
  }, [pendingEntityAction]);

  const dbmlPreview = useMemo(() => {
    try {
      const parsed = parseDbml(dbmlText);
      const plan = planDbmlSync(parsed, project, dbmlAllowDrop);
      return { parsed, plan, error: null as string | null };
    } catch (err) {
      return {
        parsed: null,
        plan: null,
        error: err instanceof Error ? err.message : 'Sintaks DBML tidak valid.',
      };
    }
  }, [dbmlText, project, dbmlAllowDrop]);

  const handleDeleteEntity = async (name: string) => {
    const res =
      project.mode === 'sql'
        ? await onMutateSqlSchema({ action: 'dropTable', tableName: name })
        : await onMutateNoSqlSchema({ action: 'dropCollection', collectionName: name });
    setConfirmDeleteEntity(null);
    setErdFeedback({ ok: res.ok, text: res.message });
  };

  const handleOpenDbmlFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      setDbmlText(content);
      setDbmlFeedback({
        ok: true,
        text: `File "${file.name}" dimuat. Periksa pratinjau di kanan lalu klik "Terapkan DBML ke Database & ERD".`,
      });
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleDownloadDbml = () => {
    const blob = new Blob([dbmlText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.name.toLowerCase().replace(/[^a-z0-9]+/gi, '_') || 'schema'}.dbml`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleApplyDbml = async () => {
    if (!dbmlPreview.plan || dbmlApplying) return;
    setDbmlApplying(true);
    setDbmlFeedback(null);
    try {
      const plan = dbmlPreview.plan;
      if (project.mode === 'sql') {
        const res = await onMutateSqlSchema({
          action: 'applyDbmlPlan',
          createTables: plan.createTables,
          addColumns: plan.addColumns,
          updateColumns: plan.updateColumns,
          dropTables: plan.dropTables,
        });
        setDbmlFeedback({ ok: res.ok, text: res.message });
        return;
      }

      // NoSQL DBML apply: create new collections, append new fields, optionally drop removed collections
      let changes = 0;
      for (const dropName of plan.nosqlDropCollections) {
        const r = await onMutateNoSqlSchema({ action: 'dropCollection', collectionName: dropName });
        if (!r.ok) {
          setDbmlFeedback({ ok: false, text: r.message });
          return;
        }
        changes++;
      }
      for (const colSpec of plan.nosqlCreateCollections) {
        const r = await onMutateNoSqlSchema({
          action: 'createCollection',
          collectionName: colSpec.name,
          fields: colSpec.fields,
        });
        if (!r.ok) {
          setDbmlFeedback({ ok: false, text: r.message });
          return;
        }
        changes++;
      }
      for (const addSpec of plan.nosqlAddFields) {
        const existingCol = project.collections.find((c) => c.name === addSpec.collectionName);
        const mergedFields = [...(existingCol?.fieldSchema || []), ...addSpec.fields];
        const r = await onMutateNoSqlSchema({
          action: 'updateCollection',
          collectionName: addSpec.collectionName,
          fields: mergedFields,
          addFields: addSpec.fields.map((f) => ({
            name: f.name,
            defaultValue: buildDefaultNoSqlValue(f),
          })),
        });
        if (!r.ok) {
          setDbmlFeedback({ ok: false, text: r.message });
          return;
        }
        changes++;
      }
      setDbmlFeedback({
        ok: true,
        text:
          changes > 0
            ? `DBML diterapkan ke koleksi NoSQL (${changes} perubahan).`
            : 'Skema koleksi NoSQL sudah sinkron dengan DBML.',
      });
    } finally {
      setDbmlApplying(false);
    }
  };

  const nodes: SchemaEntityNode[] = useMemo(
    () =>
      initialNodes.map((n) => ({
        ...n,
        position: positions[n.name] || n.position,
      })),
    [initialNodes, positions],
  );

  const detectedRelations = useMemo(
    () =>
      project.mode === 'sql' ? detectSqlRelations(project) : detectNoSqlRelations(project),
    [project],
  );

  const renderedRelations = useMemo(() => {
    return detectedRelations
      .map((rel) => {
        const fromNode = nodes.find((n) => n.name === rel.fromTable);
        const toNode = nodes.find((n) => n.name === rel.toTable);
        if (!fromNode || !toNode) return null;
        const fromFieldIndex = Math.max(
          0,
          fromNode.fields.findIndex((f) => f.name === rel.fromColumn),
        );
        const toFieldIndex = Math.max(
          0,
          toNode.fields.findIndex((f) => f.name === rel.toColumn),
        );
        return {
          ...rel,
          fromNode,
          fromFieldIndex,
          toNode,
          toFieldIndex,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
  }, [detectedRelations, nodes]);

  const filteredScripts = useMemo(() => {
    if (scriptFilter === 'all') return scripts;
    return scripts.filter((s) => s.kind === scriptFilter);
  }, [scripts, scriptFilter]);

  const activeScript = useMemo(
    () =>
      filteredScripts.find((s) => s.id === selectedScriptId) ||
      filteredScripts[0] ||
      null,
    [filteredScripts, selectedScriptId],
  );

  const availableScriptKinds: DbScriptKind[] =
    project.mode === 'sql'
      ? ['procedure', 'function', 'trigger', 'view']
      : ['validator', 'index', 'pipeline', 'view'];

  const openCreateScript = (kindOverride?: DbScriptKind) => {
    const defaultKind =
      kindOverride || (scriptFilter !== 'all' ? scriptFilter : availableScriptKinds[0]);
    const defaultTarget =
      project.mode === 'sql'
        ? project.tables[0]?.name || ''
        : project.collections[0]?.name || '';
    const defaultName = `custom_${defaultKind}_${scripts.length + 1}`;
    const tpl = buildScriptTemplate(
      project.mode,
      project.engine,
      defaultKind,
      defaultName,
      defaultTarget,
      'AFTER INSERT',
    );
    setEditingScriptId(null);
    setScriptKindDraft(defaultKind);
    setScriptNameDraft(defaultName);
    setScriptTargetDraft(defaultTarget);
    setScriptTimingDraft('AFTER INSERT');
    setScriptDescDraft(tpl.description);
    setScriptDefDraft(tpl.definition);
    setScriptEditorMode('create');
    setScriptFeedback(null);
  };

  const openEditScript = (scr: DbScriptObject) => {
    setEditingScriptId(scr.id);
    setScriptKindDraft(scr.kind);
    setScriptNameDraft(scr.name);
    setScriptTargetDraft(scr.targetTable || '');
    setScriptTimingDraft(scr.timing || 'AFTER INSERT');
    setScriptDescDraft(scr.description || '');
    setScriptDefDraft(scr.definition);
    setScriptEditorMode('edit');
    setScriptFeedback(null);
  };

  const handleLoadScriptTemplate = () => {
    const tpl = buildScriptTemplate(
      project.mode,
      project.engine,
      scriptKindDraft,
      scriptNameDraft,
      scriptTargetDraft,
      scriptTimingDraft,
    );
    setScriptDefDraft(tpl.definition);
    if (!scriptDescDraft.trim()) setScriptDescDraft(tpl.description);
  };

  const handleSaveManualScript = async (executeOnServer: boolean) => {
    if (!onMutateScript) {
      setScriptFeedback({ ok: false, text: 'Handler penyimpanan skrip belum tersedia.' });
      return;
    }
    if (!scriptNameDraft.trim() || !scriptDefDraft.trim()) {
      setScriptFeedback({ ok: false, text: 'Nama objek dan definisi skrip wajib diisi.' });
      return;
    }
    setScriptSaving(true);
    setScriptFeedback(null);
    try {
      const nextId = editingScriptId || `scr-${scriptKindDraft}-${Date.now().toString(36)}`;
      const scriptObj: DbScriptObject = {
        id: nextId,
        name: scriptNameDraft.trim(),
        kind: scriptKindDraft,
        targetTable: scriptTargetDraft.trim() || undefined,
        timing: scriptKindDraft === 'trigger' ? scriptTimingDraft.trim() || 'AFTER INSERT' : undefined,
        language: project.mode === 'sql' ? 'sql' : 'json',
        description: scriptDescDraft.trim() || undefined,
        definition: scriptDefDraft,
      };
      const res = await onMutateScript({
        action: 'saveScript',
        script: scriptObj,
        executeOnServer,
      });
      setScriptFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        setSelectedScriptId(nextId);
        setScriptEditorMode('view');
      }
    } finally {
      setScriptSaving(false);
    }
  };

  const handleDeleteManualScript = async (scr: DbScriptObject) => {
    if (!onMutateScript) return;
    setScriptSaving(true);
    setScriptFeedback(null);
    try {
      const res = await onMutateScript({
        action: 'deleteScript',
        scriptId: scr.id,
        name: scr.name,
        kind: scr.kind,
        targetTable: scr.targetTable,
        dropOnServer: project.source === 'server',
      });
      setScriptFeedback({ ok: res.ok, text: res.message });
      setConfirmDeleteScriptId(null);
      if (res.ok && editingScriptId === scr.id) {
        setScriptEditorMode('view');
      }
    } finally {
      setScriptSaving(false);
    }
  };

  const canvasBounds = useMemo(() => {
    let maxRight = 1040;
    let maxBottom = 640;
    for (const n of nodes) {
      const right = n.position.x + NODE_WIDTH + 120;
      const bottom = n.position.y + estimateErdCardHeight(n.fields.length) + 120;
      if (right > maxRight) maxRight = right;
      if (bottom > maxBottom) maxBottom = bottom;
    }
    return { width: maxRight, height: maxBottom };
  }, [nodes]);

  const handlePointerDown = (e: React.PointerEvent, nodeName: string) => {
    if (e.button !== 0) return;
    const nodeFallback = nodes.find((n) => n.name === nodeName)?.position;
    const pos = positions[nodeName] || nodeFallback || { x: 40, y: 40 };
    dragRef.current = {
      name: nodeName,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
    };
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // ignore pointer capture fallback in synthetic tests
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const safeZoom = zoom > 0 ? zoom : 1;
    const dx = (e.clientX - drag.startX) / safeZoom;
    const dy = (e.clientY - drag.startY) / safeZoom;
    const nextX = Math.max(24, Math.round(drag.origX + dx));
    const nextY = Math.max(24, Math.round(drag.origY + dy));
    const name = drag.name;
    setPositions((prev) => ({
      ...prev,
      [name]: { x: nextX, y: nextY },
    }));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const resetLayout = () => {
    setPositions(computeErdLayout(nodes, detectedRelations));
    setZoom(1);
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const schemaSummaryForAi = useMemo(() => {
    const entitiesStr =
      project.mode === 'sql'
        ? project.tables
            .map(
              (t) =>
                `Tabel ${t.name} (${t.rowCount ?? t.rows.length} baris): ${t.columns
                  .map(
                    (c) =>
                      `${c.name} ${c.type}${c.primaryKey ? ' PK' : ''}${c.unique ? ' UQ' : ''}${
                        c.references ? ` FK->${c.references.table}.${c.references.column}` : ''
                      }`,
                  )
                  .join(', ')}`,
            )
            .join('\n')
        : project.collections
            .map((c) => {
              const sample = c.documents[0] ? JSON.stringify(c.documents[0]) : '{}';
              return `Koleksi ${c.name} (${c.documentCount ?? c.documents.length} dok). Contoh: ${sample}`;
            })
            .join('\n');

    const relStr =
      detectedRelations.length > 0
        ? `Relasi terdeteksi:\n${detectedRelations
            .map(
              (r) =>
                `- ${r.fromTable}.${r.fromColumn} -> ${r.toTable}.${r.toColumn} [${r.cardinality}]`,
            )
            .join('\n')}`
        : 'Belum ada relasi FK/referensi terdeteksi.';

    return `${entitiesStr}\n${relStr}`;
  }, [project, detectedRelations]);

  const scriptsSummaryForAi = useMemo(() => {
    if (scripts.length === 0) return 'Belum ada procedure, trigger, view, atau validator.';
    return scripts
      .map(
        (s) =>
          `[${s.kind.toUpperCase()}] ${s.name}${s.targetTable ? ` (target: ${s.targetTable})` : ''}: ${s.definition.slice(0, 260)}`,
      )
      .join('\n');
  }, [scripts]);

  const sendSchemaPrompt = async (override?: string) => {
    const text = (override ?? aiPrompt).trim();
    if (!text || aiLoading) return;

    const userMsg: AiChatMessage = {
      id: `su-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };
    const nextHistory = [...aiMessages, userMsg];
    setAiMessages(nextHistory);
    if (!override) setAiPrompt('');
    setAiPanelOpen(true);
    setAiLoading(true);

    try {
      const res = await apiFetch('/api/ai/assist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: 'schema',
          prompt: text,
          mode: project.mode,
          engine: project.engine || project.mode,
          schemaSummary: schemaSummaryForAi,
          scriptsSummary: scriptsSummaryForAi,
          history: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          aiConfig,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        setAiMessages((prev) => [
          ...prev,
          {
            id: `sa-err-${Date.now()}`,
            role: 'assistant',
            content: data.error || 'Gagal memproses kolaborasi skema dengan AI.',
            error: data.error || 'Error',
            createdAt: new Date().toISOString(),
          },
        ]);
      } else {
        setAiMessages((prev) => [
          ...prev,
          {
            id: `sa-${Date.now()}`,
            role: 'assistant',
            content: data.explanation || 'Analisis skema selesai.',
            schemaAdvice: data.schemaAdvice,
            createdAt: new Date().toISOString(),
          },
        ]);
      }
    } catch (err) {
      setAiMessages((prev) => [
        ...prev,
        {
          id: `sa-net-${Date.now()}`,
          role: 'assistant',
          content: err instanceof Error ? err.message : 'Gagal menghubungi server AI.',
          error: 'Network error',
          createdAt: new Date().toISOString(),
        },
      ]);
    } finally {
      setAiLoading(false);
    }
  };

  const quickCollabPrompts =
    project.mode === 'sql'
      ? [
          'Jelaskan relasi 1:1, 1:N, dan N:M pada skema ini',
          'Buatkan trigger audit atau view ringkasan penjualan',
          'Rancang stored procedure / index untuk performa join',
        ]
      : [
          'Evaluasi kardinalitas 1:1, 1:N, dan N:M (Embed vs Reference)',
          'Buatkan skrip $jsonSchema validator & unique index',
          'Susun aggregation pipeline untuk laporan relasi antar koleksi',
        ];

  const getCardinalityColor = (c: RelationCardinality) => {
    if (c === '1:1') return '#10b981';
    if (c === 'N:M') return '#f59e0b';
    return 'var(--accent-primary)';
  };

  return (
    <div className="flex h-full overflow-hidden relative">
      {/* Main Left Area: Header + ERD / Scripts */}
      <div className="flex-1 flex flex-col min-w-0 h-full p-4 lg:p-6 gap-4 overflow-hidden">
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <div
                className="inline-flex items-center gap-1 p-1 rounded-lg border"
                style={{
                  backgroundColor: 'var(--surface-panel)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <button
                  type="button"
                  onClick={() => onChangeSubView('erd')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer"
                  style={{
                    backgroundColor: subView === 'erd' ? 'var(--accent-soft)' : 'transparent',
                    color: subView === 'erd' ? 'var(--accent-text)' : 'var(--text-secondary)',
                  }}
                >
                  <GitFork className="w-3.5 h-3.5" />
                  <span>Diagram ERD &amp; Relasi</span>
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSubView('dbml')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer"
                  style={{
                    backgroundColor: subView === 'dbml' ? 'var(--accent-soft)' : 'transparent',
                    color: subView === 'dbml' ? 'var(--accent-text)' : 'var(--text-secondary)',
                  }}
                >
                  <Code2 className="w-3.5 h-3.5" />
                  <span>Script DBML</span>
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSubView('scripts')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer"
                  style={{
                    backgroundColor: subView === 'scripts' ? 'var(--accent-soft)' : 'transparent',
                    color: subView === 'scripts' ? 'var(--accent-text)' : 'var(--text-secondary)',
                  }}
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  <span>
                    {project.mode === 'sql'
                      ? `Skrip DB (${scripts.length})`
                      : `Validator & Index (${scripts.length})`}
                  </span>
                </button>
              </div>
            </div>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {nodes.length} entitas · {detectedRelations.length} relasi (1:1 / 1:N / N:M) ·{' '}
              {scripts.length} skrip objek
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {subView === 'erd' && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setEntityModal({ open: true, mode: 'create', nosqlTab: 'schema' })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white rounded-lg hover:opacity-90 cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{project.mode === 'sql' ? 'Tambah Tabel' : 'Tambah Koleksi'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.1).toFixed(2))))}
                  aria-label="Perkecil diagram"
                  className="p-2 rounded-lg border hover:opacity-80 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span
                  className="px-1.5 text-xs font-mono-tabular"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.1).toFixed(2))))}
                  aria-label="Perbesar diagram"
                  className="p-2 rounded-lg border hover:opacity-80 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={resetLayout}
                  title="Rapikan tata letak kartu ERD otomatis"
                  className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-lg border hover:opacity-80 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span>Rapikan Layout</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setAiPanelOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer"
              style={{
                backgroundColor: aiPanelOpen ? 'var(--accent-soft)' : 'var(--surface-panel)',
                borderColor: aiPanelOpen ? 'var(--accent-primary)' : 'var(--border-hairline)',
                color: aiPanelOpen ? 'var(--accent-text)' : 'var(--text-primary)',
              }}
            >
              <MessageSquareCode className="w-3.5 h-3.5" />
              <span>Kolaborasi AI</span>
            </button>
          </div>
        </div>

        {erdFeedback && subView === 'erd' && (
          <div
            className={`px-3.5 py-2 rounded-lg border text-xs flex items-center justify-between gap-2 shrink-0 ${
              erdFeedback.ok
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
            }`}
          >
            <span>{erdFeedback.text}</span>
            <button
              type="button"
              onClick={() => setErdFeedback(null)}
              aria-label="Tutup notifikasi"
              className="p-0.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* SubView 1: ERD & Kardinalitas */}
        {subView === 'erd' ? (
          <div className="flex-1 flex flex-col gap-3 min-h-0">
            <div
              className="flex-1 rounded-xl border relative overflow-auto min-h-0"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                borderColor: 'var(--border-hairline)',
                backgroundImage:
                  'radial-gradient(circle, rgba(148, 163, 184, 0.22) 1px, transparent 1px)',
                backgroundSize: '20px 20px',
              }}
            >
              {nodes.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-3">
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    Belum ada {project.mode === 'sql' ? 'tabel SQL' : 'koleksi NoSQL'} pada proyek ini.
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      setEntityModal({ open: true, mode: 'create', nosqlTab: 'schema' })
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white rounded-lg hover:opacity-90 cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{project.mode === 'sql' ? 'Buat Tabel Pertama' : 'Buat Koleksi Pertama'}</span>
                  </button>
                </div>
              ) : (
                <div
                  className="relative origin-top-left"
                  style={{
                    width: `${canvasBounds.width}px`,
                    height: `${canvasBounds.height}px`,
                    transform: `scale(${zoom})`,
                  }}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                >
                  {/* Relation Connector Lines + Cardinality Labels */}
                  <svg
                    className="absolute inset-0 pointer-events-none"
                    width={canvasBounds.width}
                    height={canvasBounds.height}
                  >
                    <defs>
                      <marker
                        id="fk-arrow-accent"
                        viewBox="0 0 10 10"
                        refX="8"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent-primary)" />
                      </marker>
                      <marker
                        id="fk-arrow-1to1"
                        viewBox="0 0 10 10"
                        refX="8"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="#10b981" />
                      </marker>
                      <marker
                        id="fk-arrow-m2m"
                        viewBox="0 0 10 10"
                        refX="8"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b" />
                      </marker>
                    </defs>
                    {renderedRelations.map((rel, idx) => {
                      const geom = computeErdConnector(
                        rel.fromNode.position,
                        rel.toNode.position,
                        rel.fromFieldIndex,
                        rel.toFieldIndex,
                        idx,
                        rel.fromTable === rel.toTable,
                      );
                      const strokeColor = getCardinalityColor(rel.cardinality);
                      const markerId =
                        rel.cardinality === '1:1'
                          ? 'url(#fk-arrow-1to1)'
                          : rel.cardinality === 'N:M'
                            ? 'url(#fk-arrow-m2m)'
                            : 'url(#fk-arrow-accent)';
                      const isHighlighted =
                        !hoveredEntity ||
                        rel.fromTable === hoveredEntity ||
                        rel.toTable === hoveredEntity;

                      return (
                        <g
                          key={rel.id}
                          style={{
                            opacity: isHighlighted ? 1 : 0.22,
                            transition: 'opacity 150ms ease',
                          }}
                        >
                          <path
                            d={geom.path}
                            fill="none"
                            stroke={strokeColor}
                            strokeWidth={hoveredEntity && isHighlighted ? '2.25' : '1.75'}
                            strokeOpacity={hoveredEntity && isHighlighted ? '0.92' : '0.68'}
                            strokeDasharray={rel.kind === 'inferred' ? '5 4' : undefined}
                            markerEnd={markerId}
                          />
                          <rect
                            x={geom.labelX - 18}
                            y={geom.labelY - 10}
                            width={36}
                            height={20}
                            rx={6}
                            fill="var(--surface-panel)"
                            stroke={strokeColor}
                            strokeWidth="1.25"
                          />
                          <text
                            x={geom.labelX}
                            y={geom.labelY + 3.5}
                            textAnchor="middle"
                            fontSize="10"
                            fontWeight="700"
                            fontFamily="ui-monospace, monospace"
                            fill="var(--text-primary)"
                          >
                            {rel.cardinality}
                          </text>
                        </g>
                      );
                    })}
                  </svg>

                  {/* Entity Cards */}
                  {nodes.map((node) => {
                    const isDeleting = confirmDeleteEntity === node.name;
                    const isRelatedHovered =
                      hoveredEntity === node.name ||
                      renderedRelations.some(
                        (r) =>
                          (r.fromTable === hoveredEntity && r.toTable === node.name) ||
                          (r.toTable === hoveredEntity && r.fromTable === node.name),
                      );
                    const dimCard = Boolean(hoveredEntity && !isRelatedHovered);

                    return (
                      <div
                        key={node.name}
                        onMouseEnter={() => setHoveredEntity(node.name)}
                        onMouseLeave={() =>
                          setHoveredEntity((prev) => (prev === node.name ? null : prev))
                        }
                        style={{
                          left: `${node.position.x}px`,
                          top: `${node.position.y}px`,
                          width: `${NODE_WIDTH}px`,
                          backgroundColor: 'var(--surface-panel)',
                          borderColor:
                            hoveredEntity === node.name
                              ? 'var(--accent-primary)'
                              : 'var(--border-hairline)',
                          opacity: dimCard ? 0.58 : 1,
                          transition: 'opacity 150ms ease, border-color 150ms ease',
                        }}
                        className="group absolute rounded-xl border shadow-sm overflow-hidden"
                      >
                        <div
                          className="h-0.5 w-full"
                          style={{
                            backgroundColor:
                              node.kind === 'sql' ? 'var(--accent-primary)' : '#10b981',
                          }}
                        />

                        <div
                          onPointerDown={(e) => handlePointerDown(e, node.name)}
                          onLostPointerCapture={handlePointerUp}
                          style={{
                            height: `${ERD_CARD_HEADER_HEIGHT - 2}px`,
                            backgroundColor: 'var(--surface-subtle)',
                            borderColor: 'var(--border-hairline)',
                          }}
                          className="px-3 border-b flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing"
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            {node.kind === 'sql' ? (
                              <Table2
                                className="w-3.5 h-3.5 shrink-0"
                                style={{ color: 'var(--accent-primary)' }}
                              />
                            ) : (
                              <Braces
                                className="w-3.5 h-3.5 shrink-0"
                                style={{ color: '#10b981' }}
                              />
                            )}
                            <span
                              className="text-xs font-bold truncate"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {node.name}
                            </span>
                          </span>

                          <div
                            className="flex items-center gap-1 shrink-0"
                            onPointerDown={(e) => e.stopPropagation()}
                          >
                            {isDeleting ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteEntity(node.name)}
                                  className="px-2 py-0.5 text-[10px] font-semibold text-white bg-red-600 rounded cursor-pointer"
                                >
                                  Hapus
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteEntity(null)}
                                  className="px-1.5 py-0.5 text-[10px] rounded cursor-pointer"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  Batal
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onInspectEntity(node.name)}
                                  title="Lihat data di Query & Data"
                                  className="text-[11px] font-semibold hover:underline shrink-0 cursor-pointer mr-0.5 font-mono-tabular"
                                  style={{ color: 'var(--accent-primary)' }}
                                >
                                  {node.rowCount}
                                </button>
                                {node.kind === 'nosql' && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setEntityModal({
                                        open: true,
                                        mode: 'edit',
                                        entityName: node.name,
                                        nosqlTab: 'documents',
                                      })
                                    }
                                    aria-label={`Kelola dokumen ${node.name}`}
                                    title="Kelola Dokumen JSON"
                                    className="p-1 rounded hover:bg-slate-500/10 cursor-pointer"
                                    style={{ color: 'var(--text-secondary)' }}
                                  >
                                    <FileJson2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEntityModal({
                                      open: true,
                                      mode: 'edit',
                                      entityName: node.name,
                                      nosqlTab: 'schema',
                                    })
                                  }
                                  aria-label={`Edit ${node.name}`}
                                  title={`Edit ${node.name}`}
                                  className="p-1 rounded hover:bg-slate-500/10 cursor-pointer"
                                  style={{ color: 'var(--text-secondary)' }}
                                >
                                  <Pencil className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteEntity(node.name)}
                                  aria-label={`Hapus ${node.name}`}
                                  title={`Hapus ${node.name}`}
                                  className="p-1 rounded hover:text-red-500 cursor-pointer"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="divide-y pb-2" style={{ borderColor: 'var(--border-hairline)' }}>
                          {node.fields.map((field) => {
                            const hasInlineLength = /\([^)]+\)/.test(field.type);
                            const typeLabel =
                              !hasInlineLength && field.length
                                ? `${field.type}(${field.length})`
                                : !hasInlineLength && field.maxObservedLength
                                  ? `${field.type} · max ${field.maxObservedLength}`
                                  : field.type;

                            return (
                              <div
                                key={field.name}
                                style={{
                                  height: `${ERD_FIELD_ROW_HEIGHT}px`,
                                  borderColor: 'var(--border-hairline)',
                                }}
                                className="px-3 flex items-center justify-between gap-2 text-[11px]"
                              >
                                <span className="flex items-center gap-1.5 min-w-0">
                                  {field.isPrimaryKey && (
                                    <KeyRound className="w-3 h-3 text-amber-600 shrink-0" />
                                  )}
                                  {field.foreignKey && (
                                    <Link2
                                      className="w-3 h-3 shrink-0"
                                      style={{ color: 'var(--accent-primary)' }}
                                    />
                                  )}
                                  <span
                                    className="font-mono-tabular truncate"
                                    style={{
                                      color: 'var(--text-primary)',
                                      fontWeight: field.isPrimaryKey ? 600 : 400,
                                    }}
                                  >
                                    {field.name}
                                  </span>
                                </span>
                                <span className="flex items-center gap-1.5 shrink-0">
                                  {field.isUnique && !field.isPrimaryKey && (
                                    <span className="text-[9px] font-mono-tabular font-semibold text-emerald-600 dark:text-emerald-400">
                                      UQ
                                    </span>
                                  )}
                                  {field.foreignKey?.cardinality && (
                                    <span
                                      className="text-[9px] font-mono-tabular font-semibold"
                                      style={{
                                        color: getCardinalityColor(field.foreignKey.cardinality),
                                      }}
                                    >
                                      {field.foreignKey.cardinality}
                                    </span>
                                  )}
                                  <span
                                    className="font-mono-tabular text-[10px]"
                                    style={{ color: 'var(--text-muted)' }}
                                  >
                                    {typeLabel}
                                  </span>
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Compact Cardinality Strip */}
            {detectedRelations.length > 0 && (
              <div
                className="rounded-xl border px-3.5 py-2.5 flex items-center gap-3 overflow-x-auto shrink-0"
                style={{
                  backgroundColor: 'var(--surface-panel)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <span
                  className="text-[11px] font-semibold whitespace-nowrap shrink-0"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Kardinalitas:
                </span>
                {detectedRelations.map((rel) => (
                  <span
                    key={rel.id}
                    className="inline-flex items-center gap-1.5 text-[11px] font-mono-tabular whitespace-nowrap shrink-0"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <span>
                      {rel.fromTable}.{rel.fromColumn} → {rel.toTable}.{rel.toColumn}
                    </span>
                    <strong style={{ color: getCardinalityColor(rel.cardinality) }}>
                      ({rel.cardinality})
                    </strong>
                  </span>
                ))}
              </div>
            )}
          </div>
        ) : subView === 'dbml' ? (
          /* SubView 2: Bidirectional DBML Script Editor & Sync */
          <div className="flex-1 flex flex-col lg:flex-row gap-4 min-h-0 overflow-hidden">
            <div
              className="flex-1 rounded-xl border flex flex-col overflow-hidden min-h-[260px]"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <div
                className="px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <div>
                  <h3 className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                    Editor Script DBML (Dua Arah ↔ ERD &amp; dbdiagram.io)
                  </h3>
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Buka file <code className="font-mono-tabular">.dbml</code> atau tempel skrip dari dbdiagram.io (mendukung{' '}
                    <code className="font-mono-tabular">Enum</code>, <code className="font-mono-tabular">as Alias</code>, <code className="font-mono-tabular">Ref</code>, <code className="font-mono-tabular">indexes</code>).
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    ref={dbmlFileInputRef}
                    type="file"
                    accept=".dbml,.txt"
                    onChange={handleOpenDbmlFile}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => dbmlFileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Buka .dbml</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadDbml}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Unduh .dbml</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDbmlText(DBDIAGRAM_SAMPLE_TEMPLATE);
                      setDbmlFeedback({
                        ok: true,
                        text: 'Contoh DBML dbdiagram.io dimuat ke editor.',
                      });
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <Code2 className="w-3.5 h-3.5" />
                    <span>Contoh dbdiagram.io</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDbmlText(projectToDbml(project));
                      setDbmlFeedback(null);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Muat dari ERD</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy('dbml-copy', dbmlText)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {copiedId === 'dbml-copy' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedId === 'dbml-copy' ? 'Tersalin' : 'Salin DBML'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={dbmlApplying || Boolean(dbmlPreview.error) || !dbmlPreview.plan}
                    onClick={() => void handleApplyDbml()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white rounded-lg disabled:opacity-50 cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>
                      {dbmlApplying ? 'Menerapkan...' : 'Terapkan DBML ke Database & ERD'}
                    </span>
                  </button>
                </div>
              </div>

              {dbmlFeedback && (
                <div
                  className={`mx-4 mt-3 px-3 py-2 rounded-lg border text-xs ${
                    dbmlFeedback.ok
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                  }`}
                >
                  {dbmlFeedback.text}
                </div>
              )}

              <textarea
                aria-label="Editor script DBML"
                value={dbmlText}
                onChange={(e) => setDbmlText(e.target.value)}
                spellCheck={false}
                className="flex-1 w-full p-4 text-xs font-mono-tabular leading-relaxed resize-none outline-none bg-transparent"
                style={{ color: 'var(--text-primary)' }}
              />

              <div
                className="px-4 py-2 border-t flex items-center justify-between gap-2 text-[11px]"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-secondary)',
                }}
              >
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dbmlAllowDrop}
                    onChange={(e) => setDbmlAllowDrop(e.target.checked)}
                  />
                  <span>
                    Hapus {project.mode === 'sql' ? 'tabel' : 'koleksi'} yang tidak tercantum di DBML
                  </span>
                </label>
                <span className="font-mono-tabular" style={{ color: 'var(--text-muted)' }}>
                  {dbmlPreview.parsed?.tables.length ?? 0} entitas ·{' '}
                  {dbmlPreview.parsed?.relations.length ?? 0} relasi
                  {(dbmlPreview.parsed?.enums?.length ?? 0) > 0
                    ? ` · ${dbmlPreview.parsed!.enums!.length} enum`
                    : ''}
                </span>
              </div>
            </div>

            {/* Right DBML Diff & DDL Preview */}
            <div
              className="lg:w-80 shrink-0 rounded-xl border flex flex-col overflow-hidden"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <div
                className="px-4 py-2.5 border-b"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <h4 className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                  Pratinjau Perubahan Skema
                </h4>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
                {dbmlPreview.error ? (
                  <div className="p-3 rounded-lg border border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400">
                    {dbmlPreview.error}
                  </div>
                ) : dbmlPreview.plan ? (
                  <>
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div
                        className="p-2 rounded-lg border"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      >
                        <div className="text-sm font-bold font-mono-tabular" style={{ color: 'var(--accent-primary)' }}>
                          +
                          {project.mode === 'sql'
                            ? dbmlPreview.plan.createTables.length
                            : dbmlPreview.plan.nosqlCreateCollections.length}
                        </div>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {project.mode === 'sql' ? 'Tabel Baru' : 'Koleksi Baru'}
                        </div>
                      </div>
                      <div
                        className="p-2 rounded-lg border"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      >
                        <div className="text-sm font-bold font-mono-tabular text-emerald-600 dark:text-emerald-400">
                          +
                          {project.mode === 'sql'
                            ? dbmlPreview.plan.addColumns.length + dbmlPreview.plan.updateColumns.length
                            : dbmlPreview.plan.nosqlAddFields.reduce((s, a) => s + a.fields.length, 0)}
                        </div>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {project.mode === 'sql' ? 'Kolom +/Ubah' : 'Field Baru'}
                        </div>
                      </div>
                      <div
                        className="p-2 rounded-lg border"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      >
                        <div className="text-sm font-bold font-mono-tabular text-red-600 dark:text-red-400">
                          -
                          {project.mode === 'sql'
                            ? dbmlPreview.plan.dropTables.length
                            : dbmlPreview.plan.nosqlDropCollections.length}
                        </div>
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          Dihapus
                        </div>
                      </div>
                    </div>

                    {dbmlPreview.parsed && dbmlPreview.parsed.warnings.length > 0 && (
                      <div className="p-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-700 dark:text-amber-300 space-y-1">
                        <div className="font-semibold">
                          Catatan Parser ({dbmlPreview.parsed.warnings.length}):
                        </div>
                        <ul className="list-disc pl-4 space-y-0.5">
                          {dbmlPreview.parsed.warnings.slice(0, 4).map((w, i) => (
                            <li key={i}>{w}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {project.mode === 'sql' ? (
                      <div className="space-y-1.5">
                        <span className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                          DDL SQL yang Akan Dijalankan:
                        </span>
                        {dbmlPreview.plan.sqlStatements.length === 0 ? (
                          <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            Skema SQL sudah sinkron. Tambahkan blok{' '}
                            <code className="font-mono-tabular">Table ...</code> atau kolom baru di
                            DBML untuk melihat pratinjau DDL.
                          </p>
                        ) : (
                          <pre
                            className="p-2.5 rounded-lg border text-[11px] font-mono-tabular whitespace-pre-wrap overflow-x-auto"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              borderColor: 'var(--border-hairline)',
                            }}
                          >
                            {dbmlPreview.plan.sqlStatements.join('\n\n')}
                          </pre>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <span className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                          Rencana Koleksi NoSQL:
                        </span>
                        {dbmlPreview.plan.nosqlCreateCollections.map((c) => (
                          <div
                            key={c.name}
                            className="p-2.5 rounded-lg border text-[11px]"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              borderColor: 'var(--border-hairline)',
                            }}
                          >
                            <div className="font-bold font-mono-tabular">+ Koleksi {c.name}</div>
                            <div style={{ color: 'var(--text-muted)' }}>
                              {c.fields.map((f) => `${f.name}:${f.type}${f.length ? `(${f.length})` : ''}`).join(', ')}
                            </div>
                          </div>
                        ))}
                        {dbmlPreview.plan.nosqlAddFields.map((a) => (
                          <div
                            key={a.collectionName}
                            className="p-2.5 rounded-lg border text-[11px]"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              borderColor: 'var(--border-hairline)',
                            }}
                          >
                            <div className="font-bold font-mono-tabular">~ {a.collectionName}</div>
                            <div style={{ color: 'var(--text-muted)' }}>
                              +{a.fields.map((f) => f.name).join(', ')}
                            </div>
                          </div>
                        ))}
                        {dbmlPreview.plan.nosqlCreateCollections.length === 0 &&
                          dbmlPreview.plan.nosqlAddFields.length === 0 &&
                          dbmlPreview.plan.nosqlDropCollections.length === 0 && (
                            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              Koleksi NoSQL sudah sinkron dengan skrip DBML.
                            </p>
                          )}
                      </div>
                    )}
                  </>
                ) : null}
              </div>
            </div>
          </div>
        ) : (
          /* SubView 3: Procedure, Function, Trigger, View / Validator, Index, Pipeline, View */
          <div className="flex-1 flex flex-col lg:flex-row gap-4 min-h-0 overflow-hidden">
            {/* Script List */}
            <div
              className="lg:w-72 shrink-0 rounded-xl border flex flex-col overflow-hidden"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <div
                className="px-3 py-2 border-b flex items-center justify-between gap-2"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                  {project.mode === 'sql'
                    ? 'Objek Skrip SQL'
                    : project.engine === 'redis'
                      ? 'Aturan & Skrip Redis'
                      : 'Validator, Index & View'}
                </span>
                <button
                  type="button"
                  onClick={() => openCreateScript()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white rounded-md hover:opacity-90 cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                >
                  <Plus className="w-3 h-3" />
                  <span>Buat Skrip</span>
                </button>
              </div>

              <div
                className="p-2.5 border-b flex flex-wrap gap-1"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setScriptFilter('all')}
                  className="px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer"
                  style={{
                    backgroundColor:
                      scriptFilter === 'all' ? 'var(--accent-soft)' : 'transparent',
                    color:
                      scriptFilter === 'all' ? 'var(--accent-text)' : 'var(--text-secondary)',
                  }}
                >
                  Semua ({scripts.length})
                </button>
                {availableScriptKinds.map((kind) => {
                  const count = scripts.filter((s) => s.kind === kind).length;
                  return (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => setScriptFilter(kind)}
                      className="px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer"
                      style={{
                        backgroundColor:
                          scriptFilter === kind ? 'var(--accent-soft)' : 'transparent',
                        color:
                          scriptFilter === kind
                            ? 'var(--accent-text)'
                            : 'var(--text-secondary)',
                      }}
                    >
                      {SCRIPT_KIND_LABELS[kind]} ({count})
                    </button>
                  );
                })}
              </div>

              <div className="flex-1 overflow-y-auto divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {filteredScripts.length === 0 ? (
                  <div className="p-5 text-xs space-y-2.5" style={{ color: 'var(--text-muted)' }}>
                    <p>
                      Belum ada {project.mode === 'sql' ? 'procedure, function, trigger, atau view' : 'validator, index, pipeline, atau view'} tersimpan.
                    </p>
                    <div className="flex flex-col gap-1.5 items-start">
                      <button
                        type="button"
                        onClick={() => openCreateScript()}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold hover:underline cursor-pointer"
                        style={{ color: 'var(--accent-primary)' }}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Buat Skrip Manual</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          sendSchemaPrompt(
                            project.mode === 'sql'
                              ? 'Buatkan contoh Trigger dan View yang berguna untuk skema ini'
                              : 'Buatkan skrip $jsonSchema validator, Index, dan View pipeline untuk koleksi di skema ini',
                          )
                        }
                        className="inline-flex items-center gap-1.5 text-xs font-medium hover:underline cursor-pointer"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Minta AI buatkan skrip</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  filteredScripts.map((scr) => {
                    const isSelected = scriptEditorMode === 'view' && activeScript?.id === scr.id;
                    return (
                      <button
                        key={scr.id}
                        type="button"
                        onClick={() => {
                          setSelectedScriptId(scr.id);
                          setScriptEditorMode('view');
                          setConfirmDeleteScriptId(null);
                        }}
                        className="w-full text-left p-3 space-y-1 transition-colors hover:bg-slate-500/5 cursor-pointer"
                        style={{
                          backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="text-xs font-semibold truncate"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {scr.name}
                          </span>
                          <span
                            className="text-[10px] font-mono-tabular uppercase shrink-0"
                            style={{ color: 'var(--accent-primary)' }}
                          >
                            {SCRIPT_KIND_LABELS[scr.kind]}
                          </span>
                        </div>
                        {(scr.targetTable || scr.timing) && (
                          <div
                            className="text-[11px] font-mono-tabular truncate"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {[scr.targetTable, scr.timing].filter(Boolean).join(' · ')}
                          </div>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Script Manual Builder / Code Inspector */}
            <div
              className="flex-1 rounded-xl border flex flex-col overflow-hidden min-h-[260px]"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              {scriptFeedback && (
                <div
                  className={`mx-4 mt-3 px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                    scriptFeedback.ok
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                  }`}
                >
                  <span>{scriptFeedback.text}</span>
                  <button
                    type="button"
                    onClick={() => setScriptFeedback(null)}
                    aria-label="Tutup pesan skrip"
                    className="p-0.5 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {scriptEditorMode !== 'view' ? (
                <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                  <div
                    className="px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <div>
                      <h3 className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                        {scriptEditorMode === 'create'
                          ? `Buat Skrip ${project.mode === 'sql' ? 'SQL' : (project.engine || 'NoSQL').toUpperCase()} Baru`
                          : `Edit Skrip: ${scriptNameDraft}`}
                      </h3>
                      <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {project.mode === 'sql'
                          ? 'Mendukung Procedure, Function, Trigger, dan View sesuai dialek database.'
                          : project.engine === 'redis'
                            ? 'Sesuaikan aturan TTL/Keyspace, Index pola kunci, Command/Lua script, atau View Redis.'
                            : 'Mendukung $jsonSchema Validator, Index, Aggregation Pipeline, dan Read-only View.'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleLoadScriptTemplate}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer"
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <Code2 className="w-3.5 h-3.5" />
                        <span>Muat Templat</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setScriptEditorMode('view')}
                        className="px-2.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer"
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        Batal
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto p-4 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      <div className="space-y-1">
                        <label htmlFor="scr-kind" className="text-[11px] font-semibold">
                          Jenis Objek
                        </label>
                        <select
                          id="scr-kind"
                          value={scriptKindDraft}
                          onChange={(e) => {
                            const nextKind = e.target.value as DbScriptKind;
                            setScriptKindDraft(nextKind);
                            if (scriptEditorMode === 'create') {
                              const tpl = buildScriptTemplate(
                                project.mode,
                                project.engine,
                                nextKind,
                                scriptNameDraft || `custom_${nextKind}`,
                                scriptTargetDraft,
                                scriptTimingDraft,
                              );
                              setScriptDefDraft(tpl.definition);
                              setScriptDescDraft(tpl.description);
                            }
                          }}
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border outline-none"
                          style={{
                            backgroundColor: 'var(--surface-subtle)',
                            borderColor: 'var(--border-hairline)',
                          }}
                        >
                          {availableScriptKinds.map((k) => (
                            <option key={k} value={k}>
                              {SCRIPT_KIND_LABELS[k]}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label htmlFor="scr-name" className="text-[11px] font-semibold">
                          Nama Objek
                        </label>
                        <input
                          id="scr-name"
                          type="text"
                          value={scriptNameDraft}
                          onChange={(e) => setScriptNameDraft(e.target.value)}
                          placeholder="misal: v_ringkasan_order"
                          className="w-full px-2.5 py-1.5 text-xs font-mono-tabular rounded-lg border outline-none"
                          style={{
                            backgroundColor: 'var(--surface-subtle)',
                            borderColor: 'var(--border-hairline)',
                          }}
                        />
                      </div>

                      <div className="space-y-1">
                        <label htmlFor="scr-target" className="text-[11px] font-semibold">
                          {project.mode === 'sql' ? 'Tabel Target (Opsional)' : 'Koleksi Target'}
                        </label>
                        <select
                          id="scr-target"
                          value={scriptTargetDraft}
                          onChange={(e) => setScriptTargetDraft(e.target.value)}
                          className="w-full px-2.5 py-1.5 text-xs font-mono-tabular rounded-lg border outline-none"
                          style={{
                            backgroundColor: 'var(--surface-subtle)',
                            borderColor: 'var(--border-hairline)',
                          }}
                        >
                          <option value="">-- Tidak spesifik --</option>
                          {(project.mode === 'sql'
                            ? project.tables.map((t) => t.name)
                            : project.collections.map((c) => c.name)
                          ).map((n) => (
                            <option key={n} value={n}>
                              {n}
                            </option>
                          ))}
                        </select>
                      </div>

                      {scriptKindDraft === 'trigger' ? (
                        <div className="space-y-1">
                          <label htmlFor="scr-timing" className="text-[11px] font-semibold">
                            Timing Trigger
                          </label>
                          <select
                            id="scr-timing"
                            value={scriptTimingDraft}
                            onChange={(e) => setScriptTimingDraft(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs font-mono-tabular rounded-lg border outline-none"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              borderColor: 'var(--border-hairline)',
                            }}
                          >
                            <option value="AFTER INSERT">AFTER INSERT</option>
                            <option value="BEFORE INSERT">BEFORE INSERT</option>
                            <option value="AFTER UPDATE">AFTER UPDATE</option>
                            <option value="BEFORE UPDATE">BEFORE UPDATE</option>
                            <option value="AFTER DELETE">AFTER DELETE</option>
                            <option value="BEFORE DELETE">BEFORE DELETE</option>
                          </select>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <label htmlFor="scr-desc" className="text-[11px] font-semibold">
                            Deskripsi Singkat
                          </label>
                          <input
                            id="scr-desc"
                            type="text"
                            value={scriptDescDraft}
                            onChange={(e) => setScriptDescDraft(e.target.value)}
                            placeholder="Catatan fungsi skrip..."
                            className="w-full px-2.5 py-1.5 text-xs rounded-lg border outline-none"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              borderColor: 'var(--border-hairline)',
                            }}
                          />
                        </div>
                      )}
                    </div>

                    <div className="space-y-1 flex-1 flex flex-col">
                      <label htmlFor="scr-definition" className="text-[11px] font-semibold">
                        Definisi Skrip ({project.mode === 'sql' ? 'SQL' : 'JSON / Konfigurasi'})
                      </label>
                      <textarea
                        id="scr-definition"
                        rows={11}
                        spellCheck={false}
                        value={scriptDefDraft}
                        onChange={(e) => setScriptDefDraft(e.target.value)}
                        className="w-full flex-1 min-h-[200px] p-3 rounded-xl border text-xs font-mono-tabular leading-relaxed outline-none"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      />
                    </div>
                  </div>

                  <div
                    className="px-4 py-3 border-t flex flex-wrap items-center justify-end gap-2"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <button
                      type="button"
                      disabled={scriptSaving}
                      onClick={() => void handleSaveManualScript(false)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border cursor-pointer disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                      }}
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{scriptSaving ? 'Menyimpan...' : 'Simpan Skrip'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={scriptSaving}
                      onClick={() => void handleSaveManualScript(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white rounded-lg cursor-pointer disabled:opacity-50"
                      style={{ backgroundColor: 'var(--accent-primary)' }}
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>
                        {project.source === 'server'
                          ? 'Simpan & Terapkan ke Server'
                          : 'Simpan & Aktifkan'}
                      </span>
                    </button>
                  </div>
                </div>
              ) : !activeScript ? (
                <div
                  className="flex-1 flex flex-col items-center justify-center p-8 text-xs gap-3 text-center"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <p>
                    Pilih objek skrip di sebelah kiri, buat skrip manual baru, atau minta bantuan AI di panel kanan.
                  </p>
                  <button
                    type="button"
                    onClick={() => openCreateScript()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white rounded-lg cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Buat Skrip Manual Pertama</span>
                  </button>
                </div>
              ) : (
                <>
                  <div
                    className="px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3
                          className="text-sm font-semibold truncate"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {activeScript.name}
                        </h3>
                        <span
                          className="text-[11px] font-mono-tabular"
                          style={{ color: 'var(--accent-primary)' }}
                        >
                          · {SCRIPT_KIND_LABELS[activeScript.kind]}
                        </span>
                      </div>
                      {activeScript.description && (
                        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {activeScript.description}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleCopy(activeScript.id, activeScript.definition)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer"
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {copiedId === activeScript.id ? (
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedId === activeScript.id ? 'Tersalin' : 'Salin'}</span>
                      </button>

                      {onMutateScript && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditScript(activeScript)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer"
                            style={{
                              backgroundColor: 'var(--surface-panel)',
                              borderColor: 'var(--border-hairline)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>

                          {confirmDeleteScriptId === activeScript.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={scriptSaving}
                                onClick={() => void handleDeleteManualScript(activeScript)}
                                className="px-2.5 py-1.5 text-xs font-semibold text-white bg-red-600 rounded-lg cursor-pointer"
                              >
                                Hapus Pasti
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteScriptId(null)}
                                className="px-2 py-1.5 text-xs rounded-lg cursor-pointer"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                Batal
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteScriptId(activeScript.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border hover:text-red-500 cursor-pointer"
                              style={{
                                backgroundColor: 'var(--surface-panel)',
                                borderColor: 'var(--border-hairline)',
                                color: 'var(--text-muted)',
                              }}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Hapus</span>
                            </button>
                          )}
                        </>
                      )}

                      {(activeScript.kind === 'view' ||
                        activeScript.kind === 'pipeline' ||
                        activeScript.kind === 'procedure') && (
                        <button
                          type="button"
                          onClick={() => {
                            if (activeScript.kind === 'view') {
                              onLoadQueryInEditor(
                                project.mode === 'sql'
                                  ? `SELECT * FROM ${activeScript.name} LIMIT 50;`
                                  : JSON.stringify(
                                      { collection: activeScript.name, filter: {}, limit: 50 },
                                      null,
                                      2,
                                    ),
                              );
                            } else if (activeScript.kind === 'procedure') {
                              onLoadQueryInEditor(`CALL ${activeScript.name}();`);
                            } else {
                              onLoadQueryInEditor(activeScript.definition);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border cursor-pointer"
                          style={{
                            backgroundColor: 'var(--surface-panel)',
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--accent-primary)',
                          }}
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>Muat ke Editor</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          sendSchemaPrompt(
                            `Jelaskan cara kerja ${activeScript.kind} "${activeScript.name}" berikut dan berikan saran optimasi jika ada:\n${activeScript.definition}`,
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white rounded-lg cursor-pointer"
                        style={{ backgroundColor: 'var(--accent-primary)' }}
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Bahas dengan AI</span>
                      </button>
                    </div>
                  </div>

                  <pre
                    className="flex-1 p-4 text-xs font-mono-tabular overflow-auto leading-relaxed whitespace-pre-wrap"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {activeScript.definition}
                  </pre>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Right Dockable AI Schema Collaboration Panel */}
      {aiPanelOpen && (
        <aside
          aria-label="Kolaborasi AI Skema dan ERD"
          className="fixed xl:static inset-y-0 right-0 z-40 w-full max-w-sm xl:w-96 border-l flex flex-col shadow-xl xl:shadow-none"
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div
            className="px-4 py-3 border-b flex items-center justify-between gap-2 shrink-0"
            style={{
              backgroundColor: 'var(--surface-subtle)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              <div className="min-w-0">
                <h3 className="text-xs font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                  Kolaborasi AI Skema &amp; ERD
                </h3>
                <p className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {project.name} · {(project.engine || project.mode).toUpperCase()}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setAiPanelOpen(false)}
              aria-label="Tutup panel kolaborasi AI"
              className="p-1.5 rounded-lg hover:bg-slate-500/10 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {aiMessages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col gap-2 ${
                  msg.role === 'user' ? 'items-end' : 'items-start'
                }`}
              >
                <div
                  className="max-w-[92%] rounded-xl px-3 py-2 text-xs leading-relaxed border"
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

                {msg.schemaAdvice?.cardinalityInsights &&
                  msg.schemaAdvice.cardinalityInsights.length > 0 && (
                    <div
                      className="w-full rounded-lg border p-2.5 space-y-1"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                      }}
                    >
                      <span
                        className="text-[11px] font-semibold"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        Catatan Kardinalitas:
                      </span>
                      <ul className="list-disc pl-4 space-y-0.5 text-[11px]" style={{ color: 'var(--text-primary)' }}>
                        {msg.schemaAdvice.cardinalityInsights.map((ins, idx) => (
                          <li key={idx}>{ins}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                {msg.schemaAdvice?.executableScript && (
                  <div
                    className="w-full rounded-xl border p-3 space-y-2"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    {msg.schemaAdvice.scriptTitle && (
                      <div
                        className="text-[11px] font-semibold"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {msg.schemaAdvice.scriptTitle}
                      </div>
                    )}
                    <pre
                      className="text-[11px] font-mono-tabular p-2.5 rounded-lg border overflow-x-auto whitespace-pre-wrap"
                      style={{
                        backgroundColor: 'var(--surface-panel)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {msg.schemaAdvice.executableScript}
                    </pre>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          handleCopy(msg.id, msg.schemaAdvice!.executableScript!)
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border cursor-pointer"
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <Copy className="w-3 h-3" />
                        <span>{copiedId === msg.id ? 'Tersalin' : 'Salin'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onLoadQueryInEditor(msg.schemaAdvice!.executableScript!)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border cursor-pointer"
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        <span>Muat ke Editor</span>
                      </button>

                      {project.mode === 'sql' && (
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await onExecuteScript(
                              msg.schemaAdvice!.executableScript!,
                            );
                            setExecFeedback({ msgId: msg.id, text: res.message, ok: res.ok });
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white rounded-md cursor-pointer"
                          style={{ backgroundColor: 'var(--accent-primary)' }}
                        >
                          <Play className="w-3 h-3 fill-current" />
                          <span>Jalankan di DB Aktif</span>
                        </button>
                      )}
                    </div>

                    {execFeedback && execFeedback.msgId === msg.id && (
                      <p
                        className={`text-[11px] ${
                          execFeedback.ok
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {execFeedback.text}
                      </p>
                    )}
                  </div>
                )}
              </div>
            ))}

            {aiLoading && (
              <div className="text-xs animate-pulse" style={{ color: 'var(--text-muted)' }}>
                AI sedang menganalisis skema &amp; menyusun respons...
              </div>
            )}
          </div>

          <div
            className="p-3.5 border-t space-y-2 shrink-0"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap gap-1.5">
              {quickCollabPrompts.map((idea) => (
                <button
                  key={idea}
                  type="button"
                  onClick={() => sendSchemaPrompt(idea)}
                  className="text-[11px] px-2 py-1 rounded-md border text-left hover:opacity-80 cursor-pointer"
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
                sendSchemaPrompt();
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="Diskusikan ERD, relasi 1:1/1:N/N:M, trigger..."
                aria-label="Diskusi kolaborasi AI skema"
                className="flex-1 min-w-0 px-3 py-2 text-xs rounded-lg border outline-none"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="submit"
                disabled={aiLoading || !aiPrompt.trim()}
                aria-label="Kirim pesan kolaborasi skema"
                className="p-2 rounded-lg text-white disabled:opacity-50 cursor-pointer shrink-0"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>
        </aside>
      )}

      <ErdEntityModal
        isOpen={entityModal.open}
        project={project}
        initialMode={entityModal.mode}
        entityName={entityModal.entityName}
        initialNoSqlTab={entityModal.nosqlTab}
        onClose={() => setEntityModal((prev) => ({ ...prev, open: false }))}
        onSubmitSql={onMutateSqlSchema}
        onSubmitNoSql={onMutateNoSqlSchema}
      />
    </div>
  );
};
