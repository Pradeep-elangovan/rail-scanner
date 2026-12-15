'use strict';

// Picks the availability provider from the PROVIDER env var. If PROVIDER is not
// set, RailKit is used when RAILKIT_API_KEY exists, otherwise the mock provider.
//
// Every provider exports:
//   name
//   getTrain(query)            -> { number, name, classes|null, stations: [{ code, name, km }] } or null
//   trainsAtStation(code)      -> [{ number, name }]
//   getAvailability(args)      -> { status, count, fare }
// and may export:
//   getAvailabilityRange(args) -> Map(isoDate -> { status, count, fare }), for APIs
//                                 that return several dates per call (saves requests)

const name = (process.env.PROVIDER || (process.env.RAILKIT_API_KEY ? 'railkit' : 'mock')).toLowerCase();
if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Invalid PROVIDER value');

module.exports = require(`./${name}`);
