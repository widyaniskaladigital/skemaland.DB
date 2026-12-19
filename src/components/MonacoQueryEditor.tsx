import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import * as monaco from 'monaco-editor';
import Editor, { loader } from '@monaco-editor/react';
import editorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import type { DatabaseProject } from '../types/db';
import {
  analyzeQueryDiagnostics,
  getDialectProfile,
  getHoverDocumentation,
  getSmartCompletionItems,
  type AutocompleteItemKind,
  type QueryDiagnostic,
} from '../utils/monacoAutocomplete';

// Configure Monaco workers locally so the editor works 100% offline, in Vite build, and in Tauri desktop/mobile
const globalWithMonaco = globalThis as unknown as {
  MonacoEnvironment?: monaco.Environment;
};

if (!globalWithMonaco.MonacoEnvironment) {
  globalWithMonaco.MonacoEnvironment = {
    getWorker(_moduleId: string, label: string) {
      if (label === 'json') {
        return new jsonWorker();
      }
      return new editorWorker();
    },
  };
}

loader.config({ monaco });

let themesRegistered = false;
function ensureCustomThemes() {
  if (themesRegistered) return;
  themesRegistered = true;

  monaco.editor.defineTheme('skemalens-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'keyword', foreground: 'B91C1C', fontStyle: 'bold' },
      { token: 'operator.sql', foreground: '9333EA' },
      { token: 'string.sql', foreground: '047857' },
      { token: 'string.value.json', foreground: '047857' },
      { token: 'string.key.json', foreground: '1D4ED8' },
      { token: 'number', foreground: '4338CA' },
      { token: 'comment', foreground: '64748B', fontStyle: 'italic' },
    ],
    colors: {
      'editor.background': '#ffffff00',
      'editor.lineHighlightBackground': '#f1f5f966',
      'editorCursor.foreground': '#dc2626',
      'editorLineNumber.foreground': '#94a3b8',
      'editorLineNumber.activeForeground': '#334155',
      'editorSuggestWidget.background': '#ffffff',
      'editorSuggestWidget.border': '#e2e8f0',
      'editorSuggestWidget.selectedBackground': '#fee2e2',
    },
  });

  monaco.editor.defineTheme('skemalens-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'keyword', foreground: 'FB7185', fontStyle: 'bold' },
      { token: 'operator.sql', foreground: 'C084FC' },
      { token: 'string.sql', foreground: '34D399' },
      { token: 'string.value.json', foreground: '34D399' },
      { token: 'string.key.json', foreground: '93C5FD' },
      { token: 'number', foreground: 'A5B4FC' },
      { token: 'comment', foreground: '64748B', fontStyle: 'italic' },
    ],
    colors: {
      'editor.background': '#0f172a00',
      'editor.lineHighlightBackground': '#1e293b66',
      'editorCursor.foreground': '#fb7185',
      'editorLineNumber.foreground': '#64748b',
      'editorLineNumber.activeForeground': '#e2e8f0',
      'editorSuggestWidget.background': '#131729',
      'editorSuggestWidget.border': '#2c355b',
      'editorSuggestWidget.selectedBackground': '#e11d4833',
    },
  });
}

function mapAutocompleteKind(kind: AutocompleteItemKind): monaco.languages.CompletionItemKind {
  switch (kind) {
    case 'table':
    case 'collection':
      return monaco.languages.CompletionItemKind.Struct;
    case 'column':
    case 'field':
      return monaco.languages.CompletionItemKind.Field;
    case 'view':
      return monaco.languages.CompletionItemKind.Interface;
    case 'function':
      return monaco.languages.CompletionItemKind.Function;
    case 'operator':
      return monaco.languages.CompletionItemKind.Operator;
    case 'snippet':
      return monaco.languages.CompletionItemKind.Snippet;
    case 'database':
      return monaco.languages.CompletionItemKind.Module;
    case 'keyword':
    default:
      return monaco.languages.CompletionItemKind.Keyword;
  }
}

export interface MonacoQueryEditorHandle {
  triggerAutocomplete: () => void;
  insertTextAtCursor: (snippetText: string) => void;
  getRunnableQuery: () => string;
  focus: () => void;
}

interface MonacoQueryEditorProps {
  project: DatabaseProject;
  value: string;
  onChange: (value: string) => void;
  onRunQuery: (queryToRun?: string) => void;
  onDiagnosticsChange?: (diagnostics: QueryDiagnostic[]) => void;
  isDark?: boolean;
  height?: number;
}

