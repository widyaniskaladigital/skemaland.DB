import test from 'node:test';
import assert from 'node:assert/strict';
import type { SqlTable } from '../types/db';
import { buildSqlFromBuilder, executeSqlQuery } from './sqlEngine';

const sampleTables: SqlTable[] = [
  {
    name: 'customers',
    columns: [
      { name: 'id', type: 'INTEGER', primaryKey: true },
      { name: 'full_name', type: 'VARCHAR(120)' },
      { name: 'city', type: 'VARCHAR(60)' },
    ],
    rows: [
      { id: 1, full_name: 'Nadia Kusuma', city: 'Jakarta' },
      { id: 2, full_name: 'Raka Pratama', city: 'Bandung' },
      { id: 3, full_name: 'Siti Aminah', city: 'Surabaya' },
      { id: 4, full_name: 'Larasati Dewi', city: 'Jakarta' },
    ],
  },
  {
    name: 'products',
    columns: [
      { name: 'id', type: 'INTEGER', primaryKey: true },
      { name: 'product_name', type: 'VARCHAR(140)' },
      { name: 'price', type: 'DECIMAL(12,2)' },
    ],
    rows: [
      { id: 101, product_name: 'Monitor 4K 27 Inci', price: 4850000 },
      { id: 102, product_name: 'Keyboard Mekanikal 75%', price: 1250000 },
      { id: 103, product_name: 'Mouse Ergonomis Nirkabel', price: 790000 },
      { id: 104, product_name: 'Headphone Studio ANC', price: 2350000 },
    ],
  },
  {
    name: 'orders',
    columns: [
      { name: 'id', type: 'INTEGER', primaryKey: true },
      { name: 'customer_id', type: 'INTEGER', references: { table: 'customers', column: 'id' } },
      { name: 'total_amount', type: 'DECIMAL(14,2)' },
    ],
    rows: [
      { id: 5001, customer_id: 1, total_amount: 6100000 },
      { id: 5002, customer_id: 2, total_amount: 2040000 },
      { id: 5003, customer_id: 3, total_amount: 7200000 },
      { id: 5004, customer_id: 1, total_amount: 2350000 },
      { id: 5005, customer_id: 4, total_amount: 5810000 },
    ],
  },
];

test('SELECT with JOIN, GROUP BY, and ORDER BY calculates aggregates accurately', () => {
  const { result } = executeSqlQuery(
    `SELECT customers.city, COUNT(orders.id) AS total_pesanan, SUM(orders.total_amount) AS total_belanja
     FROM orders
     JOIN customers ON orders.customer_id = customers.id
     GROUP BY customers.city
     ORDER BY total_belanja DESC;`,
    sampleTables,
  );

  assert.equal(result.error, undefined);
  assert.deepEqual(result.columns, ['city', 'total_pesanan', 'total_belanja']);
  assert.equal(result.rows[0].city, 'Jakarta');
  assert.equal(result.rows[0].total_pesanan, 3);
  assert.equal(result.rows[0].total_belanja, 14260000);
});

test('SELECT with WHERE LIKE and numeric comparison filters rows', () => {
  const { result } = executeSqlQuery(
    "SELECT product_name, price FROM products WHERE price >= 1000000 AND product_name LIKE '%Monitor%';",
    sampleTables,
  );
  assert.equal(result.error, undefined);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].product_name, 'Monitor 4K 27 Inci');
});

test('CREATE TABLE and INSERT INTO mutate cloned table list without corrupting seed', () => {
  const created = executeSqlQuery(
    'CREATE TABLE audit_logs (id INTEGER PRIMARY KEY, action TEXT, score REAL);',
    sampleTables,
  );
  assert.equal(created.result.error, undefined);
  assert.ok(created.updatedTables);
  assert.equal(created.updatedTables.length, sampleTables.length + 1);

  const inserted = executeSqlQuery(
    "INSERT INTO audit_logs (id, action, score) VALUES (1, 'login', 9.5);",
    created.updatedTables,
  );
  assert.equal(inserted.result.error, undefined);
  assert.equal(inserted.result.affectedRows, 1);
  const logTable = inserted.updatedTables?.find((t) => t.name === 'audit_logs');
  assert.equal(logTable?.rows.length, 1);
  assert.equal(logTable?.rows[0].action, 'login');
});

test('buildSqlFromBuilder produces valid executable SQL', () => {
  const sql = buildSqlFromBuilder({
    table: 'products',
    columns: ['product_name', 'price'],
    joinTable: '',
    joinLocalCol: '',
    joinForeignCol: '',
    joinType: 'INNER',
    filters: [{ id: 'f1', column: 'price', operator: '>', value: '1000000' }],
    groupBy: '',
    aggregateFunc: '',
    aggregateCol: '',
    orderBy: 'price',
    orderDir: 'DESC',
    limit: 5,
  });

  const { result } = executeSqlQuery(sql, sampleTables);
  assert.equal(result.error, undefined);
  assert.equal(result.rows.length, 3);
  assert.equal(result.rows[0].product_name, 'Monitor 4K 27 Inci');
});

test('CREATE VIEW, CREATE PROCEDURE, CALL, and DROP VIEW work in local SQL engine', () => {
  const createdView = executeSqlQuery(
    'CREATE OR REPLACE VIEW v_jakarta_customers AS SELECT id, full_name FROM customers WHERE city = \'Jakarta\';',
    sampleTables,
  );
  assert.equal(createdView.result.error, undefined);
  assert.ok(createdView.updatedScripts?.some((s) => s.kind === 'view' && s.name === 'v_jakarta_customers'));

  const queriedView = executeSqlQuery(
    'SELECT * FROM v_jakarta_customers;',
    sampleTables,
    createdView.updatedScripts,
  );
  assert.equal(queriedView.result.error, undefined);
  assert.equal(queriedView.result.rows.length, 2);

  const createdProc = executeSqlQuery(
    'CREATE PROCEDURE sp_top_products() BEGIN SELECT product_name, price FROM products ORDER BY price DESC LIMIT 2; END;',
    sampleTables,
    createdView.updatedScripts,
  );
  assert.ok(createdProc.updatedScripts?.some((s) => s.kind === 'procedure' && s.name === 'sp_top_products'));

  const called = executeSqlQuery(
    'CALL sp_top_products();',
    sampleTables,
    createdProc.updatedScripts,
  );
  assert.equal(called.result.error, undefined);
  assert.equal(called.result.rows.length, 2);
  assert.equal(called.result.rows[0].product_name, 'Monitor 4K 27 Inci');

  const droppedView = executeSqlQuery(
    'DROP VIEW v_jakarta_customers;',
    sampleTables,
    createdProc.updatedScripts,
  );
  assert.equal(droppedView.updatedScripts?.some((s) => s.name === 'v_jakarta_customers'), false);
});

