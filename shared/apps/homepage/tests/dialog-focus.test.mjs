/**
 * Keyboard focus inside an open dialog: it goes to the first control, and the
 * Tab trap never lets Shift+Tab escape from the dialog container itself.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createDialogFocus } from '../src/newtab/dialog-focus.js';
import { restoreGlobalsAfter } from './test-globals.mjs';

function createDocumentMock(t) {
  restoreGlobalsAfter(t, ['document']);
  const listeners = [];
  const doc = {
    activeElement: null,
    addEventListener: (type, handler) => listeners.push({ type, handler }),
    removeEventListener: () => {}
  };
  globalThis.document = doc;
  return { doc, listeners };
}

function createControl(doc, name) {
  return {
    name,
    closest: () => null,
    getClientRects: () => [{}],
    focus() {
      doc.activeElement = this;
    }
  };
}

function pressTab(handler, { shiftKey = false } = {}) {
  const event = {
    key: 'Tab',
    shiftKey,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    }
  };
  handler(event);
  return event;
}

test('focusFirst focuses the first control instead of the dialog box', (t) => {
  const { doc } = createDocumentMock(t);
  const first = createControl(doc, 'first');
  const second = createControl(doc, 'second');
  const overlay = { querySelectorAll: () => [first, second] };
  const dialogFocus = createDialogFocus(overlay);

  dialogFocus.activate();
  dialogFocus.focusFirst();

  assert.equal(doc.activeElement, first);
});

test('Shift+Tab from the dialog container wraps to the last control', (t) => {
  const { doc, listeners } = createDocumentMock(t);
  const first = createControl(doc, 'first');
  const last = createControl(doc, 'last');
  const overlay = { querySelectorAll: () => [first, last] };
  const dialogFocus = createDialogFocus(overlay);
  dialogFocus.activate();

  // The dialog container itself is focused (tabindex="-1") and is no tab stop.
  const container = { closest: () => null, getClientRects: () => [{}] };
  doc.activeElement = container;

  const handler = listeners.find((entry) => entry.type === 'keydown').handler;
  const event = pressTab(handler, { shiftKey: true });

  assert.equal(event.prevented, true);
  assert.equal(doc.activeElement, last);
});

test('Tab from the dialog container enters at the first control', (t) => {
  const { doc, listeners } = createDocumentMock(t);
  const first = createControl(doc, 'first');
  const last = createControl(doc, 'last');
  const overlay = { querySelectorAll: () => [first, last] };
  createDialogFocus(overlay).activate();

  doc.activeElement = { closest: () => null, getClientRects: () => [{}] };
  const handler = listeners.find((entry) => entry.type === 'keydown').handler;
  const event = pressTab(handler);

  assert.equal(event.prevented, true);
  assert.equal(doc.activeElement, first);
});

test('Tab still wraps from the last control to the first', (t) => {
  const { doc, listeners } = createDocumentMock(t);
  const first = createControl(doc, 'first');
  const last = createControl(doc, 'last');
  const overlay = { querySelectorAll: () => [first, last] };
  createDialogFocus(overlay).activate();

  doc.activeElement = last;
  const handler = listeners.find((entry) => entry.type === 'keydown').handler;
  const event = pressTab(handler);

  assert.equal(event.prevented, true);
  assert.equal(doc.activeElement, first);
});
