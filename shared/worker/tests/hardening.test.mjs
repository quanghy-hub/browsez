import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

// 01:00 in the default backup time zone (Asia/Ho_Chi_Minh, UTC+7), far enough
// in the past that no real run can collide with the date key.
const CRON_1AM = Date.parse('2020-01-01T18:00:00Z');

// The in-memory fallback limiter keeps budgets per isolate, so every test gets
// its own client IP instead of spending a shared window.
let activeIp = '198.18.0.1';
let ipCounter = 0;
function newIp() {
  ipCounter += 1;
  activeIp = `198.18.${Math.floor(ipCounter / 200)}.${(ipCounter % 200) + 1}`;
  return activeIp;
}

// Minimal in-memory R2 bucket. `pageSize` makes list() return at most that
// many keys per call with a `truncated` flag and a `cursor`, like R2 does.
function createMockBucket({ pageSize = Infinity } = {}) {
  const store = new Map();
  const listCalls = [];
  let etagCounter = 0;
  return {
    store,
    listCalls,
    async get(key) {
      if (!store.has(key)) return null;
      const { value, etag } = store.get(key);
      return {
        etag,
        async json() {
          return JSON.parse(value);
        }
      };
    },
    async put(key, value) {
      etagCounter += 1;
      const etag = `etag-${etagCounter}`;
      store.set(key, { value, etag });
      return { key, etag };
    },
    async list({ prefix = '', cursor } = {}) {
      listCalls.push({ prefix, cursor });
      const keys = [...store.keys()].filter((key) => key.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const slice = keys.slice(start, start + pageSize);
      const next = start + slice.length < keys.length ? String(start + slice.length) : undefined;
      return {
        objects: slice.map((key) => ({ key })),
        truncated: Boolean(next),
        cursor: next
      };
    }
  };
}

function authed(path, { method = 'GET', body, ip = activeIp } = {}) {
  return new Request(`https://worker.dev${path}`, {
    method,
    headers: {
      Authorization: 'Bearer secret-key',
      'Content-Type': 'application/json',
      'CF-Connecting-IP': ip
    },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });
}

function env(bucket = createMockBucket()) {
  return { SYNC_API_KEY: 'secret-key', EXTENSION_BUCKET: bucket };
}

const statePath = (appId) => `/sync/${appId}/state`;

function seedState(bucket, appId, state = {}) {
  bucket.store.set(`apps/${appId}/state.v1.json`, {
    value: JSON.stringify({ revision: 1, links: [], groups: {}, profiles: {}, ...state }),
    etag: `seed-${appId}`
  });
}

// ---------------------------------------------------------------------------
// 1. The cron must follow the R2 list cursor.
// ---------------------------------------------------------------------------

test('the scheduled backup walks every list page, not just the first', async () => {
  const bucket = createMockBucket({ pageSize: 2 });
  const appIds = ['app-a', 'app-b', 'app-c', 'app-d', 'app-e'];
  appIds.forEach((appId) => seedState(bucket, appId));
  // Keys that are not app state must be skipped, not crash the cron.
  bucket.store.set('apps/_registry/2020-01-02/x.json', { value: '{}', etag: 'r' });
  bucket.store.set('apps/app-a/backup-b.v1.json', { value: '{}', etag: 'b' });
  seedState(bucket, 'empty-app', { revision: 0 });

  await worker.scheduled({ scheduledTime: CRON_1AM }, env(bucket), null);

  for (const appId of appIds) {
    const stored = bucket.store.get(`apps/${appId}/backup-a.v1.json`);
    assert.ok(stored, `${appId} got a backup`);
    assert.equal(JSON.parse(stored.value).backupADateKey, '2020-01-02');
  }
  assert.equal(bucket.store.has('apps/empty-app/backup-a.v1.json'), false);
  assert.ok(bucket.listCalls.length > 1, 'list() was called more than once');
  assert.ok(
    bucket.listCalls.some((call) => Boolean(call.cursor)),
    'a call carried the cursor returned by the previous page'
  );
});

test('a cursor that never advances does not loop forever', async () => {
  const bucket = createMockBucket();
  seedState(bucket, 'app-a');
  let calls = 0;
  const stuck = {
    ...bucket,
    async list(options) {
      calls += 1;
      if (calls > 5) throw new Error('runScheduledBackups looped on a stuck cursor');
      const page = await bucket.list(options);
      return { ...page, truncated: true, cursor: 'stuck' };
    }
  };

  await worker.scheduled({ scheduledTime: CRON_1AM }, env(stuck), null);
  assert.equal(calls, 2);
  assert.ok(bucket.store.has('apps/app-a/backup-a.v1.json'));
});

// ---------------------------------------------------------------------------
// 2. There is no client-writable backup route.
// ---------------------------------------------------------------------------

test('PUT /sync/:appId/backup/a is a 405 and touches nothing', async () => {
  newIp();
  const bucket = createMockBucket();
  const envs = env(bucket);
  assert.equal((await worker.fetch(authed(statePath('homepage'), { method: 'PUT', body: {} }), envs)).status, 200);
  const before = new Map(bucket.store);

  for (const slot of ['a', 'b']) {
    const res = await worker.fetch(authed(`/sync/homepage/backup/${slot}`, { method: 'PUT' }), envs);
    assert.equal(res.status, 405);
  }
  // No snapshot was created and no date key was set, so the cron still runs.
  assert.equal(bucket.store.has('apps/homepage/backup-a.v1.json'), false);
  assert.deepEqual([...bucket.store.keys()].sort(), [...before.keys()].sort());

  // GET still works once the cron has written the daily snapshot.
  await worker.scheduled({ scheduledTime: CRON_1AM }, envs, null);
  const get = await worker.fetch(authed('/sync/homepage/backup/a'), envs);
  assert.equal(get.status, 200);
  assert.equal((await get.json()).backupSlot, 'a');
});

test('a client cannot push today\'s snapshot and make the cron skip the day', async () => {
  newIp();
  const bucket = createMockBucket();
  const envs = env(bucket);
  await worker.fetch(authed(statePath('homepage'), { method: 'PUT', body: {} }), envs);
  await worker.fetch(authed('/sync/homepage/backup/a', { method: 'PUT' }), envs);

  // A later cron run with the same 01:00 clock still writes the snapshot.
  await worker.scheduled({ scheduledTime: CRON_1AM }, envs, null);
  assert.ok(bucket.store.has('apps/homepage/backup-a.v1.json'));

  // And the snapshot keeps the state from that run, not a client-chosen one.
  const stored = JSON.parse(bucket.store.get('apps/homepage/backup-a.v1.json').value);
  assert.equal(stored.revision, 1);
});

// ---------------------------------------------------------------------------
// 3. Per-IP write limit + app id registry.
// ---------------------------------------------------------------------------

test('rotating the app id does not reset the per-IP write budget', async () => {
  newIp();
  const bucket = createMockBucket();
  const envs = env(bucket);
  const known = ['app-one', 'app-two', 'app-three'];
  for (const appId of known) {
    assert.equal(
      (await worker.fetch(authed(statePath(appId), { method: 'PUT', body: {} }), envs)).status,
      200
    );
  }

  // 3 writes spent. 27 more, rotating the app id every time, still fit.
  for (let i = 0; i < 27; i += 1) {
    const appId = known[i % known.length];
    const res = await worker.fetch(authed(statePath(appId), { method: 'PUT', body: {} }), envs);
    assert.equal(res.status, 200, `write ${i + 4} on ${appId}`);
  }

  // The 31st write of the window is over budget, whatever the app id is.
  const blocked = await worker.fetch(authed(statePath(known[0]), { method: 'PUT', body: {} }), envs);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('Retry-After'), '60');

  // A brand new app id is blocked too (and not even created).
  const fresh = await worker.fetch(authed(statePath('brand-new'), { method: 'PUT', body: {} }), envs);
  assert.equal(fresh.status, 429);
  assert.equal(bucket.store.has('apps/brand-new/state.v1.json'), false);

  // Reads from that IP are unaffected: only writes spend this budget.
  const read = await worker.fetch(authed(statePath(known[0])), envs);
  assert.equal(read.status, 200);

  // Another client IP has its own budget.
  const otherIp = await worker.fetch(
    authed(statePath(known[0]), { method: 'PUT', body: {}, ip: '203.0.113.9' }),
    envs
  );
  assert.equal(otherIp.status, 200);
});

