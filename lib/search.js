'use strict';

const DEFAULTS = { concurrency: 8, maxCalls: 1500, maxTrains: 5, maxAttempts: 3 };
const ROUTE_TTL_SECONDS = 24 * 60 * 60; // timetables change rarely, so keep them a day
const STATION_TTL_SECONDS = 6 * 60 * 60;

const cacheKey = (provider, a, date) =>
  ['ra', provider.name, a.train, a.from, a.to, date, a.cls, a.quota].join(':');

// The stops to check, given the stops after the origin and what the person typed
// as destination: empty means everywhere, otherwise a station code (exact match)
// or part of a station name.
function matchDestinations(stops, to) {
  const text = String(to || '').trim();
  if (!text) return stops;
  const code = stops.filter((s) => s.code === text.toUpperCase());
  if (code.length) return code;
  const lower = text.toLowerCase();
  return stops.filter((s) => s.name.toLowerCase().includes(lower));
}

// A train's route, from the cache when possible. Only real answers are cached,
// never "not found".
async function getTrainCached(provider, cache, query) {
  const key = ['ra', provider.name, 'train', String(query).trim().toLowerCase()].join(':');
  const hit = await cache.get(key);
  if (hit) return hit;
  const t = await provider.getTrain(query);
  if (t) await cache.set(key, t, ROUTE_TTL_SECONDS);
  return t;
}

