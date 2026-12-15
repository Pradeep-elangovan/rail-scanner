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
$('#demo-note').hidden = true;
$('#live-note').hidden = true;
fetch('/api/info')
  .then((r) => r.json())
  .then((info) => {
    live = !!info.live;
    $('#demo-note').hidden = live;
    $('#live-note').hidden = !live;
    if (live && info.maxRequests) {
      $('#live-note').textContent =
        `Live data. Each destination and class uses about one request from your data plan, and one search is capped at ${info.maxRequests}. ` +
        'To save requests, use a 5-digit train number, pick one class, and set a From station.';
    }
  })
  .catch(() => { $('#demo-note').hidden = false; });

$('#start').value = localISO(1);
$('#end').value = localISO(7);

function syncMode() {
  const station = form.mode.value === 'station';
  $('#q-label').textContent = station ? 'Station code' : 'Train number or name';
  $('#q').placeholder = station ? 'e.g. GAYA' : '12301 or Rajdhani';
  $('#from-field').hidden = station;
}
form.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', syncMode));
syncMode();

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const classes = [...form.querySelectorAll('input[name="cls"]:checked')].map((c) => c.value);
  if (!classes.length) return showStatus('Pick at least one class.', true);
  const params = new URLSearchParams({
    mode: form.mode.value,
    q: $('#q').value.trim(),
    from: $('#from').value.trim(),
    upto: $('#upto').value.trim(),
    classes: classes.join(','),
    quota: $('#quota').value,
    start: $('#start').value,
    end: $('#end').value,
  });
  search(params);
});

// Loads the train's stops into the From / Up to suggestions.
$('#load-stops').addEventListener('click', async () => {
  const q = $('#q').value.trim();
  const note = $('#stops-note');
  if (!q) { note.textContent = 'Enter a train number first.'; return; }
  const btn = $('#load-stops');
  btn.disabled = true;
  note.textContent = 'Loading stops…';
  try {
    const res = await fetch('/api/route?q=' + encodeURIComponent(q));
    const body = await res.json();
    if (!res.ok) { note.textContent = body.error || 'Could not load the stops.'; return; }
    const t = body.train;
    $('#stops').innerHTML = t.stations
      .map((s) => `<option value="${esc(s.code)}" label="${esc(s.name)} · ${s.km} km"></option>`)
      .join('');
    const classes = t.classes ? ` Classes: ${t.classes.join(', ')}.` : '';
    note.textContent =
      `${t.number} ${t.name}: ${t.stations.length} stops, ${t.stations[0].code} to ${t.stations[t.stations.length - 1].code}.${classes} ` +
      'Pick From and Up to; every stop in between costs about one request per class.';
  } catch {
    note.textContent = 'Could not load the stops. Please try again.';
  } finally {
    btn.disabled = false;
  }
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
