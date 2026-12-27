import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FAVICON_SOURCES,
  getDefaultFaviconSource,
  getFaviconUrl
} from '../src/shared/utils/link-utils.js';
import { bindDragDrop } from '../src/newtab/drag-drop.js';
import { createModalController } from '../src/newtab/modal-controller.js';
import { createSettingsController } from '../src/newtab/settings-controller.js';
import { StateStore } from '../src/newtab/state.js';
import { DELETED_MAP_TTL_MS, mergeDeletedMaps, mergeLocalAddsIntoRemote } from '../src/newtab/sync-api.js';
import { mockChromeStorage, mockGlobal, tick } from './test-globals.mjs';

const link = (id, order, extra = {}) => ({
  _id: id,
  parent: 'G',
  order,
  updatedAt: 1000,
  url: `https://${id}.test/`,
  ...extra
});

const groups = () => ({ list: ['G', 'H'], pinned: [], selected: 'G' });

/* ========== (1) TWO TABS, CONCURRENT ADD ========== */

test('two tabs adding a link at the same time keep both links', async (t) => {
  const storage = mockChromeStorage(t, {
    links: [link('shared', 0)],
    groups: { list: ['G', 'H'], orderUpdatedAt: 0 }
  });

  // Both tabs loaded the same page; neither has seen the other's new link yet.
  const tabA = new StateStore();
  tabA.links = [link('shared', 0)];
  tabA.groups = groups();
  const tabB = new StateStore();
  tabB.links = [link('shared', 0)];
  tabB.groups = groups();

  tabA.links.push(link('from-a', 1, { updatedAt: Date.now() }));
  tabA.saveData({ skipAutoSync: true });
  await tick(20);

  tabB.links.push(link('from-b', 1, { updatedAt: Date.now() }));
  tabB.saveData({ skipAutoSync: true });
  await tick(20);

  assert.deepEqual(
    storage.backing.links.map((item) => item._id).sort(),
    ['from-a', 'from-b', 'shared'],
    "the second tab's save keeps the link the first tab added"
  );

  // The other tab's write is merged into memory, not copied over the local list.
  tabB.applyExternalChanges({ links: { newValue: storage.backing.links } });
  assert.deepEqual(tabB.links.map((item) => item._id).sort(), ['from-a', 'from-b', 'shared']);
});

test('a save never resurrects a link another tab deleted', async (t) => {
  const now = Date.now();
  const storage = mockChromeStorage(t, {
    links: [],
    groups: { list: ['G', 'H'], orderUpdatedAt: 0 },
    deletedMap: { gone: now }
  });

  // This tab still shows a link that was deleted elsewhere (newer tombstone).
  const store = new StateStore();
  store.links = [link('gone', 0, { updatedAt: now - 5000 })];
  store.groups = groups();
  store.saveData({ skipAutoSync: true });
  await tick(20);

  assert.deepEqual(storage.backing.links, [], 'the deleted link stays deleted');
  assert.equal(storage.backing.deletedMap.gone, now, 'the tombstone is kept, not dropped');
});

/* ========== (2) DRAG BETWEEN GROUPS SURVIVES A MERGE ========== */