export const MonacoQueryEditor = forwardRef<MonacoQueryEditorHandle, MonacoQueryEditorProps>(
  ({ project, value, onChange, onRunQuery, onDiagnosticsChange, isDark, height = 210 }, ref) => {
    const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const projectRef = useRef<DatabaseProject>(project);
    const onRunQueryRef = useRef(onRunQuery);
    const disposablesRef = useRef<monaco.IDisposable[]>([]);

    projectRef.current = project;
    onRunQueryRef.current = onRunQuery;

    const [domIsDark, setDomIsDark] = useState(() =>
      typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : false,
    );

    useEffect(() => {
      if (typeof document === 'undefined' || isDark !== undefined) return;
      const obs = new MutationObserver(() => {
        setDomIsDark(document.documentElement.classList.contains('dark'));
      });
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
      return () => obs.disconnect();
    }, [isDark]);

    const effectiveDark = isDark ?? domIsDark;
    const dialect = useMemo(
      () => getDialectProfile(project.engine, project.mode),
      [project.engine, project.mode],
    );

    useImperativeHandle(ref, () => ({
      triggerAutocomplete: () => {
        const editor = editorRef.current;
        if (!editor) return;
        editor.focus();
        editor.trigger('skemalens-toolbar', 'editor.action.triggerSuggest', {});
      },
      insertTextAtCursor: (snippetText: string) => {
        const editor = editorRef.current;
        if (!editor) {
          onChange(snippetText);
          return;
        }
        const selection = editor.getSelection();
        if (!selection) {
          onChange(snippetText);
          return;
        }
        editor.executeEdits('skemalens-snippet', [
          {
            range: selection,
            text: snippetText,
            forceMoveMarkers: true,
          },
        ]);
        editor.focus();
      },
      getRunnableQuery: () => {
        const editor = editorRef.current;
        if (!editor) return value;
        const selection = editor.getSelection();
        const model = editor.getModel();
        if (selection && !selection.isEmpty() && model) {
          const selectedText = model.getValueInRange(selection).trim();
          if (selectedText) return selectedText;
        }
        return editor.getValue();
      },
      focus: () => {
        editorRef.current?.focus();
      },
    }));

    // Live driver + schema diagnostics markers in Monaco
    useEffect(() => {
      const diagnostics = analyzeQueryDiagnostics(project, value);
      onDiagnosticsChange?.(diagnostics);

      const timer = window.setTimeout(() => {
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (!model) return;

        const markers: monaco.editor.IMarkerData[] = diagnostics.map((d) => ({
          severity:
            d.severity === 'error'
              ? monaco.MarkerSeverity.Error
              : d.severity === 'warning'
                ? monaco.MarkerSeverity.Warning
                : monaco.MarkerSeverity.Info,
          message: d.message,
          startLineNumber: d.line,
          startColumn: d.startColumn,
          endLineNumber: d.line,
          endColumn: Math.max(d.endColumn, d.startColumn + 1),
        }));

        monaco.editor.setModelMarkers(model, 'skemalens-db', markers);
      }, 150);

      return () => window.clearTimeout(timer);
    }, [project, value, onDiagnosticsChange]);

    // Cleanup registered Monaco providers on unmount
    useEffect(() => {
      return () => {
        for (const d of disposablesRef.current) {
          d.dispose();
        }
        disposablesRef.current = [];
      };
    }, []);

    const handleBeforeMount = () => {
      ensureCustomThemes();
    };

    const handleMount = (editor: monaco.editor.IStandaloneCodeEditor) => {
      editorRef.current = editor;
      ensureCustomThemes();

      // Ctrl+Enter / Cmd+Enter runs highlighted selection or entire query
      editor.addAction({
        id: 'skemalens.runQuery',
        label: 'Jalankan Query SQL / NoSQL',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
        run: (ed) => {
          const selection = ed.getSelection();
          const model = ed.getModel();
          if (selection && !selection.isEmpty() && model) {
            const selectedText = model.getValueInRange(selection).trim();
            if (selectedText) {
              onRunQueryRef.current(selectedText);
              return;
            }
          }
          onRunQueryRef.current(ed.getValue());
        },
      });

      const modelUri = editor.getModel()?.uri.toString();
      const targetLanguages = ['sql', 'pgsql', 'mysql', 'json'];

      for (const lang of targetLanguages) {
        const completionDisposable = monaco.languages.registerCompletionItemProvider(lang, {
          triggerCharacters: ['.', '"', '$', ':', ' '],
          provideCompletionItems: (model, position) => {
            if (modelUri && model.uri.toString() !== modelUri) {
              return { suggestions: [] };
            }
            const activeProj = projectRef.current;
            const fullText = model.getValue();
            const cursorOffset = model.getOffsetAt(position);
            const word = model.getWordUntilPosition(position);
            const lineText = model.getLineContent(position.lineNumber);

            const baseRange: monaco.IRange = {
              startLineNumber: position.lineNumber,
              endLineNumber: position.lineNumber,
              startColumn: word.startColumn,
              endColumn: word.endColumn,
            };

            const smartItems = getSmartCompletionItems(activeProj, fullText, cursorOffset);
            const charBeforeWord =
              word.startColumn >= 2 ? lineText[word.startColumn - 2] : '';
            const twoCharsBefore =
              word.startColumn >= 3 ? lineText.slice(word.startColumn - 3, word.startColumn - 1) : '';

            const suggestions: monaco.languages.CompletionItem[] = smartItems.map((item) => {
              let itemRange = { ...baseRange };
              let insertText = item.insertText;

              // Prevent duplicate quotes or `$` inside JSON NoSQL queries
              if (activeProj.mode === 'nosql') {
                if (twoCharsBefore === '"$' && (insertText.startsWith('"$') || insertText.startsWith('$'))) {
                  itemRange.startColumn = Math.max(1, word.startColumn - 2);
                } else if (charBeforeWord === '$' && insertText.startsWith('$')) {
                  itemRange.startColumn = Math.max(1, word.startColumn - 1);
                } else if (charBeforeWord === '"' && insertText.startsWith('"')) {
                  itemRange.startColumn = Math.max(1, word.startColumn - 1);
                }
              }

              return {
                label: {
                  label: item.label,
                  description: item.detail,
                },
                kind: mapAutocompleteKind(item.kind),
                detail: item.detail,
                documentation: item.documentation
                  ? { value: item.documentation }
                  : undefined,
                insertText,
                insertTextRules: item.isSnippet
                  ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                  : undefined,
                sortText: item.sortText,
                filterText: item.filterText || item.label,
                range: itemRange,
              };
            });

            return { suggestions };
          },
        });

        const hoverDisposable = monaco.languages.registerHoverProvider(lang, {
          provideHover: (model, position) => {
            if (modelUri && model.uri.toString() !== modelUri) {
              return null;
            }
            const wordAt = model.getWordAtPosition(position);
            if (!wordAt) return null;
            const lineText = model.getLineContent(position.lineNumber);
            const doc = getHoverDocumentation(projectRef.current, wordAt.word, lineText);
            if (!doc) return null;
            return {
              range: new monaco.Range(
                position.lineNumber,
                wordAt.startColumn,
                position.lineNumber,
                wordAt.endColumn,
              ),
              contents: [{ value: doc }],
            };
          },
        });

        disposablesRef.current.push(completionDisposable, hoverDisposable);
      }
    };

    return (
      <div
        className="w-full relative"
        style={{ height: `${height}px` }}
        data-testid="monaco-query-editor"
      >
        <Editor
          height="100%"
          language={dialect.monacoLanguage}
          theme={effectiveDark ? 'skemalens-dark' : 'skemalens-light'}
          value={value}
          onChange={(next) => onChange(next ?? '')}
          beforeMount={handleBeforeMount}
          onMount={handleMount}
          loading={
            <div
              className="h-full flex items-center justify-center text-xs font-mono-tabular"
              style={{ color: 'var(--text-muted)' }}
            >
              Memuat Monaco Editor ({dialect.label})...
            </div>
          }
          options={{
            minimap: { enabled: false },
            fontSize: 13,
            lineHeight: 20,
            fontFamily: 'var(--font-mono), "JetBrains Mono", ui-monospace, monospace',
            fontLigatures: true,
            automaticLayout: true,
            scrollBeyondLastLine: false,
            wordWrap: 'on',
            tabSize: 2,
            padding: { top: 12, bottom: 12 },
            renderLineHighlight: 'line',
            quickSuggestions: { other: true, comments: false, strings: true },
            suggestOnTriggerCharacters: true,
            acceptSuggestionOnEnter: 'on',
            tabCompletion: 'on',
            snippetSuggestions: 'inline',
            suggest: {
              showKeywords: true,
              showFields: true,
              showFunctions: true,
              showSnippets: true,
              showStructs: true,
              preview: true,
            },
            bracketPairColorization: { enabled: true },
            smoothScrolling: true,
            contextmenu: true,
          }}
        />
      </div>
    );
  },
);

MonacoQueryEditor.displayName = 'MonacoQueryEditor';
