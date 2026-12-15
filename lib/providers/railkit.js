'use strict';

// Provider for RailKit (https://railkit.in), an unofficial IRCTC data API.
// Needs RAILKIT_API_KEY. RailKit's docs say direct REST access (what this file
// uses) requires a paid plan; the free plan is SDK-only with 50 requests/month.
//
// Routes used (base https://api.railkit.in, header x-api-key):
//   GET /api/v1/trains/:number/info
//   GET /api/v1/trains/search?name=...
//   GET /api/v1/stations/:code/timetable
//   GET /api/v1/seats/:train/:from/:to/:DD-MM-YYYY/:class/:quota

const DEFAULT_BASE = 'https://api.railkit.in';

function fatal(message) {
  const e = new Error(message);
  e.fatal = true; // stops the whole search instead of failing one cell
  return e;
}

function parseRailDate(s) {
  if (typeof s !== 'string') return null;
  const m = s.trim().match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(s.trim()) ? s.trim() : null;
}

function toRailDate(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
}

function parseClasses(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,\s/]+/) : [];
  const out = list.map((c) => String(c).trim().toUpperCase()).filter(Boolean);
  return out.length ? [...new Set(out)] : null; // null = unknown, caller keeps the user's picks
}

// RailKit returns text like "WL 23" plus a raw status like "RLWL31/WL23".
// The exact wording of every status is not documented, so this is tolerant and
// falls back to NA (shown as N/A) rather than guessing.
function mapEntry(entry, fare) {
  const text = String(entry.availabilityText || '').toUpperCase();
  const raw = String(entry.rawStatus || '').toUpperCase();
  const st = String(entry.status || '').toUpperCase();
  const first = (re, s) => {
    const m = s.match(re);
    return m ? parseInt(m[1], 10) : null;
  };
  const value = { status: 'NA', count: null, fare };

  if (/REGRET|NOT AVAILABLE|NO ROOM/.test(`${text} ${raw} ${st}`)) {
    value.status = 'REGRET';
    value.count = 0;
  } else if (/RAC/.test(text) || /RAC/.test(st)) {
    value.status = 'RAC';
    value.count = first(/RAC\s*-?\s*(\d+)/, text) ?? first(/RAC\s*-?\s*(\d+)/, raw);
  } else if (/\bWL\b|WL\s*-?\d|WAIT/.test(text) || /WAIT/.test(st)) {
    value.status = 'WL';
    value.count = first(/WL\s*-?\s*(\d+)/, text) ?? first(/WL\s*-?\s*(\d+)\s*$/, raw);
  } else if (/AVL|AVAIL/.test(text) || /AVAIL/.test(st)) {
    value.status = 'AVL';
    value.count = first(/(\d+)/, text);
  }

  const chance = Number(entry.predictionPercentage);
  if (Number.isFinite(chance)) value.chance = chance;
  return value;
}

// Turns RailKit's { trainInfo, route } payload into our train shape, or null.
function parseTrainInfo(data, number) {
  const info = (data && data.trainInfo) || {};
  const route = data && Array.isArray(data.route) ? data.route : [];
  const stations = route
    .filter((s) => s && s.stnCode)
    .map((s) => ({ code: String(s.stnCode).toUpperCase(), name: s.stnName || s.stnCode, km: Number(s.distance) || 0 }));
  if (!stations.length) return null;
  return {
    number: String(info.train_no || number),
    name: info.train_name || String(number),
    classes: parseClasses(info.classes),
    stations,
  };
}

// Turns a RailKit availability payload into Map(isoDate -> { status, count, fare }).
function parseAvailability(data) {
  const fare = data && data.fare && Number.isFinite(Number(data.fare.totalFare)) ? Number(data.fare.totalFare) : null;
  const out = new Map();
  for (const entry of (data && data.availability) || []) {
    const iso = parseRailDate(entry.date);
    if (iso) out.set(iso, mapEntry(entry, fare));
  }
  return out;
}

