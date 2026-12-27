import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// Tests run from shared/apps/reel or from dist/<platform>/reel: find the repo root from either.
function findRepoRoot(start) {
  let dir = start;
  while (!fs.existsSync(path.join(dir, 'shared', 'apps', 'reel'))) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error('repo root not found');
    dir = up;
  }
  return dir;
}
const REPO_ROOT = findRepoRoot(ROOT);
const SCRIPTS_DIR = path.join(REPO_ROOT, 'shared', 'apps', 'reel', 'scripts');
// The extension root is the app root (shared/apps/reel or dist/<platform>/reel).
const EXT_DIR = fs.existsSync(path.join(ROOT, 'Reel', 'manifest.json')) ? path.join(ROOT, 'Reel') : ROOT;
const extUrl = (rel) => pathToFileURL(path.join(EXT_DIR, rel)).href;

const { buildNativeRequest } = await import(extUrl('background/nativeRequest.js'));
const { getMediaKind, normalizeCandidate } = await import(extUrl('background/media.js'));

const SELF = { extensionId: 'reel-id', extensionBaseUrl: 'chrome-extension://reel-id/' };
const CONTENT_SENDER = { id: 'reel-id', tab: { id: 7 }, url: 'https://evil.example/' };
const POPUP_SENDER = { id: 'reel-id', url: 'chrome-extension://reel-id/popup.html' };

test('native requests: only allow-listed actions and fields reach the host', () => {
  assert.ok(buildNativeRequest({ action: 'download' }, { id: 'other-ext' }, SELF).error);
  assert.ok(buildNativeRequest({ action: 'rm_rf' }, CONTENT_SENDER, SELF).error);
  assert.ok(buildNativeRequest({ action: 'toString' }, CONTENT_SENDER, SELF).error);

  const { request } = buildNativeRequest(
    { action: 'play', url: 'https://example.com/v', fallback_url: '', save_dir: '/etc', extra: { a: 1 } },
    CONTENT_SENDER,
    SELF,
  );
  assert.deepEqual(Object.keys(request).sort(), ['action', 'fallback_url', 'url']);
});

test('native requests: web pages may only pass http(s) URLs', () => {
  const magnet = 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567';
  const fromPage = buildNativeRequest(
    { action: 'download', downloader: 'gopeed', url: magnet },
    CONTENT_SENDER,
    SELF,
  );
  assert.ok(fromPage.error);

  const fromPopup = buildNativeRequest(
    { action: 'download', downloader: 'gopeed', url: magnet, subtitle_languages: 'vi,en' },
    POPUP_SENDER,
    SELF,
  );
  assert.equal(fromPopup.request.url, magnet);
  assert.equal('subtitle_languages' in fromPopup.request, false);
});

test('native requests: job management actions require extension pages', () => {
  const downloadsWindowSender = {
    id: 'reel-id',
    tab: { id: 9, url: 'chrome-extension://reel-id/downloads.html' },
    frameId: 0,
    url: 'chrome-extension://reel-id/downloads.html',
  };
  const iframeSpoofSender = {
    id: 'reel-id',
    tab: { id: 7, url: 'https://evil.example/' },
    frameId: 1,
    url: 'chrome-extension://reel-id/downloads.html',
  };
  const missingTabUrlSpoof = {
    id: 'reel-id',
    tab: { id: 7 },
    frameId: 0,
    url: 'chrome-extension://reel-id/downloads.html',
  };

  for (const action of ['list_jobs', 'stop_job', 'resume_job', 'retry_job', 'remove_job', 'clear_finished_jobs', 'open_folder']) {
    const blocked = buildNativeRequest({ action, job_id: 'job-a-1', save_dir: 'Downloads' }, CONTENT_SENDER, SELF);
    assert.ok(blocked.error, `${action} must be blocked from content scripts`);
    const blockedIframe = buildNativeRequest({ action, job_id: 'job-a-1' }, iframeSpoofSender, SELF);
    assert.ok(blockedIframe.error, `${action} must be blocked from non-top-level/web-tab iframes`);
    const blockedMissingTab = buildNativeRequest({ action, job_id: 'job-a-1' }, missingTabUrlSpoof, SELF);
    assert.ok(blockedMissingTab.error, `${action} must be blocked when sender.tab.url is absent`);
    const allowedPopup = buildNativeRequest({ action, job_id: 'job-a-1', save_dir: 'Downloads' }, POPUP_SENDER, SELF);
    assert.equal(allowedPopup.request.action, action);
    const allowedWindow = buildNativeRequest({ action, job_id: 'job-a-1', save_dir: 'Downloads' }, downloadsWindowSender, SELF);
    assert.equal(allowedWindow.request.action, action);
  }
});

