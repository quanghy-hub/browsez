import { getSyncSettings, saveSyncPending, saveSyncReady } from './cloudflare-sync.js';
import { pushCloudflareState } from './sync-api.js';

export const CONFLICT_RETRY_MS = 3 * 1000;
const MAX_RETRY_BACKOFF_MS = 5 * 60 * 1000;
const MAX_FLUSH_PASSES = 3;

export function isTransientSyncError(err) {
  if (!err) return false;
  if (err.code === 'SYNC_TIMEOUT' || err.transientError) return true;
  const msg = String(err?.message || err || '');
  return msg === 'Failed to fetch' || msg.toLowerCase().includes('network');
}

function captureEpoch(ctx, state) {
  if (typeof ctx.captureSyncEpoch === 'function') return ctx.captureSyncEpoch();
  return { pendingEpoch: state.pendingEpoch, configEpoch: state.configEpoch || 0, configKey: '' };
}

function isStale(ctx, cap) {
  return typeof ctx.isStaleSyncEpoch === 'function' ? ctx.isStaleSyncEpoch(cap) : false;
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

  function attachOnlineListener() {
    if (state.onlineListenerAttached) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const handler = () => {
      state.onlineListenerAttached = false;
      state.onlineHandler = null;
      state.onlineTarget = null;
      if (state.disposed) return;
      if (state.hasPendingLocalChanges) scheduleAutoSync();
    };
    state.onlineHandler = handler;
    state.onlineTarget = window;
    try {
      window.addEventListener('online', handler, { once: true });
    } catch {
      window.addEventListener('online', handler);
    }
    state.onlineListenerAttached = true;
  }

  function disposePushListeners() {
    const target = state.onlineTarget;
    if (target && state.onlineHandler && typeof target.removeEventListener === 'function') {
      try {
        target.removeEventListener('online', state.onlineHandler);
      } catch {
        /* best effort */
      }
    }
    state.onlineListenerAttached = false;
    state.onlineHandler = null;
    state.onlineTarget = null;
  }

  async function pushToCloudflare(showStatus = true) {
    if (state.activePushPromise) {
      return state.activePushPromise;
    }
    // A backup restore owns the cloud write right now; never race it.
    // (Auto-restore pulls also set isRestoring, but they flush via this
    // push themselves, so only the backup-restore flag blocks here.)
    if (state.isBackupRestoring) return null;
    if (state.disposed) return null;
    persistCurrentProfile();
    if (showStatus) setSyncStatus('Pushing to B...');

    state.isPushing = true;
    const opEpoch = captureEpoch(ctx, state);
    const pushedEpoch = state.pendingEpoch;
    let run;
    run = (async () => {
      let updated;
      try {
        const config = getSyncSettings(dom);
        updated = await pushCloudflareState(
          config.workerUrl,
          config.apiCode,
          getState(),
          getRevision()
        );
        if (isStale(ctx, opEpoch) || state.disposed) {
          return updated;
        }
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
      } catch (err) {
        if (isTransientSyncError(err)) scheduleRetry();
        throw err;
      } finally {
        state.isPushing = false;
        if (state.activePushPromise === run) state.activePushPromise = null;
      }

      if (isStale(ctx, opEpoch) || state.disposed) return updated;

      if (updated?.syncConflict) {
        scheduleAutoSync(CONFLICT_RETRY_MS);
      } else if (state.pendingEpoch !== pushedEpoch) {
        // Edits landed while this push was in flight; never strand them.
        scheduleAutoSync();
      }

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
    // Backup A is written server-side (hourly cron / state writes); the
    // worker intentionally rejects PUT /backup/a with 405. So "sync now"
    // only needs to push the current local state to the cloud.
    const opEpoch = captureEpoch(ctx, state);
    setSyncStatus('Syncing cloud state… Backup A is managed daily on the server.');
    await flushPendingPush();
    const updated = await pushToCloudflare(true);
    if (isStale(ctx, opEpoch)) return updated;
    setSyncStatus(
      `✓ Cloud state synced · ${revisionText(updated?.revision)} · Backup A is managed daily on the server · ${formatSyncStamp()}`,
      'ok'
    );
    return updated;
  }

  function hasUnpushedChanges() {
    return Boolean(state.autoSyncTimer) || state.hasPendingLocalChanges;
  }

  // Pushes local edits immediately instead of waiting out the debounce. Used
  // when the tab hides/unloads and before any pull applies remote state, so
  // un-pushed edits are never lost or overwritten by an older cloud copy.
  // Loops (bounded) so edits made during an in-flight push are flushed too.
  async function flushPendingPush() {
    if (state.isBackupRestoring) return false;
    let didPush = false;
    for (let pass = 0; pass < MAX_FLUSH_PASSES; pass++) {
      if (state.activePushPromise) {
        const epochAtAwait = state.pendingEpoch;
        let awaited;
        try {
          awaited = await state.activePushPromise;
        } catch (err) {
          if (isTransientSyncError(err)) scheduleRetry();
          throw err;
        }
        didPush = true;
        if (awaited?.syncConflict) break; // backoff retry already scheduled
        if (state.pendingEpoch === epochAtAwait && !hasUnpushedChanges()) break;
        if (!hasUnpushedChanges()) break;
        // Epoch advanced or changes remain: fall through and push again.
      }
      if (!hasUnpushedChanges()) break;
      const config = getSyncSettings(dom);
      if (!config.workerUrl || !config.apiCode) break;

      clearTimeout(state.autoSyncTimer);
      state.autoSyncTimer = null;
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
      const epochBeforePush = state.pendingEpoch;
      let updated;
      try {
        updated = await pushToCloudflare(false);
      } catch (err) {
        if (isTransientSyncError(err)) scheduleRetry();
        throw err;
      }
      didPush = true;
      if (updated?.syncConflict) break; // retry scheduled with backoff
      if (state.pendingEpoch === epochBeforePush && !hasUnpushedChanges()) break;
      if (!hasUnpushedChanges()) break;
      // pendingEpoch advanced (new edit mid-push, or the completion
      // reschedule): loop and flush those edits before any pull can run.
    }
    return didPush;
  }

  function scheduleRetry() {
    if (state.disposed) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      attachOnlineListener();
      return;
    }
    if (state.retryTimer) return;
    const attempt = (state.retryAttempts || 0) + 1;
    state.retryAttempts = attempt;
    const delay = Math.min(MAX_RETRY_BACKOFF_MS, 15000 * 2 ** (attempt - 1));
    state.retryTimer = setTimeout(() => {
      state.retryTimer = null;
      if (state.disposed) return;
      if (state.hasPendingLocalChanges) scheduleAutoSync();
    }, delay);
  }

  function scheduleAutoSync(delayOverrideMs) {
    if (state.disposed) return;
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
        ctx
          .bootstrapCloud()
          .then((isReady) => {
            if (isReady) scheduleAutoSync();
          })
          .catch((err) => {
            setSyncStatus('✗ Cloud check error: ' + (err?.message ?? String(err)), 'err');
            if (isTransientSyncError(err)) scheduleRetry();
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
      if (state.disposed) return;
      if (state.isRestoring) {
        // Restore owns the cloud write; defer instead of racing it. Edits
        // stay pending and the timer is re-armed.
        scheduleAutoSync(delayOverrideMs);
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      try {
        const updated = await pushToCloudflare(false);
        if (!updated || state.disposed) return;
        setSyncStatus(
          `✓ ${describeSyncResult(updated)} · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
          'ok'
        );
      } catch (err) {
        setSyncStatus('✗ Auto sync error: ' + (err?.message ?? String(err)), 'err');
        if (isTransientSyncError(err)) {
          scheduleRetry();
        }
      }
    }, delayMs);
  }

  return {
    disposePushListeners,
    flushPendingPush,
    hasUnpushedChanges,
    isTransientSyncError,
    pushBackupA,
    pushToCloudflare,
    scheduleAutoSync,
    scheduleRetry
  };
}
