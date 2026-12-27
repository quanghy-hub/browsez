import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getBackupEndpoint,
  getStateEndpoint,
  mergeLocalAddsIntoRemote,
  mergeDeletedMaps,
  normalizeWorkerUrl,
  pullCloudflareState
} from '../src/newtab/sync-api.js';
import {
  normalizeDeletedMap,
  normalizeLinks,
  normalizeProfile,
  normalizeSettings
} from '../src/newtab/storage.js';
import { createSyncController } from '../src/newtab/sync-controller.js';
import { mockGlobal } from './test-globals.mjs';

test('normalizeWorkerUrl handles various edge cases correctly', () => {
  assert.equal(normalizeWorkerUrl(null), '');
  assert.equal(normalizeWorkerUrl(undefined), '');
  assert.equal(normalizeWorkerUrl('   '), '');
  assert.equal(normalizeWorkerUrl('my-worker.workers.dev///'), 'https://my-worker.workers.dev');
  assert.equal(normalizeWorkerUrl('  http://localhost:8787/  '), 'http://localhost:8787');
  assert.equal(
    normalizeWorkerUrl('https://my-worker.workers.dev'),
    'https://my-worker.workers.dev'
  );
});

test('getStateEndpoint and getBackupEndpoint format valid URLs', () => {
  assert.equal(getStateEndpoint('worker.dev'), 'https://worker.dev/sync/homepage/state');
  assert.equal(getStateEndpoint(''), '');
  assert.equal(getBackupEndpoint('worker.dev', 'a'), 'https://worker.dev/sync/homepage/backup/a');
  assert.equal(getBackupEndpoint('worker.dev', 'b'), 'https://worker.dev/sync/homepage/backup/b');
  assert.equal(getBackupEndpoint('', 'a'), '');
});

test('mergeLocalAddsIntoRemote handles null/undefined and merges non-duplicate links', () => {
  // Test with null remote state
  const mergedNullRemote = mergeLocalAddsIntoRemote(null, {
    links: [{ _id: 'l1', parent: 'G1', url: 'https://a.com' }],
    groups: { list: ['G1'] }
  });
  assert.equal(mergedNullRemote.links.length, 1);
  assert.equal(mergedNullRemote.links[0]._id, 'l1');
  assert.deepEqual(mergedNullRemote.groups.list, ['G1']);

  // Test merging remote and local without duplicating
  const remote = {
    links: [{ _id: 'l1', parent: 'G1', url: 'https://a.com' }],
    groups: { list: ['G1'] }
  };
  const local = {
    links: [
      { _id: 'l1', parent: 'G1', url: 'https://a.com' },
      { _id: 'l2', parent: 'G2', url: 'https://b.com' }
    ],
    groups: { list: ['G1'] }
  };
  const result = mergeLocalAddsIntoRemote(remote, local);

  assert.equal(result.links.length, 2);
  assert.deepEqual(
    result.links.map((l) => l._id),
    ['l1', 'l2']
  );
  // G2 should be automatically added to groups list because l2 belongs to G2
  assert.ok(result.groups.list.includes('G2'));
});

test('keeps the local version of a shared link when it was edited more recently', () => {
  const remote = {
    links: [{ _id: 'l1', url: 'https://a.com', title: 'Remote title', updatedAt: 1000 }],
    groups: { list: ['G1'] }
  };
  const local = {
    links: [{ _id: 'l1', url: 'https://a.com', title: 'Local title', updatedAt: 2000 }],
    groups: { list: ['G1'] }
  };

  const result = mergeLocalAddsIntoRemote(remote, local);

  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].title, 'Local title');
});

test('keeps the remote version of a shared link when it is newer', () => {
  const remote = {
    links: [{ _id: 'l1', url: 'https://a.com', title: 'Remote title', updatedAt: 2000 }],
    groups: { list: ['G1'] }
  };
  const local = {
    links: [{ _id: 'l1', url: 'https://a.com', title: 'Local title', updatedAt: 1000 }],
    groups: { list: ['G1'] }
  };

  const result = mergeLocalAddsIntoRemote(remote, local);

  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].title, 'Remote title');
});

