import { buildReport } from './stats.js';

const y = new Date().getFullYear();
const all = await browser.storage.local.get(null);
const r = buildReport(all, { from: new Date(y, 0, 1).getTime(), to: new Date(y + 1, 0, 1).getTime() }, 1);
const topArtist = r.topArtists[0];
document.getElementById('summary').textContent =
  `${y}: ${r.totals.hours} h, ${r.totals.plays} plays` + (topArtist ? `. Top: ${topArtist.artist}` : '');

document.getElementById('open').addEventListener('click', () => {
  browser.tabs.create({ url: browser.runtime.getURL('recap.html') });
  window.close();
});
