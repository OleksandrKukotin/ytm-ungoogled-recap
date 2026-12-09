import { DEFAULT_SETTINGS, buildReport, exportStatus, isCounted, readSettings, splitStorage, tombstoneKey, yearsIn } from './stats.js';
import { updateBadge } from './badge.js';
import { chosenLang, initI18n, lang, num, t, tn } from './i18n.js';

const Log = globalThis.YTMLog;
const log = globalThis.ytmLog = Log.create('recap');
addEventListener('error', (e) => log.error('uncaught', e.error || e.message));
addEventListener('unhandledrejection', (e) => log.error('unhandled rejection', e.reason));

await initI18n();

const $ = (id) => document.getElementById(id);
const nf = { format: num };
// Report keys (as in stats.js) and their names in the page language.
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const dayName = (i, width = 'short') => new Date(2024, 0, 1 + i).toLocaleDateString(lang, { weekday: width }); // 2024-01-01 is a Monday
const WEEKDAY_NAMES = Object.fromEntries(WEEKDAYS.map((w, i) => [w, dayName(i)]));
const capitalize = (x) => x.charAt(0).toLocaleUpperCase(lang) + x.slice(1);
const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2024, i, 1).toLocaleDateString(lang, { month: 'short' }));
const LIST_SHORT = 10;
const PLAYS_PAGE = 50;
const Cover = globalThis.YTMCover;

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

