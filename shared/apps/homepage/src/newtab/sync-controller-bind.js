import { bindSyncCredentialInputs, getSyncSettings, isValidWorkerUrl } from './cloudflare-sync.js';
import { verifyCloudflareSync } from './sync-api.js';

export function createBindOps(ctx) {
  const { dom, formatSyncStamp, revisionText, setSyncStatus, setVerifyStatus, switchProfile } = ctx;
  const state = ctx.state;

  function bumpConfigEpoch() {
    state.configEpoch = (state.configEpoch || 0) + 1;
  }

  function onPageHide() {
    // Closing/reloading the page kills the debounced push — flush first.
    // Best effort: if the request cannot finish, the persisted pending flag
    // makes the next open push before pulling.
    ctx.flushPendingPush().catch(() => {});
  }

  function disposeBindListeners() {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pagehide', onPageHide);
    }
  }

  function bind() {
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', onPageHide);
    }

    bindSyncCredentialInputs(dom, {
      onProfileChange: (profileId) => {
        bumpConfigEpoch();
        switchProfile(profileId);
      },
      onConfigChange: () => {
        bumpConfigEpoch();
        state.syncReady = false;
        const raw = dom.syncWorkerUrlInput.value.trim();
        if (raw && !isValidWorkerUrl(raw)) {
          setVerifyStatus('✗ Invalid Worker URL (use https://…)', 'err');
          return;
        }
        ctx
          .bootstrapCloud()
          .then(() => ctx.startAutoRestore())
          .catch((err) => {
            setSyncStatus('✗ Cloud check error: ' + (err?.message ?? String(err)), 'err');
          });
      },
      onDelayChange: () => {
        const hasPendingPush = !!state.autoSyncTimer;
        ctx.startAutoRestore();
        if (hasPendingPush) {
          ctx.scheduleAutoSync();
        }
      }
    });

    dom.verifySyncBtn?.addEventListener('click', async () => {
      try {
        dom.verifySyncBtn.disabled = true;
        setVerifyStatus('Testing connection...');

        await ctx.bootstrapCloud({ force: true });
        const config = getSyncSettings(dom);
        const remote = await verifyCloudflareSync(config.workerUrl, config.apiCode);
        setVerifyStatus(
          `✓ Connected to Worker successfully · ${revisionText(remote?.revision || 0)} · ${formatSyncStamp()}`,
          'ok'
        );
        ctx.startAutoRestore();
      } catch (err) {
        setVerifyStatus('✗ Connection failed · ' + (err?.message ?? String(err)), 'err');
      } finally {
        if (dom.verifySyncBtn) dom.verifySyncBtn.disabled = false;
      }
    });

    dom.syncPush?.addEventListener('click', async () => {
      try {
        if (dom.syncPush) dom.syncPush.disabled = true;
        await ctx.pushBackupA();
      } catch (err) {
        setSyncStatus('✗ Error: ' + (err?.message ?? String(err)), 'err');
      } finally {
        if (dom.syncPush) dom.syncPush.disabled = false;
      }
    });

    if (dom.syncPush) {
      dom.syncPush.title =
        'Push local changes to the cloud now. Backup A is made daily on the server.';
    }
    if (dom.syncRestoreA) dom.syncRestoreA.title = 'Daily backup (made around 01:00)';
    if (dom.syncRestoreB) {
      dom.syncRestoreB.title =
        'Data from before your latest changes (refreshed at most once an hour)';
    }
    [
      ['a', dom.syncRestoreA],
      ['b', dom.syncRestoreB]
    ].forEach(([slot, button]) => {
      button?.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await ctx.onRestoreClick(slot, button);
        } catch (err) {
          ctx.disarmRestore();
          setSyncStatus(
            `✗ Restore ${slot.toUpperCase()} error: ` + (err?.message ?? String(err)),
            'err'
          );
        } finally {
          button.disabled = false;
        }
      });
    });
  }

  return { bind, disposeBindListeners };
}