test('reads of an unknown app id stay allowed and write nothing', async () => {
  newIp();
  const bucket = createMockBucket();
  const envs = env(bucket);
  const res = await worker.fetch(authed(statePath('never-seen')), envs);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).revision, 0);
  assert.equal(bucket.store.has('apps/never-seen/state.v1.json'), false);
});

// ---------------------------------------------------------------------------
// 4. Body and field caps, enforced before anything is written.
// ---------------------------------------------------------------------------

test('links above the cap are a 413 and nothing is stored', async () => {
  newIp();
  const bucket = createMockBucket();
  const envs = env(bucket);
  const links = Array.from({ length: 20001 }, (_, i) => ({ _id: `l${i}`, url: 'https://example.com' }));
  const res = await worker.fetch(authed(statePath('homepage'), { method: 'PUT', body: { links } }), envs);
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /Too many links/);
  assert.equal(bucket.store.has('apps/homepage/state.v1.json'), false);

  const atCap = await worker.fetch(
    authed(statePath('homepage'), { method: 'PUT', body: { links: links.slice(0, 20000) } }),
    envs
  );
  assert.equal(atCap.status, 200);
  assert.equal((await atCap.json()).links.length, 20000);
});

test('an oversized encrypted profile is a 413 even under the body cap', async () => {
  newIp();
  const bucket = createMockBucket();
  const envs = env(bucket);
  const tooBig = `enc:v3:${'A'.repeat(1536 * 1024)}`;
  const res = await worker.fetch(
    authed(statePath('session-switcher'), {
      method: 'PUT',
      body: { profileId: 'macos', profile: { encrypted: tooBig } }
    }),
    envs
  );
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /Encrypted profile too large/);
  assert.equal(bucket.store.has('apps/session-switcher/state.v1.json'), false);

  // The same cap applies to the profiles map form.
  const viaMap = await worker.fetch(
    authed(statePath('session-switcher'), { method: 'PUT', body: { profiles: { macos: { encrypted: tooBig } } } }),
    envs
  );
  assert.equal(viaMap.status, 413);

  const ok = await worker.fetch(
    authed(statePath('session-switcher'), {
      method: 'PUT',
      body: { profileId: 'macos', profile: { encrypted: 'enc:v3:k.aXY=.Y3Q=' } }
    }),
    envs
  );
  assert.equal(ok.status, 200);
});

