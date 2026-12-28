import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { RateLimiter } from '../src/index.js';

// In-memory R2 bucket that honours `onlyIf` the way R2 does: a failed
// precondition stores nothing and resolves to null.
function createMockBucket() {
  const store = new Map();
  let etagCounter = 0;
  const conditionHolds = (current, onlyIf) => {
    if (!onlyIf) return true;
    if (onlyIf instanceof Headers) {
      const ifNoneMatch = onlyIf.get('If-None-Match');
      const ifMatch = onlyIf.get('If-Match');
      if (ifNoneMatch === '*' && current) return false;
      if (ifNoneMatch && ifNoneMatch !== '*' && current?.etag === ifNoneMatch) return false;
      if (ifMatch && current?.etag !== ifMatch) return false;
      return true;
    }
    if (onlyIf.etagMatches !== undefined && current?.etag !== onlyIf.etagMatches) return false;
    if (onlyIf.etagDoesNotMatch !== undefined && current?.etag === onlyIf.etagDoesNotMatch) {
      return false;
    }
    return true;
  };
  return {
    store,
    async get(key) {
      if (!store.has(key)) return null;
      const { value, etag } = store.get(key);
      return {
        async json() {
          return JSON.parse(value);
        },
        etag
      };
    },
    async put(key, value, options = {}) {
      if (!conditionHolds(store.get(key), options.onlyIf)) return null;
      etagCounter += 1;
      const etag = `etag-${etagCounter}`;
      store.set(key, { value, etag });
      return { key, etag };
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

const STATE_KEY = 'apps/session-switcher/state.v1.json';
const BACKUP_B_KEY = 'apps/session-switcher/backup-b.v1.json';

function authed(path, { method = 'GET', body, headers = {} } = {}) {
  return new Request(`https://worker.dev${path}`, {
    method,
    headers: { Authorization: 'Bearer secret-key', 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });
}

function encryptedPut(baseRevision, ciphertext = 'enc:v3:k.aXY=.Y3Q=') {
  return { profileId: 'macos', baseRevision, profile: { encrypted: ciphertext } };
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

  // Backup 'a' is written by the hourly cron, not by clients: the write
  // route is gone, so no client can mark today's snapshot as done.
  const backupPut = await worker.fetch(
    new Request('https://worker.dev/sync/homepage/backup/a', {
      method: 'PUT',
      headers: { Authorization: 'Bearer secret-key' }
    }),
    env
  );
  assert.equal(backupPut.status, 405);

  // 01:00 in the default time zone (Asia/Ho_Chi_Minh, UTC+7).
  await worker.scheduled({ scheduledTime: Date.parse('2020-01-01T18:00:00Z') }, env, null);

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

  // 61st request in the window triggers rate limit without growing stored timestamps
  const overRes = await limiter.fetch(new Request('https://rate-limiter/check'));
  const overBody = await overRes.json();
  assert.equal(overBody.limited, true);
  assert.equal(store.get('timestamps').length, 60);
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

test('a write that loses the ETag race is a 409 and never reaches backup b', async () => {
  const bucket = createMockBucket();
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: bucket };
  assert.equal((await worker.fetch(authed('/sync/session-switcher/state', { method: 'PUT', body: encryptedPut(null) }), env)).status, 200);

  // Another device writes between this request's read and its write.
  const racingBucket = {
    ...bucket,
    async put(key, value, options) {
      if (key === STATE_KEY && options?.onlyIf) {
        await bucket.put(key, JSON.stringify({ revision: 2, profiles: {} }));
      }
      return bucket.put(key, value, options);
    }
  };
  const res = await worker.fetch(
    authed('/sync/session-switcher/state', { method: 'PUT', body: encryptedPut(1, 'enc:v3:k.bG9zZXI=.bG9zZXI=') }),
    { ...env, EXTENSION_BUCKET: racingBucket }
  );
  assert.equal(res.status, 409);
  assert.doesNotMatch(bucket.store.get(STATE_KEY).value, /bG9zZXI=/);
  assert.doesNotMatch(bucket.store.get(BACKUP_B_KEY)?.value || '', /bG9zZXI=/);
});

test('the very first write is guarded too (If-None-Match: *)', async () => {
  const bucket = createMockBucket();
  const racingBucket = {
    ...bucket,
    async put(key, value, options) {
      if (key === STATE_KEY && options?.onlyIf) {
        await bucket.put(key, JSON.stringify({ revision: 1, profiles: {} }));
      }
      return bucket.put(key, value, options);
    }
  };
  const res = await worker.fetch(
    authed('/sync/session-switcher/state', { method: 'PUT', body: encryptedPut(null) }),
    { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: racingBucket }
  );
  assert.equal(res.status, 409);
  assert.equal(bucket.store.has(BACKUP_B_KEY), false);
});

test('an unreadable state object can still be replaced', async () => {
  const bucket = createMockBucket();
  await bucket.put(STATE_KEY, '{not json');
  const res = await worker.fetch(
    authed('/sync/session-switcher/state', { method: 'PUT', body: encryptedPut(0) }),
    { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: bucket }
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).revision, 1);
});

test('GET responses do not expose the internal etag', async () => {
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: createMockBucket() };
  await worker.fetch(authed('/sync/session-switcher/state', { method: 'PUT', body: encryptedPut(null) }), env);
  const state = await (await worker.fetch(authed('/sync/session-switcher/state'), env)).json();
  assert.equal(state.revision, 1);
  assert.equal('_etag' in state, false);
});

test('a failed backup does not fail a stored write', async () => {
  const bucket = createMockBucket();
  const flakyBucket = {
    ...bucket,
    async put(key, value, options) {
      if (key.includes('backup-')) throw new Error('backup unavailable');
      return bucket.put(key, value, options);
    }
  };
  const res = await worker.fetch(
    authed('/sync/session-switcher/state', { method: 'PUT', body: encryptedPut(null) }),
    { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: flakyBucket }
  );
  assert.equal(res.status, 200);
  assert.ok(bucket.store.has(STATE_KEY));
});

test('malformed percent-encoding is a 400, not a crash', async () => {
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: createMockBucket() };
  assert.equal((await worker.fetch(authed('/sync/%E0%A4%A/state'), env)).status, 400);
  assert.equal((await worker.fetch(authed('/sync/homepage/backup/%ZZ'), env)).status, 400);
});

test('internal errors are reported without their details', async () => {
  const bucket = createMockBucket();
  bucket.get = async () => {
    throw new Error('R2 internal detail: bucket token abc123');
  };
  const res = await worker.fetch(authed('/sync/session-switcher/state'), {
    SYNC_API_KEY: 'secret-key',
    EXTENSION_BUCKET: bucket
  });
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(body.error, 'Internal error');
});

test('oversized request bodies are rejected with 413', async () => {
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: createMockBucket() };
  const huge = JSON.stringify({ profileId: 'macos', profile: { encrypted: 'x'.repeat(8 * 1024 * 1024) } });
  const res = await worker.fetch(authed('/sync/session-switcher/state', { method: 'PUT', body: huge }), env);
  assert.equal(res.status, 413);
});

