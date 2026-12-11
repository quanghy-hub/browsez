/**
 * #quick-actions (the "+" button and the save-error line) must stay outside the
 * rendered grids: a grid is cleared on every render, so moving the element into
 * it detached the button as soon as the last pinned group was unpinned.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createHomeRenderer } from '../src/newtab/home-renderer.js';
import { restoreGlobalsAfter } from './test-globals.mjs';

function createElement(tag = 'div') {
  const children = [];
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    children,
    dataset: {},
    style: {},
    attributes: {},
    parentNode: null,
    textContent: '',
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
    }
  };
  el.className = '';
  Object.defineProperty(el, 'innerHTML', {
    get: () => '',
    set: (value) => {
      if (value !== '') return;
      // Like the real DOM: clearing innerHTML detaches every child.
      [...children].forEach((child) => {
        child.parentNode = null;
      });
      children.length = 0;
    }
  });
  return el;
}

function createDocumentMock(t) {
  restoreGlobalsAfter(t, ['document']);
  const doc = {
    activeElement: null,
    documentElement: { style: { setProperty() {} } },
    createElement: (tag) => createElement(tag),
    querySelectorAll: () => []
  };
  globalThis.document = doc;
  return doc;
}

test('render keeps #quick-actions outside the grids, even with no pinned group', (t) => {
  createDocumentMock(t);

  const main = createElement('main');
  const pinnedGrid = createElement('div');
  const quickActions = createElement('div');
  const selectedGrid = createElement('div');
  const groupTabs = createElement('nav');
  main.append(pinnedGrid, quickActions, selectedGrid, groupTabs);

  const links = [
    {
      _id: 'l1',
      parent: 'A',
      url: 'https://example.com/',
      title: 'Example',
      faviconSource: 'chrome'
    }
  ];
  let groups = { list: ['A'], pinned: ['A'], selected: 'A' };

  const renderer = createHomeRenderer({
    dom: { pinnedGrid, quickActions, selectedGrid, groupTabs },
    getFaviconCache: () => ({}),
    getGroups: () => groups,
    getLinksForGroup: (groupName) => links.filter((link) => link.parent === groupName),
    getSelectedGroup: () => groups.selected,
    getSettings: () => ({ iconSize: 56 }),
    isEditMode: () => false,
    persistFaviconCache: () => {},
    queueIdleTask: () => {}
  });

  renderer.render();
  assert.equal(quickActions.parentNode, main, 'quick-actions must not move into a grid');
  assert.equal(pinnedGrid.children.length, 2, 'one grid and one header for the pinned group');

  // Unpin the last group: the regression detached "+" (and the save-error line).
  groups = { list: ['A'], pinned: [], selected: 'A' };
  renderer.render();

  assert.equal(quickActions.parentNode, main);
  assert.ok(main.children.includes(quickActions));
  assert.ok(!pinnedGrid.children.includes(quickActions));
  assert.equal(pinnedGrid.children.length, 0);
});

test('the "+" is the last site tile of the selected group and hides in edit mode', (t) => {
  createDocumentMock(t);

  const pinnedGrid = createElement('div');
  const quickActions = createElement('div');
  const selectedGrid = createElement('div');
  const groupTabs = createElement('nav');

  const links = [
    {
      _id: 'l1',
      parent: 'A',
      url: 'https://example.com/',
      title: 'Example',
      faviconSource: 'chrome'
    }
  ];
  let editMode = false;
  let added = 0;

  const renderer = createHomeRenderer({
    dom: { pinnedGrid, quickActions, selectedGrid, groupTabs },
    getFaviconCache: () => ({}),
    getGroups: () => ({ list: ['A'], pinned: [], selected: 'A' }),
    getLinksForGroup: (groupName) => links.filter((link) => link.parent === groupName),
    getSelectedGroup: () => 'A',
    getSettings: () => ({ iconSize: 56 }),
    isEditMode: () => editMode,
    onAddCurrent: () => {
      added += 1;
    },
    persistFaviconCache: () => {},
    queueIdleTask: () => {}
  });

  const isAddTile = (child) => child.className.includes('add-site-tile');

  renderer.render();
  const tile = selectedGrid.children.find(isAddTile);
  assert.ok(tile, 'the add tile is rendered inside the selected grid');
  assert.equal(selectedGrid.children.at(-1), tile, 'it comes after every site icon');
  tile.onclick();
  assert.equal(added, 1, 'the tile runs the add-current-page flow');

  editMode = true;
  renderer.render();
  assert.ok(!selectedGrid.children.some(isAddTile), 'edit mode does not render the add tile');
});
