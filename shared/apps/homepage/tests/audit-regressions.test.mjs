import test from 'node:test';
import assert from 'node:assert/strict';

import { createBackHistory } from '../src/newtab/back-history.js';
import { createUndoBar } from '../src/newtab/undo-bar.js';
import { pushCloudflareBackup } from '../src/newtab/sync-api-http.js';
import { buildExportData, mergeLocalAddsIntoRemote } from '../src/newtab/sync-api-merge.js';
import {
  FAVICON_SOURCES,
  getCuratedIconUrl,
  getFaviconCacheKey,
  getFaviconCandidates
} from '../src/shared/utils/link-utils.js';
import { sanitizeHeaderValue } from '../src/shared/sync-core/client.js';
import { isRemoteFaviconEntry } from '../src/newtab/state/favicon-cache.js';
import {
  createFaviconController,
  FAVICON_RETRY_TTL
} from '../src/newtab/favicon-controller.js';
import { mockGlobal } from './test-globals.mjs';

test('back-history pop only invokes history.back() when popping the top entry', (t) => {
  let backs = 0;
  const listeners = [];
  mockGlobal(t, 'history', {
    pushState: () => {},
    back: () => {
      backs += 1;
    }
  });
  mockGlobal(t, 'window', {
    addEventListener: (type, fn) => {
      if (type === 'popstate') listeners.push(fn);
    }
  });

  const bh = createBackHistory({
    enabled: true,
    onCloseModal: () => {},
    onCloseSettings: () => {},
    onExitEditMode: () => {}
  });
  bh.push('editMode');
  bh.push('modal');
  bh.pop('editMode'); // non-top: must not call history.back()
  assert.equal(backs, 0);
  bh.pop('modal'); // top: consumes its own history entry
  assert.equal(backs, 1);
});

test('undo-bar preserves earlier undo callbacks across consecutive deletes', () => {
  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      attrs: {},
      children: [],
      listeners: {},
      setAttribute(k, v) {
        el.attrs[k] = v;
      },
      addEventListener(type, fn) {
        el.listeners[type] = fn;
      },
      append(...nodes) {
        el.children.push(...nodes);
      },
      remove() {}
    };
    return el;
  };
  const doc = {
    body: { appendChild: () => {} },
    createElement: makeEl
  };

  const bar = createUndoBar({ doc, timeoutMs: 60_000 });
  const undone = [];
  bar.show('Deleted A', () => undone.push('A'));
  bar.show('Deleted B', () => undone.push('B'));
  assert.equal(bar.undo(), true);
  assert.equal(bar.undo(), true);
  assert.deepEqual(undone, ['B', 'A']);
  bar.hide();
});

test('pushCloudflareBackup fails fast instead of sending a bodyless PUT to a 405 route', async (t) => {
  let called = false;
  mockGlobal(t, 'fetch', async () => {
    called = true;
    throw new Error('should not be called');
  });

  await assert.rejects(
    () => pushCloudflareBackup('https://worker.example.com', 'secret', 'a'),
    /405|server/i
  );
  assert.equal(called, false);
});

test('sync merge preserves links without _id and drops non-http(s) URLs on export', () => {
  const merged = mergeLocalAddsIntoRemote(
    {
      links: [
        { title: 'Legacy', url: 'https://legacy.example.com/', parent: 'Main', order: 0 }
      ],
      groups: { list: ['Main'] }
    },
    {
      links: [],
      groups: { list: ['Main'] }
    }
  );
  assert.equal(merged.links.length, 1);
  assert.equal(merged.links[0].url, 'https://legacy.example.com/');

  const exported = buildExportData({
    links: [
      { _id: '1', title: 'Bad', url: 'javascript:alert(1)', parent: 'Main', order: 0 },
      { _id: '2', title: 'Good', url: 'https://ok.example.com/', parent: 'Main', order: 1 }
    ],
    groups: { list: ['Main'] }
  });
  assert.deepEqual(
    exported.links.map((l) => l.url),
    ['https://ok.example.com/']
  );
});

test('link-utils includes chrome _favicon candidate and guards cache keys by http(s)', (t) => {
  mockGlobal(t, 'chrome', { runtime: { id: 'ext-id' } });
  const candidates = getFaviconCandidates('https://example.com/page', FAVICON_SOURCES.chrome);
  assert.ok(
    candidates.some((u) => u.startsWith('chrome-extension://ext-id/_favicon/')),
    candidates.join(', ')
  );
  assert.equal(getFaviconCacheKey('javascript:alert(1)'), '');
  assert.equal(getFaviconCacheKey('data:text/html,hi'), '');
});

