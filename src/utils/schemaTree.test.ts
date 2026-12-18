import assert from 'node:assert/strict';
import test from 'node:test';
import type { DatabaseProject, DbConnectionSummary } from '../types/db';
import {
  buildConnectionTree,
  deriveFallbackDatabaseName,
  formatConnectionNodeLabel,
  formatSqlColumnTypeLabel,
  inferNoSqlFieldTypeLabel,
} from './schemaTree';

test('formatConnectionNodeLabel formats host-based SQL and NoSQL connections cleanly', () => {
  const pg = formatConnectionNodeLabel(
    { name: 'Prod PG', mode: 'sql', source: 'server', engine: 'postgres' },
    { host: 'localhost', engine: 'postgres', name: 'Prod PG' },
  );
  assert.equal(pg.label, 'localhost (POSTGRES)');
  assert.equal(pg.sublabel, 'Prod PG');

  const mongo = formatConnectionNodeLabel(
    { name: 'Atlas Dev', mode: 'nosql', source: 'server', engine: 'mongodb' },
    { host: 'localhost', engine: 'mongodb', name: 'Atlas Dev' },
  );
  assert.equal(mongo.label, 'localhost (MONGODB)');

  const localNoSql = formatConnectionNodeLabel({
    name: 'Telemetri Aplikasi (NoSQL)',
    mode: 'nosql',
    source: 'local',
  });
  assert.equal(localNoSql.label, 'Telemetri Aplikasi (NOSQL)');
});

test('buildConnectionTree builds unified 4-level SQL and NoSQL hierarchy', () => {
  const serverConnections: DbConnectionSummary[] = [
    {
      id: 'c-pg',
      name: 'Local Postgres',
      engine: 'postgres',
      mode: 'sql',
      host: 'localhost',
      port: 5432,
      database: 'app_db',
      databases: ['app_db', 'analytics_db'],
      connected: true,
      lastCheckedAt: '2026-12-18T00:00:00Z',
    },
    {
      id: 'c-mongo-unloaded',
      name: 'Local Mongo',
      engine: 'mongodb',
      mode: 'nosql',
      host: 'localhost',
      port: 27017,
      database: 'telemetry_db',
      databases: ['telemetry_db', 'logs_db'],
      connected: true,
      lastCheckedAt: '2026-12-18T00:00:00Z',
    },
  ];

  const projects: DatabaseProject[] = [
    {
      id: 'srv-c-pg',
      name: 'Local Postgres',
      description: 'Live PG',
      mode: 'sql',
      source: 'server',
      connectionId: 'c-pg',
      engine: 'postgres',
      databases: ['app_db', 'analytics_db'],
      activeDatabase: 'app_db',
      createdAt: '2026-12-18T00:00:00Z',
      tables: [
        {
          name: 'users',
          columns: [
            { name: 'id', type: 'INTEGER', primaryKey: true },
            { name: 'email', type: 'VARCHAR', length: '120', unique: true },
          ],
          rows: [{ id: 1, email: 'a@b.co' }],
        },
      ],
      collections: [],
      scripts: [
        {
          id: 'sp-1',
          name: 'sp_cleanup',
          kind: 'procedure',
          language: 'sql',
          definition: 'CREATE PROCEDURE sp_cleanup() BEGIN END;',
        },
      ],
      starterQueries: [],
    },
    {
      id: 'local-nosql',
      name: 'Telemetri (NoSQL)',
      description: 'Local NoSQL',
      mode: 'nosql',
      source: 'local',
      createdAt: '2026-12-18T00:00:00Z',
      tables: [],
      collections: [
        {
          name: 'events',
          fieldSchema: [
            { name: '_id', type: 'String', required: true },
            { name: 'userId', type: 'String', length: '64', refCollection: 'users' },
          ],
          documents: [{ _id: 'e1', userId: 'u1', latency: 42 }],
        },
      ],
      starterQueries: [],
    },
  ];

  const tree = buildConnectionTree(projects, serverConnections, 'srv-c-pg');
  assert.equal(tree.length, 3);

  // Node 1: Postgres server -> databases -> table -> fields
  const pgNode = tree[0];
  assert.equal(pgNode.label, 'localhost (POSTGRES)');
  assert.equal(pgNode.isActive, true);
  assert.equal(pgNode.databases.length, 2);
  assert.equal(pgNode.databases[0].name, 'app_db');
  assert.equal(pgNode.databases[0].isActive, true);
  assert.equal(pgNode.databases[0].entities[0].name, 'users');
  assert.equal(pgNode.databases[0].entities[0].fields[1].typeLabel, 'VARCHAR(120)');
  assert.equal(pgNode.databases[0].scriptsCount, 1);
  assert.equal(pgNode.databases[1].name, 'analytics_db');
  assert.equal(pgNode.databases[1].isLoaded, false);

  // Node 2: Local NoSQL -> fallback DB -> collection -> fields
  const nosqlNode = tree[1];
  assert.equal(nosqlNode.label, 'Telemetri (NOSQL)');
  assert.equal(nosqlNode.databases.length, 1);
  assert.equal(nosqlNode.databases[0].name, deriveFallbackDatabaseName(projects[1]));
  assert.equal(nosqlNode.databases[0].entities[0].name, 'events');
  const fields = nosqlNode.databases[0].entities[0].fields;
  assert.equal(fields.find((f) => f.name === 'userId')?.typeLabel, 'String(64)');
  assert.equal(fields.find((f) => f.name === 'userId')?.fk, 'users._id');
  assert.equal(fields.find((f) => f.name === 'latency')?.typeLabel, 'Number');

  // Node 3: Unloaded Mongo server connection still shows in tree with its databases
  const mongoNode = tree[2];
  assert.equal(mongoNode.label, 'localhost (MONGODB)');
  assert.deepEqual(
    mongoNode.databases.map((d) => d.name),
    ['telemetry_db', 'logs_db'],
  );
});

test('formatSqlColumnTypeLabel and inferNoSqlFieldTypeLabel preserve lengths', () => {
  assert.equal(
    formatSqlColumnTypeLabel({ name: 'bio', type: 'TEXT', maxObservedLength: 48 }),
    'TEXT · max 48',
  );
  assert.equal(
    formatSqlColumnTypeLabel({ name: 'code', type: 'VARCHAR(16)', length: '16' }),
    'VARCHAR(16)',
  );
  assert.equal(
    inferNoSqlFieldTypeLabel(
      { name: 'logs', documents: [{ _id: '1', tags: ['a', 'b'], meta: { ok: true } }] },
      'tags',
    ),
    'Array',
  );
  assert.equal(
    inferNoSqlFieldTypeLabel(
      { name: 'logs', documents: [{ _id: '1', tags: ['a', 'b'], meta: { ok: true } }] },
      'meta',
    ),
    'Object',
  );
});
