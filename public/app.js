'use strict';

const $ = (sel) => document.querySelector(sel);
const IRCTC_URL = 'https://www.irctc.co.in/nget/train-search';

const form = $('#form');
const statusEl = $('#status');
const resultsEl = $('#results');
const goBtn = $('#go');
const dialog = $('#detail');

let controller = null;
let meta = null;
let results = new Map(); // "train|cls|to|date" -> result
let selected = {}; // train number -> selected class
let onlyAvailable = {}; // train number -> boolean
let doneCount = 0;
let renderQueued = false;

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtDate(iso) {
  return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-IN', {
    weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
  });
}

function localISO(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toLocaleDateString('en-CA'); // YYYY-MM-DD in the user's own timezone
}

const rupees = (n) => (n ? '₹' + Number(n).toLocaleString('en-IN') : '');

// ---- form ---------------------------------------------------------------

// Only show the "demo data" warning when the mock provider is active.
let live = false;
let maxRequests = null;
$('#demo-note').hidden = true;
$('#live-note').hidden = true;
fetch('/api/info')
  .then((r) => r.json())
  .then((info) => {
    live = !!info.live;
    maxRequests = info.maxRequests || null;
    updateCost();
    $('#demo-note').hidden = live;
    $('#live-note').hidden = !live;
    if (live && info.maxRequests) {
      $('#live-note').textContent =
        `Live data. Each destination and class uses about one request from your data plan, and one search is capped at ${info.maxRequests}. ` +
        'To save requests, use a 5-digit train number, enter a Destination, or pick fewer classes.';
    }
  })
  .catch(() => { $('#demo-note').hidden = false; });

$('#start').value = localISO(1);
$('#end').value = localISO(7);

// ---- identify the train as soon as it is entered ------------------------

let loadedTrain = null;
let identifyTimer = null;
let identifySeq = 0;
let identifying = null; // promise while a lookup is in flight

const classBoxes = () => [...form.querySelectorAll('input[name="cls"]')];

function trainNote(text) {
  const n = $('#train-note');
  n.textContent = text;
  n.hidden = !text;
}

// Forget the identified train: all classes selectable again, no stop suggestions.
function resetTrain() {
  clearTimeout(identifyTimer);
  identifySeq++; // ignore any lookup still in flight
  loadedTrain = null;
  classBoxes().forEach((c) => { c.disabled = false; });
  $('#stops').innerHTML = '';
  trainNote('');
  updateCost();
}

function applyTrain(t) {
  loadedTrain = t;
  const boxes = classBoxes();
  // Only the train's own classes stay selectable, and they start ticked.
  const known = !!t.classes && boxes.some((c) => t.classes.includes(c.value));
  if (known) {
    boxes.forEach((c) => {
      const has = t.classes.includes(c.value);
      c.disabled = !has;
      c.checked = has;
    });
  }
  $('#stops').innerHTML = t.stations
    .map((s) => `<option value="${esc(s.code)}" label="${esc(s.name)} · ${s.km} km"></option>`)
    .join('');
  const first = t.stations[0].code;
  const last = t.stations[t.stations.length - 1].code;
  trainNote(
    `${t.number} ${t.name} · ${t.stations.length} stops, ${first} to ${last}` +
      (t.classes ? ` · ${t.classes.join(', ')}` : ' · classes not known for this train, so tick the ones you want') +
      (t.classes && !known ? ' (none of these classes can be searched yet)' : '')
  );
  updateCost();
}

function identify(q) {
  const seq = ++identifySeq;
  trainNote('Looking up the train…');
  const mine = (async () => {
    try {
      const res = await fetch('/api/search?route=1&q=' + encodeURIComponent(q));
      const body = await res.json();
      if (seq !== identifySeq) return;
      if (!res.ok) {
        loadedTrain = null;
        trainNote(body.error || 'Could not look up that train.');
        return;
      }
      applyTrain(body.train);
    } catch {
      if (seq === identifySeq) trainNote('Could not look up that train. Please try again.');
    } finally {
      if (identifying === mine) identifying = null;
    }
  })();
  identifying = mine;
  return mine;
}

