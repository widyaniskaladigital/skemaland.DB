import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseProject } from '../types/db';
import {
  detectImportFormat,
  exportMultiDatabaseNoSql,
  exportMultiDatabaseSql,
  exportNoSqlBundle,
  exportProjectToSql,
  exportSqlBundle,
  exportToCsv,
  parseCsvToTable,
  parseDbmlToDataset,
  parseJsonToDataset,
  parseNoSqlBundle,
  parseSqlBundle,
  parseSqlScript,
} from './importExport';

const sampleProject: DatabaseProject = {
  id: 'test-export-proj',
  name: 'Test Export Project',
  activeDatabase: 'shop_db',
  description: 'Fixture for import/export tests',
  mode: 'sql',
  source: 'local',
  createdAt: '2026-12-01T00:00:00Z',
  tables: [
    {
      name: 'customers',
      columns: [
        { name: 'id', type: 'INTEGER', primaryKey: true },
        { name: 'full_name', type: 'VARCHAR(120)' },
      ],
      rows: [
        { id: 1, full_name: 'Nadia' },
        { id: 2, full_name: 'Raka' },
      ],
    },
    {
      name: 'orders',
      columns: [
        { name: 'id', type: 'INTEGER', primaryKey: true },
        { name: 'customer_id', type: 'INTEGER', references: { table: 'customers', column: 'id' } },
        { name: 'total_amount', type: 'REAL' },
      ],
      rows: [
        { id: 101, customer_id: 1, total_amount: 500 },
        { id: 102, customer_id: 2, total_amount: 250 },
      ],
    },
  ],
  collections: [],
  scripts: [
    {
      id: 'scr-v1',
      name: 'v_high_orders',
      kind: 'view',
      targetTable: 'orders',
      language: 'sql',
      definition: 'CREATE VIEW v_high_orders AS SELECT id, total_amount FROM orders WHERE total_amount > 300;',
    },
    {
      id: 'scr-fn1',
      name: 'calc_tax',
      kind: 'function',
      language: 'sql',
      definition:
        'CREATE FUNCTION calc_tax(amount NUMERIC) RETURNS NUMERIC AS $$ BEGIN RETURN amount * 0.11; END; $$ LANGUAGE plpgsql;',
    },
  ],
  starterQueries: [],
};

const sampleNoSqlProject: DatabaseProject = {
  id: 'test-nosql-proj',
  name: 'Catalog NoSQL',
  activeDatabase: 'catalog_nosql',
  description: 'NoSQL fixture',
  mode: 'nosql',
  source: 'local',
  createdAt: '2026-12-01T00:00:00Z',
  tables: [],
  collections: [
    {
      name: 'products',
      fieldSchema: [
        { name: '_id', type: 'String', required: true, unique: true },
        { name: 'title', type: 'String', required: true },
        { name: 'price', type: 'Number' },
      ],
      documents: [
        { _id: 'p1', title: 'Keyboard', price: 750000 },
        { _id: 'p2', title: 'Mouse', price: 250000 },
      ],
    },
    {
      name: 'reviews',
      fieldSchema: [
        { name: '_id', type: 'String', required: true, unique: true },
        { name: 'productId', type: 'String', refCollection: 'products' },
        { name: 'rating', type: 'Number' },
      ],
      documents: [{ _id: 'r1', productId: 'p1', rating: 5 }],
    },
  ],
  scripts: [
    {
      id: 'ns-val-products',
      name: 'products_validator',
      kind: 'validator',
      targetTable: 'products',
      language: 'json',
      definition: JSON.stringify({ $jsonSchema: { bsonType: 'object', required: ['_id', 'title'] } }),
    },
    {
      id: 'ns-idx-products',
      name: 'idx_products_price',
      kind: 'index',
      targetTable: 'products',
      language: 'json',
      definition: JSON.stringify({ collection: 'products', keys: { price: -1 } }),
    },
  ],
  starterQueries: [],
};

test('parseCsvToTable infers column types and parses quoted values', () => {
  const csv = `id,name,score,active\n1,"Budi, Santoso",92.5,true\n2,Sari,88,false`;
  const table = parseCsvToTable(csv, 'students');
  assert.equal(table.name, 'students');
  assert.equal(table.columns[0].type, 'INTEGER');
  assert.equal(table.columns[0].primaryKey, true);
  assert.equal(table.columns[2].type, 'REAL');
  assert.equal(table.columns[3].type, 'BOOLEAN');
  assert.equal(table.rows[0].name, 'Budi, Santoso');
  assert.equal(table.rows[0].score, 92.5);
});

