import test from 'node:test';
import assert from 'node:assert/strict';
import {
  scoreMediaCandidate,
  pickBestMediaCandidate,
  isValidVideoElement,
  isPointInsideRect,
  getYoutubeThumbnailAnchor,
  findHoveredMediaElement,
  calculateAnchorPosition
} from '../media-detector/index.js';
import '../media-detector/index.global.js';

test('scoreMediaCandidate evaluates stream priority correctly', () => {
  const hlsMaster = { url: 'https://cdn.example.com/live/master.m3u8', kind: 'hls' };
  const hlsAudio = { url: 'https://cdn.example.com/live/audio.m3u8', kind: 'hls' };
  const mp4Video = { url: 'https://cdn.example.com/video.mp4', kind: 'video' };
  const blobStream = { url: 'blob:https://cdn.example.com/uuid', kind: 'video' };

  assert.ok(scoreMediaCandidate(hlsMaster) > scoreMediaCandidate(hlsAudio));
  assert.ok(scoreMediaCandidate(hlsMaster) > scoreMediaCandidate(mp4Video));
  assert.ok(scoreMediaCandidate(blobStream) < 0);
});

test('pickBestMediaCandidate selects the optimal stream', () => {
  const candidates = [
    { url: 'blob:https://example.com/123', kind: 'video', time: 100 },
    { url: 'https://example.com/video.mp4', kind: 'video', time: 200 },
    { url: 'https://example.com/master.m3u8', kind: 'hls', time: 150 },
    { url: 'https://example.com/audio.m3u8', kind: 'hls', time: 300 }
  ];

  const best = pickBestMediaCandidate(candidates);
  assert.equal(best.url, 'https://example.com/master.m3u8');
  assert.equal(best.kind, 'hls');

  assert.equal(pickBestMediaCandidate([]), null);
  assert.equal(pickBestMediaCandidate(null), null);
});

test('isValidVideoElement identifies active video elements', () => {
  const validWithDuration = {
    tagName: 'VIDEO',
    isConnected: true,
    duration: 120,
    currentTime: 0,
    paused: true
  };
  assert.equal(isValidVideoElement(validWithDuration), true);

  const validWithSrc = {
    tagName: 'video',
    isConnected: true,
    currentSrc: 'https://cdn.example.com/video.mp4',
    duration: 0
  };
  assert.equal(isValidVideoElement(validWithSrc), true);

  const disconnected = {
    tagName: 'video',
    isConnected: false,
    duration: 120
  };
  assert.equal(isValidVideoElement(disconnected), false);

  const nonVideo = {
    tagName: 'DIV',
    isConnected: true,
    duration: 120
  };
  assert.equal(isValidVideoElement(nonVideo), false);
});

test('media-detector globalThis.BrowsezMedia works identically', () => {
  const kit = globalThis.BrowsezMedia;
  assert.ok(kit, 'BrowsezMedia should be registered on globalThis');
  assert.equal(typeof kit.scoreMediaCandidate, 'function');
  assert.equal(typeof kit.pickBestMediaCandidate, 'function');
  assert.equal(typeof kit.isValidVideoElement, 'function');
  assert.equal(typeof kit.isPointInsideRect, 'function');
  assert.equal(typeof kit.getYoutubeThumbnailAnchor, 'function');
  assert.equal(typeof kit.calculateAnchorPosition, 'function');
});

test('media-detector: isPointInsideRect checks bounds accurately', () => {
  const rect = { left: 100, right: 300, top: 50, bottom: 200 };
  assert.equal(isPointInsideRect(150, 100, rect), true);
  assert.equal(isPointInsideRect(50, 100, rect), false);
  assert.equal(isPointInsideRect(150, 250, rect), false);
  assert.equal(isPointInsideRect(100, 50, rect), true);
});

test('media-detector: calculateAnchorPosition computes overlay coordinates', () => {
  const rect = { left: 100, right: 300, top: 100, bottom: 300, width: 200, height: 200 };
  const pos = calculateAnchorPosition(rect, 60, 30, { offsetY: 10, includeScroll: false });
  // left = 100 + 200/2 - 60/2 = 170
  // top = 100 + 10 = 110
  assert.equal(pos.left, 170);
  assert.equal(pos.top, 110);
});

test('media-detector: getYoutubeThumbnailAnchor finds anchor or querySelector', () => {
  const matchingSelf = {
    isConnected: true,
    matches: (sel) => sel.includes('ytd-thumbnail'),
    querySelector: () => null
  };
  assert.equal(getYoutubeThumbnailAnchor(matchingSelf), matchingSelf);

  const innerAnchor = { id: 'inner-thumb' };
  const parentNode = {
    isConnected: true,
    matches: () => false,
    querySelector: (sel) => (sel.includes('ytd-thumbnail') ? innerAnchor : null)
  };
  assert.equal(getYoutubeThumbnailAnchor(parentNode), innerAnchor);
});

