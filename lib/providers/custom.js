'use strict';

// Skeleton for a real availability API. Fill in the three functions for
// whichever provider you pick, then set PROVIDER=custom plus RAIL_API_BASE and
// RAIL_API_KEY. Keep the return shapes exactly as below and nothing else in
// the app needs to change.
//
// Before relying on a provider, compare a handful of its results against the
// IRCTC site, check its rate limits and price per call, and read its terms.

const BASE = process.env.RAIL_API_BASE;
const KEY = process.env.RAIL_API_KEY;

async function request(path, params) {
  if (!BASE || !KEY) throw new Error('Set RAIL_API_BASE and RAIL_API_KEY for PROVIDER=custom.');
  const url = new URL(path, BASE);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${KEY}` } });
  if (!res.ok) throw new Error(`Provider responded ${res.status}`);
  return res.json();
}

// Returns { number, name, classes: ['3A', ...], stations: [{ code, name, km }] }
// in route order, or null when nothing matches the train number or name.
async function getTrain(query) {
  void request;
  void query;
  throw new Error('custom provider: getTrain is not implemented yet');
}

// Returns [{ number, name }] for trains that leave from (not just end at) the station.
async function trainsAtStation(code) {
  void code;
  throw new Error('custom provider: trainsAtStation is not implemented yet');
}

// args: { train, from, to, date: 'YYYY-MM-DD', cls: '3A', quota: 'GN' }
// Returns { status: 'AVL' | 'RAC' | 'WL' | 'REGRET', count: number, fare: number }
async function getAvailability(args) {
  void args;
  throw new Error('custom provider: getAvailability is not implemented yet');
}

module.exports = { name: 'custom', getTrain, trainsAtStation, getAvailability };
