// The export reminder on the toolbar icon: "!" when the last export is older
// than the chosen interval (see exportStatus). Used by background.js at
// browser start and by the recap page after an export or a settings change.
import { exportStatus } from './stats.js';

export async function updateBadge() {
  try {
    const { due, days } = exportStatus(await browser.storage.local.get(null));
    await browser.action.setBadgeText({ text: due ? '!' : '' });
    if (due) await browser.action.setBadgeBackgroundColor({ color: '#257de0' });
    await browser.action.setTitle({ title: due ? `YTM Recap: last export ${days} days ago` : null });
  } catch (_) {
    // no badge where the browser has none (Firefox for Android)
  }
}
