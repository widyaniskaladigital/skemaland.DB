import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseProject } from '../types/db';
import {
  analyzeQueryDiagnostics,
  formatDatabaseQuery,
  getDialectProfile,
  getHoverDocumentation,
  getNoSqlCompletionItems,
  getSmartDialectSnippets,
  getSqlCompletionItems,
} from './monacoAutocomplete';

function makeSqlProject(engine: DatabaseProject['engine'] = 'postgres'): DatabaseProject {
  return {
    id: 'hris-pg',
    name: 'HRIS Core',
    description: 'HRIS sample',
    mode: 'sql',
    source: 'server',
    engine,
    activeDatabase: 'db_hris',
    databases: ['db_hris', 'db_audit'],
    createdAt: '2026-01-01T00:00:00.000Z',
    tables: [
      {
        name: 'branches',
        columns: [
          { name: 'id', type: 'BIGINT', primaryKey: true, nullable: false },
          { name: 'branch_name', type: 'VARCHAR(120)', nullable: false },
        ],
        rows: [],
      },
      {
        name: 'employees',
        columns: [
          { name: 'id', type: 'BIGINT', primaryKey: true, nullable: false },
          { name: 'full_name', type: 'VARCHAR(150)', nullable: false },
          {
            name: 'branch_id',
            type: 'BIGINT',
            references: { table: 'branches', column: 'id' },
          },
        ],
        rows: [],
      },
    ],
    collections: [],
    scripts: [
      {
        id: 'v1',
        name: 'v_active_employees',
        kind: 'view',
        language: 'sql',
        definition: 'SELECT id, full_name FROM employees;',
      },
      {
        id: 'f1',
        name: 'fn_calc_overtime',
        kind: 'function',
        language: 'sql',
        definition: 'CREATE FUNCTION fn_calc_overtime() RETURNS INT AS $$ SELECT 1; $$ LANGUAGE SQL;',
      },
    ],
    starterQueries: [],
  };
}

function makeNoSqlProject(engine: DatabaseProject['engine'] = 'mongodb'): DatabaseProject {
  return {
    id: 'catalog-nosql',
    name: 'Catalog NoSQL',
    description: 'Catalog docs',
    mode: 'nosql',
    source: 'server',
    engine,
    activeDatabase: engine === 'redis' ? 'db0' : 'catalog_prod',
    createdAt: '2026-01-01T00:00:00.000Z',
    tables: [],
    collections: [
      {
        name: 'orders',
        fieldSchema: [
          { name: '_id', type: 'String', required: true },
          { name: 'totalAmount', type: 'Number', required: true },
          { name: 'customer.city', type: 'String' },
        ],
        documents: [
          { _id: 'ord_1', totalAmount: 250000, customer: { city: 'Jakarta' } },
        ],
      },
      {
        name: 'sessions',
        documents: [{ _id: 'sess:101', userId: 'u1', active: true }],
      },
    ],
    starterQueries: [],
  };
}

test('getDialectProfile adapts Monaco language, keywords, and functions to database driver', () => {
  const pg = getDialectProfile('postgres', 'sql');
  assert.equal(pg.monacoLanguage, 'pgsql');
  assert.ok(pg.keywords.includes('ILIKE'));
  assert.ok(pg.functions.some((f) => f.name === 'DATE_TRUNC'));

  const my = getDialectProfile('mysql', 'sql');
  assert.equal(my.monacoLanguage, 'mysql');
  assert.ok(my.keywords.includes('SHOW TABLES'));
  assert.ok(my.functions.some((f) => f.name === 'IFNULL'));

  const ch = getDialectProfile('clickhouse', 'sql');
  assert.equal(ch.monacoLanguage, 'sql');
  assert.ok(ch.keywords.includes('PREWHERE'));
  assert.ok(ch.functions.some((f) => f.name === 'toStartOfHour'));

  const mongo = getDialectProfile('mongodb', 'nosql');
  assert.equal(mongo.monacoLanguage, 'json');

  const redis = getDialectProfile('redis', 'nosql');
  assert.equal(redis.monacoLanguage, 'json');
  assert.ok(redis.keywords.includes('HGETALL'));
});

