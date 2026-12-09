import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artistSplitter, buildReport, exportStatus, readSettings, splitStorage, tombstoneKey } from '../stats.js';
import '../cover.js';
const { YTMCover } = globalThis;

const at = (h, m, s = 0) => new Date(2026, 11, 9, h, m, s).getTime();

test('report totals, skips and discoveries', () => {
  const all = {
    't:a1': { t: 'Song A', a: 'Okean Elzy', al: 'Album 1' },
    't:b1': { t: 'Song B', a: 'DakhaBrakha', al: 'Alambari' },
    't:c1': { t: 'Song C', a: 'Kalush', al: '' },
    'p:1-x': { s: new Date('2025-12-30T10:00').getTime(), id: 'c1', d: 200, l: 200 }, // previous year
    'p:2-x': { s: new Date('2026-03-01T09:00').getTime(), id: 'a1', d: 240, l: 240 },
    'p:3-x': { s: new Date('2026-03-02T09:05').getTime(), id: 'a1', d: 240, l: 130 },
    'p:4-x': { s: new Date('2026-03-03T21:00').getTime(), id: 'b1', d: 300, l: 20 },  // skip
    'p:5-x': { s: new Date('2026-03-03T21:01').getTime(), id: 'b1', d: 600, l: 260 }, // 4-minute rule
    'p:6-x': { s: new Date('2026-03-05T23:00').getTime(), id: 'c1', d: 200, l: 100 },
  };
  const r = buildReport(all, { from: new Date(2026, 0, 1).getTime(), to: new Date(2027, 0, 1).getTime() });
  assert.equal(r.totals.plays, 4);
  assert.equal(r.totals.skips, 1);
  assert.deepEqual(r.highlights.longestStreak, { days: 3, from: '2026-03-01', to: '2026-03-03' });
  assert.deepEqual(r.discoveries.map((a) => a.artist).sort(), ['DakhaBrakha', 'Okean Elzy']); // Kalush first heard in 2025
  assert.equal(r.highlights.onRepeat, null); // needs 2+ plays of a track in one day
});

test('artist splitting', () => {
  const split = artistSplitter({
    x1: { a: 'Simon & Garfunkel', as: ['Simon & Garfunkel'] },
    x2: { a: 'Earth, Wind & Fire', as: ['Earth, Wind & Fire'] },
    x3: { a: 'Курган & Agregat', as: ['Курган & Agregat'] },
  });
  const cases = [
    ['milet і MAN WITH A MISSION', ['milet', 'MAN WITH A MISSION']],
    ['Jun Senoue, NateWantsToBattle, SEGA GAME MUSIC і SEGA SOUND TEAM',
      ['Jun Senoue', 'NateWantsToBattle', 'SEGA GAME MUSIC', 'SEGA SOUND TEAM']],
    ['A & B', ['A', 'B']],
    ['A, B и C', ['A', 'B', 'C']],
    ['Simon & Garfunkel', ['Simon & Garfunkel']],
    ['Simon & Garfunkel & Someone', ['Simon & Garfunkel', 'Someone']],
    ['Earth, Wind & Fire і Okean Elzy', ['Earth, Wind & Fire', 'Okean Elzy']],
    ['Курган & Agregat', ['Курган & Agregat']],
    ['Tyler,The Creator', ['Tyler,The Creator']], // no space after the comma
    ['', ['(unknown)']],
  ];
  for (const [input, expected] of cases) assert.deepEqual(split({ a: input }), expected, input);
  assert.deepEqual(split({ a: 'whatever', as: ['X', 'Y'] }), ['X', 'Y']);
});

test('a collaboration counts for every artist', () => {
  const r = buildReport({
    't:a': { t: 'Koi Kogare', a: 'milet і MAN WITH A MISSION', al: 'S' },
    't:b': { t: 'Inside you', a: 'milet', al: 'S2' },
    'p:1-x': { s: Date.UTC(2026, 0, 2), id: 'a', d: 200, l: 200 },
    'p:2-x': { s: Date.UTC(2026, 0, 3), id: 'b', d: 200, l: 200 },
  });
  assert.deepEqual(r.topArtists.map((a) => [a.artist, a.plays]), [['milet', 2], ['MAN WITH A MISSION', 1]]);
  assert.equal(r.totals.uniqueArtists, 2);
});

