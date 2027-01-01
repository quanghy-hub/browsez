import { autoTitle, isHttpUrl } from '../shared/utils/link-utils.js';
import { createBackHistory } from './back-history.js';
import { getDomRefs } from './dom.js';
import { bindDragDrop } from './drag-drop.js';
import { bindEditModeActivation } from './edit-mode.js';
import { describeFocus, restoreFocus } from './focus-restore.js';
import { getSyncSettings } from './cloudflare-sync.js';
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
  // Hoisted so callbacks registered above their construction sites (render,
  // refresh, Back handlers) can never hit a temporal dead zone.
  let settingsController;
  let syncController;
  let modalController;
  let credentialsReady = Promise.resolve();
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
    setTimeout(task, 32);
  }

  const homeRenderer = createHomeRenderer({
    dom,
    getFaviconCache: () => store.faviconCache,
    getGroups: () => store.groups,
    getLinksForGroup: (groupName) => store.getLinksForGroup(groupName),
    getSelectedGroup: () => store.selectedGroup,
    getSettings: () => store.settings,
    getSyncConfig: () => getSyncSettings(dom),
    isEditMode: () => store.isEditMode,
    onAddCurrent: () => addCurrentPage(),
    onAddGroup: () => openAddGroupModal(),
    persistFaviconCache: (key) => store.persistFaviconCache(key),
    queueIdleTask,
    waitForSyncConfig: () => credentialsReady
  });

  function applySettings() {
    homeRenderer.applySettings();
  }

  /* ========== ANDROID SYSTEM BACK GESTURE / BUTTON ========== */
  const backHistory = createBackHistory({
    enabled: isAndroid(),
    onCloseModal: () => modalController.closeModal(),
    onCloseSettings: () => settingsController.close(),
    onExitEditMode: () => exitEditMode()
  });
  const pushBackEntry = (kind) => backHistory.push(kind);
  const popBackEntry = (kind) => backHistory.pop(kind);

  settingsController = createSettingsController({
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
  // quarter of the screen. Measured without toggling the class off and on
  // (that remove/read/add cycle forced a reflow on every toolbar show/hide):
  // the class adds exactly 25vh of trailing padding, so subtract it from the
  // measured height when present and only flip the class on a real change.
  function syncScrollEndSpace() {
    const hasOverflowClass = document.body.classList.contains('has-scroll-overflow');
    const trailingPadding = hasOverflowClass ? window.innerHeight * 0.25 : 0;
    const contentHeight = document.documentElement.scrollHeight - trailingPadding;
    const overflows = contentHeight > window.innerHeight + 1;
    if (overflows !== hasOverflowClass) {
      document.body.classList.toggle('has-scroll-overflow', overflows);
    }
  }

  let scrollSyncRafId = 0;
  function scheduleSyncScrollEndSpace() {
    if (scrollSyncRafId) return;
    scrollSyncRafId = requestAnimationFrame(() => {
      scrollSyncRafId = 0;
      syncScrollEndSpace();
    });
  }
  window.addEventListener('resize', scheduleSyncScrollEndSpace);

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

  modalController = createModalController({
    dom,
    deleteGroup: (groupName) => deleteGroupWithUndo(groupName),
    deleteLink: (linkId) => deleteLinkWithUndo(linkId),
    getDeletedGroupsMap: () => store.deletedGroupsMap,
    getGroups: () => store.groups,
    getGroupsCreatedMap: () => store.groupsCreatedMap,
    getLinks: () => store.links,
    getProfiles: () => store.profiles,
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
    stampGroupOrder: () => store.stampGroupOrder(),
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
      focusAfterRender(() => findLinkEl(removed._id));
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
        focusAfterRender(
          () => findPinnedHeaderEl(removed.name) || findGroupTabEl(removed.name)
        );
      }
    );
  }

  // Dataset-matching lookups instead of interpolated selectors: group names
  // and ids may contain quotes, which CSS.escape handling kept fragile.
  function findLinkEl(linkId) {
    return (
      Array.from(document.querySelectorAll('.link-item')).find(
        (el) => el.dataset?.id === linkId
      ) || null
    );
  }
  function findPinnedHeaderEl(groupName) {
    return (
      Array.from(document.querySelectorAll('.pinned-group-header')).find(
        (el) => el.dataset?.groupName === groupName
      ) || null
    );
  }
  function findGroupTabEl(groupName) {
    return (
      Array.from(document.querySelectorAll('#group-tabs .tab')).find(
        (el) => el.dataset?.groupName === groupName
      ) || null
    );
  }

  let focusRafId = 0;
  function focusAfterRender(findTarget) {
    if (focusRafId) cancelAnimationFrame(focusRafId);
    focusRafId = requestAnimationFrame(() => {
      focusRafId = 0;
      if (modalController.isOpen() || settingsController.isOpen()) return;
      const el = typeof findTarget === 'function' ? findTarget() : null;
      el?.focus();
    });
  }

  // Keyboard alternative to drag & drop and to the X badge (edit mode only):
  // Alt+Arrow keys move the focused link / group, Delete removes a link.
  function handleEditModeKeys(e) {
    if (!store.isEditMode || modalController.isOpen() || settingsController.isOpen()) return false;
    const active = /** @type {any} */ (document.activeElement);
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
        focusAfterRender(() => findLinkEl(linkId));
        return true;
      }
      return false;
    }

    const groupEl = active?.closest?.('#group-tabs .tab[data-group-name], .pinned-group-header');
    if (!groupEl) return false;
    const groupName = groupEl.dataset.groupName;
    if (
      (e.key === 'Enter' || e.key === ' ') &&
      groupEl.classList.contains('pinned-group-header')
    ) {
      openGroupEditor(groupName);
      return true;
    }
    if (e.altKey && delta && store.moveGroup(groupName, delta)) {
      focusAfterRender(() =>
        groupEl.classList.contains('pinned-group-header')
          ? findPinnedHeaderEl(groupName)
          : findGroupTabEl(groupName)
      );
      return true;
    }
    return false;
  }

  function bindGridInteractions() {
    document.addEventListener('click', (e) => {
      const target = /** @type {any} */ (e.target);
      const deleteBadge = target.closest('.link-edit-badge');
      if (deleteBadge && store.isEditMode) {
        e.preventDefault();
        e.stopPropagation();
        const link = deleteBadge.closest('.link-item');
        if (link) deleteLinkWithUndo(link.dataset.id);
        return;
      }

      const link = target.closest('.link-item');
      if (link && store.isEditMode) {
        e.preventDefault();
        openLinkEditor(link.dataset.id);
        return;
      }

      const tab = target.closest('#group-tabs .tab');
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
        // Switching the viewed tab is local; avoid pushing the whole state to the cloud.
        store.saveData({ skipAutoSync: true });
        render();
        return;
      }

      const pinnedHeader = target.closest('.pinned-group-header');
      if (pinnedHeader && store.isEditMode) {
        e.preventDefault();
        openGroupEditor(pinnedHeader.dataset.groupName);
        return;
      }
    });

    // Firefox keeps its native context menu on the new tab page.
    if (isFirefox()) return;
    document.addEventListener('contextmenu', (e) => {
      const target = /** @type {any} */ (e.target);
      const groupTarget = target.closest('.group-context-target');
      const linkTarget = target.closest('.link-item[data-id]');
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

  syncController = createSyncController({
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
      groupsCreatedMap: store.groupsCreatedMap,
      // Live flag backing the sync ops' isStorageReadFailed probes; omitted
      // before, which made every such gate silently false in production.
      storageReadFailed: store.storageReadFailed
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
    const activeEl = /** @type {any} */ (document.activeElement);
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
      !e.shiftKey &&
      !e.altKey &&
      (e.key === 'z' || e.key === 'Z') &&
      undoBar.hasPending()
    ) {
      e.preventDefault();
      undoBar.undo();
      return;
    }

    if (e.key === 'Escape' && !e.isComposing) {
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

    if (
      (e.key === 'e' || e.key === 'E') &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.isComposing
    ) {
      const isModalOpen = modalController.isOpen() || settingsController.isOpen();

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
  const dataPromise = store.loadData();
  // First paint waits for links and the local favicon cache (two local reads)
  // so cached icons paint on frame 0 without re-fetching every link; the five
  // sync storage reads still load in parallel and do not delay first paint.
  const faviconPromise = dataPromise.then(() =>
    store.loadFaviconCache().catch((err) => {
      console.error('Homepage favicon cache load failed', err);
    })
  );
  credentialsReady = syncController.loadSavedCredentials();
  const syncLoadsPromise = Promise.allSettled([
    syncController.loadSavedRevision(),
    syncController.loadSavedReady(),
    syncController.loadSavedPending(),
    credentialsReady,
    syncController.loadSavedStatuses()
  ]);
  faviconPromise
    .then(() => {
      render();
    })
    .catch(showStartupError)
    .finally(() => {
      requestAnimationFrame(() => {
        document.body.classList.remove('app-loading');
      });
    });
  syncLoadsPromise
    .then(([savedRevisionResult, ...syncResults]) => {
      syncResults
        .filter((result) => result.status === 'rejected')
        .forEach((result) => console.error('Homepage startup step failed', result.reason));
      if (savedRevisionResult.status === 'fulfilled') {
        store.syncRevision = savedRevisionResult.value;
      }
      syncController.bootstrapCloud({ force: true, startup: true }).catch((err) => {
        console.error('Homepage sync bootstrap failed', err);
        if (dom.syncStatus) {
          dom.syncStatus.textContent =
            'Sync unavailable. Your links are saved on this device.';
          dom.syncStatus.className = 'sync-status err';
        }
      });
      syncController.startAutoRestore();
      queueIdleTask(() => store.collectFaviconGarbage(), 5000);
    })
    .catch((err) => console.error('Homepage sync startup failed', err));
})();
