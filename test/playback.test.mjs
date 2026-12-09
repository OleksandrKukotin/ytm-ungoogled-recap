// Runs content.js against a simulated YouTube Music player: a fake clock,
// media events fired by hand and a stand-in for browser.storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../content.js', import.meta.url), 'utf8');
const coverSrc = fs.readFileSync(new URL('../cover.js', import.meta.url), 'utf8');
const logSrc = fs.readFileSync(new URL('../log.js', import.meta.url), 'utf8');
const quiet = { debug() {}, info() {}, warn() {}, error() {}, log() {} };

function harness(tracks, { bar = null, art = null, extra = {} } = {}) {
  let now = 5000;
  const timers = [];
  const handlers = {};
  const store = {};
  class HTMLMediaElement {}
  const media = Object.assign(new HTMLMediaElement(), { currentTime: 0, duration: 9999, muted: false, volume: 1, paused: false });
  const st = { ti: 0, pos: 0, vol: 50, muted: false };
  const player = {
    classList: { contains: () => false },
    contains: (el) => el === media,
    querySelector: () => media,
    getVideoData: () => ({ video_id: tracks[st.ti].id }),
    getCurrentTime: () => st.pos,
    getDuration: () => tracks[st.ti].d,
    getVolume: () => st.vol,
    isMuted: () => st.muted,
  };
  const ctx = {
    console: quiet, Math, Number, String, Object, URL, URLSearchParams, HTMLMediaElement, Promise, Set,
    Date: class extends Date { static now() { return 1.8e12 + now; } },
    performance: { now: () => now },
    setTimeout: (f, ms) => { timers.push({ at: now + ms, f }); return timers.length; },
    clearTimeout: (i) => { if (timers[i - 1]) timers[i - 1].f = null; },
    document: {
      addEventListener: (t, f) => (handlers[t] = f),
      getElementById: () => player,
      querySelector: (sel) => (sel === 'ytmusic-player-bar' && bar ? bar(st, tracks) : null),
    },
    window: { addEventListener: () => {} },
    location: { search: '' },
    navigator: { mediaSession: { get metadata() { return { title: 'T-' + tracks[st.ti].id, artist: 'X', album: '', artwork: art ? [{ src: art(tracks[st.ti]) }] : [] }; } } },
    browser: { storage: { local: {
      set: (o) => (Object.assign(store, o), Promise.resolve()),
      get: (k) => Promise.resolve(k in store ? { [k]: store[k] } : {}),
    } } },
    ...extra,
  };
  vm.createContext(ctx);
  vm.runInContext(logSrc, ctx);
  vm.runInContext(coverSrc, ctx);
  vm.runInContext(src, ctx);
  const fire = (type, target = media) => handlers[type]({ type, target });
  const tick = (sec, { loop = false } = {}) => {
    for (let i = 0; i < sec * 4; i++) {
      now += 250;
      st.pos += 0.25;
      if (st.pos >= tracks[st.ti].d) {
        if (loop) st.pos = 0;
        else if (st.ti < tracks.length - 1) { st.ti++; st.pos = 0; } // gapless autoplay, no events
      }
      for (const t of timers) if (t.f && t.at <= now) { const f = t.f; t.f = null; f(); }
      fire('timeupdate');
    }
  };
  const plays = () => Object.entries(store).filter(([k]) => k.startsWith('p:')).map(([, v]) => v);
  const mute = (on) => { st.muted = on; media.muted = on; fire('volumechange'); };
  const logged = () => Object.entries(store).filter(([k]) => k.startsWith('l:')).flatMap(([, v]) => v.e);
  return { fire, tick, st, plays, store, mute, logged, clock: () => 1.8e12 + now };
}

test('gapless autoplay splits tracks', () => {
  const h = harness([{ id: 'A', d: 200 }, { id: 'B', d: 180 }, { id: 'C', d: 240 }]);
  h.fire('playing'); h.tick(480); h.fire('pause');
  assert.deepEqual(h.plays().map((x) => [x.id, x.l]), [['A', 200], ['B', 180], ['C', 100]]);
});

test('muted time is not counted', () => {
  const h = harness([{ id: 'A', d: 200 }, { id: 'B', d: 100 }]);
  h.fire('playing'); h.tick(70);
  h.mute(true); h.tick(60);
  h.mute(false); h.tick(70 + 50); h.fire('pause');
  assert.deepEqual(h.plays().map((x) => [x.id, x.l]), [['A', 140], ['B', 50]]);
});

test('repeat-one loops become separate plays', () => {
  const h = harness([{ id: 'L', d: 100 }]);
  h.fire('playing'); h.tick(300, { loop: true }); h.fire('pause');
  const p = h.plays();
  assert.equal(p.length, 3);
  assert.ok(p.every((x) => Math.abs(x.l - 100) <= 3));
});

