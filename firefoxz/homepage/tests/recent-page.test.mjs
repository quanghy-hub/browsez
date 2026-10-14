import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveRecentPage } from '../src/newtab/recent-page.js';

test('returns the most recently accessed tab other than the new tab page', async () => {
  const tabs = [
    { id: 1, url: 'https://example.com/', title: 'Active Tab', lastAccessed: 100 },
    {
      id: 2,
      url: 'chrome-extension://id/src/newtab/index.html',
      title: 'Homepage',
      lastAccessed: 400
    },
    { id: 3, url: 'https://newer.com/', title: 'Newer', lastAccessed: 300 }
  ];
  const result = await resolveRecentPage({
    queryTabs: async (info) => (info.active ? [tabs[0]] : tabs)
  });
  assert.deepEqual(result, { url: 'https://newer.com/', title: 'Newer' });
});

test('excludes non-http tabs such as chrome:// and the new tab page itself', async () => {
  const tabs = [
    { id: 1, url: 'chrome://newtab/', title: 'New Tab', lastAccessed: 500 },
    { id: 2, url: 'https://only-valid.com/', title: 'Valid', lastAccessed: 100 }
  ];
  const result = await resolveRecentPage({
    queryTabs: async (info) => (info.active ? [tabs[0]] : tabs)
  });
  assert.deepEqual(result, { url: 'https://only-valid.com/', title: 'Valid' });
});

test('returns null when no usable tab exists', async () => {
  const result = await resolveRecentPage({ queryTabs: async () => [] });
  assert.equal(result, null);
});

test('returns null when chrome APIs are unavailable', async () => {
  const result = await resolveRecentPage({
    queryTabs: async () => {
      throw new Error('chrome.tabs unavailable');
    }
  });
  assert.equal(result, null);
});
