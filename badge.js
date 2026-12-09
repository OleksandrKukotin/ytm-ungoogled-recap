// The export reminder on the toolbar icon: "!" when the last export is older
// than the chosen interval (see exportStatus). Used by background.js at
// browser start and by the recap page after an export or a settings change.
import { exportStatus } from './stats.js';

export async function updateBadge() {
  try {
    const { due } = exportStatus(await browser.storage.local.get(null));
    await browser.action.setBadgeText({ text: due ? '!' : '' });
    if (due) await browser.action.setBadgeBackgroundColor({ color: '#257de0' });
    // browser.i18n: the event page follows Firefox's language, not the page choice.
    await browser.action.setTitle({ title: due ? browser.i18n.getMessage('badgeTitle') : null });
  } catch (err) {
    // no badge where the browser has none (Firefox for Android)
    globalThis.ytmLog?.info('no badge', { message: String(err && err.message || err) });
  }
}
