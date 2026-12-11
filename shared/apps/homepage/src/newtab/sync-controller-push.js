import { getSyncSettings, saveSyncPending, saveSyncReady } from './cloudflare-sync.js';
import { pushCloudflareBackup, pushCloudflareState } from './sync-api.js';

export const CONFLICT_RETRY_MS = 3 * 1000;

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
    persistCurrentProfile();
    if (showStatus) setSyncStatus('Pushing to B...');

    state.isPushing = true;
    let updated;
    const pushedEpoch = state.pendingEpoch;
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
      if (updated?.syncConflict) {
        // Both PUTs lost the revision race: the cloud does NOT have our edits
        // yet. Keep them pending (merged into local state) and retry shortly.
        state.hasPendingLocalChanges = true;
        saveSyncPending(true);
      } else if (state.pendingEpoch === pushedEpoch) {
        // No edits landed while pushing — the cloud now has everything.
        state.hasPendingLocalChanges = false;
        saveSyncPending(false);
      }
      saveData({ skipAutoSync: true });
      refreshSettingsControls();
    } finally {
      state.isPushing = false;
    }

    if (updated?.syncConflict) scheduleAutoSync(CONFLICT_RETRY_MS);

    if (showStatus) {
      setSyncStatus(
        `✓ ${describeSyncResult(updated)} · ${revisionText(updated?.revision)} · ${formatSyncStamp()}`,
        'ok'
      );
    }
    return updated;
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
    if (!hasUnpushedChanges()) return false;
    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) return false;

    clearTimeout(state.autoSyncTimer);
    state.autoSyncTimer = null;
    await pushToCloudflare(false);
    return true;
  }

  function scheduleAutoSync(delayOverrideMs) {
    state.pendingEpoch += 1; // New (or not-yet-confirmed) local edits exist.
    clearTimeout(state.autoSyncTimer);
    const config = getSyncSettings(dom);
    if (!config.workerUrl || !config.apiCode) {
      return;
    }
    if (!state.syncReady) {
      ctx
        .bootstrapCloud()
        .then((isReady) => {
          if (isReady) scheduleAutoSync();
        })
        .catch((err) => {
          setSyncStatus('✗ Cloud check error: ' + err.message, 'err');
        });
      return;
    }
    const delayMs = Number.isFinite(delayOverrideMs)
      ? delayOverrideMs
      : Math.max(1, config.delaySeconds || 5) * 1000;

    state.autoSyncTimer = setTimeout(async () => {
      state.autoSyncTimer = null;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        // Defer network traffic while the tab is hidden; reschedule instead.
        scheduleAutoSync();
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
        if (err.message === 'Failed to fetch' || err.message.toLowerCase().includes('network')) {
          setTimeout(() => scheduleAutoSync(), 15000);
        }
      }
    }, delayMs);
  }

  return { flushPendingPush, hasUnpushedChanges, pushBackupA, pushToCloudflare, scheduleAutoSync };
}
