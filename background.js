// An event page: runs at browser start and on install or update, then sleeps.
import './log.js';
import { updateBadge } from './badge.js';

const log = globalThis.ytmLog = globalThis.YTMLog.create('background');

// Debug logs older than a week go (see log.js).
async function tidyLogs() {
  try {
    const stale = globalThis.YTMLog.staleKeys(await browser.storage.local.get(null));
    if (stale.length) await browser.storage.local.remove(stale);
  } catch (err) {
    log.error('tidying logs failed', err);
  }
}

browser.runtime.onStartup.addListener(() => {
  log.info('browser start');
  updateBadge();
  tidyLogs();
});
browser.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
  log.info('installed', { reason, previousVersion });
  updateBadge();
  tidyLogs();
});
