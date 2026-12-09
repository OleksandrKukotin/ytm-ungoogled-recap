// An event page: runs at browser start and on install or update, then sleeps.
import { updateBadge } from './badge.js';

browser.runtime.onStartup.addListener(updateBadge);
browser.runtime.onInstalled.addListener(updateBadge);
