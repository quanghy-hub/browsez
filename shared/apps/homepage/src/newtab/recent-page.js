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
    const tabs = (await queryTabs({ currentWindow: true })) || [];
    if (!Array.isArray(tabs) || tabs.length === 0) return null;
    const activeIndex = tabs.findIndex((tab) => tab.active);
    const activeTab = activeIndex >= 0 ? tabs[activeIndex] : undefined;

    const candidates = tabs
      .map((tab, index) => ({ tab, index }))
      // Only exclude the active tab by index or by a real (non-null) id
      // match: platforms omitting tab ids would otherwise compare
      // undefined === undefined and treat every tab as the active one.
      .filter(
        ({ tab, index }) =>
          index !== activeIndex &&
          !(activeTab?.id != null && tab.id === activeTab.id) &&
          isHttpUrl(tab.url)
      );
    if (candidates.length === 0) return null;

    // Some platforms omit lastAccessed entirely; treat a missing/invalid
    // value as 0 instead of letting it poison the comparison with NaN.
    const accessedAt = (tab) => {
      const value = Number(tab?.lastAccessed);
      return Number.isFinite(value) && value > 0 ? value : 0;
    };

    let best;
    if (candidates.some(({ tab }) => accessedAt(tab) > 0)) {
      // Stable sort: equal timestamps keep tab order.
      best = [...candidates].sort((a, b) => accessedAt(b.tab) - accessedAt(a.tab))[0];
    } else {
      // No timestamps at all: fall back to tab order — the candidate just
      // before the active tab is the likeliest page the user came from,
      // otherwise the last candidate.
      const beforeActive = candidates.filter(({ index }) => index < activeIndex);
      best = beforeActive.length ? beforeActive.at(-1) : candidates.at(-1);
    }

    if (best && isHttpUrl(best.tab.url)) {
      return { url: best.tab.url, title: best.tab.title || '' };
    }
  } catch (err) {
    // Best-effort feature, but a broken tabs API should not fail silently.
    console.warn('Homepage: could not resolve the recent page', err);
  }
  return null;
}