// A 5-digit number is looked up as you type; a name once you leave the field.
$('#q').addEventListener('input', () => {
  const q = $('#q').value.trim();
  if (loadedTrain && (q === loadedTrain.number || q.toLowerCase() === loadedTrain.name.toLowerCase())) return;
  resetTrain();
  if (form.mode.value === 'train' && /^\d{5}$/.test(q)) {
    identifyTimer = setTimeout(() => identify(q), 400);
  }
});
$('#q').addEventListener('change', () => {
  const q = $('#q').value.trim();
  if (form.mode.value !== 'train' || loadedTrain || identifying || !q) return;
  if (/^[A-Za-z][A-Za-z ]{2,}$/.test(q)) identify(q);
});

// Mirrors the server: empty means everywhere, otherwise a code or part of a name.
function matchDest(stops, to) {
  const text = String(to || '').trim();
  if (!text || /^(everywhere|anywhere|all)$/i.test(text)) return stops;
  const byCode = stops.filter((s) => s.code === text.toUpperCase());
  if (byCode.length) return byCode;
  const lower = text.toLowerCase();
  return stops.filter((s) => s.name.toLowerCase().includes(lower));
}

function updateCost() {
  const el = $('#cost-note');
  if (!loadedTrain || form.mode.value !== 'train') { el.hidden = true; return; }
  const st = loadedTrain.stations;
  const from = $('#from').value.trim().toUpperCase();
  const idx = from ? st.findIndex((s) => s.code === from) : 0;
  let text;
  if (idx < 0) {
    text = `${from} is not a stop on this train.`;
  } else {
    const later = st.slice(idx + 1);
    const dests = matchDest(later, $('#to').value);
    const n = classBoxes().filter((c) => c.checked && !c.disabled).length;
    if (!later.length) {
      text = `${st[idx].code} is the last stop, so there is nowhere further to go.`;
    } else if (!dests.length) {
      text = `No stop matching "${$('#to').value.trim()}" after ${st[idx].code}.`;
    } else {
      const plural = (k, w, w2) => `${k} ${k === 1 ? w : w2}`;
      text = `Checking ${plural(dests.length, 'stop', 'stops')} × ${plural(n, 'class', 'classes')}`;
      if (live) {
        const cost = dests.length * n;
        text += `, about ${plural(cost, 'data request', 'data requests')}`;
        if (maxRequests && cost > maxRequests) text += ` (over your limit of ${maxRequests} per search)`;
      }
      text += '.';
    }
  }
  el.textContent = text;
  el.hidden = false;
}
['#from', '#to'].forEach((s) => $(s).addEventListener('input', updateCost));
form.querySelector('.classes').addEventListener('change', updateCost);

function syncMode() {
  const station = form.mode.value === 'station';
  $('#q-label').textContent = station ? 'Station code' : 'Train number or name';
  $('#q').placeholder = station ? 'e.g. GAYA' : '12301 or Rajdhani';
  $('#from-field').hidden = station;
  resetTrain();
}
form.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', syncMode));
syncMode();

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearTimeout(identifyTimer);
  if (identifying) await identifying; // reuse the lookup in flight instead of paying for a second one
  const classes = [...form.querySelectorAll('input[name="cls"]:checked:not(:disabled)')].map((c) => c.value);
  if (!classes.length) return showStatus('Pick at least one class.', true);
  const params = new URLSearchParams({
    mode: form.mode.value,
    q: $('#q').value.trim(),
    from: $('#from').value.trim(),
    to: $('#to').value.trim(),
    classes: classes.join(','),
    quota: $('#quota').value,
    start: $('#start').value,
    end: $('#end').value,
  });
  search(params);
});

