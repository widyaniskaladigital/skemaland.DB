import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseProject } from '../types/db';
import {
  buildColumnDefinitionSql,
  buildCreateTableSql,
  buildScriptTemplate,
  formatColumnType,
  mutateLocalNoSqlProject,
  mutateLocalScripts,
  mutateLocalSqlProject,
  parseColumnTypeSpec,
  sanitizeNoSqlDocument,
} from './schemaMutations';

function makeSqlProj(): DatabaseProject {
  return {
    id: 'test-sql',
    name: 'Test SQL',
    description: 'Unit test',
    mode: 'sql',
    source: 'local',
    createdAt: '2026-01-01T00:00:00.000Z',
    tables: [
      {
        name: 'users',
        columns: [
          { name: 'id', type: 'INTEGER', primaryKey: true, unique: true, nullable: false },
          { name: 'email', type: 'VARCHAR(120)', length: '120', unique: true, nullable: false },
        ],
        rows: [{ id: 1, email: 'andi@example.com' }],
      },
    ],
    collections: [],
    starterQueries: [],
  };
}

function makeNoSqlProj(): DatabaseProject {
  return {
    id: 'test-nosql',
    name: 'Test NoSQL',
    description: 'Unit test',
    mode: 'nosql',
    source: 'local',
    createdAt: '2026-01-01T00:00:00.000Z',
    tables: [],
    collections: [
      {
        name: 'customers',
        documents: [{ _id: 'c1', name: 'Budi', tier: 'Gold' }],
        fieldSchema: [
          { name: '_id', type: 'String', length: '36', required: true, unique: true },
          { name: 'name', type: 'String', length: '100', required: true },
        ],
      },
    ],
    scripts: [],
    starterQueries: [],
  };
}

test('parseColumnTypeSpec & formatColumnType handle explicit lengths and precision', () => {
  assert.deepEqual(parseColumnTypeSpec('varchar(120)'), {
    baseType: 'VARCHAR',
    length: '120',
    formatted: 'VARCHAR(120)',
  });
  assert.deepEqual(parseColumnTypeSpec('DECIMAL(12, 2)'), {
    baseType: 'DECIMAL',
    length: '12,2',
    formatted: 'DECIMAL(12,2)',
  });
  assert.equal(formatColumnType('VARCHAR', '80'), 'VARCHAR(80)');
  assert.throws(() => formatColumnType('DROP TABLE x', ''), /tidak dikenali/i);
  assert.throws(() => formatColumnType('VARCHAR', '12;DROP'), /harus berupa angka/i);
});

test('buildCreateTableSql & buildColumnDefinitionSql emit valid dialect DDL with lengths and FKs', () => {
  const ddl = buildCreateTableSql(
    'orders',
    [
      { name: 'id', type: 'INTEGER', primaryKey: true },
      { name: 'code', type: 'VARCHAR', length: '40', unique: true, nullable: false },
      { name: 'amount', type: 'DECIMAL', length: '12,2', nullable: false },
      {
        name: 'user_id',
        type: 'INTEGER',
        nullable: false,
        references: { table: 'users', column: 'id' },
      },
    ],
    'postgres',
  );
  assert.match(ddl, /"id" SERIAL PRIMARY KEY/);
  assert.match(ddl, /"code" VARCHAR\(40\) NOT NULL UNIQUE/);
  assert.match(ddl, /"amount" DECIMAL\(12,2\) NOT NULL/);
  assert.match(ddl, /REFERENCES "users"\("id"\)/);

  const sqliteCol = buildColumnDefinitionSql(
    { name: 'note', type: 'VARCHAR', length: '200', nullable: true },
    'sqlite',
  );
  assert.equal(sqliteCol, '"note" VARCHAR(200)');
});

test('mutateLocalSqlProject creates, alters (renames + adds length), and drops tables cleanly', () => {
  let proj = makeSqlProj();
  const created = mutateLocalSqlProject(proj, {
    action: 'createTable',
    tableName: 'invoices',
    columns: [
      { name: 'id', type: 'INTEGER', primaryKey: true },
      { name: 'invoice_no', type: 'VARCHAR', length: '32', unique: true, nullable: false },
      {
        name: 'user_id',
        type: 'INTEGER',
        nullable: false,
        references: { table: 'users', column: 'id' },
      },
    ],
  });
  proj = created.project;
  assert.equal(proj.tables.length, 2);
  const inv = proj.tables.find((t) => t.name === 'invoices');
  assert.equal(inv?.columns[1].type, 'VARCHAR(32)');
  assert.equal(inv?.columns[1].length, '32');

  const altered = mutateLocalSqlProject(proj, {
    action: 'alterTable',
    tableName: 'users',
    newTableName: 'accounts',
    columns: [
      { name: 'id', previousName: 'id', type: 'INTEGER', primaryKey: true },
      {
        name: 'email_address',
        previousName: 'email',
        type: 'VARCHAR',
        length: '160',
        unique: true,
        nullable: false,
      },
    ],
  });
  proj = altered.project;
  const acc = proj.tables.find((t) => t.name === 'accounts');
  assert.ok(acc);
  assert.equal(acc?.rows[0].email_address, 'andi@example.com');
  assert.equal(acc?.columns[1].type, 'VARCHAR(160)');
  assert.equal(proj.tables.find((t) => t.name === 'invoices')?.columns[2].references?.table, 'accounts');

  const dropped = mutateLocalSqlProject(proj, { action: 'dropTable', tableName: 'invoices' });
  assert.equal(dropped.project.tables.length, 1);
});

