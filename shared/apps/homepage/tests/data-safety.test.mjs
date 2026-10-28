import assert from 'node:assert/strict';
import test from 'node:test';

import { loadAppData } from '../src/newtab/storage.js';
import { StateStore } from '../src/newtab/state.js';
import { mergeLocalAddsIntoRemote } from '../src/newtab/sync-api.js';
import { mockChromeStorage, mockGlobal, tick } from './test-globals.mjs';

const link = (id, order, extra = {}) => ({
  _id: id,
  parent: 'G',
  order,
  updatedAt: 1000,
  url: `https://${id}.test/`,
  ...extra
});

/* ========== ORDER SURVIVES A SYNC CONFLICT ========== */

test('a local reorder survives a conflict merge with an unchanged cloud copy', () => {
  const remote = {
    links: [link('a', 0), link('b', 1), link('c', 2)],
    groups: { list: ['G', 'H', 'K'] }
  };
  const local = {
    links: [
      link('c', 0, { orderUpdatedAt: 5000 }),
      link('a', 1, { orderUpdatedAt: 5000 }),
      link('b', 2, { orderUpdatedAt: 5000 })
    ],
    groups: { list: ['G', 'K', 'H'], orderUpdatedAt: 5000 }
  };
  const merged = mergeLocalAddsIntoRemote(remote, local);
  const order = [...merged.links].sort((x, y) => x.order - y.order).map((item) => item._id);
  assert.deepEqual(order, ['c', 'a', 'b']);
  assert.deepEqual(merged.groups.list, ['G', 'K', 'H']);
  assert.equal(merged.groups.orderUpdatedAt, 5000);
});

test('a newer content edit on the other device keeps its content but takes the newer order', () => {
  const remote = {
    links: [link('a', 0, { title: 'Renamed', updatedAt: 9000 }), link('b', 1)],
    groups: { list: ['G'] }
  };
  const local = {
    links: [link('b', 0, { orderUpdatedAt: 5000 }), link('a', 1, { orderUpdatedAt: 5000 })],
    groups: { list: ['G'] }
  };
  const merged = mergeLocalAddsIntoRemote(remote, local);
  const a = merged.links.find((item) => item._id === 'a');
  assert.equal(a.title, 'Renamed', 'content from the newer edit');
  assert.equal(a.order, 1, 'position from the newer reorder');
});

test('an older local group order does not override a newer cloud order', () => {
  const merged = mergeLocalAddsIntoRemote(
    { links: [], groups: { list: ['G', 'K', 'H'], orderUpdatedAt: 9000 } },
    { links: [], groups: { list: ['H', 'G', 'K', 'New'], orderUpdatedAt: 4000 } }
  );
  assert.deepEqual(merged.groups.list, ['G', 'K', 'H', 'New']);
});

test('reordering stamps the order clock on the whole group and on the group list', (t) => {
  mockChromeStorage(t, {});
  const store = new StateStore();
  store.links = [link('a', 0), link('b', 1), link('c', 2), link('x', 0, { parent: 'H' })];
  store.groups = { list: ['G', 'H', 'K'], pinned: [], selected: 'G' };

  store.reorderLink('c', 'a', 'G');
  const g = store.getLinksForGroup('G');
  assert.deepEqual(
    g.map((item) => item._id),
    ['c', 'a', 'b']
  );
  assert.ok(
    g.every((item) => item.orderUpdatedAt > 0),
    'every link of the group gets the clock'
  );
  assert.equal(store.links.find((item) => item._id === 'x').orderUpdatedAt, undefined);

  store.reorderGroup('K', 'H');
  assert.deepEqual(store.groups.list, ['G', 'K', 'H']);
  assert.ok(store.groups.orderUpdatedAt > 0);
});

