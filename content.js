'use strict';
// Runs on music.youtube.com and records what is actually played.
//
// Energy budget: no polling, no MutationObserver. Media events don't bubble,
// but they do pass through `document` in the capture phase, so a handful of
// listeners is enough. While paused this script does nothing at all; while
// playing it wakes once a minute to checkpoint the current play to storage.
// Time with the sound off (muted or volume 0) is not counted as listening.
//
// Storage layout (browser.storage.local):
//   p:<start36>-<rand>  { s: startEpochMs, id, d: durationSec, l: listenedSec, u?: 1 (turned up) }
//   t:<id>              { t: title, a: artist, as: [artists], al: album, art: artworkUrl,
//                         lk?: 'liked' | 'disliked' | 'unrated' }
//   c:<image URL>       small square cover, a data URL (see cover.js)
//   l:<start36>-<tab>   this tab's debug log (see log.js): track IDs and numbers
//
// Network: once per new album cover, a copy of the image YouTube Music is
// already showing is fetched from Google's image server, without cookies or
// referrer, so the recap page can show it offline. Nothing else is sent.

const CHECKPOINT_MS = 60_000;
const META_DELAY_MS = 3_000;
const SWITCH_CHECK_MS = 2_000;
const TURN_UP_MIN = 3;          // slider points (0-100) that count as "turned up"
const TURN_UP_GRACE_MS = 3_000; // ignore volume changes right after a track starts

let cur = null;      // current play: { key, id, s, d, l, meta, ended, up }
let isPlaying = false; // the media is playing, audible or not
let segStart = 0;    // performance.now() when the current audible segment began, 0 if not counting
let lastTrackTime = 0;
let lastVolume = null;
let checkpointTimer = 0;
let metaTimer = 0;
let lastSwitchCheck = 0;
let wasAudible = true;   // for the log only

const tabTag = Math.random().toString(36).slice(2, 6);
const NO_LOG = { info() {}, warn() {}, error() {}, flush() {} };
const log = globalThis.YTMLog ? globalThis.YTMLog.create('content', { tag: tabTag }) : NO_LOG;
const r1 = (x) => Math.round(x * 10) / 10;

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

// The player API reports the user's slider (0-100) and mute button; the
// <video> volume also moves with YouTube's loudness normalization, so it is
// only a fallback.
function sliderVolume(media) {
  try {
    const v = page(player())?.getVolume?.();
    if (Number.isFinite(v)) return v;
  } catch (_) { /* fall through */ }
  return media.volume * 100;
}

function audible(media) {
  if (media.muted || media.volume === 0) return false;
  try {
    if (page(player())?.isMuted?.()) return false;
  } catch (_) { /* fall through */ }
  return sliderVolume(media) > 0;
}

// Start or stop counting time to match whether the music can be heard.
function syncSegment(media) {
  const heard = audible(media);
  if (isPlaying && cur && heard !== wasAudible) {
    log.info(heard ? 'sound on, counting' : 'sound off, not counting', { muted: media.muted, vol: Math.round(sliderVolume(media)) });
    wasAudible = heard;
  }
  if (isPlaying && heard) {
    if (!segStart) segStart = performance.now();
  } else {
    accumulate(true);
  }
}

function readMeta() {
  try {
    const m = navigator.mediaSession && navigator.mediaSession.metadata;
    if (!m || !m.title) return null;
    let art = '';
    const list = page(m).artwork;
    if (list && list.length) art = String(list[list.length - 1].src || '');
    const meta = { t: String(m.title), a: String(m.artist || ''), al: String(m.album || ''), art };
    Object.assign(meta, readPlayerBar(meta.t));
    return meta;
  } catch (_) {
    return null;
  }
}

// The player bar links every artist to its channel separately, which is exact
// where splitting the "A, B & C" string is a guess, and it holds the like
// button. Only trusted when the bar shows the same title as mediaSession,
// i.e. it has caught up with the track.
let barWarned = false;
const LIKE_STATUS = { LIKE: 'liked', DISLIKE: 'disliked', INDIFFERENT: 'unrated' };

