'use strict';
// Album covers, shared by content.js and the recap page (a classic script, so
// both can load it; Node can import it too). A cover is cached once per image,
// as a small square WebP data URL under `c:<image URL without size suffix>`.
// Tracks from the same album share the image, so they share one entry.
globalThis.YTMCover = {
  SIZE: 96, // px; shown at 40 CSS px, so sharp on 2x screens

  // yt3.googleusercontent.com/<id>=w544-h544-l90-rj -> the URL without "=w…".
  // i.ytimg.com/vi/<id>/sddefault.jpg?sqp=… -> without the query.
  key(url) {
    if (!url || typeof url !== 'string') return null;
    let u;
    try { u = new URL(url); } catch (_) { return null; }
    if (u.protocol !== 'https:') return null;
    if (u.hostname.endsWith('.googleusercontent.com')) {
      return 'c:' + u.origin + u.pathname.replace(/=[^/]*$/, '');
    }
    return 'c:' + u.origin + u.pathname;
  },

  // The smallest image worth downloading for a SIZE x SIZE square.
  fetchUrl(url) {
    const u = new URL(url);
    if (u.hostname.endsWith('.googleusercontent.com')) {
      return u.origin + u.pathname.replace(/=[^/]*$/, '') + '=w120-h120-l90-rj';
    }
    return url;
  },

  // Video thumbnails (i.ytimg.com) are 4:3 with black bars around a 16:9
  // picture: crop to the middle of the picture, not of the bars.
  crop(url, w, h) {
    let side = Math.min(w, h);
    try {
      if (new URL(url).hostname === 'i.ytimg.com') side = Math.min(side, Math.round((w * 9) / 16));
    } catch (_) { /* keep the plain square */ }
    return { x: (w - side) / 2, y: (h - side) / 2, side };
  }
};