test('dropping a link into another group survives a last-write-wins merge', async (t) => {
  const listeners = {};
  mockGlobal(t, 'document', {
    addEventListener: (type, fn) => (listeners[type] = listeners[type] || []).push(fn),
    querySelectorAll: () => []
  });
  mockChromeStorage(t, {});

  const store = new StateStore();
  store.links = [link('a', 0), link('b', 0, { parent: 'H' })];
  store.groups = groups();

  bindDragDrop({
    getLinks: () => store.links,
    getLinksForGroup: (groupName) => store.getLinksForGroup(groupName),
    isEditMode: () => true,
    normalizeGroupOrders: (...names) => store.normalizeGroupOrders(...names),
    render: () => {},
    reorderLink: (draggedId, targetId, targetGroup) =>
      store.reorderLink(draggedId, targetId, targetGroup),
    reorderGroup: () => {},
    reorderPinnedGroup: () => {},
    saveData: () => store.saveData({ skipAutoSync: true })
  });

  // Drop "a" on the (empty) grid of group H, like a touch/drag drop does.
  const grid = {
    dataset: { group: 'H' },
    closest: (selector) => (selector === '.links-grid' ? grid : null)
  };
  await listeners.drop[0]({
    target: grid,
    dataTransfer: {
      types: ['application/x-browsez-link-id'],
      getData: (type) => (type === 'application/x-browsez-link-id' ? 'a' : '')
    },
    preventDefault: () => {}
  });

  const moved = store.links.find((item) => item._id === 'a');
  assert.equal(moved.parent, 'H');
  assert.ok(moved.updatedAt > 1000, 'the move bumps updatedAt');

  // The cloud still holds the old copy: the move must win.
  const merged = mergeLocalAddsIntoRemote(
    {
      links: [link('a', 0), link('b', 0, { parent: 'H' })],
      groups: { list: ['G', 'H'] }
    },
    { links: store.links, groups: store.groups }
  );
  assert.equal(merged.links.find((item) => item._id === 'a').parent, 'H');
});

/* ========== (3) A TOMBSTONED GROUP RE-HOMES ITS LINKS ========== */

test('links of a deleted group are re-homed instead of becoming invisible orphans', () => {
  const now = Date.now();
  const merged = mergeLocalAddsIntoRemote(
    {
      links: [
        link('orphan', 0, { parent: 'Old', updatedAt: now - 5000 }),
        link('kept', 0, { parent: 'Keep', updatedAt: now - 5000 })
      ],
      groups: { list: ['Old', 'Keep'] }
    },
    {
      links: [],
      groups: { list: ['Keep'] },
      deletedGroupsMap: { Old: now }
    }
  );

  assert.deepEqual(merged.groups.list, ['Keep']);
  const orphan = merged.links.find((item) => item._id === 'orphan');
  assert.equal(orphan.parent, 'Keep', 'the link moves to the first live group');
  assert.ok(orphan.updatedAt >= now, 'the move wins the next merge');
  assert.equal(merged.links.find((item) => item._id === 'kept').parent, 'Keep');

  // The same merge again (cloud still has the old parent) keeps the link in the live group.
  const again = mergeLocalAddsIntoRemote(
    { links: [link('orphan', 0, { parent: 'Old', updatedAt: now - 5000 })], groups: { list: ['Old', 'Keep'] } },
    merged
  );
  assert.equal(again.links.find((item) => item._id === 'orphan').parent, 'Keep');
});

test('a link whose group is gone is dropped when no live group is left', () => {
  const merged = mergeLocalAddsIntoRemote(
    { links: [link('orphan', 0, { parent: 'Gone' })], groups: { list: ['Gone'] } },
    { links: [], groups: { list: [] }, deletedGroupsMap: { Gone: Date.now() } }
  );

  assert.deepEqual(merged.links, []);
});

test('a pull that deletes a group re-homes the links still shown by this tab', () => {
  const store = new StateStore();
  store.links = [link('a', 0)];
  store.groups = groups();

  store.applyImportedState({
    links: [],
    groups: { list: ['G'] },
    deletedGroupsMap: { G: Date.now() }
  });

  assert.deepEqual(
    store.links.map((item) => item.parent),
    ['H']
  );
  assert.equal(store.getLinksForGroup('H').length, 1, 'the link is visible in a rendered group');
});

/* ========== (7) TOMBSTONE MAPS ARE PRUNED BY TTL ========== */

test('merging tombstones drops entries past the TTL', () => {
  const now = Date.now();
  const merged = mergeDeletedMaps(
    { fresh: now - 1000, stale: now - DELETED_MAP_TTL_MS - 1 },
    { older: now - DELETED_MAP_TTL_MS - 10 }
  );

  assert.deepEqual(merged, { fresh: now - 1000 });
});

/* ========== (4) THE DEFAULT FAVICON IS GOOGLE S2 WITH CHROME FALLBACK ========== */

