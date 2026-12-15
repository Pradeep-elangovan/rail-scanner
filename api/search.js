'use strict';

const provider = require('../lib/providers');
const { createCache } = require('../lib/cache');
const { parseSearch } = require('../lib/validate');
const { runSearch, getTrainCached } = require('../lib/search');

const cache = createCache();

// A train's stops and classes, so the page can offer them before a search. This
// lives in the same function as the search so both share one cache: on Vercel each
// file in api/ has its own memory, and a separate route function would make every
// new train cost two provider requests instead of one.
async function sendRoute(q, res) {
  const send = (status, obj) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(JSON.stringify(obj));
  };
  q = (q || '').trim();
  if (!q || q.length > 40 || !/^[A-Za-z0-9 .\-]+$/.test(q)) {
    return send(400, { error: 'Enter a train number or name.' });
  }
  try {
    const train = await getTrainCached(provider, cache, q);
    if (!train) return send(404, { error: 'No train found for that search.' });
    return send(200, { train });
  } catch (e) {
    return send(502, { error: e.message });
  }
}

// /api/search?route=1&q=...  returns the train's stops (see sendRoute).
// Otherwise streams newline-delimited JSON: one "meta" line, many "result" lines, one "done" line.
module.exports = async function handler(req, res) {
  const params = new URL(req.url, 'http://localhost').searchParams;
  if (params.has('route')) return sendRoute(params.get('q'), res);
  const parsed = parseSearch(params);

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');

  if (parsed.error) {
    res.statusCode = 400;
    res.end(JSON.stringify({ type: 'error', message: parsed.error }) + '\n');
    return;
  }

  let cancelled = false;
  res.on('close', () => {
    cancelled = true;
  });
  const send = (obj) => {
    if (!cancelled) res.write(JSON.stringify(obj) + '\n');
  };

  try {
    // MAX_CHECKS caps how many cells one search may cover, which protects a paid quota.
    // MAX_REQUESTS caps provider requests per search, which matters on a small quota.
    const maxCalls = Number(process.env.MAX_CHECKS) || undefined;
    const maxRequests = Number(process.env.MAX_REQUESTS) || undefined;
    const outcome = await runSearch(
      { provider, cache, maxCalls, maxRequests, ...parsed.value },
      {
        onMeta: (meta) => send({ type: 'meta', ...meta }),
        onResult: (r) => send({ type: 'result', ...r }),
        isCancelled: () => cancelled,
      }
    );
    if (outcome.error) send({ type: 'error', message: outcome.error });
    else send({ type: 'done', ...outcome });
  } catch (e) {
    send({ type: 'error', message: 'Search failed: ' + e.message });
  }
  res.end();
};
