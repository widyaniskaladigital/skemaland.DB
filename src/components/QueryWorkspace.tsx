import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Braces,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Database,
  Maximize2,
  Minimize2,
  Pencil,
  Play,
  Plus,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Table2,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import type {
  DatabaseProject,
  DisplayFormat,
  NoSqlBuilderState,
  NoSqlSchemaMutationPayload,
  QueryResult,
  SqlBuilderState,
  SqlColumn,
  SqlSchemaMutationPayload,
} from '../types/db';
import { buildSqlFromBuilder } from '../utils/sqlEngine';
import { buildNoSqlFromBuilder, collectCollectionFields } from '../utils/nosqlEngine';
import { buildDefaultNoSqlValue } from '../utils/schemaMutations';
import { flattenObjectForTable } from '../utils/schemaHelpers';
import {
  formatDatabaseQuery,
  getDialectProfile,
  getSmartDialectSnippets,
  type QueryDiagnostic,
} from '../utils/monacoAutocomplete';
import { MonacoQueryEditor, type MonacoQueryEditorHandle } from './MonacoQueryEditor';

interface QueryWorkspaceProps {
  project: DatabaseProject;
  queryText: string;
  onChangeQueryText: (q: string) => void;
  onRunQuery: (overrideQuery?: string) => void;
  result: QueryResult | null;
  displayFormat: DisplayFormat;
  onChangeDisplayFormat: (fmt: DisplayFormat) => void;
  onGoToVisualize: () => void;
  onMutateSqlSchema?: (payload: SqlSchemaMutationPayload) => Promise<{ ok: boolean; message: string }>;
  onMutateNoSqlSchema?: (payload: NoSqlSchemaMutationPayload) => Promise<{ ok: boolean; message: string }>;
  isDark?: boolean;
}

interface SqlFieldDraft {
  value: string;
  isNull: boolean;
}

function getSqlKeyColumns(
  columns: SqlColumn[],
  row: Record<string, unknown>,
): Record<string, unknown> {
  const pkCols = columns.filter((c) => c.primaryKey);
  if (pkCols.length > 0 && pkCols.every((c) => c.name in row)) {
    const keys: Record<string, unknown> = {};
    for (const c of pkCols) keys[c.name] = row[c.name];
    return keys;
  }
  const keys: Record<string, unknown> = {};
  for (const c of columns) {
    if (c.name in row) keys[c.name] = row[c.name];
  }
  return keys;
}

