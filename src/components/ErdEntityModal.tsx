import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Database,
  FileJson2,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  Save,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DatabaseProject,
  NoSqlFieldSpec,
  NoSqlSchemaMutationPayload,
  SqlColumn,
  SqlColumnDraft,
  SqlSchemaMutationPayload,
} from '../types/db';
import {
  buildCreateTableSql,
  buildDefaultNoSqlValue,
  buildNoSqlValidatorScript,
  parseColumnTypeSpec,
  SQL_BASE_TYPES,
} from '../utils/schemaMutations';

interface ErdEntityModalProps {
  isOpen: boolean;
  project: DatabaseProject;
  initialMode: 'create' | 'edit';
  entityName?: string;
  initialSqlTab?: 'schema' | 'rows';
  initialNoSqlTab?: 'schema' | 'documents';
  onClose: () => void;
  onSubmitSql: (payload: SqlSchemaMutationPayload) => Promise<{ ok: boolean; message: string }>;
  onSubmitNoSql: (payload: NoSqlSchemaMutationPayload) => Promise<{ ok: boolean; message: string }>;
}

interface SqlFieldDraft {
  value: string;
  isNull: boolean;
}

function getSqlKeyCols(columns: SqlColumn[], row: Record<string, unknown>): Record<string, unknown> {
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

function parseSqlDraftVal(col: SqlColumn, draft: SqlFieldDraft): unknown {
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

interface ColumnRowDraft extends SqlColumnDraft {
  id: string;
}

interface NoSqlFieldRowDraft extends NoSqlFieldSpec {
  id: string;
  previousName?: string;
}

const NOSQL_FIELD_TYPES = ['String', 'Number', 'Boolean', 'Date', 'Array', 'Object'] as const;

function inferSimpleNoSqlType(val: unknown): string {
  if (typeof val === 'number') return 'Number';
  if (typeof val === 'boolean') return 'Boolean';
  if (Array.isArray(val)) return 'Array';
  if (val && typeof val === 'object') return 'Object';
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val)) return 'Date';
  return 'String';
}

