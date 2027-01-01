import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createFaviconController,
  FAVICON_CACHE_TTL,
  FAVICON_RETRY_TTL
} from '../src/newtab/favicon-controller.js';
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

test('legacy Chrome-source links automatically resolve through the unified best-icon pipeline', async (t) => {
  restoreGlobalsAfter(t, ['chrome', 'document', 'fetch', 'FileReader']);
  globalThis.chrome = { runtime: { id: 'extension-id' } };
  globalThis.document = { querySelectorAll: () => [] };
  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = 'data:image/png;base64,SEk=';
      this.onloadend?.();
    }
  };
  const fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(url);
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/png' }),
      blob: async () => ({ size: 128 })
    };
  };

  const cache = {};
  let idleTask;
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: (task) => {
      idleTask = task;
    }
  });
  const img = { dataset: {}, style: {} };
  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img,
    link: {
      faviconSource: FAVICON_SOURCES.chrome,
      title: 'Example',
      url: 'https://example.com/'
    }
  });

  assert.equal(img.src, undefined);
  assert.ok(idleTask, 'legacy chrome link schedules unified best-icon fetch');
  idleTask();
  await flush();

  assert.equal(fetched[0], 'https://www.google.com/s2/favicons?domain=example.com&sz=128');
  assert.equal(img.src, 'data:image/png;base64,SEk=');
  assert.equal(cache['https://example.com'].faviconSource, FAVICON_SOURCES.google);
});

test('falls back to Chromium _favicon when Google S2 responds without an icon', async (t) => {
  restoreGlobalsAfter(t, ['chrome', 'document', 'fetch']);
  globalThis.chrome = { runtime: { id: 'extension-id' } };
  globalThis.fetch = async () => ({ ok: false, status: 404 });
  globalThis.document = { querySelectorAll: () => [] };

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
  const img = { dataset: {}, isConnected: false, style: {} };
  const iconWrap = { appendChild() {}, textContent: '' };

  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap,
    img,
    link: {
      faviconSource: FAVICON_SOURCES.google,
      title: 'Example',
      url: 'https://example.com/'
    }
  });
  idleTask();
  await flush();

  assert.equal(
    img.src,
    'chrome-extension://extension-id/_favicon/?pageUrl=https%3A%2F%2Fexample.com%2F&size=192'
  );
  assert.equal(img.dataset.chromeFallbackTried, '1');
  assert.equal(cache['https://example.com'].chromeFallback, true);
  assert.deepEqual(persisted, ['https://example.com']);

  // A subsequent render reuses the cached chromeFallback without re-fetching Google.
  const img2 = { dataset: {}, isConnected: false, style: {} };
  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img: img2,
    link: {
      faviconSource: FAVICON_SOURCES.google,
      title: 'Example',
      url: 'https://example.com/'
    }
  });
  assert.equal(
    img2.src,
    'chrome-extension://extension-id/_favicon/?pageUrl=https%3A%2F%2Fexample.com%2F&size=192'
  );
  // A low-resolution local `_favicon/` icon must not loop back into Google S2.
  img2.naturalWidth = 16;
  img2.naturalHeight = 16;
  img2.onload();
  assert.equal(cache['https://example.com'].lowResCheckedAt, undefined);
});

test('falls back to Chromium _favicon once when direct Google S2 image fails to load', (t) => {
  restoreGlobalsAfter(t, ['chrome', 'document']);
  globalThis.chrome = { runtime: { id: 'extension-id' } };
  globalThis.document = { querySelectorAll: () => [] };

  const cache = {};
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: () => {}
  });
  const img = { dataset: {}, style: {} };
  const iconWrap = { appendChild() {}, textContent: '' };

  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap,
    img,
    link: {
      faviconSource: FAVICON_SOURCES.google,
      title: 'Example',
      url: 'https://example.com/'
    }
  });

  img.onerror();
  assert.equal(
    img.src,
    'chrome-extension://extension-id/_favicon/?pageUrl=https%3A%2F%2Fexample.com%2F&size=192'
  );
  assert.equal(cache['https://example.com'], undefined);

  // If `_favicon/` also fails, fall back to the letter tile.
  img.onerror();
  assert.equal(iconWrap.textContent, 'E');
  assert.equal(cache['https://example.com'].fallback, true);
});

