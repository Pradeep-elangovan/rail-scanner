'use strict';

// Picks the provider from the PROVIDER env var. If PROVIDER is not set: "hybrid"
// when both IRCTCDEV_API_KEY and RAILKIT_API_KEY exist, the RailKit SDK when only
// RAILKIT_API_KEY exists (RailKit says every plan includes the SDK), otherwise mock.
//
//   mock          fake data, no key needed
//   hybrid        irctc.dev for train lookup, RailKit for availability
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

const env = process.env;
const defaultName =
  env.IRCTCDEV_API_KEY && env.RAILKIT_API_KEY ? 'hybrid' : env.RAILKIT_API_KEY ? 'railkit-sdk' : 'mock';
const name = (env.PROVIDER || defaultName).toLowerCase();
if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Invalid PROVIDER value');

module.exports = require(`./${name}`);