test('media detection: DASH needs a real .mpd path, kinds are re-derived', () => {
  assert.equal(getMediaKind('https://example.com/dashboard/stats'), '');
  assert.equal(getMediaKind('https://cdn.example.com/stream.mpd?token=1'), 'dash');
  assert.equal(getMediaKind('https://cdn.example.com/master.m3u8'), 'hls');
  assert.equal(getMediaKind('https://cdn.example.com/a', 'media'), 'video');

  assert.equal(normalizeCandidate({ url: 'https://example.com/dashboard', kind: 'hls' }), null);
  assert.equal(normalizeCandidate({ url: 'blob:https://example.com/x', kind: 'video' }), null);
  assert.equal(normalizeCandidate({ url: 'https://cdn.example.com/v.mp4', kind: 'hls' }).kind, 'video');
});

function loadModalContext() {
  const attachModes = [];
  const makeElement = (tag) => ({
    tag,
    children: [],
    style: {},
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener() {},
    remove() {
      this.removed = true;
    },
    attachShadow(init) {
      attachModes.push(init.mode);
      return makeElement('#shadow-root');
    },
  });
  const body = makeElement('body');
  const sandbox = {
    document: {
      createElement: makeElement,
      body,
      documentElement: body,
      getElementById: () => null,
    },
    chrome: { runtime: { sendMessage() {} } },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  for (const file of ['content/modalStyles.js', 'content/downloadModal.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(EXT_DIR, file), 'utf8'), sandbox);
  }
  return { Reel: sandbox.Reel, attachModes, body };
}

test('download modal: rendered in a closed shadow root as a native dialog', () => {
  const { Reel, attachModes, body } = loadModalContext();
  const shown = [];
  Reel.createToolAndResolutionFields = () => {
    const select = { parentElement: {}, options: [], onchange: null, value: 'ytdlp' };
    return { toolSelect: select, resField: { style: {} }, resSelect: select, toolHint: { textContent: '' } };
  };
  Reel.createModalHeader = () => ({});
  Reel.createSaveField = () => ({ saveField: {}, saveSelect: {} });
  Reel.createTextField = () => ({});
  Reel.createAdvancedFields = () => ({
    grid: {},
    itemLimitInput: {},
    threadCountInput: {},
  });
  Reel.createModalButtons = () => ({});
  Reel.createElement = (tag) =>
    body.appendChild({
      tag,
      appendChild() {},
      addEventListener() {},
      style: {},
      showModal() {
        shown.push(tag);
      },
    });
  Reel.getDownloaderHint = () => '';

  Reel.renderDownloadModal('https://example.com/v', { resolutions: [] });

  assert.deepEqual(attachModes, ['closed']);
  assert.deepEqual(shown, ['dialog']);
  assert.ok(Reel.MODAL_CSS.includes('#tenzaa-download-modal'));
});

test('download modal: shell is viewport-safe and keeps a visible focus ring', () => {
  const { Reel } = loadModalContext();
  assert.match(Reel.MODAL_CSS, /dialog#tenzaa-download-modal/);
  assert.match(Reel.MODAL_CSS, /width: min\(440px, calc\(100vw - 32px\)\)/);
  assert.match(Reel.MODAL_CSS, /max-height: calc\(100dvh - 32px\)/);
  assert.match(Reel.MODAL_CSS, /overflow-y: auto/);
  assert.match(Reel.MODAL_CSS, /::backdrop/);
  assert.match(Reel.MODAL_CSS, /:focus-visible/);
  assert.doesNotMatch(Reel.MODAL_CSS, /rgba\(255, 255, 255, 0\.45\)/);
});

test('download modal: buttons ignore synthetic (untrusted) clicks', () => {
  const { Reel } = loadModalContext();
  let calls = 0;
  const handler = Reel.trustedClick(() => {
    calls += 1;
  });
  handler({ isTrusted: false });
  handler(undefined);
  handler({ isTrusted: true });
  assert.equal(calls, 1);
});

test('package allow-list never ships native-host files or cookies', async () => {
  const xpiScript = path.join(SCRIPTS_DIR, 'build-xpi.mjs');
  const zipScript = path.join(SCRIPTS_DIR, 'build-zip.mjs');
  const source = fs.readFileSync(fs.existsSync(xpiScript) ? xpiScript : zipScript, 'utf8');
  const includeList = source.match(/(?:includes|XPI_INCLUDES) = \[([^\]]*)\]/)[1];
  for (const forbidden of ["'host'", "'cookies.txt'", "'scripts'", "'tests'"]) {
    assert.ok(!includeList.includes(forbidden), `${forbidden} must not be packaged`);
  }
  assert.match(includeList, /'popup\.html'/);
  assert.match(includeList, /'popup\.css'/);

  if (fs.existsSync(xpiScript)) {
    const { XPI_INCLUDES, XPI_EXCLUDES } = await import(pathToFileURL(xpiScript).href);
    const { collectIncludes } = await import(pathToFileURL(path.join(REPO_ROOT, 'shared', 'scripts', 'pack-zip.mjs')).href);
    const files = await collectIncludes(ROOT, XPI_INCLUDES, { excludes: XPI_EXCLUDES });
    const names = files.map((file) => file.name);
    assert.ok(names.includes('manifest.json'));
    assert.ok(!names.some((name) => /cookies\.txt$|\.py$|^host\//.test(name)), names.join(', '));
  }
});

// Chrome match patterns: scheme, host and a path glob compared with path + query.
function matchesPattern(pattern, url) {
  const [, scheme, host, pathGlob] = pattern.match(/^(\*|https?):\/\/([^/]+)(\/.*)$/);
  const parsed = new URL(url);
  if (scheme === '*' ? !/^https?:$/.test(parsed.protocol) : parsed.protocol !== `${scheme}:`) return false;
  if (host !== '*') return false;
  const re = new RegExp(`^${pathGlob.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(parsed.pathname + parsed.search);
}

test('webRequest: XHR/fetch is only watched for URLs that can be streams', async () => {
  const { MEDIA_URL_PATTERNS } = await import(extUrl('background/media.js'));
  const streams = [
    'https://cdn.example/hls/master.m3u8?token=1',
    'https://cdn.example/live/stream.mpd',
    'https://rr1---sn-abc.googlevideo.com/videoplayback?expire=1&mime=video%2Fmp4',
    'https://v16.tiktokcdn.com/abc/?mime_type=video_mp4',
    'https://video.fbcdn.net/v/t42/clip.mp4?_nc_cat=1',
    'https://api.example/aweme/play_addr/123',
  ];
  const apiCalls = [
    'https://api.example.com/v1/users?id=1',
    'https://www.youtube.com/youtubei/v1/next?prettyPrint=false',
    'https://example.com/dashboard/stats',
  ];
  for (const url of [...streams, ...apiCalls]) {
    const watched = MEDIA_URL_PATTERNS.some((pattern) => matchesPattern(pattern, url));
    assert.equal(watched, Boolean(getMediaKind(url, 'xmlhttprequest')), url);
  }
  for (const url of streams) assert.ok(MEDIA_URL_PATTERNS.some((p) => matchesPattern(p, url)), url);
});

test('media candidates survive the service worker going to sleep', async () => {
  const store = {};
  globalThis.chrome = {
    storage: {
      session: {
        async get(key) {
          return { [key]: store[key] };
        },
        async set(values) {
          Object.assign(store, structuredClone(values));
        },
        async remove(key) {
          delete store[key];
        },
      },
    },
  };
  try {
    const before = await import(`${extUrl('background/media.js')}?worker=1`);
    await before.rememberMediaCandidate(5, { url: 'https://cdn.example/a', type: 'media' });
    await before.rememberMediaCandidate(5, { url: 'https://cdn.example/master.m3u8' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(store['mediaCandidates:5'].length, 2);

    // A restarted worker starts with an empty map.
    const after = await import(`${extUrl('background/media.js')}?worker=2`);
    assert.equal(after.getTabCandidates(5).length, 0);
    const restored = await after.loadTabCandidates(5);
    assert.deepEqual(restored.map((item) => item.kind), ['hls', 'video']);

    after.clearTabCandidates(5);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(store['mediaCandidates:5'], undefined);
  } finally {
    delete globalThis.chrome;
  }
});
