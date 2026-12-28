import assert from 'node:assert/strict';
import test from 'node:test';

import { isValidWorkerUrl } from '../src/newtab/cloudflare-sync.js';
import { StateStore } from '../src/newtab/state.js';
import {
  buildExportData,
  buildRestoredState,
  isGroupAlive,
  mergeLocalAddsIntoRemote
} from '../src/newtab/sync-api.js';
import { AUTO_RESTORE_INTERVAL_MS, createSyncController } from '../src/newtab/sync-controller.js';
import { createRestoreOps } from '../src/newtab/sync-controller-restore.js';
import { mockChromeStorage, mockGlobal } from './test-globals.mjs';

/* ========== GROUP TOMBSTONES vs RE-CREATION ========== */

test('a group name is alive again once re-created after its tombstone', () => {
  assert.equal(isGroupAlive('Work', {}, {}), true);
  assert.equal(isGroupAlive('Work', { Work: 100 }, {}), false);
  assert.equal(isGroupAlive('Work', { Work: 100 }, { Work: 100 }), false);
  assert.equal(isGroupAlive('Work', { Work: 100 }, { Work: 101 }), true);
  assert.equal(isGroupAlive('Work', { Work: 200 }, { Work: 101 }), false);
});

test('rename Work → Job → Work keeps the group through local and cloud merges', () => {
  const store = new StateStore();
  store.groups = { list: ['Work', 'Home'], pinned: [], selected: 'Work' };

  // Work → Job
  store.recordDeletedGroups('Work');
  store.recordCreatedGroups('Job');
  store.groups.list = ['Job', 'Home'];
  // Job → Work (same millisecond is fine: stamps are strictly ordered)
  store.recordDeletedGroups('Job');
  store.recordCreatedGroups('Work');
  store.groups.list = ['Work', 'Home'];

  assert.equal(store.isGroupAlive('Work'), true);
  assert.equal(store.isGroupAlive('Job'), false);

  const exported = buildExportData({ ...store, settings: {}, links: [] });
  assert.ok(exported.groupsCreatedMap.Work > exported.deletedGroupsMap.Work);

  const cloud = {
    links: [],
    groups: { list: ['Job', 'Home'] },
    deletedGroupsMap: { Work: store.deletedGroupsMap.Work },
    groupsCreatedMap: { Job: store.groupsCreatedMap.Job }
  };
  const merged = mergeLocalAddsIntoRemote(cloud, {
    links: [],
    groups: store.groups,
    deletedMap: {},
    deletedGroupsMap: store.deletedGroupsMap,
    groupsCreatedMap: store.groupsCreatedMap
  });
  assert.deepEqual(merged.groups.list.sort(), ['Home', 'Work']);

  // Pulling the merged cloud state back keeps Work visible too.
  store.applyImportedState({ ...merged, profiles: {} });
  assert.ok(store.groups.list.includes('Work'));
  assert.ok(!store.groups.list.includes('Job'));
});

test('recordDeletedGroups always refreshes the tombstone (delete after re-create)', () => {
  const store = new StateStore();
  store.deletedGroupsMap = { A: 10 };
  store.groupsCreatedMap = { A: 5_000_000_000_000 }; // far future (clock skew)
  store.recordDeletedGroups('A');
  assert.equal(store.isGroupAlive('A'), false);
  store.recordCreatedGroups('A');
  assert.equal(store.isGroupAlive('A'), true);
});

/* ========== RESTORE A/B = REPLACE ========== */

