import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  createFaviconController,
  FAVICON_CACHE_TTL,
  FAVICON_RETRY_TTL
} from '../src/newtab/favicon-controller.js';
import { fetchFaviconDataUrl, FAVICON_MAX_BYTES } from '../src/newtab/favicon-fetch.js';
import { FAVICON_DATA_URL_MAX_LENGTH, isRemoteFaviconEntry } from '../src/newtab/state/favicon-cache.js';
import { StateStore } from '../src/newtab/state.js';
import { mockChromeStorage, mockGlobal, tick } from './test-globals.mjs';

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

function attachTarget(controller, url = 'https://example.com/') {
  const target = {
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img: { dataset: {}, style: {} },
    link: { title: 'Example', url }
  };
  controller.attach(target);
  return target;
}

test('fetchFaviconDataUrl flags failures where no candidate answered', async (t) => {
  mockGlobal(t, 'fetch', async () => {
    throw new TypeError('Failed to fetch');
  });
  await assert.rejects(fetchFaviconDataUrl(['https://a/icon']), (err) => err.networkError === true);

  mockGlobal(t, 'fetch', async () => ({ ok: false, status: 404 }));
  await assert.rejects(
    fetchFaviconDataUrl(['https://a/icon']),
    (err) => err.networkError === false
  );
});

test('being offline never caches the letter fallback for two weeks', async (t) => {
  mockGlobal(t, 'fetch', async () => {
    throw new TypeError('Failed to fetch');
  });
  mockGlobal(t, 'document', { querySelectorAll: () => [] });

  const cache = {};
  const persisted = [];
  let idleTask;
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: (key) => persisted.push(key),
    queueIdleTask: (task) => {
      idleTask = task;
    }
  });

  const target = attachTarget(controller);
  idleTask();
  await flush();

  // The bytes could not be read, so the direct icon URL is shown once
  // (<img> loads cross-origin without CORS)…
  assert.equal(
    target.img.src,
    'https://www.google.com/s2/favicons?domain=example.com&sz=128'
  );
  // …and when that load fails too, only a brief fallback is remembered.
  target.img.onerror();

  const entry = cache['https://example.com'];
  assert.equal(entry.fallback, true);
  assert.equal(entry.ttl, FAVICON_RETRY_TTL);
  assert.ok(FAVICON_RETRY_TTL < FAVICON_CACHE_TTL);
  assert.equal(entry.dataUrl, undefined, 'no remote URL is cached while offline');
  assert.deepEqual(persisted, ['https://example.com']);
});

test('an image load error is remembered only briefly and retried after the short TTL', (t) => {
  mockGlobal(t, 'document', { querySelectorAll: () => [] });
  const cache = {
    'https://example.com': {
      dataUrl: 'https://www.google.com/s2/favicons?domain=example.com&sz=128',
      updatedAt: Date.now()
    }
  };
  const idleTasks = [];
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: (task) => idleTasks.push(task)
  });
  const target = attachTarget(controller);
  target.img.onerror();

  assert.equal(cache['https://example.com'].ttl, FAVICON_RETRY_TTL);

  // Past the short TTL the next render fetches again instead of trusting it.
  cache['https://example.com'].updatedAt = Date.now() - FAVICON_RETRY_TTL - 1;
  attachTarget(controller);
  assert.equal(idleTasks.length, 1);
});

test('favicon cache uses one storage key per icon and migrates only remote icons from the legacy blob', async (t) => {
  const { backing, setCalls, removeCalls } = mockChromeStorage(t, {
    faviconCache: {
      'https://a.app': {
        dataUrl: 'data:image/png;base64,QQ==',
        sourceUrl: 'https://www.google.com/s2/favicons?domain=a.app&sz=128',
        updatedAt: 1
      },
      'https://blurry.app': {
        dataUrl: 'data:image/png;base64,Rw==',
        sourceUrl: '',
        updatedAt: 1
      },
      'https://gone.app': {
        dataUrl: 'data:image/png;base64,Rw==',
        sourceUrl: 'https://www.google.com/s2/favicons?domain=gone.app&sz=128',
        updatedAt: 1
      }
    }
  });
  const store = new StateStore();
  store.links = [{ _id: '1', parent: 'G', url: 'https://a.app/' }];

  await store.loadFaviconCache();
  await tick(5);

  assert.equal(store.faviconCache['https://a.app'].dataUrl, 'data:image/png;base64,QQ==');
  assert.deepEqual(removeCalls[0], ['faviconCache']);
  assert.ok(backing['favicon:https://a.app'], 'live remote icon migrated to its own key');
  assert.equal(backing['favicon:https://blurry.app'], undefined, 'local/legacy icons are dropped');
  assert.equal(backing['favicon:https://gone.app'], undefined, 'dead icons are dropped');

  // New icons are written in one small batch, never as the whole cache.
  setCalls.length = 0;
  store.faviconCache['https://b.app'] = { dataUrl: 'data:x', updatedAt: 2 };
  store.persistFaviconCache('https://b.app');
  store.persistFaviconCache('https://b.app');
  store.flushFaviconWrites();
  assert.equal(setCalls.length, 1);
  assert.deepEqual(Object.keys(setCalls[0]), ['favicon:https://b.app']);
  await tick(5);
});

test('startup waits for local favicon cache before the first render()', () => {
  const src = readFileSync(new URL('../src/newtab/index.js', import.meta.url), 'utf8');
  const cacheLoad = src.indexOf('const faviconPromise = dataPromise.then(() =>');
  assert.ok(cacheLoad >= 0, 'startup chains loadFaviconCache() onto dataPromise');
  assert.match(src, /const faviconPromise = dataPromise\.then\(\(\) =>\s*store\.loadFaviconCache\(\)/);
  assert.match(src, /faviconPromise\s*\.then\(\(\) => \{\s*render\(\);/);
});

test('FAVICON_DATA_URL_MAX_LENGTH accepts base64-encoded FAVICON_MAX_BYTES icons', () => {
  const prefix = 'data:image/vnd.microsoft.icon;base64,';
  const maxEncodedLen = prefix.length + Math.ceil((FAVICON_MAX_BYTES * 4) / 3);
  assert.ok(FAVICON_DATA_URL_MAX_LENGTH >= maxEncodedLen);
  assert.equal(
    isRemoteFaviconEntry({
      dataUrl: `${prefix}${'A'.repeat(Math.ceil((FAVICON_MAX_BYTES * 4) / 3))}`,
      sourceUrl: 'https://example.com/favicon.ico'
    }),
    true
  );
});
