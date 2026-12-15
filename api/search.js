'use strict';

const provider = require('../lib/providers');
const { createCache } = require('../lib/cache');
const { parseSearch } = require('../lib/validate');
const { runSearch } = require('../lib/search');

const cache = createCache();

// Streams newline-delimited JSON: one "meta" line, many "result" lines, one "done" line.
module.exports = async function handler(req, res) {
  const params = new URL(req.url, 'http://localhost').searchParams;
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
