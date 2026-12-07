/**
 * Every render rebuilds the home grids. describeFocus remembers which link or
 * group had focus, restoreFocus focuses its replacement afterwards.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { describeFocus, restoreFocus } from '../src/newtab/focus-restore.js';

function fakeElement({ matches = [], dataset = {} } = {}) {
  const el = {
    dataset,
    closest(selector) {
      return matches.includes(selector) ? el : null;
    }
  };
  return el;
}

test('describeFocus remembers a focused link by data-id', () => {
  const el = fakeElement({ matches: ['.link-item[data-id]'], dataset: { id: 'links-1' } });
  assert.deepEqual(describeFocus(el), { selector: '.link-item[data-id="links-1"]' });
});

test('describeFocus quotes ids and group names for the selector', () => {
  const link = fakeElement({ matches: ['.link-item[data-id]'], dataset: { id: 'a"b\\c' } });
  assert.deepEqual(describeFocus(link), { selector: '.link-item[data-id="a\\"b\\\\c"]' });

  const tab = fakeElement({
    matches: ['#group-tabs .tab[data-group-name]'],
    dataset: { groupName: 'Work' }
  });
  assert.deepEqual(describeFocus(tab), {
    selector: '#group-tabs .tab[data-group-name="Work"]'
  });

  const header = fakeElement({
    matches: ['.pinned-group-header[data-group-name]'],
    dataset: { groupName: 'Pinned' }
  });
  assert.deepEqual(describeFocus(header), {
    selector: '.pinned-group-header[data-group-name="Pinned"]'
  });
});

test('describeFocus ignores anything that is not re-rendered', () => {
  assert.equal(describeFocus(null), null);
  assert.equal(describeFocus({}), null);
  assert.equal(describeFocus(fakeElement()), null);
});

test('restoreFocus focuses the replacement after the scheduled render', () => {
  const replacement = {
    focused: 0,
    focus() {
      this.focused += 1;
    }
  };
  const root = {
    activeElement: null,
    querySelector: (selector) => (selector === '.link-item[data-id="a"]' ? replacement : null)
  };
  const tasks = [];

  restoreFocus(
    { selector: '.link-item[data-id="a"]' },
    { root, schedule: (task) => tasks.push(task) }
  );
  assert.equal(tasks.length, 1, 'focusing is deferred until the DOM is rebuilt');
  assert.equal(replacement.focused, 0);

  tasks[0]();
  assert.equal(replacement.focused, 1);
});

test('restoreFocus does nothing when the target is gone', () => {
  const root = { activeElement: null, querySelector: () => null };
  let scheduled = 0;

  restoreFocus(
    { selector: '.link-item[data-id="deleted"]' },
    {
      root,
      schedule: (task) => {
        scheduled += 1;
        task();
      }
    }
  );
  assert.equal(scheduled, 1);
});

test('restoreFocus never re-focuses the element that already has focus', () => {
  const element = {
    focused: 0,
    focus() {
      this.focused += 1;
    }
  };
  const root = { activeElement: element, querySelector: () => element };

  restoreFocus({ selector: '#x' }, { root, schedule: (task) => task() });
  assert.equal(element.focused, 0);
});

test('restoreFocus ignores an empty descriptor', () => {
  let scheduled = 0;
  restoreFocus(null, { schedule: () => (scheduled += 1) });
  assert.equal(scheduled, 0);
});
