import express from 'express';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import {
  deleteConnection,
  dropServerDatabase,
  executeServerQuery,
  introspectConnection,
  listConnections,
  listServerDatabases,
  mutateNoSqlServerSchema,
  mutateServerScript,
  mutateSqlServerSchema,
  saveUploadedSqliteFile,
  testAndSaveConnection,
} from './server/dbManager.ts';
import { installDriver, listDrivers, uninstallDriver } from './server/driverManager.ts';
import type {
  AiProviderConfig,
  DbConnectionInput,
  DbEngine,
  NoSqlSchemaMutationPayload,
  ScriptMutationPayload,
  SqlSchemaMutationPayload,
} from './src/types/db.ts';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

const app = express();
app.use(express.json({ limit: '15mb' }));

function createAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

const ALLOWED_GEMINI_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
]);

function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
    }
    throw new Error('Respons JSON dari provider AI tidak valid.');
  }
}

async function runAiStructuredCompletion(params: {
  aiConfig?: Partial<AiProviderConfig>;
  systemInstruction: string;
  userInput: string;
  responseSchema: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const provider = params.aiConfig?.provider || 'gemini';
  const temperature =
    typeof params.aiConfig?.temperature === 'number'
      ? Math.min(1, Math.max(0, params.aiConfig.temperature))
      : 0.5;
  const langSuffix =
    params.aiConfig?.responseLanguage && params.aiConfig.responseLanguage !== 'auto'
      ? ` Gunakan bahasa "${params.aiConfig.responseLanguage}" untuk seluruh penjelasan.`
      : '';
  const systemInstruction = `${params.systemInstruction}${langSuffix}`;

  if (provider === 'ollama' || provider === 'openai_compat') {
    const rawUrl = (params.aiConfig?.baseUrl || 'http://localhost:11434/v1').trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new Error('Base URL provider AI tidak valid.');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('Base URL provider AI harus menggunakan HTTP atau HTTPS.');
    }
    const base = rawUrl.replace(/\/+$/, '');
    const model = (params.aiConfig?.model || 'qwen2.5-coder').trim();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const envApiKey = process.env.AI_PROVIDER_API_KEY;
    if (envApiKey) {
      headers.Authorization = `Bearer ${envApiKey}`;
    }

    const resp = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature,
        messages: [
          {
            role: 'system',
            content: `${systemInstruction}\n\nKelompokkan output HANYA sebagai JSON valid sesuai skema berikut:\n${JSON.stringify(params.responseSchema)}`,
          },
          { role: 'user', content: params.userInput },
        ],
      }),
    });

    const data = (await resp.json().catch(() => ({}))) as {
      choices?: { message?: { content?: string } }[];
      error?: { message?: string };
    };
    if (!resp.ok) {
      throw new Error(
        data.error?.message || `Endpoint ${provider} merespons status ${resp.status}.`,
      );
    }
    const content = data.choices?.[0]?.message?.content || '{}';
    return extractJsonObject(content);
  }

  const ai = createAiClient();
  if (!ai) {
    throw new Error(
      'GEMINI_API_KEY belum tersedia di server. Silakan atur GEMINI_API_KEY di panel Settings > Secrets untuk mengaktifkan AI Co-Builder.',
    );
  }

  const model = ALLOWED_GEMINI_MODELS.has(params.aiConfig?.model || '')
    ? String(params.aiConfig?.model)
    : 'gemini-4-hydrogen';

  const interaction = await ai.interactions.create({
    model,
    input: params.userInput,
    system_instruction: systemInstruction,
    generation_config: { temperature },
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: params.responseSchema,
    },
  });

  return JSON.parse(interaction.output_text || '{}') as Record<string, unknown>;
}

// --- On-Demand Database Driver Registry Routes ---

app.get('/api/drivers', (_req, res) => {
  res.json({ drivers: listDrivers() });
});

app.post('/api/drivers/install', async (req, res) => {
  try {
    const { driverId } = req.body as { driverId?: DbEngine };
    if (!driverId) {
      res.status(400).json({ error: 'driverId wajib dipilih.' });
      return;
    }
    const driver = await installDriver(driverId);
    res.json({ driver, drivers: listDrivers() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal mengunduh driver database.',
    });
  }
});

app.delete('/api/drivers/:driverId', async (req, res) => {
  try {
    const driver = await uninstallDriver(req.params.driverId as DbEngine);
    res.json({ driver, drivers: listDrivers() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus driver database.',
    });
  }
});

