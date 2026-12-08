import { buildReport, splitStorage, yearsIn } from './stats.js';

const $ = (id) => document.getElementById(id);
const nf = new Intl.NumberFormat('en');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LIST_SHORT = 10;

let all = {};
let report = null;

// ---------- small DOM helpers (text always via textContent) ----------

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v;
    else e.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}

function tipAttrs(value, label) {
  return { 'data-tip': value, 'data-tip-label': label, tabindex: '0', 'aria-label': `${label}: ${value}` };
}

const plural = (n, one, many = one + 's') => `${nf.format(n)} ${n === 1 ? one : many}`;
const fmtMin = (m) => (m >= 120 ? `${nf.format(Math.round(m / 6) / 10)} h` : `${nf.format(Math.round(m))} min`);
const fmtDate = (d, opts = { month: 'short', day: 'numeric' }) => new Date(d + 'T12:00').toLocaleDateString('en', opts);
const hourLabel = (h) => `${String(h).padStart(2, '0')}:00`;

// Quantize a value into the 6 steps of the sequential ramp; 0 stays "none".
function quant(v, max) {
  if (!v || !max) return 0;
  return Math.min(6, Math.max(1, Math.ceil((v / max) * 6)));
}

// ---------- sections ----------

function renderHero(r, periodName) {
  const hours = r.totals.hours;
  $('heroValue').textContent = hours >= 1 ? nf.format(Math.round(hours)) : nf.format(Math.round(r.totals.minutes));
  $('heroLabel').textContent = `${hours >= 1 ? 'hours' : 'minutes'} of music ${periodName}`;

  const t = r.totals;
  const tiles = [
    ['Plays', nf.format(t.plays)],
    ['Tracks', nf.format(t.uniqueTracks)],
    ['Artists', nf.format(t.uniqueArtists)],
    ['Albums', nf.format(t.uniqueAlbums)],
    ['Active days', nf.format(t.activeDays)],
    ['Longest streak', plural(r.highlights.longestStreak.days, 'day')],
    ['Skip rate', `${t.skipRate}%`],
    ['Liked plays', t.likedPlayShare == null ? '—' : `${t.likedPlayShare}%`]
  ];
  $('tiles').replaceChildren(...tiles.map(([label, value]) =>
    el('div', {}, el('div', { class: 'tile-label' }, label), el('div', { class: 'tile-value' }, value))));
}

function renderHighlights(r) {
  const h = r.highlights;
  const a = r.topArtists[0];
  const t = r.topTracks[0];
  const cards = [];
  if (a) cards.push(['Top artist', a.artist, `${plural(a.plays, 'play')} · ${fmtMin(a.minutes)}`]);
  if (t) cards.push(['Top track', t.title, `${t.artist} · ${plural(t.plays, 'play')}`]);
  if (h.biggestDay) cards.push(['Biggest day', fmtDate(h.biggestDay.date, { month: 'long', day: 'numeric', year: 'numeric' }),
    `${fmtMin(h.biggestDay.minutes)} · ${plural(h.biggestDay.plays, 'play')}`]);
  if (h.onRepeat) cards.push(['On repeat', h.onRepeat.title,
    `${plural(h.onRepeat.playsThatDay, 'time')} on ${fmtDate(h.onRepeat.date)}`]);
  if (h.longestLoop) cards.push(['On loop', h.longestLoop.title,
    `${plural(h.longestLoop.times, 'time')} in a row on ${fmtDate(h.longestLoop.date)}`]);
  if (r.totals.plays) cards.push(['Peak time', `${h.peakWeekday} · ${hourLabel(h.peakHour)}`, 'when you listen the most']);
  $('highlights').replaceChildren(...cards.map(([label, main, sub]) =>
    el('div', { class: 'card' },
      el('div', { class: 'hl-label' }, label),
      el('div', { class: 'hl-main' }, main),
      el('div', { class: 'hl-sub' }, sub))));
}

/**
 * A ranked list with a thin bar per row.
 * rows: [{ name, sub, value, valueLabel, tip }]
 */
