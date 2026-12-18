import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  deleteConnection,
  dropServerDatabase,
  executeServerQuery,
  introspectConnection,
  listConnections,
  listServerDatabases,
  mutateServerScript,
  mutateSqlServerSchema,
  testAndSaveConnection,
} from './dbManager.ts';
import { installDriver, listDrivers } from './driverManager.ts';

const TEST_DB_NAME = `test_real_sqlite_${process.pid}.db`;
const TEST_DB_PATH = path.resolve(process.cwd(), 'data', TEST_DB_NAME);

test.before(() => {
  fs.mkdirSync(path.dirname(TEST_DB_PATH), { recursive: true });
  if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
  const db = new DatabaseSync(TEST_DB_PATH);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE teams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL
    );
    CREATE TABLE members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team_id INTEGER NOT NULL REFERENCES teams(id),
      full_name TEXT NOT NULL
    );
    CREATE TABLE member_badges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL UNIQUE REFERENCES members(id),
      badge_code TEXT NOT NULL
    );
    CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL
    );
    CREATE TABLE task_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL REFERENCES members(id),
      task_id INTEGER NOT NULL REFERENCES tasks(id)
    );
    CREATE VIEW v_team_counts AS
    SELECT t.name AS team, COUNT(m.id) AS member_count
    FROM teams t LEFT JOIN members m ON m.team_id = t.id
    GROUP BY t.id, t.name;

    CREATE TRIGGER trg_after_member_insert
    AFTER INSERT ON members
    BEGIN
      INSERT INTO tasks (title) VALUES ('Onboard: ' || NEW.full_name);
    END;

    INSERT INTO teams (name) VALUES ('Core'), ('Infra');
    INSERT INTO members (team_id, full_name) VALUES (1, 'Nadia'), (1, 'Raka'), (2, 'Siti');
    INSERT INTO member_badges (member_id, badge_code) VALUES (1, 'BDG-01');
    INSERT INTO task_assignments (member_id, task_id) VALUES (1, 1);
  `);
  db.close();
});

test.after(() => {
  if (fs.existsSync(TEST_DB_PATH)) {
    fs.unlinkSync(TEST_DB_PATH);
  }
});

test('startup has zero dummy pre-seeded connections', () => {
  const initial = listConnections();
  assert.equal(initial.length, 0);
});

test('SQLite connection introspects real tables, 1:1/1:N/N:M relations, views, triggers, and mutates schema', async () => {
  const summary = await testAndSaveConnection({
    name: 'Test SQLite Real DB',
    engine: 'sqlite',
    filePath: TEST_DB_NAME,
    database: TEST_DB_NAME,
  });

  try {
    const connId = summary.id;
    assert.equal(summary.engine, 'sqlite');

    const dbs = await listServerDatabases(connId);
    assert.deepEqual(dbs, [TEST_DB_NAME]);

    const proj = await introspectConnection(connId);
    assert.equal(proj.source, 'server');
    assert.equal(proj.activeDatabase, TEST_DB_NAME);
    assert.ok(proj.tables.length >= 5);

    const relations = proj.relations || [];
    const oneToOne = relations.find(
      (r) => r.fromTable === 'member_badges' && r.toTable === 'members',
    );
    assert.equal(oneToOne?.cardinality, '1:1');

    const oneToMany = relations.find(
      (r) => r.fromTable === 'members' && r.toTable === 'teams',
    );
    assert.equal(oneToMany?.cardinality, '1:N');

    const manyToMany = relations.find(
      (r) => r.fromTable === 'task_assignments' && r.toTable === 'tasks',
    );
    assert.equal(manyToMany?.cardinality, 'N:M');

    const scripts = proj.scripts || [];
    assert.ok(scripts.some((s) => s.kind === 'trigger' && s.name === 'trg_after_member_insert'));
    assert.ok(scripts.some((s) => s.kind === 'view' && s.name === 'v_team_counts'));

    const res = await executeServerQuery(
      connId,
      'SELECT team, member_count FROM v_team_counts ORDER BY member_count DESC;',
    );
    assert.equal(res.error, undefined);
    assert.equal(res.rows.length, 2);
    assert.equal(res.rows[0].team, 'Core');

    const created = await mutateSqlServerSchema(connId, {
      action: 'createTable',
      tableName: 'tmp_test_invoices',
      columns: [
        { name: 'id', type: 'INTEGER', primaryKey: true },
        { name: 'code', type: 'VARCHAR', length: '40', unique: true, nullable: false },
        { name: 'amount', type: 'DECIMAL', length: '12,2', nullable: false },
      ],
    });
    const createdTbl = created.project.tables.find((t) => t.name === 'tmp_test_invoices');
    assert.ok(createdTbl);
    assert.equal(createdTbl.columns[1].type, 'VARCHAR(40)');
    assert.equal(createdTbl.columns[1].length, '40');
    assert.equal(createdTbl.columns[2].type, 'DECIMAL(12,2)');

    const altered = await mutateSqlServerSchema(connId, {
      action: 'alterTable',
      tableName: 'tmp_test_invoices',
      newTableName: 'tmp_test_invoices',
      columns: [
        { name: 'id', previousName: 'id', type: 'INTEGER', primaryKey: true },
        { name: 'invoice_code', previousName: 'code', type: 'VARCHAR', length: '64', unique: true, nullable: false },
        { name: 'amount', previousName: 'amount', type: 'DECIMAL', length: '14,2', nullable: false },
        { name: 'note', type: 'TEXT', nullable: true },
      ],
    });
    const alteredTbl = altered.project.tables.find((t) => t.name === 'tmp_test_invoices');
    assert.ok(alteredTbl);
    assert.equal(alteredTbl.columns[1].name, 'invoice_code');
    assert.equal(alteredTbl.columns[1].type, 'VARCHAR(64)');
    assert.equal(alteredTbl.columns.length, 4);

    // Row CRUD (insertRow, updateRow, deleteRow)
    const rowInserted = await mutateSqlServerSchema(connId, {
      action: 'insertRow',
      tableName: 'tmp_test_invoices',
      row: { invoice_code: 'INV-001', amount: 125000, note: 'Pembayaran pertama' },
    });
    const rowsAfterInsert = rowInserted.project.tables.find((t) => t.name === 'tmp_test_invoices')?.rows || [];
    assert.equal(rowsAfterInsert.length, 1);
    assert.equal(rowsAfterInsert[0].invoice_code, 'INV-001');

    const rowUpdated = await mutateSqlServerSchema(connId, {
      action: 'updateRow',
      tableName: 'tmp_test_invoices',
      keyColumns: { id: rowsAfterInsert[0].id },
      row: { invoice_code: 'INV-001', amount: 250000, note: 'Diperbarui' },
    });
    const rowsAfterUpdate = rowUpdated.project.tables.find((t) => t.name === 'tmp_test_invoices')?.rows || [];
    assert.equal(rowsAfterUpdate[0].amount, 250000);
    assert.equal(rowsAfterUpdate[0].note, 'Diperbarui');

    const rowDeleted = await mutateSqlServerSchema(connId, {
      action: 'deleteRow',
      tableName: 'tmp_test_invoices',
      keyColumns: { id: rowsAfterInsert[0].id },
    });
    const rowsAfterDelete = rowDeleted.project.tables.find((t) => t.name === 'tmp_test_invoices')?.rows || [];
    assert.equal(rowsAfterDelete.length, 0);

    // DBML updateColumns
    const dbmlUpdated = await mutateSqlServerSchema(connId, {
      action: 'applyDbmlPlan',
      createTables: [],
      addColumns: [],
      updateColumns: [
        {
          tableName: 'tmp_test_invoices',
          column: { name: 'invoice_code', type: 'VARCHAR', length: '96', unique: true, nullable: false },
        },
      ],
    });
    assert.equal(
      dbmlUpdated.project.tables.find((t) => t.name === 'tmp_test_invoices')?.columns[1].type,
      'VARCHAR(96)',
    );

    // Server Script CRUD (View + Procedure)
    const viewSaved = await mutateServerScript(connId, {
      action: 'saveScript',
      executeOnServer: true,
      script: {
        id: 'srv-v-test',
        name: 'v_tmp_teams',
        kind: 'view',
        targetTable: 'teams',
        language: 'sql',
        definition: 'CREATE VIEW v_tmp_teams AS SELECT id, name FROM teams;',
      },
    });
    assert.ok(viewSaved.project.scripts?.some((s) => s.kind === 'view' && s.name === 'v_tmp_teams'));

    const viewDeleted = await mutateServerScript(connId, {
      action: 'deleteScript',
      scriptId: 'srv-v-test',
      name: 'v_tmp_teams',
      kind: 'view',
      dropOnServer: true,
    });
    assert.equal(viewDeleted.project.scripts?.some((s) => s.name === 'v_tmp_teams'), false);

    const dropped = await mutateSqlServerSchema(connId, {
      action: 'dropTable',
      tableName: 'tmp_test_invoices',
    });
    assert.equal(dropped.project.tables.some((t) => t.name === 'tmp_test_invoices'), false);

    // Protected system database drop rejection
    await assert.rejects(
      () => dropServerDatabase(connId, 'postgres'),
      /sistem/i,
    );

    // Clear/drop user SQLite database objects safely
    const dbDropRes = await dropServerDatabase(connId, TEST_DB_NAME);
    assert.match(dbDropRes.message, /dikosongkan/i);
    assert.equal(dbDropRes.project?.tables.length ?? 0, 0);
  } finally {
    deleteConnection(summary.id);
  }
});

test('driver registry keeps startup lightweight and rejects unknown driver ids', async () => {
  const drivers = listDrivers();
  const sqlite = drivers.find((d) => d.id === 'sqlite');
  const pg = drivers.find((d) => d.id === 'postgres');
  assert.equal(sqlite?.builtIn, true);
  assert.equal(sqlite?.installed, true);
  assert.equal(pg?.builtIn, false);

  await assert.rejects(
    () => installDriver('malicious-pkg' as never),
    /tidak terdaftar/i,
  );
});
