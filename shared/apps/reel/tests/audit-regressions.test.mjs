import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildNativeRequest,
  isExtensionPageSender
} from '../background/nativeRequest.js';
import {
  clearTabCandidates,
  loadTabCandidates,
  normalizeCandidate
} from '../background/media.js';
import { recommendEngine } from '../popup/engineRouter.js';
import { pickBestMediaCandidate } from '../popup/media-detector/index.js';

const EXT_ID = 'reel-test-id';
const EXT_BASE = `chrome-extension://${EXT_ID}/`;

test('isExtensionPageSender rejects non-top-level frames even without sender.tab', () => {
  assert.equal(
    isExtensionPageSender({ url: `${EXT_BASE}popup.html`, frameId: 1 }, EXT_BASE),
    false
  );
  assert.equal(
    isExtensionPageSender({ url: `${EXT_BASE}popup.html`, frameId: 0 }, EXT_BASE),
    true
  );
});

test('buildNativeRequest rejects traversal save_dir, unknown downloader, and missing required url', () => {
  const self = { extensionId: EXT_ID, extensionBaseUrl: EXT_BASE };
  const pageSender = {
    id: EXT_ID,
    url: 'https://example.com/watch',
    tab: { id: 1, url: 'https://example.com/watch' },
    frameId: 0
  };

  assert.ok(
    buildNativeRequest(
      { action: 'download', url: 'https://example.com/v.mp4', save_dir: '../../etc' },
      pageSender,
      self
    ).error
  );
  assert.ok(
    buildNativeRequest(
      { action: 'download', url: 'https://example.com/v.mp4', downloader: 'evil-bin' },
      pageSender,
      self
    ).error
  );
  assert.ok(
    buildNativeRequest({ action: 'download' }, pageSender, self).error
  );
});

test('normalizeCandidate rejects embedded credentials and control chars', () => {
  assert.equal(
    normalizeCandidate({ url: 'https://user:pass@example.com/video.mp4', source: 'content' }),
    null
  );
  assert.equal(
    normalizeCandidate({ url: 'https://example.com/video.mp4\r\nX:1', source: 'content' }),
    null
  );
});

test('clearTabCandidates prevents an in-flight load from resurrecting stale entries', async () => {
  let resolveGet;
  const origChrome = globalThis.chrome;
  globalThis.chrome = {
    storage: {
      session: {
        get: () =>
          new Promise((resolve) => {
            resolveGet = resolve;
          }),
        set: async () => {},
        remove: async () => {}
      }
    }
  };
  try {
    const loadPromise = loadTabCandidates(999);
    clearTabCandidates(999);
    resolveGet?.({
      mediaCandidates_999: [
        { url: 'https://cdn.example.com/old.m3u8', kind: 'hls', time: Date.now() }
      ]
    });
    const result = await loadPromise;
    assert.deepEqual(result, []);
  } finally {
    globalThis.chrome = origChrome;
  }
});

test('pickBestMediaCandidate ignores non-string and uppercase data/blob URLs safely', () => {
  const best = pickBestMediaCandidate([
    { url: 12345, kind: 'video', time: Date.now() },
    { url: 'DATA:video/mp4;base64,AAAA', kind: 'video', time: Date.now() },
    { url: 'BLOB:https://example.com/123', kind: 'video', time: Date.now() },
    { url: 'https://cdn.example.com/master.m3u8', kind: 'hls', time: Date.now() }
  ]);
  assert.equal(best?.url, 'https://cdn.example.com/master.m3u8');
});

test('recommendEngine strips trailing hostname dot and ignores stream extensions in query params', () => {
  const yt = recommendEngine('https://www.youtube.com./watch?v=dQw4w9WgXcQ');
  assert.equal(yt.engine, 'ytdlp');

  const decoy = recommendEngine('https://example.com/article?next=https://cdn.example.com/a.m3u8');
  assert.notEqual(decoy.engine, 'n-m3u8dl-re');
});