test('falls back to Chromium _favicon temporarily on a 16x16 Google S2 placeholder globe after trying icon.horse', async (t) => {
  restoreGlobalsAfter(t, ['chrome', 'document', 'fetch']);
  globalThis.chrome = { runtime: { id: 'extension-id' } };
  globalThis.document = { querySelectorAll: () => [] };
  const fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(url);
    return { ok: false, status: 404 };
  };

  const cache = {};
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: () => {}
  });
  const img = { dataset: {}, isConnected: false, style: {} };

  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img,
    link: {
      faviconSource: FAVICON_SOURCES.google,
      title: 'Example',
      url: 'https://example.com/'
    }
  });

  img.src = getDefaultFaviconUrl('https://example.com/');
  img.naturalWidth = 16;
  img.naturalHeight = 16;
  img.onload();
  await flush();

  assert.deepEqual(fetched, ['https://icon.horse/icon/example.com?fallback=404']);
  assert.equal(
    img.src,
    'chrome-extension://extension-id/_favicon/?pageUrl=https%3A%2F%2Fexample.com%2F&size=192'
  );
  assert.equal(cache['https://example.com'].chromeFallback, true);
  assert.equal(cache['https://example.com'].ttl, FAVICON_RETRY_TTL);
});

test('upgrades a low-resolution Google icon via icon.horse only when sharper', async (t) => {
  restoreGlobalsAfter(t, ['chrome', 'FileReader', 'Image', 'document', 'fetch']);
  globalThis.chrome = { runtime: { id: 'extension-id' } };
  const fetchedUrls = [];
  globalThis.fetch = async (url) => {
    fetchedUrls.push(url);
    return { ok: true, status: 200, blob: async () => ({ size: 128 }) };
  };
  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = 'data:image/png;base64,aGlnaA==';
      this.onloadend?.();
    }
  };
  let nextProbeSize = 256;
  globalThis.Image = class {
    set src(_value) {
      this.naturalWidth = nextProbeSize;
      this.naturalHeight = nextProbeSize;
      queueMicrotask(() => this.onload?.());
    }
  };
  globalThis.document = { querySelectorAll: () => [] };

  const cache = {
    'https://github.com': {
      dataUrl: 'data:image/png;base64,bG93',
      sourceUrl: getDefaultFaviconUrl('https://github.com/'),
      updatedAt: Date.now()
    }
  };
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: () => {}
  });
  const img = { dataset: {}, isConnected: false, style: {} };

  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img,
    link: { faviconSource: FAVICON_SOURCES.google, title: 'GitHub', url: 'https://github.com/' }
  });
  img.naturalWidth = 32;
  img.naturalHeight = 32;
  img.onload();
  await flush();

  assert.deepEqual(fetchedUrls, ['https://icon.horse/icon/github.com?fallback=404']);
  assert.equal(img.src, 'data:image/png;base64,aGlnaA==');
  assert.equal(cache['https://github.com'].sourceUrl, 'https://icon.horse/icon/github.com?fallback=404');

  // When icon.horse is not sharper than the current icon, keep the current icon.
  nextProbeSize = 16;
  const cacheSmall = {
    'https://example.org': {
      dataUrl: 'data:image/png;base64,MzJweA==',
      sourceUrl: getDefaultFaviconUrl('https://example.org/'),
      updatedAt: Date.now()
    }
  };
  const controllerSmall = createFaviconController({
    getFaviconCache: () => cacheSmall,
    persistFaviconCache: () => {},
    queueIdleTask: () => {}
  });
  const imgSmall = { dataset: {}, isConnected: false, style: {} };
  controllerSmall.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img: imgSmall,
    link: {
      faviconSource: FAVICON_SOURCES.google,
      title: 'Example',
      url: 'https://example.org/'
    }
  });
  imgSmall.naturalWidth = 32;
  imgSmall.naturalHeight = 32;
  imgSmall.onload();
  await flush();

  assert.equal(imgSmall.src, 'data:image/png;base64,MzJweA==');
  assert.equal(cacheSmall['https://example.org'].dataUrl, 'data:image/png;base64,MzJweA==');
});