// Works out every (train, destination, class, date) to check, then runs the
// checks with limited concurrency, reporting each result as soon as it arrives.
//   hooks.onMeta(meta)       called once, before any availability call
//   hooks.onResult(result)   called per cell
//   hooks.isCancelled()      lets the caller stop early (client disconnected)
//
// If the provider has getAvailabilityRange (one call returns several dates), the
// search asks once per (train, destination, class) and only asks again for dates
// the first answer did not cover. Otherwise it asks once per date.
// An error with .fatal set (bad key, quota hit) stops the whole search.
async function runSearch(opts, hooks = {}) {
  const { provider, cache, mode, q, from, to = '', classes, quota, dates } = opts;
  const concurrency = opts.concurrency || DEFAULTS.concurrency;
  const maxCalls = opts.maxCalls || DEFAULTS.maxCalls;
  const maxTrains = opts.maxTrains || DEFAULTS.maxTrains;
  const maxAttempts = opts.maxAttempts || DEFAULTS.maxAttempts;
  const onMeta = hooks.onMeta || (() => {});
  const onResult = hooks.onResult || (() => {});
  const isCancelled = hooks.isCancelled || (() => false);
  const batch = typeof provider.getAvailabilityRange === 'function';

  // Routes and station lists are cached for hours so repeat searches spend no
  // provider requests on them. Only real answers are cached, never "not found".
  const cachedTrain = (query) => getTrainCached(provider, cache, query);
  async function cachedStation(code) {
    const key = ['ra', provider.name, 'station', String(code).trim().toUpperCase()].join(':');
    const hit = await cache.get(key);
    if (hit) return hit;
    const list = await provider.trainsAtStation(code);
    if (list.length) await cache.set(key, list, STATION_TTL_SECONDS);
    return list;
  }

  const notes = [];
  let trains = [];
  try {
    if (mode === 'train') {
      const t = await cachedTrain(q);
      if (t) trains = [t];
    } else {
      const found = await cachedStation(q);
      const limited = found.slice(0, maxTrains);
      if (found.length > limited.length) {
        notes.push(`Showing the first ${limited.length} of ${found.length} trains from ${q.toUpperCase()}.`);
      }
      for (const f of limited) {
        const t = await cachedTrain(f.number);
        if (t) trains.push(t);
      }
    }
  } catch (e) {
    return { error: e.message };
  }
  if (!trains.length) return { error: 'No train found for that search.' };

  const jobs = [];
  const metaTrains = [];
  for (const t of trains) {
    const originCode = mode === 'station' ? q.toUpperCase() : from || t.stations[0].code;
    const idx = t.stations.findIndex((s) => s.code === originCode);
    if (idx < 0) {
      notes.push(`${t.number} does not stop at ${originCode}.`);
      continue;
    }
    const origin = t.stations[idx];
    const later = t.stations.slice(idx + 1);
    if (!later.length) {
      notes.push(`${t.number} ends at ${origin.code}, so there is nowhere further to go.`);
      continue;
    }
    const destinations = matchDestinations(later, to);
    if (!destinations.length) {
      notes.push(`${t.number} has no stop matching "${to}" after ${origin.code}.`);
      continue;
    }
    // classes === null means the provider could not tell, so trust the user's picks
    const useClasses = t.classes ? classes.filter((c) => t.classes.includes(c)) : classes;
    if (!useClasses.length) {
      notes.push(`${t.number} has none of the classes you picked (it has ${t.classes.join(', ')}).`);
      continue;
    }
    metaTrains.push({
      number: t.number,
      name: t.name,
      origin: { code: origin.code, name: origin.name },
      destinations: destinations.map((d) => ({ code: d.code, name: d.name, km: d.km - origin.km })),
      classes: useClasses,
    });
    for (const d of destinations) {
      for (const cls of useClasses) {
        for (const date of dates) {
          jobs.push({ train: t.number, from: origin.code, to: d.code, date, cls, quota });
        }
      }
    }
  }

  if (!jobs.length) return { error: notes.join(' ') || 'Nothing to search.' };
  if (jobs.length > maxCalls) {
    return {
      error: `That search needs ${jobs.length} availability checks (limit ${maxCalls}). Try fewer classes or dates.`,
    };
  }

  // Group the cells that one provider call can answer together.
  const groups = new Map();
  for (const job of jobs) {
    const key = batch ? [job.train, job.from, job.to, job.cls].join('|') : [job.train, job.to, job.cls, job.date].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(job);
  }
  const queue = [...groups.values()];

  // An upper bound: cached answers will not cost a request, and a call that does
  // not cover every date can cost a few more (see maxAttempts).
  const estimatedRequests = queue.length;
  if (opts.maxRequests && estimatedRequests > opts.maxRequests) {
    return {
      error:
        `This search would use about ${estimatedRequests} provider requests (your limit is ${opts.maxRequests}). ` +
        'Enter a Destination (or a later From station) to check fewer stops, or pick fewer classes.',
    };
  }

  onMeta({ trains: metaTrains, dates, quota, totalJobs: jobs.length, estimatedRequests, notes });

  let fatalError = null;
  const stopped = () => isCancelled() || fatalError;
  let done = 0;

  async function resolveGroup(group) {
    const base = group[0];
    const got = new Map(); // date -> value | { error }
    const need = [];
    for (const job of group) {
      const hit = await cache.get(cacheKey(provider, base, job.date));
      if (hit) got.set(job.date, hit);
      else need.push(job.date);
    }

    if (batch) {
      let remaining = need;
      for (let attempt = 0; attempt < maxAttempts && remaining.length && !stopped(); attempt++) {
        const first = remaining[0];
        let map;
        try {
          map = await provider.getAvailabilityRange({ ...base, date: first });
        } catch (e) {
          if (e.fatal) fatalError = e;
          for (const d of remaining) got.set(d, { error: e.message });
          remaining = [];
          break;
        }
        for (const [d, v] of map) {
          await cache.set(cacheKey(provider, base, d), v);
          if (remaining.includes(d)) got.set(d, v);
        }
        remaining = remaining.filter((d) => !got.has(d));
        if (remaining[0] === first) {
          // The provider did not return the date it was asked for; do not ask again.
          got.set(first, { status: 'NA', count: null, fare: null });
          remaining.shift();
        }
      }
      for (const d of remaining) {
        if (!stopped()) got.set(d, { status: 'NA', count: null, fare: null });
      }
    } else {
      for (const d of need) {
        if (stopped()) break;
        try {
          const v = await provider.getAvailability({ ...base, date: d });
          await cache.set(cacheKey(provider, base, d), v);
          got.set(d, v);
        } catch (e) {
          got.set(d, { error: e.message });
          if (e.fatal) fatalError = e;
        }
      }
    }

    for (const job of group) {
      const v = got.get(job.date);
      if (!v) continue;
      done++;
      onResult(v.error ? { ...job, status: 'ERROR', count: 0, error: v.error } : { ...job, ...v });
    }
  }

  let next = 0;
  async function worker() {
    while (!stopped()) {
      const i = next++;
      if (i >= queue.length) return;
      await resolveGroup(queue[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));

  if (fatalError) return { error: fatalError.message, done, total: jobs.length };
  return { done, total: jobs.length };
}

module.exports = { runSearch, getTrainCached, matchDestinations, DEFAULTS };
