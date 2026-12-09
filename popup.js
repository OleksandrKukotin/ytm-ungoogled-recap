import { buildReport, exportStatus } from './stats.js';

const y = new Date().getFullYear();
const all = await browser.storage.local.get(null);
const r = buildReport(all, { from: new Date(y, 0, 1).getTime(), to: new Date(y + 1, 0, 1).getTime() }, 1);
const topArtist = r.topArtists[0];
document.getElementById('summary').textContent =
  `${y}: ${r.totals.hours} h, ${r.totals.plays} plays` + (topArtist ? `. Top: ${topArtist.artist}` : '');

const ex = exportStatus(all);
if (ex.due) {
  const reminder = document.getElementById('reminder');
  reminder.textContent = all.lastExport
    ? `Last export ${ex.days} days ago. Export your data from the recap page.`
    : 'Not exported yet. Export your data from the recap page: uninstalling deletes it.';
  reminder.hidden = false;
}

document.getElementById('open').addEventListener('click', () => {
  browser.tabs.create({ url: browser.runtime.getURL('recap.html') });
  window.close();
});