function parseSqlInputValue(col: SqlColumn, draft: SqlFieldDraft): unknown {
  if (draft.isNull) return null;
  const raw = draft.value;
  const upper = col.type.toUpperCase();
  if (/BOOL/.test(upper)) {
    const low = raw.trim().toLowerCase();
    if (low === 'true' || low === '1') return true;
    if (low === 'false' || low === '0') return false;
    return Boolean(low);
  }
  if (/INT|DECIMAL|NUMERIC|REAL|DOUBLE|FLOAT|SERIAL/.test(upper)) {
    if (raw.trim() === '') return col.nullable === false ? 0 : null;
    const n = Number(raw);
    if (!Number.isNaN(n) && Number.isFinite(n)) return n;
  }
  if (/JSON/.test(upper) && raw.trim()) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

const JsonTreeNode: React.FC<{ name?: string; value: unknown; depth?: number }> = ({
  name,
  value,
  depth = 0,
}) => {
  const [open, setOpen] = useState(depth < 2);
  const isObject = value !== null && typeof value === 'object';
  const isArray = Array.isArray(value);

  if (!isObject) {
    let valClass = 'text-slate-900 dark:text-slate-100';
    let formatted = String(value);
    if (typeof value === 'string') {
      valClass = 'text-emerald-700 dark:text-emerald-300';
      formatted = `"${value}"`;
    } else if (typeof value === 'number') {
      valClass = 'text-indigo-700 dark:text-indigo-300';
    } else if (typeof value === 'boolean') {
      valClass = 'text-amber-700 dark:text-amber-300';
    } else if (value === null || value === undefined) {
      valClass = 'text-slate-500 dark:text-slate-400';
      formatted = 'null';
    }
    return (
      <div className="flex items-baseline gap-1.5 py-0.5 text-xs font-mono-tabular leading-relaxed">
        {name !== undefined && (
          <span style={{ color: 'var(--text-secondary)' }}>{name}:</span>
        )}
        <span className={`break-all ${valClass}`}>{formatted}</span>
      </div>
    );
  }

  const entries = isArray
    ? (value as unknown[]).map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);

  return (
    <div className="text-xs font-mono-tabular">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 py-0.5 hover:opacity-80 cursor-pointer"
        style={{ color: 'var(--text-secondary)' }}
      >
        {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        {name !== undefined && <span className="font-medium">{name}:</span>}
        <span style={{ color: 'var(--text-muted)' }}>
          {isArray ? `Array(${entries.length})` : `{${entries.length}}`}
        </span>
      </button>
      {open && (
        <div
          className="ml-4 pl-2.5 border-l space-y-0.5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          {entries.map(([k, v]) => (
            <JsonTreeNode key={k} name={k} value={v} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
};

export const QueryWorkspace: React.FC<QueryWorkspaceProps> = ({
  project,
  queryText,
  onChangeQueryText,
  onRunQuery,
  result,
  displayFormat,
  onChangeDisplayFormat,
  onGoToVisualize,
  onMutateSqlSchema,
  onMutateNoSqlSchema,
  isDark,
}) => {
  const monacoRef = useRef<MonacoQueryEditorHandle | null>(null);
  const [builderOpen, setBuilderOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );
  const [editorExpanded, setEditorExpanded] = useState(false);
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [diagnostics, setDiagnostics] = useState<QueryDiagnostic[]>([]);
  const [queryHistory, setQueryHistory] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(`skemalens_query_history_${project.id}`);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.slice(0, 15) : [];
    } catch {
      return [];
    }
  });
  const [resultFilter, setResultFilter] = useState('');
  const [recordFeedback, setRecordFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDeleteRowIdx, setConfirmDeleteRowIdx] = useState<number | null>(null);
  const [recordModal, setRecordModal] = useState<{
    open: boolean;
    mode: 'add' | 'edit';
    origIndex?: number;
    origDocId?: string;
    rawRow?: Record<string, unknown>;
  } | null>(null);
  const [sqlRecordDraft, setSqlRecordDraft] = useState<Record<string, SqlFieldDraft>>({});
  const [nosqlDocDraft, setNosqlDocDraft] = useState('');
  const [recordSaving, setRecordSaving] = useState(false);
  const [recordModalError, setRecordModalError] = useState<string | null>(null);

  const dialectProfile = useMemo(
    () => getDialectProfile(project.engine, project.mode),
    [project.engine, project.mode],
  );
  const smartSnippets = useMemo(() => getSmartDialectSnippets(project), [project]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(`skemalens_query_history_${project.id}`);
      const parsed = raw ? JSON.parse(raw) : [];
      setQueryHistory(Array.isArray(parsed) ? parsed.slice(0, 15) : []);
    } catch {
      setQueryHistory([]);
    }
    setSnippetsOpen(false);
    setHistoryOpen(false);
  }, [project.id]);

  const recordQueryAndRun = (override?: string) => {
    const raw = (override ?? monacoRef.current?.getRunnableQuery() ?? queryText).trim();
    if (raw) {
      setQueryHistory((prev) => {
        const next = [raw, ...prev.filter((item) => item !== raw)].slice(0, 15);
        try {
          localStorage.setItem(`skemalens_query_history_${project.id}`, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
        return next;
      });
    }
    onRunQuery(raw || undefined);
  };

  // SQL Builder State
  const firstTable = project.tables[0]?.name || '';
  const [sqlBuilder, setSqlBuilder] = useState<SqlBuilderState>({
    table: firstTable,
    columns: [],
    joinTable: '',
    joinLocalCol: '',
    joinForeignCol: '',
    joinType: 'INNER',
    filters: [],
    groupBy: '',
    aggregateFunc: '',
    aggregateCol: '',
    orderBy: '',
    orderDir: 'DESC',
    limit: 50,
  });

  // NoSQL Builder State
  const firstCollection = project.collections[0]?.name || '';
  const [nosqlBuilder, setNosqlBuilder] = useState<NoSqlBuilderState>({
    collection: firstCollection,
    filters: [],
    projection: [],
    sortField: '',
    sortDir: -1,
    limit: 20,
  });

  useEffect(() => {
    setSqlBuilder({
      table: project.tables[0]?.name || '',
      columns: [],
      joinTable: '',
      joinLocalCol: '',
      joinForeignCol: '',
      joinType: 'INNER',
      filters: [],
      groupBy: '',
      aggregateFunc: '',
      aggregateCol: '',
      orderBy: '',
      orderDir: 'DESC',
      limit: 50,
    });
    setNosqlBuilder({
      collection: project.collections[0]?.name || '',
      filters: [],
      projection: [],
      sortField: '',
      sortDir: -1,
      limit: 20,
    });
  }, [project.id, project.mode, project.tables, project.collections]);

  const activeSqlTable = useMemo(
    () => project.tables.find((t) => t.name === sqlBuilder.table) || project.tables[0],
    [project.tables, sqlBuilder.table],
  );

  const activeNoSqlCol = useMemo(
    () =>
      project.collections.find((c) => c.name === nosqlBuilder.collection) ||
      project.collections[0],
    [project.collections, nosqlBuilder.collection],
  );

  const availableNoSqlFields = useMemo(
    () => (activeNoSqlCol ? collectCollectionFields(activeNoSqlCol) : []),
    [activeNoSqlCol],
  );

  const syncSqlFromBuilder = (next: SqlBuilderState) => {
    setSqlBuilder(next);
    const sql = buildSqlFromBuilder(next);
    if (sql) onChangeQueryText(sql);
  };

  const syncNoSqlFromBuilder = (next: NoSqlBuilderState) => {
    setNosqlBuilder(next);
    const json = buildNoSqlFromBuilder(next);
    onChangeQueryText(json);
  };

  const handleSelectStarter = (query: string) => {
    onChangeQueryText(query);
    recordQueryAndRun(query);
  };

  // Determine editable target table / collection from active query
  const editableSqlTable = useMemo(() => {
    if (project.mode !== 'sql') return null;
    const isComplex = /\b(JOIN|GROUP\s+BY|UNION)\b/i.test(queryText);
    if (!isComplex) {
      const m = queryText.match(/\bFROM\s+["'`]?([A-Za-z_][A-Za-z0-9_]*)["'`]?/i);
      if (m) {
        const found = project.tables.find((t) => t.name.toLowerCase() === m[1].toLowerCase());
        if (found) return found;
      }
    }
    return null;
  }, [project.mode, project.tables, queryText]);

  const targetSqlTableForInsert = editableSqlTable || activeSqlTable || null;

  const editableNoSqlCollection = useMemo(() => {
    if (project.mode !== 'nosql') return null;
    try {
      const parsed = JSON.parse(queryText) as { collection?: string; pipeline?: unknown };
      if (parsed?.collection) {
        const found = project.collections.find(
          (c) => c.name.toLowerCase() === String(parsed.collection).toLowerCase(),
        );
        if (found && !Array.isArray(parsed.pipeline)) return found;
      }
    } catch {
      // ignore invalid partial JSON
    }
    return null;
  }, [project.mode, project.collections, queryText]);

  const targetNoSqlColForInsert = editableNoSqlCollection || activeNoSqlCol || null;

  const canMutateActiveRows =
    project.mode === 'sql'
      ? Boolean(onMutateSqlSchema && editableSqlTable && result && !result.error && result.queryType === 'select')
      : Boolean(
          onMutateNoSqlSchema &&
            editableNoSqlCollection &&
            result &&
            !result.error &&
            result.queryType !== 'nosql_aggregate',
        );

  const canAddRecord =
    project.mode === 'sql'
      ? Boolean(onMutateSqlSchema && targetSqlTableForInsert)
      : Boolean(onMutateNoSqlSchema && targetNoSqlColForInsert);

  useEffect(() => {
    setConfirmDeleteRowIdx(null);
  }, [project.id, queryText, result]);

  const openAddRecordModal = () => {
    setRecordModalError(null);
    if (project.mode === 'sql' && targetSqlTableForInsert) {
      const init: Record<string, SqlFieldDraft> = {};
      for (const col of targetSqlTableForInsert.columns) {
        const isAutoPk = Boolean(col.primaryKey && /^(INT|INTEGER|BIGINT|SERIAL|BIGSERIAL)/i.test(col.type));
        init[col.name] = {
          value: '',
          isNull: isAutoPk || col.nullable !== false ? isAutoPk : false,
        };
      }
      setSqlRecordDraft(init);
      setRecordModal({ open: true, mode: 'add' });
      return;
    }

    if (project.mode === 'nosql' && targetNoSqlColForInsert) {
      const template: Record<string, unknown> = {
        _id: `${targetNoSqlColForInsert.name.slice(0, 4)}_${Date.now().toString(36).slice(-4)}`,
      };
      for (const f of targetNoSqlColForInsert.fieldSchema || []) {
        if (f.name !== '_id') template[f.name] = buildDefaultNoSqlValue(f);
      }
      if (Object.keys(template).length === 1 && targetNoSqlColForInsert.documents[0]) {
        for (const [k, v] of Object.entries(targetNoSqlColForInsert.documents[0])) {
          if (k !== '_id') template[k] = typeof v === 'number' ? 0 : typeof v === 'boolean' ? false : '';
        }
      }
      setNosqlDocDraft(JSON.stringify(template, null, 2));
      setRecordModal({ open: true, mode: 'add' });
    }
  };

  const openEditRecordModal = (origIndex: number) => {
    if (!result) return;
    const rawRow = result.rows[origIndex];
    if (!rawRow) return;
    setRecordModalError(null);

    if (project.mode === 'sql' && editableSqlTable) {
      const init: Record<string, SqlFieldDraft> = {};
      for (const col of editableSqlTable.columns) {
        const val = rawRow[col.name];
        if (val === null || val === undefined) {
          init[col.name] = { value: '', isNull: true };
        } else if (typeof val === 'object') {
          init[col.name] = { value: JSON.stringify(val), isNull: false };
        } else {
          init[col.name] = { value: String(val), isNull: false };
        }
      }
      setSqlRecordDraft(init);
      setRecordModal({ open: true, mode: 'edit', origIndex, rawRow });
      return;
    }

    if (project.mode === 'nosql' && editableNoSqlCollection) {
      setNosqlDocDraft(JSON.stringify(rawRow, null, 2));
      setRecordModal({
        open: true,
        mode: 'edit',
        origIndex,
        origDocId: String(rawRow._id ?? ''),
        rawRow,
      });
    }
  };

  const handleSaveRecordModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recordModal) return;
    setRecordSaving(true);
    setRecordModalError(null);

    try {
      if (project.mode === 'sql' && onMutateSqlSchema) {
        const tbl = recordModal.mode === 'add' ? targetSqlTableForInsert : editableSqlTable;
        if (!tbl) return;
        const rowPayload: Record<string, unknown> = {};
        for (const col of tbl.columns) {
          const draft = sqlRecordDraft[col.name] || { value: '', isNull: true };
          if (recordModal.mode === 'add' && col.primaryKey && /^(INT|INTEGER|BIGINT|SERIAL|BIGSERIAL)/i.test(col.type) && draft.isNull && !draft.value.trim()) {
            continue;
          }
          rowPayload[col.name] = parseSqlInputValue(col, draft);
        }

        const res =
          recordModal.mode === 'add'
            ? await onMutateSqlSchema({
                action: 'insertRow',
                tableName: tbl.name,
                row: rowPayload,
              })
            : await onMutateSqlSchema({
                action: 'updateRow',
                tableName: tbl.name,
                keyColumns: getSqlKeyColumns(tbl.columns, recordModal.rawRow || {}),
                rowIndex: recordModal.origIndex,
                row: rowPayload,
              });

        if (!res.ok) {
          setRecordModalError(res.message);
        } else {
          setRecordFeedback({ ok: true, text: res.message });
          setRecordModal(null);
        }
        return;
      }

      if (project.mode === 'nosql' && onMutateNoSqlSchema) {
        const col = recordModal.mode === 'add' ? targetNoSqlColForInsert : editableNoSqlCollection;
        if (!col) return;
        const parsedDoc = JSON.parse(nosqlDocDraft) as Record<string, unknown>;
        const res =
          recordModal.mode === 'add'
            ? await onMutateNoSqlSchema({
                action: 'insertDocument',
                collectionName: col.name,
                document: parsedDoc,
              })
            : await onMutateNoSqlSchema({
                action: 'updateDocument',
                collectionName: col.name,
                documentId: recordModal.origDocId || String(parsedDoc._id ?? ''),
                document: parsedDoc,
              });

        if (!res.ok) {
          setRecordModalError(res.message);
        } else {
          setRecordFeedback({ ok: true, text: res.message });
          setRecordModal(null);
        }
      }
    } catch (err) {
      setRecordModalError(err instanceof Error ? err.message : 'Input data tidak valid.');
    } finally {
      setRecordSaving(false);
    }
  };

  const handleDeleteRecord = async (origIndex: number) => {
    if (!result) return;
    const rawRow = result.rows[origIndex];
    if (!rawRow) return;

    if (project.mode === 'sql' && onMutateSqlSchema && editableSqlTable) {
      const res = await onMutateSqlSchema({
        action: 'deleteRow',
        tableName: editableSqlTable.name,
        keyColumns: getSqlKeyColumns(editableSqlTable.columns, rawRow),
        rowIndex: origIndex,
      });
      setRecordFeedback({ ok: res.ok, text: res.message });
      setConfirmDeleteRowIdx(null);
      return;
    }

    if (project.mode === 'nosql' && onMutateNoSqlSchema && editableNoSqlCollection) {
      const docId = String(rawRow._id ?? '');
      if (!docId) {
        setRecordFeedback({ ok: false, text: 'Dokumen ini tidak memiliki _id untuk dihapus.' });
        setConfirmDeleteRowIdx(null);
        return;
      }
      const res = await onMutateNoSqlSchema({
        action: 'deleteDocument',
        collectionName: editableNoSqlCollection.name,
        documentId: docId,
      });
      setRecordFeedback({ ok: res.ok, text: res.message });
      setConfirmDeleteRowIdx(null);
    }
  };

  // Prepare tabular rows (flattening nested objects if in NoSQL table view)
  const tabularData = useMemo(() => {
    if (!result || result.rows.length === 0) return { columns: [], rows: [] };
    if (project.mode === 'sql') {
      return { columns: result.columns, rows: result.rows };
    }
    const flatRows = result.rows.map((r) => flattenObjectForTable(r));
    const colSet = new Set<string>();
    flatRows.forEach((r) => Object.keys(r).forEach((k) => colSet.add(k)));
    return { columns: Array.from(colSet), rows: flatRows };
  }, [result, project.mode]);

  const filteredRowItems = useMemo(() => {
    const q = resultFilter.trim().toLowerCase();
    const mapped = tabularData.rows.map((row, origIndex) => ({ row, origIndex }));
    if (!q) return mapped;
    return mapped.filter(({ row }) =>
      Object.values(row).some((v) => String(v ?? '').toLowerCase().includes(q)),
    );
  }, [tabularData.rows, resultFilter]);

  const rawFilteredDocItems = useMemo(() => {
    if (!result) return [];
    const q = resultFilter.trim().toLowerCase();
    const mapped = result.rows.map((doc, origIndex) => ({ doc, origIndex }));
    if (!q) return mapped;
    return mapped.filter(({ doc }) => JSON.stringify(doc).toLowerCase().includes(q));
  }, [result, resultFilter]);

  return (
    <div className="flex flex-col h-full min-h-0 overflow-y-auto p-4 lg:p-6 gap-4">
      {/* Starter Queries & Builder Toggle Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <span
            className="text-xs font-semibold whitespace-nowrap shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            Preset:
          </span>
          {project.starterQueries
            .filter((sq) => sq.mode === project.mode)
            .map((sq) => (
              <button
                key={sq.id}
                type="button"
                onClick={() => handleSelectStarter(sq.query)}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors hover:opacity-85 whitespace-nowrap shrink-0 cursor-pointer"
                style={{
                  backgroundColor: 'var(--surface-panel)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-secondary)',
                }}
              >
                {sq.label}
              </button>
            ))}
        </div>

        <button
          type="button"
          onClick={() => setBuilderOpen((o) => !o)}
          aria-expanded={builderOpen}
          className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          style={{
            backgroundColor: builderOpen ? 'var(--accent-soft)' : 'var(--surface-panel)',
            borderColor: builderOpen ? 'var(--accent-primary)' : 'var(--border-hairline)',
            color: builderOpen ? 'var(--accent-text)' : 'var(--text-secondary)',
          }}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>Query Builder Visual</span>
        </button>
      </div>

      {/* Visual Query Builder */}
      {builderOpen && (
        <section
          aria-label="Query Builder Visual"
          className="rounded-xl border p-4 space-y-3"
          style={{
            backgroundColor: 'var(--surface-panel)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          {project.mode === 'sql' ? (
            project.tables.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Belum ada tabel SQL. Impor file atau buat tabel via perintah CREATE TABLE.
              </p>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {/* Table */}
                  <div className="space-y-1">
                    <label
                      htmlFor="qb-sql-table"
                      className="block text-xs font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Tabel Utama (FROM)
                    </label>
                    <select
                      id="qb-sql-table"
                      value={activeSqlTable?.name || ''}
                      onChange={(e) => {
                        const nextTable = project.tables.find((t) => t.name === e.target.value);
                        const fkCol = nextTable?.columns.find((c) => c.references);
                        syncSqlFromBuilder({
                          ...sqlBuilder,
                          table: e.target.value,
                          columns: [],
                          joinTable: fkCol?.references?.table || '',
                          joinLocalCol: fkCol?.name || '',
                          joinForeignCol: fkCol?.references?.column || '',
                          filters: [],
                          groupBy: '',
                          orderBy: '',
                        });
                      }}
                      className="w-full px-2.5 py-2 text-xs rounded-lg border outline-none"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {project.tables.map((t) => (
                        <option key={t.name} value={t.name}>
                          {t.name} ({t.rows.length})
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Join */}
                  <div className="space-y-1">
                    <label
                      htmlFor="qb-sql-join"
                      className="block text-xs font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Gabung Tabel (JOIN)
                    </label>
                    <select
                      id="qb-sql-join"
                      value={sqlBuilder.joinTable}
                      onChange={(e) => {
                        const targetName = e.target.value;
                        const fk = activeSqlTable?.columns.find(
                          (c) => c.references?.table === targetName,
                        );
                        syncSqlFromBuilder({
                          ...sqlBuilder,
                          joinTable: targetName,
                          joinLocalCol: fk?.name || activeSqlTable?.columns[0]?.name || '',
                          joinForeignCol: fk?.references?.column || 'id',
                        });
                      }}
                      className="w-full px-2.5 py-2 text-xs rounded-lg border outline-none"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value="">Tanpa JOIN</option>
                      {project.tables
                        .filter((t) => t.name !== activeSqlTable?.name)
                        .map((t) => (
                          <option key={t.name} value={t.name}>
                            {t.name}
                          </option>
                        ))}
                    </select>
                  </div>

                  {/* Group / Aggregate */}
                  <div className="space-y-1">
                    <label
                      htmlFor="qb-sql-agg"
                      className="block text-xs font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Agregasi & Kelompok
                    </label>
                    <div className="flex items-center gap-1.5">
                      <select
                        id="qb-sql-agg"
                        value={sqlBuilder.aggregateFunc}
                        onChange={(e) =>
                          syncSqlFromBuilder({
                            ...sqlBuilder,
                            aggregateFunc: e.target.value as SqlBuilderState['aggregateFunc'],
                          })
                        }
                        className="w-1/2 px-2 py-2 text-xs rounded-lg border outline-none"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <option value="">Tanpa Agregat</option>
                        <option value="COUNT">COUNT</option>
                        <option value="SUM">SUM</option>
                        <option value="AVG">AVG</option>
                        <option value="MIN">MIN</option>
                        <option value="MAX">MAX</option>
                      </select>
                      <select
                        aria-label="Kolom agregasi"
                        value={sqlBuilder.groupBy}
                        onChange={(e) =>
                          syncSqlFromBuilder({ ...sqlBuilder, groupBy: e.target.value })
                        }
                        className="w-1/2 px-2 py-2 text-xs rounded-lg border outline-none"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <option value="">GROUP BY...</option>
                        {activeSqlTable?.columns.map((c) => (
                          <option key={c.name} value={`${activeSqlTable.name}.${c.name}`}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Order & Limit */}
                  <div className="space-y-1">
                    <label
                      htmlFor="qb-sql-order"
                      className="block text-xs font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Urutan & Batas
                    </label>
                    <div className="flex items-center gap-1.5">
                      <select
                        id="qb-sql-order"
                        value={sqlBuilder.orderBy}
                        onChange={(e) =>
                          syncSqlFromBuilder({ ...sqlBuilder, orderBy: e.target.value })
                        }
                        className="flex-1 min-w-0 px-2 py-2 text-xs rounded-lg border outline-none"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <option value="">Default</option>
                        {activeSqlTable?.columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          syncSqlFromBuilder({
                            ...sqlBuilder,
                            orderDir: sqlBuilder.orderDir === 'ASC' ? 'DESC' : 'ASC',
                          })
                        }
                        className="px-2.5 py-2 text-xs font-mono-tabular rounded-lg border shrink-0 cursor-pointer"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {sqlBuilder.orderDir}
                      </button>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        aria-label="Batas baris"
                        value={sqlBuilder.limit}
                        onChange={(e) =>
                          syncSqlFromBuilder({
                            ...sqlBuilder,
                            limit: Math.max(1, Number(e.target.value) || 50),
                          })
                        }
                        className="w-16 px-2 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-primary)',
                        }}
                      />
                    </div>
                  </div>
                </div>

                {/* Filters Row */}
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                      Filter Kondisi (WHERE)
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const firstCol = activeSqlTable?.columns[0]?.name || '';
                        syncSqlFromBuilder({
                          ...sqlBuilder,
                          filters: [
                            ...sqlBuilder.filters,
                            { id: `f-${Date.now()}`, column: firstCol, operator: '=', value: '' },
                          ],
                        });
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium hover:opacity-80 cursor-pointer"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Tambah Filter</span>
                    </button>
                  </div>

                  {sqlBuilder.filters.map((rule) => (
                    <div key={rule.id} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                      <select
                        aria-label="Kolom filter"
                        value={rule.column}
                        onChange={(e) =>
                          syncSqlFromBuilder({
                            ...sqlBuilder,
                            filters: sqlBuilder.filters.map((f) =>
                              f.id === rule.id ? { ...f, column: e.target.value } : f,
                            ),
                          })
                        }
                        className="w-full sm:w-44 px-2.5 py-1.5 text-xs rounded-lg border"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {activeSqlTable?.columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>

                      <select
                        aria-label="Operator filter"
                        value={rule.operator}
                        onChange={(e) =>
                          syncSqlFromBuilder({
                            ...sqlBuilder,
                            filters: sqlBuilder.filters.map((f) =>
                              f.id === rule.id
                                ? { ...f, operator: e.target.value as typeof f.operator }
                                : f,
                            ),
                          })
                        }
                        className="w-24 px-2 py-1.5 text-xs font-mono-tabular rounded-lg border"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <option value="=">=</option>
                        <option value="!=">!=</option>
                        <option value=">">&gt;</option>
                        <option value="<">&lt;</option>
                        <option value=">=">&gt;=</option>
                        <option value="<=">&lt;=</option>
                        <option value="LIKE">LIKE</option>
                        <option value="IN">IN</option>
                      </select>

                      <input
                        type="text"
                        value={rule.value}
                        placeholder="Nilai filter..."
                        aria-label="Nilai filter"
                        onChange={(e) =>
                          syncSqlFromBuilder({
                            ...sqlBuilder,
                            filters: sqlBuilder.filters.map((f) =>
                              f.id === rule.id ? { ...f, value: e.target.value } : f,
                            ),
                          })
                        }
                        className="flex-1 min-w-[140px] px-2.5 py-1.5 text-xs rounded-lg border outline-none"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-primary)',
                        }}
                      />

                      <button
                        type="button"
                        onClick={() =>
                          syncSqlFromBuilder({
                            ...sqlBuilder,
                            filters: sqlBuilder.filters.filter((f) => f.id !== rule.id),
                          })
                        }
                        aria-label="Hapus filter"
                        className="p-1.5 rounded-lg hover:text-red-600 cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )
          ) : project.collections.length === 0 ? (
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Belum ada koleksi NoSQL. Impor file JSON atau buat via AI Co-Builder.
            </p>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="qb-nosql-col"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Koleksi Dokumen
                  </label>
                  <select
                    id="qb-nosql-col"
                    value={activeNoSqlCol?.name || ''}
                    onChange={(e) =>
                      syncNoSqlFromBuilder({
                        ...nosqlBuilder,
                        collection: e.target.value,
                        filters: [],
                        sortField: '',
                      })
                    }
                    className="w-full px-2.5 py-2 text-xs rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {project.collections.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name} ({c.documents.length})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="qb-nosql-sort"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Urutkan Field
                  </label>
                  <div className="flex items-center gap-1.5">
                    <select
                      id="qb-nosql-sort"
                      value={nosqlBuilder.sortField}
                      onChange={(e) =>
                        syncNoSqlFromBuilder({ ...nosqlBuilder, sortField: e.target.value })
                      }
                      className="flex-1 px-2.5 py-2 text-xs rounded-lg border outline-none"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value="">Default</option>
                      {availableNoSqlFields.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        syncNoSqlFromBuilder({
                          ...nosqlBuilder,
                          sortDir: nosqlBuilder.sortDir === 1 ? -1 : 1,
                        })
                      }
                      className="px-2.5 py-2 text-xs font-mono-tabular rounded-lg border cursor-pointer"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {nosqlBuilder.sortDir === 1 ? 'ASC' : 'DESC'}
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="qb-nosql-limit"
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Batas Dokumen
                  </label>
                  <input
                    id="qb-nosql-limit"
                    type="number"
                    min={1}
                    max={500}
                    value={nosqlBuilder.limit}
                    onChange={(e) =>
                      syncNoSqlFromBuilder({
                        ...nosqlBuilder,
                        limit: Math.max(1, Number(e.target.value) || 20),
                      })
                    }
                    className="w-full px-2.5 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              </div>

              {/* NoSQL Filters */}
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    Filter Dokumen (MQL)
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const firstField = availableNoSqlFields[0] || '_id';
                      syncNoSqlFromBuilder({
                        ...nosqlBuilder,
                        filters: [
                          ...nosqlBuilder.filters,
                          {
                            id: `nf-${Date.now()}`,
                            field: firstField,
                            operator: '$eq',
                            value: '',
                          },
                        ],
                      });
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium hover:opacity-80 cursor-pointer"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Tambah Filter</span>
                  </button>
                </div>

                {nosqlBuilder.filters.map((rule) => (
                  <div key={rule.id} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                    <select
                      aria-label="Field dokumen"
                      value={rule.field}
                      onChange={(e) =>
                        syncNoSqlFromBuilder({
                          ...nosqlBuilder,
                          filters: nosqlBuilder.filters.map((f) =>
                            f.id === rule.id ? { ...f, field: e.target.value } : f,
                          ),
                        })
                      }
                      className="w-full sm:w-44 px-2.5 py-1.5 text-xs rounded-lg border"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {availableNoSqlFields.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>

                    <select
                      aria-label="Operator NoSQL"
                      value={rule.operator}
                      onChange={(e) =>
                        syncNoSqlFromBuilder({
                          ...nosqlBuilder,
                          filters: nosqlBuilder.filters.map((f) =>
                            f.id === rule.id
                              ? { ...f, operator: e.target.value as typeof f.operator }
                              : f,
                          ),
                        })
                      }
                      className="w-24 px-2 py-1.5 text-xs font-mono-tabular rounded-lg border"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value="$eq">$eq</option>
                      <option value="$ne">$ne</option>
                      <option value="$gt">$gt</option>
                      <option value="$gte">$gte</option>
                      <option value="$lt">$lt</option>
                      <option value="$lte">$lte</option>
                      <option value="$regex">$regex</option>
                      <option value="$in">$in</option>
                    </select>

                    <input
                      type="text"
                      value={rule.value}
                      placeholder="Nilai filter..."
                      aria-label="Nilai filter NoSQL"
                      onChange={(e) =>
                        syncNoSqlFromBuilder({
                          ...nosqlBuilder,
                          filters: nosqlBuilder.filters.map((f) =>
                            f.id === rule.id ? { ...f, value: e.target.value } : f,
                          ),
                        })
                      }
                      className="flex-1 min-w-[140px] px-2.5 py-1.5 text-xs rounded-lg border outline-none"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-primary)',
                      }}
                    />

                    <button
                      type="button"
                      onClick={() =>
                        syncNoSqlFromBuilder({
                          ...nosqlBuilder,
                          filters: nosqlBuilder.filters.filter((f) => f.id !== rule.id),
                        })
                      }
                      aria-label="Hapus filter NoSQL"
                      className="p-1.5 rounded-lg hover:text-red-600 cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Monaco Smart Query Editor */}
      <section
        aria-label="Editor Query"
        className="rounded-xl border shrink-0 relative"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-b rounded-t-xl"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Code2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            <span className="text-xs font-bold whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>
              {dialectProfile.label}
            </span>
            <span aria-hidden="true" style={{ color: 'var(--text-muted)' }}>
              ·
            </span>
            <span
              className="inline-flex items-center gap-1 text-[11px] font-medium truncate max-w-[180px]"
              style={{ color: 'var(--text-secondary)' }}
              title={dialectProfile.notes}
            >
              <Database className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <span className="truncate">{project.activeDatabase || project.name}</span>
            </span>
            <span
              className="hidden sm:inline text-[11px] tabular-nums"
              style={{ color: 'var(--text-muted)' }}
            >
              ({project.mode === 'sql'
                ? `${project.tables.length} tabel`
                : `${project.collections.length} koleksi`}
              )
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Smart Snippets Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setSnippetsOpen((o) => !o);
                  setHistoryOpen(false);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border transition-colors hover:opacity-85 cursor-pointer"
                style={{
                  backgroundColor: snippetsOpen ? 'var(--accent-soft)' : 'var(--surface-panel)',
                  borderColor: snippetsOpen ? 'var(--accent-primary)' : 'var(--border-hairline)',
                  color: snippetsOpen ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
                title="Sisipkan template query sesuai driver & skema aktif"
              >
                <Sparkles className="w-3 h-3" />
                <span>Snippet</span>
                <ChevronDown className="w-3 h-3" />
              </button>
              {snippetsOpen && (
                <div
                  className="absolute right-0 mt-1.5 w-80 max-h-72 overflow-y-auto rounded-xl border shadow-xl z-30 p-1.5 space-y-1"
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  <div
                    className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Template Pintar ({dialectProfile.label})
                  </div>
                  {smartSnippets.map((sn) => (
                    <button
                      key={sn.id}
                      type="button"
                      onClick={() => {
                        onChangeQueryText(sn.code);
                        setSnippetsOpen(false);
                        monacoRef.current?.focus();
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-slate-500/10 transition-colors cursor-pointer"
                    >
                      <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {sn.label}
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {sn.description}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Query History Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setHistoryOpen((o) => !o);
                  setSnippetsOpen(false);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border transition-colors hover:opacity-85 cursor-pointer"
                style={{
                  backgroundColor: historyOpen ? 'var(--accent-soft)' : 'var(--surface-panel)',
                  borderColor: historyOpen ? 'var(--accent-primary)' : 'var(--border-hairline)',
                  color: historyOpen ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
                title="Riwayat query yang baru dijalankan"
              >
                <Clock className="w-3 h-3" />
                <span className="hidden sm:inline">Riwayat</span>
                {queryHistory.length > 0 && (
                  <span className="text-[10px] tabular-nums opacity-75">({queryHistory.length})</span>
                )}
              </button>
              {historyOpen && (
                <div
                  className="absolute right-0 mt-1.5 w-80 max-h-72 overflow-y-auto rounded-xl border shadow-xl z-30 p-1.5 space-y-1"
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  <div className="flex items-center justify-between px-2 py-1">
                    <span
                      className="text-[10px] font-semibold uppercase tracking-wide"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Riwayat Query
                    </span>
                    {queryHistory.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setQueryHistory([]);
                          try {
                            localStorage.removeItem(`skemalens_query_history_${project.id}`);
                          } catch {
                            // ignore
                          }
                        }}
                        className="text-[10px] hover:underline cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Bersihkan
                      </button>
                    )}
                  </div>
                  {queryHistory.length === 0 ? (
                    <div className="px-2.5 py-3 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Belum ada riwayat query dijalankan di database ini.
                    </div>
                  ) : (
                    queryHistory.map((hist, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          onChangeQueryText(hist);
                          setHistoryOpen(false);
                          monacoRef.current?.focus();
                        }}
                        className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-slate-500/10 transition-colors cursor-pointer"
                      >
                        <pre
                          className="text-[11px] font-mono-tabular whitespace-pre-wrap line-clamp-2"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {hist}
                        </pre>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Format Query */}
            <button
              type="button"
              onClick={() => {
                onChangeQueryText(formatDatabaseQuery(project, queryText));
                monacoRef.current?.focus();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border transition-colors hover:opacity-85 cursor-pointer"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-secondary)',
              }}
              title="Rapikan format SQL / JSON"
            >
              <Wand2 className="w-3 h-3" />
              <span className="hidden md:inline">Format</span>
            </button>

            {/* Trigger Autocomplete */}
            <button
              type="button"
              onClick={() => monacoRef.current?.triggerAutocomplete()}
              className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border transition-colors hover:opacity-85 cursor-pointer"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-secondary)',
              }}
              title="Tampilkan saran Auto-Complete (Ctrl+Space)"
            >
              <span>Ctrl+Space</span>
            </button>

            {/* Expand/Collapse Editor */}
            <button
              type="button"
              onClick={() => setEditorExpanded((e) => !e)}
              aria-label={editorExpanded ? 'Perkecil editor' : 'Perbesar editor'}
              title={editorExpanded ? 'Perkecil tinggi editor' : 'Perbesar tinggi editor'}
              className="p-1.5 rounded-lg border transition-colors hover:opacity-85 cursor-pointer"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-secondary)',
              }}
            >
              {editorExpanded ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>

            {/* Run Query (supports highlighted selection) */}
            <button
              type="button"
              onClick={() => recordQueryAndRun()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white rounded-lg transition-opacity hover:opacity-90 whitespace-nowrap shrink-0 cursor-pointer"
              style={{ backgroundColor: 'var(--accent-primary)' }}
              title="Jalankan query atau teks yang diblok (Ctrl+Enter)"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Jalankan Query</span>
            </button>
          </div>
        </div>

        <MonacoQueryEditor
          ref={monacoRef}
          project={project}
          value={queryText}
          onChange={onChangeQueryText}
          onRunQuery={(q) => recordQueryAndRun(q)}
          onDiagnosticsChange={setDiagnostics}
          isDark={isDark}
          height={editorExpanded ? 320 : 200}
        />

        {/* Smart DB Manager Status & Diagnostics Footer */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5 border-t rounded-b-xl text-[11px]"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--text-muted)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            {diagnostics.length === 0 ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  Autocomplete aktif untuk {dialectProfile.label} ({project.activeDatabase || project.name})
                </span>
              </span>
            ) : (
              <span
                className={`inline-flex items-center gap-1.5 font-medium ${
                  diagnostics.some((d) => d.severity === 'error')
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{diagnostics[0].message}</span>
                {diagnostics.length > 1 && (
                  <span className="opacity-75 shrink-0">(+{diagnostics.length - 1} lainnya)</span>
                )}
              </span>
            )}
          </div>

          <span className="hidden md:inline shrink-0">
            Hover tabel/kolom untuk detail · Blok query lalu Ctrl+Enter untuk jalankan sebagian
          </span>
        </div>
      </section>

      {/* Results Section */}
      <section
        aria-label="Hasil Query"
        className="flex-1 min-h-[260px] flex flex-col rounded-xl border overflow-hidden"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        {/* Results Toolbar */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="flex items-center gap-2 text-xs min-w-0">
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              Hasil Data
            </span>
            {result && !result.error && (
              <>
                <span aria-hidden="true" style={{ color: 'var(--text-muted)' }}>
                  ·
                </span>
                <span className="tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                  {result.rows.length} baris
                </span>
                <span aria-hidden="true" style={{ color: 'var(--text-muted)' }}>
                  ·
                </span>
                <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {result.executionTimeMs} ms
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Search inside results */}
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-muted)' }}
              />
              <input
                type="search"
                value={resultFilter}
                onChange={(e) => setResultFilter(e.target.value)}
                placeholder="Cari di hasil..."
                aria-label="Cari di hasil query"
                className="pl-8 pr-3 py-1.5 text-xs rounded-lg border outline-none w-36 sm:w-44"
                style={{
                  backgroundColor: 'var(--surface-panel)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            {/* Interactive Display Switcher: Tabel vs JSON Tree */}
            <div
              className="flex items-center gap-1 p-0.5 rounded-lg border"
              style={{
                backgroundColor: 'var(--surface-panel)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <button
                type="button"
                onClick={() => onChangeDisplayFormat('table')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer"
                style={{
                  backgroundColor:
                    displayFormat === 'table' ? 'var(--accent-soft)' : 'transparent',
                  color:
                    displayFormat === 'table' ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                <Table2 className="w-3.5 h-3.5" />
                <span>Tabel</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeDisplayFormat('json')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer"
                style={{
                  backgroundColor:
                    displayFormat === 'json' ? 'var(--accent-soft)' : 'transparent',
                  color:
                    displayFormat === 'json' ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                <Braces className="w-3.5 h-3.5" />
                <span>JSON</span>
              </button>
            </div>

            {canAddRecord && (
              <button
                type="button"
                onClick={openAddRecordModal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white rounded-lg hover:opacity-90 whitespace-nowrap cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{project.mode === 'sql' ? 'Tambah Baris' : 'Tambah Dokumen'}</span>
              </button>
            )}

            {result && result.rows.length > 0 && (
              <button
                type="button"
                onClick={onGoToVisualize}
                className="px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors hover:opacity-85 whitespace-nowrap cursor-pointer"
                style={{
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--accent-primary)',
                }}
              >
                Buat Grafik
              </button>
            )}
          </div>
        </div>

        {recordFeedback && (
          <div
            className={`px-4 py-2 border-b text-xs flex items-center justify-between gap-2 ${
              recordFeedback.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
            }`}
          >
            <span>{recordFeedback.text}</span>
            <button
              type="button"
              onClick={() => setRecordFeedback(null)}
              aria-label="Tutup pesan aksi data"
              className="p-0.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Result Body */}
        <div className="flex-1 overflow-auto">
          {!result ? (
            <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              Jalankan query untuk melihat data.
            </div>
          ) : result.error ? (
            <div className="p-6 flex items-start gap-3 text-sm text-red-600 dark:text-red-400">
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold">Query tidak dapat dijalankan</div>
                <p className="text-xs font-mono-tabular">{result.error}</p>
              </div>
            </div>
          ) : result.rows.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                {result.queryType === 'ddl' || result.queryType === 'mutation'
                  ? 'Perintah berhasil dijalankan'
                  : 'Tidak ada baris yang cocok'}
              </p>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {result.message}
              </p>
              {canAddRecord && (
                <button
                  type="button"
                  onClick={openAddRecordModal}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white rounded-lg cursor-pointer mt-1"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{project.mode === 'sql' ? 'Tambah Baris Pertama' : 'Tambah Dokumen Pertama'}</span>
                </button>
              )}
            </div>
          ) : displayFormat === 'table' ? (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr
                  className="border-b sticky top-0 z-10"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  <th
                    className="px-3 py-2.5 font-semibold w-10 text-right tabular-nums"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    #
                  </th>
                  {tabularData.columns.map((col) => {
                    const isNumericCol = filteredRowItems.some(({ row }) => typeof row[col] === 'number');
                    return (
                      <th
                        key={col}
                        className={`px-3 py-2.5 font-semibold whitespace-nowrap ${
                          isNumericCol ? 'text-right' : 'text-left'
                        }`}
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {col}
                      </th>
                    );
                  })}
                  {canMutateActiveRows && (
                    <th
                      className="px-3 py-2.5 font-semibold text-right whitespace-nowrap"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Aksi
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {filteredRowItems.map(({ row, origIndex }, rIdx) => {
                  const isDeleting = confirmDeleteRowIdx === origIndex;
                  return (
                    <tr
                      key={origIndex}
                      className="border-b hover:bg-slate-500/5 transition-colors"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <td
                        className="px-3 py-2.5 text-right font-mono-tabular"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {rIdx + 1}
                      </td>
                      {tabularData.columns.map((col) => {
                        const val = row[col];
                        const isNum = typeof val === 'number';
                        const display =
                          val === null || val === undefined
                            ? 'NULL'
                            : typeof val === 'object'
                              ? JSON.stringify(val)
                              : String(val);
                        return (
                          <td
                            key={col}
                            className={`px-3 py-2.5 whitespace-nowrap max-w-[260px] truncate ${
                              isNum ? 'text-right font-mono-tabular' : ''
                            }`}
                            style={{
                              color:
                                val === null || val === undefined
                                  ? 'var(--text-muted)'
                                  : 'var(--text-primary)',
                            }}
                            title={display}
                          >
                            {display}
                          </td>
                        );
                      })}
                      {canMutateActiveRows && (
                        <td className="px-3 py-2 whitespace-nowrap text-right">
                          {isDeleting ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleDeleteRecord(origIndex)}
                                className="px-2 py-1 text-[11px] font-semibold text-white bg-red-600 rounded cursor-pointer"
                              >
                                Hapus Pasti
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteRowIdx(null)}
                                className="px-1.5 py-1 text-[11px] rounded cursor-pointer"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                Batal
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditRecordModal(origIndex)}
                                aria-label={`Edit baris ${rIdx + 1}`}
                                title="Edit baris"
                                className="p-1.5 rounded hover:bg-slate-500/10 cursor-pointer"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteRowIdx(origIndex)}
                                aria-label={`Hapus baris ${rIdx + 1}`}
                                title="Hapus baris"
                                className="p-1.5 rounded hover:text-red-500 cursor-pointer"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="p-4 space-y-3">
              {rawFilteredDocItems.map(({ doc, origIndex }, idx) => {
                const isDeleting = confirmDeleteRowIdx === origIndex;
                return (
                  <div
                    key={origIndex}
                    className="p-3 rounded-lg border"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <div
                        className="text-[11px] font-mono-tabular"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Dokumen #{idx + 1}
                      </div>
                      {canMutateActiveRows && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditRecordModal(origIndex)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer"
                            style={{
                              backgroundColor: 'var(--surface-panel)',
                              borderColor: 'var(--border-hairline)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            <Pencil className="w-3 h-3" />
                            <span>Edit</span>
                          </button>
                          {isDeleting ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleDeleteRecord(origIndex)}
                                className="px-2 py-0.5 text-[11px] font-semibold text-white bg-red-600 rounded cursor-pointer"
                              >
                                Hapus Pasti
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteRowIdx(null)}
                                className="px-1.5 py-0.5 text-[11px] rounded cursor-pointer"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                Batal
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteRowIdx(origIndex)}
                              aria-label={`Hapus dokumen ${idx + 1}`}
                              className="p-1 rounded hover:text-red-500 cursor-pointer"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <JsonTreeNode value={doc} depth={0} />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Add / Edit Record Modal */}
      {recordModal?.open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label={recordModal.mode === 'add' ? 'Tambah Record Data' : 'Edit Record Data'}
        >
          <form
            onSubmit={(e) => void handleSaveRecordModal(e)}
            className="w-full max-w-2xl max-h-[88vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden"
            style={{
              backgroundColor: 'var(--surface-panel)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-primary)',
            }}
          >
            <div
              className="px-5 py-3.5 border-b flex items-center justify-between gap-3 shrink-0"
              style={{
                backgroundColor: 'var(--surface-subtle)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <div>
                <h3 className="text-sm font-bold">
                  {project.mode === 'sql'
                    ? `${recordModal.mode === 'add' ? 'Tambah Baris Baru' : 'Edit Baris'} · ${
                        (recordModal.mode === 'add'
                          ? targetSqlTableForInsert?.name
                          : editableSqlTable?.name) || ''
                      }`
                    : `${recordModal.mode === 'add' ? 'Tambah Dokumen Baru' : 'Edit Dokumen JSON'} · ${
                        (recordModal.mode === 'add'
                          ? targetNoSqlColForInsert?.name
                          : editableNoSqlCollection?.name) || ''
                      }`}
                </h3>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {project.source === 'server'
                    ? 'Perubahan langsung disimpan ke database server.'
                    : 'Perubahan langsung memperbarui data proyek lokal.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRecordModal(null)}
                aria-label="Tutup modal record"
                className="p-1.5 rounded-lg hover:bg-slate-500/10 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {recordModalError && (
                <div className="px-3.5 py-2 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300">
                  {recordModalError}
                </div>
              )}

              {project.mode === 'sql' ? (
                ((recordModal.mode === 'add' ? targetSqlTableForInsert : editableSqlTable)?.columns || []).map(
                  (col) => {
                    const draft = sqlRecordDraft[col.name] || { value: '', isNull: false };
                    const isBool = /BOOL/i.test(col.type);
                    const isNum = /INT|DECIMAL|NUMERIC|REAL|DOUBLE|FLOAT|SERIAL/i.test(col.type);
                    const isAutoPkHint =
                      recordModal.mode === 'add' &&
                      col.primaryKey &&
                      /^(INT|INTEGER|BIGINT|SERIAL|BIGSERIAL)/i.test(col.type);

                    return (
                      <div key={col.name} className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor={`rec-col-${col.name}`}
                            className="text-xs font-semibold flex items-center gap-1.5"
                          >
                            <span className="font-mono-tabular">{col.name}</span>
                            <span className="text-[11px] font-normal" style={{ color: 'var(--text-muted)' }}>
                              {col.type}
                              {col.primaryKey ? ' · PK' : ''}
                              {col.references ? ` · FK → ${col.references.table}.${col.references.column}` : ''}
                            </span>
                          </label>
                          {(col.nullable !== false || isAutoPkHint) && (
                            <label className="inline-flex items-center gap-1 text-[11px] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={draft.isNull}
                                onChange={(e) =>
                                  setSqlRecordDraft((prev) => ({
                                    ...prev,
                                    [col.name]: { ...draft, isNull: e.target.checked },
                                  }))
                                }
                              />
                              <span style={{ color: 'var(--text-muted)' }}>
                                {isAutoPkHint ? 'Auto' : 'NULL'}
                              </span>
                            </label>
                          )}
                        </div>

                        {isBool && !draft.isNull ? (
                          <select
                            id={`rec-col-${col.name}`}
                            value={draft.value === 'true' || draft.value === '1' ? 'true' : 'false'}
                            onChange={(e) =>
                              setSqlRecordDraft((prev) => ({
                                ...prev,
                                [col.name]: { value: e.target.value, isNull: false },
                              }))
                            }
                            className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              borderColor: 'var(--border-hairline)',
                            }}
                          >
                            <option value="true">true</option>
                            <option value="false">false</option>
                          </select>
                        ) : (
                          <input
                            id={`rec-col-${col.name}`}
                            type={isNum ? 'number' : 'text'}
                            step={isNum ? 'any' : undefined}
                            disabled={draft.isNull}
                            value={draft.isNull ? '' : draft.value}
                            placeholder={isAutoPkHint ? 'Otomatis (Auto Increment)' : draft.isNull ? 'NULL' : `Masukkan ${col.name}...`}
                            onChange={(e) =>
                              setSqlRecordDraft((prev) => ({
                                ...prev,
                                [col.name]: { value: e.target.value, isNull: false },
                              }))
                            }
                            className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none disabled:opacity-50"
                            style={{
                              backgroundColor: 'var(--surface-subtle)',
                              borderColor: 'var(--border-hairline)',
                            }}
                          />
                        )}
                      </div>
                    );
                  },
                )
              ) : (
                <div className="space-y-1.5">
                  <label htmlFor="rec-nosql-json" className="text-xs font-semibold">
                    Dokumen JSON
                  </label>
                  <textarea
                    id="rec-nosql-json"
                    rows={10}
                    spellCheck={false}
                    value={nosqlDocDraft}
                    onChange={(e) => setNosqlDocDraft(e.target.value)}
                    className="w-full p-3 rounded-xl border text-xs font-mono-tabular outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  />
                </div>
              )}
            </div>

            <div
              className="px-5 py-3 border-t flex items-center justify-end gap-2 shrink-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <button
                type="button"
                onClick={() => setRecordModal(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border cursor-pointer"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={recordSaving}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white rounded-lg disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              >
                <Save className="w-3.5 h-3.5" />
                <span>{recordSaving ? 'Menyimpan...' : 'Simpan Data'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