// --- Real Database Connection & Multi-Database Query API Routes ---

app.get('/api/db/connections', (_req, res) => {
  res.json({ connections: listConnections() });
});

app.post('/api/db/connect', async (req, res) => {
  try {
    const input = req.body as DbConnectionInput;
    const summary = await testAndSaveConnection(input);
    const project = await introspectConnection(summary.id, input.database);
    res.json({ connection: summary, project });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal terhubung ke server database.',
    });
  }
});

app.post('/api/db/upload-sqlite', async (req, res) => {
  try {
    const { name, fileName, base64 } = req.body as {
      name: string;
      fileName: string;
      base64: string;
    };
    if (!fileName || !base64) {
      res.status(400).json({ error: 'File SQLite tidak valid.' });
      return;
    }
    const relPath = saveUploadedSqliteFile(fileName, base64);
    const summary = await testAndSaveConnection({
      name: name || fileName,
      engine: 'sqlite',
      database: path.basename(relPath),
      filePath: relPath,
    });
    const project = await introspectConnection(summary.id);
    res.json({ connection: summary, project });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal memuat file SQLite.',
    });
  }
});

app.get('/api/db/databases/:connectionId', async (req, res) => {
  try {
    const databases = await listServerDatabases(req.params.connectionId);
    res.json({ databases });
  } catch (err) {
    res.status(404).json({
      error: err instanceof Error ? err.message : 'Gagal mengambil daftar database.',
    });
  }
});

app.get('/api/db/introspect/:connectionId', async (req, res) => {
  try {
    const targetDb = typeof req.query.database === 'string' ? req.query.database : undefined;
    const project = await introspectConnection(req.params.connectionId, targetDb);
    res.json({ project });
  } catch (err) {
    res.status(404).json({
      error: err instanceof Error ? err.message : 'Gagal membaca skema database.',
    });
  }
});

app.post('/api/db/query', async (req, res) => {
  try {
    const { connectionId, database, query } = req.body as {
      connectionId?: string;
      database?: string;
      query?: string;
    };
    if (!connectionId || typeof query !== 'string') {
      res.status(400).json({ error: 'connectionId dan query wajib diisi.' });
      return;
    }
    const result = await executeServerQuery(connectionId, query, database);
    res.json({ result });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal mengeksekusi query.',
    });
  }
});

app.delete('/api/db/connections/:connectionId', (req, res) => {
  const removed = deleteConnection(req.params.connectionId);
  res.json({ removed });
});

app.delete('/api/db/database/:connectionId/:databaseName', async (req, res) => {
  try {
    const result = await dropServerDatabase(req.params.connectionId, req.params.databaseName);
    res.json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus database di server.',
    });
  }
});

app.post('/api/db/schema/sql', async (req, res) => {
  try {
    const { connectionId, database, payload } = req.body as {
      connectionId?: string;
      database?: string;
      payload?: SqlSchemaMutationPayload;
    };
    if (!connectionId || !payload) {
      res.status(400).json({ error: 'connectionId dan payload skema SQL wajib diisi.' });
      return;
    }
    const result = await mutateSqlServerSchema(connectionId, payload, database);
    res.json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal mengubah struktur skema SQL.',
    });
  }
});

app.post('/api/db/schema/nosql', async (req, res) => {
  try {
    const { connectionId, database, payload } = req.body as {
      connectionId?: string;
      database?: string;
      payload?: NoSqlSchemaMutationPayload;
    };
    if (!connectionId || !payload) {
      res.status(400).json({ error: 'connectionId dan payload koleksi NoSQL wajib diisi.' });
      return;
    }
    const result = await mutateNoSqlServerSchema(connectionId, payload, database);
    res.json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal mengubah struktur koleksi NoSQL.',
    });
  }
});

app.post('/api/db/scripts', async (req, res) => {
  try {
    const { connectionId, database, payload } = req.body as {
      connectionId?: string;
      database?: string;
      payload?: ScriptMutationPayload;
    };
    if (!connectionId || !payload) {
      res.status(400).json({ error: 'connectionId dan payload skrip wajib diisi.' });
      return;
    }
    const result = await mutateServerScript(connectionId, payload, database);
    res.json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menyimpan atau menghapus skrip database.',
    });
  }
});

// --- Gemini AI Co-Builder & Schema Collaboration API ---

