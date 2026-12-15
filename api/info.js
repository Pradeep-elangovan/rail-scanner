'use strict';

const provider = require('../lib/providers');

// Lets the frontend know whether it is showing demo data.
module.exports = function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-cache');
  res.end(JSON.stringify({ provider: provider.name }));
};
