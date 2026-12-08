'use strict';
// Runs on music.youtube.com and records what is actually played.
//
// Energy budget: no polling, no MutationObserver. Media events don't bubble,
// but they do pass through `document` in the capture phase, so a handful of
// listeners is enough. While paused this script does nothing at all; while
// playing it wakes once a minute to checkpoint the current play to storage.
//
// Storage layout (browser.storage.local):
//   p:<start36>-<rand>  { s: startEpochMs, id, d: durationSec, l: listenedSec }
//   t:<id>              { t: title, a: artist, al: album, art: artworkUrl }

const CHECKPOINT_MS = 60_000;
const META_DELAY_MS = 3_000;

let cur = null;      // current play: { key, id, s, d, l, meta, ended }
let segStart = 0;    // performance.now() when the current playing segment began, 0 if not playing
let checkpointTimer = 0;
let metaTimer = 0;

const tabTag = Math.random().toString(36).slice(2, 6);

function page(obj) {
  // Firefox content scripts see page objects through Xray wrappers; page-defined
  // functions and plain objects are only reachable via wrappedJSObject.
  return (obj && obj.wrappedJSObject) || obj;
}

function player() {
  return document.getElementById('movie_player');
}

function isMainMedia(el) {
  if (!(el instanceof HTMLMediaElement)) return false;
  const p = player();
  return !p || p.contains(el);
}

function isAd() {
  const p = player();
  return !!(p && p.classList.contains('ad-showing'));
}

function currentVideoId() {
  try {
    const data = page(player())?.getVideoData?.();
    if (data && data.video_id) return String(data.video_id);
  } catch (_) { /* player API not ready */ }
  return new URLSearchParams(location.search).get('v');
}

function readMeta() {
  try {
    const m = navigator.mediaSession && navigator.mediaSession.metadata;
    if (!m || !m.title) return null;
    let art = '';
    const list = page(m).artwork;
    if (list && list.length) art = String(list[list.length - 1].src || '');
    return { t: String(m.title), a: String(m.artist || ''), al: String(m.album || ''), art };
  } catch (_) {
    return null;
  }
}

function save() {
  if (!cur || cur.l < 1) return;
  const items = {
    [cur.key]: { s: cur.s, id: cur.id, d: cur.d, l: Math.round(cur.l) }
  };
  if (cur.meta) items['t:' + cur.id] = cur.meta;
  browser.storage.local.set(items).catch(() => {});
}

function accumulate(stop) {
  if (!segStart || !cur) { if (stop) segStart = 0; return; }
  const now = performance.now();
  cur.l += (now - segStart) / 1000;
  segStart = stop ? 0 : now;
}

function scheduleCheckpoint() {
  clearTimeout(checkpointTimer);
  checkpointTimer = setTimeout(() => {
    if (!segStart) return;
    accumulate(false);
    refreshMeta();
    save();
    scheduleCheckpoint();
  }, CHECKPOINT_MS);
}

function refreshMeta() {
  // Only trust mediaSession while this track is still the one playing.
  if (!cur || currentVideoId() !== cur.id) return;
  const m = readMeta();
  if (m) cur.meta = m;
}

function finishPlay() {
  if (!cur) return;
  accumulate(true);
  save();
  clearTimeout(metaTimer);
  cur = null;
}

function startPlay(id, media) {
  finishPlay();
  const s = Date.now();
  cur = {
    key: 'p:' + s.toString(36) + '-' + tabTag,
    id,
    s,
    d: Number.isFinite(media.duration) ? Math.round(media.duration) : 0,
    l: 0,
    meta: null,
    ended: false
  };
  // mediaSession is updated a moment after the track switches; read it later.
  clearTimeout(metaTimer);
  metaTimer = setTimeout(refreshMeta, META_DELAY_MS);
}

function threshold(d) {
  return d > 0 ? Math.min(d / 2, 240) : 30;
}

function onPlaying(e) {
  const media = e.target;
  if (!isMainMedia(media) || isAd()) return;
  const id = currentVideoId();
  if (!id) return;

  const replay = cur && cur.id === id && media.currentTime < 3 && cur.l >= threshold(cur.d);
  if (!cur || cur.id !== id || cur.ended || replay) startPlay(id, media);
  if (!cur.d && Number.isFinite(media.duration)) cur.d = Math.round(media.duration);

  segStart = performance.now();
  scheduleCheckpoint();
}

function onStop(e) {
  if (!isMainMedia(e.target) || !cur) return;
  clearTimeout(checkpointTimer);
  accumulate(true);
  if (e.type === 'ended') {
    refreshMeta();
    cur.ended = true;
    save();
  } else if (e.type === 'pause') {
    refreshMeta();
    save();
  }
}

document.addEventListener('playing', onPlaying, true);
for (const type of ['pause', 'waiting', 'ended', 'emptied', 'loadstart']) {
  document.addEventListener(type, onStop, true);
}
window.addEventListener('pagehide', finishPlay);