const fmtMin = (m) => (m >= 120 ? t('unitHours', num(Math.round(m / 6) / 10)) : t('unitMinutes', num(Math.round(m))));
const fmtDate = (d, opts = { month: 'short', day: 'numeric' }) => new Date(d + 'T12:00').toLocaleDateString(lang, opts);
const hourLabel = (h) => `${String(h).padStart(2, '0')}:00`;
const fmtLen = (sec) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
const fmtWhen = (ms) => new Date(ms).toLocaleString(lang, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

// The cached copy of a cover, or a placeholder. Never a network request.
function coverEl(art) {
  const key = Cover?.key(art);
  const src = key && all[key];
  return src
    ? el('img', { class: 'cover', src, alt: '', loading: 'lazy', decoding: 'async' })
    : el('span', { class: 'cover none', 'aria-hidden': 'true' });
}

// Quantize a value into the 6 steps of the sequential ramp; 0 stays "none".
function quant(v, max) {
  if (!v || !max) return 0;
  return Math.min(6, Math.max(1, Math.ceil((v / max) * 6)));
}

// ---------- sections ----------

function renderHero(r, periodName) {
  const hours = r.totals.hours;
  const value = hours >= 1 ? Math.round(hours) : Math.round(r.totals.minutes);
  $('heroValue').textContent = num(value);
  $('heroLabel').textContent = tn(hours >= 1 ? 'heroHours' : 'heroMinutes', value, periodName);

  const tot = r.totals;
  const tiles = [
    [t('tilePlays'), num(tot.plays)],
    [t('tileTracks'), num(tot.uniqueTracks)],
    [t('tileArtists'), num(tot.uniqueArtists)],
    [t('tileAlbums'), num(tot.uniqueAlbums)],
    [t('tileActiveDays'), num(tot.activeDays)],
    [t('tileLongestStreak'), tn('nDays', r.highlights.longestStreak.days)],
    [t('tileSkipRate'), t('percent', num(tot.skipRate))],
    [t('tileLikedPlays'), tot.likedPlayShare == null ? '—' : t('percent', num(tot.likedPlayShare))]
  ];
  $('tiles').replaceChildren(...tiles.map(([label, value]) =>
    el('div', {}, el('div', { class: 'tile-label' }, label), el('div', { class: 'tile-value' }, value))));
}

function renderHighlights(r) {
  const h = r.highlights;
  const a = r.topArtists[0];
  const tr = r.topTracks[0];
  const cards = [];
  if (a) cards.push([t('hlTopArtist'), a.artist, `${tn('nPlays', a.plays)} · ${fmtMin(a.minutes)}`]);
  if (tr) cards.push([t('hlTopTrack'), tr.title, `${tr.artist} · ${tn('nPlays', tr.plays)}`]);
  if (h.biggestDay) cards.push([t('hlBiggestDay'), fmtDate(h.biggestDay.date, { month: 'long', day: 'numeric', year: 'numeric' }),
    `${fmtMin(h.biggestDay.minutes)} · ${tn('nPlays', h.biggestDay.plays)}`]);
  if (h.onRepeat) cards.push([t('hlOnRepeat'), h.onRepeat.title,
    t('timesOnDate', tn('nTimes', h.onRepeat.playsThatDay), fmtDate(h.onRepeat.date))]);
  if (h.longestLoop) cards.push([t('hlOnLoop'), h.longestLoop.title,
    t('timesInARowOnDate', tn('nTimes', h.longestLoop.times), fmtDate(h.longestLoop.date))]);
  if (r.totals.plays) cards.push([t('hlPeakTime'),
    `${capitalize(dayName(WEEKDAYS.indexOf(h.peakWeekday), 'long'))} · ${hourLabel(h.peakHour)}`, t('peakTimeSub')]);
  $('highlights').replaceChildren(...cards.map(([label, main, sub]) =>
    el('div', { class: 'card' },
      el('div', { class: 'hl-label' }, label),
      el('div', { class: 'hl-main' }, main),
      el('div', { class: 'hl-sub' }, sub))));
}

/**
 * A ranked list with a thin bar per row.
 * rows: [{ name, sub, value, valueLabel, tip, art? }]
 * withCovers: show each row's cover (undefined art gets the placeholder)
 */
function renderRank(listId, rows, emptyText, withCovers = false) {
  const list = $(listId);
  const card = list.parentElement;
  card.querySelector('.more')?.remove();
  if (!rows.length) {
    list.replaceChildren(el('li', { class: 'empty-list' }, emptyText));
    return;
  }
  const max = Math.max(...rows.map((r) => r.value)) || 1;
  const draw = (n) => list.replaceChildren(...rows.slice(0, n).map((r, i) =>
    el('li', { ...tipAttrs(r.tip, r.name), class: withCovers ? 'with-cover' : null },
      el('span', { class: 'pos' }, String(i + 1)),
      withCovers ? coverEl(r.art) : null,
      el('div', { class: 'name' }, r.name, r.sub ? el('small', {}, r.sub) : null),
      el('div', { class: 'meter' },
        el('div', { class: 'fill', style: `width:${(r.value / max) * 85}%` }),
        el('span', { class: 'val' }, r.valueLabel)))));
  draw(LIST_SHORT);
  if (rows.length > LIST_SHORT) {
    const btn = el('button', { class: 'more' }, t('showAll', num(rows.length)));
    btn.addEventListener('click', () => {
      const open = btn.dataset.open !== '1';
      draw(open ? rows.length : LIST_SHORT);
      btn.dataset.open = open ? '1' : '0';
      btn.textContent = open ? t('showFewer') : t('showAll', num(rows.length));
    });
    card.append(btn);
  }
}

function renderLists(r) {
  renderRank('topArtists', r.topArtists.map((a) => ({
    name: a.artist, value: a.plays, valueLabel: nf.format(a.plays),
    tip: `${tn('nPlays', a.plays)} · ${fmtMin(a.minutes)}`
  })), t('noArtists'));
  renderRank('topTracks', r.topTracks.map((x) => ({
    name: x.title, sub: x.artist, value: x.plays, valueLabel: num(x.plays), art: x.art,
    tip: `${tn('nPlays', x.plays)} · ${fmtMin(x.minutes)} · ${x.artist}`
  })), t('noTracks'), true);
  renderRank('topAlbums', r.topAlbums.map((a) => ({
    name: a.album, sub: a.artist, value: a.plays, valueLabel: nf.format(a.plays), art: a.art,
    tip: `${tn('nPlays', a.plays)} · ${fmtMin(a.minutes)} · ${a.artist}`
  })), t('noAlbums'), true);
  renderRank('discoveries', r.discoveries.map((a) => ({
    name: a.artist, value: a.minutes, valueLabel: fmtMin(a.minutes),
    tip: `${fmtMin(a.minutes)} · ${tn('nPlays', a.plays)}`
  })), t('nothingNew'));
  $('discoveriesNote').textContent = r.totals.newArtists
    ? tn('discoveriesNote', r.totals.newArtists) : '';
  renderRank('turnedUp', r.turnedUp.map((x) => ({
    name: x.title, sub: x.artist, value: x.turnedUp, valueLabel: num(x.turnedUp),
    tip: `${t('turnedUpTimes', tn('nTimes', x.turnedUp))} · ${tn('nPlays', x.plays)}`
  })), t('turnedUpEmpty'));
  renderRank('onLoop', r.onLoop.map((x) => ({
    name: x.title, sub: x.artist, value: x.loops, valueLabel: num(x.loops),
    tip: `${tn('nRepeats', x.loops)} · ${t('longestRun', tn('nTimes', x.longestLoop))}`
  })), t('noLoops'));
  const noLikes = t('noLikes');
  const anyRated = r.totals.likedPlayShare != null;
  renderRank('neverLiked', r.neverLiked.map((x) => ({
    name: x.title, sub: x.artist, value: x.plays, valueLabel: num(x.plays),
    tip: `${tn('nPlays', x.plays)} · ${fmtMin(x.minutes)} · ${t('notLiked')}`
  })), anyRated ? t('allLiked') : noLikes);
  renderRank('dislikedButPlayed', r.dislikedButPlayed.map((x) => ({
    name: x.title, sub: x.artist, value: x.plays, valueLabel: num(x.plays),
    tip: t('despiteDislike', tn('nPlays', x.plays))
  })), anyRated ? t('noDislikedPlayed') : noLikes);
  renderRank('mostSkipped', r.mostSkipped.map((x) => ({
    name: x.title, sub: x.artist, value: x.skips, valueLabel: num(x.skips),
    tip: `${tn('nSkips', x.skips)} · ${tn('nFullPlays', x.plays)}`
  })), t('noSkips'));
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
    el('div', { class: 'col', ...tipAttrs(`${fmtMin(m.minutes)} · ${tn('nPlays', m.plays)}`, label(m.month)) },
      i === peak && m.minutes ? el('span', { class: 'cap' }, fmtMin(m.minutes)) : null,
      el('div', { class: 'colbar', style: `height:${(m.minutes / max) * 85}%` }))));
  $('monthLabels').replaceChildren(...rows.map((m, i) =>
    el('span', {}, !sparse || i % 3 === 0 ? label(m.month) : '')));
  $('monthsTable').replaceChildren(
    el('tr', {}, el('th', {}, t('thMonth')), el('th', {}, t('thMinutes')), el('th', {}, t('thPlays'))),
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
    kids.push(el('span', { class: 'rl' }, WEEKDAY_NAMES[w]));
    heat[w].forEach((m, h) => kids.push(el('div', {
      class: 'cell', 'data-q': String(quant(m, max)),
      'data-tip': fmtMin(m), 'data-tip-label': `${WEEKDAY_NAMES[w]} ${hourLabel(h)}–${hourLabel((h + 1) % 24)}`
    })));
  }
  $('heat').replaceChildren(...kids);
  legend('heatLegend', t('legendLess'), t('legendMore'));
  $('heatTable').replaceChildren(
    el('tr', {}, el('th', {}, t('thHour')), ...WEEKDAYS.map((w) => el('th', {}, WEEKDAY_NAMES[w]))),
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
      'data-tip': d ? `${fmtMin(d.minutes)} · ${tn('nPlays', d.plays)}` : t('noMusic'),
      'data-tip-label': fmtDate(key, { weekday: 'short', month: 'short', day: 'numeric' })
    }));
  }
  const out = [];
  for (let c = 0; c * 7 < cells.length; c++) {
    out.push(el('span', { class: 'ml' }, monthAt.get(c) || ''));
    for (let i = 0; i < 7; i++) out.push(cells[c * 7 + i] || el('span'));
  }
  $('calendar').replaceChildren(...out);
  legend('calLegend', t('legendLess'), t('legendMore'));
}

