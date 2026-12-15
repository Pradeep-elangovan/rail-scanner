'use strict';

// Picks the availability provider from the PROVIDER env var. If PROVIDER is not
// set, the RailKit SDK is used when RAILKIT_API_KEY exists (RailKit says every plan
// includes the SDK), otherwise the mock provider.
//
//   mock          fake data, no key needed
//   railkit-sdk   RailKit through its Node.js SDK (any plan)
//   railkit       RailKit REST API directly (paid plan with REST access only)
//   custom        skeleton for another API
//
// Every provider exports:
//   name
//   getTrain(query)            -> { number, name, classes|null, stations: [{ code, name, km }] } or null
//   trainsAtStation(code)      -> [{ number, name }]
//   getAvailability(args)      -> { status, count, fare }
// and may export:
//   getAvailabilityRange(args) -> Map(isoDate -> { status, count, fare }), for APIs
//                                 that return several dates per call (saves requests)

const name = (process.env.PROVIDER || (process.env.RAILKIT_API_KEY ? 'railkit-sdk' : 'mock')).toLowerCase();
if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Invalid PROVIDER value');

module.exports = require(`./${name}`);
