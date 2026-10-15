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
  const fromPage = buildNativeRequest(
    { action: 'download', downloader: 'subliminal', url: '~/Movies' },
    CONTENT_SENDER,
    SELF,
  );
  assert.ok(fromPage.error);

  const fromPopup = buildNativeRequest(
    { action: 'download', downloader: 'subliminal', url: '~/Movies' },
    POPUP_SENDER,
    SELF,
  );
  assert.equal(fromPopup.request.url, '~/Movies');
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

test('download modal: rendered in a closed shadow root', () => {
  const { Reel, attachModes, body } = loadModalContext();
  Reel.createToolAndResolutionFields = () => {
    const select = { parentElement: {}, options: [], onchange: null };
    return { toolSelect: select, resField: {}, resSelect: select, toolHint: {} };
  };
  Reel.createModalHeader = () => ({});
  Reel.createSaveField = () => ({ saveField: {}, saveSelect: {} });
  Reel.createTextField = () => ({});
  Reel.createAdvancedFields = () => ({ grid: {} });
  Reel.createModalButtons = () => ({});
  Reel.createElement = (tag) => body.appendChild({ tag, appendChild() {}, addEventListener() {}, style: {} });
  Reel.getDownloaderHint = () => '';
  try {
    Reel.renderDownloadModal('https://example.com/v', { resolutions: [] });
  } catch {
    // The stubs are minimal; only the shadow-root creation matters here.
  }
  assert.deepEqual(attachModes, ['closed']);
  assert.ok(Reel.MODAL_CSS.includes('#tenzaa-download-modal'));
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
