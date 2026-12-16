'use strict';

// Two sources, each for what it is best at:
//   train lookup (stops, name search)  -> irctc.dev     (does not spend RailKit requests)
//   seat availability, station lists   -> RailKit       (via its SDK, which every plan includes)
//
// Station searches ("which trains leave this station") still use RailKit, because
// irctc.dev's station-timetable response is not documented well enough to rely on.
// Each train found that way is then looked up on irctc.dev, so it costs no extra
// RailKit request.
//
// AVAILABILITY_PROVIDER picks the RailKit flavour: "railkit-sdk" (default, works
// on the free plan) or "railkit" (REST, needs a plan with REST access).

const irctcdev = require('./irctcdev');

const flavour = (process.env.AVAILABILITY_PROVIDER || 'railkit-sdk').toLowerCase();
if (!['railkit-sdk', 'railkit'].includes(flavour)) {
  throw new Error('AVAILABILITY_PROVIDER must be "railkit-sdk" or "railkit"');
}

function createHybrid(lookup, availability) {
  const provider = {
    name: 'hybrid',
    getTrain: (query) => lookup.getTrain(query),
    trainsAtStation: (code) => availability.trainsAtStation(code),
    getAvailability: (args) => availability.getAvailability(args),
  };
  if (typeof availability.getAvailabilityRange === 'function') {
    provider.getAvailabilityRange = (args) => availability.getAvailabilityRange(args);
  }
  return provider;
}

// Loaded lazily: requiring the RailKit SDK provider does not import the SDK itself,
// but there is no reason to build both flavours.
module.exports = { ...createHybrid(irctcdev, require(`./${flavour}`)), createHybrid };
