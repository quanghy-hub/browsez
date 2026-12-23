import { getSyncSettings, saveSyncPending, saveSyncReady } from './cloudflare-sync.js';
import { pushCloudflareBackup, pushCloudflareState } from './sync-api.js';

export const CONFLICT_RETRY_MS = 3 * 1000;
const MAX_RETRY_BACKOFF_MS = 5 * 60 * 1000;

function isTransientSyncError(err) {
  if (!err) return false;
  if (err.code === 'SYNC_TIMEOUT' || err.transientError) return true;
  const msg = String(err.message || '');
  return msg === 'Failed to fetch' || msg.toLowerCase().includes('network');
}

export function createPushOps(ctx) {
  const {
    applyRemoteState,
    describeSyncResult,
    dom,
    formatSyncStamp,
    getRevision,
    getState,
    persistCurrentProfile,
    refreshSettingsControls,
    revisionText,
    saveData,
    setSyncStatus
  } = ctx;
  const state = ctx.state;

  async function pushToCloudflare(showStatus = true) {
    if (state.activePushPromise) {
      return state.activePushPromise;
    }
    persistCurrentProfile();
    if (showStatus) setSyncStatus('Pushing to B...');

    state.isPushing = true;
    const pushedEpoch = state.pendingEpoch;
    const run = (async () => {
      let updated;
      try {
        const config = getSyncSettings(dom);
        updated = await pushCloudflareState(
          config.workerUrl,
          config.apiCode,
          getState(),
          getRevision()
        );
        applyRemoteState(updated);
        state.syncReady = true;
        saveSyncReady(true);
        state.retryAttempts = 0;
        clearTimeout(state.retryTimer);
        state.retryTimer = null;
        if (updated?.syncConflict) {
          state.hasPendingLocalChanges = true;
          saveSyncPending(true);
        } else if (state.pendingEpoch === pushedEpoch) {
          state.hasPendingLocalChanges = false;
          saveSyncPending(false);
        }
        saveData({ skipAutoSync: true });
        refreshSettingsControls();
      } finally {
        state.isPushing = false;
        state.activePushPromise = null;
      }

      if (updated?.syncConflict) scheduleAutoSync(CONFLICT_RETRY_MS);

      if (showStatus) {
        setSyncStatus(
          `✓ ${describeSyncResult(updated)} · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
          'ok'
        );
      }
      return updated;
    })();
    state.activePushPromise = run;
    return run;
  }

  async function pushBackupA() {
    setSyncStatus('Syncing A...');
    // Backup A copies the cloud state, so un-pushed local edits go up first.
    await flushPendingPush();
    const config = getSyncSettings(dom);
    const backup = await pushCloudflareBackup(config.workerUrl, config.apiCode, 'a');
    setSyncStatus(`✓ A synced · ${revisionText(backup?.revision)} · ${formatSyncStamp()}`, 'ok');
    return backup;
  }

  function hasUnpushedChanges() {
    return Boolean(state.autoSyncTimer) || state.hasPendingLocalChanges;
  }

  // Pushes local edits immediately instead of waiting out the debounce. Used
  // when the tab hides/unloads and before any pull applies remote state, so
  // un-pushed edits are never lost or overwritten by an older cloud copy.
  async function flushPendingPush() {
    if (state.activePushPromise) {
      await state.activePushPromise;
      return true;
    }
    if (!hasUnpushedChanges()) return false;
    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) return false;

    clearTimeout(state.autoSyncTimer);
    state.autoSyncTimer = null;
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
    await pushToCloudflare(false);
    return true;
  }

  function scheduleRetry() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (state.retryTimer) return;
    const attempt = (state.retryAttempts || 0) + 1;
    state.retryAttempts = attempt;
    const delay = Math.min(MAX_RETRY_BACKOFF_MS, 15000 * 2 ** (attempt - 1));
    state.retryTimer = setTimeout(() => {
      state.retryTimer = null;
      if (state.hasPendingLocalChanges) scheduleAutoSync();
    }, delay);
  }

  function scheduleAutoSync(delayOverrideMs) {
    state.pendingEpoch += 1; // New (or not-yet-confirmed) local edits exist.
    state.hasPendingLocalChanges = true;
    clearTimeout(state.autoSyncTimer);
    state.autoSyncTimer = null;
    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) {
      return;
    }
    if (!state.syncReady) {
      if (!state.activeBootstrapPromise) {
        state.activeBootstrapPromise = ctx
          .bootstrapCloud()
          .then((isReady) => {
            if (isReady) scheduleAutoSync();
          })
          .catch((err) => {
            setSyncStatus('✗ Cloud check error: ' + err.message, 'err');
          })
          .finally(() => {
            state.activeBootstrapPromise = null;
          });
      }
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      // Hidden tabs do not spin timers; visibilitychange -> visible flushes pending edits.
      return;
    }
    const delayMs = Number.isFinite(delayOverrideMs)
      ? delayOverrideMs
      : Math.max(1, config.delaySeconds || 5) * 1000;

    state.autoSyncTimer = setTimeout(async () => {
      state.autoSyncTimer = null;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      try {
        const updated = await pushToCloudflare(false);
        setSyncStatus(
          `✓ ${describeSyncResult(updated)} · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
          'ok'
        );
      } catch (err) {
        setSyncStatus('✗ Auto sync error: ' + err.message, 'err');
        if (isTransientSyncError(err)) {
          scheduleRetry();
        }
      }
    }, delayMs);
  }

  return { flushPendingPush, hasUnpushedChanges, pushBackupA, pushToCloudflare, scheduleAutoSync };
}
