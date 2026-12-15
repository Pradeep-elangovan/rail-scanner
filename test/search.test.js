'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const mock = require('../lib/providers/mock');
const { memoryCache } = require('../lib/cache');
const { runSearch, matchDestinations } = require('../lib/search');
const { parseSearch, dateRange } = require('../lib/validate');

const baseOpts = () => ({
  provider: mock,
  cache: memoryCache(),
  mode: 'train',
  q: '12301',
  from: '',
  classes: ['3A', '2A'],
  quota: 'GN',
  dates: ['2026-12-20', '2026-12-21'],
});

test('train search covers every downstream stop x class x date', async () => {
  const results = [];
  let meta;
  const out = await runSearch(baseOpts(), { onMeta: (m) => (meta = m), onResult: (r) => results.push(r) });
  // 12301 has 6 stops after HWH; 2 classes; 2 dates
  assert.equal(meta.totalJobs, 6 * 2 * 2);
  assert.equal(results.length, 24);
  assert.equal(out.done, 24);
  assert.ok(results.every((r) => ['AVL', 'RAC', 'WL', 'REGRET'].includes(r.status)));
});

test('a from-station limits destinations to later stops', async () => {
  let meta;
  await runSearch({ ...baseOpts(), from: 'GAYA' }, { onMeta: (m) => (meta = m) });
  assert.deepEqual(meta.trains[0].destinations.map((d) => d.code), ['DDU', 'PRYJ', 'CNB', 'NDLS']);
  assert.equal(meta.trains[0].destinations[0].km, 141);
});

test('station mode finds trains leaving that station', async () => {
  let meta;
  await runSearch({ ...baseOpts(), mode: 'station', q: 'GAYA' }, { onMeta: (m) => (meta = m) });
  assert.deepEqual(meta.trains.map((t) => t.number), ['12301']);
});

test('classes a train lacks are skipped, and a total mismatch gives a helpful error', async () => {
  const out = await runSearch({ ...baseOpts(), q: '12002', classes: ['SL'] });
  assert.match(out.error, /none of the classes/);
});

test('unknown train returns an error', async () => {
  const out = await runSearch({ ...baseOpts(), q: '99999' });
  assert.match(out.error, /No train found/);
});

test('oversized searches are refused before any availability call', async () => {
  let calls = 0;
  const provider = { ...mock, getAvailability: async (a) => (calls++, mock.getAvailability(a)) };
  const out = await runSearch({ ...baseOpts(), provider, maxCalls: 5 });
  assert.match(out.error, /limit 5/);
  assert.equal(calls, 0);
});

test('results are cached, so a repeat search makes no provider calls', async () => {
  let calls = 0;
  const provider = { ...mock, getAvailability: async (a) => (calls++, mock.getAvailability(a)) };
  const opts = { ...baseOpts(), provider };
  await runSearch(opts);
  const first = calls;
  await runSearch(opts);
  assert.equal(first, 24);
  assert.equal(calls, first);
});

test('provider errors become ERROR results instead of failing the search', async () => {
  const provider = { ...mock, getAvailability: async () => { throw new Error('boom'); } };
  const results = [];
  const out = await runSearch({ ...baseOpts(), provider }, { onResult: (r) => results.push(r) });
  assert.equal(out.done, 24);
  assert.ok(results.every((r) => r.status === 'ERROR'));
});

test('mock availability is stable for identical inputs', async () => {
  const args = { train: '12301', from: 'HWH', to: 'NDLS', date: '2026-12-20', cls: '3A', quota: 'GN' };
  assert.deepEqual(await mock.getAvailability(args), await mock.getAvailability(args));
});

test('validation: dates and params', () => {
  assert.ok(dateRange('2026-12-20', '2026-12-26').dates.length === 7);
  assert.ok(dateRange('2026-12-20', '2027-01-20').error);
  assert.ok(dateRange('2026-02-30', '2026-03-02').error);
  assert.ok(dateRange('2026-12-20', '2026-12-19').error);
  const good = parseSearch(new URLSearchParams('q=12301&classes=3A,2A&start=2026-12-20&end=2026-12-21'));
  assert.equal(good.value.quota, 'GN');
  assert.ok(parseSearch(new URLSearchParams('q=<script>&classes=3A&start=2026-12-20&end=2026-12-21')).error);
  assert.ok(parseSearch(new URLSearchParams('q=12301&classes=ZZ&start=2026-12-20&end=2026-12-21')).error);
});

