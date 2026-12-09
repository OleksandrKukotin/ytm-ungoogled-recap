// Pure report builder. Input: the raw storage object ({ 'p:…': play, 't:…': meta,
// 'd:…': tombstone, settings, lastExport }).
// A play "counts" after a share of the track or a number of minutes, whichever
// comes first (by default the Last.fm rule: half the track or 4 minutes);
// anything shorter is a skip. A track of unknown length counts after 30 s.

export const DEFAULT_SETTINGS = { countPercent: 50, countMinutes: 4, exportEveryDays: 30 };
export const EXPORT_INTERVALS = [0, 7, 14, 30, 90]; // days; 0 = never remind
const clamp = (v, lo, hi, dflt) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);

// Stored settings with defaults filled in and out-of-range values corrected.
export function readSettings(stored) {
  const s = { ...DEFAULT_SETTINGS, ...(stored && typeof stored === 'object' ? stored : {}) };
  return {
    countPercent: clamp(Number(s.countPercent), 10, 100, DEFAULT_SETTINGS.countPercent),
    countMinutes: clamp(Number(s.countMinutes), 0.5, 20, DEFAULT_SETTINGS.countMinutes),
    exportEveryDays: EXPORT_INTERVALS.includes(Number(s.exportEveryDays)) ? Number(s.exportEveryDays) : DEFAULT_SETTINGS.exportEveryDays
  };
}

export function threshold(d, settings = DEFAULT_SETTINGS) {
  return d > 0 ? Math.min((d * settings.countPercent) / 100, settings.countMinutes * 60) : 30;
}

export function isCounted(p, settings = DEFAULT_SETTINGS) {
  return p.l >= threshold(p.d, settings);
}

/**
 * Whether it is time to remind about exporting: the last export (or, before
 * the first one, the first play) is older than the chosen interval.
 * Returns { due, since, days } where days is whole days since then.
 */
export function exportStatus(all, now = Date.now()) {
  const every = readSettings(all.settings).exportEveryDays;
  let since = Number(all.lastExport) || null;
  if (!since) {
    for (const [k, v] of Object.entries(all)) if (k.startsWith('p:') && (!since || v.s < since)) since = v.s;
  }
  const days = since ? Math.floor((now - since) / 864e5) : null;
  return { due: !!(every && since && now - since >= every * 864e5), since, days, every };
}

// Two script instances can record the same playback: when the extension
// updates mid-track, the old instance may already have saved part of it and
// the new one records it again, crediting the time already played. Their keys
// end in different instance tags and their start times nearly match. Plays
// from the same instance are never merged, so loops and replays stay separate.
const SAME_PLAY_MS = 15_000;

//
// A deleted play leaves a tombstone, `d:<start>-<tab>` = { at: deletedAtMs },
// so it stays deleted when an old export is imported, when the player saves
// it once more after the deletion, and (later) across synced devices.
export const tombstoneKey = (playKey) => 'd:' + playKey.slice(2);

export function splitStorage(all) {
  const raw = [];
  const tracks = {};
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith('p:')) {
      if (!all[tombstoneKey(k)]) raw.push({ ...v, tag: k.slice(k.lastIndexOf('-') + 1), keys: [k] });
    } else if (k.startsWith('t:')) tracks[k.slice(2)] = v;
  }
  raw.sort((a, b) => a.s - b.s);

  const plays = [];
  const lastById = new Map();
  for (const p of raw) {
    const prev = lastById.get(p.id);
    if (prev && prev.tag !== p.tag && p.s - prev.s <= SAME_PLAY_MS) {
      prev.l = Math.max(prev.l, p.l);
      prev.d = Math.max(prev.d, p.d);
      if (p.u) prev.u = 1;
      prev.keys.push(...p.keys); // deleting the play deletes both records
      continue;
    }
    lastById.set(p.id, p);
    plays.push(p);
  }
  return { plays, tracks };
}

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const min = (sec) => Math.round(sec / 6) / 10; // minutes, one decimal
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LOOP_GAP_MS = 30 * 60_000; // a break longer than this ends a loop

function bump(map, key, sec, counted, extra) {
  let e = map.get(key);
  if (!e) map.set(key, (e = { ...extra, plays: 0, skips: 0, seconds: 0 }));
  e.seconds += sec;
  if (counted) e.plays++; else e.skips++;
  return e;
}

function top(map, n, by = 'plays') {
  return [...map.values()]
    .sort((a, b) => b[by] - a[by] || b.seconds - a.seconds)
    .slice(0, n)
    .map(({ seconds, ...rest }) => ({ ...rest, minutes: min(seconds) }));
}

// "A, B & C" -> ["A", "B", "C"]. YouTube Music joins artists with commas and a
// localized "and" before the last one ("&" in English, "і" in Ukrainian, "и" in
// Russian).
const JOINERS = /\s*,\s+|\s+(?:&|і|и)\s+/u;