test('drops local-only links that were deleted on the remote side (tombstone)', () => {
  const now = Date.now();
  const remote = {
    links: [],
    groups: { list: [] },
    deletedMap: { l1: now }
  };
  const local = {
    links: [{ _id: 'l1', url: 'https://a.com', updatedAt: now - 2000 }],
    groups: { list: ['G1'] }
  };

  const result = mergeLocalAddsIntoRemote(remote, local);

  assert.deepEqual(result.links, []);
  assert.deepEqual(result.deletedMap, { l1: now });
});

test('keeps a link edited after a remote deletion (edit-after-delete wins)', () => {
  const now = Date.now();
  const remote = {
    links: [{ _id: 'l9', url: 'https://z.com', updatedAt: now }],
    groups: { list: ['G2'] },
    deletedMap: { l1: now - 1000 }
  };
  const local = {
    links: [{ _id: 'l1', url: 'https://a.com', title: 'Edited later', updatedAt: now }],
    groups: { list: ['G1'] }
  };

  const result = mergeLocalAddsIntoRemote(remote, local);

  assert.equal(result.links.length, 2);
  assert.equal(result.links.find((l) => l._id === 'l1').title, 'Edited later');
});

test('merges deletedMap tombstones from both sides keeping the newest timestamp', () => {
  const now = Date.now();
  const remote = {
    links: [],
    groups: { list: [] },
    deletedMap: { l1: now - 300, l2: now - 300 }
  };
  const local = { links: [], groups: { list: [] }, deletedMap: { l2: now - 100 } };

  const result = mergeLocalAddsIntoRemote(remote, local);

  assert.deepEqual(result.deletedMap, { l1: now - 300, l2: now - 100 });
});

test('mergeDeletedMaps unions maps and ignores invalid entries', () => {
  const now = Date.now();
  assert.deepEqual(mergeDeletedMaps({ a: now - 3 }, { a: now - 1, b: now - 2 }, { b: 'x' }), {
    a: now - 1,
    b: now - 2
  });
  assert.deepEqual(mergeDeletedMaps(null, undefined), {});
});

test('normalizeDeletedMap keeps only recent integer tombstones', () => {
  const now = 1_700_000_000_000;
  const result = normalizeDeletedMap(
    { fresh: now - 1000, stale: now - 91 * 24 * 3600 * 1000, bad: 'x', nul: null },
    now
  );

  assert.deepEqual(result, { fresh: now - 1000 });
});

test('normalizeSettings sanitizes invalid or missing icon sizes', () => {
  assert.deepEqual(normalizeSettings(null), { iconSize: 56 });
  assert.deepEqual(normalizeSettings({ iconSize: 'invalid' }), { iconSize: 56 });
  assert.deepEqual(normalizeSettings({ iconSize: NaN }), { iconSize: 56 });
  assert.deepEqual(normalizeSettings({ iconSize: 48 }), { iconSize: 48 });
});

test('normalizeLinks filters out invalid schemes like javascript: or chrome:', () => {
  const input = [
    { _id: '1', url: 'https://example.com' },
    { _id: '2', url: 'javascript:alert(1)' },
    { _id: '3', url: 'chrome://settings' },
    { _id: '4', url: 'file:///etc/passwd' },
    null,
    undefined
  ];
  const normalized = normalizeLinks(input);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0]._id, '1');
});

test('normalizeProfile ensures fallback to valid default pinned and selected groups', () => {
  const DEFAULT_GROUPS = {
    list: ['Mạng xã hội', 'Công cụ'],
    pinned: ['Mạng xã hội'],
    selected: 'Mạng xã hội'
  };
  const result = normalizeProfile(
    { pinned: ['NonExistent'], selected: 'InvalidGroup', settings: { iconSize: 'bad' } },
    DEFAULT_GROUPS
  );

  assert.deepEqual(result.pinned, ['Mạng xã hội']);
  assert.equal(result.selected, 'Công cụ');
  assert.equal(result.settings.iconSize, 56);
});