// ---- search -------------------------------------------------------------

function showStatus(text, isError = false, progress) {
  statusEl.hidden = false;
  statusEl.className = 'status' + (isError ? ' error' : '');
  statusEl.innerHTML =
    esc(text) + (progress == null ? '' : `<div class="bar"><i style="width:${progress}%"></i></div>`);
}

async function search(params) {
  if (controller) controller.abort();
  controller = new AbortController();
  const mine = controller;

  meta = null;
  results = new Map();
  selected = {};
  onlyAvailable = {};
  doneCount = 0;
  resultsEl.innerHTML = '';
  goBtn.disabled = true;
  showStatus('Looking up the route…');

  try {
    const res = await fetch('/api/search?' + params, { signal: mine.signal });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) handle(JSON.parse(line));
      }
    }
  } catch (err) {
    if (err.name !== 'AbortError') showStatus('Something went wrong. Please try again.', true);
  } finally {
    if (controller === mine) goBtn.disabled = false;
  }
}

function handle(msg) {
  if (msg.type === 'meta') {
    meta = msg;
    for (const t of meta.trains) selected[t.number] = t.classes[0];
    const reqs = live && meta.estimatedRequests ? ` (up to ${meta.estimatedRequests} requests)` : '';
    showStatus(`Checking ${meta.totalJobs} options${reqs}…`, false, 0);
    queueRender();
  } else if (msg.type === 'result') {
    results.set([msg.train, msg.cls, msg.to, msg.date].join('|'), msg);
    doneCount++;
    if (meta) showStatus(`Checked ${doneCount} of ${meta.totalJobs}…`, false, (doneCount / meta.totalJobs) * 100);
    queueRender();
  } else if (msg.type === 'done') {
    const notes = meta && meta.notes && meta.notes.length ? ' ' + meta.notes.join(' ') : '';
    showStatus(`Done: ${msg.done} options checked.${notes}`);
  } else if (msg.type === 'error') {
    showStatus(msg.message, true);
  }
}

// ---- rendering ----------------------------------------------------------

function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

function cellHTML(t, dest, date) {
  const cls = selected[t.number];
  const r = results.get([t.number, cls, dest.code, date].join('|'));
  const base = `data-train="${esc(t.number)}" data-to="${esc(dest.code)}" data-date="${esc(date)}"`;
  if (!r) return `<button class="c pending" disabled aria-label="Checking">·</button>`;
  let kind = 'off';
  let label = 'Regret';
  const withCount = (name) => (r.count == null ? name : `${name} ${r.count}`);
  if (r.status === 'AVL') { kind = 'avl'; label = withCount('AVL'); }
  else if (r.status === 'RAC') { kind = 'rac'; label = withCount('RAC'); }
  else if (r.status === 'WL') { kind = 'wl'; label = withCount('WL'); }
  else if (r.status === 'NA') { kind = 'off'; label = 'N/A'; }
  else if (r.status === 'ERROR') { kind = 'err'; label = 'Error'; }
  const fare = r.status === 'ERROR' ? '' : `<small>${rupees(r.fare)}</small>`;
  return `<button class="c ${kind}" ${base}>${esc(label)}${fare}</button>`;
}

