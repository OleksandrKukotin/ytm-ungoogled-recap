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
const SWITCH_CHECK_MS = 2_000;

let cur = null;      // current play: { key, id, s, d, l, meta, ended }
let segStart = 0;    // performance.now() when the current playing segment began, 0 if not playing
let checkpointTimer = 0;
let metaTimer = 0;
let lastSwitchCheck = 0;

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

// Position and duration within the current track. The YouTube player API is
// track-relative; the <video> element may not be when tracks play gaplessly.
function trackTime(media) {
  try {
    const t = page(player())?.getCurrentTime?.();
    if (Number.isFinite(t)) return t;
  } catch (_) { /* fall through */ }
  return media.currentTime || 0;
}

function trackDuration(media) {
  try {
    const d = page(player())?.getDuration?.();
    if (Number.isFinite(d) && d > 0) return Math.round(d);
  } catch (_) { /* fall through */ }
  return Number.isFinite(media.duration) ? Math.round(media.duration) : 0;
}

function readMeta() {
  try {
    const m = navigator.mediaSession && navigator.mediaSession.metadata;
    if (!m || !m.title) return null;
    let art = '';
    const list = page(m).artwork;
    if (list && list.length) art = String(list[list.length - 1].src || '');
    const meta = { t: String(m.title), a: String(m.artist || ''), al: String(m.album || ''), art };
    const as = readArtists(meta.t);
    if (as) meta.as = as;
    return meta;
  } catch (_) {
    return null;
  }
}

// The player bar links every artist to its channel separately, which is exact
// where splitting the "A, B & C" string is a guess. Only trusted when the bar
// shows the same title as mediaSession, i.e. it has caught up with the track.
function readArtists(title) {
  try {
    const bar = document.querySelector('ytmusic-player-bar');
    if (!bar) return null;
    const shown = bar.querySelector('.title')?.textContent?.trim();
    if (shown !== title) return null;
    const names = [...bar.querySelectorAll('.byline a[href*="channel/"]')]
      .map((a) => a.textContent.trim())
      .filter(Boolean);
    return names.length ? [...new Set(names)] : null;
  } catch (_) {
    return null; // page layout changed: fall back to splitting the string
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
  const media = player()?.querySelector('video');
  if (media) cur.d = trackDuration(media) || cur.d;
}

function finishPlay() {
  if (!cur) return;
  accumulate(true);
  save();
  clearTimeout(metaTimer);
  cur = null;
}

function startPlay(id, media, alreadyPlayed = 0) {
  finishPlay();
  const s = Date.now() - Math.round(alreadyPlayed * 1000);
  cur = {
    key: 'p:' + s.toString(36) + '-' + tabTag,
    id,
    s,
    d: trackDuration(media),
    l: alreadyPlayed,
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

  const replay = cur && cur.id === id && trackTime(media) < 3 && cur.l >= threshold(cur.d);
  if (!cur || cur.id !== id || cur.ended || replay) startPlay(id, media);
  if (!cur.d) cur.d = trackDuration(media);

  segStart = lastSwitchCheck = performance.now();
  scheduleCheckpoint();
}

// Autoplay and gapless playback move to the next track without pausing, so no
// `playing` event fires. `timeupdate` fires anyway while playing; every couple
// of seconds compare the track ID, and give the seconds already heard of the
// new track to the new play rather than the old one.
function onTimeUpdate(e) {
  if (!segStart || !cur) return;
  const now = performance.now();
  if (now - lastSwitchCheck < SWITCH_CHECK_MS) return;
  lastSwitchCheck = now;

  const media = e.target;
  if (!isMainMedia(media) || isAd()) return;
  const id = currentVideoId();
  if (!id || id === cur.id) return;

  accumulate(true);
  const into = Math.max(0, Math.min(trackTime(media), cur.l, SWITCH_CHECK_MS / 1000 + 1));
  cur.l -= into;
  startPlay(id, media, into);
  segStart = now;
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
document.addEventListener('timeupdate', onTimeUpdate, true);
for (const type of ['pause', 'waiting', 'ended', 'emptied', 'loadstart']) {
  document.addEventListener(type, onStop, true);
}
window.addEventListener('pagehide', finishPlay);
