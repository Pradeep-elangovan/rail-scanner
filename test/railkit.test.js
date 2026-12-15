'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createRailkit, mapEntry, parseRailDate } = require('../lib/providers/railkit');
const { memoryCache } = require('../lib/cache');
const { runSearch } = require('../lib/search');

// Builds a fake fetch that answers by URL path and records every call.
function fakeFetch(handlers) {
  const calls = [];
  const fn = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname + u.search, headers: init.headers });
    for (const [prefix, reply] of handlers) {
      if (u.pathname.startsWith(prefix)) {
        const r = typeof reply === 'function' ? reply(u) : reply;
        return { ok: r.status === undefined || r.status < 400, status: r.status || 200, json: async () => r.body };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  fn.calls = calls;
  return fn;
}

const kit = (handlers, extra = {}) => {
  const f = fakeFetch(handlers);
  return { rk: createRailkit({ fetch: f, apiKey: 'test-key', base: 'https://api.example.test', ...extra }), calls: f.calls };
};

const INFO = {
  success: true,
  data: {
    trainInfo: { train_no: '12301', train_name: 'HOWRAH RAJDHANI', classes: '1A, 2A, 3A' },
    route: [
      { stnCode: 'HWH', stnName: 'Howrah', distance: '0' },
      { stnCode: 'DHN', stnName: 'Dhanbad', distance: '259' },
      { stnCode: 'NDLS', stnName: 'New Delhi', distance: '1451' },
    ],
  },
};

test('status mapping handles the documented sample and common variants', () => {
  assert.deepEqual(mapEntry({ availabilityText: 'WL 23', rawStatus: 'RLWL31/WL23', status: 'WAITLIST' }, 1670),
    { status: 'WL', count: 23, fare: 1670 });
  assert.equal(mapEntry({ availabilityText: 'AVAILABLE-0012' }, null).count, 12);
  assert.equal(mapEntry({ availabilityText: 'AVAILABLE-0012' }, null).status, 'AVL');
  assert.deepEqual(
    { s: mapEntry({ availabilityText: 'RAC 5' }, null).status, c: mapEntry({ availabilityText: 'RAC 5' }, null).count },
    { s: 'RAC', c: 5 });
  assert.equal(mapEntry({ availabilityText: 'REGRET' }, null).status, 'REGRET');
  assert.equal(mapEntry({ availabilityText: 'CHARTING DONE' }, null).status, 'NA'); // unknown wording is not guessed
  assert.equal(mapEntry({ availabilityText: 'WL 4', predictionPercentage: 62 }, null).chance, 62);
});

test('dates: RailKit sends unpadded D-M-YYYY, which becomes ISO', () => {
  assert.equal(parseRailDate('1-9-2026'), '2026-09-01');
  assert.equal(parseRailDate('20-12-2026'), '2026-12-20');
  assert.equal(parseRailDate('nonsense'), null);
});

test('getTrain by number sends the API key and parses route and classes', async () => {
  const { rk, calls } = kit([['/api/v1/trains/12301/info', { body: INFO }]]);
  const t = await rk.getTrain('12301');
  assert.equal(calls[0].headers['x-api-key'], 'test-key');
  assert.deepEqual(t.classes, ['1A', '2A', '3A']);
  assert.deepEqual(t.stations[1], { code: 'DHN', name: 'Dhanbad', km: 259 });
});

test('getTrain by name searches, then loads the first match', async () => {
  const { rk, calls } = kit([
    ['/api/v1/trains/search', { body: { success: true, data: { trains: [{ trainNo: '12301', trainName: 'HOWRAH RAJDHANI' }] } } }],
    ['/api/v1/trains/12301/info', { body: INFO }],
  ]);
  const t = await rk.getTrain('howrah rajdhani');
  assert.equal(t.number, '12301');
  assert.match(calls[0].path, /search\?name=howrah%20rajdhani/);
});

test('trainsAtStation drops trains that end at the station', async () => {
  const { rk } = kit([['/api/v1/stations/DHN/timetable', { body: { success: true, data: { trains: [
    { trainNo: '1', trainName: 'A', destination: 'NDLS' },
    { trainNo: '2', trainName: 'B', destination: 'DHN' },
  ] } } }]]);
  assert.deepEqual(await rk.trainsAtStation('dhn'), [{ number: '1', name: 'A' }]);
});

test('getAvailabilityRange builds the documented URL and maps every date returned', async () => {
  const { rk, calls } = kit([['/api/v1/seats/', { body: { success: true, data: {
    fare: { totalFare: 1670 },
    availability: [
      { date: '20-12-2026', availabilityText: 'AVAILABLE-0010' },
      { date: '21-12-2026', availabilityText: 'WL 23', rawStatus: 'RLWL31/WL23', predictionPercentage: 40 },
    ],
  } } }]]);
  const map = await rk.getAvailabilityRange({ train: '12301', from: 'HWH', to: 'NDLS', date: '2026-12-20', cls: '3A', quota: 'GN' });
  assert.equal(calls[0].path, '/api/v1/seats/12301/HWH/NDLS/20-12-2026/3A/GN');
  assert.equal(map.get('2026-12-20').status, 'AVL');
  assert.equal(map.get('2026-12-21').count, 23);
  assert.equal(map.get('2026-12-21').fare, 1670);
});

test('429 and 403 are fatal so a search stops instead of burning quota', async () => {
  for (const status of [429, 403, 401]) {
    const { rk } = kit([['/api/v1/', { status, body: {} }]]);
    await assert.rejects(() => rk.getAvailability({ train: '1', from: 'A', to: 'B', date: '2026-12-20', cls: '3A', quota: 'GN' }),
      (e) => e.fatal === true && !/test-key/.test(e.message));
  }
});

test('refusals show the HTTP status and RailKit\'s own message, never the key', async () => {
  const { rk } = kit([['/api/v1/', { status: 403, body: { success: false, message: 'Plan does not include API access' } }]]);
  await assert.rejects(
    () => rk.getTrain('12301'),
    (e) => e.fatal && /HTTP 403/.test(e.message) && /Plan does not include API access/.test(e.message) && !/test-key/.test(e.message)
  );
});

test('a key pasted with spaces, newlines or quotes is cleaned before use', async () => {
  const { rk, calls } = kit([['/api/v1/trains/12301/info', { body: INFO }]], { apiKey: '  "abc123"\n' });
  await rk.getTrain('12301');
  assert.equal(calls[0].headers['x-api-key'], 'abc123');
});

test('missing API key is a fatal, clear error', async () => {
  const rk = createRailkit({ fetch: async () => { throw new Error('should not be called'); }, apiKey: '' });
  const saved = process.env.RAILKIT_API_KEY;
  delete process.env.RAILKIT_API_KEY;
  try {
    await assert.rejects(() => rk.getTrain('12301'), (e) => e.fatal && /RAILKIT_API_KEY/.test(e.message));
  } finally {
    if (saved !== undefined) process.env.RAILKIT_API_KEY = saved;
  }
});

test('search uses ONE call per destination and class when a call covers several dates', async () => {
  const dates = ['2026-12-20', '2026-12-21', '2026-12-22'];
  const seats = () => ({ body: { success: true, data: { fare: { totalFare: 500 }, availability: [
    { date: '20-12-2026', availabilityText: 'AVAILABLE-0001' },
    { date: '21-12-2026', availabilityText: 'WL 2' },
    { date: '22-12-2026', availabilityText: 'REGRET' },
  ] } } });
  const f = fakeFetch([['/api/v1/trains/12301/info', { body: INFO }], ['/api/v1/seats/', seats]]);
  const rk = createRailkit({ fetch: f, apiKey: 'k', base: 'https://api.example.test' });
  const cache = memoryCache();
  const search = (onResult) =>
    runSearch({ provider: rk, cache, mode: 'train', q: '12301', from: '', classes: ['3A', '2A'], quota: 'GN', dates }, { onResult });
  const seatCalls = () => f.calls.filter((c) => c.path.startsWith('/api/v1/seats/')).length;

  const results = [];
  const out = await search((r) => results.push(r));
  assert.equal(seatCalls(), 2 * 2); // 2 destinations x 2 classes, not x 3 dates
  assert.equal(results.length, 12);
  assert.equal(out.done, 12);
  assert.equal(results.find((r) => r.date === '2026-12-22').status, 'REGRET');

  // the same search again is served from the cache: no new seat calls
  const again = [];
  await search((r) => again.push(r));
  assert.equal(seatCalls(), 2 * 2);
  assert.equal(again.length, 12);
});

test('dates the first answer did not cover are fetched with a follow-up call, then given up on', async () => {
  const dates = ['2026-12-20', '2026-12-30'];
  const f = fakeFetch([
    ['/api/v1/trains/12301/info', { body: INFO }],
    ['/api/v1/seats/', (u) => ({ body: { success: true, data: { availability: [
      u.pathname.includes('/20-12-2026/') ? { date: '20-12-2026', availabilityText: 'AVAILABLE-0003' }
        : { date: '20-12-2026', availabilityText: 'AVAILABLE-0003' }, // never returns the 30th
    ] } } })],
  ]);
  const rk = createRailkit({ fetch: f, apiKey: 'k', base: 'https://api.example.test' });
  const results = [];
  await runSearch({ provider: rk, cache: memoryCache(), mode: 'train', q: '12301', from: '', classes: ['3A'], quota: 'GN', dates },
    { onResult: (r) => results.push(r) });
  const thirty = results.filter((r) => r.date === '2026-12-30');
  assert.ok(thirty.length && thirty.every((r) => r.status === 'NA')); // honest N/A, not invented
  const perPair = f.calls.filter((c) => c.path.includes('/seats/12301/HWH/DHN/')).length;
  assert.equal(perPair, 2); // first call + one follow-up, no endless retries
});

test('a fatal error mid-search stops further calls and is reported', async () => {
  let seatCalls = 0;
  const f = fakeFetch([
    ['/api/v1/trains/12301/info', { body: INFO }],
    ['/api/v1/seats/', () => { seatCalls++; return { status: 429, body: {} }; }],
  ]);
  const rk = createRailkit({ fetch: f, apiKey: 'k', base: 'https://api.example.test' });
  const out = await runSearch(
    { provider: rk, cache: memoryCache(), mode: 'train', q: '12301', from: '', classes: ['3A', '2A', '1A'], quota: 'GN',
      dates: ['2026-12-20'], concurrency: 1 });
  assert.match(out.error, /limit reached/);
  assert.equal(seatCalls, 1); // stopped after the first 429
});

test('unknown classes from the provider fall back to the ones the user picked', async () => {
  const noClasses = { success: true, data: { ...INFO.data, trainInfo: { train_no: '12301', train_name: 'X' } } };
  const f = fakeFetch([
    ['/api/v1/trains/12301/info', { body: noClasses }],
    ['/api/v1/seats/', { body: { success: true, data: { availability: [{ date: '20-12-2026', availabilityText: 'AVL 1' }] } } }],
  ]);
  const rk = createRailkit({ fetch: f, apiKey: 'k', base: 'https://api.example.test' });
  let meta;
  await runSearch({ provider: rk, cache: memoryCache(), mode: 'train', q: '12301', from: '', classes: ['SL'], quota: 'GN', dates: ['2026-12-20'] },
    { onMeta: (m) => (meta = m) });
  assert.deepEqual(meta.trains[0].classes, ['SL']);
});
