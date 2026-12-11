import { autoTitle, isHttpUrl } from '../shared/utils/link-utils.js';
import { getDomRefs } from './dom.js';
import { bindDragDrop } from './drag-drop.js';
import { bindEditModeActivation } from './edit-mode.js';
import { describeFocus, restoreFocus } from './focus-restore.js';
import { createHomeRenderer } from './home-renderer.js';
import { closeTopmostLayer } from './layers.js';
import { createModalController } from './modal-controller.js';
import { isAndroid, isFirefox } from './platform.js';
import { resolveRecentPage } from './recent-page.js';
import { createSettingsController } from './settings-controller.js';
import { createSyncController } from './sync-controller.js';
import { StateStore } from './state.js';
import { createUndoBar } from './undo-bar.js';

(() => {
  'use strict';

  /* ========== STATE STORE ========== */
  const store = new StateStore();

  /* ========== DOM REFS ========== */
  const dom = getDomRefs();
  const { editModeBtn, quickActionStatus, syncProfileSelect } = dom;
  const IS_TOUCH_DEVICE =
    window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;

  editModeBtn?.addEventListener('click', () => {
    if (store.isEditMode) {
      exitEditMode();
    } else {
      enterEditMode();
    }
  });

  /* ========== BIND STATE CALLBACKS ========== */
  store.onRender = render;
  store.onRefreshSettings = refreshSettingsControls;
  store.onScheduleSync = scheduleAutoSync;
  store.onSaveError = (message) => {
    setQuickActionStatus(
      `Could not save your changes (${message}). Free some browser storage, then try again.`,
      'err'
    );
  };

  function refreshSettingsControls() {
    settingsController?.refreshControls();
    syncProfileSelect.value = store.profileId;
  }

  function scheduleAutoSync() {
    syncController?.scheduleAutoSync();
  }

  function queueIdleTask(task, timeout = 250) {
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(task, { timeout });
      return;
    }
    window.setTimeout(task, 32);
  }

  const homeRenderer = createHomeRenderer({
    dom,
    getFaviconCache: () => store.faviconCache,
    getGroups: () => store.groups,
    getLinksForGroup: (groupName) => store.getLinksForGroup(groupName),
    getSelectedGroup: () => store.selectedGroup,
    getSettings: () => store.settings,
    isEditMode: () => store.isEditMode,
    onAddCurrent: () => addCurrentPage(),
    onAddGroup: () => openAddGroupModal(),
    persistFaviconCache: (key) => store.persistFaviconCache(key),
    queueIdleTask
  });

  function applySettings() {
    homeRenderer.applySettings();
  }

  /* ========== ANDROID SYSTEM BACK GESTURE / BUTTON ========== */
  // Each open overlay (modal, settings, edit mode) owns one history entry, so
  // the system Back gesture closes the newest overlay instead of leaving the
  // page. A programmatic close pops its entry with history.back(); the popstate
  // that pop causes is skipped so it cannot close anything else. Android only:
  // desktop browsers keep their normal Back behaviour.
  const USE_BACK_ENTRIES = isAndroid();
  const backEntries = { modal: false, settings: false, editMode: false };
  let skippedPopstates = 0;

  function pushBackEntry(kind) {
    if (!USE_BACK_ENTRIES || backEntries[kind]) return;
    try {
      history.pushState({ browsezView: kind }, '');
      backEntries[kind] = true;
    } catch (_) {
      // Not fatal: the overlay still works, Back just will not close it.
    }
  }

  function popBackEntry(kind) {
    if (!backEntries[kind]) return;
    backEntries[kind] = false;
    skippedPopstates += 1;
    history.back();
  }

  window.addEventListener('popstate', () => {
    if (skippedPopstates > 0) {
      skippedPopstates -= 1;
      return;
    }
    // A system Back press consumed the newest entry: close the newest overlay.
    if (backEntries.modal) {
      backEntries.modal = false;
      modalController.closeModal();
    } else if (backEntries.settings) {
      backEntries.settings = false;
      settingsController.close();
    } else if (backEntries.editMode) {
      backEntries.editMode = false;
      exitEditMode();
    }
  });

  const settingsController = createSettingsController({
    applySettings,
    clearFaviconCache: () => store.clearFaviconCache(),
    dom,
    getSettings: () => store.settings,
    loadSyncCredentials: () => syncController.loadSavedCredentials(),
    onClose: () => popBackEntry('settings'),
    render,
    saveData: () => store.saveData()
  });

  /* ========== RENDERING ========== */
  function render() {
    // The grids are rebuilt, not patched: remember the focused link / group and
    // focus its replacement afterwards instead of dropping focus to <body>.
    const focused = describeFocus(document.activeElement);
    homeRenderer.render();
    restoreFocus(focused);
    syncScrollEndSpace();
  }

  // A quarter screen of scroll room at the end, so the last row can rise a
  // quarter of the screen. Measured without the class first: only a page that
  // really overflows gets the extra padding, a short page never gets a bar.
  function syncScrollEndSpace() {
    document.body.classList.remove('has-scroll-overflow');
    const overflows = document.documentElement.scrollHeight > window.innerHeight + 1;
    document.body.classList.toggle('has-scroll-overflow', overflows);
  }

  window.addEventListener('resize', syncScrollEndSpace);

  function setQuickActionStatus(message, type = '') {
    if (!quickActionStatus) return;
    quickActionStatus.textContent = message;
    quickActionStatus.className = 'quick-action-status' + (type ? ` ${type}` : '');
  }

  function setEditMode(nextValue) {
    editModeBtn?.setAttribute('aria-pressed', String(nextValue));
    store.setEditMode(nextValue);
  }

  function enterEditMode() {
    if (store.isEditMode) return;
    pushBackEntry('editMode');
    setEditMode(true);
    render();
  }

  function exitEditMode() {
    if (!store.isEditMode) return;
    popBackEntry('editMode');
    setEditMode(false);
    render();
  }

  const modalController = createModalController({
    dom,
    deleteGroup: (groupName) => deleteGroupWithUndo(groupName),
    deleteLink: (linkId) => deleteLinkWithUndo(linkId),
    getGroups: () => store.groups,
    getLinks: () => store.links,
    getLinksForGroup: (groupName) => store.getLinksForGroup(groupName),
    getSelectedGroup: () => store.selectedGroup,
    normalizeGroupOrders: (...groupNames) => store.normalizeGroupOrders(...groupNames),
    onClose: () => popBackEntry('modal'),
    recordCreatedGroups: (...groupNames) => store.recordCreatedGroups(...groupNames),
    recordDeletedGroups: (...groupNames) => store.recordDeletedGroups(...groupNames),
    renameGroupInProfiles: (oldName, newName) => store.renameGroupInProfiles(oldName, newName),
    render,
    saveData: (options) => store.saveData(options),
    setSelectedGroup: (groupName) => store.setSelectedGroup(groupName),
    togglePinGroup: (groupName) => store.togglePinGroup(groupName)
  });

  dom.settingsBtn?.addEventListener('click', () => pushBackEntry('settings'));

  function openLinkEditor(linkId) {
    if (!linkId) return;
    const link = store.links.find((item) => item._id === linkId);
    if (!link) return;
    pushBackEntry('modal');
    modalController.openModal('edit-link', link);
  }

  function openGroupEditor(groupName) {
    if (!groupName) return;
    pushBackEntry('modal');
    modalController.openModal('edit-group', groupName);
  }

  function openAddGroupModal() {
    enterEditMode();
    pushBackEntry('modal');
    modalController.openModal('add-group');
  }

  function openAddLinkModal(url, title, group) {
    pushBackEntry('modal');
    modalController.fillAddLinkModal(url, title, group);
  }

  const undoBar = createUndoBar();

  function deleteLinkWithUndo(linkId) {
    const removed = store.deleteLink(linkId);
    if (!removed) return;
    undoBar.show(`Deleted “${removed.title || removed.url}”`, () => {
      store.restoreLink(removed);
      // The undo button is gone with the bar: put focus back on the restored link.
      focusAfterRender(`.link-item[data-id="${CSS.escape(removed._id)}"]`);
    });
  }

  function deleteGroupWithUndo(groupName) {
    const removed = store.deleteGroup(groupName);
    if (!removed) return;
    const count = removed.links.length;
    undoBar.show(
      `Deleted group “${removed.name}”${count ? ` and ${count} link${count === 1 ? '' : 's'}` : ''}`,
      () => {
        store.restoreGroup(removed);
        const name = CSS.escape(removed.name);
        focusAfterRender(
          `.pinned-group-header[data-group-name="${name}"], #group-tabs .tab[data-group-name="${name}"]`
        );
      }
    );
  }

  function focusAfterRender(selector) {
    requestAnimationFrame(() => document.querySelector(selector)?.focus());
  }

  // Keyboard alternative to drag & drop and to the X badge (edit mode only):
  // Alt+Arrow keys move the focused link / group, Delete removes a link.
  function handleEditModeKeys(e) {
    if (!store.isEditMode || modalController.isOpen() || settingsController.isOpen()) return false;
    const active = document.activeElement;
    const delta =
      e.key === 'ArrowLeft' || e.key === 'ArrowUp'
        ? -1
        : e.key === 'ArrowRight' || e.key === 'ArrowDown'
          ? 1
          : 0;

    const linkEl = active?.closest?.('.link-item');
    if (linkEl) {
      const linkId = linkEl.dataset.id;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        deleteLinkWithUndo(linkId);
        return true;
      }
      if (e.altKey && delta && store.moveLink(linkId, delta)) {
        focusAfterRender(`.link-item[data-id="${CSS.escape(linkId)}"]`);
        return true;
      }
      return false;
    }

    const groupEl = active?.closest?.('#group-tabs .tab[data-group-name], .pinned-group-header');
    if (!groupEl) return false;
    const groupName = groupEl.dataset.groupName;
    if (e.key === 'Enter' && groupEl.classList.contains('pinned-group-header')) {
      openGroupEditor(groupName);
      return true;
    }
    if (e.altKey && delta && store.moveGroup(groupName, delta)) {
      const selector = groupEl.classList.contains('pinned-group-header')
        ? `.pinned-group-header[data-group-name="${CSS.escape(groupName)}"]`
        : `#group-tabs .tab[data-group-name="${CSS.escape(groupName)}"]`;
      focusAfterRender(selector);
      return true;
    }
    return false;
  }

  function bindGridInteractions() {
    document.addEventListener('click', (e) => {
      const deleteBadge = e.target.closest('.link-edit-badge');
      if (deleteBadge && store.isEditMode) {
        e.preventDefault();
        e.stopPropagation();
        const link = deleteBadge.closest('.link-item');
        if (link) deleteLinkWithUndo(link.dataset.id);
        return;
      }

      const link = e.target.closest('.link-item');
      if (link && store.isEditMode) {
        e.preventDefault();
        openLinkEditor(link.dataset.id);
        return;
      }

      const tab = e.target.closest('#group-tabs .tab');
      if (tab) {
        if (tab.dataset.action === 'add-group') {
          e.preventDefault();
          openAddGroupModal();
          return;
        }

        const groupName = tab.dataset.groupName;
        if (!groupName) return;

        if (store.isEditMode && groupName === store.selectedGroup) {
          e.preventDefault();
          openGroupEditor(groupName);
          return;
        }

        e.preventDefault();
        store.setSelectedGroup(groupName);
        store.saveData();
        render();
        return;
      }

      const pinnedHeader = e.target.closest('.pinned-group-header');
      if (pinnedHeader && store.isEditMode) {
        e.preventDefault();
        openGroupEditor(pinnedHeader.dataset.groupName);
        return;
      }
    });

    // Firefox keeps its native context menu on the new tab page.
    if (isFirefox()) return;
    document.addEventListener('contextmenu', (e) => {
      const groupTarget = e.target.closest('.group-context-target');
      const linkTarget = e.target.closest('.link-item[data-id]');
      if (!groupTarget && !linkTarget) return;

      e.preventDefault();
      if (!store.isEditMode) {
        enterEditMode();
      }

      if (linkTarget) {
        openLinkEditor(linkTarget.dataset.id);
      } else if (groupTarget) {
        openGroupEditor(groupTarget.dataset.groupName || store.selectedGroup);
      }
    });
  }

  async function addCurrentPage() {
    const recent = await resolveRecentPage();
    if (!recent || !isHttpUrl(recent.url)) {
      setQuickActionStatus(
        'No recent page to add. Please open a website first, then return.',
        'err'
      );
      openAddLinkModal('', '', store.selectedGroup);
      return;
    }

    setQuickActionStatus(`Retrieved: ${recent.title || recent.url}`, 'ok');
    openAddLinkModal(recent.url, recent.title || autoTitle(recent.url), store.selectedGroup);
  }

  const syncController = createSyncController({
    applyImportedState: (imported) => store.applyImportedState(imported),
    dom,
    getRevision: () => store.syncRevision,
    getState: () => ({
      links: store.links,
      groups: store.groups,
      settings: store.settings,
      profileId: store.profileId,
      deletedMap: store.deletedMap,
      deletedGroupsMap: store.deletedGroupsMap,
      groupsCreatedMap: store.groupsCreatedMap
    }),
    persistCurrentProfile: () => store.persistCurrentProfile(),
    refreshSettingsControls,
    render,
    replaceState: (snapshot, cloud) => store.replaceWithSnapshot(snapshot, cloud),
    saveData: (options) => store.saveData(options),
    setRevision: (revision) => {
      store.syncRevision = revision;
    },
    switchProfile: (nextProfileId) => store.switchProfile(nextProfileId)
  });

  /* ========== KEYBOARD ========== */
  document.addEventListener('keydown', (e) => {
    const activeEl = document.activeElement;
    const isInput =
      activeEl &&
      (activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.tagName === 'SELECT' ||
        activeEl.isContentEditable);

    if (!isInput && handleEditModeKeys(e)) {
      e.preventDefault();
      return;
    }

    if (
      !isInput &&
      (e.metaKey || e.ctrlKey) &&
      (e.key === 'z' || e.key === 'Z') &&
      undoBar.hasPending()
    ) {
      e.preventDefault();
      undoBar.undo();
      return;
    }

    if (e.key === 'Escape') {
      // One Escape closes one layer: the modal, else Settings, else edit mode.
      closeTopmostLayer({
        isModalOpen: () => modalController.isOpen(),
        isSettingsOpen: () => settingsController.isOpen(),
        isEditMode: () => store.isEditMode,
        closeModal: () => modalController.closeModal(),
        closeSettings: () => settingsController.close(),
        exitEditMode
      });
      return;
    }

    if (e.key === 'e' || e.key === 'E') {
      const isModalOpen =
        !dom.modalOverlay.classList.contains('hidden') ||
        !dom.settingsOverlay.classList.contains('hidden');

      if (!isInput && !isModalOpen) {
        e.preventDefault();
        if (store.isEditMode) {
          exitEditMode();
        } else {
          enterEditMode();
        }
      }
    }
  });

  /* ========== AUTO-REFRESH ON EXTERNAL CHANGES ========== */
  // Another tab's write: apply it (own writes are recognised by writer id, so
  // no change from another tab is ever dropped while this tab is saving).
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (store.applyExternalChanges(changes)) render();
  });

  window.addEventListener('pagehide', () => store.flushFaviconWrites());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') store.flushFaviconWrites();
  });

  function showStartupError(err) {
    console.error('Homepage failed to load saved data', err);
    quickActionStatus?.setAttribute('role', 'alert');
    setQuickActionStatus('Could not load your saved links.', 'err');
    const actions = quickActionStatus?.parentNode;
    if (actions && !actions.querySelector('.startup-retry-btn')) {
      const retryButton = document.createElement('button');
      retryButton.type = 'button';
      retryButton.className = 'startup-retry-btn';
      retryButton.textContent = 'Retry';
      retryButton.addEventListener('click', () => location.reload());
      actions.appendChild(retryButton);
    }
  }

  /* ========== INIT ========== */
  syncController.bind();
  bindGridInteractions();
  bindDragDrop({
    getLinks: () => store.links,
    getLinksForGroup: (groupName) => store.getLinksForGroup(groupName),
    isEditMode: () => store.isEditMode,
    normalizeGroupOrders: (...groupNames) => store.normalizeGroupOrders(...groupNames),
    render,
    reorderLink: (draggedId, targetId, targetGroup) =>
      store.reorderLink(draggedId, targetId, targetGroup),
    reorderGroup: (draggedName, targetName) => store.reorderGroup(draggedName, targetName),
    reorderPinnedGroup: (draggedName, targetName) =>
      store.reorderPinnedGroup(draggedName, targetName),
    saveData: (options) => store.saveData(options)
  });
  bindEditModeActivation({
    enterEditMode,
    exitEditMode,
    isEditMode: () => store.isEditMode,
    isTouchDevice: IS_TOUCH_DEVICE
  });
  setEditMode(false);
  Promise.all([
    // Favicon entries are looked up per link, so links load first.
    store.loadData().then(() => store.loadFaviconCache()),
    syncController.loadSavedRevision(),
    syncController.loadSavedReady(),
    syncController.loadSavedPending(),
    syncController.loadSavedCredentials(),
    syncController.loadSavedStatuses()
  ])
    .then(([, savedRevision]) => {
      store.syncRevision = savedRevision;
      render();
      syncController.bootstrapCloud({ force: true, startup: true }).catch(() => {});
      syncController.startAutoRestore();
      queueIdleTask(() => store.collectFaviconGarbage(), 5000);
    })
    .catch(showStartupError)
    .finally(() => {
      requestAnimationFrame(() => {
        document.body.classList.remove('app-loading');
      });
    });
})();