function readPlayerBar(title) {
  const out = {};
  try {
    const bar = document.querySelector('ytmusic-player-bar');
    if (!bar || bar.querySelector('.title')?.textContent?.trim() !== title) return out;
    const names = [...bar.querySelectorAll('.byline a[href*="channel/"]')]
      .map((a) => a.textContent.trim())
      .filter(Boolean);
    if (names.length) out.as = [...new Set(names)];
    const lk = LIKE_STATUS[bar.querySelector('ytmusic-like-button-renderer')?.getAttribute('like-status')];
    if (lk) out.lk = lk;
  } catch (err) {
    // page layout changed: artists fall back to splitting the string
    if (!barWarned) log.error('player bar unreadable', err);
    barWarned = true;
  }
  return out;
}

function save() {
  if (!cur || cur.l < 1) return;
  const items = {
    [cur.key]: { s: cur.s, id: cur.id, d: cur.d, l: Math.round(cur.l), ...(cur.up ? { u: 1 } : {}) }
  };
  if (cur.meta) items['t:' + cur.id] = cur.meta;
  browser.storage.local.set(items).catch((err) => log.error('save failed', err));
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
    if (!isPlaying) return;
    accumulate(false);
    refreshMeta();
    save();
    scheduleCheckpoint();
  }, CHECKPOINT_MS);
}

const coversTried = new Set();

// Keep a small copy of the cover. Failures are silent: the recap page shows a
// placeholder instead, and the next session tries again.
async function cacheCover(art) {
  const C = globalThis.YTMCover;
  const key = C && C.key(art);
  if (!key || coversTried.has(key)) return;
  coversTried.add(key);
  try {
    if ((await browser.storage.local.get(key))[key]) return;
    const res = await fetch(C.fetchUrl(art), { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'force-cache' });
    if (!res.ok) { log.warn('cover not fetched', { status: res.status }); return; }
    const img = await createImageBitmap(await res.blob());
    const { x, y, side } = C.crop(art, img.width, img.height);
    const canvas = new OffscreenCanvas(C.SIZE, C.SIZE);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, x, y, side, side, 0, 0, C.SIZE, C.SIZE);
    img.close();
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
    const url = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
    await browser.storage.local.set({ [key]: url });
    log.info('cover cached', { bytes: url.length });
  } catch (err) {
    // stays in coversTried: no retry every minute
    log.warn('cover failed', { message: String(err && err.message || err) });
  }
}

function refreshMeta() {
  // Only trust mediaSession while this track is still the one playing.
  if (!cur || currentVideoId() !== cur.id) return;
  const m = readMeta();
  if (!m && !cur.meta) log.info('no metadata yet', { id: cur.id });
  if (m) {
    if (!cur.meta) log.info('metadata', { id: cur.id, lk: m.lk, artists: m.as ? m.as.length : 0, art: !!m.art });
    cur.meta = m;
    if (m.art) cacheCover(m.art);
  }
  const media = player()?.querySelector('video');
  if (media) cur.d = trackDuration(media) || cur.d;
}

function finishPlay() {
  if (!cur) return;
  accumulate(true);
  save();
  log.info('play end', { key: cur.key, id: cur.id, l: r1(cur.l), d: cur.d, ended: cur.ended });
  // The 7 s question: a play may run a bit over (time is counted between events),
  // more than that is a bug.
  if (cur.d && cur.l > cur.d + 3) log.warn('listened longer than the track', { key: cur.key, l: r1(cur.l), d: cur.d });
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
    ended: false,
    up: false
  };
  log.info('play start', { key: cur.key, id, d: cur.d, credited: r1(alreadyPlayed) });
  // mediaSession is updated a moment after the track switches; read it later.
  clearTimeout(metaTimer);
  metaTimer = setTimeout(refreshMeta, META_DELAY_MS);
}

function threshold(d) {
  return d > 0 ? Math.min(d / 2, 240) : 30;
}