function render() {
  if (!meta) return;
  // Keep horizontal scroll positions across re-renders while results stream in.
  const scrolls = {};
  resultsEl.querySelectorAll('.scroll').forEach((el) => (scrolls[el.dataset.train] = el.scrollLeft));

  resultsEl.innerHTML = meta.trains.map((t) => {
    const cls = selected[t.number];
    const only = !!onlyAvailable[t.number];
    const rows = t.destinations.filter((d) => {
      if (!only) return true;
      return meta.dates.some((date) => {
        const r = results.get([t.number, cls, d.code, date].join('|'));
        return r && r.status === 'AVL';
      });
    });

    const tabs = t.classes.map((c) =>
      `<button type="button" class="tab" role="tab" data-train="${esc(t.number)}" data-class="${esc(c)}" aria-selected="${c === cls}">${esc(c)}</button>`
    ).join('');

    const head = meta.dates.map((d) => `<th scope="col">${esc(fmtDate(d))}</th>`).join('');
    const body = rows.map((d) => `
      <tr>
        <td class="stn"><strong>${esc(d.code)}</strong><small>${esc(d.name)} · ${d.km} km</small></td>
        ${meta.dates.map((date) => `<td class="cell">${cellHTML(t, d, date)}</td>`).join('')}
      </tr>`).join('');

    return `
      <article class="train">
        <h2>${esc(t.number)} ${esc(t.name)}</h2>
        <p class="sub">From ${esc(t.origin.code)} (${esc(t.origin.name)}) · quota ${esc(meta.quota)}</p>
        <div class="tools">
          <div class="tabs" role="tablist" aria-label="Class">${tabs}</div>
          <label class="only"><input type="checkbox" data-only="${esc(t.number)}" ${only ? 'checked' : ''}> Only stations with a confirmed seat</label>
        </div>
        ${rows.length ? `
        <div class="scroll" data-train="${esc(t.number)}">
          <table>
            <thead><tr><th class="stn" scope="col">To</th>${head}</tr></thead>
            <tbody>${body}</tbody>
          </table>
        </div>` : '<p class="empty">No station has a confirmed seat in this class yet.</p>'}
      </article>`;
  }).join('');

  resultsEl.querySelectorAll('.scroll').forEach((el) => {
    if (scrolls[el.dataset.train]) el.scrollLeft = scrolls[el.dataset.train];
  });
}

resultsEl.addEventListener('click', (e) => {
  const tab = e.target.closest('.tab');
  if (tab) {
    selected[tab.dataset.train] = tab.dataset.class;
    return render();
  }
  const cell = e.target.closest('.c[data-train]');
  if (cell) openDetail(cell.dataset.train, cell.dataset.to, cell.dataset.date);
});

resultsEl.addEventListener('change', (e) => {
  const box = e.target.closest('input[data-only]');
  if (box) {
    onlyAvailable[box.dataset.only] = box.checked;
    render();
  }
});

// ---- detail sheet -------------------------------------------------------

let copyText = '';

function openDetail(trainNo, to, date) {
  const t = meta.trains.find((x) => x.number === trainNo);
  const cls = selected[trainNo];
  const r = results.get([trainNo, cls, to, date].join('|'));
  const dest = t.destinations.find((d) => d.code === to);
  if (!r) return;

  const statusText = r.status === 'ERROR' ? 'Could not check this one'
    : r.status === 'REGRET' ? 'Regret (no booking possible)'
    : r.status === 'NA' ? 'No availability information for this date'
    : r.count == null ? r.status : `${r.status} ${r.count}`;
  $('#d-title').textContent = `${t.number} ${t.name}`;
  $('#d-status').textContent = statusText
    + (r.fare ? ` · about ${rupees(r.fare)}` : '')
    + (r.status === 'WL' && r.chance != null ? ` · ~${Math.round(r.chance)}% chance of confirming` : '');

  const lines = [
    `Train: ${t.number} ${t.name}`,
    `From: ${t.origin.code} (${t.origin.name})`,
    `To: ${dest.code} (${dest.name})`,
    `Date: ${fmtDate(date)} (${date})`,
    `Class: ${cls}`,
    `Quota: ${meta.quota}`,
  ];
  $('#d-list').innerHTML = lines.map((l) => `<li>${esc(l)}</li>`).join('');
  copyText = lines.join('\n');
  $('#d-copy').textContent = 'Copy details';
  dialog.showModal();
}

$('#d-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(copyText);
    $('#d-copy').textContent = 'Copied';
  } catch {
    $('#d-copy').textContent = 'Copy failed';
  }
});