test('a new Google link refreshes a low-res icon cached from local _favicon', async (t) => {
  restoreGlobalsAfter(t, ['FileReader', 'document', 'fetch']);
  const pageUrl = 'https://example.com/new-page';
  const googleUrl = getDefaultFaviconUrl(pageUrl);
  // Both URLs share the cache key 'https://example.com/new-page'.
  const cacheKey = 'https://example.com/new-page';
  const cache = {
    [cacheKey]: {
      dataUrl: 'data:image/png;base64,bG9jYWw=',
      sourceUrl: 'chrome-extension://extension-id/_favicon/?pageUrl=https%3A%2F%2Fexample.com%2F',
      faviconSource: FAVICON_SOURCES.chrome,
      updatedAt: Date.now()
    }
  };
  const fetchedUrls = [];
  globalThis.fetch = async (url) => {
    fetchedUrls.push(url);
    return { ok: true, status: 200, blob: async () => ({ size: 128 }) };
  };
  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = 'data:image/png;base64,c2hhcnA=';
      this.onloadend?.();
    }
  };
  globalThis.document = { querySelectorAll: () => [] };
  let idleTask;
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: (task) => {
      idleTask = task;
    }
  });
  const img = { dataset: {}, isConnected: false, style: {} };

  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img,
    link: { faviconSource: FAVICON_SOURCES.google, title: 'Example', url: pageUrl }
  });

  assert.equal(typeof idleTask, 'function', 'stale local cache must trigger a Google refresh');
  idleTask();
  await flush();

  assert.deepEqual(fetchedUrls, [googleUrl]);
  assert.equal(img.src, 'data:image/png;base64,c2hhcnA=');
  assert.equal(cache[cacheKey].sourceUrl, googleUrl);
  assert.equal(cache[cacheKey].faviconSource, FAVICON_SOURCES.google);
});

test('local/LAN URLs use Chromium _favicon directly without remote fetches or upgrade loops', (t) => {
  restoreGlobalsAfter(t, ['chrome', 'document', 'fetch']);
  let fetchCalls = 0;
  let idleCalls = 0;
  globalThis.chrome = { runtime: { id: 'extension-id' } };
  globalThis.document = { querySelectorAll: () => [] };
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return { ok: false, status: 404 };
  };

  const controller = createFaviconController({
    getFaviconCache: () => ({}),
    persistFaviconCache: () => {},
    queueIdleTask: () => {
      idleCalls += 1;
    }
  });
  for (const url of ['http://localhost:8317/', 'http://127.0.0.1:3000/', 'http://tool.local/']) {
    const img = { dataset: {}, style: {} };
    controller.attach({
      element: { classList: { add() {}, remove() {} } },
      iconWrap: { appendChild() {}, textContent: '' },
      img,
      link: { title: 'CLI', url }
    });
    assert.equal(
      img.src,
      `chrome-extension://extension-id/_favicon/?pageUrl=${encodeURIComponent(url)}&size=192`
    );
    assert.equal(img.dataset.chromeUpgradeTried, '1');
  }
  assert.equal(fetchCalls, 0);
  assert.equal(idleCalls, 0);

  // Without Chromium `_favicon/`, local URLs show the letter tile with zero fetches.
  delete globalThis.chrome;
  const img = { dataset: {}, style: {} };
  const iconWrap = { appendChild() {}, textContent: '' };
  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap,
    img,
    link: { title: 'CLI', url: 'http://localhost:8317/' }
  });
  assert.equal(iconWrap.textContent, 'C');
  assert.equal(fetchCalls, 0);
  assert.equal(idleCalls, 0);
});

