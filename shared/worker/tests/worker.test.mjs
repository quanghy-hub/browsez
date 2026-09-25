import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { RateLimiter } from '../src/index.js';

function createMockBucket() {
  const store = new Map();
  return {
    async get(key) {
      if (!store.has(key)) return null;
      const data = store.get(key);
      return {
        async json() {
          return JSON.parse(data);
        },
        etag: 'mock-etag'
      };
    },
    async put(key, value) {
      store.set(key, value);
    },
    async list({ prefix = '' } = {}) {
      const objects = [];
      for (const key of store.keys()) {
        if (key.startsWith(prefix)) {
          objects.push({ key });
        }
      }
      return { objects };
    }
  };
}

test('worker handles OPTIONS preflight', async () => {
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: createMockBucket() };
  const req = new Request('https://worker.dev/sync/homepage/state', { method: 'OPTIONS' });
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
});

test('worker rejects unauthorized requests', async () => {
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: createMockBucket() };
  const req = new Request('https://worker.dev/sync/homepage/state', {
    method: 'GET',
    headers: { Authorization: 'Bearer wrong-key' }
  });
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 401);
});

test('worker handles PUT and GET on /sync/:appId/state with revisions', async () => {
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: createMockBucket() };

  // 1. Initial PUT
  const putReq = new Request('https://worker.dev/sync/homepage/state', {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer secret-key',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      profileId: 'macbook',
      profile: { settings: { theme: 'dark' } }
    })
  });
  const putRes = await worker.fetch(putReq, env);
  assert.equal(putRes.status, 200);
  const putData = await putRes.json();
  assert.equal(putData.revision, 1);
  assert.equal(putData.profiles.macbook.settings.theme, 'dark');

  // 2. GET
  const getReq = new Request('https://worker.dev/sync/homepage/state', {
    method: 'GET',
    headers: { Authorization: 'Bearer secret-key' }
  });
  const getRes = await worker.fetch(getReq, env);
  assert.equal(getRes.status, 200);
  const getData = await getRes.json();
  assert.equal(getData.revision, 1);
  assert.equal(getData.profiles.macbook.settings.theme, 'dark');

  // 3. Stale revision rejected (baseRevision: 0 when current is 1)
  const staleReq = new Request('https://worker.dev/sync/homepage/state', {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer secret-key',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      baseRevision: 0,
      profileId: 'macbook',
      profile: { settings: { theme: 'light' } }
    })
  });
  const staleRes = await worker.fetch(staleReq, env);
  assert.equal(staleRes.status, 409);
});

test('worker handles backup slot endpoints', async () => {
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: createMockBucket() };

  // Write initial state
  await worker.fetch(
    new Request('https://worker.dev/sync/homepage/state', {
      method: 'PUT',
      headers: { Authorization: 'Bearer secret-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId: 'macbook', profile: {} })
    }),
    env
  );

  // Write backup 'a'
  const backupPut = await worker.fetch(
    new Request('https://worker.dev/sync/homepage/backup/a', {
      method: 'PUT',
      headers: { Authorization: 'Bearer secret-key' }
    }),
    env
  );
  assert.equal(backupPut.status, 200);

  // Read backup 'a'
  const backupGet = await worker.fetch(
    new Request('https://worker.dev/sync/homepage/backup/a', {
      method: 'GET',
      headers: { Authorization: 'Bearer secret-key' }
    }),
    env
  );
  assert.equal(backupGet.status, 200);
  const backupData = await backupGet.json();
  assert.equal(backupData.backupSlot, 'a');
});

test('RateLimiter Durable Object tracks requests and persists to storage', async () => {
  const store = new Map();
  const mockState = {
    storage: {
      async get(key) {
        return store.get(key);
      },
      async put(key, val) {
        store.set(key, val);
      }
    }
  };

  const limiter = new RateLimiter(mockState);
  let lastRes;
  for (let i = 0; i < 60; i++) {
    lastRes = await limiter.fetch(new Request('https://rate-limiter/check'));
    const body = await lastRes.json();
    assert.equal(body.limited, false);
  }

  // 61st request in the window triggers rate limit
  const overRes = await limiter.fetch(new Request('https://rate-limiter/check'));
  const overBody = await overRes.json();
  assert.equal(overBody.limited, true);
  assert.equal(store.get('timestamps').length, 61);
});

test('worker integrates with Durable Object RATE_LIMITER binding', async () => {
  const mockLimiter = {
    async fetch() {
      return new Response(JSON.stringify({ limited: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  };

  const env = {
    SYNC_API_KEY: 'secret-key',
    EXTENSION_BUCKET: createMockBucket(),
    RATE_LIMITER: {
      idFromName(_name) {
        return 'mock-id';
      },
      get(_id) {
        return mockLimiter;
      }
    }
  };

  const req = new Request('https://worker.dev/sync/homepage/state', {
    method: 'GET',
    headers: { Authorization: 'Bearer secret-key' }
  });
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('Retry-After'), '60');
});
