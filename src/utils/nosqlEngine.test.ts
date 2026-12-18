import test from 'node:test';
import assert from 'node:assert/strict';
import type { NoSqlCollection } from '../types/db';
import { buildNoSqlFromBuilder, executeNoSqlQuery } from './nosqlEngine';

const collections: NoSqlCollection[] = [
  {
    name: 'sessions',
    documents: [
      { _id: 'ses_901', userId: 'usr_01', device: { os: 'macOS' }, duration_sec: 1420 },
      { _id: 'ses_903', userId: 'usr_03', device: { os: 'Android' }, duration_sec: 540 },
    ],
  },
  {
    name: 'events',
    documents: [
      { _id: 'evt_01', status: 'ok', event_type: 'query_run', latency_ms: 42 },
      { _id: 'evt_02', status: 'ok', event_type: 'schema_export', latency_ms: 85 },
      { _id: 'evt_03', status: 'error', event_type: 'query_run', latency_ms: 310 },
      { _id: 'evt_04', status: 'ok', event_type: 'chart_render', latency_ms: 64 },
      { _id: 'evt_05', status: 'ok', event_type: 'ai_assist', latency_ms: 490 },
    ],
  },
];

test('executeNoSqlQuery filters with nested dot notation and $gt operator', () => {
  const q = JSON.stringify({
    collection: 'events',
    filter: { status: 'ok', latency_ms: { $gt: 60 } },
    sort: { latency_ms: -1 },
  });
  const res = executeNoSqlQuery(q, collections);
  assert.equal(res.error, undefined);
  assert.equal(res.rows.length, 3);
  assert.equal(res.rows[0].event_type, 'ai_assist');
  assert.equal(res.rows[0].latency_ms, 490);
});

test('executeNoSqlQuery supports nested field filtering and projection', () => {
  const q = JSON.stringify({
    collection: 'sessions',
    filter: { 'device.os': 'Android' },
    projection: { userId: 1, duration_sec: 1 },
  });
  const res = executeNoSqlQuery(q, collections);
  assert.equal(res.error, undefined);
  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0].userId, 'usr_03');
  assert.equal(res.rows[0].duration_sec, 540);
});

test('buildNoSqlFromBuilder builds valid filter JSON', () => {
  const raw = buildNoSqlFromBuilder({
    collection: 'events',
    filters: [{ id: '1', field: 'status', operator: '$eq', value: 'error' }],
    projection: [],
    sortField: 'latency_ms',
    sortDir: -1,
    limit: 10,
  });
  const res = executeNoSqlQuery(raw, collections);
  assert.equal(res.error, undefined);
  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0]._id, 'evt_03');
});

test('executeNoSqlQuery runs aggregation pipelines ($match, $group, $sort) and viewOn pipelines', () => {
  const aggQuery = JSON.stringify({
    collection: 'events',
    pipeline: [
      { $match: { status: 'ok' } },
      { $group: { _id: '$event_type', count: { $sum: 1 }, avgLatency: { $avg: '$latency_ms' } } },
      { $sort: { avgLatency: -1 } },
    ],
  });
  const res = executeNoSqlQuery(aggQuery, collections);
  assert.equal(res.error, undefined);
  assert.equal(res.queryType, 'nosql_aggregate');
  assert.equal(res.rows.length, 4);
  assert.equal(res.rows[0]._id, 'ai_assist');

  const viewQuery = JSON.stringify({
    viewOn: 'events',
    pipeline: [{ $match: { status: 'error' } }, { $limit: 5 }],
  });
  const viewRes = executeNoSqlQuery(viewQuery, collections);
  assert.equal(viewRes.error, undefined);
  assert.equal(viewRes.rows.length, 1);
  assert.equal(viewRes.rows[0]._id, 'evt_03');
});