const QUERY_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    explanation: {
      type: 'string',
      description: 'Penjelasan singkat dalam bahasa Indonesia mengenai query yang dibuat.',
    },
    mode: {
      type: 'string',
      enum: ['sql', 'nosql'],
    },
    query: {
      type: 'string',
      description: 'Query SQL valid atau JSON string untuk NoSQL query.',
    },
    chartConfig: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['bar', 'line', 'donut'] },
        xField: { type: 'string' },
        yField: { type: 'string' },
        aggregation: { type: 'string', enum: ['raw', 'sum', 'avg', 'count'] },
      },
    },
  },
  required: ['explanation', 'mode', 'query'],
};

const SCHEMA_COLLAB_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    explanation: {
      type: 'string',
      description:
        'Penjelasan kolaboratif dalam Bahasa Indonesia mengenai ERD, kardinalitas (1:1, 1:N, N:M), atau skrip DB.',
    },
    scriptTitle: {
      type: 'string',
      description: 'Judul singkat skrip DDL / Trigger / Procedure / Validator jika ada.',
    },
    scriptLanguage: {
      type: 'string',
      enum: ['sql', 'json'],
    },
    executableScript: {
      type: 'string',
      description:
        'Skrip SQL lengkap (CREATE TABLE / PROCEDURE / TRIGGER / VIEW) atau definisi JSON NoSQL (Validator / Index / Pipeline) yang siap dijalankan atau ditinjau.',
    },
    cardinalityInsights: {
      type: 'array',
      items: { type: 'string' },
      description: 'Daftar singkat catatan relasi 1:1, 1:N, atau N:M yang terdeteksi atau disarankan.',
    },
  },
  required: ['explanation'],
};

const PROJECT_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    summary: {
      type: 'string',
      description: 'Ringkasan proyek database yang dibuat dalam bahasa Indonesia.',
    },
    project: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        mode: { type: 'string', enum: ['sql', 'nosql'] },
        tables: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              columns: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    type: {
                      type: 'string',
                      enum: ['INTEGER', 'REAL', 'TEXT', 'BOOLEAN', 'DATE', 'JSON'],
                    },
                    primaryKey: { type: 'boolean' },
                    unique: { type: 'boolean' },
                    referencesTable: { type: 'string' },
                    referencesColumn: { type: 'string' },
                  },
                  required: ['name', 'type'],
                },
              },
              rowsJson: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: ['name', 'columns', 'rowsJson'],
          },
        },
        collections: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              documentsJson: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: ['name', 'documentsJson'],
          },
        },
        scripts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              kind: {
                type: 'string',
                enum: ['procedure', 'function', 'trigger', 'view', 'validator', 'index', 'pipeline'],
              },
              targetTable: { type: 'string' },
              language: { type: 'string', enum: ['sql', 'json'] },
              definition: { type: 'string' },
              description: { type: 'string' },
            },
            required: ['name', 'kind', 'language', 'definition'],
          },
        },
        starterQueries: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              mode: { type: 'string', enum: ['sql', 'nosql'] },
              query: { type: 'string' },
            },
            required: ['label', 'mode', 'query'],
          },
        },
      },
      required: ['name', 'description', 'mode', 'starterQueries'],
    },
  },
  required: ['summary', 'project'],
};