// ---------- plays: view and delete ----------

let playsShown = PLAYS_PAGE;
let undoItems = null; // records removed by the last delete, to put back

function matchingPlays() {
  const { plays, tracks } = splitStorage(all);
  const { from = -Infinity, to = Infinity } = range($('period').value);
  const q = $('playSearch').value.trim().toLowerCase();
  const out = [];
  for (let i = plays.length - 1; i >= 0; i--) { // newest first
    const p = plays[i];
    if (p.s < from || p.s >= to) continue;
    const m = tracks[p.id] || { t: p.id, a: '(unknown)', al: '' };
    if (q && ![m.t, m.a, m.al, ...(m.as || [])].some((x) => x && x.toLowerCase().includes(q))) continue;
    out.push({ p, m });
  }
  return out;
}

function renderPlays() {
  const rows = matchingPlays();
  const settings = readSettings(all.settings);
  const searching = !!$('playSearch').value.trim();
  $('playCount').textContent = searching ? tn('nMatches', rows.length) : tn('nPlays', rows.length);
  $('deleteMatching').hidden = !searching || !rows.length;
  $('deleteMatching').textContent = tn('deleteMatching', rows.length);
  $('plays').replaceChildren(...(rows.length ? rows.slice(0, playsShown).map(({ p, m }) => {
    const skip = !isCounted(p, settings);
    const del = el('button', { class: 'del', title: t('deletePlayTitle'), 'aria-label': t('deletePlayLabel', m.t, fmtWhen(p.s)) }, '✕');
    del.addEventListener('click', () => deletePlays([p]));
    return el('li', {},
      coverEl(m.art),
      el('div', { class: 'title' }, m.t, skip ? el('span', { class: 'skip' }, t('skipBadge')) : null,
        el('small', {}, [m.a, m.al].filter(Boolean).join(' · '))),
      el('span', { class: 'when' }, fmtWhen(p.s)),
      el('span', { class: 'len', title: t('lengthTitle') }, `${fmtLen(p.l)} / ${p.d ? fmtLen(p.d) : '?'}`),
      del);
  }) : [el('li', { class: 'empty-list' }, searching ? t('nothingMatches') : t('noPlaysPeriod'))]));
  $('morePlays').hidden = rows.length <= playsShown;
}