test('the default favicon uses Google S2 and keeps chrome selectable', (t) => {
  assert.equal(getDefaultFaviconSource(), FAVICON_SOURCES.google);
  assert.notEqual(getDefaultFaviconSource(), FAVICON_SOURCES.chrome);

  // Default URL only sends the hostname to Google S2 at 128px.
  const googleUrl = getFaviconUrl('https://example.com/doc?token=secret');
  assert.equal(googleUrl, 'https://www.google.com/s2/favicons?domain=example.com&sz=128');
  assert.doesNotMatch(googleUrl, /token|secret|doc/);

  // Explicit chrome source uses the site's own icon without `_favicon/`...
  assert.equal(
    getFaviconUrl('https://example.com/doc?token=secret', FAVICON_SOURCES.chrome),
    'https://example.com/favicon.ico'
  );

  // ...and the Chromium `_favicon/` endpoint when available.
  mockGlobal(t, 'chrome', { runtime: { id: 'extension-id' } });
  assert.match(
    getFaviconUrl('https://example.com/path', FAVICON_SOURCES.chrome),
    /^chrome-extension:\/\/extension-id\/_favicon\/\?pageUrl=/
  );
});

/* ========== (5) SLIDER WRITES ONCE ========== */

test('dragging the icon size slider previews live but saves once, on commit', async () => {
  const settings = { iconSize: 56 };
  const slider = fakeElement({ value: '56' });
  const label = fakeElement();
  const saves = [];

  createSettingsController({
    applySettings: () => {},
    clearFaviconCache: () => {},
    dom: {
      cleanupFaviconsBtn: fakeElement(),
      faviconPermHint: fakeElement(),
      grantFaviconPermsBtn: fakeElement(),
      settingIconSize: slider,
      settingIconSizeVal: label,
      settingsBtn: fakeElement(),
      settingsClose: fakeElement(),
      settingsOverlay: fakeElement()
    },
    getSettings: () => settings,
    loadSyncCredentials: () => {},
    render: () => {},
    saveData: () => saves.push(settings.iconSize)
  });

  for (const value of ['60', '64', '72']) {
    slider.value = value;
    await slider.fire('input');
  }
  assert.deepEqual(saves, [], 'nothing is written while the slider moves');
  assert.equal(settings.iconSize, 72, 'the live preview still follows the drag');
  assert.equal(label.textContent, '72px');

  await slider.fire('change');
  assert.deepEqual(saves, [72], 'one write when the value is committed');
});

/* ========== (6) FAVICON PREVIEW IS DEBOUNCED ========== */

test('typing a URL with the chrome source picked never sends the hostname to Google/icon.horse', async (t) => {
  mockGlobal(t, 'chrome', { runtime: { id: 'extension-id' } });
  mockGlobal(t, 'document', {
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    createElement: () => fakeElement()
  });
  let fetchCalls = 0;
  mockGlobal(t, 'fetch', async () => {
    fetchCalls += 1;
    return { ok: false, status: 0 };
  });

  let refreshes = 0;
  const googlePreview = fakeElement();
  const chromePreview = fakeElement({
    removeAttribute: () => {
      refreshes += 1;
    }
  });
  const { dom, inputs } = modalDom({ googlePreview, chromePreview });
  const links = [];
  const controller = createModalController({
    dom,
    deleteGroup: () => {},
    deleteLink: () => {},
    getGroups: () => ({ list: ['G'], pinned: [], selected: 'G' }),
    getLinks: () => links,
    getLinksForGroup: () => [],
    getSelectedGroup: () => 'G',
    normalizeGroupOrders: () => {},
    recordCreatedGroups: () => {},
    recordDeletedGroups: () => {},
    renameGroupInProfiles: () => {},
    render: () => {},
    saveData: () => {},
    setSelectedGroup: () => {},
    togglePinGroup: () => {}
  });

  controller.openModal('edit-link', {
    _id: 'a',
    faviconSource: FAVICON_SOURCES.chrome,
    parent: 'G',
    title: 'Example',
    url: 'https://example.com/'
  });
  await tick(5);
  refreshes = 0;
  fetchCalls = 0;

  for (const value of ['https://exa', 'https://examp', 'https://example.com/']) {
    dom.inputUrl.value = value;
    await dom.inputUrl.fire('input');
  }
  await tick(120);
  assert.equal(refreshes, 0, 'no fetch per keystroke');
  assert.equal(fetchCalls, 0, 'no preview request before debounce');

  await tick(260);
  // Audit fix: the preview cycle (which loads BOTH previews) only runs when the user
  // explicitly picked the Google source. With chrome picked, typing must not send the
  // hostname to Google/icon.horse at all, and must not flip the picked source.
  assert.equal(refreshes, 0, 'no preview cycle runs for the chrome source');
  assert.equal(fetchCalls, 0, 'no Google S2 / icon.horse request after the typing pause');
  assert.notEqual(
    googlePreview.src,
    'https://www.google.com/s2/favicons?domain=example.com&sz=128'
  );
  assert.equal(inputs.find((input) => input.checked)?.value, FAVICON_SOURCES.chrome, 'picked source stays chrome');
});

