/**
 * Escape closes exactly one layer: modal, then Settings, then edit mode.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { closeTopmostLayer } from '../src/newtab/layers.js';

function harness(open) {
  const calls = [];
  return {
    calls,
    layers: {
      isModalOpen: () => open.includes('modal'),
      isSettingsOpen: () => open.includes('settings'),
      isEditMode: () => open.includes('edit-mode'),
      closeModal: () => calls.push('modal'),
      closeSettings: () => calls.push('settings'),
      exitEditMode: () => calls.push('edit-mode')
    }
  };
}

test('Escape closes only the topmost layer', () => {
  const { calls, layers } = harness(['modal', 'settings', 'edit-mode']);
  assert.equal(closeTopmostLayer(layers), 'modal');
  assert.deepEqual(calls, ['modal']);
});

test('Escape with Settings open in edit mode stays in edit mode', () => {
  const { calls, layers } = harness(['settings', 'edit-mode']);
  assert.equal(closeTopmostLayer(layers), 'settings');
  assert.deepEqual(calls, ['settings'], 'edit mode must not be closed in the same Escape');
});

test('Escape leaves edit mode only when it is the last open layer', () => {
  const { calls, layers } = harness(['edit-mode']);
  assert.equal(closeTopmostLayer(layers), 'edit-mode');
  assert.deepEqual(calls, ['edit-mode']);
});

test('Escape does nothing when no layer is open', () => {
  const { calls, layers } = harness([]);
  assert.equal(closeTopmostLayer(layers), null);
  assert.deepEqual(calls, []);
});
