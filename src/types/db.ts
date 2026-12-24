export type DatabaseMode = 'sql' | 'nosql';

export type AppLanguage = 'id' | 'en' | 'ja' | 'es';

export type DbEngine =
  | 'sqlite'
  | 'postgres'
  | 'mysql'
  | 'mariadb'
  | 'mongodb'
  | 'redis'
  | 'clickhouse'
  | 'cockroachdb'
  | 'tidb'
  | 'timescaledb'
  | 'files';

export type DriverCategory =
  | 'All'
  | 'Popular'
  | 'SQL'
  | 'NoSQL'
  | 'Analytical'
  | 'Files'
  | 'Embedded'
  | 'Timeseries';

export interface DriverInfo {
  id: DbEngine;
  name: string;
  engine: DbEngine;
  mode: DatabaseMode;
  adapter: 'sqlite' | 'postgres' | 'mysql' | 'mongodb' | 'redis' | 'clickhouse' | 'files';
  npmPackage?: string;
  version?: string;
  categories: DriverCategory[];
  defaultPort: number;
  description: string;
  sizeHint: string;
  builtIn: boolean;
  installed: boolean;
  score: number;
  supportsUri: boolean;
  placeholderUri: string;
  accentColor: string;
}

export type DisplayFormat = 'table' | 'json';

export type ThemeMode = 'light' | 'dark';

export type ThemePreset = 'anime' | 'indigo' | 'emerald' | 'amber' | 'cobalt';

export type ThemeAnimationStyle =
  | 'none'
  | 'breeze'
  | 'shonen_sparks'
  | 'speedlines'
  | 'aura_pulse';

export type ThemeAnimationSpeed = 'slow' | 'normal' | 'fast';

export type ThemeBackdropPreset =
  | 'none'
  | 'sakura_sky'
  | 'shonen_flame'
  | 'cyber_night'
  | 'custom_image';

export interface ThemeConfig {
  mode: ThemeMode;
  preset: ThemePreset;
  customAccent?: string;
  density?: 'comfortable' | 'compact';
  panelOpacity?: number;
  backdropBlur?: number;
  backdropPreset?: ThemeBackdropPreset;
  customBackgroundUrl?: string;
  animationStyle?: ThemeAnimationStyle;
  animationSpeed?: ThemeAnimationSpeed;
  interactiveCursor?: boolean;
}

export type AiProviderId = 'gemini' | 'ollama' | 'openai_compat';

export type AiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export interface AiProviderConfig {
  provider: AiProviderId;
  model: string;
  baseUrl?: string;
  endpointPath?: string;
  temperature: number;
  thinkingLevel?: AiThinkingLevel;
  maxTokens?: number;
  timeoutSec?: number;
  systemPrompt?: string;
  responseLanguage?: AppLanguage | 'auto';
}

export type RelationCardinality = '1:1' | '1:N' | 'N:M';

export interface SchemaRelation {
  id: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  cardinality: RelationCardinality;
  kind: 'fk' | 'inferred' | 'embedded';
}

export type DbScriptKind =
  | 'procedure'
  | 'function'
  | 'trigger'
  | 'view'
  | 'validator'
  | 'index'
  | 'pipeline';

export interface DbScriptObject {
  id: string;
  name: string;
  kind: DbScriptKind;
  targetTable?: string;
  timing?: string;
  language: 'sql' | 'json';
  definition: string;
  description?: string;
}

export interface DbConnectionInput {
  id?: string;
  name: string;
  engine: DbEngine;
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  ssl?: boolean;
  filePath?: string;
}

export interface DbConnectionSummary {
  id: string;
  name: string;
  engine: DbEngine;
  mode: DatabaseMode;
  host?: string;
  port?: number;
  database?: string;
  databases?: string[];
  ssl?: boolean;
  connected: boolean;
  lastCheckedAt: string;
  isLocalSqlite?: boolean;
}

export interface SqlColumn {
  name: string;
  type: 'INTEGER' | 'REAL' | 'TEXT' | 'BOOLEAN' | 'DATE' | 'JSON' | string;
  length?: string;
  maxObservedLength?: number;
  primaryKey?: boolean;
  unique?: boolean;
  nullable?: boolean;
  references?: {
    table: string;
    column: string;
  };
}

export interface SqlTable {
  name: string;
  columns: SqlColumn[];
  rows: Record<string, unknown>[];
  rowCount?: number;
  position?: { x: number; y: number };
}

export interface NoSqlFieldSpec {
  name: string;
  type: 'String' | 'Number' | 'Boolean' | 'Date' | 'Array' | 'Object' | string;
  length?: string;
  required?: boolean;
  unique?: boolean;
  refCollection?: string;
}

export interface NoSqlCollection {
  name: string;
  documents: Record<string, unknown>[];
  documentCount?: number;
  fieldSchema?: NoSqlFieldSpec[];
  position?: { x: number; y: number };
}

export interface SqlColumnDraft {
  name: string;
  previousName?: string;
  type: string;
  length?: string;
  primaryKey?: boolean;
  unique?: boolean;
  nullable?: boolean;
  references?: {
    table: string;
    column: string;
  };
}