test('HTTP: /api/search streams meta, results and done; static files are served', async () => {
  const server = require('../server');
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const get = (p) =>
    new Promise((resolve, reject) => {
      http.get({ port, path: p, agent: false }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body, type: res.headers['content-type'] }));
      }).on('error', reject);
    });

  try {
    const s = await get('/api/search?q=12301&classes=3A&start=2026-12-20&end=2026-12-21');
    const lines = s.body.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(s.status, 200);
    assert.equal(lines[0].type, 'meta');
    assert.equal(lines.filter((l) => l.type === 'result').length, 12);
    assert.equal(lines[lines.length - 1].type, 'done');

    const bad = await get('/api/search?q=12301&classes=3A&start=2026-12-20&end=2027-03-01');
    assert.equal(bad.status, 400);

    assert.equal((await get('/')).status, 200);
    assert.equal((await get('/app.js')).status, 200);
    // Files outside public/ must never be served, however the path is written.
    for (const p of ['/../package.json', '/%2e%2e/package.json', '/package.json', '/lib/search.js']) {
      const r = await get(p);
      assert.ok(r.status === 404 || r.status === 403, `${p} returned ${r.status}`);
      assert.ok(!r.body.includes('"name": "rail-scanner"'), `${p} leaked a file`);
    }
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('destination by station code checks only that stop', async () => {
  let meta;
  await runSearch({ ...baseOpts(), to: 'gaya' }, { onMeta: (m) => (meta = m) });
  assert.deepEqual(meta.trains[0].destinations.map((d) => d.code), ['GAYA']);
  assert.equal(meta.totalJobs, 1 * 2 * 2); // 1 stop x 2 classes x 2 dates
});

test('destination by station name matches part of the name, case-insensitively', async () => {
  let meta;
  await runSearch({ ...baseOpts(), to: 'prayag' }, { onMeta: (m) => (meta = m) });
  assert.deepEqual(meta.trains[0].destinations.map((d) => d.code), ['PRYJ']);
  await runSearch({ ...baseOpts(), to: 'jn' }, { onMeta: (m) => (meta = m) }); // several names contain "Jn"
  assert.ok(meta.trains[0].destinations.length > 1);
});

test('empty destination means everywhere, and a code beats a name match', async () => {
  let meta;
  await runSearch({ ...baseOpts(), to: '' }, { onMeta: (m) => (meta = m) });
  assert.equal(meta.trains[0].destinations.length, 6);
  const stops = [{ code: 'NZM', name: 'Hazrat Nizamuddin' }, { code: 'NDLS', name: 'New Delhi' }, { code: 'DLI', name: 'Old Delhi' }];
  assert.deepEqual(matchDestinations(stops, 'ndls').map((s) => s.code), ['NDLS']);
  assert.deepEqual(matchDestinations(stops, 'delhi').map((s) => s.code), ['NDLS', 'DLI']);
});

test('a destination the train does not reach (or has already passed) gives a clear message', async () => {
  const off = await runSearch({ ...baseOpts(), to: 'Mumbai' });
  assert.match(off.error, /no stop matching "Mumbai" after HWH/);
  const passed = await runSearch({ ...baseOpts(), from: 'GAYA', to: 'dhanbad' }); // Dhanbad is before Gaya
  assert.match(passed.error, /no stop matching "dhanbad" after GAYA/);
});

test('destination works together with a From station', async () => {
  let meta;
  await runSearch({ ...baseOpts(), from: 'DHN', to: 'NDLS' }, { onMeta: (m) => (meta = m) });
  assert.deepEqual(meta.trains[0].destinations.map((d) => d.code), ['NDLS']);
  assert.equal(meta.trains[0].destinations[0].km, 1451 - 259);
});

test('validation: destination accepts a code, a name, or "everywhere"', () => {
  const base = 'q=12301&classes=3A&start=2026-12-20&end=2026-12-21';
  assert.equal(parseSearch(new URLSearchParams(`${base}&to=Gaya%20Jn`)).value.to, 'Gaya Jn');
  assert.equal(parseSearch(new URLSearchParams(`${base}&to=Everywhere`)).value.to, '');
  assert.equal(parseSearch(new URLSearchParams(`${base}&to=anywhere`)).value.to, '');
  assert.equal(parseSearch(new URLSearchParams(base)).value.to, '');
  assert.ok(parseSearch(new URLSearchParams(`${base}&to=%3Cscript%3E`)).error);
  assert.ok(parseSearch(new URLSearchParams(`${base}&to=${'x'.repeat(41)}`)).error);
});

test('HTTP: /api/search?route=1 lists a train\'s stops and rejects bad input', async () => {
  const server = require('../server');
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const get = (p) =>
    new Promise((resolve, reject) => {
      http.get({ port, path: p, agent: false }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
      }).on('error', reject);
    });
  try {
    const ok = await get('/api/search?route=1&q=12301');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.train.stations.length, 7);
    assert.equal(ok.body.train.stations[0].code, 'HWH');
    assert.equal((await get('/api/search?route=1&q=99999')).status, 404);
    assert.equal((await get('/api/search?route=1&q=%3Cscript%3E')).status, 400);
    assert.equal((await get('/api/search?route=1&q=')).status, 400);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
