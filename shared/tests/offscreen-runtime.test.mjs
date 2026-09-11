import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasOffscreenDocument,
  ensureOffscreenDocument,
  closeOffscreenDocument,
  createIdleCloser
} from '../offscreen-runtime/index.js';
import '../offscreen-runtime/index.global.js';

test('hasOffscreenDocument checks getContexts correctly', async () => {
  const fakeApiTrue = {
    runtime: {
      getContexts: async (filter) => [{ id: 'offscreen-1' }]
    }
  };
  const fakeApiFalse = {
    runtime: {
      getContexts: async (filter) => []
    }
  };

  assert.equal(await hasOffscreenDocument({ chromeApi: fakeApiTrue }), true);
  assert.equal(await hasOffscreenDocument({ chromeApi: fakeApiFalse }), false);
});

test('ensureOffscreenDocument handles creation and prevents race duplicates', async () => {
  let createdCount = 0;
  let active = false;

  const mockApi = {
    runtime: {
      getContexts: async () => (active ? [{ id: 'offscreen-doc' }] : [])
    },
    offscreen: {
      createDocument: async () => {
        createdCount++;
        // Simulate small delay
        await new Promise((r) => setTimeout(r, 10));
        active = true;
      }
    }
  };

  // Launch two concurrent ensure calls
  await Promise.all([
    ensureOffscreenDocument({ url: 'offscreen.html', chromeApi: mockApi }),
    ensureOffscreenDocument({ url: 'offscreen.html', chromeApi: mockApi })
  ]);

  assert.equal(createdCount, 1, 'Only one document creation should be initiated');
  assert.equal(active, true);

  // Subsequent call when already active should not create again
  await ensureOffscreenDocument({ url: 'offscreen.html', chromeApi: mockApi });
  assert.equal(createdCount, 1);
});

test('closeOffscreenDocument safely closes document', async () => {
  let closed = false;
  const mockApi = {
    offscreen: {
      closeDocument: async () => {
        closed = true;
      }
    }
  };

  const result = await closeOffscreenDocument({ chromeApi: mockApi });
  assert.equal(result, true);
  assert.equal(closed, true);
});

test('createIdleCloser schedules and cancels', async () => {
  let closed = false;
  let workActive = false;

  const closer = createIdleCloser({
    onIdleClose: () => {
      closed = true;
    },
    timeoutMs: 20,
    hasActiveWork: () => workActive
  });

  closer.schedule();
  assert.equal(closer.isScheduled(), true);

  closer.cancel();
  assert.equal(closer.isScheduled(), false);

  // Re-schedule and wait for trigger
  closer.schedule();
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(closed, true);
  assert.equal(closer.isScheduled(), false);
});

test('offscreen-runtime globalThis.BrowsezOffscreen works identically', () => {
  const kit = globalThis.BrowsezOffscreen;
  assert.ok(kit, 'BrowsezOffscreen should be registered on globalThis');
  assert.equal(typeof kit.ensureOffscreenDocument, 'function');
  assert.equal(typeof kit.hasOffscreenDocument, 'function');
  assert.equal(typeof kit.closeOffscreenDocument, 'function');
  assert.equal(typeof kit.createIdleCloser, 'function');
});
