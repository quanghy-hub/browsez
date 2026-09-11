import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorage, getLocal, setLocal, removeLocal, updateConfig } from '../storage-kit/index.js';

test('storage-kit: fallback memory store get/set/remove work in Node environment', async () => {
  const store = createStorage({ area: 'local', fallbackStore: true, extApi: null });

  // Test set and get
  await store.setLocal({ userSettings: { theme: 'dark', zoom: 1.1 } });
  const data = await store.getLocal(['userSettings']);
  assert.deepEqual(data.userSettings, { theme: 'dark', zoom: 1.1 });

  // Test fallback default
  const withDefault = await store.getLocal(['missingKey'], { missingKey: 'default_val' });
  assert.equal(withDefault.missingKey, 'default_val');

  // Test remove
  await store.removeLocal(['userSettings']);
  const afterRemove = await store.getLocal(['userSettings']);
  assert.equal(afterRemove.userSettings, undefined);
});

test('storage-kit: updateConfig modifies config atomically with updater function', async () => {
  const store = createStorage({ area: 'local', fallbackStore: true, extApi: null });

  await store.setLocal({ counterConfig: { count: 1 } });
  const updated = await store.updateConfig('counterConfig', (curr) => ({
    ...curr,
    count: curr.count + 1
  }));

  assert.equal(updated.count, 2);
  const fetched = await store.getLocal(['counterConfig']);
  assert.equal(fetched.counterConfig.count, 2);
});

test('storage-kit: delegates to chrome.storage.local when available', async () => {
  const mockStorageState = {};
  const mockExtApi = {
    storage: {
      local: {
        get: (keys, callback) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const k of list) {
            if (k in mockStorageState) out[k] = mockStorageState[k];
          }
          callback(out);
        },
        set: (payload, callback) => {
          Object.assign(mockStorageState, payload);
          callback();
        },
        remove: (keys, callback) => {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) delete mockStorageState[k];
          callback();
        }
      }
    }
  };

  const store = createStorage({ area: 'local', extApi: mockExtApi });
  await store.setLocal({ isSyncEnabled: true });
  assert.equal(mockStorageState.isSyncEnabled, true);

  const res = await store.getLocal(['isSyncEnabled']);
  assert.equal(res.isSyncEnabled, true);

  await store.removeLocal(['isSyncEnabled']);
  assert.equal(mockStorageState.isSyncEnabled, undefined);
});