test('plaintext session profiles are rejected; encrypted ones are stored', async () => {
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: createMockBucket() };
  const plaintext = await worker.fetch(
    authed('/sync/session-switcher/state', {
      method: 'PUT',
      body: { profileId: 'macos', profile: { sites: [{ host: 'bank.example', sessions: [] }] } }
    }),
    env
  );
  assert.equal(plaintext.status, 400);
  assert.match((await plaintext.json()).error, /end-to-end encrypted/);

  const viaProfilesMap = await worker.fetch(
    authed('/sync/session-switcher/state', {
      method: 'PUT',
      body: { profiles: { macos: { sites: [] } } }
    }),
    env
  );
  assert.equal(viaProfilesMap.status, 400);

  const encrypted = await worker.fetch(
    authed('/sync/session-switcher/state', { method: 'PUT', body: encryptedPut(null) }),
    env
  );
  assert.equal(encrypted.status, 200);
});

test('failed logins are limited per IP even when the app id rotates', async () => {
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: createMockBucket() };
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const res = await worker.fetch(
      new Request(`https://worker.dev/sync/guess-${attempt}/state`, {
        headers: {
          Authorization: `Bearer wrong-${attempt}`,
          'CF-Connecting-IP': '203.0.113.7',
          'X-Forwarded-For': `198.51.100.${attempt}`
        }
      }),
      env
    );
    assert.equal(res.status, 401);
  }
  // Even the right key from that IP waits out the window.
  const blocked = await worker.fetch(
    new Request('https://worker.dev/sync/another-app/state', {
      headers: { Authorization: 'Bearer secret-key', 'CF-Connecting-IP': '203.0.113.7' }
    }),
    env
  );
  assert.equal(blocked.status, 429);

  // Other clients are unaffected.
  const other = await worker.fetch(
    new Request('https://worker.dev/sync/another-app/state', {
      headers: { Authorization: 'Bearer secret-key', 'CF-Connecting-IP': '203.0.113.8' }
    }),
    env
  );
  assert.equal(other.status, 200);
});