function renderRank(listId, rows, emptyText) {
  const list = $(listId);
  const card = list.parentElement;
  card.querySelector('.more')?.remove();
  if (!rows.length) {
    list.replaceChildren(el('li', { class: 'empty-list' }, emptyText));
    return;
  }
  const max = Math.max(...rows.map((r) => r.value)) || 1;
  const draw = (n) => list.replaceChildren(...rows.slice(0, n).map((r, i) =>
    el('li', tipAttrs(r.tip, r.name),
      el('span', { class: 'pos' }, String(i + 1)),
      el('div', { class: 'name' }, r.name, r.sub ? el('small', {}, r.sub) : null),
      el('div', { class: 'meter' },
        el('div', { class: 'fill', style: `width:${(r.value / max) * 85}%` }),
        el('span', { class: 'val' }, r.valueLabel)))));
  draw(LIST_SHORT);
  if (rows.length > LIST_SHORT) {
    const btn = el('button', { class: 'more' }, `Show all ${rows.length}`);
    btn.addEventListener('click', () => {
      const open = btn.dataset.open !== '1';
      draw(open ? rows.length : LIST_SHORT);
      btn.dataset.open = open ? '1' : '0';
      btn.textContent = open ? 'Show fewer' : `Show all ${rows.length}`;
    });
    card.append(btn);
  }
}

function renderLists(r) {
  renderRank('topArtists', r.topArtists.map((a) => ({
    name: a.artist, value: a.plays, valueLabel: nf.format(a.plays),
    tip: `${plural(a.plays, 'play')} · ${fmtMin(a.minutes)}`
  })), 'No artists yet');
  renderRank('topTracks', r.topTracks.map((t) => ({
    name: t.title, sub: t.artist, value: t.plays, valueLabel: nf.format(t.plays),
    tip: `${plural(t.plays, 'play')} · ${fmtMin(t.minutes)} · ${t.artist}`
  })), 'No tracks yet');
  renderRank('topAlbums', r.topAlbums.map((a) => ({
    name: a.album, sub: a.artist, value: a.plays, valueLabel: nf.format(a.plays),
    tip: `${plural(a.plays, 'play')} · ${fmtMin(a.minutes)} · ${a.artist}`
  })), 'No albums yet');
  renderRank('discoveries', r.discoveries.map((a) => ({
    name: a.artist, value: a.minutes, valueLabel: fmtMin(a.minutes),
    tip: `${fmtMin(a.minutes)} · ${plural(a.plays, 'play')}`
  })), 'Nothing new in this period');
  $('discoveriesNote').textContent = r.totals.newArtists
    ? `${plural(r.totals.newArtists, 'artist')} you heard for the first time.` : '';
  renderRank('turnedUp', r.turnedUp.map((t) => ({
    name: t.title, sub: t.artist, value: t.turnedUp, valueLabel: nf.format(t.turnedUp),
    tip: `turned up ${plural(t.turnedUp, 'time')} · ${plural(t.plays, 'play')}`
  })), 'Nothing yet. Raise the volume on a track you love.');
  renderRank('onLoop', r.onLoop.map((t) => ({
    name: t.title, sub: t.artist, value: t.loops, valueLabel: nf.format(t.loops),
    tip: `${plural(t.loops, 'repeat')} · longest run ${plural(t.longestLoop, 'time')} in a row`
  })), 'No loops yet.');
  const noLikes = 'Like status is recorded from version 0.0.7 on.';
  const anyRated = r.totals.likedPlayShare != null;
  renderRank('neverLiked', r.neverLiked.map((t) => ({
    name: t.title, sub: t.artist, value: t.plays, valueLabel: nf.format(t.plays),
    tip: `${plural(t.plays, 'play')} · ${fmtMin(t.minutes)} · not liked`
  })), anyRated ? 'Everything you play a lot is liked.' : noLikes);
  renderRank('dislikedButPlayed', r.dislikedButPlayed.map((t) => ({
    name: t.title, sub: t.artist, value: t.plays, valueLabel: nf.format(t.plays),
    tip: `${plural(t.plays, 'play')} despite a dislike`
  })), anyRated ? 'Nothing disliked got played.' : noLikes);
  renderRank('mostSkipped', r.mostSkipped.map((t) => ({
    name: t.title, sub: t.artist, value: t.skips, valueLabel: nf.format(t.skips),
    tip: `${plural(t.skips, 'skip')} · ${plural(t.plays, 'full play')}`
  })), 'No skips. Impressive.');
}

