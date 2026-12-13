/**
 * Homepage newtab a11y/UX audit: tap targets, kit token scale, empty-group
 * placeholder, startup-error retry, edit-toggle aria-pressed and live region.
 * Functional parts drive the real renderer with a DOM mock; the IIFE wiring in
 * index.js (not importable) is pinned by source assertions like the adoption test.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { createHomeRenderer } from '../src/newtab/home-renderer.js';
import { restoreGlobalsAfter } from './test-globals.mjs';

const readSrc = (file) => fs.readFileSync(new URL(`../src/newtab/${file}`, import.meta.url), 'utf8');

function createElement(tag = 'div') {
  const children = [];
  const classes = new Set();
  const listeners = {};
  const el = {
    tagName: tag.toUpperCase(),
    children,
    dataset: {},
    style: {},
    attributes: {},
    listeners,
    parentNode: null,
    textContent: '',
    type: '',
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name)
    },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      children.push(child);
      child.parentNode = el;
      return child;
    },
    append(...nodes) {
      nodes.forEach((node) => el.appendChild(node));
    },
    removeChild(child) {
      const index = children.indexOf(child);
      if (index !== -1) children.splice(index, 1);
      child.parentNode = null;
      return child;
    },
    setAttribute(name, value) {
      el.attributes[name] = value;
    },
    getAttribute(name) {
      return el.attributes[name];
    },
    addEventListener(name, fn) {
      (listeners[name] ||= []).push(fn);
    },
    click() {
      [...(listeners.click || [])].forEach((fn) => fn({ preventDefault() {}, stopPropagation() {} }));
      if (typeof el.onclick === 'function') el.onclick();
    }
  };
  Object.defineProperty(el, 'className', {
    get: () => [...classes].join(' '),
    set: (value) => {
      classes.clear();
      String(value).split(/\s+/).filter(Boolean).forEach((name) => classes.add(name));
    }
  });
  Object.defineProperty(el, 'innerHTML', {
    get: () => '',
    set: (value) => {
      if (value !== '') return;
      [...children].forEach((child) => {
        child.parentNode = null;
      });
      children.length = 0;
    }
  });
  return el;
}

function findAll(el, pred, out = []) {
  if (pred(el)) out.push(el);
  (el.children || []).forEach((child) => findAll(child, pred, out));
  return out;
}

function setupRenderer(t, { linksByGroup, selectedGroup, onAddGroup }) {
  restoreGlobalsAfter(t, ['document']);
  globalThis.document = {
    activeElement: null,
    documentElement: { style: { setProperty() {} } },
    createElement: (tag) => createElement(tag),
    querySelectorAll: () => []
  };
  const dom = {
    pinnedGrid: createElement('div'),
    selectedGrid: createElement('div'),
    groupTabs: createElement('nav')
  };
  const renderer = createHomeRenderer({
    dom,
    getFaviconCache: () => ({}),
    getGroups: () => ({ list: Object.keys(linksByGroup), pinned: [], selected: selectedGroup }),
    getLinksForGroup: (groupName) => linksByGroup[groupName] || [],
    getSelectedGroup: () => selectedGroup,
    getSettings: () => ({ iconSize: 56 }),
    isEditMode: () => false,
    onAddGroup,
    persistFaviconCache: () => {},
    queueIdleTask: () => {}
  });
  return { dom, renderer };
}

test('empty selected group renders a placeholder whose button runs the add-group flow', (t) => {
  let addGroupCalls = 0;
  const { dom, renderer } = setupRenderer(t, {
    linksByGroup: { Empty: [] },
    selectedGroup: 'Empty',
    onAddGroup: () => {
      addGroupCalls += 1;
    }
  });

  renderer.render();

  const texts = findAll(dom.selectedGrid, (el) => /empty/i.test(el.textContent || ''));
  assert.ok(texts.length > 0, 'placeholder text must say the group is empty');
  const buttons = findAll(
    dom.selectedGrid,
    (el) => el.tagName === 'BUTTON' && el.dataset.action === 'add-group'
  );
  assert.equal(buttons.length, 1, 'placeholder must contain one add-group button');
  buttons[0].click();
  assert.equal(addGroupCalls, 1, 'button must call the existing add-group flow once');
});

test('non-empty selected group renders no empty placeholder', (t) => {
  const { dom, renderer } = setupRenderer(t, {
    linksByGroup: {
      A: [{ _id: 'l1', parent: 'A', url: 'https://example.com/', title: 'Example' }]
    },
    selectedGroup: 'A',
    onAddGroup: () => assert.fail('add-group flow must not be wired up for a full group')
  });

  renderer.render();

  assert.equal(
    findAll(dom.selectedGrid, (el) => el.dataset?.action === 'add-group').length,
    0,
    'no add-group placeholder button in a non-empty group'
  );
  assert.ok(
    findAll(dom.selectedGrid, (el) => el.className?.includes?.('link-item')).length >= 1 ||
      findAll(dom.selectedGrid, (el) => el.tagName === 'A').length >= 1,
    'the link itself still renders'
  );
});

test('startup error marks its container role=alert and offers a Retry that reloads', () => {
  const js = readSrc('index.js');
  const fn = js.match(/function showStartupError[\s\S]*?\n\s*\}/)?.[0] || '';
  assert.match(fn, /role['"]\s*,\s*['"]alert['"]|role\s*=\s*['"]alert['"]/, 'role="alert"');
  assert.match(fn, /Retry/, 'Retry button label');
  assert.match(fn, /location\.reload\(\)/, 'Retry reloads the page');
});

test('edit toggle maintains aria-pressed; HTML starts false and icon size is live', () => {
  const html = readSrc('index.html');
  const js = readSrc('index.js');
  assert.match(
    html,
    /id="edit-mode-btn"[^>]*aria-pressed="false"/s,
    'initial aria-pressed="false" on the edit button'
  );
  assert.match(
    js,
    /editModeBtn\?\.setAttribute\(['"]aria-pressed['"]/,
    'toggle JS maintains aria-pressed on editModeBtn'
  );
  assert.match(
    html,
    /id="setting-icon-size-val"[^>]*aria-live="polite"/s,
    'icon-size value span is a polite live region'
  );
});

test('tap targets and kit token scale in the newtab CSS', () => {
  const index = readSrc('index.css');
  const modal = readSrc('modal.css');
  const settings = readSrc('settings.css');

  assert.match(index, /\.add-site-tile\s*\{[^}]*min-height:\s*44px/s);
  assert.match(index, /\.link-edit-badge\s*\{[^}]*min-width:\s*36px[^}]*min-height:\s*36px/s);
  assert.match(index, /#group-tabs \.tab\s*\{[^}]*min-height:\s*40px/s);
  assert.match(modal, /\.modal-actions button\s*\{[^}]*min-height:\s*44px/s);
  assert.match(
    modal,
    /\.modal input\[type='url'\][\s\S]*?\.modal select\s*\{[^}]*min-height:\s*44px/s
  );
  assert.match(settings, /\.icon-action-btn\s*\{[^}]*min-width:\s*44px[^}]*min-height:\s*44px/s);
  assert.match(settings, /\.btn-sync\s*\{[^}]*min-height:\s*40px/s);
  assert.match(settings, /\.segmented-control\s*\{[^}]*min-height:\s*40px/s);
  assert.match(modal, /::-webkit-slider-thumb\s*\{[^}]*width:\s*24px[^}]*height:\s*24px/s);
  assert.match(modal, /::-moz-range-thumb\s*\{[^}]*width:\s*24px[^}]*height:\s*24px/s);
  assert.match(modal, /\.modal input\[type='range'\]\s*\{[^}]*min-height:\s*28px/s);

  assert.match(modal, /\.modal\s*\{[^}]*padding:\s*var\(--space-5\)/s);
  assert.match(modal, /\.modal h3\s*\{[^}]*font-size:\s*var\(--text-lg\)/s);
  assert.match(
    modal,
    /\.modal input\[type='url'\][\s\S]*?\.modal select\s*\{[^}]*font-size:\s*var\(--text-md\)/s
  );
  assert.match(settings, /\.settings-modal\s*\{[^}]*padding:\s*var\(--space-4\)/s);
});

test('mobile swipe scrolls the page, not just the mouse wheel', () => {
  const index = readSrc('index.css');

  // `clip` (unlike `hidden`) leaves the viewport scroller in charge of touch
  // pans; a wheel event would scroll an <html> scrollbox either way, which is
  // how this bug hid on desktop while fingers did nothing on the phone.
  assert.match(index, /html\s*\{[^}]*overflow-x:\s*clip/s);
  assert.match(index, /html\s*\{[^}]*overflow-y:\s*auto/s);
  assert.match(index, /html\s*\{[^}]*touch-action:\s*pan-y pinch-zoom/s);
  assert.match(index, /html\s*\{[^}]*overscroll-behavior-y:\s*none/s);
  assert.doesNotMatch(index, /overscroll-behavior-y:\s*contain/);

  // The pan belongs to the page containers too: a swipe can start on the gaps
  // between tiles, where there is no link/button to carry `manipulation`.
  assert.match(index, /#main-container,\s*\.links-grid\s*\{[^}]*touch-action:\s*pan-y pinch-zoom/s);

  // Stable viewport units: dvh changes size while a swipe is hiding the
  // browser's bottom bar, resizing the page mid-gesture.
  assert.match(index, /min-height:\s*100svh/);
  assert.doesNotMatch(index, /min-height:\s*100dvh/);
  assert.doesNotMatch(index, /padding-bottom:\s*25dvh/);
});

test('scroll-past-end room is inside the content, a quarter of the screen', () => {
  const index = readSrc('index.css');

  // The room used to be bottom padding on <body>. Desktop kept it, but mobile
  // forks lose body padding (the Android safe-area shorthand rewrites body's
  // padding wholesale, and root padding can drop out of the propagated scroll
  // area), so the last row hugged the bottom edge on the phone. Padding inside
  // the content box always extends the scrollable overflow. `vh` (the large
  // viewport) does not resize mid-swipe and equals the visible screen once the
  // bottom bar hides at the end of the scroll — exactly a quarter there.
  assert.match(index, /body\.has-scroll-overflow\s+#main-container\s*\{[^}]*padding-bottom:\s*25vh/s);
  // Body's own bottom padding (24px, or the Android safe-area strip) is zeroed
  // under the same class, so container room + body strip stays exactly a
  // quarter of the screen instead of drifting past it.
  assert.match(
    index,
    /body\.has-scroll-overflow\s*,\s*html\.is-android\s+body\.has-scroll-overflow\s*\{\s*padding-bottom:\s*0/s
  );
  assert.doesNotMatch(index, /padding-bottom:\s*25svh/);
  assert.equal((index.match(/padding-bottom:\s*25vh/g) || []).length, 1);
});