export const ErdEntityModal: React.FC<ErdEntityModalProps> = ({
  isOpen,
  project,
  initialMode,
  entityName,
  initialSqlTab = 'schema',
  initialNoSqlTab = 'schema',
  onClose,
  onSubmitSql,
  onSubmitNoSql,
}) => {
  const isSql = project.mode === 'sql';
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // SQL state
  const [sqlTab, setSqlTab] = useState<'schema' | 'rows'>(initialSqlTab);
  const [tableName, setTableName] = useState('');
  const [sqlCols, setSqlCols] = useState<ColumnRowDraft[]>([]);
  const [addingNewRow, setAddingNewRow] = useState(false);
  const [editingRowIdx, setEditingRowIdx] = useState<number | null>(null);
  const [rowDraft, setRowDraft] = useState<Record<string, SqlFieldDraft>>({});
  const [confirmDeleteRowIdx, setConfirmDeleteRowIdx] = useState<number | null>(null);

  // NoSQL state
  const [nosqlTab, setNosqlTab] = useState<'schema' | 'documents'>(initialNoSqlTab);
  const [colName, setColName] = useState('');
  const [nosqlFields, setNosqlFields] = useState<NoSqlFieldRowDraft[]>([]);
  const [initialDocJson, setInitialDocJson] = useState('');
  const [useCustomInitDoc, setUseCustomInitDoc] = useState(false);

  // NoSQL document editor state
  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [docDraftJson, setDocDraftJson] = useState('');
  const [addingNewDoc, setAddingNewDoc] = useState(false);
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);

  const activeSqlTable = useMemo(
    () =>
      initialMode === 'edit' && entityName
        ? project.tables.find((t) => t.name === entityName) || null
        : null,
    [project.tables, initialMode, entityName],
  );

  const activeCollection = useMemo(
    () =>
      initialMode === 'edit' && entityName
        ? project.collections.find((c) => c.name === entityName) || null
        : null,
    [project.collections, initialMode, entityName],
  );

  const lastInitKeyRef = useRef<string>('');

  useEffect(() => {
    if (!isOpen) {
      lastInitKeyRef.current = '';
      return;
    }
    const initKey = `${project.id}|${project.mode}|${initialMode}|${entityName || ''}|${initialSqlTab}|${initialNoSqlTab}`;
    if (lastInitKeyRef.current === initKey) return;
    lastInitKeyRef.current = initKey;

    setFeedback(null);
    setSubmitting(false);
    setAddingNewRow(false);
    setEditingRowIdx(null);
    setConfirmDeleteRowIdx(null);
    setEditingDocId(null);
    setAddingNewDoc(false);
    setConfirmDeleteDocId(null);

    if (isSql) {
      setSqlTab(initialMode === 'edit' ? initialSqlTab : 'schema');
      if (initialMode === 'edit' && entityName) {
        const tbl = project.tables.find((t) => t.name === entityName);
        setTableName(tbl?.name || entityName);
        setSqlCols(
          (tbl?.columns || []).map((c, idx) => {
            const parsed = parseColumnTypeSpec(c.type);
            return {
              id: `col-${idx}-${c.name}`,
              name: c.name,
              previousName: c.name,
              type: parsed.baseType,
              length: c.length || parsed.length || '',
              primaryKey: Boolean(c.primaryKey),
              unique: Boolean(c.unique),
              nullable: c.nullable !== false,
              references: c.references ? { ...c.references } : undefined,
            };
          }),
        );
      } else {
        setTableName('');
        setSqlCols([
          {
            id: 'col-new-0',
            name: 'id',
            type: 'INTEGER',
            length: '',
            primaryKey: true,
            unique: true,
            nullable: false,
          },
          {
            id: 'col-new-1',
            name: 'name',
            type: 'VARCHAR',
            length: '120',
            primaryKey: false,
            unique: false,
            nullable: false,
          },
        ]);
      }
      return;
    }

    // NoSQL initialization
    setNosqlTab(initialMode === 'edit' ? initialNoSqlTab : 'schema');
    if (initialMode === 'edit' && entityName) {
      const col = project.collections.find((c) => c.name === entityName);
      setColName(col?.name || entityName);

      const mergedMap = new Map<string, NoSqlFieldRowDraft>();
      for (const fs of col?.fieldSchema || []) {
        mergedMap.set(fs.name, {
          ...fs,
          id: `nsf-${fs.name}`,
          previousName: fs.name,
        });
      }
      for (const doc of col?.documents || []) {
        for (const [k, v] of Object.entries(doc)) {
          if (!mergedMap.has(k)) {
            mergedMap.set(k, {
              id: `nsf-${k}`,
              name: k,
              previousName: k,
              type: inferSimpleNoSqlType(v),
              length: typeof v === 'string' && v.length > 0 ? String(Math.max(40, v.length * 2)) : '',
              required: k === '_id',
              unique: k === '_id',
            });
          }
        }
      }
      setNosqlFields(Array.from(mergedMap.values()));
    } else {
      setColName('');
      setUseCustomInitDoc(false);
      const defaultFields: NoSqlFieldRowDraft[] = [
        { id: 'nsf-0', name: '_id', type: 'String', length: '36', required: true, unique: true },
        { id: 'nsf-1', name: 'title', type: 'String', length: '120', required: true, unique: false },
        { id: 'nsf-2', name: 'status', type: 'String', length: '30', required: false, unique: false },
      ];
      setNosqlFields(defaultFields);
      setInitialDocJson(
        JSON.stringify({ _id: 'doc_01', title: 'Contoh Dokumen', status: 'aktif' }, null, 2),
      );
    }
  }, [isOpen, isSql, initialMode, entityName, initialSqlTab, initialNoSqlTab, project]);

  // Keep preview JSON template in sync for create NoSQL collection
  useEffect(() => {
    if (!isOpen || isSql || initialMode !== 'create' || useCustomInitDoc) return;
    const sample: Record<string, unknown> = {
      _id: `${(colName || 'col').slice(0, 4)}_01`,
    };
    for (const f of nosqlFields) {
      if (!f.name.trim() || f.name.trim() === '_id') continue;
      sample[f.name.trim()] = buildDefaultNoSqlValue(f);
    }
    setInitialDocJson(JSON.stringify(sample, null, 2));
  }, [isOpen, isSql, initialMode, useCustomInitDoc, colName, nosqlFields]);

  const sqlPreview = useMemo(() => {
    if (!isSql || !tableName.trim() || sqlCols.length === 0) return '';
    try {
      const dialect =
        project.engine === 'postgres' ||
        project.engine === 'cockroachdb' ||
        project.engine === 'timescaledb'
          ? 'postgres'
          : project.engine === 'mysql' || project.engine === 'mariadb' || project.engine === 'tidb'
            ? 'mysql'
            : project.engine === 'clickhouse'
              ? 'clickhouse'
              : 'sqlite';
      return buildCreateTableSql(tableName.trim(), sqlCols, dialect);
    } catch (err) {
      return `-- ${err instanceof Error ? err.message : 'Lengkapi nama & kolom valid'}`;
    }
  }, [isSql, tableName, sqlCols, project.engine]);

  const nosqlValidatorPreview = useMemo(() => {
    if (isSql || !colName.trim()) return '';
    const script = buildNoSqlValidatorScript(
      colName.trim(),
      nosqlFields.filter((f) => f.name.trim()),
    );
    return script?.definition || '';
  }, [isSql, colName, nosqlFields]);

  if (!isOpen) return null;

  const otherTables = project.tables.filter((t) => t.name !== entityName);
  const otherCollections = project.collections.filter((c) => c.name !== entityName);

  const handleAddSqlCol = () => {
    setSqlCols((prev) => [
      ...prev,
      {
        id: `col-${Date.now()}-${prev.length}`,
        name: `column_${prev.length + 1}`,
        type: 'VARCHAR',
        length: '100',
        primaryKey: false,
        unique: false,
        nullable: true,
      },
    ]);
  };

  const handleUpdateSqlCol = (id: string, patch: Partial<ColumnRowDraft>) => {
    setSqlCols((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };

  const handleRemoveSqlCol = (id: string) => {
    setSqlCols((prev) => (prev.length > 1 ? prev.filter((c) => c.id !== id) : prev));
  };

  const handleSaveSql = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    try {
      const cleanCols: SqlColumnDraft[] = sqlCols.map((c) => ({
        name: c.name.trim(),
        previousName: c.previousName,
        type: c.type,
        length: c.length?.trim() || undefined,
        primaryKey: c.primaryKey,
        unique: c.unique,
        nullable: c.nullable,
        references:
          c.references?.table && c.references?.column ? c.references : undefined,
      }));
      const payload: SqlSchemaMutationPayload =
        initialMode === 'create'
          ? { action: 'createTable', tableName: tableName.trim(), columns: cleanCols }
          : {
              action: 'alterTable',
              tableName: entityName || tableName.trim(),
              newTableName: tableName.trim(),
              columns: cleanCols,
            };
      const res = await onSubmitSql(payload);
      if (!res.ok) {
        setFeedback({ ok: false, text: res.message });
      } else {
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddNoSqlField = () => {
    setNosqlFields((prev) => [
      ...prev,
      {
        id: `nsf-${Date.now()}-${prev.length}`,
        name: `field_${prev.length + 1}`,
        type: 'String',
        length: '80',
        required: false,
        unique: false,
      },
    ]);
  };

  const handleUpdateNoSqlField = (id: string, patch: Partial<NoSqlFieldRowDraft>) => {
    setNosqlFields((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  };

  const handleRemoveNoSqlField = (id: string) => {
    setNosqlFields((prev) => prev.filter((f) => f.id !== id));
  };

  const handleSaveNoSqlSchema = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    try {
      const cleanFields: NoSqlFieldSpec[] = nosqlFields
        .filter((f) => f.name.trim())
        .map((f) => ({
          name: f.name.trim(),
          type: f.type,
          length: f.length?.trim() || undefined,
          required: Boolean(f.required),
          unique: Boolean(f.unique),
          refCollection: f.refCollection?.trim() || undefined,
        }));

      if (initialMode === 'create') {
        let parsedInitDoc: Record<string, unknown> | undefined;
        if (initialDocJson.trim()) {
          parsedInitDoc = JSON.parse(initialDocJson) as Record<string, unknown>;
        }
        const res = await onSubmitNoSql({
          action: 'createCollection',
          collectionName: colName.trim(),
          fields: cleanFields,
          initialDocument: parsedInitDoc,
        });
        if (!res.ok) setFeedback({ ok: false, text: res.message });
        else onClose();
      } else {
        const origName = entityName || colName.trim();
        const prevNames = new Set(
          nosqlFields.map((f) => f.previousName).filter((x): x is string => Boolean(x)),
        );
        const curPrevNames = new Set(
          nosqlFields.map((f) => f.previousName).filter((x): x is string => Boolean(x)),
        );
        // Existing keys from documents not in current fields are removed
        const origDocKeys = new Set<string>();
        for (const d of activeCollection?.documents || []) {
          for (const k of Object.keys(d)) origDocKeys.add(k);
        }
        for (const fs of activeCollection?.fieldSchema || []) origDocKeys.add(fs.name);

        const renameFields = nosqlFields
          .filter((f) => f.previousName && f.previousName !== f.name.trim())
          .map((f) => ({ from: f.previousName!, to: f.name.trim() }));

        const removeFields = Array.from(origDocKeys).filter(
          (k) => k !== '_id' && !curPrevNames.has(k) && !cleanFields.some((cf) => cf.name === k),
        );

        const addFields = nosqlFields
          .filter((f) => !f.previousName && f.name.trim() && f.name.trim() !== '_id' && !prevNames.has(f.name.trim()))
          .map((f) => ({ name: f.name.trim(), defaultValue: buildDefaultNoSqlValue(f) }));

        const res = await onSubmitNoSql({
          action: 'updateCollection',
          collectionName: origName,
          newName: colName.trim(),
          fields: cleanFields,
          addFields,
          renameFields,
          removeFields,
        });
        if (!res.ok) setFeedback({ ok: false, text: res.message });
        else onClose();
      }
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'JSON dokumen awal tidak valid.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartNewDoc = () => {
    const template: Record<string, unknown> = {
      _id: `${(colName || 'doc').slice(0, 4)}_${Date.now().toString(36).slice(-4)}`,
    };
    for (const f of nosqlFields) {
      if (f.name !== '_id' && f.name.trim()) {
        template[f.name.trim()] = buildDefaultNoSqlValue(f);
      }
    }
    setEditingDocId(null);
    setAddingNewDoc(true);
    setDocDraftJson(JSON.stringify(template, null, 2));
    setFeedback(null);
  };

  const handleSaveDoc = async () => {
    if (!activeCollection) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const parsed = JSON.parse(docDraftJson) as Record<string, unknown>;
      const res = addingNewDoc
        ? await onSubmitNoSql({
            action: 'insertDocument',
            collectionName: activeCollection.name,
            document: parsed,
          })
        : await onSubmitNoSql({
            action: 'updateDocument',
            collectionName: activeCollection.name,
            documentId: editingDocId!,
            document: parsed,
          });
      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        setAddingNewDoc(false);
        setEditingDocId(null);
      }
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Format JSON dokumen tidak valid.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartNewSqlRow = () => {
    if (!activeSqlTable) return;
    const init: Record<string, SqlFieldDraft> = {};
    for (const col of activeSqlTable.columns) {
      const isAutoPk = Boolean(col.primaryKey && /^(INT|INTEGER|BIGINT|SERIAL|BIGSERIAL)/i.test(col.type));
      init[col.name] = { value: '', isNull: isAutoPk };
    }
    setRowDraft(init);
    setEditingRowIdx(null);
    setAddingNewRow(true);
    setFeedback(null);
  };

  const handleStartEditSqlRow = (idx: number) => {
    if (!activeSqlTable) return;
    const row = activeSqlTable.rows[idx];
    if (!row) return;
    const init: Record<string, SqlFieldDraft> = {};
    for (const col of activeSqlTable.columns) {
      const val = row[col.name];
      if (val === null || val === undefined) {
        init[col.name] = { value: '', isNull: true };
      } else if (typeof val === 'object') {
        init[col.name] = { value: JSON.stringify(val), isNull: false };
      } else {
        init[col.name] = { value: String(val), isNull: false };
      }
    }
    setRowDraft(init);
    setAddingNewRow(false);
    setEditingRowIdx(idx);
    setFeedback(null);
  };

  const handleSaveSqlRow = async () => {
    if (!activeSqlTable) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const rowPayload: Record<string, unknown> = {};
      for (const col of activeSqlTable.columns) {
        const draft = rowDraft[col.name] || { value: '', isNull: true };
        if (
          addingNewRow &&
          col.primaryKey &&
          /^(INT|INTEGER|BIGINT|SERIAL|BIGSERIAL)/i.test(col.type) &&
          draft.isNull &&
          !draft.value.trim()
        ) {
          continue;
        }
        rowPayload[col.name] = parseSqlDraftVal(col, draft);
      }
      const origRow = editingRowIdx !== null ? activeSqlTable.rows[editingRowIdx] || {} : {};
      const res = addingNewRow
        ? await onSubmitSql({
            action: 'insertRow',
            tableName: activeSqlTable.name,
            row: rowPayload,
          })
        : await onSubmitSql({
            action: 'updateRow',
            tableName: activeSqlTable.name,
            keyColumns: getSqlKeyCols(activeSqlTable.columns, origRow),
            rowIndex: editingRowIdx ?? 0,
            row: rowPayload,
          });
      setFeedback({ ok: res.ok, text: res.message });
      if (res.ok) {
        setAddingNewRow(false);
        setEditingRowIdx(null);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDeleteSqlRow = async (idx: number) => {
    if (!activeSqlTable) return;
    const row = activeSqlTable.rows[idx];
    if (!row) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await onSubmitSql({
        action: 'deleteRow',
        tableName: activeSqlTable.name,
        keyColumns: getSqlKeyCols(activeSqlTable.columns, row),
        rowIndex: idx,
      });
      setFeedback({ ok: res.ok, text: res.message });
      setConfirmDeleteRowIdx(null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDeleteDoc = async (docId: string) => {
    if (!activeCollection) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await onSubmitNoSql({
        action: 'deleteDocument',
        collectionName: activeCollection.name,
        documentId: docId,
      });
      setFeedback({ ok: res.ok, text: res.message });
      setConfirmDeleteDocId(null);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/55 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={
        isSql
          ? initialMode === 'create'
            ? 'Tambah Tabel Baru'
            : `Edit Tabel ${entityName}`
          : initialMode === 'create'
            ? 'Buat Koleksi NoSQL Baru'
            : `Kelola Koleksi ${entityName}`
      }
    >
      <div
        className="w-full max-w-4xl max-h-[90vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Header */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3 shrink-0"
          style={{
            backgroundColor: 'var(--surface-subtle)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {isSql ? (
              <Table2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            ) : (
              <Database className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            )}
            <div className="min-w-0">
              <h2 className="text-sm font-bold truncate">
                {isSql
                  ? initialMode === 'create'
                    ? 'Tambah Tabel SQL di ERD'
                    : `Edit Tabel SQL: ${entityName}`
                  : initialMode === 'create'
                    ? 'Buat Koleksi NoSQL Baru'
                    : `Edit Koleksi NoSQL: ${entityName}`}
              </h2>
              <p className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                {project.source === 'server'
                  ? `Perubahan langsung diterapkan ke server ${project.engine?.toUpperCase() || 'DB'}`
                  : 'Perubahan langsung memperbarui proyek dan diagram ERD'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal editor entitas"
            className="p-1.5 rounded-lg hover:bg-slate-500/10 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* SQL Tabs (Edit Mode) */}
        {isSql && initialMode === 'edit' && (
          <div
            className="px-5 py-2 border-b flex items-center gap-2 shrink-0"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <button
              type="button"
              onClick={() => setSqlTab('schema')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              style={{
                backgroundColor: sqlTab === 'schema' ? 'var(--accent-soft)' : 'transparent',
                color: sqlTab === 'schema' ? 'var(--accent-text)' : 'var(--text-secondary)',
              }}
            >
              <Database className="w-3.5 h-3.5" />
              <span>Struktur Kolom &amp; FK</span>
            </button>
            <button
              type="button"
              onClick={() => setSqlTab('rows')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              style={{
                backgroundColor: sqlTab === 'rows' ? 'var(--accent-soft)' : 'transparent',
                color: sqlTab === 'rows' ? 'var(--accent-text)' : 'var(--text-secondary)',
              }}
            >
              <Table2 className="w-3.5 h-3.5" />
              <span className="font-mono-tabular">
                Data &amp; Baris ({activeSqlTable?.rowCount ?? activeSqlTable?.rows.length ?? 0})
              </span>
            </button>
          </div>
        )}

        {/* NoSQL Comfortable Tabs */}
        {!isSql && initialMode === 'edit' && (
          <div
            className="px-5 py-2 border-b flex items-center gap-2 shrink-0"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <button
              type="button"
              onClick={() => setNosqlTab('schema')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              style={{
                backgroundColor: nosqlTab === 'schema' ? 'var(--accent-soft)' : 'transparent',
                color: nosqlTab === 'schema' ? 'var(--accent-text)' : 'var(--text-secondary)',
              }}
            >
              <Database className="w-3.5 h-3.5" />
              <span>Struktur Field &amp; Validator</span>
            </button>
            <button
              type="button"
              onClick={() => setNosqlTab('documents')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              style={{
                backgroundColor: nosqlTab === 'documents' ? 'var(--accent-soft)' : 'transparent',
                color: nosqlTab === 'documents' ? 'var(--accent-text)' : 'var(--text-secondary)',
              }}
            >
              <FileJson2 className="w-3.5 h-3.5" />
              <span className="font-mono-tabular">
                Dokumen JSON ({activeCollection?.documents.length ?? 0})
              </span>
            </button>
          </div>
        )}

        {/* Body */}
        {isSql && sqlTab === 'rows' && initialMode === 'edit' ? (
          <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {feedback && (
                <div
                  className={`px-3.5 py-2.5 rounded-lg border text-xs ${
                    feedback.ok
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Tambah, ubah, atau hapus baris pada tabel <strong>{activeSqlTable?.name}</strong>.
                </p>
                <button
                  type="button"
                  onClick={handleStartNewSqlRow}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white rounded-lg cursor-pointer shrink-0"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tambah Baris</span>
                </button>
              </div>

              {(addingNewRow || editingRowIdx !== null) && activeSqlTable && (
                <div
                  className="p-3.5 rounded-xl border space-y-3"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    borderColor: 'var(--accent-primary)',
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">
                      {addingNewRow ? 'Tambah Baris Baru' : `Edit Baris #${(editingRowIdx ?? 0) + 1}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingNewRow(false);
                        setEditingRowIdx(null);
                      }}
                      className="text-xs hover:underline cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Batal
                    </button>
                  </div>

                  <div className="grid sm:grid-cols-2 gap-2.5">
                    {activeSqlTable.columns.map((col) => {
                      const draft = rowDraft[col.name] || { value: '', isNull: false };
                      const isBool = /BOOL/i.test(col.type);
                      const isNum = /INT|DECIMAL|NUMERIC|REAL|DOUBLE|FLOAT|SERIAL/.test(col.type);
                      const isAutoPkHint =
                        addingNewRow &&
                        col.primaryKey &&
                        /^(INT|INTEGER|BIGINT|SERIAL|BIGSERIAL)/i.test(col.type);

                      return (
                        <div key={col.name} className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <label className="text-[11px] font-semibold font-mono-tabular">
                              {col.name}{' '}
                              <span className="font-normal" style={{ color: 'var(--text-muted)' }}>
                                ({col.type})
                              </span>
                            </label>
                            {(col.nullable !== false || isAutoPkHint) && (
                              <label className="inline-flex items-center gap-1 text-[10px] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={draft.isNull}
                                  onChange={(e) =>
                                    setRowDraft((prev) => ({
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
                              value={draft.value === 'true' || draft.value === '1' ? 'true' : 'false'}
                              onChange={(e) =>
                                setRowDraft((prev) => ({
                                  ...prev,
                                  [col.name]: { value: e.target.value, isNull: false },
                                }))
                              }
                              className="w-full px-2.5 py-1.5 text-xs font-mono-tabular rounded-lg border outline-none"
                              style={{
                                backgroundColor: 'var(--surface-panel)',
                                borderColor: 'var(--border-hairline)',
                              }}
                            >
                              <option value="true">true</option>
                              <option value="false">false</option>
                            </select>
                          ) : (
                            <input
                              type={isNum ? 'number' : 'text'}
                              step={isNum ? 'any' : undefined}
                              disabled={draft.isNull}
                              value={draft.isNull ? '' : draft.value}
                              placeholder={
                                isAutoPkHint ? 'Otomatis' : draft.isNull ? 'NULL' : `Nilai ${col.name}`
                              }
                              onChange={(e) =>
                                setRowDraft((prev) => ({
                                  ...prev,
                                  [col.name]: { value: e.target.value, isNull: false },
                                }))
                              }
                              className="w-full px-2.5 py-1.5 text-xs font-mono-tabular rounded-lg border outline-none disabled:opacity-50"
                              style={{
                                backgroundColor: 'var(--surface-panel)',
                                borderColor: 'var(--border-hairline)',
                              }}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleSaveSqlRow()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white rounded-lg cursor-pointer"
                      style={{ backgroundColor: 'var(--accent-primary)' }}
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{submitting ? 'Menyimpan...' : 'Simpan Baris'}</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="rounded-xl border overflow-x-auto" style={{ borderColor: 'var(--border-hairline)' }}>
                {(activeSqlTable?.rows || []).length === 0 ? (
                  <p className="text-xs py-6 text-center" style={{ color: 'var(--text-muted)' }}>
                    Belum ada baris di tabel ini. Klik &ldquo;Tambah Baris&rdquo; untuk menambahkan.
                  </p>
                ) : (
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr
                        className="border-b"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      >
                        <th className="px-2.5 py-2 text-right w-8" style={{ color: 'var(--text-muted)' }}>
                          #
                        </th>
                        {activeSqlTable!.columns.map((c) => (
                          <th key={c.name} className="px-2.5 py-2 font-semibold whitespace-nowrap">
                            {c.name}
                          </th>
                        ))}
                        <th className="px-2.5 py-2 text-right whitespace-nowrap">Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeSqlTable!.rows.map((row, idx) => {
                        const isDel = confirmDeleteRowIdx === idx;
                        return (
                          <tr
                            key={idx}
                            className="border-b hover:bg-slate-500/5"
                            style={{ borderColor: 'var(--border-hairline)' }}
                          >
                            <td
                              className="px-2.5 py-2 text-right font-mono-tabular"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {idx + 1}
                            </td>
                            {activeSqlTable!.columns.map((c) => {
                              const v = row[c.name];
                              const text =
                                v === null || v === undefined
                                  ? 'NULL'
                                  : typeof v === 'object'
                                    ? JSON.stringify(v)
                                    : String(v);
                              return (
                                <td
                                  key={c.name}
                                  className="px-2.5 py-2 max-w-[180px] truncate font-mono-tabular"
                                  style={{
                                    color:
                                      v === null || v === undefined
                                        ? 'var(--text-muted)'
                                        : 'var(--text-primary)',
                                  }}
                                  title={text}
                                >
                                  {text}
                                </td>
                              );
                            })}
                            <td className="px-2.5 py-1.5 text-right whitespace-nowrap">
                              {isDel ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleConfirmDeleteSqlRow(idx)}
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
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditSqlRow(idx)}
                                    aria-label={`Edit baris tabel ${idx + 1}`}
                                    className="p-1 rounded hover:bg-slate-500/10 cursor-pointer"
                                    style={{ color: 'var(--text-secondary)' }}
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteRowIdx(idx)}
                                    aria-label={`Hapus baris tabel ${idx + 1}`}
                                    className="p-1 rounded hover:text-red-500 cursor-pointer"
                                    style={{ color: 'var(--text-muted)' }}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>

            <div
              className="px-5 py-3 border-t flex justify-end shrink-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium rounded-lg border cursor-pointer"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                Selesai
              </button>
            </div>
          </div>
        ) : isSql ? (
          <form onSubmit={handleSaveSql} className="flex-1 flex flex-col min-h-0 overflow-hidden">
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {feedback && (
                <div
                  className={`px-3.5 py-2.5 rounded-lg border text-xs ${
                    feedback.ok
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <div className="grid sm:grid-cols-2 gap-3 items-end">
                <div className="space-y-1">
                  <label htmlFor="erd-sql-tablename" className="text-xs font-semibold">
                    Nama Tabel
                  </label>
                  <input
                    id="erd-sql-tablename"
                    type="text"
                    required
                    value={tableName}
                    onChange={(e) => setTableName(e.target.value)}
                    placeholder="misal: invoices"
                    className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleAddSqlCol}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border hover:opacity-85 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Tambah Kolom</span>
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <div
                  className="hidden md:grid grid-cols-12 gap-2 px-2 text-[11px] font-semibold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <span className="col-span-3">Kolom</span>
                  <span className="col-span-2">Tipe Data</span>
                  <span className="col-span-2">Length / Presisi</span>
                  <span className="col-span-2">Atribut</span>
                  <span className="col-span-2">Relasi FK</span>
                  <span className="col-span-1 text-right">Aksi</span>
                </div>

                {sqlCols.map((col, idx) => {
                  const refTblObj = otherTables.find((t) => t.name === col.references?.table);
                  const cardinalityHint = col.references?.table
                    ? col.unique || col.primaryKey
                      ? '1:1'
                      : '1:N'
                    : null;

                  return (
                    <div
                      key={col.id}
                      className="p-2.5 rounded-xl border grid grid-cols-1 md:grid-cols-12 gap-2 items-center"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                      }}
                    >
                      <input
                        type="text"
                        required
                        aria-label={`Nama kolom ${idx + 1}`}
                        value={col.name}
                        onChange={(e) => handleUpdateSqlCol(col.id, { name: e.target.value })}
                        placeholder="nama_kolom"
                        className="md:col-span-3 px-2.5 py-1.5 text-xs font-mono-tabular rounded-lg border outline-none"
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      />

                      <select
                        aria-label={`Tipe data kolom ${col.name}`}
                        value={SQL_BASE_TYPES.includes(col.type as never) ? col.type : 'VARCHAR'}
                        onChange={(e) => handleUpdateSqlCol(col.id, { type: e.target.value })}
                        className="md:col-span-2 px-2 py-1.5 text-xs font-mono-tabular rounded-lg border outline-none"
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      >
                        {SQL_BASE_TYPES.map((tp) => (
                          <option key={tp} value={tp}>
                            {tp}
                          </option>
                        ))}
                      </select>

                      <input
                        type="text"
                        aria-label={`Panjang tipe kolom ${col.name}`}
                        value={col.length || ''}
                        onChange={(e) => handleUpdateSqlCol(col.id, { length: e.target.value })}
                        placeholder="misal: 120 atau 12,2"
                        className="md:col-span-2 px-2.5 py-1.5 text-xs font-mono-tabular rounded-lg border outline-none"
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      />

                      <div className="md:col-span-2 flex items-center gap-2 text-[11px]">
                        <label className="inline-flex items-center gap-1 cursor-pointer" title="Primary Key">
                          <input
                            type="checkbox"
                            checked={Boolean(col.primaryKey)}
                            onChange={(e) =>
                              handleUpdateSqlCol(col.id, {
                                primaryKey: e.target.checked,
                                nullable: e.target.checked ? false : col.nullable,
                              })
                            }
                          />
                          <KeyRound className="w-3 h-3 text-amber-500" />
                          <span>PK</span>
                        </label>
                        <label className="inline-flex items-center gap-1 cursor-pointer" title="Unique">
                          <input
                            type="checkbox"
                            checked={Boolean(col.unique)}
                            onChange={(e) => handleUpdateSqlCol(col.id, { unique: e.target.checked })}
                          />
                          <span>UQ</span>
                        </label>
                        <label className="inline-flex items-center gap-1 cursor-pointer" title="Not Null">
                          <input
                            type="checkbox"
                            checked={col.nullable === false}
                            disabled={Boolean(col.primaryKey)}
                            onChange={(e) => handleUpdateSqlCol(col.id, { nullable: !e.target.checked })}
                          />
                          <span>NN</span>
                        </label>
                      </div>

                      <div className="md:col-span-2 flex items-center gap-1">
                        <select
                          aria-label={`Tabel FK untuk ${col.name}`}
                          value={col.references?.table || ''}
                          onChange={(e) => {
                            const tbl = e.target.value;
                            if (!tbl) {
                              handleUpdateSqlCol(col.id, { references: undefined });
                            } else {
                              const target = otherTables.find((t) => t.name === tbl);
                              const defaultCol =
                                target?.columns.find((c) => c.primaryKey)?.name ||
                                target?.columns[0]?.name ||
                                'id';
                              handleUpdateSqlCol(col.id, {
                                references: { table: tbl, column: defaultCol },
                              });
                            }
                          }}
                          className="w-full px-1.5 py-1.5 text-[11px] font-mono-tabular rounded-lg border outline-none"
                          style={{
                            backgroundColor: 'var(--surface-panel)',
                            borderColor: 'var(--border-hairline)',
                          }}
                        >
                          <option value="">-- Non-FK --</option>
                          {otherTables.map((t) => (
                            <option key={t.name} value={t.name}>
                              → {t.name}
                            </option>
                          ))}
                        </select>
                        {refTblObj && col.references && (
                          <select
                            aria-label={`Kolom FK untuk ${col.name}`}
                            value={col.references.column}
                            onChange={(e) =>
                              handleUpdateSqlCol(col.id, {
                                references: {
                                  table: col.references!.table,
                                  column: e.target.value,
                                },
                              })
                            }
                            className="w-20 px-1 py-1.5 text-[11px] font-mono-tabular rounded-lg border outline-none"
                            style={{
                              backgroundColor: 'var(--surface-panel)',
                              borderColor: 'var(--border-hairline)',
                            }}
                          >
                            {refTblObj.columns.map((rc) => (
                              <option key={rc.name} value={rc.name}>
                                {rc.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      <div className="md:col-span-1 flex items-center justify-end gap-1.5">
                        {cardinalityHint && (
                          <span
                            className="text-[10px] font-mono-tabular font-bold"
                            style={{ color: 'var(--accent-primary)' }}
                          >
                            {cardinalityHint}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleRemoveSqlCol(col.id)}
                          disabled={sqlCols.length <= 1}
                          aria-label={`Hapus kolom ${col.name}`}
                          className="p-1.5 rounded-md hover:text-red-500 disabled:opacity-30 cursor-pointer"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {sqlPreview && (
                <div className="space-y-1.5">
                  <span className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    Pratinjau DDL SQL ({(project.engine || 'sqlite').toUpperCase()}):
                  </span>
                  <pre
                    className="p-3 rounded-xl border text-[11px] font-mono-tabular overflow-x-auto"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    {sqlPreview}
                  </pre>
                </div>
              )}
            </div>

            <div
              className="px-5 py-3 border-t flex items-center justify-end gap-2 shrink-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <button
                type="button"
                onClick={onClose}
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
                disabled={submitting || !tableName.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white rounded-lg disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              >
                <Save className="w-3.5 h-3.5" />
                <span>
                  {submitting
                    ? 'Menyimpan...'
                    : initialMode === 'create'
                      ? 'Buat Tabel di DB'
                      : 'Simpan Perubahan Tabel'}
                </span>
              </button>
            </div>
          </form>
        ) : nosqlTab === 'schema' ? (
          <form onSubmit={handleSaveNoSqlSchema} className="flex-1 flex flex-col min-h-0 overflow-hidden">
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {feedback && (
                <div
                  className={`px-3.5 py-2.5 rounded-lg border text-xs ${
                    feedback.ok
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <div className="grid sm:grid-cols-2 gap-3 items-end">
                <div className="space-y-1">
                  <label htmlFor="erd-nosql-colname" className="text-xs font-semibold">
                    Nama Koleksi NoSQL
                  </label>
                  <input
                    id="erd-nosql-colname"
                    type="text"
                    required
                    value={colName}
                    onChange={(e) => setColName(e.target.value)}
                    placeholder="misal: app_events"
                    className="w-full px-3 py-2 text-xs font-mono-tabular rounded-lg border outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleAddNoSqlField}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border hover:opacity-85 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Tambah Field Koleksi</span>
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <div
                  className="hidden md:grid grid-cols-12 gap-2 px-2 text-[11px] font-semibold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <span className="col-span-3">Nama Field</span>
                  <span className="col-span-2">Tipe Field</span>
                  <span className="col-span-2">Max Length</span>
                  <span className="col-span-2">Aturan</span>
                  <span className="col-span-2">Referensi Koleksi</span>
                  <span className="col-span-1 text-right">Aksi</span>
                </div>

                {nosqlFields.map((field, idx) => {
                  const isPk = field.name === '_id';
                  return (
                    <div
                      key={field.id}
                      className="p-2.5 rounded-xl border grid grid-cols-1 md:grid-cols-12 gap-2 items-center"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border-hairline)',
                      }}
                    >
                      <input
                        type="text"
                        required
                        disabled={isPk}
                        aria-label={`Nama field ${idx + 1}`}
                        value={field.name}
                        onChange={(e) => handleUpdateNoSqlField(field.id, { name: e.target.value })}
                        placeholder="nama_field"
                        className="md:col-span-3 px-2.5 py-1.5 text-xs font-mono-tabular rounded-lg border outline-none disabled:opacity-70"
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      />

                      <select
                        aria-label={`Tipe field ${field.name}`}
                        value={NOSQL_FIELD_TYPES.includes(field.type as never) ? field.type : 'String'}
                        onChange={(e) => handleUpdateNoSqlField(field.id, { type: e.target.value })}
                        className="md:col-span-2 px-2 py-1.5 text-xs font-mono-tabular rounded-lg border outline-none"
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      >
                        {NOSQL_FIELD_TYPES.map((tp) => (
                          <option key={tp} value={tp}>
                            {tp}
                          </option>
                        ))}
                      </select>

                      <input
                        type="text"
                        aria-label={`Panjang maksimal field ${field.name}`}
                        value={field.length || ''}
                        onChange={(e) => handleUpdateNoSqlField(field.id, { length: e.target.value })}
                        placeholder="misal: 80"
                        className="md:col-span-2 px-2.5 py-1.5 text-xs font-mono-tabular rounded-lg border outline-none"
                        style={{
                          backgroundColor: 'var(--surface-panel)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      />

                      <div className="md:col-span-2 flex items-center gap-2 text-[11px]">
                        <label className="inline-flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(field.required || isPk)}
                            disabled={isPk}
                            onChange={(e) =>
                              handleUpdateNoSqlField(field.id, { required: e.target.checked })
                            }
                          />
                          <span>Wajib</span>
                        </label>
                        <label className="inline-flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(field.unique || isPk)}
                            disabled={isPk}
                            onChange={(e) =>
                              handleUpdateNoSqlField(field.id, { unique: e.target.checked })
                            }
                          />
                          <span>Unique</span>
                        </label>
                      </div>

                      <div className="md:col-span-2 flex items-center gap-1">
                        <Link2 className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                        <select
                          aria-label={`Referensi koleksi untuk ${field.name}`}
                          disabled={isPk}
                          value={field.refCollection || ''}
                          onChange={(e) =>
                            handleUpdateNoSqlField(field.id, {
                              refCollection: e.target.value || undefined,
                            })
                          }
                          className="w-full px-1.5 py-1.5 text-[11px] font-mono-tabular rounded-lg border outline-none disabled:opacity-50"
                          style={{
                            backgroundColor: 'var(--surface-panel)',
                            borderColor: 'var(--border-hairline)',
                          }}
                        >
                          <option value="">-- Tidak Ada --</option>
                          {otherCollections.map((c) => (
                            <option key={c.name} value={c.name}>
                              → {c.name}._id
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="md:col-span-1 flex justify-end">
                        <button
                          type="button"
                          disabled={isPk}
                          onClick={() => handleRemoveNoSqlField(field.id)}
                          aria-label={`Hapus field ${field.name}`}
                          className="p-1.5 rounded-md hover:text-red-500 disabled:opacity-25 cursor-pointer"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {initialMode === 'create' && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="nosql-init-doc" className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      Dokumen Sampel Awal (JSON)
                    </label>
                    {useCustomInitDoc && (
                      <button
                        type="button"
                        onClick={() => setUseCustomInitDoc(false)}
                        className="text-[11px] hover:underline cursor-pointer"
                        style={{ color: 'var(--accent-primary)' }}
                      >
                        Sinkronkan dari daftar field
                      </button>
                    )}
                  </div>
                  <textarea
                    id="nosql-init-doc"
                    rows={5}
                    value={initialDocJson}
                    onChange={(e) => {
                      setUseCustomInitDoc(true);
                      setInitialDocJson(e.target.value);
                    }}
                    className="w-full p-3 rounded-xl border text-xs font-mono-tabular outline-none"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  />
                </div>
              )}

              {nosqlValidatorPreview && (
                <div className="space-y-1.5">
                  <span className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    Pratinjau MongoDB $jsonSchema Validator (Otomatis):
                  </span>
                  <pre
                    className="p-3 rounded-xl border text-[11px] font-mono-tabular overflow-x-auto max-h-40"
                    style={{
                      backgroundColor: 'var(--surface-subtle)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    {nosqlValidatorPreview}
                  </pre>
                </div>
              )}
            </div>

            <div
              className="px-5 py-3 border-t flex items-center justify-end gap-2 shrink-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <button
                type="button"
                onClick={onClose}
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
                disabled={submitting || !colName.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white rounded-lg disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              >
                <Save className="w-3.5 h-3.5" />
                <span>
                  {submitting
                    ? 'Menyimpan...'
                    : initialMode === 'create'
                      ? 'Buat Koleksi NoSQL'
                      : 'Simpan Struktur Koleksi'}
                </span>
              </button>
            </div>
          </form>
        ) : (
          /* NoSQL Tab 2: Comfortable Document JSON CRUD Manager */
          <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {feedback && (
                <div
                  className={`px-3.5 py-2.5 rounded-lg border text-xs ${
                    feedback.ok
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Tambah, sunting, atau hapus dokumen JSON di koleksi <strong>{activeCollection?.name}</strong>.
                </p>
                <button
                  type="button"
                  onClick={handleStartNewDoc}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white rounded-lg cursor-pointer shrink-0"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Dokumen Baru</span>
                </button>
              </div>

              {(addingNewDoc || editingDocId !== null) && (
                <div
                  className="p-3.5 rounded-xl border space-y-2.5"
                  style={{
                    backgroundColor: 'var(--surface-subtle)',
                    borderColor: 'var(--accent-primary)',
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">
                      {addingNewDoc ? 'Tambah Dokumen Baru (JSON)' : `Edit Dokumen _id: ${editingDocId}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingNewDoc(false);
                        setEditingDocId(null);
                      }}
                      className="text-xs hover:underline cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Batal
                    </button>
                  </div>
                  <textarea
                    rows={7}
                    aria-label="Editor JSON dokumen"
                    value={docDraftJson}
                    onChange={(e) => setDocDraftJson(e.target.value)}
                    className="w-full p-3 rounded-lg border text-xs font-mono-tabular outline-none"
                    style={{
                      backgroundColor: 'var(--surface-panel)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleSaveDoc()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white rounded-lg cursor-pointer"
                      style={{ backgroundColor: 'var(--accent-primary)' }}
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{submitting ? 'Menyimpan...' : 'Simpan Dokumen'}</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                {(activeCollection?.documents || []).length === 0 ? (
                  <p className="text-xs py-6 text-center" style={{ color: 'var(--text-muted)' }}>
                    Belum ada dokumen di koleksi ini. Klik &ldquo;Dokumen Baru&rdquo; untuk menambahkan.
                  </p>
                ) : (
                  (activeCollection?.documents || []).map((doc, idx) => {
                    const docId = String(doc._id ?? `idx_${idx}`);
                    const isConfirmingDel = confirmDeleteDocId === docId;
                    return (
                      <div
                        key={docId}
                        className="rounded-xl border overflow-hidden"
                        style={{
                          backgroundColor: 'var(--surface-subtle)',
                          borderColor: 'var(--border-hairline)',
                        }}
                      >
                        <div
                          className="px-3.5 py-2 border-b flex items-center justify-between gap-2"
                          style={{ borderColor: 'var(--border-hairline)' }}
                        >
                          <span className="text-xs font-mono-tabular font-semibold truncate">
                            _id: {docId}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setAddingNewDoc(false);
                                setEditingDocId(docId);
                                setDocDraftJson(JSON.stringify(doc, null, 2));
                              }}
                              className="px-2.5 py-1 text-[11px] font-medium rounded-md border cursor-pointer"
                              style={{
                                backgroundColor: 'var(--surface-panel)',
                                borderColor: 'var(--border-hairline)',
                              }}
                            >
                              Edit JSON
                            </button>
                            {isConfirmingDel ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void handleConfirmDeleteDoc(docId)}
                                  className="px-2 py-1 text-[11px] font-semibold text-white bg-red-600 rounded-md cursor-pointer"
                                >
                                  Hapus Pasti
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteDocId(null)}
                                  className="px-2 py-1 text-[11px] rounded-md cursor-pointer"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  Batal
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteDocId(docId)}
                                aria-label={`Hapus dokumen ${docId}`}
                                className="p-1.5 rounded-md hover:text-red-500 cursor-pointer"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                        <pre className="p-3 text-[11px] font-mono-tabular overflow-x-auto max-h-40">
                          {JSON.stringify(doc, null, 2)}
                        </pre>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div
              className="px-5 py-3 border-t flex justify-end shrink-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium rounded-lg border cursor-pointer"
                style={{
                  backgroundColor: 'var(--surface-subtle)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                Selesai
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
