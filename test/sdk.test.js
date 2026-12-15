'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createRailkitSdk, sdkError } = require('../lib/providers/railkit-sdk');
const { memoryCache } = require('../lib/cache');
const { runSearch } = require('../lib/search');

const ROUTE = {
  trainInfo: { train_no: '12301', train_name: 'HOWRAH RAJDHANI', classes: ['1A', '2A', '3A'] },
  route: [
    { stnCode: 'HWH', stnName: 'Howrah', distance: '0' },
    { stnCode: 'DHN', stnName: 'Dhanbad', distance: '259' },
    { stnCode: 'NDLS', stnName: 'New Delhi', distance: '1451' },
  ],
};

// A fake SDK that records calls and answers like RailKit's documented SDK.
function fakeSdk(overrides = {}) {
  const calls = [];
  const record = (name, impl) => async (...args) => {
    calls.push([name, ...args]);
    return impl(...args);
  };
  const sdk = {
    configure: (key) => calls.push(['configure', key]),
    getTrainInfo: record('getTrainInfo', () => ({ success: true, data: ROUTE })),
    trainsByName: record('trainsByName', () => ({ success: true, data: { trains: [{ trainNo: '12301' }] } })),
    trainTimetableAtStation: record('trainTimetableAtStation', () => ({
      success: true,
      data: { trains: [{ trainNo: '12301', trainName: 'A', destination: 'NDLS' }, { trainNo: '9', trainName: 'B', destination: 'DHN' }] },
    })),
    getAvailability: record('getAvailability', () => ({
      success: true,
      data: {
        fare: { totalFare: 900 },
        availability: [
          { date: '20-12-2026', availabilityText: 'AVAILABLE-0004' },
          { date: '21-12-2026', availabilityText: 'WL 9' },
        ],
      },
    })),
    ...overrides,
  };
  sdk.calls = calls;
  return sdk;
}

test('sdk provider: route, name search and availability use the SDK with RailKit date format', async () => {
  const sdk = fakeSdk();
  const p = createRailkitSdk({ sdk });
  const t = await p.getTrain('12301');
  assert.equal(t.name, 'HOWRAH RAJDHANI');
  assert.deepEqual(t.classes, ['1A', '2A', '3A']);

  assert.equal((await p.getTrain('howrah rajdhani')).number, '12301');
  assert.ok(sdk.calls.some((c) => c[0] === 'trainsByName' && c[1] === 'howrah rajdhani'));

  const map = await p.getAvailabilityRange({ train: '12301', from: 'HWH', to: 'NDLS', date: '2026-12-20', cls: '3A', quota: 'GN' });
  assert.deepEqual(sdk.calls.find((c) => c[0] === 'getAvailability'), ['getAvailability', '12301', 'HWH', 'NDLS', '20-12-2026', '3A', 'GN']);
  assert.equal(map.get('2026-12-20').count, 4);
  assert.equal(map.get('2026-12-21').status, 'WL');
});

test('sdk provider: station list drops trains that end at the station', async () => {
  const p = createRailkitSdk({ sdk: fakeSdk() });
  assert.deepEqual(await p.trainsAtStation('dhn'), [{ number: '12301', name: 'A' }]);
});

test('sdk provider: { success:false } becomes an error, fatal for key and quota problems', async () => {
  for (const error of ['Invalid API key', 'Usage limit exceeded', 'Missing SDK signature headers. Please upgrade your plan.']) {
    const p = createRailkitSdk({ sdk: fakeSdk({ getAvailability: async () => ({ success: false, error }) }) });
    await assert.rejects(
      () => p.getAvailability({ train: '1', from: 'A', to: 'B', date: '2026-12-20', cls: '3A', quota: 'GN' }),
      (e) => e.fatal === true && e.message.includes(error)
    );
  }
  assert.equal(sdkError('Train not found').notFound, true);
  assert.equal(sdkError('Train not found').fatal, undefined);
});

test('sdk provider: a train that is not found returns null instead of failing the search', async () => {
  const p = createRailkitSdk({ sdk: fakeSdk({ getTrainInfo: async () => ({ success: false, error: 'Train not found' }) }) });
  assert.equal(await p.getTrain('99999'), null);
});

test('sdk provider: thrown SDK errors are converted too', async () => {
  const p = createRailkitSdk({ sdk: fakeSdk({ getTrainInfo: async () => { throw new Error('Usage limit exceeded'); } }) });
  await assert.rejects(() => p.getTrain('12301'), (e) => e.fatal === true);
});

test('missing key and missing package give clear fatal errors', async () => {
  const saved = process.env.RAILKIT_API_KEY;
  delete process.env.RAILKIT_API_KEY;
  try {
    await assert.rejects(() => createRailkitSdk({ apiKey: '' }).getTrain('12301'), (e) => e.fatal && /RAILKIT_API_KEY/.test(e.message));
    // "railkit" is not installed in this test environment
    await assert.rejects(() => createRailkitSdk({ apiKey: 'k' }).getTrain('12301'), (e) => e.fatal && /not installed/.test(e.message));
  } finally {
    if (saved !== undefined) process.env.RAILKIT_API_KEY = saved;
  }
});

test('route lookups are cached for a day, so repeat searches spend no route requests', async () => {
  const sdk = fakeSdk();
  const provider = createRailkitSdk({ sdk });
  const cache = memoryCache();
  const run = () =>
    runSearch({ provider, cache, mode: 'train', q: '12301', from: '', classes: ['3A'], quota: 'GN', dates: ['2026-12-20', '2026-12-21'] });
  await run();
  await run();
  assert.equal(sdk.calls.filter((c) => c[0] === 'getTrainInfo').length, 1);
  assert.equal(sdk.calls.filter((c) => c[0] === 'getAvailability').length, 2); // 2 destinations, then all cached
});

test('maxRequests refuses an expensive search before any availability request', async () => {
  const sdk = fakeSdk();
  const provider = createRailkitSdk({ sdk });
  const out = await runSearch({
    provider, cache: memoryCache(), mode: 'train', q: '12301', from: '', classes: ['1A', '2A', '3A'], quota: 'GN',
    dates: ['2026-12-20'], maxRequests: 3,
  });
  assert.match(out.error, /about 6 provider requests \(your limit is 3\)/);
  assert.equal(sdk.calls.filter((c) => c[0] === 'getAvailability').length, 0);

  let meta;
  await runSearch({
    provider, cache: memoryCache(), mode: 'train', q: '12301', from: 'DHN', classes: ['3A'], quota: 'GN',
    dates: ['2026-12-20'], maxRequests: 3,
  }, { onMeta: (m) => (meta = m) });
  assert.equal(meta.estimatedRequests, 1); // one destination, one class
});

test('provider chosen from the environment', () => {
  const { execFileSync } = require('node:child_process');
  const pick = (env) =>
    execFileSync(process.execPath, ['-e', "console.log(require('./lib/providers').name)"], {
      cwd: require('node:path').join(__dirname, '..'),
      env: { PATH: process.env.PATH, ...env },
    }).toString().trim();
  assert.equal(pick({}), 'mock');
  assert.equal(pick({ RAILKIT_API_KEY: 'x' }), 'railkit-sdk');
  assert.equal(pick({ RAILKIT_API_KEY: 'x', PROVIDER: 'railkit' }), 'railkit');
  assert.equal(pick({ PROVIDER: 'mock', RAILKIT_API_KEY: 'x' }), 'mock');
});