test('bootstrapCloud handles network failure cleanly without throwing', async (t) => {
  mockGlobal(t, 'chrome', {
    storage: {
      local: {
        set: () => {}
      }
    }
  });

  let statusMsg = '';
  let statusType = '';
  const dom = {
    syncWorkerUrlInput: { value: 'https://worker.dev' },
    syncApiCodeInput: { value: 'secret' },
    syncStatus: {
      get textContent() {
        return statusMsg;
      },
      set textContent(val) {
        statusMsg = val;
      },
      get className() {
        return statusType;
      },
      set className(val) {
        statusType = val;
      }
    }
  };

  // Mock global fetch to throw network error
  mockGlobal(t, 'fetch', async () => {
    throw new TypeError('Failed to fetch');
  });

  const controller = createSyncController({
    applyImportedState: () => {},
    dom,
    getRevision: () => 0,
    getState: () => ({}),
    persistCurrentProfile: () => {},
    refreshSettingsControls: () => {},
    render: () => {},
    saveData: () => {},
    setRevision: () => {},
    switchProfile: () => {}
  });

  const result = await controller.bootstrapCloud({ force: true });
  assert.equal(result, false);
  assert.ok(statusMsg.includes('Cloud check failed'));
});

/* ========== UN-PUSHED EDIT PROTECTION (syncPending) ========== */

function mockChromeStorage(t, initial = {}) {
  const backing = { ...initial };
  const setCalls = [];
  mockGlobal(t, 'chrome', {
    storage: {
      local: {
        get(keys, cb) {
          const list = Array.isArray(keys) ? keys : [keys];
          const result = {};
          list.forEach((key) => {
            if (key in backing) result[key] = backing[key];
          });
          setTimeout(() => cb(result), 0);
        },
        set(obj) {
          setCalls.push(obj);
          Object.assign(backing, obj);
        }
      }
    }
  });
  return { backing, setCalls };
}

function mockSyncFetch(t, remoteState, options = {}) {
  const calls = [];
  const jsonResponse = (obj) => ({ ok: true, status: 200, json: async () => obj });
  mockGlobal(t, 'fetch', async (_url, opts = {}) => {
    const method = opts.method || 'GET';
    calls.push({ method, body: opts.body ? JSON.parse(opts.body) : null });
    if (method === 'GET') return jsonResponse(remoteState);
    if (options.interceptPut) return options.interceptPut(calls);
    return jsonResponse({ ...remoteState, revision: remoteState.revision + 1 });
  });
  return calls;
}

const LOCAL_STATE = {
  links: [{ _id: 'local-1', parent: 'G1', url: 'https://local.app' }],
  groups: { list: ['G1'], pinned: [], selected: '' },
  settings: {},
  profileId: 'macbook',
  deletedMap: {},
  deletedGroupsMap: {}
};

const REMOTE_STATE = {
  revision: 7,
  links: [{ _id: 'remote-1', parent: 'G1', url: 'https://remote.app' }],
  groups: { list: ['G1'], pinned: [], selected: '' },
  profiles: {},
  deletedMap: {},
  deletedGroupsMap: {}
};

function buildController(dom, hooks = {}) {
  let revision = hooks.initialRevision ?? null;
  return createSyncController({
    applyImportedState: hooks.applyImportedState || (() => {}),
    dom,
    getRevision: () => revision,
    getState: () => LOCAL_STATE,
    persistCurrentProfile: () => {},
    refreshSettingsControls: () => {},
    render: () => {},
    saveData: () => {},
    setRevision: (next) => {
      revision = next;
      hooks.onSetRevision?.(next);
    },
    switchProfile: () => {}
  });
}