test('turned up, but not in the first seconds or when unmuting from 0', () => {
  const h = harness([{ id: 'A', d: 100 }, { id: 'B', d: 100 }, { id: 'C', d: 100 }]);
  h.fire('playing'); h.tick(1); h.st.vol = 80; h.fire('volumechange');          // A: grace period
  h.tick(99 + 30); h.st.vol = 95; h.fire('volumechange');                        // B: turned up
  h.tick(70 + 20); h.st.vol = 0; h.fire('volumechange'); h.tick(5);              // C: slider to 0…
  h.st.vol = 60; h.fire('volumechange'); h.tick(60); h.fire('pause');            // …and back up
  const p = h.plays();
  assert.deepEqual(p.map((x) => [x.id, x.u || 0]), [['A', 0], ['B', 1], ['C', 0]]);
  assert.equal(p[2].l, 80); // 5 s at volume 0 not counted
});

test('injected mid-track: credits what already played and keeps the real start', () => {
  // The extension updates while track F plays at 50 s; no `playing` event comes.
  const h = harness([{ id: 'F', d: 201 }, { id: 'G', d: 150 }]);
  h.st.pos = 50;
  const trackStart = h.clock() - 50_000;
  h.tick(30); h.mute(true); h.tick(60); h.mute(false); h.tick(61 + 40);
  h.st.vol = 70; h.fire('volumechange'); h.tick(20); h.fire('pause');
  const [f, g] = h.plays();
  assert.equal(f.id, 'F');
  assert.ok(Math.abs(f.l - (50 + 30 + 61)) <= 1, `F listened ${f.l}`);
  assert.ok(Math.abs(f.s - trackStart) <= 1000, 'F keeps its real start time');
  assert.equal(g.id, 'G');
  assert.equal(g.u, 1);
});

test('player bar: exact artists and like status, re-read after a like click', () => {
  let status = 'INDIFFERENT';
  const el = (text) => ({ textContent: text });
  const bar = (st, tracks) => ({
    querySelector: (sel) => {
      if (sel === '.title') return el('T-' + tracks[st.ti].id);
      if (sel === 'ytmusic-like-button-renderer') return { getAttribute: () => status };
      return null;
    },
    querySelectorAll: () => [el('Курган & Agregat')],
  });
  const h = harness([{ id: 'S', d: 232 }], { bar });
  h.fire('playing'); h.tick(65); // the first checkpoint saves the track's meta
  assert.deepEqual([...h.store['t:S'].as], ['Курган & Agregat']); // copy: the array comes from the vm realm
  assert.equal(h.store['t:S'].lk, 'unrated');
  status = 'LIKE';
  h.fire('click', { closest: (sel) => sel === 'ytmusic-like-button-renderer' });
  h.tick(1);
  assert.equal(h.store['t:S'].lk, 'liked');
});

test('covers: one small copy per album image, fetched without cookies', async () => {
  const fetched = [];
  const draws = [];
  const extra = {
    fetch: async (url, opts) => { fetched.push([url, opts.credentials, opts.referrerPolicy]); return { ok: true, blob: async () => ({ w: 640, h: 480 }) }; },
    createImageBitmap: async (b) => ({ width: b.w, height: b.h, close() {} }),
    OffscreenCanvas: class { getContext() { return { drawImage: (...a) => draws.push(a) }; } async convertToBlob() { return 'blob'; } },
    FileReader: class { readAsDataURL() { this.result = 'data:image/webp;base64,AAAA'; this.onload(); } },
  };
  const art = (t) => (t.id === 'V'
    ? 'https://i.ytimg.com/vi/V/sddefault.jpg?sqp=abc'
    : 'https://yt3.googleusercontent.com/ALBUM=w544-h544-l90-rj');
  const h = harness([{ id: 'A', d: 100 }, { id: 'B', d: 100 }, { id: 'V', d: 100 }], { art, extra });
  const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
  h.fire('playing');
  for (let i = 0; i < 300; i++) { h.tick(1); await flush(); }
  h.fire('pause');
  assert.deepEqual(fetched, [
    ['https://yt3.googleusercontent.com/ALBUM=w120-h120-l90-rj', 'omit', 'no-referrer'], // A and B share it
    ['https://i.ytimg.com/vi/V/sddefault.jpg?sqp=abc', 'omit', 'no-referrer'],
  ]);
  assert.equal(h.store['c:https://yt3.googleusercontent.com/ALBUM'], 'data:image/webp;base64,AAAA');
  assert.equal(h.store['c:https://i.ytimg.com/vi/V/sddefault.jpg'], 'data:image/webp;base64,AAAA');
  // The video thumbnail is cropped to the middle of its 16:9 picture: 360 px square.
  assert.deepEqual(draws[1].slice(1, 5), [140, 60, 360, 360]);
});

test('the debug log follows playback', () => {
  const h = harness([{ id: 'A', d: 200 }, { id: 'B', d: 180 }]);
  h.fire('playing'); h.tick(60);
  h.mute(true); h.tick(10); h.mute(false);
  h.tick(200); h.fire('pause'); h.tick(10);
  const msgs = h.logged().map((e) => e[2]);
  for (const m of ['loaded', 'play start', 'sound off, not counting', 'sound on, counting', 'track switch', 'play end', 'pause']) {
    assert.ok(msgs.includes(m), m);
  }
  const sw = h.logged().find((e) => e[2] === 'track switch')[3];
  assert.equal(sw.from, 'A');
  assert.equal(sw.to, 'B');
  assert.ok(!msgs.includes('listened longer than the track'));
  // the log never holds titles
  assert.ok(!JSON.stringify(h.logged()).includes('T-A'));
});