test('a pull that merges cloud data keeps the local order made after the last push', (t) => {
  mockChromeStorage(t, {});
  const store = new StateStore();
  store.links = [link('a', 0), link('b', 1)];
  store.groups = { list: ['G', 'H'], pinned: [], selected: 'G' };
  store.moveLink('b', -1);
  store.moveGroup('H', -1);

  store.applyImportedState({
    links: [link('a', 0), link('b', 1), link('n', 2, { title: 'from cloud' })],
    groups: { list: ['G', 'H'] }
  });
  assert.deepEqual(
    store.getLinksForGroup('G').map((item) => item._id),
    ['b', 'a', 'n']
  );
  assert.deepEqual(store.groups.list, ['H', 'G']);
});

/* ========== GROUP DELETE CAN BE UNDONE ========== */

test('undo brings back a deleted group with its links, position and pin', (t) => {
  mockChromeStorage(t, {});
  const store = new StateStore();
  store.profileId = 'macbook';
  store.links = [link('a', 0), link('b', 1), link('h', 0, { parent: 'H' })];
  store.groups = { list: ['P', 'G', 'H'], pinned: ['P', 'G'], selected: 'H' };
  store.profiles = { mobile: { pinned: ['G'], selected: 'G', settings: {} } };

  const snapshot = store.deleteGroup('G');
  assert.ok(snapshot);
  assert.equal(store.groups.list.includes('G'), false);
  assert.equal(store.isGroupAlive('G'), false);
  assert.ok(store.deletedMap.a && store.deletedMap.b);

  assert.equal(store.restoreGroup(snapshot), true);
  assert.deepEqual(store.groups.list, ['P', 'G', 'H']);
  assert.deepEqual(store.groups.pinned, ['P', 'G']);
  assert.deepEqual(store.profiles.mobile.pinned, ['G'], "other profiles' pins come back too");
  assert.equal(store.isGroupAlive('G'), true, 'newer than its tombstone');
  assert.deepEqual(
    store.getLinksForGroup('G').map((item) => item._id),
    ['a', 'b']
  );
  assert.equal(store.deletedMap.a, undefined);
  assert.equal(store.restoreGroup(snapshot), false, 'only once');
});

/* ========== FAILED SAVES ARE NOT SILENT ========== */

test('a failed save is retried after freeing icon storage, then reported', async (t) => {
  const storage = mockChromeStorage(t, { 'favicon:https://gone.test': { dataUrl: 'data:x' } });
  let failWrites = 2;
  const realSet = globalThis.chrome.storage.local.set;
  globalThis.chrome.storage.local.set = (obj, cb) => {
    if ('links' in obj && failWrites > 0) {
      failWrites -= 1;
      // Like Chrome: lastError is only set while the callback runs.
      const runtime = globalThis.chrome.runtime;
      setTimeout(() => {
        runtime.lastError = { message: 'QUOTA_BYTES quota exceeded' };
        cb?.();
        delete runtime.lastError;
      }, 0);
      return;
    }
    realSet(obj, cb);
  };
  const store = new StateStore();
  store.links = [link('a', 0)];
  store.groups = { list: ['G', 'H'], pinned: [], selected: 'G' };
  const errors = [];
  store.onSaveError = (message) => errors.push(message);

  store.saveData({ skipAutoSync: true });
  for (let i = 0; i < 50 && !errors.length; i += 1) await tick(5);
  assert.equal(failWrites, 0, 'retried once');
  assert.equal(
    'favicon:https://gone.test' in storage.backing,
    false,
    'stale icons were dropped first'
  );
  assert.deepEqual(errors, ['QUOTA_BYTES quota exceeded']);
});

/* ========== DELETING EVERY LINK DOES NOT BRING THE STARTER LINKS BACK ========== */

test('an emptied page stays empty after reload; starter links only on a fresh install', async (t) => {
  mockChromeStorage(t, { links: [], groups: { list: ['Mine', 'Other'] } });
  const state = {};
  await loadAppData(state);
  assert.deepEqual(state.links, []);
  assert.deepEqual(state.groups.list, ['Mine', 'Other']);

  mockGlobal(t, 'chrome', undefined);
  mockChromeStorage(t, {});
  const fresh = {};
  await loadAppData(fresh);
  assert.ok(fresh.links.length > 0, 'fresh install gets the starter links');
});

/* ========== ACCIDENTAL EDIT MODE / RESTORE ========== */