test('bootstrapCloud flushes un-pushed local edits to the cloud before pulling', async (t) => {
  const { setCalls } = mockChromeStorage(t, { syncPending: true });
  const calls = mockSyncFetch(t, REMOTE_STATE);

  const appliedSnapshots = [];
  const controller = buildController(
    {
      syncWorkerUrlInput: { value: 'https://worker.dev' },
      syncApiCodeInput: { value: 'secret' },
      syncStatus: { textContent: '', className: '' }
    },
    { applyImportedState: (imported) => appliedSnapshots.push(imported) }
  );

  assert.equal(await controller.loadSavedPending(), true);
  assert.equal(await controller.bootstrapCloud({ force: true }), true);

  // The flush must PUT a merge of local + remote links before any restore.
  const putCall = calls.find((call) => call.method === 'PUT');
  assert.ok(putCall, 'expected a push during bootstrap');
  const pushedIds = putCall.body.links.map((link) => link._id);
  assert.ok(pushedIds.includes('local-1'), 'local edit must reach the cloud');
  assert.ok(pushedIds.includes('remote-1'), 'remote links must be preserved');

  // Confirmed push clears the persisted pending flag.
  const pendingWrites = setCalls.filter((entry) => 'syncPending' in entry);
  assert.equal(pendingWrites.at(-1).syncPending, false);

  // After the flush the remote snapshot is not older than ours — no clobber.
  assert.equal(appliedSnapshots.length, 1);
});

test('bootstrapCloud keeps the newer local revision when the cloud is behind', async (t) => {
  mockChromeStorage(t);
  mockSyncFetch(t, { ...REMOTE_STATE, revision: 2 });

  const revisionsSet = [];
  const controller = buildController(
    {
      syncWorkerUrlInput: { value: 'https://worker.dev' },
      syncApiCodeInput: { value: 'secret' },
      syncStatus: { textContent: '', className: '' }
    },
    { initialRevision: 10, onSetRevision: (revision) => revisionsSet.push(revision) }
  );

  assert.equal(await controller.bootstrapCloud({ force: true }), true);
  assert.deepEqual(revisionsSet, [], 'must never adopt an older remote revision');
});

test('edits landing mid-push keep the pending flag so nothing is lost', async (t) => {
  const { setCalls } = mockChromeStorage(t, { syncPending: true });
  let resolveFirstPut;
  let putCount = 0;
  const calls = mockSyncFetch(t, REMOTE_STATE, {
    interceptPut: () => {
      putCount += 1;
      if (putCount === 1) {
        return new Promise((resolve) => {
          resolveFirstPut = resolve;
        });
      }
      // Second PUT (flushing the mid-push edit) fails so it remains unconfirmed.
      return Promise.resolve({
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        json: async () => ({ error: 'offline' })
      });
    }
  });

  const dom = {
    syncWorkerUrlInput: { value: 'https://worker.dev' },
    syncApiCodeInput: { value: 'secret' },
    syncStatus: { textContent: '', className: '' }
  };
  const controller = buildController(dom);

  assert.equal(await controller.loadSavedPending(), true);
  const bootPromise = controller.bootstrapCloud({ force: true });

  while (!resolveFirstPut) await new Promise((resolve) => setTimeout(resolve, 5));
  // Simulates an edit whose saveData fires onScheduleSync while pushing.
  controller.scheduleAutoSync();
  resolveFirstPut({
    ok: true,
    status: 200,
    json: async () => ({ ...REMOTE_STATE, revision: REMOTE_STATE.revision + 1 })
  });

  assert.equal(await bootPromise, false, 'bootstrap fails closed when follow-up PUT fails');
  assert.ok(calls.filter((call) => call.method === 'PUT').length >= 2, 'mid-push edit triggers follow-up PUT');
  assert.equal(
    setCalls.filter((entry) => entry.syncPending === false).length,
    0,
    'pending flag must stay set until the newer edit is confirmed pushed'
  );
});

test('pullCloudflareState aborts and rejects when the worker hangs', async (t) => {
  mockGlobal(t, 'fetch', (_url, opts) => {
    return new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  });

  await assert.rejects(
    pullCloudflareState('https://worker.dev', 'secret', { timeoutMs: 15 }),
    /timed out after 15ms/
  );
});
