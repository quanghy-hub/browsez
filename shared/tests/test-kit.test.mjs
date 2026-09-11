import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMockStorage,
  createMockWorkerFetch,
  createMockChrome
} from '../test-kit/index.js';

test('test-kit: MockStorage get/set/remove and onChanged events', async () => {
  const storage = createMockStorage({ key1: 'value1' });

  // Modern Promise get
  const res1 = await storage.get('key1');
  assert.equal(res1.key1, 'value1');

  // Callback get
  let callbackResult = null;
  storage.get(['key1'], (res) => { callbackResult = res; });
  assert.equal(callbackResult.key1, 'value1');

  // Event listener
  let changeRecorded = null;
  storage.onChanged.addListener((changes, area) => {
    changeRecorded = { changes, area };
  });

  await storage.set({ key2: 'value2' });
  assert.equal(changeRecorded?.changes?.key2?.newValue, 'value2');
  assert.equal(changeRecorded?.area, 'local');

  await storage.remove('key1');
  const res2 = await storage.get(null);
  assert.equal(res2.key1, undefined);
  assert.equal(res2.key2, 'value2');
});

test('test-kit: MockWorkerFetch handles auth, state and conflict', async () => {
  const worker = createMockWorkerFetch({
    appId: 'test-app',
    apiCode: 'correct-token',
    initialData: { revision: 5, payload: { count: 10 } }
  });

  // Invalid token -> 401
  const res401 = await worker.fetch('https://worker.dev/sync/test-app/state', {
    headers: { Authorization: 'Bearer wrong-token' }
  });
  assert.equal(res401.status, 401);

  // Correct token -> 200
  const res200 = await worker.fetch('https://worker.dev/sync/test-app/state', {
    headers: { Authorization: 'Bearer correct-token' }
  });
  assert.equal(res200.status, 200);
  const data = await res200.json();
  assert.equal(data.revision, 5);

  // Stale revision -> 409 Conflict
  const res409 = await worker.fetch('https://worker.dev/sync/test-app/state', {
    method: 'PUT',
    headers: { Authorization: 'Bearer correct-token' },
    body: JSON.stringify({ revision: 3, payload: { count: 20 } })
  });
  assert.equal(res409.status, 409);
});

test('test-kit: MockChrome manages tabs, cookies and runtime messaging', async () => {
  const chrome = createMockChrome({ extensionId: 'test-id' });

  assert.equal(chrome.runtime.getURL('popup.html'), 'chrome-extension://test-id/popup.html');

  // Runtime messaging
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'PING') return 'PONG';
  });

  const response = await chrome.runtime.sendMessage({ type: 'PING' });
  assert.equal(response, 'PONG');

  // Tabs
  const newTab = await chrome.tabs.create({ url: 'https://new.site' });
  assert.equal(newTab.id, 2);
  const tabs = await chrome.tabs.query({ url: 'new.site' });
  assert.equal(tabs.length, 1);
});