/* ========== NEW LINKS DEFAULT TO GOOGLE S2 ========== */

test('adding a link stores Google S2 as its favicon source', async (t) => {
  mockGlobal(t, 'document', {
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    createElement: () => fakeElement()
  });

  const { dom } = modalDom();
  const links = [];
  const saved = [];
  const controller = createModalController({
    dom,
    deleteGroup: () => {},
    deleteLink: () => {},
    getGroups: () => ({ list: ['G'], pinned: [], selected: 'G' }),
    getLinks: () => links,
    getLinksForGroup: () => [],
    getSelectedGroup: () => 'G',
    normalizeGroupOrders: () => {},
    recordCreatedGroups: () => {},
    recordDeletedGroups: () => {},
    renameGroupInProfiles: () => {},
    render: () => {},
    saveData: () => saved.push(1),
    setSelectedGroup: () => {},
    togglePinGroup: () => {}
  });

  controller.fillAddLinkModal('https://example.com/page?token=secret', 'Example', 'G');
  await dom.modalSave.fire('click');

  assert.equal(saved.length, 1);
  const [added] = links;
  assert.equal(added.faviconSource, FAVICON_SOURCES.google);
  assert.equal(added.faviconUrl, 'https://www.google.com/s2/favicons?domain=example.com&sz=128');
  assert.doesNotMatch(added.faviconUrl, /token|secret|page/);
});

/* ========== HELPERS ========== */

function fakeElement(extra = {}) {
  const handlers = {};
  return {
    value: '',
    textContent: '',
    className: '',
    checked: false,
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(type, fn) {
      (handlers[type] = handlers[type] || []).push(fn);
    },
    async fire(type, event = {}) {
      for (const fn of handlers[type] || []) await fn(event);
    },
    appendChild() {},
    setAttribute() {},
    removeAttribute() {},
    setCustomValidity() {},
    reportValidity() {},
    focus() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    ...extra
  };
}

function modalDom({ googlePreview, chromePreview } = {}) {
  const inputs = [
    fakeElement({ value: FAVICON_SOURCES.google }),
    fakeElement({ value: FAVICON_SOURCES.chrome })
  ];
  const dom = {
    faviconPreviewChrome: chromePreview || fakeElement(),
    faviconPreviewGoogle: googlePreview || fakeElement(),
    faviconSourceInputs: inputs,
    faviconSourceOptions: fakeElement(),
    inputGroup: fakeElement(),
    inputGroupName: fakeElement(),
    inputName: fakeElement(),
    inputUrl: fakeElement(),
    modalBodyGroup: fakeElement(),
    modalBodyLink: fakeElement(),
    modalCancel: fakeElement(),
    modalDelete: fakeElement(),
    modalOverlay: fakeElement(),
    modalPin: fakeElement(),
    modalSave: fakeElement(),
    modalTitle: fakeElement()
  };
  return { dom, inputs };
}