test('persists chromeFallback for the short retry TTL on a Google S2 placeholder globe response', async (t) => {
  restoreGlobalsAfter(t, ['chrome', 'document', 'fetch', 'FileReader']);
  const globe =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAsSAAALEgHS3X78AAACiElEQVQ4EaVTzU8TURCf2tJuS7tQtlRb6UKBIkQwkRRSEzkQgyEc6lkOKgcOph78Y+CgjXjDs2i44FXY9AMTlQRUELZapVlouy3d7kKtb0Zr0MSLTvL2zb75eL838xtTvV6H/xELBptMJojeXLCXyobnyog4YhzXYvmCFi6qVSfaeRdXdrfaU1areV5KykmX06rcvzumjY/1ggkR3Jh+bNf1mr8v1D5bLuvR3qDgFbvbBJYIrE1mCIoCrKxsHuzK+Rzvsi29+6DEbTZz9unijEYI8ObBgXOzlcrx9OAlXyDYKUCzwwrDQx1wVDGg089Dt+gR3mxmhcUnaWeoxwMbm/vzDFzmDEKMMNhquRqduT1KwXiGt0vre6iSeAUHNDE0d26NBtAXY9BACQyjFusKuL2Ry+IPb/Y9ZglwuVscdHaknUChqLF/O4jn3V5dP4mhgRJgwSYm+gV0Oi3XrvYB30yvhGa7BS70eGFHPoTJyQHhMK+F0ZesRVVznvXw5Ixv7/C10moEo6OZXbWvlFAF9FVZDOqEABUMRIkMd8GnLwVWg9/RkJF9sA4oDfYQAuzzjqzwvnaRUFxn/X2ZlmGLXAE7AL52B4xHgqAUqrC1nSNuoJkQtLkdqReszz/9aRvq90NOKdOS1nch8TpL555WDp49f3uAMXhACRjD5j4ykuCtf5PP7Fm1b0DIsl/VHGezzP1KwOiZQobFF9YyjSRYQETRENSlVzI8iK9mWlzckpSSCQHVALmN9Az1euDho9Xo8vKGd2rqooA8yBcrwHgCqYR0kMkWci08t/R+W4ljDCanWTg9TJGwGNaNk3vYZ7VUdeKsYJGFNkfSzjXNrSX20s4/h6kB81/271ghG17l+rPTAAAAAElFTkSuQmCC';
  globalThis.chrome = { runtime: { id: 'extension-id' } };
  globalThis.document = { querySelectorAll: () => [] };
  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = globe;
      this.onloadend?.();
    }
  };
  let fetchCalls = 0;
  globalThis.fetch = async (url) => {
    fetchCalls += 1;
    if (url.includes('www.google.com/s2/favicons')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        blob: async () => ({ size: 128 })
      };
    }
    return { ok: false, status: 404 };
  };

  const cache = {};
  let idleTask;
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: (task) => {
      idleTask = task;
    }
  });
  const img = { dataset: {}, isConnected: false, style: {} };
  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img,
    link: { title: 'NoIcon', url: 'https://noicon.example.com/' }
  });
  idleTask();
  await flush();

  assert.equal(cache['https://noicon.example.com'].chromeFallback, true);
  assert.equal(cache['https://noicon.example.com'].ttl, FAVICON_RETRY_TTL);

  // Opening a new tab within the retry TTL reuses `_favicon/` without re-fetching,
  // even if the `_favicon/` image itself is smaller than 48px.
  fetchCalls = 0;
  idleTask = null;
  const img2 = { dataset: {}, isConnected: false, style: {} };
  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img: img2,
    link: { title: 'NoIcon', url: 'https://noicon.example.com/' }
  });
  assert.equal(idleTask, null);
  img2.naturalWidth = 16;
  img2.naturalHeight = 16;
  img2.onload();
  await flush();
  assert.equal(fetchCalls, 0);
  assert.equal(cache['https://noicon.example.com'].lowResCheckedAt, undefined);
});

test('cache miss waits for sync credentials so cold-start fetches still use Worker /favicon', async (t) => {
  restoreGlobalsAfter(t, ['document', 'fetch', 'FileReader']);
  globalThis.document = { querySelectorAll: () => [] };
  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
      this.onloadend?.();
    }
  };
  let creds = null;
  let resolveCreds;
  const waitForSyncConfig = () =>
    new Promise((resolve) => {
      resolveCreds = () => {
        creds = { workerUrl: 'https://sync.example.com', apiCode: 'secret' };
        resolve();
      };
    });
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(url);
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/svg+xml', 'x-favicon-source': 'direct' }),
      blob: async () => ({ size: 32 })
    };
  };

  const cache = {};
  let idleTask;
  const controller = createFaviconController({
    getFaviconCache: () => cache,
    persistFaviconCache: () => {},
    queueIdleTask: (task) => {
      idleTask = task;
    },
    getSyncConfig: () => creds,
    waitForSyncConfig
  });
  controller.attach({
    element: { classList: { add() {}, remove() {} } },
    iconWrap: { appendChild() {}, textContent: '' },
    img: { dataset: {}, isConnected: false, style: {} },
    link: { title: 'App', url: 'https://app.example.com/' }
  });
  idleTask();
  await flush();
  assert.equal(seen.length, 0, 'waits until sync credentials load');

  resolveCreds();
  await flush();
  assert.deepEqual(seen, ['https://sync.example.com/favicon?domain=app.example.com']);
});
