import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseProject } from '../types/db';
import { DBDIAGRAM_SAMPLE_TEMPLATE, parseDbml, planDbmlSync, projectToDbml } from './dbml';

function makeProject(): DatabaseProject {
  return {
    id: 'dbml-test',
    name: 'Test Project',
    description: 'DBML test',
    mode: 'sql',
    source: 'local',
    engine: 'postgres',
    createdAt: '2026-01-01T00:00:00.000Z',
    tables: [
      {
        name: 'customers',
        columns: [
          { name: 'id', type: 'INTEGER', primaryKey: true, nullable: false },
          { name: 'code', type: 'VARCHAR(40)', length: '40', unique: true, nullable: false },
        ],
        rows: [],
      },
      {
        name: 'profiles',
        columns: [
          { name: 'id', type: 'INTEGER', primaryKey: true, nullable: false },
          {
            name: 'customer_id',
            type: 'INTEGER',
            unique: true,
            nullable: false,
            references: { table: 'customers', column: 'id' },
          },
        ],
        rows: [],
      },
    ],
    collections: [],
    starterQueries: [],
  };
}

test('projectToDbml exports column lengths, attributes, and 1:1 / 1:N relationships', () => {
  const dbml = projectToDbml(makeProject());
  assert.match(dbml, /Table customers \{/);
  assert.match(dbml, /code varchar\(40\) \[unique, not null\]/);
  assert.match(dbml, /customer_id integer \[unique, not null, ref: - customers\.id\]/);
  assert.doesNotMatch(dbml, /Ref:\s*profiles\.customer_id\s*-\s*customers\.id/);
});

test('parseDbml parses Table blocks, type lengths, inline refs, and standalone Refs', () => {
  const src = `
    Table vendors {
      id integer [pk]
      name varchar(150) [not null]
      rating decimal(4,2)
    }

    Table products {
      id integer [pk]
      vendor_id integer [ref: > vendors.id]
      sku varchar(32) [unique]
    }
  `;
  const parsed = parseDbml(src);
  assert.equal(parsed.tables.length, 2);
  assert.equal(parsed.tables[0].columns[1].type, 'VARCHAR(150)');
  assert.equal(parsed.tables[0].columns[1].length, '150');
  assert.equal(parsed.tables[0].columns[2].type, 'DECIMAL(4,2)');
  assert.equal(parsed.relations.length, 1);
  assert.equal(parsed.relations[0].cardinality, '1:N');
});

test('planDbmlSync generates CREATE TABLE, ALTER TABLE ADD COLUMN, and NoSQL diffs', () => {
  const proj = makeProject();
  const editedDbml = `
    Table customers {
      id integer [pk]
      code varchar(40) [unique, not null]
      phone varchar(30)
    }

    Table profiles {
      id integer [pk]
      customer_id integer [unique, ref: - customers.id]
    }

    Table invoices {
      id integer [pk]
      customer_id integer [not null, ref: > customers.id]
      total decimal(12,2) [not null]
    }
  `;
  const parsed = parseDbml(editedDbml);
  const plan = planDbmlSync(parsed, proj, false);

  assert.equal(plan.createTables.length, 1);
  assert.equal(plan.createTables[0].name, 'invoices');
  assert.equal(plan.addColumns.length, 1);
  assert.equal(plan.addColumns[0].tableName, 'customers');
  assert.equal(plan.addColumns[0].column.name, 'phone');
  assert.equal(plan.addColumns[0].column.type, 'VARCHAR(30)');
  assert.equal(plan.dropTables.length, 0);
  assert.ok(plan.sqlStatements.some((s) => /CREATE TABLE "invoices"/.test(s)));
  assert.ok(plan.sqlStatements.some((s) => /ALTER TABLE "customers" ADD COLUMN "phone" VARCHAR\(30\)/.test(s)));
});

test('planDbmlSync handles NoSQL DBML round-trip with Array, Object, and Float types without SQL type error', () => {
  const nosqlProj: DatabaseProject = {
    id: 'nosql-dbml-test',
    name: 'NoSQL DBML',
    description: 'NoSQL DBML test',
    mode: 'nosql',
    source: 'local',
    createdAt: '2026-01-01T00:00:00.000Z',
    tables: [],
    collections: [
      {
        name: 'users',
        documents: [{ _id: 'usr_01', name: 'Alya', tags: ['a', 'b'], profile: { role: 'admin' } }],
      },
    ],
    starterQueries: [],
  };
  const dbml = projectToDbml(nosqlProj);
  assert.match(dbml, /tags array\(2\)/);
  const parsed = parseDbml(dbml + '\n\nTable webhooks {\n  _id string(36) [pk]\n  target_url string(200)\n}');
  const plan = planDbmlSync(parsed, nosqlProj, false);
  assert.equal(plan.nosqlCreateCollections.length, 1);
  assert.equal(plan.nosqlCreateCollections[0].name, 'webhooks');
  assert.equal(plan.nosqlCreateCollections[0].fields[1].length, '200');
});

test('parseDbml handles dbdiagram.io syntax (Enum, as Alias, schema.table, comments, indexes, Ref delete:cascade)', () => {
  const parsed = parseDbml(DBDIAGRAM_SAMPLE_TEMPLATE);
  assert.equal(parsed.tables.length, 3);
  assert.ok(parsed.enums?.includes('order_status'));
  const orders = parsed.tables.find((t) => t.name === 'orders');
  assert.ok(orders);
  const statusCol = orders.columns.find((c) => c.name === 'status');
  assert.equal(statusCol?.type, 'VARCHAR(64)');
  assert.equal(orders.columns.find((c) => c.name === 'user_id')?.references?.table, 'users');
  assert.ok(parsed.relations.some((r) => r.fromTable === 'user_profiles' && r.cardinality === '1:1'));

  const extra = parseDbml(`
    /* Block comment */
    Project DemoApp { database_type: 'PostgreSQL' }
    TableGroup core { users }
    Table public.items as I
    {
      id int [pk, increment, ref: < item_logs.item_id]
      indexes {
        (id) [pk]
      }
    }
    Table item_logs {
      id int [pk]
      item_id int [not null]
    }
  `);
  assert.equal(extra.tables.length, 2);
  assert.equal(extra.tables[0].name, 'items');
  assert.equal(extra.tables[1].columns[1].references?.table, 'items');
});

test('planDbmlSync detects modified column types/constraints as updateColumns', () => {
  const proj = makeProject();
  const modified = `
    Table customers {
      id integer [pk]
      code varchar(120) [unique, not null]
    }
    Table profiles {
      id integer [pk]
      customer_id integer [unique, ref: - customers.id]
    }
  `;
  const plan = planDbmlSync(parseDbml(modified), proj, false);
  assert.equal(plan.updateColumns.length, 1);
  assert.equal(plan.updateColumns[0].tableName, 'customers');
  assert.equal(plan.updateColumns[0].column.name, 'code');
  assert.equal(plan.updateColumns[0].column.type, 'VARCHAR(120)');
});

test('projectToDbml omits dangling references and deduplicates project.relations edges', () => {
  const proj: DatabaseProject = {
    id: 'dangling-test',
    name: 'Dangling Ref Test',
    description: 'Regression test for dbdiagram.io errors',
    mode: 'sql',
    source: 'local',
    engine: 'mysql',
    createdAt: '2026-01-01T00:00:00.000Z',
    tables: [
      {
        name: 'branches',
        columns: [
          { name: 'id', type: 'BIGINT(20)', primaryKey: true, nullable: false },
          { name: 'province_id', type: 'BIGINT(20)', references: { table: 'provinces', column: 'id' } },
        ],
        rows: [],
      },
      {
        name: 'employees',
        columns: [
          { name: 'id', type: 'BIGINT(20)', primaryKey: true, nullable: false },
          { name: 'branch_id', type: 'BIGINT(20)', references: { table: 'branches', column: 'id' } },
          { name: 'user_id', type: 'BIGINT(20)', references: { table: 'users', column: 'id' } },
        ],
        rows: [],
      },
    ],
    collections: [],
    relations: [
      { id: 'r1', fromTable: 'employees', fromColumn: 'branch_id', toTable: 'branches', toColumn: 'id', cardinality: '1:N', kind: 'fk' },
      { id: 'r2', fromTable: 'employees', fromColumn: 'branch_id', toTable: 'branches', toColumn: 'id', cardinality: '1:N', kind: 'fk' },
      { id: 'r3', fromTable: 'employees', fromColumn: 'user_id', toTable: 'users', toColumn: 'id', cardinality: '1:N', kind: 'fk' },
    ],
    starterQueries: [],
  };

  const dbml = projectToDbml(proj);
  // Valid relation emitted once inline, never duplicated as standalone Ref:
  assert.match(dbml, /branch_id bigint\(20\) \[ref: > branches\.id\]/);
  assert.doesNotMatch(dbml, /Ref:\s*employees\.branch_id/);
  // Dangling references to missing tables (provinces, users) must NOT be active ref:/Ref: statements
  assert.doesNotMatch(dbml, /\[ref:[^\]]*(provinces|users)\./);
  assert.doesNotMatch(dbml, /^Ref:.*(provinces|users)\./m);
  assert.match(dbml, /\/\/ Catatan:.*relasi.*provinces|users/i);
});

test('parseDbml emits warnings on missing referenced tables & duplicate edges, and planDbmlSync supports MySQL types', () => {
  const src = `
    Table attendance_tolerance_requests {
      id bigint(20) [pk]
      branch_id bigint(20) [ref: > branches.id]
      user_id bigint(20) [ref: > users.id]
      actual_in_time time
      shift longtext
      payload mediumtext
      status enum('pending','approved')
      is_late tinyint(1)
    }

    Table branches {
      id bigint(20) [pk]
      province_id bigint(20)
    }

    Ref: attendance_tolerance_requests.branch_id > branches.id
    Ref: branches.province_id > provinces.id
  `;
  const parsed = parseDbml(src);
  assert.equal(parsed.relations.length, 3);
  assert.ok(parsed.warnings.some((w) => /Relasi ganda|duplikat|endpoints/i.test(w)));
  assert.ok(parsed.warnings.some((w) => /"users"/.test(w)));
  assert.ok(parsed.warnings.some((w) => /"provinces"/.test(w)));

  const emptyProj: DatabaseProject = {
    id: 'empty-mysql',
    name: 'Empty',
    description: '',
    mode: 'sql',
    source: 'local',
    engine: 'mysql',
    createdAt: '2026-01-01T00:00:00.000Z',
    tables: [],
    collections: [],
    starterQueries: [],
  };
  const plan = planDbmlSync(parsed, emptyProj, false);
  assert.equal(plan.createTables.length, 2);
  assert.ok(plan.sqlStatements.some((s) => /[`"]actual_in_time[`"]\s+TIME/i.test(s)));
  assert.ok(plan.sqlStatements.some((s) => /[`"]shift[`"]\s+TEXT/i.test(s)));
  assert.ok(plan.sqlStatements.some((s) => /[`"]payload[`"]\s+TEXT/i.test(s)));
});


