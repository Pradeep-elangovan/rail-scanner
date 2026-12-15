'use strict';

const DEFAULTS = { concurrency: 8, maxCalls: 1500, maxTrains: 5 };

async function cachedAvailability(provider, cache, args) {
  const key = ['ra', provider.name, args.train, args.from, args.to, args.date, args.cls, args.quota].join(':');
  const hit = await cache.get(key);
  if (hit) return hit;
  const value = await provider.getAvailability(args);
  await cache.set(key, value);
  return value;
}

// Works out every (train, destination, class, date) to check, then runs the
// checks with limited concurrency, reporting each result as soon as it arrives.
//   hooks.onMeta(meta)       called once, before any availability call
//   hooks.onResult(result)   called per check
//   hooks.isCancelled()      lets the caller stop early (client disconnected)
async function runSearch(opts, hooks = {}) {
  const { provider, cache, mode, q, from, classes, quota, dates } = opts;
  const concurrency = opts.concurrency || DEFAULTS.concurrency;
  const maxCalls = opts.maxCalls || DEFAULTS.maxCalls;
  const maxTrains = opts.maxTrains || DEFAULTS.maxTrains;
  const onMeta = hooks.onMeta || (() => {});
  const onResult = hooks.onResult || (() => {});
  const isCancelled = hooks.isCancelled || (() => false);

  let trains = [];
  let notes = [];
  if (mode === 'train') {
    const t = await provider.getTrain(q);
    if (t) trains = [t];
  } else {
    const found = await provider.trainsAtStation(q);
    const limited = found.slice(0, maxTrains);
    if (found.length > limited.length) {
      notes.push(`Showing the first ${limited.length} of ${found.length} trains from ${q.toUpperCase()}.`);
    }
    for (const f of limited) {
      const t = await provider.getTrain(f.number);
      if (t) trains.push(t);
    }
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
    const destinations = t.stations.slice(idx + 1);
    const useClasses = classes.filter((c) => t.classes.includes(c));
    if (!destinations.length) {
      notes.push(`${t.number} ends at ${origin.code}, so there is nowhere further to go.`);
      continue;
    }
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

  onMeta({ trains: metaTrains, dates, quota, totalJobs: jobs.length, notes });

  let next = 0;
  let done = 0;
  async function worker() {
    while (!isCancelled()) {
      const i = next++;
      if (i >= jobs.length) return;
      const job = jobs[i];
      let result;
      try {
        result = { ...job, ...(await cachedAvailability(provider, cache, job)) };
      } catch (e) {
        result = { ...job, status: 'ERROR', count: 0, error: e.message };
      }
      done++;
      onResult(result);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  return { done, total: jobs.length };
}

module.exports = { runSearch, DEFAULTS };
