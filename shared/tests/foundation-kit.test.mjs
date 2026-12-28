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

  const spoofCheck = await sendRuntimeMessage('test_action', { type: 'evil_override', foo: 'bar' }, { extApi: {
    runtime: {
      sendMessage: (msg, callback) => callback({ ok: true, data: msg.type })
    }
  }, unwrapResult: true });
  assert.equal(spoofCheck, 'test_action');

  await assert.rejects(
    async () => sendRuntimeMessage('error_case', {}, { extApi: mockApi }),
    /Failed purposely/
  );
});

test('foundation-kit: sanitizeFilename removes forbidden chars', () => {
  assert.equal(sanitizeFilename('file/name:with*illegal?"chars|<>.mp4'), 'file_name_with_illegal_chars_.mp4');
  assert.equal(sanitizeFilename('  spaced   name   '), 'spaced name');
  assert.equal(sanitizeFilename('..'), '');
  assert.equal(sanitizeFilename('.'), '');
  assert.equal(sanitizeFilename('CON.txt'), '_CON.txt');
  assert.equal(sanitizeFilename('a\u202Egpj.exe'), 'agpj.exe');
  assert.equal(sanitizeFilename('x'.repeat(300)).length, 200);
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
  // querySelectorAll('*') is how queryAllDeep finds shadow hosts inside a tree scope.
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
    querySelectorAll: (sel) => {
      if (sel === '.normal') return [{ id: 'normal-match' }];
      if (sel === '*') return [mockChildWithShadow];
      return [];
    }
  };

  const matches = queryAllDeep('.target', mockRoot);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, 'shadow-match');

  const firstDeep = queryDeep('.target', mockRoot);
  assert.equal(firstDeep?.id, 'shadow-match');

  assert.deepEqual(queryAllDeep(null), []);
});

test('foundation-kit: queryAllDeep runs one querySelectorAll per tree scope, not per element', () => {
  // Shadow roots are separate tree scopes; nesting is followed depth-first.
  let calls = [];
  const scope = (children) => ({
    children,
    querySelectorAll(selector) {
      calls.push(selector);
      const out = [];
      const walk = (list) => {
        for (const child of list) {
          if (selector === '*' || child.tag === selector) out.push(child);
          walk(child.children);
        }
      };
      walk(children);
      return out;
    }
  });
  const node = (tag, children = [], shadow = null) => {
    const created = { tag, children };
    if (shadow) created.shadowRoot = scope(shadow);
    return created;
  };

  const light = node('video');
  const inner = node('video');
  const nested = node('video');
  const filler = Array.from({ length: 100 }, () => node('div', [node('span')]));
  const doc = scope([
    node('div', [light, ...filler]),
    node('x-player', [], [node('div', [inner]), node('x-inner', [], [nested])])
  ]);

  calls = [];
  const found = queryAllDeep('video', doc);
  assert.deepEqual(new Set(found), new Set([light, inner, nested]));
  assert.equal(found.length, 3, 'no duplicates');
  assert.equal(calls.length, 6, 'one selector + one "*" scan for each of 3 scopes');
});

test('foundation-kit: hasVisibleSize checks dimensions and computed styles', () => {
  assert.equal(hasVisibleSize(null), false);
  assert.equal(hasVisibleSize({ offsetWidth: 0, offsetHeight: 0 }), false);
  assert.equal(hasVisibleSize({ offsetWidth: 100, offsetHeight: 50 }, 120, 40), false);
  assert.equal(hasVisibleSize({ offsetWidth: 100, offsetHeight: 50 }, 50, 40), true);
});