// Pasting on a phone often adds a trailing space, a newline or quotes.
const cleanKey = (k) => String(k || '').trim().replace(/^["']+|["']+$/g, '').trim();

// RailKit's own error text, so the person can see why a request was refused.
// It never includes the API key.
async function errorDetail(res) {
  try {
    const body = await res.json();
    const m = body && (body.message || body.error);
    if (!m) return '';
    return ` RailKit says: "${String(typeof m === 'string' ? m : JSON.stringify(m)).slice(0, 200)}".`;
  } catch {
    return '';
  }
}

function createRailkit(options = {}) {
  const doFetch = options.fetch || globalThis.fetch;
  const config = () => ({
    base: String(options.base || process.env.RAILKIT_BASE || DEFAULT_BASE).replace(/\/$/, ''),
    key: cleanKey(options.apiKey !== undefined ? options.apiKey : process.env.RAILKIT_API_KEY),
  });

  async function api(path) {
    const { base, key } = config();
    if (!key) throw fatal('RAILKIT_API_KEY is not set.');
    const res = await doFetch(base + path, {
      headers: { 'x-api-key': key, accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 429) {
      throw fatal(
        `RailKit rate or monthly request limit reached (HTTP 429).${await errorDetail(res)} Wait a few minutes, or check your plan.`
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw fatal(
        `RailKit refused the request (HTTP ${res.status}).${await errorDetail(res)} Check the key is active and that your plan includes REST access.`
      );
    }
    if (res.status === 404) {
      const e = new Error('Not found');
      e.notFound = true;
      throw e;
    }
    if (!res.ok) throw new Error(`RailKit responded ${res.status}`);
    const body = await res.json();
    if (body && body.success === false) throw new Error(body.message || 'RailKit reported an error');
    return body && body.data !== undefined ? body.data : body;
  }

  async function trainInfo(number) {
    let data;
    try {
      data = await api(`/api/v1/trains/${encodeURIComponent(number)}/info`);
    } catch (e) {
      if (e.notFound) return null;
      throw e;
    }
    return parseTrainInfo(data, number);
  }

  async function getTrain(query) {
    const q = String(query).trim();
    if (/^\d{5}$/.test(q)) return trainInfo(q);
    if (/^\d{2,4}$/.test(q)) {
      throw new Error('Enter the full 5-digit train number.');
    }
    if (!/^[A-Za-z ]{2,}$/.test(q)) return null;
    let data;
    try {
      data = await api(`/api/v1/trains/search?name=${encodeURIComponent(q)}`);
    } catch (e) {
      if (e.notFound) return null;
      throw e;
    }
    const hit = (data.trains || [])[0];
    return hit ? trainInfo(hit.trainNo) : null;
  }

  async function trainsAtStation(code) {
    const c = String(code).trim().toUpperCase();
    if (!/^[A-Z]{2,5}$/.test(c)) throw new Error('Station codes are 2 to 5 letters, like NDLS.');
    let data;
    try {
      data = await api(`/api/v1/stations/${c}/timetable`);
    } catch (e) {
      if (e.notFound) return [];
      throw e;
    }
    return (data.trains || [])
      .filter((t) => String(t.destination || '').toUpperCase() !== c) // skip trains that end here
      .map((t) => ({ number: String(t.trainNo), name: t.trainName }));
  }

  // One call returns one entry per date it covers. Returns Map(isoDate -> value).
  async function getAvailabilityRange({ train, from, to, date, cls, quota }) {
    const path = ['seats', train, from, to, toRailDate(date), cls, quota].map(encodeURIComponent).join('/');
    return parseAvailability(await api(`/api/v1/${path}`));
  }

  async function getAvailability(args) {
    const map = await getAvailabilityRange(args);
    return map.get(args.date) || { status: 'NA', count: null, fare: null };
  }

  return { name: 'railkit', getTrain, trainsAtStation, getAvailability, getAvailabilityRange };
}

module.exports = {
  ...createRailkit(),
  createRailkit,
  mapEntry,
  parseRailDate,
  toRailDate,
  parseClasses,
  parseTrainInfo,
  parseAvailability,
  cleanKey,
  fatal,
};