test('buildRestoredState replaces instead of merging', () => {
  // Real time: the tombstones it writes are pruned by the 90-day TTL, like everywhere else.
  const now = Date.now();
  const snapshot = {
    links: [
      { _id: 'kept', parent: 'G1', url: 'https://kept.app', updatedAt: 10 },
      { _id: 'deleted-later', parent: 'G1', url: 'https://back.app', updatedAt: 10 }
    ],
    groups: { list: ['G1'] },
    deletedMap: {},
    deletedGroupsMap: {}
  };
  const local = {
    links: [
      { _id: 'kept', parent: 'G1', url: 'https://kept.app', updatedAt: 500 },
      { _id: 'added-later', parent: 'G2', url: 'https://new.app', updatedAt: 600 }
    ],
    groups: { list: ['G1', 'G2'] },
    deletedMap: { 'deleted-later': 700 },
    deletedGroupsMap: { G1: 650 },
    groupsCreatedMap: {}
  };
  const cloud = {
    links: [{ _id: 'cloud-only', parent: 'G1', url: 'https://cloud.app', updatedAt: 800 }],
    groups: { list: ['G1', 'G3'] }
  };

  const restored = buildRestoredState(snapshot, { local, cloud, now });

  assert.deepEqual(restored.links.map((link) => link._id).sort(), ['deleted-later', 'kept']);
  assert.ok(restored.links.every((link) => link.updatedAt === now));
  assert.equal(restored.deletedMap['deleted-later'], undefined, 'restore undoes the delete');
  assert.equal(restored.deletedMap['added-later'], now, 'links added since are removed');
  assert.equal(restored.deletedMap['cloud-only'], now, 'cloud-only links are removed');
  assert.deepEqual(restored.groups.list, ['G1']);
  assert.equal(isGroupAlive('G1', restored.deletedGroupsMap, restored.groupsCreatedMap), true);
  assert.equal(isGroupAlive('G2', restored.deletedGroupsMap, restored.groupsCreatedMap), false);
  assert.equal(isGroupAlive('G3', restored.deletedGroupsMap, restored.groupsCreatedMap), false);

  // Any later merge (other devices, server 409 path) keeps the restored data.
  const merged = mergeLocalAddsIntoRemote(
    { ...cloud, deletedMap: local.deletedMap, deletedGroupsMap: local.deletedGroupsMap },
    restored
  );
  assert.deepEqual(merged.links.map((link) => link._id).sort(), ['deleted-later', 'kept']);
  assert.deepEqual(merged.groups.list, ['G1']);
});

function syncDom() {
  return {
    syncWorkerUrlInput: { value: 'https://worker.example.dev' },
    syncApiCodeInput: { value: 'secret' },
    syncStatus: { textContent: '', className: '' }
  };
}

function controllerFor(state, hooks = {}) {
  let revision = hooks.initialRevision ?? null;
  return createSyncController({
    applyImportedState: hooks.applyImportedState || (() => {}),
    dom: hooks.dom || syncDom(),
    getRevision: () => revision,
    getState: () => state,
    persistCurrentProfile: () => {},
    refreshSettingsControls: () => {},
    render: () => {},
    replaceState: hooks.replaceState || (() => {}),
    saveData: () => {},
    setRevision: (next) => {
      revision = next;
    },
    switchProfile: () => {}
  });
}

test('double 409 keeps local edits pending and schedules a retry', async (t) => {
  const { setCalls } = mockChromeStorage(t, { syncPending: true });
  const remote = {
    revision: 9,
    links: [{ _id: 'remote-1', parent: 'G1', url: 'https://remote.app' }],
    groups: { list: ['G1'] },
    profiles: {}
  };
  mockGlobal(t, 'fetch', async (_url, opts = {}) => {
    if ((opts.method || 'GET') === 'GET') {
      return { ok: true, status: 200, json: async () => remote };
    }
    return { ok: false, status: 409, statusText: 'Conflict', json: async () => ({}) };
  });

  const retryDelays = [];
  const realSetTimeout = globalThis.setTimeout;
  mockGlobal(t, 'setTimeout', (fn, delay, ...args) => {
    if (delay >= 1000) {
      retryDelays.push(delay); // record the retry instead of letting it fire later
      return 0;
    }
    return realSetTimeout(fn, delay, ...args);
  });

  const state = {
    links: [{ _id: 'local-1', parent: 'G1', url: 'https://local.app' }],
    groups: { list: ['G1'], pinned: [], selected: '' },
    settings: {},
    profileId: 'macbook'
  };
  const controller = controllerFor(state, { initialRevision: 3 });
  await controller.loadSavedPending();
  await controller.bootstrapCloud({ force: true });

  const pendingWrites = setCalls.filter((entry) => 'syncPending' in entry);
  assert.equal(pendingWrites.at(-1).syncPending, true, 'edits are not in the cloud yet');
  assert.ok(retryDelays.length > 0, 'a retry push is scheduled');
});

