'use strict';

const provider = require('../lib/providers');

// Lets the frontend know whether it is showing demo data, and whether to talk
// about provider requests (which are a limited resource on live providers).
module.exports = function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-cache');
  res.end(
    JSON.stringify({
      provider: provider.name,
      live: provider.name !== 'mock',
      maxRequests: Number(process.env.MAX_REQUESTS) || null,
    })
  );
};