test('exportProjectToSql and parseSqlScript round-trip tables and foreign keys', () => {
  const sql = exportProjectToSql(sampleProject);
  const parsed = parseSqlScript(sql);
  assert.equal(parsed.length, sampleProject.tables.length);
  const orders = parsed.find((t) => t.name === 'orders');
  assert.ok(orders);
  assert.equal(orders.rows.length, 2);
  const fkCol = orders.columns.find((c) => c.name === 'customer_id');
  assert.deepEqual(fkCol?.references, { table: 'customers', column: 'id' });
});

test('parseJsonToDataset parses array of objects and exportToCsv formats RFC-4180', () => {
  const json = JSON.stringify([
    { _id: 'a1', title: 'Hello, World', views: 10 },
    { _id: 'a2', title: 'Clean Data', views: 25 },
  ]);
  const ds = parseJsonToDataset(json, 'articles');
  assert.equal(ds.collections[0].documents.length, 2);
  const csv = exportToCsv(['_id', 'title', 'views'], ds.tables[0].rows);
  assert.match(csv, /"_id"|_id/);
  assert.match(csv, /"Hello, World"/);
});

test('detectImportFormat detects DBML and parseDbmlToDataset creates SQL tables & NoSQL collections', () => {
  const dbml = `
    Table authors {
      id integer [pk]
      name varchar(80) [not null]
    }
    Table books {
      id integer [pk]
      author_id integer [ref: > authors.id]
    }
  `;
  assert.equal(detectImportFormat(dbml), 'dbml');
  const ds = parseDbmlToDataset(dbml);
  assert.equal(ds.tables.length, 2);
  assert.equal(ds.collections.length, 2);
  assert.deepEqual(ds.tables[1].columns[1].references, { table: 'authors', column: 'id' });
});

test('exportSqlBundle supports single table, schema_only, data_only, and all (+functions/views)', () => {
  const singleTableSql = exportSqlBundle(sampleProject, {
    scope: 'single_entity',
    selectedEntities: ['orders'],
    contentMode: 'all',
    includeScripts: true,
  });
  assert.match(singleTableSql, /CREATE TABLE IF NOT EXISTS orders/);
  assert.doesNotMatch(singleTableSql, /CREATE TABLE IF NOT EXISTS customers/);
  assert.match(singleTableSql, /CREATE VIEW v_high_orders/);

  const schemaOnly = exportSqlBundle(sampleProject, {
    scope: 'single_database',
    contentMode: 'schema_only',
    includeScripts: true,
  });
  assert.match(schemaOnly, /CREATE TABLE IF NOT EXISTS customers/);
  assert.doesNotMatch(schemaOnly, /INSERT INTO/);
  assert.match(schemaOnly, /CREATE FUNCTION calc_tax/);

  const dataOnly = exportSqlBundle(sampleProject, {
    scope: 'single_database',
    contentMode: 'data_only',
  });
  assert.doesNotMatch(dataOnly, /CREATE TABLE/);
  assert.doesNotMatch(dataOnly, /CREATE FUNCTION/);
  assert.match(dataOnly, /INSERT INTO customers/);
});

test('exportMultiDatabaseSql and parseSqlBundle round-trip multiple databases and compound routines', () => {
  const secondDb: DatabaseProject = {
    ...sampleProject,
    id: 'test-export-proj-2',
    name: 'Analytics DB',
    activeDatabase: 'analytics_db',
    tables: [
      {
        name: 'metrics',
        columns: [
          { name: 'id', type: 'INTEGER', primaryKey: true },
          { name: 'label', type: 'TEXT' },
        ],
        rows: [{ id: 1, label: 'DAU;Active' }],
      },
    ],
    scripts: [
      {
        id: 'scr-trg',
        name: 'trg_metrics_audit',
        kind: 'trigger',
        targetTable: 'metrics',
        language: 'sql',
        definition:
          'CREATE TRIGGER trg_metrics_audit AFTER INSERT ON metrics BEGIN SELECT 1; END;',
      },
    ],
  };

  const multiSql = exportMultiDatabaseSql([sampleProject, secondDb], {
    contentMode: 'all',
    includeScripts: true,
  });
  const parsed = parseSqlBundle(multiSql, { contentMode: 'all', includeScripts: true });
  assert.equal(parsed.isMultiDatabase, true);
  assert.equal(parsed.databases.length, 2);
  assert.equal(parsed.databases[0].databaseName, 'shop_db');
  assert.equal(parsed.databases[0].scripts.length, 2);
  assert.equal(parsed.databases[1].databaseName, 'analytics_db');
  assert.equal(parsed.databases[1].tables[0].rows[0].label, 'DAU;Active');
  assert.equal(parsed.databases[1].scripts[0].kind, 'trigger');
});

