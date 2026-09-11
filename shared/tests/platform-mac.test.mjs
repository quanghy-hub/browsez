import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isMacOS,
  normalizeShortcut,
  formatShortcutDisplay,
} from '../platform-mac/keys.js';
import {
  isMacTrackpadWheel,
  InertiaFilter,
  getTrackpadPinchDelta,
} from '../platform-mac/trackpad.js';

test('keys: isMacOS detects darwin on Node or Mac on browser', () => {
  assert.equal(isMacOS(), process.platform === 'darwin');
});

test('keys: normalizeShortcut translates metaKey to Cmd on macOS', () => {
  const macEvent = {
    key: 'k',
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
  };

  assert.equal(normalizeShortcut(macEvent, true), 'Cmd+K');

  const macMultiEvent = {
    key: 'p',
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: true,
  };

  assert.equal(normalizeShortcut(macMultiEvent, true), 'Cmd+Shift+P');

  // Bare modifier should return empty
  assert.equal(normalizeShortcut({ key: 'Meta', metaKey: true }, true), '');

  // Windows/Linux with Ctrl
  const winEvent = {
    key: 's',
    metaKey: false,
    ctrlKey: true,
    altKey: false,
    shiftKey: false,
  };
  assert.equal(normalizeShortcut(winEvent, false), 'Ctrl+S');
});

test('keys: formatShortcutDisplay generates Apple symbols on Mac', () => {
  assert.equal(formatShortcutDisplay('Cmd+K', true), '⌘ K');
  assert.equal(formatShortcutDisplay('Cmd+Shift+P', true), '⌘ ⇧ P');
  assert.equal(formatShortcutDisplay('Option+Enter', true), '⌥ ↩');
  assert.equal(formatShortcutDisplay('Cmd+K', false), 'Ctrl+K');
});

test('trackpad: isMacTrackpadWheel recognizes fluid trackpad events', () => {
  // Discrete mouse wheel click
  const mouseWheel = { deltaMode: 0, deltaX: 0, deltaY: 100 };
  assert.equal(isMacTrackpadWheel(mouseWheel), false);

  // Trackpad multi-axis gesture (e.g. horizontal swipe or slight angle)
  const trackpadSwipe = { deltaMode: 0, deltaX: 12, deltaY: 20 };
  assert.equal(isMacTrackpadWheel(trackpadSwipe), true);

  // Trackpad fractional tiny increment
  const trackpadFractional = { deltaMode: 0, deltaX: 0, deltaY: 2.35 };
  assert.equal(isMacTrackpadWheel(trackpadFractional), true);
});

test('trackpad: InertiaFilter distinguishes initial finger stroke from decaying inertia', () => {
  const filter = new InertiaFilter(100);

  // Initial event
  const ev1 = { deltaY: 50 };
  assert.equal(filter.filter(ev1), true);

  // Rapid strictly decreasing events (momentum decay)
  const ev2 = { deltaY: 35 };
  const ev3 = { deltaY: 20 };
  const ev4 = { deltaY: 10 };

  filter.filter(ev2);
  const isDecay3 = filter.filter(ev3);
  const isDecay4 = filter.filter(ev4);

  assert.equal(isDecay4, false); // Decaying momentum filtered out
});

test('trackpad: getTrackpadPinchDelta detects pinch zoom', () => {
  const normalWheel = { ctrlKey: false, deltaY: 20 };
  assert.equal(getTrackpadPinchDelta(normalWheel), null);

  const pinchIn = { ctrlKey: true, deltaY: -15 };
  assert.ok(getTrackpadPinchDelta(pinchIn) > 0);

  const pinchOut = { ctrlKey: true, deltaY: 20 };
  assert.ok(getTrackpadPinchDelta(pinchOut) < 0);
});
