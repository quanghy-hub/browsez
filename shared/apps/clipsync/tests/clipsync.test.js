'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const BG_PATH = path.join(__dirname, '..', 'src', 'background.js');

function makeStorageArea(store) {
  return {
    async get(keys) {
      if (keys == null) return structuredClone(store);
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) {
        if (k in store) out[k] = structuredClone(store[k]);
      }
      return out;
    },
    async set(values) {
      Object.assign(store, structuredClone(values));
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
    },
  };
}

function loadBackground({ localStore = {}, sessionStore = {}, fetchImpl } = {}) {
  const listeners = [];
  const chrome = {
    storage: {
      local: makeStorageArea(localStore),
      session: makeStorageArea(sessionStore),
    },
    runtime: {
      onMessage: {
        addListener(fn) {
          listeners.push(fn);
        },
      },
      lastError: null,
    },
  };
  const sandbox = {
    console,
    chrome,
    crypto: globalThis.crypto,
    fetch:
      fetchImpl ||
      (async () => {
        throw new Error('fetch not configured');
      }),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    URL,
    TextEncoder: globalThis.TextEncoder,
    TextDecoder: globalThis.TextDecoder,
    Uint8Array: globalThis.Uint8Array,
    ArrayBuffer: globalThis.ArrayBuffer,
    structuredClone,
    btoa: globalThis.btoa,
    atob: globalThis.atob,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const code = fs.readFileSync(BG_PATH, 'utf8');
  vm.runInContext(code, sandbox, { filename: 'background.js' });
  const handler = listeners[0];
  assert.ok(handler, 'background registers an onMessage listener');
  async function send(msg) {
    return new Promise((resolve) => {
      const handled = handler(msg, {}, (r) => resolve(r));
      if (handled !== true) resolve(undefined);
    });
  }
  return { sandbox, send, localStore, sessionStore, BG: sandbox.ClipSyncBG };
}

async function capture(device, text, extra = {}) {
  return device.send({
    type: 'clip-capture',
    text,
    sourceUrl: 'https://example.test/page',
    ...extra,
  });
}

test('capture stores items newest-first in local storage', async () => {
  const d = loadBackground();
  await capture(d, 'hello');
  await capture(d, 'world');
  const items = d.localStore.clipsyncItems;
  assert.equal(items.length, 2);
  assert.equal(items[0].text, 'world');
  assert.equal(items[1].text, 'hello');
  assert.ok(items[0].id);
  assert.equal(items[0].sourceUrl, 'https://example.test/page');
  assert.equal(typeof items[0].ts, 'number');
});

test('capture dedupes: consecutive duplicate skipped, older duplicate moves to front', async () => {
  const d = loadBackground();
  await capture(d, 'same');
  await capture(d, 'same');
  assert.equal(d.localStore.clipsyncItems.length, 1);
  await capture(d, 'other');
  const res = await capture(d, 'same');
  assert.equal(res.ok, true);
  const items = d.localStore.clipsyncItems;
  assert.equal(items.length, 2);
  assert.equal(items[0].text, 'same');
  assert.equal(items[1].text, 'other');
});

test('capture keeps at most 100 items', async () => {
  const d = loadBackground();
  for (let i = 0; i < 105; i += 1) {
    await capture(d, `item-${i}`);
  }
  const items = d.localStore.clipsyncItems;
  assert.equal(items.length, 100);
  assert.equal(items[0].text, 'item-104');
  assert.ok(!items.some((it) => it.text === 'item-0'));
});

test('capture skips oversized, whitespace-only and password-flagged text', async () => {
  const d = loadBackground();
  await capture(d, 'x'.repeat(10241));
  await capture(d, '   \n\t  ');
  await capture(d, 'secret-from-password', { fromPassword: true });
  assert.ok(!d.localStore.clipsyncItems || d.localStore.clipsyncItems.length === 0);
});

test('mergeClipStates unions by id (newer wins), applies tombstones and caps at 100', () => {
  const d = loadBackground();
  const { mergeClipStates } = d.BG;
  const local = {
    items: [
      { id: '1', text: 'old-one', sourceUrl: '', ts: 10 },
      { id: '2', text: 'doomed', sourceUrl: '', ts: 5 },
    ],
    deleted: {},
  };
  const remote = {
    items: [
      { id: '1', text: 'new-one', sourceUrl: '', ts: 20 },
      { id: '3', text: 'three', sourceUrl: '', ts: 7 },
    ],
    deleted: { 2: 100 },
  };
  const merged = mergeClipStates(local, remote);
  assert.equal(
    merged.items.map((i) => i.id).join(','),
    '1,3',
  );
  assert.equal(merged.items[0].text, 'new-one');
  assert.equal(merged.deleted['2'], 100);

  const many = (base) =>
    Array.from({ length: 105 }, (_, i) => ({
      id: String(i),
      text: `t-${i}`,
      sourceUrl: '',
      ts: base + i,
    }));
  const capped = mergeClipStates({ items: many(0), deleted: {} }, { items: [], deleted: {} });
  assert.equal(capped.items.length, 100);
  assert.equal(capped.items[0].ts, 104);
});

test('settings persist in local storage and survive a session-storage wipe', async () => {
  const d = loadBackground();
  await d.send({
    type: 'clip-save-settings',
    settings: { workerUrl: 'https://worker.example', apiCode: 'CODE123', passphrase: 'pw-123456' },
  });
  assert.equal(d.localStore.clipsyncSettings.apiCode, 'CODE123');
  for (const k of Object.keys(d.sessionStore)) delete d.sessionStore[k];
  const res = await d.send({ type: 'clip-list' });
  assert.equal(res.ok, true);
  assert.equal(res.settings.apiCode, 'CODE123');
  assert.equal(res.settings.passphrase, 'pw-123456');
});

function makeFakeWorker() {
  const backend = { revision: 0, profile: null };
  async function fakeFetch(url, opts = {}) {
    const u = new URL(url);
    const method = (opts.method || 'GET').toUpperCase();
    const json = async (obj, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => obj,
      text: async () => JSON.stringify(obj),
    });
    if (!u.pathname.endsWith('/sync/clipsync/state')) {
      return json({ error: 'not found' }, 404);
    }
    if (method === 'GET') {
      return json({
        appId: 'clipsync',
        revision: backend.revision,
        profiles: backend.profile ? { default: backend.profile } : {},
      });
    }
    if (method === 'PUT') {
      const body = JSON.parse(opts.body);
      if (body.baseRevision !== backend.revision) {
        return json({ error: 'conflict' }, 409);
      }
      backend.profile = body.profile;
      backend.revision += 1;
      return json({ revision: backend.revision });
    }
    return json({ error: 'method not allowed' }, 405);
  }
  return { backend, fakeFetch };
}