test('turned up', () => {
  const r = buildReport({
    't:a': { t: 'Koi', a: 'milet' },
    'p:1-x': { s: 1, id: 'a', d: 100, l: 100, u: 1 },
    'p:2-x': { s: 2e6, id: 'a', d: 100, l: 100 },
  });
  assert.equal(r.totals.turnedUp, 1);
  assert.deepEqual(r.turnedUp.map((t) => [t.title, t.turnedUp, t.plays]), [['Koi', 1, 2]]);
});

const sample = {
  't:a': { t: 'Ptaha Fred', a: 'The Unsleeping', lk: 'liked' },
  't:b': { t: 'Other', a: 'X', lk: 'unrated' },
  't:c': { t: 'Meh', a: 'Y', lk: 'disliked' },
  't:d': { t: 'Old', a: 'Z' }, // like status unknown
  // The extension updated mid-track: the old instance saved 60 s, the new one
  // credited the track from its start.
  'p:aaa-old1': { s: at(10, 0, 0), id: 'a', d: 201, l: 60 },
  'p:aab-new2': { s: at(10, 0, 4), id: 'a', d: 201, l: 201, u: 1 },
  // b three times in a row, then c, then b again.
  'p:b1-new2': { s: at(10, 4), id: 'b', d: 100, l: 100 },
  'p:b2-new2': { s: at(10, 6), id: 'b', d: 100, l: 100 },
  'p:b3-new2': { s: at(10, 8), id: 'b', d: 100, l: 100 },
  'p:c1-new2': { s: at(10, 10), id: 'c', d: 100, l: 100 },
  'p:b4-new2': { s: at(10, 12), id: 'b', d: 100, l: 100 },
  // A replay 5 s apart within one instance stays two plays.
  'p:d1-new2': { s: at(11, 0, 0), id: 'd', d: 100, l: 3 },
  'p:d2-new2': { s: at(11, 0, 5), id: 'd', d: 100, l: 100 },
};

test('one playback recorded by two script instances is merged', () => {
  const { plays } = splitStorage(sample);
  assert.deepEqual(plays.filter((p) => p.id === 'a').map((p) => [p.l, p.u]), [[201, 1]]);
  assert.equal(plays.filter((p) => p.id === 'd').length, 2);
});

test('on loop', () => {
  const r = buildReport(sample);
  assert.equal(r.totals.plays, 7);
  assert.equal(r.totals.skips, 1);
  assert.deepEqual([r.highlights.longestLoop.title, r.highlights.longestLoop.times], ['Other', 3]);
  assert.deepEqual(r.onLoop.map((t) => [t.title, t.loops, t.longestLoop]), [['Other', 2, 3]]);
});

test('like status', () => {
  const r = buildReport(sample);
  assert.equal(r.totals.likedTracks, 1);
  assert.equal(r.totals.likedPlayShare, Math.round((1 / 6) * 1000) / 10); // 1 liked of 6 rated plays
  assert.deepEqual(r.neverLiked.map((t) => [t.title, t.plays]), [['Other', 4]]);
  assert.deepEqual(r.dislikedButPlayed.map((t) => t.title), ['Meh']);
  assert.equal(buildReport({ 't:a': { t: 'x', a: 'y' }, 'p:1-x': { s: 1, id: 'a', d: 10, l: 10 } }).totals.likedPlayShare, null);
});

