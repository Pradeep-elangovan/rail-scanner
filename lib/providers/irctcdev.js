'use strict';

// Train lookup through irctc.dev (https://irctc.dev): a train's stops, in order,
// with distances, and train-name search. Used by the hybrid provider so that
// looking a train up does not spend RailKit requests.
//
// Routes used (base https://api.irctc.dev, header x-api-key):
//   GET /api/v1/trains/:trainNo
//   GET /api/v1/trains/search/name?name=...
//
// irctc.dev's documented train response has no list of classes, so getTrain
// returns classes: null (the app then lets the person pick any class), unless a
// "classes" array happens to be present.
//
// Written from irctc.dev's OpenAPI spec, not tested against the live service.

const DEFAULT_BASE = 'https://api.irctc.dev';

const cleanKey = (k) => String(k || '').trim().replace(/^["']+|["']+$/g, '').trim();

function fatal(message) {
  const e = new Error(message);
  e.fatal = true; // stops the whole search instead of failing one cell
  return e;
}

async function errorDetail(res) {
  try {
    const body = await res.json();
    const m = body && (body.error || body.message);
    if (!m) return '';
    return ` irctc.dev says: "${String(typeof m === 'string' ? m : JSON.stringify(m)).slice(0, 200)}".`;
  } catch {
    return '';
  }
}

// irctc.dev's { data: { trainNo, trainName, stations: [{ seq, code, name, distanceKm }] } }
// into our train shape, or null when there are no stops.
function parseTrain(data, number) {
  const list = data && Array.isArray(data.stations) ? data.stations : [];
  const stations = list
    .filter((s) => s && s.code)
    .slice()
    .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0))
    .map((s) => ({ code: String(s.code).toUpperCase(), name: s.name || s.code, km: Number(s.distanceKm) || 0 }));
  if (!stations.length) return null;

  let classes = null;
  if (Array.isArray(data.classes)) {
    const c = data.classes.map((x) => String(x).trim().toUpperCase()).filter(Boolean);
    if (c.length) classes = [...new Set(c)];
  }
  return {
    number: String(data.trainNo || number),
    name: data.trainName || String(number),
    classes,
    stations,
  };
}

function createIrctcdev(options = {}) {
  const doFetch = options.fetch || globalThis.fetch;
  const config = () => ({
    base: String(options.base || process.env.IRCTCDEV_BASE || DEFAULT_BASE).replace(/\/$/, ''),
    key: cleanKey(options.apiKey !== undefined ? options.apiKey : process.env.IRCTCDEV_API_KEY),
  });

  async function api(path) {
    const { base, key } = config();
    if (!key) throw fatal('IRCTCDEV_API_KEY is not set.');
    const res = await doFetch(base + path, {
      headers: { 'x-api-key': key, accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 429) {
      throw fatal(`irctc.dev request limit reached (HTTP 429).${await errorDetail(res)}`);
    }
    if (res.status === 401 || res.status === 403) {
      throw fatal(`irctc.dev refused the request (HTTP ${res.status}).${await errorDetail(res)} Check IRCTCDEV_API_KEY.`);
    }
    if (res.status === 404) {
      const e = new Error('Not found');
      e.notFound = true;
      throw e;
    }
    if (!res.ok) throw new Error(`irctc.dev responded ${res.status}`);
    const body = await res.json();
    if (body && body.success === false) {
      const e = new Error((body.error && String(body.error)) || 'irctc.dev reported an error');
      if (/not.?found|no train/i.test(String(body.error || body.code || ''))) e.notFound = true;
      throw e;
    }
    return body;
  }

  async function trainByNumber(number) {
    try {
      const body = await api(`/api/v1/trains/${encodeURIComponent(number)}`);
      return parseTrain(body.data, number);
    } catch (e) {
      if (e.notFound) return null;
      throw e;
    }
  }

  async function getTrain(query) {
    const q = String(query).trim();
    if (/^\d{5}$/.test(q)) return trainByNumber(q);
    if (/^\d{2,4}$/.test(q)) throw new Error('Enter the full 5-digit train number.');
    if (!/^[A-Za-z][A-Za-z ]+$/.test(q) || q.length < 2) return null;
    let body;
    try {
      body = await api(`/api/v1/trains/search/name?name=${encodeURIComponent(q)}`);
    } catch (e) {
      if (e.notFound) return null;
      throw e;
    }
    // The spec shows { data: [ { trainNo, trainName, ... } ] }; also accept a nested list.
    const list = Array.isArray(body.data) ? body.data : (body.data && (body.data.trains || body.data.results)) || [];
    const hit = list.find((t) => t && /^\d{5}$/.test(String(t.trainNo)));
    return hit ? trainByNumber(String(hit.trainNo)) : null;
  }

  return { name: 'irctcdev', getTrain };
}

module.exports = { ...createIrctcdev(), createIrctcdev, parseTrain };