test('restore pushes the backup as-is on top of the current cloud revision', async (t) => {
  mockChromeStorage(t, {});
  const backup = {
    revision: 4,
    links: [{ _id: 'old', parent: 'G1', url: 'https://old.app', updatedAt: 1 }],
    groups: { list: ['G1'] },
    profiles: {}
  };
  const cloud = {
    revision: 12,
    links: [{ _id: 'newer', parent: 'G1', url: 'https://newer.app', updatedAt: 5 }],
    groups: { list: ['G1'] },
    profiles: {}
  };
  const puts = [];
  mockGlobal(t, 'fetch', async (url, opts = {}) => {
    if ((opts.method || 'GET') === 'PUT') {
      const body = JSON.parse(opts.body);
      puts.push(body);
      return { ok: true, status: 200, json: async () => ({ ...body, revision: 13 }) };
    }
    const payload = String(url).includes('/backup/') ? backup : cloud;
    return { ok: true, status: 200, json: async () => payload };
  });

  const store = new StateStore();
  store.links = [{ _id: 'mine', parent: 'G1', url: 'https://mine.app', updatedAt: 9 }];
  store.groups = { list: ['G1'], pinned: [], selected: 'G1' };
  const state = () => ({
    links: store.links,
    groups: store.groups,
    settings: store.settings,
    profileId: store.profileId,
    deletedMap: store.deletedMap,
    deletedGroupsMap: store.deletedGroupsMap,
    groupsCreatedMap: store.groupsCreatedMap
  });

  let revision = 11;
  const controller = createSyncController({
    applyImportedState: () => {},
    dom: syncDom(),
    getRevision: () => revision,
    getState: state,
    persistCurrentProfile: () => {},
    refreshSettingsControls: () => {},
    render: () => {},
    replaceState: (snapshot, current) => store.replaceWithSnapshot(snapshot, current),
    saveData: () => {},
    setRevision: (next) => {
      revision = next;
    },
    switchProfile: () => {}
  });

  await controller.restoreFromBackup('a');

  assert.equal(puts.length, 1);
  assert.equal(puts[0].baseRevision, 12, 'no merge: PUT against the live cloud revision');
  assert.deepEqual(
    puts[0].links.map((link) => link._id),
    ['old']
  );
  assert.ok(puts[0].deletedMap.newer && puts[0].deletedMap.mine);
  assert.deepEqual(
    store.links.map((link) => link._id),
    ['old']
  );
  assert.equal(revision, 13);
});

test('auto-restore polls at most once a minute', () => {
  assert.ok(AUTO_RESTORE_INTERVAL_MS >= 60_000);
});

/* ========== WORKER URL VALIDATION ========== */

test('only well-formed https worker URLs receive the API code', () => {
  assert.equal(isValidWorkerUrl('https://extension.me.workers.dev'), true);
  assert.equal(isValidWorkerUrl('extension.me.workers.dev'), true);
  assert.equal(isValidWorkerUrl('http://localhost:8787'), true);
  assert.equal(isValidWorkerUrl('http://example.workers.dev'), false);
  assert.equal(isValidWorkerUrl('https://extension'), false);
  assert.equal(isValidWorkerUrl('https://extension.m'), false);
  assert.equal(isValidWorkerUrl('https://user:pw@example.workers.dev'), false);
  assert.equal(isValidWorkerUrl(''), false);
  assert.equal(isValidWorkerUrl('javascript:alert(1)'), false);
});

/* ========== CROSS-TAB STORAGE CHANGES ========== */

test('applyExternalChanges merges tombstones and ignores this tab’s own writes', () => {
  const now = Date.now();
  const store = new StateStore();
  store.links = [{ _id: 'a', parent: 'G', url: 'https://a.app' }];
  store.groups = { list: ['G'], pinned: [], selected: 'G' };
  store.deletedMap = { x: now - 1000 };

  const own = store.applyExternalChanges({
    links: { newValue: [] },
    lastWriter: { newValue: { id: store.writerId, seq: 1 } }
  });
  assert.equal(own, false);
  assert.equal(store.links.length, 1, 'own write is not re-applied');

  const changed = store.applyExternalChanges({
    links: { newValue: [] },
    deletedMap: { newValue: { a: now } },
    syncRevision: { newValue: 42 },
    lastWriter: { newValue: { id: 'other-tab', seq: 7 } }
  });
  assert.equal(changed, true);
  assert.deepEqual(store.links, []);
  assert.deepEqual(
    store.deletedMap,
    { x: now - 1000, a: now },
    'tombstones are merged, never dropped'
  );
  assert.equal(store.syncRevision, 42);
});