test('RateLimiter peek mode checks the budget without spending it', async () => {
  const limiter = new RateLimiter({});
  for (let i = 0; i < 3; i++) {
    await limiter.fetch(new Request('https://rate-limiter/check?max=3&mode=hit'));
  }
  const peek = await (await limiter.fetch(new Request('https://rate-limiter/check?max=3&mode=peek'))).json();
  assert.equal(peek.limited, true);
  assert.equal(limiter.timestamps.length, 3);
});

// Group tombstones vs. re-created groups (homepage). A name is alive unless
// its newest tombstone is at least as new as its newest creation.
test('a group deleted and later re-created stays alive', async () => {
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: createMockBucket() };
  const now = Date.now();
  const put = async (body) =>
    (await worker.fetch(authed('/sync/homepage/state', { method: 'PUT', body }), env)).json();

  await put({ groups: { list: ['Work', 'Home'] }, groupsCreatedMap: { Work: now - 5000 } });
  const deleted = await put({ groups: { list: ['Home'] }, deletedGroupsMap: { Work: now - 4000 } });
  assert.deepEqual(deleted.groups.list, ['Home']);

  // An old client without groupsCreatedMap cannot bring it back.
  const stale = await put({ groups: { list: ['Home', 'Work'] } });
  assert.deepEqual(stale.groups.list, ['Home']);

  // Re-creating it (newer creation time) wins over the older tombstone.
  const recreated = await put({
    groups: { list: ['Home', 'Work'] },
    groupsCreatedMap: { Work: now - 1000 }
  });
  assert.deepEqual(recreated.groups.list, ['Home', 'Work']);
  assert.equal(recreated.groupsCreatedMap.Work, now - 1000);
  assert.equal(recreated.deletedGroupsMap.Work, now - 4000);

  // A later delete still removes it, and old creation times are pruned.
  const deletedAgain = await put({
    groups: { list: ['Home'] },
    deletedGroupsMap: { Work: now },
    groupsCreatedMap: { Ancient: now - 91 * 24 * 60 * 60 * 1000 }
  });
  assert.deepEqual(deletedAgain.groups.list, ['Home']);
  assert.equal('Ancient' in deletedAgain.groupsCreatedMap, false);

  const state = await (await worker.fetch(authed('/sync/homepage/state'), env)).json();
  assert.equal(state.groupsCreatedMap.Work, now - 1000);
});

test('backups never carry the internal etag', async () => {
  const bucket = createMockBucket();
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: bucket };
  await worker.fetch(authed('/sync/session-switcher/state', { method: 'PUT', body: encryptedPut(null) }), env);
  await worker.scheduled({ scheduledTime: Date.parse('2020-01-01T18:00:00Z') }, env, null);

  const backup = await worker.fetch(authed('/sync/session-switcher/backup/a'), env);
  assert.equal(backup.status, 200);
  assert.equal('_etag' in (await backup.json()), false);
  assert.doesNotMatch(bucket.store.get('apps/session-switcher/backup-a.v1.json').value, /_etag/);
});

test('a thrown R2 precondition failure is a 409 and leaves backup b alone', async () => {
  const bucket = createMockBucket();
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: bucket };
  assert.equal((await worker.fetch(authed('/sync/session-switcher/state', { method: 'PUT', body: encryptedPut(null) }), env)).status, 200);
  const before = bucket.store.get(BACKUP_B_KEY)?.value;

  const throwingBucket = {
    ...bucket,
    async put(key, value, options) {
      if (key === STATE_KEY) {
        const err = new Error('PreconditionFailed: At least one precondition did not hold');
        err.status = 412;
        throw err;
      }
      return bucket.put(key, value, options);
    }
  };
  const res = await worker.fetch(
    authed('/sync/session-switcher/state', { method: 'PUT', body: encryptedPut(1, 'enc:v3:k.bmV3.bmV3') }),
    { ...env, EXTENSION_BUCKET: throwingBucket }
  );
  assert.equal(res.status, 409);
  assert.equal(bucket.store.get(BACKUP_B_KEY)?.value, before);
});

test('storage errors that were not raised on purpose never reach the client', async () => {
  const bucket = createMockBucket();
  bucket.put = async () => {
    const err = new Error('R2 PUT rejected: bucket token abc123');
    err.status = 400;
    throw err;
  };
  const res = await worker.fetch(
    authed('/sync/session-switcher/state', { method: 'PUT', body: encryptedPut(null) }),
    { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: bucket }
  );
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error, 'Internal error');
});