function renderMonths(r, year) {
  // A year shows all 12 months; "All time" shows every month in the data.
  let rows = r.timeline.byMonth;
  if (year) {
    const by = new Map(rows.map((m) => [m.month, m]));
    rows = MONTHS.map((_, i) => {
      const key = `${year}-${String(i + 1).padStart(2, '0')}`;
      return by.get(key) || { month: key, minutes: 0, plays: 0 };
    });
  }
  const max = Math.max(1, ...rows.map((m) => m.minutes));
  const peak = rows.findIndex((m) => m.minutes === max);
  const label = (key) => {
    const [y, m] = key.split('-');
    return year ? MONTHS[m - 1] : `${MONTHS[m - 1]} ${y.slice(2)}`;
  };
  const sparse = rows.length > 16; // label every 3rd month when there are many

  $('months').replaceChildren(...rows.map((m, i) =>
    el('div', { class: 'col', ...tipAttrs(`${fmtMin(m.minutes)} · ${plural(m.plays, 'play')}`, label(m.month)) },
      i === peak && m.minutes ? el('span', { class: 'cap' }, fmtMin(m.minutes)) : null,
      el('div', { class: 'colbar', style: `height:${(m.minutes / max) * 85}%` }))));
  $('monthLabels').replaceChildren(...rows.map((m, i) =>
    el('span', {}, !sparse || i % 3 === 0 ? label(m.month) : '')));
  $('monthsTable').replaceChildren(
    el('tr', {}, el('th', {}, 'Month'), el('th', {}, 'Minutes'), el('th', {}, 'Plays')),
    ...rows.map((m) => el('tr', {}, el('td', {}, label(m.month)), el('td', {}, nf.format(m.minutes)), el('td', {}, nf.format(m.plays)))));
}

function legend(id, lessLabel, moreLabel) {
  $(id).replaceChildren(el('span', {}, lessLabel),
    ...[0, 1, 2, 3, 4, 5, 6].map((q) => el('div', { class: 'cell', 'data-q': String(q) })),
    el('span', {}, moreLabel));
}

function renderHeat(r) {
  const heat = r.timeline.heatmapWeekdayHour;
  const max = Math.max(0, ...WEEKDAYS.flatMap((w) => heat[w]));
  const kids = [el('span')];
  for (let h = 0; h < 24; h++) kids.push(el('span', { class: 'hl' }, h % 6 === 0 ? String(h) : ''));
  for (const w of WEEKDAYS) {
    kids.push(el('span', { class: 'rl' }, w));
    heat[w].forEach((m, h) => kids.push(el('div', {
      class: 'cell', 'data-q': String(quant(m, max)),
      'data-tip': fmtMin(m), 'data-tip-label': `${w} ${hourLabel(h)}–${hourLabel((h + 1) % 24)}`
    })));
  }
  $('heat').replaceChildren(...kids);
  legend('heatLegend', 'Less', 'More');
  $('heatTable').replaceChildren(
    el('tr', {}, el('th', {}, 'Hour'), ...WEEKDAYS.map((w) => el('th', {}, w))),
    ...Array.from({ length: 24 }, (_, h) =>
      el('tr', {}, el('td', {}, hourLabel(h)), ...WEEKDAYS.map((w) => el('td', {}, nf.format(heat[w][h]))))));
}