test('sanitizeHeaderValue strips CR, LF, and control characters', () => {
  assert.equal(sanitizeHeaderValue('abc\r\nX-Injected: 1\u0000def'), 'abcX-Injected: 1def');
});

test('favicon cache accepts crisp SVG icons and keeps chromeFallback on a short retry TTL', async (t) => {
  assert.equal(
    isRemoteFaviconEntry({
      dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      sourceUrl: 'https://icon.horse/icon/example.com?fallback=404'
    }),
    true
  );

  mockGlobal(t, 'chrome', { runtime: { id: 'ext-id' } });
  mockGlobal(t, 'document', { querySelectorAll: () => [] });
  mockGlobal(t, 'fetch', async () => ({ ok: false, status: 404 }));

  const cache = {};
  let idleTask;
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: (task) => {
      idleTask = task;
    }
  });
  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img: { dataset: {}, isConnected: false, style: {} },
    link: {
      faviconSource: FAVICON_SOURCES.google,
      title: 'Example',
      url: 'https://example.com/'
    }
  });
  idleTask();
  for (let i = 0; i < 20; i += 1) await Promise.resolve();

  assert.equal(cache['https://example.com'].chromeFallback, true);
  assert.equal(cache['https://example.com'].ttl, FAVICON_RETRY_TTL);
});

test('favicon controller tries authenticated worker /favicon first and never leaks Authorization to fallbacks', async (t) => {
  mockGlobal(t, 'document', { querySelectorAll: () => [] });
  mockGlobal(t, 'FileReader', class {
    readAsDataURL() {
      this.result = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
      this.onloadend?.();
    }
  });

  const seen = [];
  mockGlobal(t, 'fetch', async (url, opts) => {
    seen.push({ url, auth: opts?.headers?.Authorization || null });
    if (url.startsWith('https://sync.example.com/favicon?domain=')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/svg+xml', 'x-favicon-source': 'direct' }),
        blob: async () => ({ size: 32 })
      };
    }
    return { ok: false, status: 404 };
  });

  const cache = {};
  let idleTask;
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: (task) => {
      idleTask = task;
    },
    getSyncConfig: () => ({ workerUrl: 'https://sync.example.com', apiCode: 'secret-token' })
  });
  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img: { dataset: {}, isConnected: false, style: {} },
    link: { faviconSource: FAVICON_SOURCES.google, title: 'Ex', url: 'https://app.example.com/p' }
  });
  idleTask();
  for (let i = 0; i < 20; i += 1) await Promise.resolve();

  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://sync.example.com/favicon?domain=app.example.com');
  assert.equal(seen[0].auth, 'Bearer secret-token');
  assert.equal(
    cache['https://app.example.com/p'].sourceUrl,
    'https://sync.example.com/favicon?domain=app.example.com'
  );

  // Fallback path: worker 404 drops to Google S2 with no Authorization header leaked.
  seen.length = 0;
  mockGlobal(t, 'fetch', async (url, opts) => {
    seen.push({ url, auth: opts?.headers?.Authorization || null });
    return { ok: false, status: 404 };
  });
  const cache2 = {};
  let idleTask2;
  const controller2 = createFaviconController({
    getFaviconCache: () => cache2,
    persistFaviconCache: () => {},
    queueIdleTask: (task) => {
      idleTask2 = task;
    },
    getSyncConfig: () => ({ workerUrl: 'https://sync.example.com', apiCode: 'secret-token' })
  });
  controller2.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img: { dataset: {}, isConnected: false, style: {} },
    link: { faviconSource: FAVICON_SOURCES.google, title: 'Ex', url: 'https://miss.example.com/' }
  });
  idleTask2();
  for (let i = 0; i < 20; i += 1) await Promise.resolve();

  assert.equal(seen[0].url, 'https://sync.example.com/favicon?domain=miss.example.com');
  assert.equal(seen[0].auth, 'Bearer secret-token');
  const thirdParty = seen.slice(1);
  assert.ok(thirdParty.length >= 1);
  assert.ok(thirdParty.every((call) => call.auth === null), 'Authorization must never leave worker origin');
});