/**
 * Returns meta -> list of artists. Exact lists recorded from the player bar
 * (meta.as) win. Otherwise the artist string is split, but names that exact
 * lists have shown to be one artist ("Simon & Garfunkel", "Earth, Wind & Fire")
 * are kept whole.
 */
export function artistSplitter(tracks) {
  const known = new Set();
  for (const m of Object.values(tracks)) for (const a of m.as || []) known.add(a);
  const whole = [...known].filter((n) => JOINERS.test(n)).sort((a, b) => b.length - a.length);
  const cache = new Map();

  return (m) => {
    if (m.as?.length) return m.as;
    const str = (m.a || '').trim() || '(unknown)';
    let out = cache.get(str);
    if (out) return out;
    let rest = str;
    whole.forEach((n, i) => { rest = rest.split(n).join(`\u0001${i}\u0001`); });
    out = rest.split(JOINERS)
      .map((part) => part.trim().replace(/\u0001(\d+)\u0001/g, (_, i) => whole[i]))
      .filter(Boolean);
    out = [...new Set(out)];
    cache.set(str, out);
    return out;
  };
}

export function yearsIn(plays) {
  return [...new Set(plays.map((p) => new Date(p.s).getFullYear()))].sort();
}

/**
 * @param all   raw storage object (its `settings` set the counting rule)
 * @param range { from: epochMs, to: epochMs } (to exclusive); omit for all time
 * @param limit size of top lists
 */