test('NoSQL export & parseNoSqlBundle support 1 collection, multi-collection, 1 db (all/schema/data), multi-db & NDJSON', () => {
  const singleDataJson = exportNoSqlBundle(sampleNoSqlProject, {
    scope: 'single_entity',
    selectedEntities: ['products'],
    contentMode: 'data_only',
  });
  const parsedSingleData = parseNoSqlBundle(singleDataJson, {
    contentMode: 'data_only',
    fallbackCollectionName: 'products',
  });
  assert.equal(parsedSingleData.databases[0].collections[0].name, 'products');
  assert.equal(parsedSingleData.databases[0].collections[0].documents.length, 2);

  const schemaOnlyJson = exportNoSqlBundle(sampleNoSqlProject, {
    scope: 'single_database',
    contentMode: 'schema_only',
    includeScripts: true,
  });
  const parsedSchema = parseNoSqlBundle(schemaOnlyJson, { contentMode: 'schema_only' });
  assert.equal(parsedSchema.databases[0].collections.length, 2);
  assert.equal(parsedSchema.databases[0].collections[0].documents.length, 0);
  assert.equal(parsedSchema.databases[0].scripts.length, 2);

  const secondNoSqlDb: DatabaseProject = {
    ...sampleNoSqlProject,
    id: 'test-nosql-proj-2',
    name: 'Logs NoSQL',
    activeDatabase: 'logs_nosql',
    collections: [
      {
        name: 'events',
        documents: [{ _id: 'e1', kind: 'login' }],
      },
    ],
    scripts: [],
  };

  const multiNoSql = exportMultiDatabaseNoSql([sampleNoSqlProject, secondNoSqlDb], {
    contentMode: 'all',
    includeScripts: true,
  });
  const parsedMulti = parseNoSqlBundle(multiNoSql, { contentMode: 'all' });
  assert.equal(parsedMulti.isMultiDatabase, true);
  assert.equal(parsedMulti.databases.length, 2);
  assert.equal(parsedMulti.databases[0].databaseName, 'catalog_nosql');
  assert.equal(parsedMulti.databases[1].databaseName, 'logs_nosql');
  assert.equal(parsedMulti.databases[1].collections[0].documents.length, 1);

  const ndjsonParsed = parseNoSqlBundle(`{"_id":"1","x":10}\n{"_id":"2","x":20}`, {
    contentMode: 'data_only',
    fallbackCollectionName: 'stream_logs',
  });
  assert.equal(ndjsonParsed.databases[0].collections[0].name, 'stream_logs');
  assert.equal(ndjsonParsed.databases[0].collections[0].documents.length, 2);
});

test('parseSqlBundle parses CREATE TABLE with AUTO_INCREMENT, ENUM commas, and ALTER TABLE FOREIGN KEY', () => {
  const sqlDump = `
    CREATE TABLE \`provinces\` (
      \`id\` bigint(20) NOT NULL AUTO_INCREMENT,
      \`name\` varchar(255) NOT NULL,
      PRIMARY KEY (\`id\`)
    ) ENGINE=InnoDB AUTO_INCREMENT=35 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

    CREATE TABLE \`users\` (
      \`id\` bigint(20) NOT NULL AUTO_INCREMENT,
      \`role\` enum('super,admin','staff','guest') NOT NULL DEFAULT 'staff',
      \`province_id\` bigint(20) DEFAULT NULL,
      PRIMARY KEY (\`id\`)
    ) ENGINE=InnoDB AUTO_INCREMENT=12 ROW_FORMAT=DYNAMIC;

    ALTER TABLE \`users\`
      ADD CONSTRAINT \`fk_users_province\` FOREIGN KEY (\`province_id\`) REFERENCES \`provinces\` (\`id\`) ON DELETE SET NULL;
  `;
  const parsed = parseSqlBundle(sqlDump, { contentMode: 'schema_only' });
  const tables = parsed.databases[0].tables;
  assert.equal(tables.length, 2);
  const users = tables.find((t) => t.name === 'users');
  assert.ok(users);
  assert.equal(users.columns.length, 3);
  assert.equal(users.columns[2].references?.table, 'provinces');
  assert.equal(users.columns[2].references?.column, 'id');
});