test('curated Google Drive/Keep/Docs/GitHub SVGs beat blurry cached entries once per resolver version', async (t) => {
  mockGlobal(t, 'document', { querySelectorAll: () => [] });
  mockGlobal(t, 'FileReader', class {
    readAsDataURL() {
      this.result = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
      this.onloadend?.();
    }
  });
  const driveSvg = getCuratedIconUrl('https://drive.google.com/drive/u/0/shared-with-me');
  assert.match(driveSvg, /@thesvg\/static@latest\/dist\/svg\/google-drive-2026\/default\.svg$/);
  assert.match(getCuratedIconUrl('https://github.com/'), /github-light\.svg$/);

  const fetched = [];
  mockGlobal(t, 'fetch', async (url) => {
    fetched.push(url);
    if (url === driveSvg) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/svg+xml' }),
        blob: async () => ({ size: 1315 })
      };
    }
    return { ok: false, status: 404 };
  });

  const cache = {
    // Cache key is origin + full normalized path (audit fix), not origin + first segment.
    'https://drive.google.com/drive/u/0/shared-with-me': {
      dataUrl: 'data:image/png;base64,b2xkMjB4MjA=',
      sourceUrl: 'https://www.google.com/s2/favicons?domain=drive.google.com&sz=128',
      faviconSource: FAVICON_SOURCES.google,
      edgeVersion: 3,
      updatedAt: Date.now()
    }
  };
  let idleTask;
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: (task) => {
      idleTask = task;
    },
    getSyncConfig: () => ({ workerUrl: 'https://stale-worker.example.com', apiCode: 'secret' })
  });
  const img = { dataset: {}, isConnected: false, style: {} };
  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img,
    link: {
      faviconSource: FAVICON_SOURCES.google,
      title: 'Google Drive',
      url: 'https://drive.google.com/drive/u/0/shared-with-me'
    }
  });
  assert.ok(idleTask, 'stale pre-v4 Drive icon must trigger upgrade even if dataUrl exists');
  idleTask();
  for (let i = 0; i < 20; i += 1) await Promise.resolve();

  // Even when a stale Worker v2 is configured, curated 2026 SVG is fetched directly.
  assert.equal(fetched[0], driveSvg);
  assert.equal(cache['https://drive.google.com/drive/u/0/shared-with-me'].sourceUrl, driveSvg);
  assert.equal(cache['https://drive.google.com/drive/u/0/shared-with-me'].edgeVersion, 4);
  assert.equal(img.loading, 'eager');
  assert.equal(img.decoding, 'sync');
});

test('legacy chrome-source Google Drive never flashes _favicon/, persists v3 SVG, and renders frame-0 from cache next tab', async (t) => {
  mockGlobal(t, 'chrome', { runtime: { id: 'ext-id' } });
  mockGlobal(t, 'document', { querySelectorAll: () => [] });
  mockGlobal(t, 'FileReader', class {
    readAsDataURL() {
      this.result = 'data:image/svg+xml;base64,ZHJpdmUyMDI2';
      this.onloadend?.();
    }
  });
  const driveSvg = getCuratedIconUrl('https://drive.google.com/drive/u/0/shared-with-me');
  let fetchCount = 0;
  mockGlobal(t, 'fetch', async (url) => {
    fetchCount += 1;
    if (url === driveSvg) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/svg+xml' }),
        blob: async () => ({ size: 1315 })
      };
    }
    return { ok: false, status: 404 };
  });

  const cache = {};
  let persisted = 0;
  let idleTask = null;
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {
      persisted += 1;
    },
    queueIdleTask: (task) => {
      idleTask = task;
    }
  });
  const img = { dataset: {}, isConnected: true, style: {} };
  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img,
    link: {
      faviconSource: FAVICON_SOURCES.chrome,
      title: 'Google Drive',
      url: 'https://drive.google.com/drive/u/0/shared-with-me'
    }
  });
  // Frame 0 must never point at blurry `_favicon/`.
  assert.equal(img.src, undefined);
  assert.ok(idleTask);
  idleTask();
  for (let i = 0; i < 20; i += 1) await Promise.resolve();

  assert.equal(img.src, 'data:image/svg+xml;base64,ZHJpdmUyMDI2');
  assert.equal(cache['https://drive.google.com/drive/u/0/shared-with-me'].edgeVersion, 4);
  assert.equal(persisted, 1);

  // Next new tab: renders cached 2026 SVG immediately on frame 0 with zero fetch.
  fetchCount = 0;
  idleTask = null;
  const img2 = { dataset: {}, isConnected: true, style: {} };
  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img: img2,
    link: {
      faviconSource: FAVICON_SOURCES.chrome,
      title: 'Google Drive',
      url: 'https://drive.google.com/drive/u/0/shared-with-me'
    }
  });
  assert.equal(img2.src, 'data:image/svg+xml;base64,ZHJpdmUyMDI2');
  assert.equal(idleTask, null);
  assert.equal(fetchCount, 0);
});
