'use strict';

const CLASSES = ['1A', '2A', '3A', '3E', 'SL', 'CC', 'EC', '2S'];
const QUOTAS = ['GN', 'TQ', 'LD', 'SS'];
const MAX_DAYS = 14;

function parseDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
  return d;
}

function dateRange(start, end) {
  const a = parseDate(start);
  const b = parseDate(end);
  if (!a || !b) return { error: 'Dates must be real dates in YYYY-MM-DD format.' };
  if (b < a) return { error: 'End date must not be before the start date.' };
  const days = Math.round((b - a) / 86400000) + 1;
  if (days > MAX_DAYS) return { error: `Pick at most ${MAX_DAYS} days at a time.` };
  const dates = [];
  for (let i = 0; i < days; i++) {
    dates.push(new Date(a.getTime() + i * 86400000).toISOString().slice(0, 10));
  }
  return { dates };
}

// Turns URLSearchParams into validated search options, or { error }.
function parseSearch(params) {
  const mode = params.get('mode') || 'train';
  if (mode !== 'train' && mode !== 'station') {
    return { error: 'mode must be "train" or "station".' };
  }

  const q = (params.get('q') || '').trim();
  if (!q || q.length > 40 || !/^[A-Za-z0-9 .\-]+$/.test(q)) {
    return { error: 'Enter a train number, train name or station code.' };
  }

  let from = (params.get('from') || '').trim().toUpperCase();
  if (from && !/^[A-Z]{2,5}$/.test(from)) {
    return { error: 'From station must be a station code like NDLS.' };
  }
  if (mode === 'station') from = '';

  // Destination: a station code or name. Empty, or "everywhere", means every stop.
  let to = (params.get('to') || '').trim();
  if (/^(everywhere|anywhere|all)$/i.test(to)) to = '';
  if (to && (to.length > 40 || !/^[A-Za-z0-9 .\-]+$/.test(to))) {
    return { error: 'Destination must be a station code or name, or empty for everywhere.' };
  }

  const classes = (params.get('classes') || '')
    .split(',')
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);
  if (!classes.length) return { error: 'Pick at least one class.' };
  if (classes.some((c) => !CLASSES.includes(c))) return { error: 'Unknown travel class.' };

  const quota = (params.get('quota') || 'GN').toUpperCase();
  if (!QUOTAS.includes(quota)) return { error: 'Unknown quota.' };

  const range = dateRange(params.get('start'), params.get('end'));
  if (range.error) return { error: range.error };

  return {
    value: { mode, q, from, to, classes: [...new Set(classes)], quota, dates: range.dates },
  };
}

module.exports = { CLASSES, QUOTAS, MAX_DAYS, parseDate, dateRange, parseSearch };