async function configureDevice(d) {
  await d.send({
    type: 'clip-save-settings',
    settings: {
      workerUrl: 'https://worker.example',
      apiCode: 'CODE123',
      passphrase: 'pw-123456',
    },
  });
}

test('sync roundtrip: push from device A, pull on device B, delete propagates back', async () => {
  const { backend, fakeFetch } = makeFakeWorker();
  const a = loadBackground({ fetchImpl: fakeFetch });
  await configureDevice(a);
  await capture(a, 'alpha');
  await capture(a, 'beta');
  const pushA = await a.send({ type: 'clip-sync' });
  assert.equal(pushA.ok, true, pushA.error || 'device A sync failed');
  assert.ok(backend.profile && backend.profile.encrypted, 'worker stored an encrypted profile');

  const b = loadBackground({ fetchImpl: fakeFetch });
  await configureDevice(b);
  const pullB = await b.send({ type: 'clip-sync' });
  assert.equal(pullB.ok, true, pullB.error || 'device B sync failed');
  assert.deepEqual(
    b.localStore.clipsyncItems.map((i) => i.text),
    ['beta', 'alpha'],
  );

  const betaId = b.localStore.clipsyncItems.find((i) => i.text === 'beta').id;
  await b.send({ type: 'clip-delete', id: betaId });
  const pushB = await b.send({ type: 'clip-sync' });
  assert.equal(pushB.ok, true, pushB.error || 'device B second sync failed');

  const pullA = await a.send({ type: 'clip-sync' });
  assert.equal(pullA.ok, true, pullA.error || 'device A second sync failed');
  assert.deepEqual(
    a.localStore.clipsyncItems.map((i) => i.text),
    ['alpha'],
  );
});

test('popup pins a pixel height on touch devices so the mobile sheet cannot collapse', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'popup.css'), 'utf8');
  assert.match(css, /html\.is-android \.popup-clip\s*\{[^}]*height:\s*var\(--popup-h,\s*100dvh\)/s);
  assert.match(css, /\.popup-clip\s*\{[^}]*width:\s*360px;/s, 'popup width is a definite 360px, not a 100vw-relative value');
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'popup.js'), 'utf8');
  assert.match(js, /screen\.height/);
  assert.match(js, /--popup-h/);
});