test('deleted plays stay deleted, and a merged play knows both records', () => {
  const t0 = Date.UTC(2026, 11, 9, 9);
  const all = {
    't:a': { t: 'A', a: 'X', al: '' },
    'p:1-aaaa': { s: t0, id: 'a', d: 200, l: 90 },          // old script instance…
    'p:2-bbbb': { s: t0 + 2000, id: 'a', d: 200, l: 200 },  // …and the new one, same play
    'p:3-aaaa': { s: t0 + 600_000, id: 'a', d: 200, l: 200 },
    'p:4-aaaa': { s: t0 + 900_000, id: 'a', d: 200, l: 200 },
  };
  assert.deepEqual(splitStorage(all).plays.map((p) => p.keys), [['p:1-aaaa', 'p:2-bbbb'], ['p:3-aaaa'], ['p:4-aaaa']]);
  assert.equal(tombstoneKey('p:3-aaaa'), 'd:3-aaaa');
  // Deleted, then saved again by the player (or re-imported): still gone.
  all['d:3-aaaa'] = { at: t0 + 1e6 };
  assert.deepEqual(splitStorage(all).plays.map((p) => p.keys[0]), ['p:1-aaaa', 'p:4-aaaa']);
  assert.equal(buildReport(all).totals.plays, 2);
});

test('cover keys and download URLs', () => {
  const album = 'https://yt3.googleusercontent.com/r_Du-x9=w544-h544-l90-rj';
  assert.equal(YTMCover.key(album), 'c:https://yt3.googleusercontent.com/r_Du-x9');
  assert.equal(YTMCover.key('https://yt3.googleusercontent.com/r_Du-x9=w60-h60-l90-rj'), YTMCover.key(album));
  assert.equal(YTMCover.fetchUrl(album), 'https://yt3.googleusercontent.com/r_Du-x9=w120-h120-l90-rj');
  assert.equal(YTMCover.key('https://i.ytimg.com/vi/oPEM/sddefault.jpg?sqp=-oay&rs=AOn'), 'c:https://i.ytimg.com/vi/oPEM/sddefault.jpg');
  assert.equal(YTMCover.key(''), null);
  assert.equal(YTMCover.key('http://example.com/a.jpg'), null);
  assert.equal(YTMCover.key('not a url'), null);
  assert.deepEqual(YTMCover.crop(album, 120, 120), { x: 0, y: 0, side: 120 });
});

test('the counting rule follows the settings, for the whole history', () => {
  const all = {
    't:a': { t: 'A', a: 'X', al: '' },
    'p:1-x': { s: Date.UTC(2025, 5, 1), id: 'a', d: 600, l: 200 }, // 33% / 3:20
    'p:2-x': { s: Date.UTC(2026, 5, 1), id: 'a', d: 200, l: 120 }, // 60%
    'p:3-x': { s: Date.UTC(2026, 5, 2), id: 'a', d: 0, l: 31 },    // unknown length
  };
  assert.equal(buildReport(all).totals.plays, 2); // default: 50% or 4 min
  all.settings = { countPercent: 70, countMinutes: 3 };
  const r = buildReport(all);
  assert.deepEqual([r.totals.plays, r.totals.skips], [2, 1]); // 3 min caught p:1, 60% is now a skip
  assert.deepEqual(r.countRule, { percent: 70, minutes: 3 });
});

test('settings are validated', () => {
  assert.deepEqual(readSettings(undefined), { countPercent: 50, countMinutes: 4, exportEveryDays: 30 });
  assert.deepEqual(readSettings({ countPercent: 500, countMinutes: -1, exportEveryDays: 3 }),
    { countPercent: 100, countMinutes: 0.5, exportEveryDays: 30 });
  assert.deepEqual(readSettings({ countPercent: 'x', exportEveryDays: 0 }),
    { countPercent: 50, countMinutes: 4, exportEveryDays: 0 });
});

test('export reminder', () => {
  const day = 864e5, now = Date.UTC(2026, 11, 9);
  const all = { 'p:1-x': { s: now - 40 * day, id: 'a', d: 100, l: 100 } };
  assert.deepEqual(exportStatus(all, now), { due: true, since: now - 40 * day, days: 40, every: 30 }); // never exported
  all.lastExport = now - 10 * day;
  assert.equal(exportStatus(all, now).due, false);
  all.settings = { exportEveryDays: 7 };
  assert.equal(exportStatus(all, now).due, true);
  all.settings = { exportEveryDays: 0 };
  assert.equal(exportStatus(all, now).due, false); // never remind
  assert.equal(exportStatus({}, now).due, false); // nothing recorded yet
});
