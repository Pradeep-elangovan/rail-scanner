'use strict';

const provider = require('../lib/providers');
const { createCache } = require('../lib/cache');
const { getTrainCached } = require('../lib/search');

const cache = createCache();

// A train's stops, so the person can choose a shorter stretch before searching.
// Uses at most one provider request, and none when the route is already cached.
module.exports = async function handler(req, res) {
  const q = (new URL(req.url, 'http://localhost').searchParams.get('q') || '').trim();
  const send = (status, obj) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(JSON.stringify(obj));
  };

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
};