let toastTimer = 0;
function toast(text, canUndo) {
  $('toastText').textContent = text;
  $('undo').hidden = !canUndo;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 10_000);
}

// Tombstones first, then the records: if the page closes halfway, the plays
// are already hidden and nothing comes back.
async function deletePlays(plays) {
  const keys = plays.flatMap((p) => p.keys);
  const at = Date.now();
  undoItems = Object.fromEntries(keys.filter((k) => all[k]).map((k) => [k, all[k]]));
  await browser.storage.local.set(Object.fromEntries(keys.map((k) => [tombstoneKey(k), { at }])));
  await browser.storage.local.remove(keys);
  log.info('deleted', { plays: plays.length, keys });
  await load();
  toast(tn('deletedPlays', plays.length), true);
}

async function undoDelete() {
  if (!undoItems) return;
  const items = undoItems;
  undoItems = null;
  await browser.storage.local.set(items);
  await browser.storage.local.remove(Object.keys(items).map(tombstoneKey));
  log.info('undo delete', { keys: Object.keys(items) });
  await load();
  toast(tn('restoredRecords', Object.keys(items).length), false);
}

$('playSearch').addEventListener('input', () => { playsShown = PLAYS_PAGE; renderPlays(); });
$('morePlays').addEventListener('click', () => { playsShown += PLAYS_PAGE; renderPlays(); });
$('deleteMatching').addEventListener('click', () => {
  const rows = matchingPlays();
  if (rows.length && confirm(tn('confirmDelete', rows.length, $('playSearch').value.trim()))) {
    deletePlays(rows.map((r) => r.p));
  }
});
$('undo').addEventListener('click', undoDelete);

// ---------- settings ----------

function renderSettings() {
  const s = readSettings(all.settings);
  $('countPercent').value = s.countPercent;
  $('countMinutes').value = s.countMinutes;
  $('exportEvery').value = String(s.exportEveryDays);
  const ex = exportStatus(all);
  $('lastExport').textContent = [all.lastExport
    ? t('lastExport', new Date(all.lastExport).toLocaleDateString(lang, { month: 'short', day: 'numeric', year: 'numeric' }))
    : t('notExported'), ex.due ? t('timeForNew') : ''].join(' ').trim();
}

