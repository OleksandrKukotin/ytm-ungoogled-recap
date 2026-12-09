'use strict';
// Debug log: a short local record of what the extension did, so a bug can be
// traced after the fact ("why is this play 7 s longer than the track?").
//
// Each running script (a YouTube Music tab, the recap page, the background
// page) keeps its own entries under its own key, so writers never race:
//   l:<start36>-<rand>  { src: 'content' | 'recap' | ..., v: version, e: [[ms, level, msg, data?], ...] }
// At most MAX entries per key, kept KEEP_DAYS days. Track IDs and numbers
// only, no titles. Never leaves the device unless you download it, and stays
// out of the raw export. Also mirrored to the browser console.
//
// A classic script: shared by content.js, the extension pages (via <script>)
// and the background module (via import), and loaded by the Node tests.
(function () {
  const MAX = 500;
  const MAX_KEYS = 60;
  const KEEP_DAYS = 7;
  const FLUSH_MS = 5_000;
  const DAY = 86_400_000;

  // tag: the key's suffix, e.g. content.js's tab tag so log and plays match.
  function create(src, { tag, storage, now = Date.now, setTimeout: later = globalThis.setTimeout,
    console: out = globalThis.console, version = '' } = {}) {
    storage ??= globalThis.browser?.storage?.local;
    if (!version) {
      try { version = globalThis.browser?.runtime?.getManifest?.().version || ''; } catch (_) { /* tests */ }
    }
    const key = 'l:' + now().toString(36) + '-' + (tag || Math.random().toString(36).slice(2, 6));
    const entries = [];
    let timer = 0;

    function flush() {
      timer = 0;
      if (!entries.length || !storage) return Promise.resolve();
      // A full flush every time: the key holds this script's whole buffer.
      return storage.set({ [key]: { src, v: version, e: entries.slice() } }).catch(() => {});
    }

    function add(level, msg, data) {
      const e = [now(), level, msg];
      if (data !== undefined) e.push(data);
      entries.push(e);
      if (entries.length > MAX) entries.splice(0, entries.length - MAX);
      try {
        out?.[level === 'info' ? 'debug' : level]?.(`[ytm-recap ${src}] ${msg}`, ...(data === undefined ? [] : [data]));
      } catch (_) { /* console gone */ }
      if (level !== 'info') return flush(); // problems are written at once
      if (!timer) timer = later(flush, FLUSH_MS);
      return undefined;
    }

    return {
      key,
      info: (msg, data) => add('info', msg, data),
      warn: (msg, data) => add('warn', msg, data),
      error: (msg, data) => add('error', msg, data && errorData(data)),
      flush,
      entries
    };
  }

  // Errors don't survive structured cloning into storage as anything useful.
  function errorData(x) {
    if (x instanceof Error || (x && typeof x.message === 'string' && x.stack !== undefined)) {
      return { name: x.name, message: x.message, stack: String(x.stack || '').split('\n').slice(0, 6).join('\n') };
    }
    return x;
  }

  // Keys to remove: older than KEEP_DAYS, and all but the newest MAX_KEYS.
  function staleKeys(all, now = Date.now()) {
    const logs = Object.entries(all).filter(([k, v]) => k.startsWith('l:') && v && Array.isArray(v.e));
    const last = ([, v]) => (v.e.length ? v.e[v.e.length - 1][0] : 0);
    logs.sort((a, b) => last(b) - last(a));
    return logs.filter((x, i) => i >= MAX_KEYS || last(x) < now - KEEP_DAYS * DAY).map(([k]) => k);
  }

  // Every log merged by time, one line per entry.
  function format(all, header = []) {
    const rows = [];
    for (const [k, v] of Object.entries(all)) {
      if (!k.startsWith('l:') || !v || !Array.isArray(v.e)) continue;
      const who = `${v.src || '?'} ${k.slice(-4)}${v.v ? ' v' + v.v : ''}`;
      for (const [ms, level, msg, data] of v.e) rows.push([ms, level, who, msg, data]);
    }
    rows.sort((a, b) => a[0] - b[0]);
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    const when = (ms) => {
      const d = new Date(ms);
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
        `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
    };
    const lines = rows.map(([ms, level, who, msg, data]) =>
      `${when(ms)} ${level === 'info' ? '     ' : level.toUpperCase().padEnd(5)} [${who}] ${msg}` +
      (data === undefined ? '' : ' ' + JSON.stringify(data)));
    return [...header, ...lines].join('\n') + '\n';
  }

  globalThis.YTMLog = { create, staleKeys, format, MAX, MAX_KEYS, KEEP_DAYS };
})();
