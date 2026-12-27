import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FAVICON_SOURCES,
  getDefaultFaviconUrl,
  getFaviconCandidates,
  isHttpUrl
} from '../src/shared/utils/link-utils.js';
import { loadFaviconPreview } from '../src/newtab/favicon-preview-loader.js';
import { buildExportData } from '../src/newtab/sync-api.js';
import { normalizeLinks, normalizeSettings } from '../src/newtab/storage.js';
import { restoreGlobalsAfter } from './test-globals.mjs';

test('builds candidate set for Google favicon source with site and icon.horse fallback without _favicon', () => {
  delete globalThis.chrome;
  const googleCandidates = getFaviconCandidates('https://example.com/path?token=secret');

  assert.deepEqual(googleCandidates, [
    'https://www.google.com/s2/favicons?domain=example.com&sz=128',
    'https://example.com/favicon.ico',
    'https://icon.horse/icon/example.com?fallback=404'
  ]);
  assert.equal(
    googleCandidates.some((url) => url.startsWith('chrome-extension://')),
    false
  );
});

test('appends icon.horse last where the _favicon endpoint is unavailable', () => {
  delete globalThis.chrome;
  const candidates = getFaviconCandidates('https://example.com/path', FAVICON_SOURCES.chrome);

  assert.equal(candidates[0], 'https://example.com/favicon.ico');
  assert.equal(candidates.at(-1), 'https://icon.horse/icon/example.com?fallback=404');
});

test('appends icon.horse on Chromium so Google S2 misses do not lock into blurry _favicon/', (t) => {
  restoreGlobalsAfter(t, ['chrome']);
  globalThis.chrome = { runtime: { id: 'extension-id' } };

  assert.deepEqual(getFaviconCandidates('https://example.com/path'), [
    'https://www.google.com/s2/favicons?domain=example.com&sz=128',
    'https://icon.horse/icon/example.com?fallback=404'
  ]);
});

test('never sends the bookmark path or query to Google', () => {
  const url = getDefaultFaviconUrl('https://docs.example.com/d/DOC_ID/edit?token=secret#x');
  assert.equal(url, 'https://www.google.com/s2/favicons?domain=docs.example.com&sz=128');
  assert.doesNotMatch(url, /DOC_ID|secret|domain_url/);
});

test('fills missing favicon URLs with the default 128px source', () => {
  const [link] = normalizeLinks([{ _id: 'one', url: 'https://example.com/path' }]);

  assert.equal(link.faviconUrl, getDefaultFaviconUrl(link.url));
  assert.equal(link.faviconSource, FAVICON_SOURCES.google);
  assert.match(link.faviconUrl, /[?&]sz=128$/);
});

test('omits derived faviconUrl from the shared synchronized links payload', () => {
  const faviconUrl = getDefaultFaviconUrl('https://example.com/');
  const state = {
    groups: { list: ['A'], pinned: ['A'], selected: 'A' },
    links: [
      {
        _id: 'one',
        faviconSource: FAVICON_SOURCES.google,
        faviconUrl,
        parent: 'A',
        url: 'https://example.com/'
      }
    ],
    profileId: 'mobile',
    settings: { iconSize: 52 }
  };

  const exported = buildExportData(state, 3);

  assert.equal('faviconUrl' in exported.links[0], false);
  assert.equal(exported.links[0].faviconSource, FAVICON_SOURCES.google);
  assert.equal(exported.profileId, 'mobile');
  // Original in-memory state stays untouched.
  assert.equal(state.links[0].faviconUrl, faviconUrl);
});

test('buildExportData includes deletedMap tombstones in the sync payload', () => {
  const state = {
    groups: { list: ['A'], pinned: ['A'], selected: 'A' },
    links: [],
    profileId: 'macbook',
    deletedMap: { linksabc123: 1234567890 }
  };

  const exported = buildExportData(state, 7);

  assert.equal(exported.baseRevision, 7);
  assert.equal(exported.deletedMap.linksabc123, 1234567890);
});

test('rejects invalid page URLs', () => {
  assert.deepEqual(getFaviconCandidates('not a URL'), []);
  assert.deepEqual(getFaviconCandidates('javascript:alert(1)'), []);
});

test('accepts only http and https quicklinks', () => {
  assert.equal(isHttpUrl('https://example.com'), true);
  assert.equal(isHttpUrl('http://localhost:8787/path'), true);
  assert.equal(isHttpUrl('javascript:alert(1)'), false);
  assert.equal(isHttpUrl('chrome://settings'), false);
});

test('drops invalid synchronized links during normalization', () => {
  const links = normalizeLinks([
    { _id: 'safe', url: 'https://example.com/' },
    { _id: 'unsafe', url: 'javascript:alert(1)' },
    null
  ]);

  assert.deepEqual(
    links.map((link) => link._id),
    ['safe']
  );
});

test('preserves a selected Chrome favicon source during normalization', (t) => {
  restoreGlobalsAfter(t, ['chrome']);
  globalThis.chrome = { runtime: { id: 'extension-id' } };
  const [link] = normalizeLinks([
    {
      _id: 'chrome',
      faviconSource: FAVICON_SOURCES.chrome,
      url: 'https://example.com/'
    }
  ]);

  assert.equal(link.faviconSource, FAVICON_SOURCES.chrome);
  assert.match(link.faviconUrl, /^chrome-extension:\/\/extension-id\/_favicon\//);
});

test('migrates a removed favicon source back to Google', () => {
  const [link] = normalizeLinks([
    {
      _id: 'legacy',
      faviconSource: 'removed-provider',
      faviconUrl: 'https://stale.example/logo.png',
      url: 'https://example.com/'
    }
  ]);

  assert.equal(link.faviconSource, FAVICON_SOURCES.google);
  assert.equal(link.faviconUrl, getDefaultFaviconUrl(link.url));
});

test('keeps only supported settings fields', () => {
  assert.deepEqual(
    normalizeSettings({ removedProviderCredential: 'legacy-client-id', iconSize: 52 }),
    { iconSize: 52 }
  );
});

test('loadFaviconPreview resolves Chrome source directly without messaging', async (t) => {
  restoreGlobalsAfter(t, ['chrome']);
  globalThis.chrome = { runtime: { id: 'extension-id' } };

  const pageUrl = 'https://example.com/';
  const result = await loadFaviconPreview(
    {
      pageUrl,
      source: FAVICON_SOURCES.chrome
    },
    {
      requestDataUrl: () => {
        throw new Error('Should not request data URL for chrome source');
      }
    }
  );

  assert.equal(
    result,
    'chrome-extension://extension-id/_favicon/?pageUrl=https%3A%2F%2Fexample.com%2F&size=1024'
  );
});

test('loadFaviconPreview for Chrome source without the endpoint uses candidates', async (t) => {
  restoreGlobalsAfter(t, ['chrome']);
  delete globalThis.chrome;

  let seenUrls;
  const result = await loadFaviconPreview(
    { pageUrl: 'https://example.com/', source: FAVICON_SOURCES.chrome },
    {
      requestDataUrl: (urls) => {
        seenUrls = urls;
        return Promise.resolve('data:image/png;base64,AA==');
      }
    }
  );

  assert.deepEqual(seenUrls, [
    'https://example.com/favicon.ico',
    'https://icon.horse/icon/example.com?fallback=404'
  ]);
  assert.equal(result, 'data:image/png;base64,AA==');
});
