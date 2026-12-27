import assert from 'node:assert/strict';
import test from 'node:test';

import { createModalController } from '../src/newtab/modal-controller.js';
import { StateStore } from '../src/newtab/state.js';
import { saveAppData } from '../src/newtab/storage.js';
import { importWorker, mockChromeStorage, mockGlobal } from './test-globals.mjs';

const { writeState } = await importWorker('storage.js');

function fakeElement(extra = {}) {
  const handlers = {};
  return {
    value: '',
    textContent: '',
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(type, fn) {
      (handlers[type] = handlers[type] || []).push(fn);
    },
    async fire(type, event = {}) {
      for (const fn of handlers[type] || []) await fn(event);
    },
    appendChild() {},
    setAttribute() {},
    setCustomValidity() {},
    reportValidity() {},
    focus() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    ...extra
  };
}

function modalDom() {
  return {
    faviconPreviewChrome: fakeElement(),
    faviconPreviewGoogle: fakeElement(),
    faviconSourceInputs: [fakeElement(), fakeElement()],
    faviconSourceOptions: fakeElement(),
    inputGroup: fakeElement(),
    inputGroupName: fakeElement(),
    inputName: fakeElement(),
    inputUrl: fakeElement(),
    modalBodyGroup: fakeElement(),
    modalBodyLink: fakeElement(),
    modalCancel: fakeElement(),
    modalDelete: fakeElement(),
    modalOverlay: fakeElement(),
    modalPin: fakeElement(),
    modalSave: fakeElement(),
    modalTitle: fakeElement()
  };
}

/* ========== SELECTION NEVER FALLS BACK SILENTLY TO THE FIRST GROUP ========== */

test('add-link modal repairs an orphan selectedGroup to the first non-pinned group', (t) => {
  mockGlobal(t, 'document', {
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    createElement: () => fakeElement()
  });
  const dom = modalDom();
  const groups = { list: ['A', '☓ ', 'D', 'C'], pinned: ['A'], selected: 'gone' };
  let selected = 'gone';
  const controller = createModalController({
    dom,
    deleteGroup: () => {},
    deleteLink: () => {},
    getGroups: () => groups,
    getLinks: () => [],
    getLinksForGroup: () => [],
    getSelectedGroup: () => selected,
    normalizeGroupOrders: () => {},
    recordCreatedGroups: () => {},
    recordDeletedGroups: () => {},
    renameGroupInProfiles: () => {},
    render: () => {},
    saveData: () => {},
    setSelectedGroup: (name) => {
      selected = name;
      groups.selected = name;
    },
    stampGroupOrder: () => {},
    togglePinGroup: () => {}
  });

  controller.fillAddLinkModal('https://example.com', 'Example', 'gone');
  assert.equal(selected, '☓ ', 'the visible selection is repaired, not just the select box');
  assert.equal(dom.inputGroup.value, '☓ ', 'new link targets the repaired group, not list[0]');
});

/* ========== GROUP ORDER CLOCK COVERS EVERY groups.list MUTATION ========== */

test('delete, restore, create, rename and reorder all advance orderUpdatedAt', async (t) => {
  mockChromeStorage(t, {});
  const store = new StateStore();
  store.groups = { list: ['P', 'G', 'H'], pinned: ['P'], selected: 'G', orderUpdatedAt: 10 };
  store.profiles = {};

  store.recordDeletedGroups('G');
  store.deleteGroup('G');
  assert.ok(store.groups.orderUpdatedAt > 10, 'delete bumps the clock');
  const afterDelete = store.groups.orderUpdatedAt;

  assert.equal(store.restoreGroup({ name: 'G', listIndex: 1, links: [] }), true);
  assert.ok(store.groups.orderUpdatedAt > afterDelete, 'restore bumps the clock');
  const afterRestore = store.groups.orderUpdatedAt;

  store.reorderGroup('H', 'G');
  assert.ok(store.groups.orderUpdatedAt > afterRestore, 'reorder bumps the clock');
  const afterReorder = store.groups.orderUpdatedAt;

  assert.equal(store.moveGroup('G', -1), true);
  assert.ok(store.groups.orderUpdatedAt > afterReorder, 'keyboard move bumps the clock');
});

test('create and rename groups bump orderUpdatedAt through the modal', (t) => {
  mockGlobal(t, 'document', {
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    createElement: () => fakeElement()
  });
  const dom = modalDom();
  const groups = { list: ['A', 'B'], pinned: ['A'], selected: 'B', orderUpdatedAt: 10 };
  let stamps = 0;
  const controller = createModalController({
    dom,
    deleteGroup: () => {},
    deleteLink: () => {},
    getGroups: () => groups,
    getLinks: () => [],
    getLinksForGroup: () => [],
    getSelectedGroup: () => groups.selected,
    normalizeGroupOrders: () => {},
    recordCreatedGroups: () => {},
    recordDeletedGroups: () => {},
    renameGroupInProfiles: () => {},
    render: () => {},
    saveData: () => {},
    setSelectedGroup: (name) => {
      groups.selected = name;
    },
    stampGroupOrder: () => {
      stamps += 1;
    },
    togglePinGroup: () => {}
  });

  controller.openModal('add-group');
  dom.inputGroupName.value = 'C';
  dom.modalSave.fire('click');
  assert.equal(stamps, 1, 'creating a group bumps the order clock');

  controller.openModal('edit-group', 'B');
  dom.inputGroupName.value = 'D';
  dom.modalSave.fire('click');
  assert.equal(stamps, 2, 'renaming a group bumps the order clock');
});

