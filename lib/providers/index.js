'use strict';

// Picks the availability provider from the PROVIDER env var. Every provider
// exports the same three functions (see mock.js for the shape):
//   getTrain(query)            -> train with its ordered stations, or null
//   trainsAtStation(code)      -> [{ number, name }]
//   getAvailability(args)      -> { status, count, fare }

const name = (process.env.PROVIDER || 'mock').toLowerCase();
if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Invalid PROVIDER value');

module.exports = require(`./${name}`);
