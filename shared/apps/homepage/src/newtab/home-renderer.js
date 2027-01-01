import { autoTitle, isHttpUrl } from '../shared/utils/link-utils.js';
import { createFaviconController } from './favicon-controller.js';

export function createHomeRenderer({
  dom,
  getFaviconCache,
  getGroups,
  getLinksForGroup,
  getSelectedGroup,
  getSettings,
  getSyncConfig,
  isEditMode,
  onAddCurrent,
  onAddGroup,
  persistFaviconCache,
  queueIdleTask,
  waitForSyncConfig
}) {
  const faviconController = createFaviconController({
    getFaviconCache,
    getSyncConfig,
    persistFaviconCache,
    queueIdleTask,
    waitForSyncConfig
  });

  function applySettings() {
    const settings = getSettings();
    const rawSz = Number(settings.iconSize);
    const sz = Number.isFinite(rawSz) ? Math.min(80, Math.max(32, rawSz)) : 56;
    const cell = sz + 20;
    document.documentElement.style.setProperty('--icon-size', sz + 'px');
    document.documentElement.style.setProperty('--icon-cell', cell + 'px');
  }

  function createLinkEl(link, index = 0) {
    const el = document.createElement('a');
    el.className = 'link-item';
    el.href = isHttpUrl(link.url) ? link.url : '#';
    el.dataset.id = link._id;
    el.dataset.parent = link.parent;
    el.draggable = isEditMode();
    el.title = link.title || link.url;

    const iconWrap = document.createElement('div');
    iconWrap.className = 'icon-wrap';

    const img = document.createElement('img');
    img.alt = ''; // decorative: the adjacent label carries the link name
    img.referrerPolicy = 'no-referrer';
    faviconController.attach({ element: el, iconWrap, img, link, index });

    const label = document.createElement('span');
    label.className = 'icon-label';
    label.textContent = link.title || autoTitle(link.url);

    // Pointer shortcut only; keyboard users press Delete on the focused link.
    const editBadge = document.createElement('span');
    editBadge.className = 'link-edit-badge';
    editBadge.textContent = 'X';
    editBadge.title = 'Delete';
    editBadge.setAttribute('aria-hidden', 'true');

    el.appendChild(iconWrap);
    el.appendChild(label);
    el.appendChild(editBadge);

    return el;
  }

  function createAddSiteEl() {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'link-item add-site-tile';
    el.title = 'Add the page you were just viewing';
    el.setAttribute('aria-label', 'Add the page you were just viewing');

    const icon = document.createElement('span');
    icon.className = 'icon-wrap add-site-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '+';

    const label = document.createElement('span');
    label.className = 'icon-label';
    label.textContent = 'Add site';

    const handleAddCurrent = () => onAddCurrent?.();
    if (typeof el.addEventListener === 'function') {
      el.addEventListener('click', handleAddCurrent);
    } else {
      el.onclick = handleAddCurrent;
    }

    el.append(icon, label);
    return el;
  }

  function render() {
    const sourceGroups = getGroups() || {};
    const groupList = Array.isArray(sourceGroups.list) ? sourceGroups.list : [];
    const pinnedGroups = Array.isArray(sourceGroups.pinned) ? sourceGroups.pinned : [];
    const groups = {
      ...sourceGroups,
      list: groupList,
      pinned: pinnedGroups
    };
    const selectedGroup = getSelectedGroup();
    applySettings();

    const editing = isEditMode();
    let tileIndex = 0;
    if (dom.pinnedGrid) dom.pinnedGrid.innerHTML = '';
    groups.pinned.forEach((groupName) => {
      const groupLinks = getLinksForGroup(groupName);
      // Empty pinned groups render no header outside edit mode (except the
      // first, kept as a landmark); in edit mode every header renders so an
      // empty group can still be renamed, unpinned or deleted.
      if (!editing && groupLinks.length === 0 && groupName !== groups.pinned[0]) return;

      const grid = document.createElement('div');
      grid.className = 'links-grid';
      grid.dataset.group = groupName;
      groupLinks.forEach((link) => {
        grid.appendChild(createLinkEl(link, tileIndex++));
      });

      const header = document.createElement('div');
      header.className = 'pinned-group-header';
      header.textContent = groupName;
      header.dataset.groupName = groupName;
      header.classList.add('group-context-target');
      header.draggable = isEditMode();
      if (editing) {
        // Focusable in edit mode: Enter edits, Alt+Arrow keys reorder.
        header.tabIndex = 0;
        header.setAttribute('role', 'button');
        header.setAttribute('aria-label', `Edit group ${groupName}`);
      }

      dom.pinnedGrid?.appendChild(grid);
      // #quick-actions stays outside the rendered grids: a pinned grid is
      // cleared on every render, and moving the "+" button (with the save-error
      // line inside it) into it removed both when the last group was unpinned.
      dom.pinnedGrid?.appendChild(header);
    });

    dom.groupTabs.innerHTML = '';
    groups.list
      .filter((groupName) => !groups.pinned.includes(groupName))
      .forEach((groupName) => {
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = 'tab' + (groupName === selectedGroup ? ' active' : '');
        tab.setAttribute('aria-pressed', groupName === selectedGroup ? 'true' : 'false');
        tab.textContent = groupName;
        tab.dataset.groupName = groupName;
        tab.classList.add('group-context-target');
        tab.draggable = isEditMode();
        dom.groupTabs.appendChild(tab);
      });

    if (isEditMode()) {
      const addTab = document.createElement('button');
      addTab.className = 'tab tab-add-group';
      addTab.type = 'button';
      addTab.textContent = '+';
      addTab.setAttribute('aria-label', 'Add group');
      addTab.dataset.action = 'add-group';
      dom.groupTabs.appendChild(addTab);
    }

    dom.selectedGrid.innerHTML = '';
    dom.selectedGrid.dataset.group = selectedGroup || '';
    const selectedLinks = getLinksForGroup(selectedGroup);
    selectedLinks.forEach((link) => {
      dom.selectedGrid.appendChild(createLinkEl(link, tileIndex++));
    });

    if (selectedLinks.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-group';

      const text = document.createElement('span');
      text.className = 'empty-group-text';
      text.textContent = 'This group is empty.';

      const addButton = document.createElement('button');
      addButton.type = 'button';
      addButton.className = 'empty-group-add-btn';
      addButton.dataset.action = 'add-group';
      addButton.textContent = 'Add group';
      // Reuse the existing add-group flow (edit mode + add-group modal) wired
      // by the caller; do not duplicate that logic here.
      const handleAddGroup = () => onAddGroup?.();
      if (typeof addButton.addEventListener === 'function') {
        addButton.addEventListener('click', handleAddGroup);
      } else {
        addButton.onclick = handleAddGroup;
      }

      empty.appendChild(text);
      empty.appendChild(addButton);
      dom.selectedGrid.appendChild(empty);
    }

    // The "+" is the last site tile of the group, not a stray row above it.
    if (!isEditMode()) {
      dom.selectedGrid.appendChild(createAddSiteEl());
    }
  }

  return {
    applySettings,
    render
  };
}