/* ========== LOCAL / REMOTE MERGE KEEPS SELECTION AND PROFILE VALID ========== */

test('saveAppData re-validates selectedGroup after tombstone pruning', async (t) => {
  const now = Date.now();
  mockChromeStorage(t, {
    groups: { list: ['A', 'G'], orderUpdatedAt: 20 },
    profiles: { macbook: { pinned: ['A'], selected: 'G', settings: { iconSize: 56 } } },
    syncProfile: 'macbook',
    deletedGroupsMap: { G: now }
  });
  const store = new StateStore();
  store.profileId = 'macbook';
  store.groups = { list: ['A', 'G'], pinned: ['A'], selected: 'G', orderUpdatedAt: 20 };
  store.selectedGroup = 'G';
  store.settings = { iconSize: 56 };
  store.profiles = { macbook: { pinned: ['A'], selected: 'G', settings: { iconSize: 56 } } };
  store.deletedGroupsMap = { G: now };

  const result = await saveAppData(
    {
      links: [],
      groups: store.groups,
      settings: store.settings,
      profiles: store.profiles,
      profileId: store.profileId,
      deletedMap: {},
      deletedGroupsMap: store.deletedGroupsMap,
      groupsCreatedMap: {}
    },
    'tab-1'
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.merged.groups.list, ['A']);
  assert.equal(result.merged.groups.selected, 'A');
  assert.equal(result.merged.profiles.macbook.selected, 'A');
});

test('applyImportedState normalizes the active profile against the merged group list', () => {
  const store = new StateStore();
  store.profileId = 'macbook';
  store.groups = {
    list: ['A', 'G', 'H'],
    pinned: ['A'],
    selected: 'H',
    orderUpdatedAt: 30
  };
  store.selectedGroup = 'H';
  store.profiles = { macbook: { pinned: ['A'], selected: 'H', settings: { iconSize: 56 } } };

  // Cloud still has 'G' and is missing the locally created 'H'.
  store.applyImportedState({
    groups: { list: ['A', 'G'], orderUpdatedAt: 10 },
    links: [],
    profiles: {}
  });
  assert.ok(store.groups.list.includes('H'), 'local group is kept');
  assert.equal(store.selectedGroup, 'H', 'selection survives a stale imported group list');
  assert.equal(store.profiles.macbook.selected, 'H');
});

test('applyExternalChanges unions groups and merges profiles from another tab', () => {
  const store = new StateStore();
  store.groups = { list: ['A', 'G'], pinned: ['A'], selected: 'G', orderUpdatedAt: 20 };
  store.selectedGroup = 'G';
  store.profiles = {
    macbook: { pinned: ['A'], selected: 'G', settings: { iconSize: 56 } },
    mobile: { pinned: ['A'], selected: 'A', settings: { iconSize: 46 } }
  };

  store.applyExternalChanges({
    groups: { newValue: { list: ['A', 'H'], orderUpdatedAt: 20 } },
    profiles: {
      newValue: {
        mobile: { pinned: ['A', 'H'], selected: 'H', settings: { iconSize: 46 } }
      }
    },
    deletedMap: { newValue: {} },
    deletedGroupsMap: { newValue: {} },
    groupsCreatedMap: { newValue: {} },
    lastWriter: { newValue: { id: 'other-tab', seq: 1 } }
  });

  assert.deepEqual(store.groups.list, ['A', 'H', 'G'], 'neither tab loses its groups');
  assert.equal(store.profiles.mobile.selected, 'H', 'other profile is updated');
  assert.equal(store.profiles.macbook.selected, 'G', 'local profile is preserved');
});

/* ========== WORKER NORMALIZES PROFILE AGAINST THE MERGED GROUP LIST ========== */

test('worker normalizes the pushed profile against the merged cloud group list', async () => {
  const bucket = new MemoryBucket();
  await writeState(bucket, 'homepage', {
    baseRevision: 0,
    profileId: 'macbook',
    groups: { list: ['A', 'G'], orderUpdatedAt: 10 },
    links: [],
    profile: { pinned: ['A', 'G'], selected: 'G', settings: { iconSize: 56 } }
  });

  // Mobile creates 'H' and pins 'G' (already on the cloud but absent from its
  // incoming group list). 'G' must survive normalization against the merged list.
  const state = await writeState(bucket, 'homepage', {
    baseRevision: 1,
    profileId: 'mobile',
    groups: { list: ['A', 'H'], orderUpdatedAt: 11 },
    links: [],
    profile: { pinned: ['A', 'G'], selected: 'G', settings: { iconSize: 46 } }
  });

  assert.deepEqual(state.groups.list, ['A', 'H', 'G']);
  assert.deepEqual(state.profiles.mobile.pinned, ['A', 'G']);
  assert.equal(state.profiles.mobile.selected, 'G');
});

class MemoryBucket {
  constructor() {
    this.objects = new Map();
  }

  async get(key) {
    const value = this.objects.get(key);
    return value === undefined ? null : { json: async () => JSON.parse(value) };
  }

  async put(key, value) {
    this.objects.set(key, value);
  }

  async list({ prefix = '' } = {}) {
    const objects = [...this.objects.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => ({ key }));
    return { objects, truncated: false };
  }
}