app.post('/api/ai/assist', async (req, res) => {
  try {
    const { task, prompt, mode, engine, schemaSummary, scriptsSummary, history, aiConfig } =
      req.body as {
        task: 'query' | 'project' | 'schema';
        prompt: string;
        mode: 'sql' | 'nosql';
        engine?: string;
        schemaSummary?: string;
        scriptsSummary?: string;
        history?: { role: string; content: string }[];
        aiConfig?: Partial<AiProviderConfig>;
      };

    if (!prompt || typeof prompt !== 'string') {
      res.status(400).json({ error: 'Prompt tidak boleh kosong.' });
      return;
    }

    const recentHistory = Array.isArray(history)
      ? history
          .slice(-6)
          .map((m) => `${m.role === 'user' ? 'Pengguna' : 'Asisten'}: ${m.content}`)
          .join('\n')
      : '';

    if (task === 'schema') {
      const systemInstruction =
        'Anda adalah arsitek senior database SQL & NoSQL yang berkolaborasi langsung dengan pengguna pada tampilan ERD / Skema Relasi di SkemaLens. ' +
        'Bantu pengguna memahami, meninjau, atau memodifikasi skema: ' +
        '1. Jelaskan kardinalitas relasi secara tepat (One-to-One 1:1 via UNIQUE FK / embedded doc, One-to-Many 1:N, atau Many-to-Many N:M via tabel penghubung / array IDs). ' +
        '2. Jika mode SQL (PostgreSQL/MySQL/SQLite), buat atau analisis Stored Procedure, Function, Trigger, View, atau ALTER/CREATE TABLE sesuai engine aktif. ' +
        '3. Jika mode NoSQL (MongoDB), buat atau analisis aturan $jsonSchema Validator, Index (termasuk unique index untuk 1:1), Aggregation Pipeline, atau strategi Embed vs Reference. ' +
        'Berikan jawaban ringkas, teknis namun jelas dalam Bahasa Indonesia, dan sertakan `executableScript` yang valid bila pengguna meminta pembuatan/perubahan skema atau skrip.';

      const userInput = [
        recentHistory ? `Riwayat diskusi:\n${recentHistory}\n` : '',
        `Mode aktif: ${mode.toUpperCase()} (Engine: ${engine || mode})`,
        schemaSummary ? `Skema & Relasi saat ini:\n${schemaSummary}\n` : '',
        scriptsSummary ? `Skrip DB (Procedure/Trigger/View/Validator/Index) saat ini:\n${scriptsSummary}\n` : '',
        `Pertanyaan / Permintaan kolaborasi: ${prompt}`,
      ]
        .filter(Boolean)
        .join('\n');

      const parsed = await runAiStructuredCompletion({
        aiConfig,
        systemInstruction,
        userInput,
        responseSchema: SCHEMA_COLLAB_RESPONSE_SCHEMA,
      });

      res.json({
        explanation: String(parsed.explanation || 'Analisis skema selesai.'),
        schemaAdvice: {
          explanation: String(parsed.explanation || ''),
          scriptTitle: parsed.scriptTitle ? String(parsed.scriptTitle) : undefined,
          scriptLanguage:
            parsed.scriptLanguage === 'json' || parsed.scriptLanguage === 'sql'
              ? parsed.scriptLanguage
              : mode === 'nosql'
                ? 'json'
                : 'sql',
          executableScript: parsed.executableScript
            ? String(parsed.executableScript)
            : undefined,
          cardinalityInsights: Array.isArray(parsed.cardinalityInsights)
            ? parsed.cardinalityInsights.map(String)
            : [],
        },
      });
      return;
    }

    if (task === 'project') {
      const systemInstruction =
        'Anda adalah arsitek database ahli untuk SkemaLens. Buat proyek database lengkap yang realistis sesuai permintaan pengguna dalam Bahasa Indonesia. ' +
        'Jika mode adalah "sql", buat 3 sampai 4 tabel di "tables" dengan relasi 1:1 (set unique: true pada FK) dan 1:N, serta sertakan 1-2 skrip trigger/procedure/view di "scripts". ' +
        'Jika mode adalah "nosql", buat 2 sampai 3 koleksi di "collections" dengan dokumen bersarang + referensi, serta sertakan 1-2 skrip validator/index/pipeline di "scripts". ' +
        'Untuk NoSQL starterQueries, "query" harus berupa JSON string valid dengan format {"collection":"...","filter":{...},"sort":{...},"limit":20}.';

      const userInput = [
        recentHistory ? `Konteks percakapan sebelumnya:\n${recentHistory}\n` : '',
        `Mode database target: ${mode.toUpperCase()}`,
        `Permintaan proyek: ${prompt}`,
      ]
        .filter(Boolean)
        .join('\n');

      const parsed = await runAiStructuredCompletion({
        aiConfig,
        systemInstruction,
        userInput,
        responseSchema: PROJECT_RESPONSE_SCHEMA,
      });
      const rawProj = (parsed.project || {}) as Record<string, unknown>;

      const normalizedTables = Array.isArray(rawProj.tables)
        ? rawProj.tables.map((t: Record<string, unknown>, idx: number) => ({
            name: String(t.name || `table_${idx + 1}`),
            position: { x: 40 + (idx % 2) * 350, y: 40 + Math.floor(idx / 2) * 250 },
            columns: Array.isArray(t.columns)
              ? t.columns.map((c: Record<string, unknown>) => ({
                  name: String(c.name || 'col'),
                  type: (c.type as string) || 'TEXT',
                  primaryKey: Boolean(c.primaryKey),
                  unique: Boolean(c.unique),
                  references:
                    c.referencesTable && c.referencesColumn
                      ? {
                          table: String(c.referencesTable),
                          column: String(c.referencesColumn),
                        }
                      : undefined,
                }))
              : [],
            rows: Array.isArray(t.rowsJson)
              ? t.rowsJson
                  .map((r: unknown) => {
                    try {
                      return typeof r === 'string' ? JSON.parse(r) : r;
                    } catch {
                      return null;
                    }
                  })
                  .filter(Boolean)
              : [],
          }))
        : [];

      const normalizedCollections = Array.isArray(rawProj.collections)
        ? rawProj.collections.map((c: Record<string, unknown>, idx: number) => ({
            name: String(c.name || `collection_${idx + 1}`),
            position: { x: 40 + (idx % 2) * 350, y: 40 + Math.floor(idx / 2) * 250 },
            documents: Array.isArray(c.documentsJson)
              ? c.documentsJson
                  .map((d: unknown) => {
                    try {
                      return typeof d === 'string' ? JSON.parse(d) : d;
                    } catch {
                      return null;
                    }
                  })
                  .filter(Boolean)
              : [],
          }))
        : [];

      const normalizedScripts = Array.isArray(rawProj.scripts)
        ? rawProj.scripts.map((s: Record<string, unknown>, idx: number) => ({
            id: `ai-scr-${Date.now()}-${idx}`,
            name: String(s.name || `script_${idx + 1}`),
            kind: (s.kind as string) || 'view',
            targetTable: s.targetTable ? String(s.targetTable) : undefined,
            language: s.language === 'json' ? 'json' : 'sql',
            definition: String(s.definition || ''),
            description: s.description ? String(s.description) : undefined,
          }))
        : [];

      const normalizedStarters = Array.isArray(rawProj.starterQueries)
        ? rawProj.starterQueries.map((sq: Record<string, unknown>, idx: number) => ({
            id: `ai-sq-${Date.now()}-${idx}`,
            label: String(sq.label || `Query ${idx + 1}`),
            mode: sq.mode === 'nosql' ? 'nosql' : 'sql',
            query: String(sq.query || ''),
          }))
        : [];

      res.json({
        summary: String(parsed.summary || 'Proyek database siap diterapkan.'),
        projectProposal: {
          name: String(rawProj.name || 'Proyek AI'),
          description: String(rawProj.description || ''),
          mode: rawProj.mode === 'nosql' ? 'nosql' : 'sql',
          tables: normalizedTables,
          collections: normalizedCollections,
          scripts: normalizedScripts,
          starterQueries: normalizedStarters,
        },
      });
      return;
    }

    // Default: task === 'query'
    const systemInstruction =
      'Anda adalah asisten query SQL & NoSQL untuk SkemaLens. ' +
      'Berdasarkan skema database yang diberikan, buat query yang tepat dan aman. ' +
      'Untuk SQL, sesuaikan sintaks dengan engine yang digunakan (PostgreSQL/MySQL/SQLite). ' +
      'Untuk NoSQL (MongoDB), keluarkan JSON string valid berbentuk {"collection":"nama_koleksi","filter":{...},"sort":{...},"limit":20} atau {"collection":"...","pipeline":[...]}. ' +
      'Berikan juga saran chartConfig jika hasil query cocok divisualisasikan.';

    const userInput = [
      recentHistory ? `Riwayat percakapan:\n${recentHistory}\n` : '',
      `Mode aktif: ${mode.toUpperCase()} (Engine: ${engine || mode})`,
      schemaSummary ? `Skema database aktif:\n${schemaSummary}\n` : '',
      `Permintaan query: ${prompt}`,
    ]
      .filter(Boolean)
      .join('\n');

    const parsed = await runAiStructuredCompletion({
      aiConfig,
      systemInstruction,
      userInput,
      responseSchema: QUERY_RESPONSE_SCHEMA,
    });

    res.json({
      explanation: String(parsed.explanation || 'Query berhasil disusun.'),
      querySuggestion: {
        explanation: String(parsed.explanation || ''),
        mode: parsed.mode === 'nosql' ? 'nosql' : 'sql',
        query: String(parsed.query || ''),
        chartConfig: parsed.chartConfig,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal menghubungi layanan AI.';
    const status = message.includes('GEMINI_API_KEY') ? 503 : 500;
    res.status(status).json({ error: message });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SkemaLens server listening on http://localhost:${PORT}`);
  });
}

startServer();