test('undo restores a deleted link newer than its tombstone', (t) => {
  mockChromeStorage(t, {});
  const store = new StateStore();
  store.links = [
    { _id: 'a', parent: 'G', url: 'https://a.app', order: 0 },
    { _id: 'b', parent: 'G', url: 'https://b.app', order: 1 }
  ];
  store.groups = { list: ['G'], pinned: [], selected: 'G' };

  const removed = store.deleteLink('a');
  assert.ok(store.deletedMap.a);
  assert.equal(store.restoreLink(removed), true);
  assert.equal(store.deletedMap.a, undefined);
  assert.deepEqual(
    store.getLinksForGroup('G').map((link) => link._id),
    ['a', 'b']
  );
});

test('keyboard reordering moves links and groups one slot', (t) => {
  mockChromeStorage(t, {});
  const store = new StateStore();
  store.links = [
    { _id: 'a', parent: 'G', url: 'https://a.app', order: 0 },
    { _id: 'b', parent: 'G', url: 'https://b.app', order: 1 }
  ];
  store.groups = { list: ['P', 'G', 'H'], pinned: ['P'], selected: 'G' };

  assert.equal(store.moveLink('a', 1), true);
  assert.deepEqual(
    store.getLinksForGroup('G').map((link) => link._id),
    ['b', 'a']
  );
  assert.equal(store.moveLink('a', 1), false, 'cannot move past the end');

  assert.equal(store.moveGroup('H', -1), true);
  assert.deepEqual(store.groups.list, ['P', 'H', 'G']);
  assert.equal(store.moveGroup('P', 1), false, 'single pinned group stays put');
});

test('onRestoreClick aborts when sync config changes during or after backup preview fetch', async (t) => {
  mockChromeStorage(t, { links: [], groups: { list: ['Work'], pinned: [], selected: 'Work' } });
  let resolveFetch;
  const fetchPromise = new Promise((resolve) => {
    resolveFetch = resolve;
  });
  let puts = 0;
  mockGlobal(t, 'fetch', async (_url, opts) => {
    if (opts?.method === 'PUT') {
      puts += 1;
      return { ok: true, status: 200, json: async () => ({ revision: 2 }) };
    }
    return fetchPromise;
  });

  const dom = syncDom();
  dom.syncApiCodeInput.value = 'code-a';
  let replaced = 0;
  const store = new StateStore();
  store.links = [{ _id: 'keep', parent: 'Work', url: 'https://keep.example' }];
  const state = {
    pendingEpoch: 0,
    configEpoch: 0,
    disposed: false,
    isRestoring: false,
    isBackupRestoring: false,
    armedRestore: null
  };
  let currentKey = 'a';
  const restoreOps = createRestoreOps({
    applyRemoteState: () => {},
    dom,
    formatSyncStamp: () => 'now',
    getRevision: () => 1,
    getState: () => store,
    refreshSettingsControls: () => {},
    render: () => {},
    replaceState: () => {
      replaced += 1;
    },
    revisionText: (rev) => `rev ${rev}`,
    saveData: () => true,
    setSyncStatus: (msg) => {
      dom.syncStatus.textContent = msg;
    },
    state,
    captureSyncEpoch: () => ({
      pendingEpoch: state.pendingEpoch,
      configEpoch: state.configEpoch,
      configKey: currentKey
    }),
    isStaleSyncEpoch: (cap) => cap.configKey !== currentKey || cap.configEpoch !== state.configEpoch
  });

  const button = { textContent: 'Restore A' };
  const firstClick = restoreOps.onRestoreClick('a', button);
  // Switch sync account while first-click backup preview fetch is in flight.
  dom.syncApiCodeInput.value = 'code-b';
  currentKey = 'b';
  state.configEpoch += 1;
  resolveFetch({
    ok: true,
    status: 200,
    json: async () => ({ backupUpdatedAt: '2026-12-28T00:00:00Z', links: [{ _id: 'old' }] })
  });
  await firstClick;
  assert.equal(button.textContent, 'Restore A', 'stale preview must not arm restore button');
  assert.match(dom.syncStatus.textContent, /cancelled/i);
  assert.equal(replaced, 0);
  assert.equal(puts, 0);
});
