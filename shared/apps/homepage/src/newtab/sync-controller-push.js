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

  function isStorageReadFailed() {
    try {
      if (getState()?.storageReadFailed) return true;
    } catch {
      /* ignore */
    }
    if (state.storageReadFailed) return true;
    try {
      if (typeof ctx.isStorageReadFailed === 'function' && ctx.isStorageReadFailed()) return true;
      if (typeof ctx.getStorageReadFailed === 'function' && ctx.getStorageReadFailed()) return true;
    } catch {
      /* ignore */
    }
    return false;
  }

  function currentConfigKey() {
    // Never fingerprint a blank/incomplete config: the "\0\0<profile>" junk
    // key stamped from a pre-configuration (or mid-typing) DOM read made
    // dropStalePending later discard legitimate pending edits as "stale"
    // once sync was configured. Incomplete config => '' (no stamp/drop);
    // callers keep the last good key instead.
    try {
      const config = getSyncSettings(dom);
      if (!config.workerUrl || !config.apiCode) return '';
      try {
        const cap = typeof ctx.captureSyncEpoch === 'function' ? ctx.captureSyncEpoch() : null;
        if (cap?.configKey) return cap.configKey;
      } catch {
        /* fall through to the DOM read below */
      }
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

  // Pending edits are tied to the config fingerprint they were created
  // under. When that identity no longer matches the current config, the
  // pending snapshot must never be pushed to the new Worker/API code:
  // drop it (and its timers) instead of leaking it cross-account. Edits
  // made after the switch carry the new fingerprint and are kept.
  // Residual limit: the fingerprint is in-memory; a persisted pending
  // flag reloaded in a new session has no fingerprint and is treated as
  // belonging to the then-current config.
  function dropStalePending(pushedEpoch = undefined, opEpoch = null) {
    const current = currentConfigKey();
    if (!current) return false;
    const pendingKey = state.pendingConfigKey || '';
    let stale = !!pendingKey && pendingKey !== current;
    if (!stale && opEpoch?.configKey && opEpoch.configKey !== current) {
      stale = pushedEpoch === undefined || state.pendingEpoch === pushedEpoch;
    }
    if (!stale) return false;
    state.hasPendingLocalChanges = false;
    state.pendingConfigKey = current;
    clearTimeout(state.autoSyncTimer);
    state.autoSyncTimer = null;
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
    state.syncReady = false;
    saveSyncReady(false);
    saveSyncPending(false);
    return true;
  }

  function attachOnlineListener() {
    if (state.onlineListenerAttached) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const handler = () => {
      state.onlineListenerAttached = false;
      state.onlineHandler = null;
      state.onlineTarget = null;
      if (state.disposed) return;
      if (state.hasPendingLocalChanges) scheduleAutoSync(undefined, { reschedule: true });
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
    if (isStorageReadFailed()) {
      if (showStatus) {
        setSyncStatus(
          '✗ Push blocked: local storage read failed — reload the tab before syncing.',
          'err'
        );
      }
      return null;
    }
    if (dropStalePending()) return null;
    // Probe via saveData: the store returns false when its initial read
    // failed, even where getState() does not surface that flag.
    if (saveData({ skipAutoSync: true }) === false) {
      if (showStatus) {
        setSyncStatus(
          '✗ Push blocked: local storage read failed — reload the tab before syncing.',
          'err'
        );
      }
      return null;
    }
    persistCurrentProfile();
    if (showStatus) setSyncStatus('Pushing to B...');

    state.isPushing = true;
    const opEpoch = captureEpoch(ctx, state);
    if (state.hasPendingLocalChanges) {
      state.pendingConfigKey =
        opEpoch.configKey || currentConfigKey() || state.pendingConfigKey || '';
    }
    const pushedEpoch = state.pendingEpoch;
    let run;
    run = (async () => {
      let updated;
      let saveBlocked = false;
      try {
        const config = getSyncSettings(dom);
        updated = await pushCloudflareState(
          config.workerUrl,
          config.apiCode,
          getState(),
          getRevision()
        );
        if (isStale(ctx, opEpoch) || state.disposed) {
          dropStalePending(pushedEpoch, opEpoch);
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
          state.pendingConfigKey = '';
          saveSyncPending(false);
        }
        if (saveData({ skipAutoSync: true }) === false) saveBlocked = true;
        if (saveBlocked) {
          state.hasPendingLocalChanges = true;
          state.syncReady = false;
          saveSyncReady(false);
          saveSyncPending(true);
        }
        refreshSettingsControls();
      } catch (err) {
        if (isStale(ctx, opEpoch) || state.disposed) {
          dropStalePending(pushedEpoch, opEpoch);
          return null;
        }
        if (isTransientSyncError(err)) scheduleRetry();
        throw err;
      } finally {
        state.isPushing = false;
        if (state.activePushPromise === run) state.activePushPromise = null;
      }

      if (isStale(ctx, opEpoch) || state.disposed) {
        dropStalePending(pushedEpoch, opEpoch);
        return updated;
      }

      if (updated?.syncConflict) {
        scheduleAutoSync(CONFLICT_RETRY_MS, { reschedule: true });
      } else if (state.pendingEpoch !== pushedEpoch) {
        // Edits landed while this push was in flight (their own
        // scheduleAutoSync already bumped the epoch); never strand them,
        // but do not bump again for this pure reschedule.
        scheduleAutoSync(undefined, { reschedule: true });
      }

      if (showStatus) {
        if (saveBlocked) {
          setSyncStatus(
            '✗ Synced state could not be saved locally (storage read/write failed).',
            'err'
          );
        } else if (updated?.syncConflict) {
          setSyncStatus(
            `${describeSyncResult(updated)} · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
            'err'
          );
        } else if (updated) {
          setSyncStatus(
            `✓ ${describeSyncResult(updated)} · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
            'ok'
          );
        }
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
    if (isStorageReadFailed()) {
      setSyncStatus(
        '✗ Sync blocked: local storage read failed — reload the tab before syncing.',
        'err'
      );
      return null;
    }
    setSyncStatus('Syncing cloud state… Backup A is managed daily on the server.');
    await flushPendingPush();
    const updated = await pushToCloudflare(true);
    if (isStale(ctx, opEpoch) || state.disposed) return updated;
    if (!updated) {
      setSyncStatus(
        '✗ Sync did not complete — nothing was pushed. Check sync settings and try again.',
        'err'
      );
      return updated;
    }
    if (updated.syncConflict) {
      setSyncStatus(
        `✗ Cloud was busy (conflict) — merged data will sync, retrying push · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
        'err'
      );
      return updated;
    }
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
    // Consult the live probe (getState now surfaces storageReadFailed, and
    // saveData is the synchronous false-when-blocked check) so a blocked
    // flush reports didPush=false instead of counting a null push.
    if (isStorageReadFailed()) return false;
    if (saveData({ skipAutoSync: true }) === false) return false;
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
        if (!awaited) break; // blocked/stale/superseded: nothing was pushed
        didPush = true;
        if (awaited?.syncConflict) break; // backoff retry already scheduled
        if (state.pendingEpoch === epochAtAwait && !hasUnpushedChanges()) break;
        if (!hasUnpushedChanges()) break;
        // Epoch advanced or changes remain: fall through and push again.
      }
      if (dropStalePending()) return didPush;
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
      if (!updated) break; // blocked/stale: do not count or loop on a null push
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
    if (isStorageReadFailed()) return;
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
      if (state.hasPendingLocalChanges) scheduleAutoSync(undefined, { reschedule: true });
    }, delay);
  }

  // Only edit-driven calls bump pendingEpoch: a pure reschedule (retry,
  // conflict backoff, post-bootstrap pump, restore deferral) carries no new
  // edits, and bumping there made a concurrent restore spuriously abort
  // (its baseline comparison saw a changed epoch with no edit behind it).
  // Edit-driven callers are saveData -> onScheduleSync (no options).
  function scheduleAutoSync(delayOverrideMs, options = {}) {
    if (state.disposed) return;
    if (!options?.reschedule) state.pendingEpoch += 1;
    state.hasPendingLocalChanges = true;
    // Stamp only a complete config's key (currentConfigKey is '' when the
    // DOM config is blank/incomplete); otherwise keep the last good key so
    // dropStalePending cannot drop legit pending on a junk stamp.
    state.pendingConfigKey = currentConfigKey() || state.pendingConfigKey || '';
    if (isStorageReadFailed()) return;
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
            if (isReady) scheduleAutoSync(undefined, { reschedule: true });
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
        scheduleAutoSync(delayOverrideMs, { reschedule: true });
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      try {
        const updated = await pushToCloudflare(false);
        if (!updated || state.disposed) return;
        if (updated.syncConflict) {
          setSyncStatus(
            `${describeSyncResult(updated)} · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
            'err'
          );
          return;
        }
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
