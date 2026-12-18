import assert from 'node:assert/strict';
import test from 'node:test';
import type { SchemaEntityNode, SchemaRelation } from '../types/db';
import { computeErdConnector, computeErdLayout, estimateErdCardHeight } from './erdLayout';

function makeNode(name: string, fieldCount: number): SchemaEntityNode {
  return {
    name,
    kind: 'sql',
    rowCount: 10,
    position: { x: 0, y: 0 },
    fields: Array.from({ length: fieldCount }, (_, i) => ({
      name: `col_${i}`,
      type: 'INTEGER',
    })),
  };
}

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

test('computeErdLayout layers parents left of children with zero card overlaps', () => {
  const nodes: SchemaEntityNode[] = [
    makeNode('order_items', 5),
    makeNode('orders', 6),
    makeNode('customers', 10),
    makeNode('products', 7),
    makeNode('categories', 4),
  ];

  const relations: SchemaRelation[] = [
    {
      id: 'r1',
      fromTable: 'orders',
      fromColumn: 'customer_id',
      toTable: 'customers',
      toColumn: 'id',
      cardinality: '1:N',
      kind: 'fk',
    },
    {
      id: 'r2',
      fromTable: 'products',
      fromColumn: 'category_id',
      toTable: 'categories',
      toColumn: 'id',
      cardinality: '1:N',
      kind: 'fk',
    },
    {
      id: 'r3',
      fromTable: 'order_items',
      fromColumn: 'order_id',
      toTable: 'orders',
      toColumn: 'id',
      cardinality: 'N:M',
      kind: 'fk',
    },
    {
      id: 'r4',
      fromTable: 'order_items',
      fromColumn: 'product_id',
      toTable: 'products',
      toColumn: 'id',
      cardinality: 'N:M',
      kind: 'fk',
    },
  ];

  const pos = computeErdLayout(nodes, relations);

  // Layer ordering: root parents (customers, categories) left of (orders, products) left of order_items
  assert.ok(pos.customers.x < pos.orders.x);
  assert.ok(pos.categories.x < pos.products.x);
  assert.ok(pos.orders.x < pos.order_items.x);

  // Verify zero pairwise rectangle overlaps even with tall 10-field card
  const rects = nodes.map((n) => ({
    name: n.name,
    x: pos[n.name].x,
    y: pos[n.name].y,
    w: 280,
    h: estimateErdCardHeight(n.fields.length),
  }));

  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      assert.equal(
        rectsOverlap(rects[i], rects[j]),
        false,
        `Cards ${rects[i].name} and ${rects[j].name} overlapped!`,
      );
    }
  }
});

test('computeErdLayout handles disconnected graphs and cyclic references safely', () => {
  const nodes = [makeNode('a', 3), makeNode('b', 4), makeNode('c', 5), makeNode('d', 3), makeNode('e', 6)];
  const cyclic: SchemaRelation[] = [
    { id: 'c1', fromTable: 'a', fromColumn: 'b_id', toTable: 'b', toColumn: 'id', cardinality: '1:N', kind: 'fk' },
    { id: 'c2', fromTable: 'b', fromColumn: 'a_id', toTable: 'a', toColumn: 'id', cardinality: '1:N', kind: 'fk' },
  ];

  const pos = computeErdLayout(nodes, cyclic);
  assert.equal(Object.keys(pos).length, 5);
  for (const n of nodes) {
    assert.ok(Number.isFinite(pos[n.name].x));
    assert.ok(Number.isFinite(pos[n.name].y));
  }
});

test('computeErdConnector routes same-column and self-reference connectors cleanly', () => {
  const sameCol = computeErdConnector({ x: 40, y: 40 }, { x: 40, y: 320 }, 1, 0, 0, false);
  assert.ok(sameCol.labelX > 320); // routed outside right edge

  const selfRef = computeErdConnector({ x: 40, y: 40 }, { x: 40, y: 40 }, 1, 0, 0, true);
  assert.ok(selfRef.path.startsWith('M 320'));
});
