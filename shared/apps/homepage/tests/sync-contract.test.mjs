import assert from 'node:assert/strict';
import test from 'node:test';

import { getBackupEndpoint, getStateEndpoint, normalizeWorkerUrl } from '../src/newtab/sync-api.js';
import { importWorker } from './test-globals.mjs';

const { readState, writeState } = await importWorker('storage.js');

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

  /** R2-like listing: the worker registers new app ids by listing the day's prefix. */
  async list({ prefix = '' } = {}) {
    const objects = [...this.objects.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => ({ key }));
    return { objects, truncated: false };
  }
}

test('worker stores the active profile and creates revisioned state', async () => {
  const bucket = new MemoryBucket();
  const state = await writeState(bucket, 'homepage', {
    baseRevision: 0,
    groups: { list: ['A'] },
    links: [{ _id: 'one', parent: 'A', url: 'https://example.com/' }],
    profile: {
      pinned: ['A'],
      selected: 'A',
      settings: { iconSize: 56 }
    },
    profileId: 'macbook'
  });

  assert.equal(state.revision, 1);
  assert.deepEqual(state.profiles.macbook.pinned, ['A']);
  assert.equal(state.profiles.macbook.settings.iconSize, 56);
  assert.equal((await readState(bucket, 'homepage')).links[0]._id, 'one');
  // Backup b is the state from before a write, so the very first write has nothing to keep.
  assert.equal(bucket.objects.has('apps/homepage/backup-b.v1.json'), false);
  await writeState(bucket, 'homepage', { baseRevision: 1, groups: { list: ['A'] }, links: [] });
  const backupB = JSON.parse(bucket.objects.get('apps/homepage/backup-b.v1.json'));
  assert.equal(backupB.revision, 1);
  assert.equal(backupB.links[0]._id, 'one');
});

test('worker rejects writes based on a stale revision', async () => {
  const bucket = new MemoryBucket();
  await writeState(bucket, 'homepage', { baseRevision: 0, groups: { list: [] } });

  await assert.rejects(
    writeState(bucket, 'homepage', { baseRevision: 0, groups: { list: [] } }),
    (error) => error.message === 'Revision conflict' && error.status === 409
  );
});

test('worker merges deletedMap tombstones and prunes entries older than 90 days', async () => {
  const bucket = new MemoryBucket();
  const now = Date.now();

  await writeState(bucket, 'homepage', {
    baseRevision: 0,
    groups: { list: ['A'] },
    links: [{ _id: 'one', parent: 'A', url: 'https://example.com/', updatedAt: now }],
    deletedMap: { one: now }
  });

  const state = await readState(bucket, 'homepage');
  assert.equal(state.revision, 1);
  assert.equal(state.links.length, 1);
  assert.equal(state.deletedMap.one, now);

  // Fresh incoming tombstones merge with the existing ones
  const updated = await writeState(bucket, 'homepage', {
    baseRevision: 1,
    groups: { list: ['A'] },
    deletedMap: { two: now + 5 }
  });
  assert.equal(updated.deletedMap.one, now);
  assert.equal(updated.deletedMap.two, now + 5);

  // Tombstones older than 90 days are pruned
  const stale = Date.now() - 91 * 24 * 60 * 60 * 1000;
  const pruned = await writeState(bucket, 'homepage', {
    baseRevision: 2,
    groups: { list: ['A'] },
    deletedMap: { stale: stale }
  });
  assert.equal(pruned.deletedMap.stale, undefined);
  assert.equal(pruned.deletedMap.one, now);
});

test('normalizeWorkerUrl formats URL correctly with https protocol', () => {
  assert.equal(normalizeWorkerUrl(''), '');
  assert.equal(normalizeWorkerUrl('  my-worker.workers.dev/  '), 'https://my-worker.workers.dev');
  assert.equal(normalizeWorkerUrl('http://localhost:8787/'), 'http://localhost:8787');
  assert.equal(
    getStateEndpoint('my-worker.workers.dev'),
    'https://my-worker.workers.dev/sync/homepage/state'
  );
  assert.equal(
    getBackupEndpoint('my-worker.workers.dev', 'a'),
    'https://my-worker.workers.dev/sync/homepage/backup/a'
  );
});