test('mutateLocalNoSqlProject supports collection CRUD, validator generation, and document sanitization', () => {
  let proj = makeNoSqlProj();
  const created = mutateLocalNoSqlProject(proj, {
    action: 'createCollection',
    collectionName: 'orders',
    fields: [
      { name: '_id', type: 'String', length: '36', required: true, unique: true },
      { name: 'customerId', type: 'String', length: '36', required: true, refCollection: 'customers' },
      { name: 'status', type: 'String', length: '30', required: true },
    ],
  });
  proj = created.project;
  assert.equal(proj.collections.length, 2);
  assert.ok(proj.scripts?.some((s) => s.kind === 'validator' && s.targetTable === 'orders'));

  const inserted = mutateLocalNoSqlProject(proj, {
    action: 'insertDocument',
    collectionName: 'orders',
    document: { _id: 'ord_99', customerId: 'c1', status: 'paid' },
  });
  proj = inserted.project;
  assert.equal(proj.collections.find((c) => c.name === 'orders')?.documents.length, 2);

  assert.throws(
    () => sanitizeNoSqlDocument({ $where: '1 == 1' }),
    /tidak diizinkan/i,
  );

  const dropped = mutateLocalNoSqlProject(proj, {
    action: 'dropCollection',
    collectionName: 'orders',
  });
  assert.equal(dropped.project.collections.length, 1);
});

test('mutateLocalSqlProject supports insertRow, updateRow, deleteRow, and applyDbmlPlan updateColumns', () => {
  let proj = makeSqlProj();

  const inserted = mutateLocalSqlProject(proj, {
    action: 'insertRow',
    tableName: 'users',
    row: { email: 'budi@example.com' },
  });
  proj = inserted.project;
  assert.equal(proj.tables[0].rows.length, 2);
  assert.equal(proj.tables[0].rows[1].id, 2);

  const updated = mutateLocalSqlProject(proj, {
    action: 'updateRow',
    tableName: 'users',
    keyColumns: { id: 2 },
    row: { id: 2, email: 'budi.baru@example.com' },
  });
  proj = updated.project;
  assert.equal(proj.tables[0].rows[1].email, 'budi.baru@example.com');

  const deleted = mutateLocalSqlProject(proj, {
    action: 'deleteRow',
    tableName: 'users',
    keyColumns: { id: 2 },
  });
  proj = deleted.project;
  assert.equal(proj.tables[0].rows.length, 1);

  const synced = mutateLocalSqlProject(proj, {
    action: 'applyDbmlPlan',
    createTables: [],
    addColumns: [],
    updateColumns: [
      {
        tableName: 'users',
        column: { name: 'email', type: 'VARCHAR', length: '200', unique: true, nullable: false },
      },
    ],
  });
  assert.equal(synced.project.tables[0].columns[1].type, 'VARCHAR(200)');
});

test('mutateLocalScripts and buildScriptTemplate manage SQL and NoSQL/Redis manual scripts', () => {
  let proj = makeSqlProj();
  const tpl = buildScriptTemplate('sql', 'postgres', 'trigger', 'trg_audit_users', 'users', 'AFTER INSERT');
  assert.match(tpl.definition, /CREATE TRIGGER trg_audit_users/);

  const saved = mutateLocalScripts(proj, {
    action: 'saveScript',
    script: {
      id: 'scr-1',
      name: 'trg_audit_users',
      kind: 'trigger',
      targetTable: 'users',
      timing: 'AFTER INSERT',
      language: 'sql',
      definition: tpl.definition,
    },
  });
  proj = saved.project;
  assert.equal(proj.scripts?.length, 1);

  const deleted = mutateLocalScripts(proj, {
    action: 'deleteScript',
    scriptId: 'scr-1',
    name: 'trg_audit_users',
    kind: 'trigger',
  });
  assert.equal(deleted.project.scripts?.length, 0);

  const redisTpl = buildScriptTemplate('nosql', 'redis', 'pipeline', 'scan_sessions', 'sessions');
  assert.match(redisTpl.definition, /SCAN/);
});