export type SqlSchemaMutationPayload =
  | {
      action: 'createTable';
      tableName: string;
      columns: SqlColumnDraft[];
    }
  | {
      action: 'alterTable';
      tableName: string;
      newTableName?: string;
      columns: SqlColumnDraft[];
    }
  | {
      action: 'dropTable';
      tableName: string;
    }
  | {
      action: 'applyDbmlPlan';
      createTables: { name: string; columns: SqlColumnDraft[] }[];
      addColumns: { tableName: string; column: SqlColumnDraft }[];
      updateColumns?: { tableName: string; column: SqlColumnDraft }[];
      dropTables?: string[];
    }
  | {
      action: 'insertRow';
      tableName: string;
      row: Record<string, unknown>;
    }
  | {
      action: 'updateRow';
      tableName: string;
      keyColumns: Record<string, unknown>;
      rowIndex?: number;
      row: Record<string, unknown>;
    }
  | {
      action: 'deleteRow';
      tableName: string;
      keyColumns: Record<string, unknown>;
      rowIndex?: number;
    };

export type ScriptMutationPayload =
  | {
      action: 'saveScript';
      script: DbScriptObject;
      executeOnServer?: boolean;
    }
  | {
      action: 'deleteScript';
      scriptId: string;
      name: string;
      kind: DbScriptKind;
      targetTable?: string;
      dropOnServer?: boolean;
    };

export type NoSqlSchemaMutationPayload =
  | {
      action: 'createCollection';
      collectionName: string;
      fields: NoSqlFieldSpec[];
      initialDocument?: Record<string, unknown>;
    }
  | {
      action: 'updateCollection';
      collectionName: string;
      newName?: string;
      fields: NoSqlFieldSpec[];
      addFields?: { name: string; defaultValue: unknown }[];
      renameFields?: { from: string; to: string }[];
      removeFields?: string[];
    }
  | {
      action: 'dropCollection';
      collectionName: string;
    }
  | {
      action: 'insertDocument';
      collectionName: string;
      document: Record<string, unknown>;
    }
  | {
      action: 'updateDocument';
      collectionName: string;
      documentId: string;
      document: Record<string, unknown>;
    }
  | {
      action: 'deleteDocument';
      collectionName: string;
      documentId: string;
    };

export interface StarterQuery {
  id: string;
  label: string;
  mode: DatabaseMode;
  query: string;
  chartSuggestion?: Partial<ChartConfig>;
}

export interface DatabaseProject {
  id: string;
  name: string;
  description: string;
  mode: DatabaseMode;
  createdAt: string;
  source: 'server' | 'local';
  connectionId?: string;
  engine?: DbEngine;
  databases?: string[];
  activeDatabase?: string;
  tables: SqlTable[];
  collections: NoSqlCollection[];
  relations?: SchemaRelation[];
  scripts?: DbScriptObject[];
  starterQueries: StarterQuery[];
}

export interface QueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  affectedRows?: number;
  message: string;
  executionTimeMs: number;
  queryType: 'select' | 'mutation' | 'ddl' | 'nosql_find' | 'nosql_aggregate';
  error?: string;
}

export interface SqlFilterRule {
  id: string;
  column: string;
  operator: '=' | '!=' | '>' | '<' | '>=' | '<=' | 'LIKE' | 'IN';
  value: string;
}

export interface SqlBuilderState {
  table: string;
  columns: string[];
  joinTable: string;
  joinLocalCol: string;
  joinForeignCol: string;
  joinType: 'INNER' | 'LEFT';
  filters: SqlFilterRule[];
  groupBy: string;
  aggregateFunc: '' | 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX';
  aggregateCol: string;
  orderBy: string;
  orderDir: 'ASC' | 'DESC';
  limit: number;
}

export interface NoSqlFilterRule {
  id: string;
  field: string;
  operator: '$eq' | '$ne' | '$gt' | '$gte' | '$lt' | '$lte' | '$regex' | '$in';
  value: string;
}

export interface NoSqlBuilderState {
  collection: string;
  filters: NoSqlFilterRule[];
  projection: string[];
  sortField: string;
  sortDir: 1 | -1;
  limit: number;
}

export type ChartType = 'bar' | 'line' | 'donut';
export type ChartAggregation = 'raw' | 'sum' | 'avg' | 'count';

export interface ChartConfig {
  type: ChartType;
  xField: string;
  yField: string;
  aggregation: ChartAggregation;
  title?: string;
}

export interface SchemaEntityNode {
  name: string;
  kind: DatabaseMode;
  rowCount: number;
  position: { x: number; y: number };
  fields: {
    name: string;
    type: string;
    length?: string;
    maxObservedLength?: number;
    nullable?: boolean;
    isPrimaryKey?: boolean;
    isUnique?: boolean;
    foreignKey?: { table: string; column: string; cardinality?: RelationCardinality };
  }[];
}

export interface AiQuerySuggestion {
  explanation: string;
  mode: DatabaseMode;
  query: string;
  chartConfig?: Partial<ChartConfig>;
}

export interface AiProjectProposal {
  name: string;
  description: string;
  mode: DatabaseMode;
  tables: SqlTable[];
  collections: NoSqlCollection[];
  scripts?: DbScriptObject[];
  starterQueries: StarterQuery[];
}

export interface AiSchemaCollabResponse {
  explanation: string;
  scriptTitle?: string;
  scriptLanguage?: 'sql' | 'json';
  executableScript?: string;
  cardinalityInsights?: string[];
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  querySuggestion?: AiQuerySuggestion;
  projectProposal?: AiProjectProposal;
  schemaAdvice?: AiSchemaCollabResponse;
  error?: string;
}
