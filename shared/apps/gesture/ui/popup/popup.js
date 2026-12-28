(() => {
    const ext = globalThis.GestureExtension;
    const { TRANSLATE_PROVIDER_OPTIONS, OCR_PROVIDER_OPTIONS } = ext.shared.apiServices;
    const storage = ext.shared.storage;
    const { STORAGE_KEY, normalizeConfig } = ext.shared.config;
    const { fillProviderOptions, getHostFromUrl, safeGetElementById } = ext.ui.popupUtils;
    const { FIELD_MAP } = ext.ui.popupFieldMap;
    const { initSyncPanel } = ext.ui.popupSyncPanel;
    const { initPanelReorder } = ext.ui.popupPanelReorder;

    const els = ext.ui.popupElements;
    const renderEngine = ext.ui.popupRender;
    const saveEngine = ext.ui.popupSave;
    const eventsEngine = ext.ui.popupEvents;

    const fieldMapElements = Object.fromEntries(FIELD_MAP.map((f) => [f.elementId, safeGetElementById(f.elementId)]));

    // Bumped on every (re)armed autosave: sync-panel network ops compare it across
    // their await and abort applying a stale result if the user typed meanwhile.
    let formSaveGeneration = 0;
    const appState = {
        config: null,
        activeHost: null,
        isReady: false,
        saveTimer: 0,
        pendingSave: null,
        render: () => {
            renderEngine.render(appState.config, appState.activeHost, els, panelReorder, FIELD_MAP, fieldMapElements);
        },
        scheduleAutoSave: () => {
            if (!appState.isReady || !appState.config) {
                return;
            }
            formSaveGeneration += 1;
            if (appState.saveTimer) {
                window.clearTimeout(appState.saveTimer);
            }
            appState.saveTimer = window.setTimeout(() => {
                appState.saveTimer = 0;
                runSave().catch(() => {
                    // runSave already reports the failure.
                });
            }, 250);
        }
    };

    fillProviderOptions(els.apiTranslateProvider, TRANSLATE_PROVIDER_OPTIONS);
    fillProviderOptions(els.apiTranslateFallbackProvider, TRANSLATE_PROVIDER_OPTIONS);
    fillProviderOptions(els.apiOcrProvider, OCR_PROVIDER_OPTIONS);
    fillProviderOptions(els.apiOcrFallbackProvider, OCR_PROVIDER_OPTIONS);

    const panelReorder = initPanelReorder({
        popupRoot: els.popupRoot,
        panelCards: els.panelCards,
        dragHandles: els.dragHandles,
        getConfig: () => appState.config,
        scheduleAutoSave: () => appState.scheduleAutoSave()
    });

    const syncPanel = initSyncPanel({
        getConfig: () => appState.config,
        setConfig: (c) => {
            appState.config = c;
        },
        render: () => appState.render(),
        getPendingSave: () => appState.pendingSave,
        getFormSaveGeneration: () => formSaveGeneration,
        hasPendingFormSave: () => !!(appState.saveTimer || appState.pendingSave),
        // Function declaration below is hoisted, so referencing it here is safe.
        flushPendingSave
    });

    // Set when storage changes (content script / cloud) while a save snapshot is in
    // flight: that save resolves with a stale config, so re-read after it finishes.
    let refreshAfterSave = false;
    let queuedSave = false;
    let saveErrorBanner = null;
    const isTyping = () => {
        const active = document.activeElement;
        if (active instanceof HTMLTextAreaElement) return true;
        return active instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'range', 'color'].includes(active.type);
    };
    const getSaveErrorBanner = (createIfMissing = false) => {
        let banner = safeGetElementById('save-status') || saveErrorBanner;
        if (!banner && createIfMissing && els.popupRoot && typeof document !== 'undefined' && typeof document.createElement === 'function') {
            banner = document.createElement('p');
            banner.id = 'save-status';
            banner.className = 'section-note save-status';
            banner.setAttribute('role', 'alert');
            els.popupRoot.appendChild(banner);
            saveErrorBanner = banner;
        }
        return banner;
    };
    const showSaveError = (error) => {
        try {
            const banner = getSaveErrorBanner(true);
            if (!banner) return;
            const detail = error?.message ? String(error.message) : 'Unknown error';
            banner.textContent = `Save failed: ${detail}`;
            banner.hidden = false;
        } catch {
            // Partial DOM: error banner is best-effort.
        }
    };
    const clearSaveError = () => {
        try {
            const banner = getSaveErrorBanner(false);
            if (!banner) return;
            banner.textContent = '';
            banner.hidden = true;
        } catch {
            // Partial DOM: error banner is best-effort.
        }
    };
    const refreshConfigAfterSave = async () => {
        if (!refreshAfterSave || isTyping()) return;
        refreshAfterSave = false;
        appState.config = await storage.getConfig();
        appState.render();
    };

    const runSave = async () => {
        if (appState.pendingSave) {
            queuedSave = true;
            return appState.pendingSave;
        }
        clearSaveError();
        const currentSave = saveEngine
            .save(appState.config, appState.activeHost, els, storage, FIELD_MAP, fieldMapElements)
            .then(async (savedConfig) => {
                if (!refreshAfterSave) {
                    appState.config = savedConfig;
                }
                if (!queuedSave) {
                    if (!refreshAfterSave) {
                        appState.render();
                    }
                    await refreshConfigAfterSave();
                }
                return appState.config;
            })
            .catch((error) => {
                console.error('[GestureExtension][popup] save failed', error);
                showSaveError(error);
                throw error;
            })
            .finally(() => {
                appState.pendingSave = null;
                if (queuedSave) {
                    queuedSave = false;
                    runSave().catch(() => {
                        // runSave already reports the failure.
                    });
                }
            });
        appState.pendingSave = currentSave;
        return currentSave;
    };

    // Flush a pending debounced autosave (run it now instead of leaving the
    // 250ms timer armed) and drain in-flight/queued saves. Sync actions
    // (pull/verify/switch) must call this before replacing appState.config,
    // or the armed timer would later save the re-rendered form and silently
    // discard the typed-but-unsaved edit.
    async function flushPendingSave() {
        if (appState.saveTimer) {
            window.clearTimeout(appState.saveTimer);
            appState.saveTimer = 0;
            runSave().catch(() => {
                // The drain loop below awaits pendingSave and surfaces the error.
            });
        }
        let pending;
        while ((pending = appState.pendingSave)) {
            await pending;
        }
    }

    const getActiveTab = () =>
        new Promise((resolve) => {
            chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => resolve(tabs?.[0] || null));
        });

    const setPopupBusy = (busy) => {
        try {
            if (busy) els.popupRoot?.setAttribute('aria-busy', 'true');
            else els.popupRoot?.removeAttribute('aria-busy');
        } catch {
            // Popup root missing (partial DOM): busy state is best-effort.
        }
    };

    setPopupBusy(true);
    Promise.all([storage.getConfig(), getActiveTab()])
        .then(([loadedConfig, activeTab]) => {
            appState.config = loadedConfig;
            appState.activeHost = getHostFromUrl(activeTab?.url || '');
            appState.render();
            appState.isReady = true;
            return ext.shared.cloudflareSync.loadSettings();
        })
        .then((syncSettings) => {
            syncPanel.renderSyncSettings(syncSettings);
            return syncPanel.loadBackupStatus();
        })
        .catch((error) => {
            console.error('[GestureExtension][popup] init failed', error);
        })
        .finally(() => {
            setPopupBusy(false);
        });

    eventsEngine.registerAll(els, appState, storage);

    // Config có thể đổi khi popup đang mở (kéo khung phụ đề, layout video nổi, cloud sync kéo về).
    // Cập nhật bản config của popup để lần lưu sau không ghi đè thay đổi đó. Form chỉ vẽ lại khi
    // không có lần lưu đang chờ (lần lưu đó tự vẽ lại) và người dùng không đang gõ (vẽ lại khi rời ô).
    let renderWhenIdle = false;
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local' || !changes[STORAGE_KEY] || !appState.isReady) return;
        const next = normalizeConfig(changes[STORAGE_KEY].newValue);
        if (JSON.stringify(next) === JSON.stringify(appState.config)) return;
        appState.config = next;
        if (appState.pendingSave) {
            // The in-flight save holds a stale snapshot and will assign it on resolve;
            // refresh from storage right after (see refreshConfigAfterSave).
            refreshAfterSave = true;
            return;
        }
        if (appState.saveTimer) return;
        if (isTyping()) {
            renderWhenIdle = true;
            return;
        }
        appState.render();
    });
    document.addEventListener('focusout', () => {
        if (!renderWhenIdle && !refreshAfterSave) return;
        window.setTimeout(async () => {
            if (isTyping() || appState.saveTimer || appState.pendingSave) return;
            if (refreshAfterSave) {
                await refreshConfigAfterSave();
            } else if (renderWhenIdle) {
                renderWhenIdle = false;
                appState.render();
            }
        }, 0);
    });

    // Firefox: <all_urls> is a permission the user grants at runtime, so offer it here instead of failing silently.
    const initPermissionWarning = async () => {
        if (!navigator.userAgent.includes('Firefox')) return;
        const api = globalThis.browser || globalThis.chrome;
        const warningCard = document.getElementById('permission-warning-card');
        const grantBtn = document.getElementById('grant-all-urls-btn');
        if (!api?.permissions?.contains || !warningCard || !grantBtn) return;
        try {
            if (await api.permissions.contains({ origins: ['<all_urls>'] })) return;
            warningCard.style.display = 'block';
            grantBtn.onclick = async () => {
                try {
                    if (await api.permissions.request({ origins: ['<all_urls>'] })) warningCard.style.display = 'none';
                } catch (err) {
                    console.error('[GestureExtension][popup] Failed to request permissions', err);
                }
            };
        } catch {
            // Permissions API unsupported: leave the card hidden.
        }
    };
    initPermissionWarning();
})();