function renderCalendar(r, year) {
  $('calendarCard').hidden = !year;
  if (!year) return;
  const byDay = new Map(r.timeline.byDay.map((d) => [d.date, d]));
  const max = Math.max(0, ...r.timeline.byDay.map((d) => d.minutes));
  const pad = (n) => String(n).padStart(2, '0');

  // Columns are weeks (Monday first); each column is [month label, 7 days].
  const lead = (new Date(year, 0, 1).getDay() + 6) % 7;
  const cells = Array.from({ length: lead }, () => el('span'));
  const monthAt = new Map();
  for (const day = new Date(year, 0, 1); day.getFullYear() === year; day.setDate(day.getDate() + 1)) {
    const key = `${year}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
    if (day.getDate() === 1) monthAt.set(Math.floor(cells.length / 7), MONTHS[day.getMonth()]);
    const d = byDay.get(key);
    cells.push(el('div', {
      class: 'cell', 'data-q': String(quant(d?.minutes, max)),
      'data-tip': d ? `${fmtMin(d.minutes)} · ${plural(d.plays, 'play')}` : 'No music',
      'data-tip-label': fmtDate(key, { weekday: 'short', month: 'short', day: 'numeric' })
    }));
  }
  const out = [];
  for (let c = 0; c * 7 < cells.length; c++) {
    out.push(el('span', { class: 'ml' }, monthAt.get(c) || ''));
    for (let i = 0; i < 7; i++) out.push(cells[c * 7 + i] || el('span'));
  }
  $('calendar').replaceChildren(...out);
  legend('calLegend', 'Less', 'More');
}

// ---------- tooltip (one element, delegated) ----------

const tip = $('tip');
function showTip(target, x, y) {
  const value = target.getAttribute('data-tip');
  tip.replaceChildren(el('strong', {}, value), el('span', {}, target.getAttribute('data-tip-label')));
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  const left = Math.min(window.innerWidth - r.width - 8, x + 12);
  const top = y - r.height - 12 < 8 ? y + 16 : y - r.height - 12;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${top}px`;
}
document.addEventListener('pointerover', (e) => {
  const t = e.target.closest('[data-tip]');
  if (t) showTip(t, e.clientX, e.clientY); else tip.hidden = true;
});
document.addEventListener('focusin', (e) => {
  const t = e.target.closest('[data-tip]');
  if (!t) return;
  const r = t.getBoundingClientRect();
  showTip(t, r.left, r.top);
});
document.addEventListener('focusout', () => { tip.hidden = true; });
document.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });

// ---------- page ----------

function range(value) {
  if (value === 'all') return {};
  const y = Number(value);
  return { from: new Date(y, 0, 1).getTime(), to: new Date(y + 1, 0, 1).getTime() };
}

function render() {
  const value = $('period').value;
  const year = value === 'all' ? null : Number(value);
  report = buildReport(all, range(value));
  const empty = !report.totals.plays && !report.totals.skips;
  for (const s of $('main').children) if (!s.classList.contains('keep')) s.hidden = empty;
  $('main').lastElementChild.hidden = false; // "Your data" stays visible
  $('emptyState')?.remove();
  if (empty) {
    $('main').prepend(el('p', { class: 'empty-state', id: 'emptyState' },
      'Nothing recorded yet. Play something on music.youtube.com and come back.'));
    return;
  }
  renderHero(report, year ? `in ${year}` : 'all time');
  renderHighlights(report);
  renderLists(report);
  renderMonths(report, year);
  renderHeat(report);
  renderCalendar(report, year);
}

function download(name, obj) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }));
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function load() {
  all = await browser.storage.local.get(null);
  const { plays } = splitStorage(all);
  const years = yearsIn(plays);
  const keep = $('period').value;
  if (!years.length) years.push(new Date().getFullYear());
  $('period').replaceChildren(
    ...years.reverse().map((y) => new Option(String(y), String(y))),
    new Option('All time', 'all'));
  if (keep && [...$('period').options].some((o) => o.value === keep)) $('period').value = keep;
  $('status').textContent = `${plural(plays.length, 'play')} stored`;
  render();
}

$('period').addEventListener('change', render);
$('download').addEventListener('click', () => download(`ytm-recap-${$('period').value}.json`, report));
$('export').addEventListener('click', () =>
  download(`ytm-raw-${new Date().toISOString().slice(0, 10)}.json`, { format: 'ytm-ungoogled-recap/1', data: all }));
$('importBtn').addEventListener('click', () => $('import').click());
$('import').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const data = parsed.data || parsed;
    const items = Object.fromEntries(Object.entries(data).filter(([k]) => /^[pt]:/.test(k)));
    await browser.storage.local.set(items); // merge: same keys overwrite, nothing is deleted
    await load();
    $('status').textContent = `Imported ${plural(Object.keys(items).length, 'entry', 'entries')}`;
  } catch (err) {
    $('status').textContent = 'Import failed: ' + err.message;
  }
  e.target.value = '';
});

load();