test('the request body cap is 2 MB, not 8 MB', async () => {
  newIp();
  const envs = env();
  const between = JSON.stringify({ profileId: 'macos', profile: { settings: { pad: 'x'.repeat(2.5 * 1024 * 1024) } } });
  const res = await worker.fetch(authed(statePath('homepage'), { method: 'PUT', body: between }), envs);
  assert.equal(res.status, 413);

  const huge = JSON.stringify({ profileId: 'macos', profile: { encrypted: 'x'.repeat(8 * 1024 * 1024) } });
  assert.equal(
    (await worker.fetch(authed(statePath('homepage'), { method: 'PUT', body: huge }), envs)).status,
    413
  );
});

// ---------------------------------------------------------------------------
// 7. A broken Durable Object limiter is logged, not silently degraded.
// ---------------------------------------------------------------------------

test('a failing rate limiter is reported and the request still falls back', async () => {
  const envs = {
    ...env(),
    RATE_LIMITER: {
      idFromName: () => 'mock-id',
      get: () => ({
        async fetch() {
          throw new Error('Durable Object unavailable');
        }
      })
    }
  };
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args);
  try {
    const res = await worker.fetch(authed(statePath('homepage')), envs);
    assert.equal(res.status, 200);
  } finally {
    console.error = originalError;
  }
  assert.ok(
    logged.some((args) => String(args[0]).includes('Rate limiter unavailable')),
    'the fallback degradation is logged'
  );
});

test('a non-ok rate limiter response is logged too', async () => {
  const envs = {
    ...env(),
    RATE_LIMITER: {
      idFromName: () => 'mock-id',
      get: () => ({ async fetch() { return new Response('boom', { status: 500 }); } })
    }
  };
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args);
  try {
    const res = await worker.fetch(authed(statePath('homepage')), envs);
    assert.equal(res.status, 200);
  } finally {
    console.error = originalError;
  }
  assert.ok(logged.some((args) => String(args[0]).includes('Rate limiter returned HTTP 500')));
});
