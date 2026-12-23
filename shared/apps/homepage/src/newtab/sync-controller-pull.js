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

  async function restoreLatestFromB(_showStatus = false) {
    if (state.isPushing || state.isRestoring) return false;

    state.isRestoring = true;
    try {
      // Never let a remote snapshot overwrite edits that have not been pushed
      // yet — merge them into the cloud first.
      await ctx.flushPendingPush();

      const config = getSyncSettings(dom);
      const remote = await pullCloudflareState(config.workerUrl, config.apiCode);

      // A previous auto-restore error is now stale — clear it.
      if (state.autoRestoreErrorVisible) {
        state.autoRestoreErrorVisible = false;
        setSyncStatus('');
      }

      const remoteRevision = Number.isSafeInteger(remote?.revision) ? remote.revision : 0;
      const localRevision = Number.isSafeInteger(getRevision()) ? getRevision() : 0;

      saveSyncLastPullAt();
      if (remoteRevision <= localRevision) return false;

      applyRemoteState(remote);
      state.syncReady = true;
      saveSyncReady(true);
      saveData({ skipAutoSync: true });
      render();
      refreshSettingsControls();

      const msg = `B restored · ${revisionText(remoteRevision)} · ${formatSyncStamp()}`;
      setSyncStatus('✓ ' + msg, 'ok');
      return true;
    } finally {
      state.isRestoring = false;
    }
  }

  async function bootstrapCloud(options = {}) {
    const force = options?.force === true;
    if ((!force && state.syncReady) || state.isBootstrapping) return state.syncReady;

    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) {
      return false;
    }
    if (options?.startup === true && state.syncReady && !ctx.hasUnpushedChanges()) {
      const lastPullAt = await loadSyncLastPullAt();
      if (Date.now() - lastPullAt < STARTUP_PULL_MIN_MS) return true;
    }

    state.isBootstrapping = true;
    try {
      // Flush un-pushed local edits first so the revision comparison below
      // cannot clobber them with an older remote snapshot.
      await ctx.flushPendingPush();

      const remote = await pullCloudflareState(config.workerUrl, config.apiCode);
      saveSyncLastPullAt();
      const remoteRevision = Number.isSafeInteger(remote?.revision) ? remote.revision : 0;
      const localRevision = Number.isSafeInteger(getRevision()) ? getRevision() : 0;

      if (remoteRevision > 0 && remoteRevision > localRevision) {
        applyRemoteState(remote);
        saveData({ skipAutoSync: true });
        render();
        refreshSettingsControls();
        setSyncStatus(
          `✓ B restored · ${revisionText(remoteRevision)} · ${formatSyncStamp()}`,
          'ok'
        );
      }
      // When the cloud is at or behind the local revision, keep the local one:
      // adopting a smaller remote revision (e.g. after a worker/bucket reset)
      // would let stale cloud data overwrite newer local state later.

      state.syncReady = true;
      saveSyncReady(true);
      return true;
    } catch (err) {
      if (err.message === 'Failed to fetch') {
        setSyncStatus('✗ Cloud check failed (network/worker offline)', 'err');
      } else {
        setSyncStatus('✗ Cloud check error: ' + err.message, 'err');
      }
      return false;
    } finally {
      state.isBootstrapping = false;
    }
  }

  function autoRestoreFailure(err) {
    if (
      err?.code === 'SYNC_TIMEOUT' ||
      err?.transientError ||
      err?.message === 'Failed to fetch' ||
      String(err?.message || '').toLowerCase().includes('network')
    ) {
      return; // Transient network/timeout issues stay silent.
    }
    state.autoRestoreErrorVisible = true;
    setSyncStatus('✗ Auto restore error: ' + err.message, 'err');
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

  return { bootstrapCloud, restoreLatestFromB, startAutoRestore };
}
