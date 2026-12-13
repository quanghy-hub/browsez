import assert from 'node:assert/strict';
import test from 'node:test';

import { createFaviconController, FAVICON_CACHE_TTL } from '../src/newtab/favicon-controller.js';
import { FAVICON_SOURCES, getDefaultFaviconUrl } from '../src/shared/utils/link-utils.js';
import { restoreGlobalsAfter } from './test-globals.mjs';

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

test('uses a fresh local favicon cache for 14 days without fetching', () => {
  const pageUrl = 'https://example.com/';
  const cache = {
    'https://example.com': {
      dataUrl: 'data:image/png;base64,Y2FjaGVk',
      sourceUrl: getDefaultFaviconUrl(pageUrl),
      updatedAt: Date.now()
    }
  };
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {
      throw new Error('fresh cache must not be rewritten');
    },
    queueIdleTask: () => {
      throw new Error('fresh cache must not fetch');
    }
  });
  const img = { dataset: {} };

  controller.attach({
    element: { classList: { add() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img,
    link: { title: 'Example', url: pageUrl }
  });

  assert.equal(FAVICON_CACHE_TTL, 14 * 24 * 60 * 60 * 1000);
  assert.equal(img.src, cache['https://example.com'].dataUrl);
});

test('shows a useful letter while image sources are unavailable', () => {
  const testCases = [
    { title: '  Google', expected: 'G' },
    { title: '🚀 Rocket', expected: '🚀' },
    { title: '', expected: '?' },
    { title: null, expected: '?' }
  ];

  testCases.forEach(({ title, expected }) => {
    let idleTask;
    let fallbackClass = '';
    const controller = createFaviconController({
      getFaviconCache: () => ({}),
      persistFaviconCache: () => {},
      queueIdleTask: (task) => {
        idleTask = task;
      }
    });
    const iconWrap = { appendChild() {}, textContent: '' };

    controller.attach({
      element: {
        classList: {
          add: (value) => {
            fallbackClass = value;
          }
        }
      },
      iconWrap,
      img: { dataset: {}, style: {} },
      link: { title, url: 'https://example.com/' }
    });

    assert.equal(iconWrap.textContent, expected);
    assert.equal(fallbackClass, 'fallback-ready');
    assert.equal(typeof idleTask, 'function');
  });
});

test('replaces the letter fallback immediately after a successful fetch', async (t) => {
  restoreGlobalsAfter(t, ['FileReader', 'document', 'fetch']);
  let idleTask;
  let appendedNode = null;
  let removedClass = '';
  const cache = {};
  globalThis.fetch = async () => ({ ok: true, status: 200, blob: async () => ({}) });
  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = 'data:image/png;base64,aWNvbg==';
      this.onloadend?.();
    }
  };
  globalThis.document = { querySelectorAll: () => [] };
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: (task) => {
      idleTask = task;
    }
  });
  const img = { dataset: {}, isConnected: false, style: {} };
  const iconWrap = {
    appendChild: (node) => {
      appendedNode = node;
    },
    textContent: ''
  };

  controller.attach({
    element: {
      classList: {
        add() {},
        remove: (value) => {
          removedClass = value;
        }
      }
    },
    iconWrap,
    img,
    link: { title: 'Example', url: 'https://example.com/' }
  });
  idleTask();
  await flush();

  assert.equal(img.src, 'data:image/png;base64,aWNvbg==');
  assert.equal(appendedNode, img);
  assert.equal(removedClass, 'fallback-ready');
});

test('refreshes an expired Google cache with Google candidates', async (t) => {
  restoreGlobalsAfter(t, ['FileReader', 'document', 'fetch']);
  const pageUrl = 'https://example.com/';
  const googleUrl = getDefaultFaviconUrl(pageUrl);
  const cache = {
    'https://example.com': {
      dataUrl: 'data:image/png;base64,b2xk',
      sourceUrl: googleUrl,
      updatedAt: Date.now() - FAVICON_CACHE_TTL - 1
    }
  };
  let idleTask;
  let persisted = false;
  const fetchedUrls = [];
  globalThis.fetch = async (url) => {
    fetchedUrls.push(url);
    return { ok: true, status: 200, blob: async () => ({}) };
  };
  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = 'data:image/svg+xml;base64,bmV3';
      this.onloadend?.();
    }
  };
  globalThis.document = { querySelectorAll: () => [] };
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {
      persisted = true;
    },
    queueIdleTask: (task) => {
      idleTask = task;
    }
  });

  controller.attach({
    element: { classList: { add() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img: { dataset: {} },
    link: { title: 'Example', url: pageUrl }
  });
  idleTask();
  await flush();

  assert.equal(cache['https://example.com'].dataUrl, 'data:image/svg+xml;base64,bmV3');
  assert.equal(cache['https://example.com'].sourceUrl, googleUrl);
  assert.equal(persisted, true);
  assert.ok(fetchedUrls.length > 0);
  assert.equal(fetchedUrls[0], googleUrl);
});

test('does not refetch a small icon on every render', async (t) => {
  restoreGlobalsAfter(t, ['FileReader', 'document', 'fetch']);
  delete globalThis.chrome;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return { ok: true, status: 200, blob: async () => ({ size: 64 }) };
  };
  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = 'data:image/png;base64,aWNvbg==';
      this.onloadend?.();
    }
  };
  globalThis.document = { querySelectorAll: () => [] };

  const cache = {
    'https://example.com': {
      dataUrl: 'data:image/png;base64,b2xk',
      updatedAt: Date.now()
    }
  };
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: () => {
      throw new Error('fresh cache must not schedule a fetch');
    }
  });
  const attachSmall = () => {
    const img = { dataset: {}, style: {} };
    controller.attach({
      element: { classList: { add() {} } },
      iconWrap: { appendChild() {}, textContent: '' },
      img,
      link: { title: 'Example', url: 'https://example.com/' }
    });
    img.naturalWidth = 32;
    img.naturalHeight = 32;
    img.onload();
    return img;
  };

  attachSmall();
  await flush();
  assert.equal(fetchCount, 1);
  assert.equal(typeof cache['https://example.com'].lowResCheckedAt, 'number');

  // Second render of the same 32px icon: the upgrade was already attempted.
  attachSmall();
  await flush();
  assert.equal(fetchCount, 1);
});

test('handles Chrome source directly without fetching or caching', (t) => {
  restoreGlobalsAfter(t, ['chrome']);
  globalThis.chrome = { runtime: { id: 'extension-id' } };
  let idleTaskScheduled = false;
  const controller = createFaviconController({
    getFaviconCache: () => {
      throw new Error('Chrome source must not check cache');
    },
    persistFaviconCache: () => {
      throw new Error('Chrome source must not persist cache');
    },
    queueIdleTask: () => {
      idleTaskScheduled = true;
    }
  });
  const img = { dataset: {} };
  let appendedImg = null;

  controller.attach({
    element: { classList: { add() {} } },
    iconWrap: {
      appendChild: (node) => {
        appendedImg = node;
      },
      textContent: ''
    },
    img,
    link: {
      faviconSource: FAVICON_SOURCES.chrome,
      title: 'Example',
      url: 'https://example.com/'
    }
  });

  assert.equal(
    img.src,
    'chrome-extension://extension-id/_favicon/?pageUrl=https%3A%2F%2Fexample.com%2F&size=1024'
  );
  assert.equal(appendedImg, img);
  assert.equal(idleTaskScheduled, false);
});
