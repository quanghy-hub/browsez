import {
  getSyncSettings,
  loadSavedSyncCredentials,
  loadSavedSyncRevision,
  loadSavedSyncStatuses,
  loadSyncPending,
  loadSyncReady,
  saveSyncRevision,
  setSyncStatus as updateSyncStatus,
  setVerifyStatus as updateVerifyStatus
} from './cloudflare-sync.js';

import { createBindOps } from './sync-controller-bind.js';
import { createPullOps } from './sync-controller-pull.js';
import { createPushOps } from './sync-controller-push.js';
import { createRestoreOps } from './sync-controller-restore.js';

export { AUTO_RESTORE_INTERVAL_MS } from './sync-controller-pull.js';

export function createSyncController({
  applyImportedState,
  dom,
  getRevision,
  getState,
  persistCurrentProfile,
  refreshSettingsControls,
  render,
  replaceState,
  saveData,
  setRevision,
  switchProfile
}) {
  // Shared mutable sync state, passed to the sibling ops factories via ctx.
  const state = {
    autoSyncTimer: null,
    autoRestoreTimer: null,
    activePushPromise: null,
    retryTimer: null,
    retryAttempts: 0,
    activeBootstrapPromise: null,
    onlineListenerAttached: false,
    onlineHandler: null,
    onlineTarget: null,
    configEpoch: 0,
    disposed: false,
    isPushing: false,
    isRestoring: false,
    isBackupRestoring: false,
    isBootstrapping: false,
    syncReady: false,
    // Mirror of the persisted syncPending flag: set by saveData on every edit,
    // cleared only after a confirmed push. Covers edits whose debounced push
    // never ran (tab closed, mobile browser killed the frozen page...).
    hasPendingLocalChanges: false,
    // Bumped whenever a sync is scheduled (i.e. new local edits exist). Lets a
    // finishing push tell whether its snapshot already included every edit.
    pendingEpoch: 0,
    // Auto-restore pulls happen immediately when a tab becomes visible and on a
    // light interval while it stays visible; nothing runs while hidden or closed.
    lastAutoRestoreAt: 0,
    autoRestoreErrorVisible: false,
    armedRestore: null
  };

  function setSyncStatus(msg, type = '') {
    updateSyncStatus(dom, msg, type);
  }

  function setVerifyStatus(msg, type = '') {
    updateVerifyStatus(dom, msg, type);
  }

  function formatSyncStamp(date = new Date()) {
    return date.toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });
  }

  function revisionText(revision = getRevision()) {
    return Number.isSafeInteger(revision) ? `revision ${revision}` : 'revision -';
  }

  function applyRemoteState(imported) {
    applyImportedState(imported);
    if (Number.isSafeInteger(imported?.revision)) {
      setRevision(imported.revision);
      saveSyncRevision(imported.revision);
    }
  }

  function syncConfigKey() {
    try {
      const config = getSyncSettings(dom);
      // Blank/incomplete config has no identity: returning '' keeps epoch
      // captures from stamping a junk "\0\0<profile>" fingerprint that
      // dropStalePending would later treat as a config switch.
      if (!config.workerUrl || !config.apiCode) return '';
      let profileId = '';
      try {
        profileId = getState()?.profileId || '';
      } catch {
        profileId = '';
      }
      return `${config.workerUrl}\u0000${config.apiCode}\u0000${profileId}`;
    } catch {
      return '';
    }
  }

  function captureSyncEpoch() {
    return {
      configEpoch: state.configEpoch,
      configKey: syncConfigKey(),
      pendingEpoch: state.pendingEpoch
    };
  }

  function isStaleSyncEpoch(cap) {
    if (!cap) return false;
    if (cap.configEpoch !== state.configEpoch) return true;
    // A '' key means the config could not be read at capture time; only the
    // epoch bump (profile/config change handlers) invalidates then.
    if (cap.configKey && cap.configKey !== syncConfigKey()) return true;
    return false;
  }

  function describeSyncResult(updated) {
    if (updated?.syncMerged) return 'B synced with newer cloud data';
    if (updated?.syncConflict) return 'B was busy; merged cloud data, retrying push';
    return 'B synced';
  }

  const isStorageReadFailed = () => {
    try {
      return !!getState()?.storageReadFailed;
    } catch {
      return false;
    }
  };

  const ctx = {
    applyRemoteState,
    captureSyncEpoch,
    describeSyncResult,
    dom,
    formatSyncStamp,
    getRevision,
    getState,
    // Live storage-read probe for the push/pull/restore ops: getState now
    // surfaces store.storageReadFailed (index.js), so this mirrors it for
    // callers that only consult a ctx helper. Never cached on `state`.
    getStorageReadFailed: isStorageReadFailed,
    isStorageReadFailed,
    isStaleSyncEpoch,
    persistCurrentProfile,
    refreshSettingsControls,
    render,
    replaceState,
    revisionText,
    saveData,
    setRevision,
    setSyncStatus,
    setVerifyStatus,
    state,
    switchProfile
  };
  Object.assign(
    ctx,
    createPushOps(ctx),
    createPullOps(ctx),
    createRestoreOps(ctx),
    createBindOps(ctx)
  );

  function dispose() {
    state.disposed = true;
    clearTimeout(state.autoSyncTimer);
    state.autoSyncTimer = null;
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
    clearInterval(state.autoRestoreTimer);
    state.autoRestoreTimer = null;
    try {
      ctx.disposeBindListeners?.();
    } catch {
      /* best effort */
    }
    try {
      ctx.disposePullListeners?.();
    } catch {
      /* best effort */
    }
    try {
      ctx.disposePushListeners?.();
    } catch {
      /* best effort */
    }
    try {
      ctx.disarmRestore?.();
    } catch {
      /* best effort */
    }
  }

  return {
    bind: ctx.bind,
    dispose,
    loadSavedCredentials: () => loadSavedSyncCredentials(dom),
    loadSavedReady: async () => {
      state.syncReady = await loadSyncReady();
      return state.syncReady;
    },
    loadSavedPending: async () => {
      state.hasPendingLocalChanges = await loadSyncPending();
      return state.hasPendingLocalChanges;
    },
    loadSavedRevision: loadSavedSyncRevision,
    loadSavedStatuses: () => loadSavedSyncStatuses(dom),
    restoreFromBackup: ctx.restoreFromBackup,
    scheduleAutoSync: ctx.scheduleAutoSync,
    bootstrapCloud: ctx.bootstrapCloud,
    startAutoRestore: ctx.startAutoRestore
  };
}