function onPlaying(e, injected = false) {
  const media = e.target;
  if (!isMainMedia(media)) return;
  if (isAd()) { if (e.type === 'playing') log.info('ad'); return; }
  const id = currentVideoId();
  if (!id) { if (e.type === 'playing') log.warn('playing, but no video ID'); return; }

  const replay = cur && cur.id === id && trackTime(media) < 3 && cur.l >= threshold(cur.d);
  if (injected) log.info('injected mid-track', { id, t: r1(trackTime(media)) });
  if (replay) log.info('replay from the start', { id });
  if (!cur || cur.id !== id || cur.ended || replay) {
    // A script injected mid-track (see onTimeUpdate) credits what has played
    // so far, so the play keeps its real start time. If the previous script
    // instance already saved part of it, the report merges the two.
    startPlay(id, media, injected ? Math.max(0, trackTime(media)) : 0);
  } else if (!isPlaying) log.info('playing', { id, t: r1(trackTime(media)) });
  if (!cur.d) cur.d = trackDuration(media);

  isPlaying = true;
  lastSwitchCheck = performance.now();
  lastTrackTime = trackTime(media);
  lastVolume = sliderVolume(media);
  syncSegment(media);
  scheduleCheckpoint();
}

// Autoplay and gapless playback move to the next track without pausing, so no
// `playing` event fires, and repeat-one may jump back to the start the same
// way. `timeupdate` fires anyway while playing; every couple of seconds check
// for a new track ID or a jump back to the start of a track already counted.
// Seconds already heard of the new play go to it, not to the old one.
function onTimeUpdate(e) {
  if (!isPlaying || !cur) {
    // Injected into a tab that is already playing (install, update or restart
    // of the extension): no `playing` event comes until the next pause, and
    // with autoplay maybe never. Start from the first timeupdate instead.
    if (!e.target.paused) onPlaying(e, !cur);
    return;
  }
  const now = performance.now();
  if (now - lastSwitchCheck < SWITCH_CHECK_MS) return;
  lastSwitchCheck = now;

  const media = e.target;
  if (!isMainMedia(media) || isAd()) return;
  const id = currentVideoId();
  const t = trackTime(media);
  const switched = id && id !== cur.id;
  const looped = !switched && t < 5 && t < lastTrackTime - 5 && cur.l >= threshold(cur.d);
  lastTrackTime = t;
  if (!switched && !looped) return;

  accumulate(true);
  const into = Math.max(0, Math.min(t, cur.l, SWITCH_CHECK_MS / 1000 + 1));
  log.info(switched ? 'track switch' : 'loop', { from: cur.id, to: id, t: r1(t), into: r1(into), l: r1(cur.l) });
  cur.l -= into;
  startPlay(switched ? id : cur.id, media, into);
  syncSegment(media);
  scheduleCheckpoint();
}

function onVolumeChange(e) {
  const media = e.target;
  if (!isMainMedia(media) || !cur) return;
  syncSegment(media);
  const v = sliderVolume(media);
  // Raising the slider during a track is a strong "I like this" signal.
  // Coming up from 0 is unmuting, not turning up.
  if (lastVolume > 0 && v >= lastVolume + TURN_UP_MIN && isPlaying &&
      Date.now() - cur.s > TURN_UP_GRACE_MS && !media.muted) {
    if (!cur.up) log.info('turned up', { id: cur.id, from: Math.round(lastVolume), to: Math.round(v) });
    cur.up = true;
  }
  lastVolume = v;
}

function onStop(e) {
  if (!isMainMedia(e.target) || !cur) return;
  clearTimeout(checkpointTimer);
  if (isPlaying) log.info(e.type, { id: cur.id, t: r1(trackTime(e.target)), l: r1(cur.l + (segStart ? (performance.now() - segStart) / 1000 : 0)) });
  isPlaying = false;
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
document.addEventListener('volumechange', onVolumeChange, true);
for (const type of ['pause', 'waiting', 'ended', 'emptied', 'loadstart']) {
  document.addEventListener(type, onStop, true);
}
window.addEventListener('pagehide', () => { finishPlay(); log.flush(); });

// Liking or disliking mid-track: re-read the like button once it has updated.
document.addEventListener('click', (e) => {
  if (!cur || !e.target.closest?.('ytmusic-like-button-renderer')) return;
  log.info('like button clicked');
  setTimeout(() => { refreshMeta(); save(); }, 500);
}, true);

log.info('loaded', { tab: tabTag });