test('a reordered group list pushed on the current revision is kept, never silently reverted', async () => {
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: createMockBucket() };
  const put = async (body) =>
    (await worker.fetch(authed('/sync/homepage/state', { method: 'PUT', body }), env)).json();

  const first = await put({ groups: { list: ['G', 'H', 'K'] } });
  const reordered = await put({ baseRevision: first.revision, groups: { list: ['G', 'K', 'H'] } });
  assert.deepEqual(reordered.groups.list, ['G', 'K', 'H']);

  // Without a base revision the newer order clock decides; groups only one side knows are kept.
  const older = await put({ groups: { list: ['H', 'G', 'X'], orderUpdatedAt: 5 } });
  assert.deepEqual(older.groups.list, ['H', 'G', 'X', 'K']);
  const stale = await put({ groups: { list: ['K', 'G', 'H'], orderUpdatedAt: 1 } });
  assert.deepEqual(stale.groups.list, ['H', 'G', 'X', 'K'], 'an older order does not win');
});

test('backup b holds the state from before a write and is refreshed at most hourly', async () => {
  const bucket = createMockBucket();
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: bucket };
  const put = async (body) =>
    (await worker.fetch(authed('/sync/homepage/state', { method: 'PUT', body }), env)).json();
  const backupB = () => JSON.parse(bucket.store.get('apps/homepage/backup-b.v1.json')?.value || 'null');

  const one = await put({ groups: { list: ['Work', 'Home'] }, links: [{ _id: 'a' }] });
  assert.equal(backupB(), null, 'nothing to back up before the first write');

  // The accidental delete is pushed: b keeps the state from before it, not the deletion itself.
  const two = await put({ baseRevision: one.revision, groups: { list: ['Home'] }, links: [], deletedGroupsMap: { Work: Date.now() } });
  assert.equal(backupB().revision, one.revision);
  assert.deepEqual(backupB().groups.list, ['Work', 'Home']);

  // Further writes within the hour do not overwrite b.
  await put({ baseRevision: two.revision, groups: { list: ['Home', 'New'] } });
  assert.equal(backupB().revision, one.revision);
});

test('worker rejects oversized chunked bodies, caps profiles, clamps future tombstones, and preserves 405 buckets', async () => {
  const bucket = createMockBucket();
  const env = { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: bucket };

  // Stream >2MB with no Content-Length header -> 413 without relying on header.
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (sent >= 3) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(chunk);
    },
  });
  const chunkedReq = new Request('https://worker.example/sync/homepage/state', {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer secret-key',
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '198.51.100.77',
    },
    body: stream,
    duplex: 'half',
  });
  const chunkedRes = await worker.fetch(chunkedReq, env);
  assert.equal(chunkedRes.status, 413);

  // Too many profiles -> 413.
  const profiles = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`p${i}`, {}]));
  const profRes = await worker.fetch(
    authed('/sync/homepage/state', {
      method: 'PUT',
      headers: { 'CF-Connecting-IP': '198.51.100.77' },
      body: { profiles },
    }),
    env,
  );
  assert.equal(profRes.status, 413);

  // Far-future tombstone timestamp is clamped to now + 24h.
  const before = Date.now();
  const tsRes = await worker.fetch(
    authed('/sync/homepage/state', {
      method: 'PUT',
      headers: { 'CF-Connecting-IP': '198.51.100.77' },
      body: { deletedGroupsMap: { Old: Number.MAX_SAFE_INTEGER } },
    }),
    env,
  );
  assert.equal(tsRes.status, 200);
  const tsData = await tsRes.json();
  assert.ok(tsData.deletedGroupsMap.Old <= before + 24 * 60 * 60 * 1000 + 5000);

  // 405 on unsupported method does not consume per-IP write budget.
  for (let i = 0; i < 40; i += 1) {
    const res = await worker.fetch(
      authed('/sync/homepage/backup/a', {
        method: 'PUT',
        headers: { 'CF-Connecting-IP': '198.51.100.42' },
        body: {},
      }),
      env,
    );
    assert.equal(res.status, 405);
  }
  const allowedAfter405 = await worker.fetch(
    authed('/sync/homepage/state', {
      method: 'PUT',
      headers: { 'CF-Connecting-IP': '198.51.100.42' },
      body: { links: [] },
    }),
    env,
  );
  assert.equal(allowedAfter405.status, 200);

  // 429 carries Cache-Control: no-store.
  let rateRes = null;
  for (let i = 0; i < 31; i += 1) {
    rateRes = await worker.fetch(
      authed('/sync/homepage/state', {
        method: 'PUT',
        headers: { 'CF-Connecting-IP': '198.51.100.42' },
        body: { links: [] },
      }),
      env,
    );
  }
  assert.equal(rateRes.status, 429);
  assert.equal(rateRes.headers.get('Cache-Control'), 'no-store');
});