export function buildReport(all, range = {}, limit = 50) {
  const { plays, tracks } = splitStorage(all);
  const settings = readSettings(all.settings);
  const counts = (p) => isCounted(p, settings);
  const from = range.from ?? -Infinity;
  const to = range.to ?? Infinity;
  const meta = (id) => tracks[id] || { t: id, a: '(unknown)', al: '' };
  const artistsOf = artistSplitter(tracks);

  // First-ever appearance, over the whole history, for "discoveries".
  const firstArtist = new Map();
  const firstTrack = new Map();
  for (const p of plays) {
    if (!counts(p)) continue;
    for (const a of artistsOf(meta(p.id))) if (!firstArtist.has(a)) firstArtist.set(a, p.s);
    if (!firstTrack.has(p.id)) firstTrack.set(p.id, p.s);
  }

  const byTrack = new Map();
  const byArtist = new Map();
  const byAlbum = new Map();
  const byDay = new Map();
  const byMonth = new Map();
  const trackDay = new Map(); // `${day}|${id}` -> plays
  const byHour = Array(24).fill(0);
  const byWeekday = Array(7).fill(0);
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  let totalSec = 0, counted = 0, skipped = 0, turnedUp = 0, first = null, last = null;
  let likedPlays = 0, ratedPlays = 0;
  // On loop: the same track counted back to back, with no other counted play
  // in between and no long break.
  let loop = null, prevCounted = null, longestLoop = null;

  for (const p of plays) {
    if (p.s < from || p.s >= to) continue;
    const m = meta(p.id);
    const ok = counts(p);
    const d = new Date(p.s);
    const wd = (d.getDay() + 6) % 7;
    const h = d.getHours();
    const day = dayKey(d);

    totalSec += p.l;
    if (ok) counted++; else skipped++;
    first ??= p.s;
    last = p.s;

    const te = bump(byTrack, p.id, p.l, ok,
      { id: p.id, title: m.t, artist: m.a, album: m.al, art: m.art || null, like: m.lk || null, turnedUp: 0, loops: 0, longestLoop: 0 });
    if (p.u) { te.turnedUp++; turnedUp++; }
    if (ok && m.lk) { ratedPlays++; if (m.lk === 'liked') likedPlays++; }
    if (ok) {
      const gap = prevCounted ? p.s - (prevCounted.s + prevCounted.l * 1000) : Infinity;
      if (loop && prevCounted.id === p.id && gap < LOOP_GAP_MS) {
        loop.times++;
        te.loops++; // repeats after the first play
      } else {
        loop = { id: p.id, times: 1, date: day };
      }
      te.longestLoop = Math.max(te.longestLoop, loop.times);
      if (loop.times > 1 && loop.times > (longestLoop?.times || 0)) longestLoop = { ...loop };
      prevCounted = p;
    }
    // A play counts in full for every artist on the track.
    for (const a of artistsOf(m)) bump(byArtist, a, p.l, ok, { artist: a });
    if (m.al) bump(byAlbum, m.a + '\u0000' + m.al, p.l, ok, { album: m.al, artist: m.a, art: m.art || null });
    bump(byDay, day, p.l, ok, { date: day });
    bump(byMonth, monthKey(d), p.l, ok, { month: monthKey(d) });
    byHour[h] += p.l;
    byWeekday[wd] += p.l;
    heat[wd][h] += p.l;
    if (ok) trackDay.set(day + '|' + p.id, (trackDay.get(day + '|' + p.id) || 0) + 1);
  }

  // Longest streak of consecutive days with at least one counted play.
  const days = [...byDay.values()].filter((e) => e.plays > 0).map((e) => e.date).sort();
  let streak = { days: 0, from: null, to: null };
  for (let i = 0, run = 0, start = null; i < days.length; i++) {
    const prev = i && new Date(days[i - 1] + 'T12:00');
    const curr = new Date(days[i] + 'T12:00');
    if (i && Math.round((curr - prev) / 864e5) === 1) run++;
    else { run = 1; start = days[i]; }
    if (run > streak.days) streak = { days: run, from: start, to: days[i] };
  }

  const inRange = (t) => t >= from && t < to;
  const newArtists = new Set([...firstArtist].filter(([, t]) => inRange(t)).map(([a]) => a));
  const newTracks = new Set([...firstTrack].filter(([, t]) => inRange(t)).map(([id]) => id));

  const repeatDay = [...trackDay].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1])[0];
  const topDay = [...byDay.values()].sort((a, b) => b.seconds - a.seconds)[0];

  return {
    generatedAt: new Date().toISOString(),
    countRule: { percent: settings.countPercent, minutes: settings.countMinutes },
    period: {
      from: Number.isFinite(from) ? new Date(from).toISOString() : null,
      to: Number.isFinite(to) ? new Date(to).toISOString() : null,
      firstPlay: first && new Date(first).toISOString(),
      lastPlay: last && new Date(last).toISOString()
    },
    totals: {
      minutes: min(totalSec),
      hours: Math.round(totalSec / 360) / 10,
      plays: counted,
      skips: skipped,
      skipRate: counted + skipped ? Math.round((skipped / (counted + skipped)) * 1000) / 10 : 0,
      uniqueTracks: byTrack.size,
      uniqueArtists: byArtist.size,
      uniqueAlbums: byAlbum.size,
      activeDays: days.length,
      avgMinutesPerActiveDay: days.length ? min(totalSec / days.length) : 0,
      newArtists: newArtists.size,
      newTracks: newTracks.size,
      turnedUp,
      likedTracks: [...byTrack.values()].filter((t) => t.like === 'liked').length,
      // Share of counted plays that were liked tracks, among tracks whose like
      // status is known; null until the extension has seen any.
      likedPlayShare: ratedPlays ? Math.round((likedPlays / ratedPlays) * 1000) / 10 : null
    },
    highlights: {
      longestStreak: streak,
      biggestDay: topDay ? { date: topDay.date, minutes: min(topDay.seconds), plays: topDay.plays } : null,
      onRepeat: repeatDay
        ? { date: repeatDay[0].split('|')[0], ...pick(byTrack.get(repeatDay[0].split('|')[1])), playsThatDay: repeatDay[1] }
        : null,
      longestLoop: longestLoop
        ? { ...pick(byTrack.get(longestLoop.id)), times: longestLoop.times, date: longestLoop.date }
        : null,
      peakHour: byHour.indexOf(Math.max(...byHour)),
      peakWeekday: WEEKDAYS[byWeekday.indexOf(Math.max(...byWeekday))]
    },
    topTracks: top(byTrack, limit),
    topArtists: top(byArtist, limit),
    topArtistsByMinutes: top(byArtist, limit, 'seconds'),
    topAlbums: top(byAlbum, limit),
    discoveries: top(new Map([...byArtist].filter(([a]) => newArtists.has(a))), limit, 'seconds'),
    mostSkipped: top(byTrack, 20, 'skips').filter((t) => t.skips > 0),
    // Tracks whose volume you raised while they played.
    turnedUp: top(byTrack, 20, 'turnedUp').filter((t) => t.turnedUp > 0),
    // Tracks you played back to back, by number of repeats.
    onLoop: top(byTrack, 20, 'loops').filter((t) => t.loops > 0),
    // Played a lot, never liked; and disliked yet still played.
    neverLiked: top(new Map([...byTrack].filter(([, t]) => t.like === 'unrated')), 20).filter((t) => t.plays > 0),
    dislikedButPlayed: top(new Map([...byTrack].filter(([, t]) => t.like === 'disliked')), 20).filter((t) => t.plays > 0),
    timeline: {
      byMonth: [...byMonth.values()].sort((a, b) => (a.month < b.month ? -1 : 1))
        .map((e) => ({ month: e.month, minutes: min(e.seconds), plays: e.plays })),
      byDay: [...byDay.values()].sort((a, b) => (a.date < b.date ? -1 : 1))
        .map((e) => ({ date: e.date, minutes: min(e.seconds), plays: e.plays })),
      minutesByHour: byHour.map(min),
      minutesByWeekday: Object.fromEntries(WEEKDAYS.map((w, i) => [w, min(byWeekday[i])])),
      heatmapWeekdayHour: Object.fromEntries(WEEKDAYS.map((w, i) => [w, heat[i].map(min)]))
    }
  };
}

function pick(t) {
  return t ? { id: t.id, title: t.title, artist: t.artist } : {};
}
