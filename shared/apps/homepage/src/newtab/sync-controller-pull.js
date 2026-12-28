import {
  getSyncSettings,
  loadSyncLastPullAt,
  saveSyncLastPullAt,
  saveSyncReady
} from './cloudflare-sync.js';
import { pullCloudflareState } from './sync-api.js';

// Background pulls while a tab stays visible; switching to the tab still pulls
// right away (spaced by VISIBLE_PULL_MIN_MS).
export const AUTO_RESTORE_INTERVAL_MS = 60 * 1000;
const VISIBLE_PULL_MIN_MS = 5 * 1000;

// A new tab skips its startup pull when any tab pulled this recently (and nothing is pending).
export const STARTUP_PULL_MIN_MS = 15 * 1000;

export function createPullOps(ctx) {
  const {
    applyRemoteState,
    dom,
    formatSyncStamp,
    getRevision,
    refreshSettingsControls,
    render,
    revisionText,
    saveData,
    setSyncStatus
  } = ctx;
  const state = ctx.state;

  function captureEpoch() {
    if (typeof ctx.captureSyncEpoch === 'function') return ctx.captureSyncEpoch();
    return { pendingEpoch: state.pendingEpoch, configEpoch: state.configEpoch || 0, configKey: '' };
  }

  function epochStale(cap) {
    return typeof ctx.isStaleSyncEpoch === 'function' ? ctx.isStaleSyncEpoch(cap) : false;
  }

  function isStorageReadFailed() {
    try {
      if (typeof ctx.getState === 'function' && ctx.getState()?.storageReadFailed) return true;
    } catch {
      /* ignore */
    }
    if (state.storageReadFailed) return true;
    try {
      if (typeof ctx.isStorageReadFailed === 'function' && ctx.isStorageReadFailed()) return true;
    } catch {
      /* ignore */
    }
    return false;
  }

  // Joining a bootstrap started under an older config must not leave
  // syncReady=false (or true) under the new config: re-check the identity
  // captured when that bootstrap started, and restart under the current
  // config if it changed while it ran.
  function joinBootstrap() {
    const joining = state.activeBootstrapPromise;
    const startCap = state.activeBootstrapEpoch || captureEpoch();
    return joining.then((isReady) => {
      if (state.disposed) return false;
      if (epochStale(startCap)) {
        state.syncReady = false;
        return bootstrapCloud({ force: true });
      }
      if (isReady && !state.syncReady) {
        state.syncReady = true;
        saveSyncReady(true);
      }
      return isReady;
    });
  }

  function hasUnpushed() {
    return typeof ctx.hasUnpushedChanges === 'function'
      ? ctx.hasUnpushedChanges()
      : Boolean(state.autoSyncTimer) || state.hasPendingLocalChanges;
  }

  // New edits landed while a pull was in flight: never overwrite them with
  // the remote snapshot — push them instead.
  async function flushAfterSkippedPull() {
    try {
      await ctx.flushPendingPush();
    } catch (err) {
      if (typeof ctx.isTransientSyncError === 'function' && ctx.isTransientSyncError(err)) {
        ctx.scheduleRetry?.();
      }
      throw err;
    }
  }

  async function restoreLatestFromB(_showStatus = false) {
    if (isStorageReadFailed()) return false;
    if (state.isPushing || state.isRestoring || state.disposed) return false;

    state.isRestoring = true;
    try {
      // Never let a remote snapshot overwrite edits that have not been pushed
      // yet — merge them into the cloud first.
      await ctx.flushPendingPush();

      const cap = captureEpoch();
      const config = getSyncSettings(dom);
      const remote = await pullCloudflareState(config.workerUrl, config.apiCode);

      if (epochStale(cap) || state.disposed) return false;
      if (cap.pendingEpoch !== state.pendingEpoch || hasUnpushed()) {
        await flushAfterSkippedPull();
        return false;
      }

      const remoteRevision = Number.isSafeInteger(remote?.revision) ? remote.revision : 0;
      const localRevision = Number.isSafeInteger(getRevision()) ? getRevision() : 0;

      if (remoteRevision <= localRevision) {
        saveSyncLastPullAt();
        if (state.autoRestoreErrorVisible) {
          state.autoRestoreErrorVisible = false;
          setSyncStatus('');
        }
        return false;
      }

      // Probe before the destructive apply: saveData returns false when
      // the initial storage read failed, so a blocked save must not apply
      // remote state in memory nor claim syncReady/pull-time success.
      if (saveData({ skipAutoSync: true }) === false) return false;

      applyRemoteState(remote);

      // A previous auto-restore error is now stale — clear it.
      if (state.autoRestoreErrorVisible) {
        state.autoRestoreErrorVisible = false;
        setSyncStatus('');
      }

      if (saveData({ skipAutoSync: true }) === false) {
        state.syncReady = false;
        saveSyncReady(false);
        return false;
      }
      state.syncReady = true;
      saveSyncReady(true);
      render();
      refreshSettingsControls();
      // Only record the pull time once the remote state applied cleanly.
      saveSyncLastPullAt();

      const msg = `B restored · ${revisionText(remoteRevision)} · ${formatSyncStamp()}`;
      setSyncStatus('✓ ' + msg, 'ok');
      return true;
    } finally {
      state.isRestoring = false;
    }
  }

  async function bootstrapCloud(options = {}) {
    if (isStorageReadFailed()) return false;
    // Join an in-flight bootstrap instead of returning a stale false.
    if (state.activeBootstrapPromise) return joinBootstrap();
    const force = options?.force === true;
    if (!force && state.syncReady) return state.syncReady;

    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) {
      return false;
    }
    if (options?.startup === true && state.syncReady && !hasUnpushed()) {
      const lastPullAt = await loadSyncLastPullAt();
      if (Date.now() - lastPullAt < STARTUP_PULL_MIN_MS) return true;
      // The await above may have joined a bootstrap started meanwhile.
      if (state.activeBootstrapPromise) return joinBootstrap();
    }

    // Probe via saveData: false means the initial storage read failed, so
    // neither the pre-pull flush nor applying remote state may proceed
    // with placeholder state.
    if (saveData({ skipAutoSync: true }) === false) return false;
    const startCap = captureEpoch();
    state.activeBootstrapEpoch = startCap;
    let run;
    run = (async () => {
      state.isBootstrapping = true;
      try {
        // Flush un-pushed local edits first so the revision comparison below
        // cannot clobber them with an older remote snapshot.
        await ctx.flushPendingPush();

        const cap = captureEpoch();
        const remote = await pullCloudflareState(config.workerUrl, config.apiCode);

        if (epochStale(cap) || state.disposed) return false;

        if (cap.pendingEpoch !== state.pendingEpoch || hasUnpushed()) {
          // Edits arrived during the pull: keep local state, push it, and
          // do not record a pull time for a snapshot we did not apply.
          state.syncReady = true;
          saveSyncReady(true);
          await flushAfterSkippedPull();
          return true;
        }

        const remoteRevision = Number.isSafeInteger(remote?.revision) ? remote.revision : 0;
        const localRevision = Number.isSafeInteger(getRevision()) ? getRevision() : 0;

        let saveBlocked = false;
        if (remoteRevision > 0 && remoteRevision > localRevision) {
          if (saveData({ skipAutoSync: true }) === false) return false;
          applyRemoteState(remote);
          saveBlocked = saveData({ skipAutoSync: true }) === false;
          if (saveBlocked) {
            state.syncReady = false;
            saveSyncReady(false);
            return false;
          }
          render();
          refreshSettingsControls();
          setSyncStatus(
            `✓ B restored · ${revisionText(remoteRevision)} · ${formatSyncStamp()}`,
            'ok'
          );
        } else if (saveData({ skipAutoSync: true }) === false) {
          // Even with nothing to apply, do not claim syncReady on a blocked save.
          return false;
        }
        // When the cloud is at or behind the local revision, keep the local one:
        // adopting a smaller remote revision (e.g. after a worker/bucket reset)
        // would let stale cloud data overwrite newer local state later.
        saveSyncLastPullAt();

        state.syncReady = true;
        saveSyncReady(true);
        return true;
      } catch (err) {
        const message = err?.message ?? String(err);
        if (message === 'Failed to fetch') {
          setSyncStatus('✗ Cloud check failed (network/worker offline)', 'err');
        } else {
          setSyncStatus('✗ Cloud check error: ' + message, 'err');
        }
        return false;
      } finally {
        state.isBootstrapping = false;
        if (state.activeBootstrapPromise === run) state.activeBootstrapPromise = null;
        if (state.activeBootstrapEpoch === startCap) state.activeBootstrapEpoch = null;
      }
    })();
    state.activeBootstrapPromise = run;
    return run;
  }

  function autoRestoreFailure(err) {
    const message = err?.message ?? String(err);
    if (
      err?.code === 'SYNC_TIMEOUT' ||
      err?.transientError ||
      message === 'Failed to fetch' ||
      message.toLowerCase().includes('network')
    ) {
      return; // Transient network/timeout issues stay silent.
    }
    state.autoRestoreErrorVisible = true;
    setSyncStatus('✗ Auto restore error: ' + message, 'err');
  }

  function maybeAutoRestore(minIntervalMs = VISIBLE_PULL_MIN_MS) {
    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) return;
    if (document.visibilityState === 'hidden') return;

    if (Date.now() - state.lastAutoRestoreAt < minIntervalMs) return;
    state.lastAutoRestoreAt = Date.now();

    restoreLatestFromB(false).catch(autoRestoreFailure);
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'visible') {
      maybeAutoRestore(VISIBLE_PULL_MIN_MS);
      return;
    }
    // Hidden: stop waiting for the debounce and flush pending edits now,
    // while the page can still finish the request. If it cannot (mobile may
    // freeze the page), the persisted pending flag retries on next open.
    ctx.flushPendingPush().catch(() => {});
  }

  function disposePullListeners() {
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    clearInterval(state.autoRestoreTimer);
    state.autoRestoreTimer = null;
  }

  function startAutoRestore() {
    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) return;

    document.removeEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('visibilitychange', onVisibilityChange);

    // A tab that stays visible never fires visibilitychange again, so keep a
    // light interval (one pull a minute) as a safety net for long-lived tabs;
    // hidden tabs do nothing here. The tick only uses the short visibility
    // throttle so a recent visibility pull cannot make it skip a minute.
    clearInterval(state.autoRestoreTimer);
    state.autoRestoreTimer = setInterval(() => {
      if (document.visibilityState === 'visible') maybeAutoRestore(VISIBLE_PULL_MIN_MS);
    }, AUTO_RESTORE_INTERVAL_MS);
  }

  return { bootstrapCloud, disposePullListeners, restoreLatestFromB, startAutoRestore };
}