test('SQL autocomplete resolves table aliases, dot prefixes, and FK smart JOINs', () => {
  const proj = makeSqlProject('postgres');

  // Alias dot-prefix: `SELECT e. FROM employees e`
  const sqlWithAlias = 'SELECT e. FROM employees e';
  const aliasItems = getSqlCompletionItems(proj, sqlWithAlias, 'SELECT e.'.length);
  assert.deepEqual(
    aliasItems.map((i) => i.label),
    ['id', 'full_name', 'branch_id'],
  );

  // Smart JOIN suggestion after `FROM employees INNER JOIN `
  const sqlJoin = 'SELECT * FROM employees INNER JOIN ';
  const joinItems = getSqlCompletionItems(proj, sqlJoin, sqlJoin.length);
  assert.ok(
    joinItems.some(
      (i) =>
        i.kind === 'snippet' &&
        i.insertText.includes('branches ON employees.branch_id = branches.id'),
    ),
  );

  // Views & functions from active DB appear in general completion
  const generalItems = getSqlCompletionItems(proj, 'SELECT ', 'SELECT '.length);
  assert.ok(generalItems.some((i) => i.label === 'v_active_employees' && i.kind === 'view'));
  assert.ok(generalItems.some((i) => i.label === 'fn_calc_overtime()' && i.kind === 'function'));
});

test('NoSQL autocomplete adapts to MongoDB collections/fields and Redis commands', () => {
  const mongoProj = makeNoSqlProject('mongodb');
  const query = '{"collection": "orders", "filter": { "';
  const mongoItems = getNoSqlCompletionItems(mongoProj, query, query.length);
  assert.ok(mongoItems.some((i) => i.label === '"totalAmount"' && i.kind === 'field'));
  assert.ok(mongoItems.some((i) => i.label === '"customer.city"' && i.kind === 'field'));
  assert.ok(mongoItems.some((i) => i.label === '$gt' && i.kind === 'operator'));

  // Inside `"collection": "` suggests collection names directly
  const colQuery = '{"collection": "';
  const colItems = getNoSqlCompletionItems(mongoProj, colQuery, colQuery.length);
  assert.ok(colItems.some((i) => i.label === 'orders' && i.kind === 'collection'));
  assert.ok(colItems.some((i) => i.label === 'sessions' && i.kind === 'collection'));

  const redisProj = makeNoSqlProject('redis');
  const redisQuery = '{"command": "';
  const redisItems = getNoSqlCompletionItems(redisProj, redisQuery, redisQuery.length);
  assert.ok(redisItems.some((i) => i.label === 'HGETALL'));
  assert.ok(redisItems.some((i) => i.label === 'SCAN'));
});

test('analyzeQueryDiagnostics, hover docs, formatter, and smart snippets work for SQL & NoSQL', () => {
  const pgProj = makeSqlProject('postgres');
  const badSql = 'DELETE FROM employess';
  const diags = analyzeQueryDiagnostics(pgProj, badSql);
  assert.ok(diags.some((d) => /employess/i.test(d.message) && /employees/i.test(d.message)));
  assert.ok(diags.some((d) => /WHERE/i.test(d.message)));

  const hover = getHoverDocumentation(pgProj, 'branch_id', 'SELECT e.branch_id FROM employees e');
  assert.ok(hover && hover.includes('employees.branch_id') && hover.includes('branches.id'));

  const formattedSql = formatDatabaseQuery(pgProj, 'select id, full_name from employees where id = 1 limit 10');
  assert.match(formattedSql, /^SELECT id, full_name\nFROM employees\nWHERE id = 1\nLIMIT 10$/);

  const snippets = getSmartDialectSnippets(pgProj);
  assert.ok(snippets.some((s) => s.id === 'pg-explain'));

  const mongoProj = makeNoSqlProject('mongodb');
  const badJsonDiags = analyzeQueryDiagnostics(mongoProj, '{"collection": "orders",');
  assert.equal(badJsonDiags[0]?.severity, 'error');
});
