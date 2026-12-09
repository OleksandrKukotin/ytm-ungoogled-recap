import { buildReport, exportStatus } from './stats.js';
import { initI18n, num, t, tn } from './i18n.js';

await initI18n();

const y = new Date().getFullYear();
const all = await browser.storage.local.get(null);
const r = buildReport(all, { from: new Date(y, 0, 1).getTime(), to: new Date(y + 1, 0, 1).getTime() }, 1);
const topArtist = r.topArtists[0];
document.getElementById('summary').textContent =
  t('popupSummary', String(y), t('unitHours', num(r.totals.hours)), tn('nPlays', r.totals.plays)) +
  (topArtist ? '. ' + t('popupTop', topArtist.artist) : '');

const ex = exportStatus(all);
if (ex.due) {
  const reminder = document.getElementById('reminder');
  reminder.textContent = all.lastExport ? tn('reminderDays', ex.days) : t('reminderNever');
  reminder.hidden = false;
}

document.getElementById('open').addEventListener('click', () => {
  browser.tabs.create({ url: browser.runtime.getURL('recap.html') });
  window.close();
});
