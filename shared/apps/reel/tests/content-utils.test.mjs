import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REEL_ROOT = path.resolve(__dirname, '..');

function makeFakeElement(tag) {
  const el = {
    tagName: tag.toUpperCase(),
    children: [],
    attributes: {},
    listeners: {},
    style: {},
    appendChild(child) {
      el.children.push(child);
      return child;
    },
    setAttribute(name, value) {
      el.attributes[name] = String(value);
    },
    getAttribute(name) {
      return el.attributes[name] ?? null;
    },
    addEventListener(type, handler) {
      el.listeners[type] = handler;
    },
    querySelector(selector) {
      return selector === 'svg' ? el.children.find((child) => child.tagName === 'SVG') || null : null;
    },
  };
  return el;
}

function loadReelContext(hostname = 'www.youtube.com') {
  const locationObj = { hostname };
  const sandbox = {
    location: locationObj,
    document: {
      location: locationObj,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => makeFakeElement(tag),
      createElementNS: (_ns, tag) => makeFakeElement(tag),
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

test('Reel utils: platform detection matches whole domains, not substrings', () => {
  const cases = [
    ['www.youtube.com', 'youtube'],
    ['m.youtube.com', 'youtube'],
    ['notyoutube.com', 'html5'],
    ['x.com', 'twitter'],
    ['mobile.twitter.com', 'twitter'],
    ['netflix.com', 'html5'],
    ['max.com', 'html5'],
    ['dropbox.com', 'html5'],
    ['box.com', 'html5'],
    ['xbox.com', 'html5'],
    ['www.tiktok.com', 'tiktok'],
    ['www.instagram.com', 'instagram'],
    ['www.facebook.com', 'facebook'],
    ['example.com', 'html5'],
  ];
  for (const [hostname, expected] of cases) {
    assert.equal(loadReelContext(hostname).Reel.platform, expected, hostname);
  }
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

test('Reel floatingControls: action buttons are real, labelled buttons', () => {
  const ctx = loadReelContext();
  const { Reel } = ctx;

  const button = Reel.createActionButton('Tải Video', 'M0 0', 'tenzaa-download-btn');
  assert.equal(button.tagName, 'BUTTON');
  assert.equal(button.type, 'button');
  assert.equal(button.getAttribute('aria-label'), 'Tải Video');
  assert.equal(button.children[0].tagName, 'SVG');
});

test('Reel floatingControls: click handlers work without mousemove', () => {
  const ctx = loadReelContext();
  const { Reel } = ctx;
  let downloads = 0;
  let mpv = 0;
  Reel.triggerDownload = () => {
    downloads += 1;
  };
  Reel.triggerPlayMpv = () => {
    mpv += 1;
  };

  Reel.initUi();
  Reel.downloadBtn.listeners.click({ isTrusted: true });
  Reel.mpvBtn.listeners.click({ isTrusted: true });

  assert.equal(downloads, 1);
  assert.equal(mpv, 1);
});

test('Reel floatingControls: clamps coordinates into the viewport', () => {
  const ctx = loadReelContext();
  const { Reel } = ctx;
  Reel.container = { offsetWidth: 56, offsetHeight: 24 };
  ctx.innerWidth = 375;
  ctx.innerHeight = 300;
  ctx.scrollX = 0;
  ctx.scrollY = 0;

  const offscreen = Reel.clampActionPosition(-50, -20);
  assert.equal(offscreen.top, 8);
  assert.equal(offscreen.left, 8);
  const overshoot = Reel.clampActionPosition(1000, 1000);
  assert.equal(overshoot.top, 268);
  assert.equal(overshoot.left, 311);

  ctx.scrollY = 100;
  ctx.scrollX = 50;
  const scrolled = Reel.clampActionPosition(-50, -20);
  assert.equal(scrolled.top, 108);
  assert.equal(scrolled.left, 58);
});

test('Reel floatingControls: updateBtnPos clamps an off-screen anchor', () => {
  const ctx = loadReelContext();
  const { Reel } = ctx;
  Reel.container = { offsetWidth: 56, offsetHeight: 24, style: {} };
  Reel.activeVideo = {
    isConnected: true,
    getBoundingClientRect: () => ({ top: -100, left: -100, width: 10, height: 10 }),
  };
  ctx.innerWidth = 375;
  ctx.innerHeight = 300;
  ctx.scrollX = 0;
  ctx.scrollY = 0;

  Reel.updateBtnPos();

  assert.equal(Reel.container.style.top, '8px');
  assert.equal(Reel.container.style.left, '8px');
});
