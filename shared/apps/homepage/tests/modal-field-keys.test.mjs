/**
 * Keys inside the modal fields: Enter saves, Escape is left for the document
 * handler so the modal can actually close.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { handleFieldKeydown } from '../src/newtab/modal-controller.js';

function fakeEvent(key, extra = {}) {
  return {
    key,
    isComposing: false,
    stopped: false,
    prevented: false,
    stopPropagation() {
      this.stopped = true;
    },
    preventDefault() {
      this.prevented = true;
    },
    ...extra
  };
}

test('Escape is not swallowed, so the modal can close', () => {
  const event = fakeEvent('Escape');
  let saves = 0;
  handleFieldKeydown(event, () => saves++);

  assert.equal(event.stopped, false, 'Escape must reach the document handler');
  assert.equal(event.prevented, false);
  assert.equal(saves, 0);
});

test('Enter saves and stops the event from leaking', () => {
  const event = fakeEvent('Enter');
  let saves = 0;
  handleFieldKeydown(event, () => saves++);

  assert.equal(event.stopped, true);
  assert.equal(event.prevented, true);
  assert.equal(saves, 1);
});

test('Enter while composing (IME) does not save', () => {
  const event = fakeEvent('Enter', { isComposing: true });
  let saves = 0;
  handleFieldKeydown(event, () => saves++);

  assert.equal(saves, 0);
  assert.equal(event.prevented, false);
});

test('other keys are stopped but do nothing', () => {
  const event = fakeEvent('a');
  let saves = 0;
  handleFieldKeydown(event, () => saves++);

  assert.equal(event.stopped, true);
  assert.equal(event.prevented, false);
  assert.equal(saves, 0);
});
