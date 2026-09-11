import test from 'node:test';
import assert from 'node:assert/strict';
import { deepClone, clampNumber, debounce, throttle, sendRuntimeMessage, copyText, sanitizeFilename, cleanTitle, queryAllDeep, queryDeep, hasVisibleSize } from '../foundation-kit/index.js';

test('foundation-kit: deepClone copies deeply without mutation', () => {
  const original = { a: 1, b: { c: 'hello', d: [1, 2, 3] } };
  const copy = deepClone(original);
  assert.deepEqual(copy, original);
  assert.notEqual(copy, original);
  assert.notEqual(copy.b, original.b);
  assert.notEqual(copy.b.d, original.b.d);

  copy.b.c = 'world';
  assert.equal(original.b.c, 'hello');
});

test('foundation-kit: clampNumber bounds numbers accurately', () => {
  assert.equal(clampNumber(50, 10, 0, 100), 50);
  assert.equal(clampNumber(-20, 10, 0, 100), 0);
  assert.equal(clampNumber(150, 10, 0, 100), 100);
  assert.equal(clampNumber('invalid', 10, 0, 100), 10);
  assert.equal(clampNumber(null, 10, 0, 100), 10);
});

test('foundation-kit: debounce delays execution and cancel works', async () => {
  let count = 0;
  const fn = debounce(() => { count++; }, 20);

  fn();
  fn();
  fn();
  assert.equal(count, 0);

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(count, 1);

  // Test cancel
  fn();
  fn.cancel();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(count, 1);
});

test('foundation-kit: sendRuntimeMessage wraps chrome.runtime.sendMessage', async () => {
  const mockApi = {
    runtime: {
      sendMessage: (msg, callback) => {
        if (msg.type === 'error_case') {
          callback({ ok: false, error: 'Failed purposely' });
        } else {
          callback({ ok: true, data: { echoed: msg.payload } });
        }
      }
    }
  };

  const res = await sendRuntimeMessage('test_action', { foo: 'bar' }, { extApi: mockApi, unwrapResult: true });
  assert.deepEqual(res, { echoed: { foo: 'bar' } });

  await assert.rejects(
    async () => sendRuntimeMessage('error_case', {}, { extApi: mockApi }),
    /Failed purposely/
  );
});

test('foundation-kit: sanitizeFilename removes forbidden chars', () => {
  assert.equal(sanitizeFilename('file/name:with*illegal?"chars|<>.mp4'), 'file_name_with_illegal_chars_.mp4');
  assert.equal(sanitizeFilename('  spaced   name   '), 'spaced name');
  assert.equal(sanitizeFilename(null), '');
});

test('foundation-kit: cleanTitle cleans whitespace and punctuation', () => {
  assert.equal(cleanTitle('  My   Awesome \n\t Video Title / 1080p | 60fps '), 'My Awesome Video Title 1080p 60fps');
  assert.equal(cleanTitle('Short title', 5), 'Short');
  assert.equal(cleanTitle(null), '');
});

test('foundation-kit: copyText handles null gracefully', async () => {
  const res = await copyText(null);
  assert.equal(typeof res, 'boolean');
});

test('foundation-kit: queryAllDeep and queryDeep search across shadow roots', () => {
  const mockShadowNode = {
    children: [],
    querySelectorAll: (sel) => (sel === '.target' ? [{ id: 'shadow-match' }] : [])
  };
  const mockChildWithShadow = {
    shadowRoot: mockShadowNode,
    children: [],
    querySelectorAll: () => []
  };
  const mockRoot = {
    children: [mockChildWithShadow],
    querySelectorAll: (sel) => (sel === '.normal' ? [{ id: 'normal-match' }] : [])
  };

  const matches = queryAllDeep('.target', mockRoot);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, 'shadow-match');

  const firstDeep = queryDeep('.target', mockRoot);
  assert.equal(firstDeep?.id, 'shadow-match');

  assert.deepEqual(queryAllDeep(null), []);
});

test('foundation-kit: hasVisibleSize checks dimensions and computed styles', () => {
  assert.equal(hasVisibleSize(null), false);
  assert.equal(hasVisibleSize({ offsetWidth: 0, offsetHeight: 0 }), false);
  assert.equal(hasVisibleSize({ offsetWidth: 100, offsetHeight: 50 }, 120, 40), false);
  assert.equal(hasVisibleSize({ offsetWidth: 100, offsetHeight: 50 }, 50, 40), true);
});