async function saveSettings(next) {
  const settings = readSettings(next);
  log.info('settings', settings);
  await browser.storage.local.set({ settings });
  await load();
  updateBadge();
}

for (const id of ['countPercent', 'countMinutes', 'exportEvery']) {
  $(id).addEventListener('change', () => saveSettings({
    countPercent: Number($('countPercent').value),
    countMinutes: Number($('countMinutes').value),
    exportEveryDays: Number($('exportEvery').value)
  }));
}
$('resetSettings').addEventListener('click', () => saveSettings(DEFAULT_SETTINGS));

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
  renderPlays();
  const empty = !report.totals.plays && !report.totals.skips;
  renderSettings();
  for (const s of $('main').children) s.hidden = empty && !s.classList.contains('keep');
  $('emptyState')?.remove();
  if (empty) {
    $('main').prepend(el('p', { class: 'empty-state', id: 'emptyState' },
      t('emptyState')));
    return;
  }
  renderHero(report, year ? t('periodYear', String(year)) : t('periodAll'));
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
    new Option(t('allTime'), 'all'));
  if (keep && [...$('period').options].some((o) => o.value === keep)) $('period').value = keep;
  $('status').textContent = tn('playsStored', plays.length);
  render();
}

// Everything known about this copy of the extension, then every log by time.
async function downloadLog() {
  await log.flush();
  const stored = await browser.storage.local.get(null);
  const { plays, tracks } = splitStorage(stored);
  const count = (p) => Object.keys(stored).filter((k) => k.startsWith(p)).length;
  const header = [
    `# YTM Ungoogled Recap v${browser.runtime.getManifest().version} debug log, ${new Date().toISOString()}`,
    `# ${navigator.userAgent}`,
    `# language ${lang}, settings ${JSON.stringify(readSettings(stored.settings))}`,
    `# ${plays.length} plays, ${Object.keys(tracks).length} tracks, ${count('d:')} deleted, ${count('c:')} covers, last export ${stored.lastExport ? new Date(stored.lastExport).toISOString() : 'never'}`,
    ''
  ];
  if (!count('l:')) { toast(t('debugLogEmpty'), false); return; }
  const url = URL.createObjectURL(new Blob([Log.format(stored, header)], { type: 'text/plain' }));
  el('a', { href: url, download: `ytm-recap-debug-${new Date().toISOString().slice(0, 10)}.txt` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

$('period').addEventListener('change', () => { playsShown = PLAYS_PAGE; render(); });
$('version').textContent = 'v' + browser.runtime.getManifest().version;
$('lang').value = chosenLang();
$('lang').addEventListener('change', () => {
  log.info('language', { lang: $('lang').value });
  localStorage.setItem('lang', $('lang').value);
  location.reload();
});
$('download').addEventListener('click', () => download(`ytm-recap-${$('period').value}.json`, report));
$('export').addEventListener('click', async () => {
  // Covers and debug logs stay out: a cache would make the file many times
  // larger, and logs are about the extension, not your listening.
  const data = Object.fromEntries(Object.entries(all).filter(([k]) => !k.startsWith('c:') && !k.startsWith('l:')));
  download(`ytm-raw-${new Date().toISOString().slice(0, 10)}.json`, { format: 'ytm-ungoogled-recap/1', data });
  log.info('export', { keys: Object.keys(data).length });
  await browser.storage.local.set({ lastExport: Date.now() });
  all.lastExport = Date.now();
  renderSettings();
  updateBadge();
});
$('importBtn').addEventListener('click', () => $('import').click());
$('import').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const data = parsed.data || parsed;
    const items = Object.fromEntries(Object.entries(data).filter(([k]) => /^[ptd]:/.test(k)));
    // Merge: same keys overwrite, nothing is deleted. Tombstones (d:) in the
    // file or here keep deleted plays deleted.
    await browser.storage.local.set(items);
    log.info('import', { file: Object.keys(data).length, kept: Object.keys(items).length, format: parsed.format });
    await load();
    $('status').textContent = tn('importedEntries', Object.keys(items).length);
  } catch (err) {
    log.error('import failed', err);
    $('status').textContent = t('importFailed', err.message);
  }
  e.target.value = '';
});
$('debugLog').addEventListener('click', downloadLog);

load();
