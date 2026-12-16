'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createIrctcdev, parseTrain } = require('../lib/providers/irctcdev');
const { createHybrid } = require('../lib/providers/hybrid');
const { createRailkitSdk } = require('../lib/providers/railkit-sdk');
const { memoryCache } = require('../lib/cache');
const { runSearch } = require('../lib/search');

const TRAIN = {
  success: true,
  data: {
    trainNo: '12301',
    trainName: 'HOWRAH RAJDHANI',
    totalDistance: 1451,
    stations: [
      // deliberately out of order: seq decides the order
      { seq: 3, code: 'NDLS', name: 'NEW DELHI', distanceKm: 1451 },
      { seq: 1, code: 'HWH', name: 'HOWRAH JN', distanceKm: 0 },
      { seq: 2, code: 'DHN', name: 'DHANBAD JN', distanceKm: 259 },
    ],
  },
};

function fakeFetch(handlers) {
  const calls = [];
  const fn = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname + u.search, host: u.host, headers: init.headers });
    for (const [prefix, reply] of handlers) {
      if (u.pathname.startsWith(prefix)) {
        const r = typeof reply === 'function' ? reply(u) : reply;
        return { ok: (r.status || 200) < 400, status: r.status || 200, json: async () => r.body };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  fn.calls = calls;
  return fn;
}

const make = (handlers, extra = {}) => {
  const f = fakeFetch(handlers);
  return { p: createIrctcdev({ fetch: f, apiKey: 'dev-key', ...extra }), calls: f.calls };
};

test('irctc.dev: a train number loads its stops in order, with distances, and unknown classes', async () => {
  const { p, calls } = make([['/api/v1/trains/12301', { body: TRAIN }]]);
  const t = await p.getTrain('12301');
  assert.equal(calls[0].host, 'api.irctc.dev');
  assert.equal(calls[0].headers['x-api-key'], 'dev-key');
  assert.deepEqual(t.stations.map((s) => s.code), ['HWH', 'DHN', 'NDLS']);
  assert.equal(t.stations[1].km, 259);
  assert.equal(t.name, 'HOWRAH RAJDHANI');
  assert.equal(t.classes, null); // irctc.dev documents no class list
});

test('irctc.dev: a classes array is used if one is present', () => {
  assert.deepEqual(parseTrain({ ...TRAIN.data, classes: ['3a', '2A', '3A'] }, '12301').classes, ['3A', '2A']);
  assert.equal(parseTrain({ ...TRAIN.data, classes: [] }, '12301').classes, null);
  assert.equal(parseTrain({ trainNo: '1', stations: [] }, '1'), null);
});

test('irctc.dev: a name search finds the train, then loads its stops', async () => {
  const { p, calls } = make([
    ['/api/v1/trains/search/name', { body: { success: true, data: [{ trainNo: '12301', trainName: 'HOWRAH RAJDHANI' }], total: 1 } }],
    ['/api/v1/trains/12301', { body: TRAIN }],
  ]);
  const t = await p.getTrain('howrah rajdhani');
  assert.equal(t.number, '12301');
  assert.match(calls[0].path, /search\/name\?name=howrah%20rajdhani/);
});

test('irctc.dev: unknown trains give null; short numbers and odd text never reach the network', async () => {
  const { p, calls } = make([['/api/v1/trains/', { status: 404, body: {} }]]);
  assert.equal(await p.getTrain('99999'), null);
  await assert.rejects(() => p.getTrain('123'), /5-digit/);
  assert.equal(await p.getTrain('<script>'), null);
  assert.equal(calls.length, 1);
  const named = make([['/api/v1/trains/search/name', { body: { success: true, data: [], total: 0 } }]]);
  assert.equal(await named.p.getTrain('nonexistent'), null);
});

test('irctc.dev: 401, 403 and 429 are fatal, show its message, and never the key', async () => {
  for (const status of [401, 403, 429]) {
    const { p } = make([['/api/v1/', { status, body: { success: false, error: 'Invalid API key or unauthorized request' } }]]);
    await assert.rejects(
      () => p.getTrain('12301'),
      (e) => e.fatal === true && new RegExp(`HTTP ${status}`).test(e.message) && /irctc\.dev/.test(e.message) && !/dev-key/.test(e.message)
    );
  }
});

test('irctc.dev: missing key is a clear fatal error, and a pasted key is cleaned', async () => {
  const saved = process.env.IRCTCDEV_API_KEY;
  delete process.env.IRCTCDEV_API_KEY;
  try {
    await assert.rejects(() => createIrctcdev({ fetch: async () => { throw new Error('no'); }, apiKey: '' }).getTrain('12301'),
      (e) => e.fatal && /IRCTCDEV_API_KEY/.test(e.message));
  } finally {
    if (saved !== undefined) process.env.IRCTCDEV_API_KEY = saved;
  }
  const { p, calls } = make([['/api/v1/trains/12301', { body: TRAIN }]], { apiKey: '  "abc"\n' });
  await p.getTrain('12301');
  assert.equal(calls[0].headers['x-api-key'], 'abc');
});

test('hybrid: lookup goes to irctc.dev, availability and station lists go to RailKit', async () => {
  const f = fakeFetch([['/api/v1/trains/12301', { body: TRAIN }]]);
  const lookup = createIrctcdev({ fetch: f, apiKey: 'k' });
  const sdkCalls = [];
  const sdk = {
    configure() {},
    getAvailability: async (...a) => (sdkCalls.push(['getAvailability', ...a]), {
      success: true,
      data: { fare: { totalFare: 700 }, availability: [{ date: '20-12-2026', availabilityText: 'AVAILABLE-0003' }, { date: '21-12-2026', availabilityText: 'WL 5' }] },
    }),
    trainTimetableAtStation: async (c) => (sdkCalls.push(['trainTimetableAtStation', c]), {
      success: true, data: { trains: [{ trainNo: '12301', trainName: 'HOWRAH RAJDHANI', destination: 'NDLS' }] },
    }),
    getTrainInfo: async () => { throw new Error('RailKit must not be used for train lookup'); },
    trainsByName: async () => { throw new Error('RailKit must not be used for name search'); },
  };
  const availability = createRailkitSdk({ sdk });
  const hybrid = createHybrid(lookup, availability);
  assert.equal(hybrid.name, 'hybrid');

  const results = [];
  let meta;
  const out = await runSearch(
    { provider: hybrid, cache: memoryCache(), mode: 'train', q: '12301', from: '', to: 'ndls', classes: ['3A', '2A'], quota: 'GN', dates: ['2026-12-20', '2026-12-21'] },
    { onMeta: (m) => (meta = m), onResult: (r) => results.push(r) });

  assert.equal(out.done, 4);
  assert.equal(results.length, 4);
  // unknown classes: the person's picks are trusted, not dropped
  assert.deepEqual(meta.trains[0].classes, ['3A', '2A']);
  // 1 destination x 2 classes = 2 RailKit requests, and not one for the route
  assert.equal(sdkCalls.filter((c) => c[0] === 'getAvailability').length, 2);
  assert.equal(f.calls.length, 1); // one irctc.dev lookup

  // station search: list from RailKit, then each train's stops from irctc.dev (no extra RailKit call)
  let m2;
  await runSearch(
    { provider: hybrid, cache: memoryCache(), mode: 'station', q: 'DHN', classes: ['3A'], quota: 'GN', dates: ['2026-12-20'] },
    { onMeta: (m) => (m2 = m) });
  assert.equal(sdkCalls.filter((c) => c[0] === 'trainTimetableAtStation').length, 1);
  assert.deepEqual(m2.trains.map((t) => t.number), ['12301']);
  assert.equal(m2.trains[0].origin.code, 'DHN');
});

test('hybrid: a fatal irctc.dev error stops the search with its message', async () => {
  const f = fakeFetch([['/api/v1/', { status: 401, body: { success: false, error: 'Invalid API key or unauthorized request' } }]]);
  const hybrid = createHybrid(createIrctcdev({ fetch: f, apiKey: 'bad' }), createRailkitSdk({ sdk: { configure() {} } }));
  const out = await runSearch({ provider: hybrid, cache: memoryCache(), mode: 'train', q: '12301', from: '', classes: ['3A'], quota: 'GN', dates: ['2026-12-20'] });
  assert.match(out.error, /irctc\.dev refused the request \(HTTP 401\)/);
});

test('provider chosen from the environment includes hybrid', () => {
  const { execFileSync } = require('node:child_process');
  const pick = (env) =>
    execFileSync(process.execPath, ['-e', "console.log(require('./lib/providers').name)"], {
      cwd: require('node:path').join(__dirname, '..'),
      env: { PATH: process.env.PATH, ...env },
    }).toString().trim();
  assert.equal(pick({ RAILKIT_API_KEY: 'x', IRCTCDEV_API_KEY: 'y' }), 'hybrid');
  assert.equal(pick({ IRCTCDEV_API_KEY: 'y' }), 'mock'); // irctc.dev alone has no availability
  assert.equal(pick({ RAILKIT_API_KEY: 'x' }), 'railkit-sdk');
  assert.equal(pick({ RAILKIT_API_KEY: 'x', IRCTCDEV_API_KEY: 'y', PROVIDER: 'railkit-sdk' }), 'railkit-sdk');
});
