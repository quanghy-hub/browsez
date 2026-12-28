(() => {
    const ext = globalThis.GestureExtension;
    const { normalizeConfig, deepClone, DEFAULT_CONFIG } = ext.shared.config;
    const storage = ext.shared.storage;
    const cloudflareSync = ext.shared.cloudflareSync;
    const { safeGetElementById } = ext.ui.popupUtils;

    // Sync panel elements
    const backupWorkerUrl = safeGetElementById('backup-worker-url');
    const backupApiCode = safeGetElementById('backup-api-code');
    const profileMacbook = safeGetElementById('profile-macbook');
    const profileMobile = safeGetElementById('profile-mobile');
    const backupVerify = safeGetElementById('backup-verify');
    const backupPush = safeGetElementById('backup-push');
    const backupPull = safeGetElementById('backup-pull');
    const backupStatus = safeGetElementById('backup-status');

    const setBackupStatus = (message, type = '') => {
        if (!backupStatus) return;
        backupStatus.textContent = message;
        backupStatus.className = `section-note backup-status${type ? ` ${type}` : ''}`;
        storage
            .setLocal({
                [cloudflareSync.KEYS.status]: message,
                [cloudflareSync.KEYS.statusType]: type
            })
            .catch((error) => {
                console.error('[GestureExtension][popup] Failed to persist sync status', error);
            });
    };

    const loadBackupStatus = async () => {
        if (!backupStatus) return;
        const result = await storage.getLocal([cloudflareSync.KEYS.status, cloudflareSync.KEYS.statusType]);
        if (result[cloudflareSync.KEYS.status]) {
            backupStatus.textContent = result[cloudflareSync.KEYS.status];
            backupStatus.className = `section-note backup-status${result[cloudflareSync.KEYS.statusType] ? ` ${result[cloudflareSync.KEYS.statusType]}` : ''}`;
        }
    };

    const formatSyncStamp = (date = new Date()) =>
        date.toLocaleString('vi-VN', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric'
        });

    const syncStatusSuffix = (revision) => `revision ${Number.isSafeInteger(revision) ? revision : 0} · ${formatSyncStamp()}`;

    const getSyncSettingsFromControls = () => ({
        workerUrl: backupWorkerUrl.value.trim(),
        apiCode: backupApiCode.value.trim(),
        profile: profileMobile.checked ? 'mobile' : 'macbook'
    });

    // The markup's checked radio is the platform default (mobile build: Mobile).
    const defaultProfile = profileMobile?.defaultChecked ? 'mobile' : 'macbook';

    const isFocusedElement = (el) => !!el && typeof document !== 'undefined' && document.activeElement === el;

    const renderSyncSettings = (settings) => {
        // Never overwrite the input the user is currently typing in: a slow prior
        // save resolving here would clobber the latest keystrokes.
        if (!isFocusedElement(backupWorkerUrl)) backupWorkerUrl.value = settings.workerUrl || cloudflareSync.DEFAULT_WORKER_URL;
        if (!isFocusedElement(backupApiCode)) backupApiCode.value = settings.apiCode || '';
        const profile = settings.profile === 'mobile' || settings.profile === 'macbook' ? settings.profile : defaultProfile;
        profileMobile.checked = profile === 'mobile';
        profileMacbook.checked = profile !== 'mobile';
    };

    const saveSyncSettingsFromControls = async (patch = {}) => {
        const next = await cloudflareSync.saveSettings({
            ...getSyncSettingsFromControls(),
            ...patch
        });
        renderSyncSettings(next);
        return next;
    };

    /**
     * Wire all sync panel event listeners.
     * @param {object} deps
     * @param {() => object|null} deps.getConfig — returns current config
     * @param {(config: object) => void} deps.setConfig — updates config state
     * @param {() => void} deps.render — re-renders the entire popup
     * @param {() => Promise|null} deps.getPendingSave — returns pending save promise if any
     * @param {() => Promise<void>} [deps.flushPendingSave] — flushes the debounced autosave timer and drains in-flight saves
     * @param {() => number} [deps.getFormSaveGeneration] — bumped whenever the form autosave (re)arms
     * @returns {{ renderSyncSettings, loadBackupStatus }}
     */
    const initSyncPanel = ({ getConfig, setConfig, render, getPendingSave, flushPendingSave, getFormSaveGeneration }) => {
        const captureFormGeneration = () => (typeof getFormSaveGeneration === 'function' ? getFormSaveGeneration() : undefined);
        const formDirtiedSince = (generation) =>
            typeof generation === 'number' && typeof getFormSaveGeneration === 'function' && getFormSaveGeneration() !== generation;
        // Drain pending popup saves before replacing the config (pull/verify/
        // switch): a still-armed 250ms autosave timer would otherwise save the
        // re-rendered form afterwards and discard the typed edit. Prefer the
        // flushing helper (clears the timer too); fall back to the drain loop
        // over getPendingSave for callers that only provide that.
        const drainPendingPopupSave = async () => {
            if (typeof flushPendingSave === 'function') {
                await flushPendingSave();
                return;
            }
            let pendingSave;
            while ((pendingSave = typeof getPendingSave === 'function' ? getPendingSave() : null)) {
                await pendingSave;
            }
        };
        // Settings saves from typing are debounced (300ms trailing) and serialized
        // through a promise chain, so rapid keystrokes cannot race each other.
        const SYNC_SAVE_DEBOUNCE_MS = 300;
        let syncSaveTimer = 0;
        let syncSaveChain = Promise.resolve();
        const runSyncSave = (patch = {}) => {
            const task = () => saveSyncSettingsFromControls(patch);
            const result = syncSaveChain.then(task, task);
            syncSaveChain = result.catch(() => {});
            return result;
        };
        const scheduleSyncSave = (onError) => {
            if (syncSaveTimer) clearTimeout(syncSaveTimer);
            syncSaveTimer = setTimeout(() => {
                syncSaveTimer = 0;
                runSyncSave().catch(onError);
            }, SYNC_SAVE_DEBOUNCE_MS);
        };
        // Flush a pending debounced save (or await the in-flight chain) before acting.
        const flushPendingSyncSave = async (patch = {}) => {
            if (syncSaveTimer) {
                clearTimeout(syncSaveTimer);
                syncSaveTimer = 0;
                return runSyncSave(patch);
            }
            return syncSaveChain;
        };

        let isSwitchingProfile = false;
        const setProfileRadiosDisabled = (disabled) => {
            if (profileMacbook) profileMacbook.disabled = disabled;
            if (profileMobile) profileMobile.disabled = disabled;
        };

        const switchProfile = async (nextProfileId) => {
            if (!getConfig() || !nextProfileId || isSwitchingProfile) return;
            isSwitchingProfile = true;
            setProfileRadiosDisabled(true);
            try {
                // Drain popup saves before switching (see drainPendingPopupSave):
                // a finishing save may queue a re-save, and snapshotting the
                // config before this await would write stale data back below.
                await drainPendingPopupSave();
                const generationAtSwitchStart = captureFormGeneration();
                const syncSettings = await cloudflareSync.loadSettings();
                const currentProfile = syncSettings.profile;
                if (currentProfile === nextProfileId) return;
                // Let typed workerUrl/apiCode edits land first, but keep the stored
                // profile: the clicked radio already reports nextProfileId, and a
                // plain flush would save it and make the switch look like a no-op.
                await flushPendingSyncSave({ profile: currentProfile });
                // Typing during the awaits above re-armed the autosave timer: flush again
                // so the edit lands in the outgoing profile snapshot below, not discarded.
                if (formDirtiedSince(generationAtSwitchStart)) await drainPendingPopupSave();
                await cloudflareSync.saveSettings({ profile: nextProfileId });

                const result = await storage.getLocal(['gestureSyncProfiles']);
                const profiles = result.gestureSyncProfiles || {};

                // Re-read after all awaits above: a save completing meanwhile may
                // have replaced appState.config; a pre-await snapshot is stale.
                if (formDirtiedSince(generationAtSwitchStart)) await drainPendingPopupSave();
                const freshConfig = getConfig();
                if (!freshConfig) return;
                profiles[currentProfile] = {
                    settings: {
                        schema: 1,
                        config: deepClone(freshConfig)
                    }
                };

                const targetProfile = profiles[nextProfileId];
                let nextConfig;
                if (targetProfile?.settings?.config) {
                    nextConfig = normalizeConfig(targetProfile.settings.config);
                } else {
                    nextConfig = normalizeConfig(DEFAULT_CONFIG);
                }

                await storage.setLocal({
                    gestureSyncProfile: nextProfileId,
                    gestureSyncProfiles: profiles
                });

                setConfig(await storage.saveConfig(nextConfig));

                const nextSyncSettings = await cloudflareSync.loadSettings();
                renderSyncSettings(nextSyncSettings);
                render();

                setBackupStatus(`Switched to active profile: ${nextProfileId === 'mobile' ? 'Mobile' : 'MacBook'}`);
            } catch (error) {
                console.error('[GestureExtension][popup] Failed to switch profile', error);
                setBackupStatus(`Failed to switch profile: ${error.message}`, 'err');
            } finally {
                isSwitchingProfile = false;
                setProfileRadiosDisabled(false);
            }
        };

        // Worker URL input
        backupWorkerUrl?.addEventListener('input', () => {
            scheduleSyncSave((error) => {
                setBackupStatus(`Error saving Worker URL: ${error.message}`, 'err');
            });
        });

        // API code input
        backupApiCode?.addEventListener('input', () => {
            scheduleSyncSave((error) => {
                setBackupStatus(`Error saving API code: ${error.message}`, 'err');
            });
        });

        // Profile radio buttons
        profileMacbook?.addEventListener('change', () => {
            if (profileMacbook.checked) {
                switchProfile('macbook');
            }
        });

        profileMobile?.addEventListener('change', () => {
            if (profileMobile.checked) {
                switchProfile('mobile');
            }
        });

        // Verify button
        backupVerify?.addEventListener('click', async () => {
            backupVerify.disabled = true;
            setBackupStatus('Verifying Worker connection...');
            try {
                await flushPendingSyncSave();
                await drainPendingPopupSave();
                const generationAtVerifyStart = captureFormGeneration();
                const result = await cloudflareSync.bootstrapProfile(getSyncSettingsFromControls());
                if (result.config && formDirtiedSince(generationAtVerifyStart)) {
                    // Typed during the network await: keep the user's form (flush it now)
                    // instead of replacing it and letting the timer save the pulled form.
                    await drainPendingPopupSave();
                    setBackupStatus('Verify result ignored: unsaved edits were kept', 'err');
                    return;
                }
                if (result.config) {
                    setConfig(result.config);
                    render();
                }
                setBackupStatus(
                    `${result.action === 'pulled' ? 'Pulled cloud profile' : 'Connected to Worker'} · ${syncStatusSuffix(result.state.revision)}`,
                    'ok'
                );
            } catch (error) {
                setBackupStatus(`Connection failed: ${error.message}`, 'err');
            } finally {
                backupVerify.disabled = false;
            }
        });

        // Push button
        backupPush?.addEventListener('click', async () => {
            backupPush.disabled = true;
            setBackupStatus('Pushing to cloud...');
            try {
                if (!getConfig()) {
                    setBackupStatus('Push failed: settings are still loading', 'err');
                    return;
                }
                await flushPendingSyncSave();
                await drainPendingPopupSave();
                const currentConfig = getConfig();
                if (!currentConfig) {
                    setBackupStatus('Push failed: settings are still loading', 'err');
                    return;
                }
                const remote = await cloudflareSync.pushConfig(normalizeConfig(currentConfig), getSyncSettingsFromControls());
                setBackupStatus(`Push succeeded · ${syncStatusSuffix(remote.revision)}`, 'ok');
            } catch (error) {
                setBackupStatus(`Push failed: ${error.message}`, 'err');
            } finally {
                backupPush.disabled = false;
            }
        });

        // Pull button
        backupPull?.addEventListener('click', async () => {
            backupPull.disabled = true;
            setBackupStatus('Pulling from cloud...');
            try {
                await flushPendingSyncSave();
                await drainPendingPopupSave();
                const generationAtPullStart = captureFormGeneration();
                const result = await cloudflareSync.pullConfig(getSyncSettingsFromControls());
                if (formDirtiedSince(generationAtPullStart)) {
                    await drainPendingPopupSave();
                    setBackupStatus('Pull ignored: unsaved edits were kept', 'err');
                    return;
                }
                setConfig(result.config);
                render();
                setBackupStatus(`Pull succeeded · ${syncStatusSuffix(result.state.revision)}`, 'ok');
            } catch (error) {
                setBackupStatus(`Pull failed: ${error.message}`, 'err');
            } finally {
                backupPull.disabled = false;
            }
        });

        return { renderSyncSettings, loadBackupStatus };
    };

    ext.ui = ext.ui || {};
    ext.ui.popupSyncPanel = { initSyncPanel };
})();
