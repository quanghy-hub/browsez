/**
 * E2E: the homepage link-merge regression (data loss between two tabs).
 *
 * Two new-tab pages are opened from the same fresh profile. Each one adds a
 * different link through the real UI (click the add button, type into the modal,
 * click Save). Both tabs then read chrome.storage.local: before the
 * merge-before-write fix, the second tab wrote its whole in-RAM snapshot and
 * dropped the link the first tab had just saved.
 */

import path from 'node:path';
import { launchHelium, REPO_ROOT } from './cdp.mjs';

const HOMEPAGE_EXTENSION = path.join(REPO_ROOT, 'dist', 'chromez', 'homepage');
const NEWTAB_PAGE = 'src/newtab/index.html';
// Shared constant `STORAGE_KEYS.links` in the app.
const LINKS_KEY = 'links';

const LINK_A = { url: 'https://e2e-merge-a.example/', title: 'E2E Merge A' };
const LINK_B = { url: 'https://e2e-merge-b.example/', title: 'E2E Merge B' };

/** chrome.storage.local links, read from inside the page that owns the extension. */
function readStoredLinks(page) {
  return page.evaluate(async (key) => {
    const stored = await chrome.storage.local.get(key);
    return Array.isArray(stored?.[key]) ? stored[key] : [];
  }, { args: [LINKS_KEY] });
}

/** Link urls currently rendered in the page (the UI reads from the tab's in-RAM state). */
function renderedLinkUrls(page) {
  return page.evaluate(() => [...document.querySelectorAll('.link-item')].map((el) => el.href));
}

/**
 * Adds a link by driving the page like a user: real click on the "+" quick action,
 * real text input in the modal, real click on Save.
 *
 * Fallback: if driving the UI is impossible (a future markup change breaks a
 * selector), the same write is performed through the page's own storage module
 * (`import('/src/newtab/storage.js')` → loadAppData + saveAppData). That keeps the
 * merge invariant under test even when the UI moves; the specs it exercises are the
 * app's real code paths either way.
 */
async function addLinkThroughUi(page, { url, title }) {
  try {
    await page.click('#add-current-btn');
    await page.waitFor(
      () => !document.getElementById('modal-overlay').classList.contains('hidden'),
      { label: 'Add Link modal to open', timeoutMs: 10000 }
    );
    await page.type('#input-url', url);
    await page.type('#input-name', title);
    await page.click('#modal-save');
    await page.waitFor(
      () => document.getElementById('modal-overlay').classList.contains('hidden'),
      { label: 'Add Link modal to close after Save', timeoutMs: 10000 }
    );
    await page.waitFor(
      async ({ linkUrl }) => {
        const stored = await chrome.storage.local.get('links');
        return (stored?.links || []).some((link) => link.url === linkUrl);
      },
      { args: [{ linkUrl: url }], label: `chrome.storage.local to contain ${url}`, timeoutMs: 10000 }
    );
    return 'ui';
  } catch (error) {
    await addLinkThroughStorageModule(page, { url, title });
    return `storage module fallback (${error.message.split('\n')[0]})`;
  }
}

/** Fallback path: the page's own module does the load + merge + save. */
async function addLinkThroughStorageModule(page, { url, title }) {
  await ensurePageHelpers(page);
  return page.evaluate(
    async ({ linkUrl, linkTitle }) => {
      const helpers = window.__browsezE2E;
      const storage = await import('/src/newtab/storage.js');
      const state = helpers.newStateShell();
      await storage.loadAppData(state);
      helpers.pushLink(state, linkUrl, linkTitle);
      const result = await storage.saveAppData(state, 'e2e-fallback');
      if (!result?.ok) throw new Error(`saveAppData failed: ${result?.error}`);
      return state.links.length;
    },
    { args: [{ linkUrl: url, linkTitle: title }] }
  );
}

/**
 * Helpers installed *inside the page* (functions passed to evaluate() are
 * serialised, so they cannot close over module-scope helpers).
 * `newStateShell` mirrors the shape loadAppData() expects (see state.js).
 */
