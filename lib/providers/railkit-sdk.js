'use strict';

// RailKit via its official Node.js SDK (npm package "railkit"). RailKit says every
// plan includes the SDK, while direct REST access (see railkit.js) needs a paid plan.
// The free plan allows 50 requests a month, so the search layer caches routes and
// limits requests per search. Needs RAILKIT_API_KEY.
//
// The SDK reports failures as { success: false, error } instead of throwing.

const { cleanKey, fatal, parseTrainInfo, parseAvailability, toRailDate } = require('./railkit');

// Wording of RailKit's errors is only partly documented, so match loosely.
function sdkError(message) {
  const text = String(message || 'RailKit SDK error');
  if (/invalid api key|usage limit|not configured|upgrade|signature|unauthori[sz]ed|forbidden/i.test(text)) {
    return fatal(`RailKit: ${text}`);
  }
  const e = new Error(`RailKit: ${text}`);
  if (/not found|no train|no data/i.test(text)) e.notFound = true;
  return e;
}

function createRailkitSdk(options = {}) {
  let loading;

  // import() works whether the package is ESM or CommonJS.
  function load() {
    if (options.sdk) return Promise.resolve(options.sdk);
    if (!loading) {
      loading = (async () => {
        const key = cleanKey(options.apiKey !== undefined ? options.apiKey : process.env.RAILKIT_API_KEY);
        if (!key) throw fatal('RAILKIT_API_KEY is not set.');
        let mod;
        try {
          mod = await import('railkit');
        } catch {
          throw fatal('The "railkit" package is not installed. Run npm install (Vercel does this on deploy).');
        }
        const sdk = typeof mod.getAvailability === 'function' ? mod : mod.default || mod;
        sdk.configure(key);
        return sdk;
      })();
      loading.catch(() => { loading = undefined; }); // let the next request retry
    }
    return loading;
  }

  async function call(fn, ...args) {
    const sdk = await load();
    let res;
    try {
      res = await sdk[fn](...args);
    } catch (e) {
      throw e.fatal ? e : sdkError(e.message);
    }
    if (res && res.success === false) throw sdkError(res.error || res.message);
    return res && res.data !== undefined ? res.data : res;
  }

  async function trainInfo(number) {
    try {
      return parseTrainInfo(await call('getTrainInfo', number), number);
    } catch (e) {
      if (e.notFound) return null;
      throw e;
    }
  }

  async function getTrain(query) {
    const q = String(query).trim();
    if (/^\d{5}$/.test(q)) return trainInfo(q);
    if (/^\d{2,4}$/.test(q)) throw new Error('Enter the full 5-digit train number.');
    if (!/^[A-Za-z ]{2,}$/.test(q)) return null;
    let data;
    try {
      data = await call('trainsByName', q);
    } catch (e) {
      if (e.notFound) return null;
      throw e;
    }
    const hit = ((data && data.trains) || [])[0];
    return hit ? trainInfo(hit.trainNo) : null;
  }

  async function trainsAtStation(code) {
    const c = String(code).trim().toUpperCase();
    if (!/^[A-Z]{2,5}$/.test(c)) throw new Error('Station codes are 2 to 5 letters, like NDLS.');
    let data;
    try {
      data = await call('trainTimetableAtStation', c);
    } catch (e) {
      if (e.notFound) return [];
      throw e;
    }
    // The SDK docs do not show this response, so accept the shapes the REST API uses.
    const list = Array.isArray(data) ? data : (data && data.trains) || [];
    return list
      .filter((t) => String(t.destination || t.dstn_stn_code || '').toUpperCase() !== c) // skip trains that end here
      .map((t) => ({ number: String(t.trainNo || t.train_no), name: t.trainName || t.train_name }))
      .filter((t) => t.number && t.number !== 'undefined');
  }

  async function getAvailabilityRange({ train, from, to, date, cls, quota }) {
    return parseAvailability(await call('getAvailability', train, from, to, toRailDate(date), cls, quota));
  }

  async function getAvailability(args) {
    const map = await getAvailabilityRange(args);
    return map.get(args.date) || { status: 'NA', count: null, fare: null };
  }

  return { name: 'railkit-sdk', getTrain, trainsAtStation, getAvailability, getAvailabilityRange };
}

module.exports = { ...createRailkitSdk(), createRailkitSdk, sdkError };
