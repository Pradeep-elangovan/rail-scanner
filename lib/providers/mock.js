'use strict';

// Fake data provider so the whole app can be built and tested with no API key.
// Routes and distances are illustrative, not real timetable data, and the
// availability numbers are random (but stable for the same inputs).

const TRAINS = [
  {
    number: '12301',
    name: 'HOWRAH RAJDHANI',
    classes: ['1A', '2A', '3A'],
    stations: [
      ['HWH', 'Howrah Jn', 0],
      ['DHN', 'Dhanbad Jn', 259],
      ['GAYA', 'Gaya Jn', 458],
      ['DDU', 'Pt Deen Dayal Upadhyaya Jn', 599],
      ['PRYJ', 'Prayagraj Jn', 712],
      ['CNB', 'Kanpur Central', 888],
      ['NDLS', 'New Delhi', 1451],
    ],
  },
  {
    number: '12951',
    name: 'MUMBAI RAJDHANI',
    classes: ['1A', '2A', '3A'],
    stations: [
      ['MMCT', 'Mumbai Central', 0],
      ['ST', 'Surat', 263],
      ['BRC', 'Vadodara Jn', 392],
      ['RTM', 'Ratlam Jn', 597],
      ['KOTA', 'Kota Jn', 918],
      ['NZM', 'Hazrat Nizamuddin', 1384],
      ['NDLS', 'New Delhi', 1386],
    ],
  },
  {
    number: '12002',
    name: 'BHOPAL SHATABDI',
    classes: ['CC', 'EC'],
    stations: [
      ['NDLS', 'New Delhi', 0],
      ['AGC', 'Agra Cantt', 195],
      ['GWL', 'Gwalior Jn', 313],
      ['JHS', 'Jhansi Jn', 414],
      ['BPL', 'Habibganj', 701],
    ],
  },
  {
    number: '12627',
    name: 'KARNATAKA EXPRESS',
    classes: ['SL', '3A', '2A', '1A'],
    stations: [
      ['SBC', 'KSR Bengaluru', 0],
      ['GTL', 'Guntakal Jn', 321],
      ['RC', 'Raichur', 448],
      ['KLBG', 'Kalaburagi', 595],
      ['PUNE', 'Pune Jn', 859],
      ['BPL', 'Bhopal Jn', 1458],
    ],
  },
];

// Rough rupees per km, only to make mock fares look plausible.
const RATE = { '1A': 4.5, '2A': 2.6, '3A': 1.8, '3E': 1.5, SL: 0.7, CC: 1.9, EC: 3.6, '2S': 0.5 };

function toTrain(t) {
  return {
    number: t.number,
    name: t.name,
    classes: t.classes,
    stations: t.stations.map(([code, name, km]) => ({ code, name, km })),
  };
}

function fnv(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTrain(query) {
  await delay(5);
  const q = String(query).trim().toLowerCase();
  const hit =
    TRAINS.find((t) => t.number === q) ||
    TRAINS.find((t) => t.name.toLowerCase().includes(q));
  return hit ? toTrain(hit) : null;
}

async function trainsAtStation(code) {
  await delay(5);
  const c = String(code).trim().toUpperCase();
  return TRAINS.filter((t) => {
    const i = t.stations.findIndex((s) => s[0] === c);
    return i >= 0 && i < t.stations.length - 1;
  }).map((t) => ({ number: t.number, name: t.name }));
}

async function getAvailability({ train, from, to, date, cls, quota }) {
  await delay(20 + Math.floor(Math.random() * 60));
  const t = TRAINS.find((x) => x.number === train);
  if (!t) throw new Error('Unknown train');
  const a = t.stations.find((s) => s[0] === from);
  const b = t.stations.find((s) => s[0] === to);
  if (!a || !b) throw new Error('Unknown station for this train');

  const rng = mulberry32(fnv([train, from, to, date, cls, quota].join('|')));
  const r = rng();
  const fare = Math.max(100, Math.round(((b[2] - a[2]) * (RATE[cls] || 1)) / 5) * 5);

  if (r < 0.4) return { status: 'AVL', count: 1 + Math.floor(rng() * 40), fare };
  if (r < 0.58) return { status: 'RAC', count: 1 + Math.floor(rng() * 20), fare };
  if (r < 0.9) return { status: 'WL', count: 1 + Math.floor(rng() * 120), fare };
  return { status: 'REGRET', count: 0, fare };
}

module.exports = { name: 'mock', getTrain, trainsAtStation, getAvailability };