function fakeElement(extra = {}) {
  const handlers = {};
  return {
    value: '',
    textContent: '',
    className: '',
    title: '',
    disabled: false,
    addEventListener(type, fn) {
      (handlers[type] = handlers[type] || []).push(fn);
    },
    async fire(type, event = {}) {
      for (const fn of handlers[type] || []) await fn(event);
    },
    ...extra
  };
}

test('holding the mouse on a link does not enter edit mode; on the background it does', async (t) => {
  const listeners = {};
  mockGlobal(t, 'document', {
    addEventListener: (type, fn) => (listeners[type] = listeners[type] || []).push(fn)
  });
  const { bindEditModeActivation } = await import('../src/newtab/edit-mode.js');
  let entered = 0;
  bindEditModeActivation({
    enterEditMode: () => {
      entered += 1;
    },
    exitEditMode: () => {},
    isEditMode: () => false,
    isTouchDevice: false
  });
  const target = (selectorMatch) => ({
    closest: (selector) => (selector.includes(selectorMatch) ? {} : null)
  });
  const press = (el) =>
    listeners.mousedown.forEach((fn) => fn({ button: 0, target: el, clientX: 5, clientY: 5 }));

  press(target('.link-item'));
  await tick(520);
  assert.equal(entered, 0, 'a long press on a link (start of a drag) is ignored');

  press(target('#main-container'));
  await tick(520);
  assert.equal(entered, 1);
});

test('Restore needs a second click: the first one only shows what the backup holds', async (t) => {
  mockChromeStorage(t, {});
  const snapshot = {
    backupUpdatedAt: '2026-10-27T18:00:00.000Z',
    links: [{ _id: 'a' }, { _id: 'b' }],
    groups: { list: ['G'] }
  };
  const requests = [];
  mockGlobal(t, 'fetch', async (url, opts = {}) => {
    requests.push(`${opts.method || 'GET'} ${new URL(url).pathname}`);
    const body = url.includes('/backup/')
      ? snapshot
      : { revision: 3, links: [], groups: { list: [] } };
    return { ok: true, status: 200, json: async () => body };
  });
  mockGlobal(t, 'window', { addEventListener() {} });
  mockGlobal(t, 'document', {
    visibilityState: 'visible',
    addEventListener() {},
    removeEventListener() {}
  });
  const { createSyncController } = await import('../src/newtab/sync-controller.js');
  const dom = {
    syncWorkerUrlInput: fakeElement({ value: 'https://worker.example.dev' }),
    syncApiCodeInput: fakeElement({ value: 'secret' }),
    syncProfileSelect: fakeElement({ value: 'macbook' }),
    syncDelayInput: fakeElement({ value: '5' }),
    syncStatus: fakeElement(),
    verifySyncBtn: fakeElement(),
    syncPush: fakeElement(),
    syncRestoreA: fakeElement({ textContent: 'Restore A' }),
    syncRestoreB: fakeElement({ textContent: 'Restore B' })
  };
  let replaced = 0;
  const controller = createSyncController({
    applyImportedState: () => {},
    dom,
    getRevision: () => 3,
    getState: () => ({ links: [], groups: { list: [], pinned: [] }, settings: {} }),
    persistCurrentProfile: () => {},
    refreshSettingsControls: () => {},
    render: () => {},
    replaceState: () => {
      replaced += 1;
    },
    saveData: () => {},
    setRevision: () => {},
    switchProfile: () => {}
  });
  controller.bind();

  await dom.syncRestoreA.fire('click');
  assert.equal(replaced, 0, 'nothing is restored on the first click');
  assert.equal(dom.syncRestoreA.textContent, 'Confirm A?');
  assert.match(dom.syncStatus.textContent, /2 links/);

  await dom.syncRestoreA.fire('click');
  assert.equal(replaced, 1, 'the second click restores the backup it showed');
  assert.equal(dom.syncRestoreA.textContent, 'Restore A');
  assert.equal(
    requests.filter((r) => r.includes('/backup/a')).length,
    1,
    'the backup is fetched once'
  );
});
