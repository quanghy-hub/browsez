import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REEL_ROOT = path.resolve(__dirname, '..');

function loadReelContext() {
  const locationObj = { hostname: 'www.youtube.com' };
  const sandbox = {
    location: locationObj,
    document: {
      location: locationObj,
      querySelector: () => null,
      querySelectorAll: () => [],
      documentElement: { appendChild: () => {} },
      body: { appendChild: () => {} },
      getElementById: () => null
    },
    navigator: { language: 'vi-VN' },
    Reel: {}
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.window.location = locationObj;
  sandbox.window.Reel = sandbox.Reel;

  // Load foundation-kit global
  const foundationCode = fs.readFileSync(path.join(REEL_ROOT, 'popup/foundation-kit/index.global.js'), 'utf8');
  vm.runInNewContext(foundationCode, sandbox);

  // Load media-detector global
  const mediaCode = fs.readFileSync(path.join(REEL_ROOT, 'popup/media-detector/index.global.js'), 'utf8');
  vm.runInNewContext(mediaCode, sandbox);

  // Load toast-kit global
  const toastCode = fs.readFileSync(path.join(REEL_ROOT, 'shared/toast-kit/index.global.js'), 'utf8');
  vm.runInNewContext(toastCode, sandbox);

  // Load Reel content utils
  const utilsCode = fs.readFileSync(path.join(REEL_ROOT, 'content/utils.js'), 'utf8');
  vm.runInNewContext(utilsCode, sandbox);

  // Load Reel UI
  const uiCode = fs.readFileSync(path.join(REEL_ROOT, 'content/ui.js'), 'utf8');
  vm.runInNewContext(uiCode, sandbox);

  // Load Reel floatingControls
  const floatCode = fs.readFileSync(path.join(REEL_ROOT, 'content/floatingControls.js'), 'utf8');
  vm.runInNewContext(floatCode, sandbox);

  return sandbox;
}

test('Reel utils: detects media kinds correctly', () => {
  const ctx = loadReelContext();
  const { Reel } = ctx;

  assert.equal(Reel.getMediaKind('https://example.com/playlist.m3u8'), 'hls');
  assert.equal(Reel.getMediaKind('https://example.com/stream.mpd'), 'dash');
  assert.equal(Reel.getMediaKind('https://example.com/clip.mp4?source=video'), 'video');
  assert.equal(Reel.getMediaKind('https://example.com/image.jpg'), '');
});

test('Reel utils: scores media candidates via BrowsezMedia', () => {
  const ctx = loadReelContext();
  const { Reel } = ctx;

  const hlsScore = Reel.scoreMediaCandidate({ url: 'https://example.com/master.m3u8', kind: 'hls' });
  const mp4Score = Reel.scoreMediaCandidate({ url: 'https://example.com/stream.mp4', kind: 'video' });
  assert.ok(hlsScore > mp4Score);
});

test('Reel utils: cleanTitle sanitizes filename characters', () => {
  const ctx = loadReelContext();
  const { Reel } = ctx;

  const res = Reel.cleanTitle('  Dangerous / File * Name ? \n\t');
  assert.equal(res, 'Dangerous File Name');
});

test('Reel ui: showToast delegates to BrowsezToast', () => {
  const ctx = loadReelContext();
  const { Reel, BrowsezToast } = ctx;

  let toastCalled = false;
  BrowsezToast.showToast = (msg, opts) => {
    toastCalled = true;
    assert.equal(msg, 'Test message');
    assert.equal(opts.type, 'success');
    return { dismiss: () => {} };
  };

  Reel.showToast('Test message', 'success');
  assert.equal(toastCalled, true);
});

test('Reel floatingControls: delegates mouse checks and anchors to BrowsezMedia', () => {
  const ctx = loadReelContext();
  const { Reel } = ctx;

  Reel.mouseX = 150;
  Reel.mouseY = 120;
  const rect = { left: 100, right: 200, top: 100, bottom: 200 };
  assert.equal(Reel.isMouseInsideRect(rect), true);

  Reel.mouseX = 50;
  assert.equal(Reel.isMouseInsideRect(rect), false);
});

test('YouTube hover finds the thumbnail with one hit test, even under a preview player', () => {
  const ctx = loadReelContext();
  const rect = { left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 };
  const thumbnail = { getBoundingClientRect: () => rect, closest: () => null };
  const preview = { closest: () => null };
  const insideThumbnail = { closest: (selector) => (selector.includes('ytd-rich-item-renderer') ? thumbnail : null) };
  let scans = 0;
  ctx.document.querySelectorAll = () => {
    scans += 1;
    return [];
  };
  ctx.document.elementsFromPoint = (x, y) => (x === 50 && y === 60 ? [preview, insideThumbnail] : []);
  ctx.Reel.mouseX = 50;
  ctx.Reel.mouseY = 60;
  ctx.Reel.lastPointerTarget = preview;

  assert.equal(ctx.Reel.findHoveredYoutubeThumbnail(), thumbnail);
  assert.equal(scans, 0, 'no scan of every thumbnail on the page');

  ctx.Reel.mouseX = 900;
  assert.equal(ctx.Reel.findHoveredYoutubeThumbnail(), null);
});