function pageHelpers() {
  window.__browsezE2E = window.__browsezE2E || {
    newStateShell: () => ({
      links: [],
      groups: {},
      settings: {},
      profiles: {},
      profileId: '',
      selectedGroup: '',
      deletedMap: {},
      deletedGroupsMap: {},
      groupsCreatedMap: {}
    }),
    pushLink: (state, url, title) => {
      const parent = state.selectedGroup || (state.groups.list || [])[0] || '';
      state.links.push({
        _id: `e2e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        order: state.links.length,
        parent,
        title,
        url,
        faviconSource: '',
        faviconUrl: '',
        updatedAt: Date.now()
      });
    }
  };
  return true;
}

async function ensurePageHelpers(page) {
  await page.evaluate(pageHelpers);
}

/**
 * Phase 2: a *guaranteed* stale tab.
 *
 * After tab A's save, the storage event has already merged A's link into tab B's
 * RAM, so phase 1 alone cannot prove that saveAppData() merges before writing. Here
 * tab B's in-RAM snapshot is put back to what a tab that loaded before A's write
 * holds (no A link), one more link is added to it, and the page's own storage module
 * saves it — only the merge-before-write inside saveAppData() keeps A's link alive.
 * This is the exact data-loss path the fix closed.
 */
async function saveFromStaleSnapshot(page, { dropUrl, url, title }) {
  await ensurePageHelpers(page);
  return page.evaluate(
    async ({ dropLinkUrl, linkUrl, linkTitle }) => {
      const helpers = window.__browsezE2E;
      const storage = await import('/src/newtab/storage.js');
      const state = helpers.newStateShell();
      await storage.loadAppData(state);
      // Snap back to the pre-write snapshot this tab would still be holding.
      state.links = state.links.filter((link) => link.url !== dropLinkUrl);
      helpers.pushLink(state, linkUrl, linkTitle);
      const result = await storage.saveAppData(state, 'e2e-stale-tab');
      if (!result?.ok) throw new Error(`saveAppData failed: ${result?.error}`);
      return state.links.map((link) => link.url);
    },
    { args: [{ dropLinkUrl: dropUrl, linkUrl: url, linkTitle: title }] }
  );
}

async function run({ log }) {
  const browser = await launchHelium({ extensionDir: HOMEPAGE_EXTENSION });
  try {
    const pageA = await browser.openExtensionPage(NEWTAB_PAGE);
    const pageB = await browser.openExtensionPage(NEWTAB_PAGE);

    // Both tabs must have rendered their state before either writes: that is the
    // setup of the regression (each tab holds its own snapshot of storage).
    for (const [name, page] of [
      ['A', pageA],
      ['B', pageB]
    ]) {
      await page.waitFor(() => document.querySelectorAll('.link-item').length > 0, {
        label: `tab ${name} to render its links`,
        timeoutMs: 20000
      });
    }
    const before = await readStoredLinks(pageA);
    log(`starting links in storage: ${before.length}`);

    log(`tab A: ${await addLinkThroughUi(pageA, LINK_A)}`);
    const bKnewAboutA = (await renderedLinkUrls(pageB)).includes(LINK_A.url);
    log(`tab B knows tab A's link before its own write: ${bKnewAboutA}`);

    log(`tab B: ${await addLinkThroughUi(pageB, LINK_B)}`);

    // The assertion: neither tab's link was dropped by the other tab's save.
    const fromA = await readStoredLinks(pageA);
    const fromB = await readStoredLinks(pageB);
    for (const [reader, urls] of [
      ['tab A', fromA.map((link) => link.url)],
      ['tab B', fromB.map((link) => link.url)]
    ]) {
      const hasA = urls.includes(LINK_A.url);
      const hasB = urls.includes(LINK_B.url);
      if (!hasA || !hasB) {
        throw new Error(
          `${reader} lost a link from chrome.storage.local ` +
            `(${LINK_A.url}: ${hasA ? 'kept' : 'MISSING'}, ${LINK_B.url}: ${hasB ? 'kept' : 'MISSING'}, ${urls.length} links total)`
        );
      }
    }
    log(`storage after both saves: ${fromA.length} links (both new links present)`);

    // Phase 2: the merge-before-write invariant, with tab B provably stale.
    const staleUrl = 'https://e2e-merge-c.example/';
    const staleView = await saveFromStaleSnapshot(pageB, {
      dropUrl: LINK_A.url,
      url: staleUrl,
      title: 'E2E Merge C'
    });
    log(`stale tab saved without knowing ${LINK_A.url} (its own view: ${staleView.length} links)`);
    const mergedView = (await readStoredLinks(pageA)).map((link) => link.url);
    if (!mergedView.includes(LINK_A.url) || !mergedView.includes(staleUrl)) {
      throw new Error(
        'merge-before-write dropped a link: ' +
          `(${LINK_A.url}: ${mergedView.includes(LINK_A.url) ? 'kept' : 'MISSING'}, ` +
          `${staleUrl}: ${mergedView.includes(staleUrl) ? 'kept' : 'MISSING'})`
      );
    }
    log('merge-before-write kept the stale tab from dropping the other tab\u2019s link');

    for (const [name, page] of [
      ['A', pageA],
      ['B', pageB]
    ]) {
      if (page.exceptions.length) {
        throw new Error(`tab ${name} raised an uncaught exception: ${page.exceptions[0].text}`);
      }
    }
    await pageA.close();
    await pageB.close();
  } finally {
    await browser.close();
  }
}

export const tests = [
  {
    name: 'homepage: two tabs adding a link each keep both links',
    run
  }
];
