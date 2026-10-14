import { isHttpUrl } from '../shared/utils/link-utils.js';

/**
 * Resolves the "recent page" the user was viewing before the new tab page:
 * the most recently accessed http(s) tab in the window, excluding the new tab
 * page itself. (There is no background worker to track it continuously —
 * Chromium browsers on Android cannot always register one.)
 *
 * Dependencies are injectable for tests.
 */
export async function resolveRecentPage({ queryTabs = (info) => chrome.tabs.query(info) } = {}) {
  try {
    const [activeTab] = await queryTabs({ active: true, currentWindow: true });
    const tabs = await queryTabs({ currentWindow: true });

    const best = (tabs || [])
      .filter((tab) => tab.id !== activeTab?.id && isHttpUrl(tab.url))
      .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];

    if (best && isHttpUrl(best.url)) {
      return { url: best.url, title: best.title || '' };
    }
  } catch {
    // Best-effort only, never surface errors.
  }
  return null;
}
