(() => {
    const ext = globalThis.GestureExtension;
    const { safeGetElementById } = ext.ui.popupUtils;

    ext.ui.popupEvents = {
        registerAll: (els, appState, storage) => {
            const getPanelToggle = (trigger) => trigger.querySelector?.('[data-panel-toggle]') || trigger;

            const setPanelExpanded = (trigger, expanded) => {
                const toggle = getPanelToggle(trigger);
                const panel = document.getElementById(toggle.getAttribute('aria-controls'));
                if (!panel) return;
                const title =
                    toggle.textContent?.trim() ||
                    trigger.closest('.card')?.querySelector('.card-title span')?.textContent?.trim() ||
                    'panel';
                toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
                toggle.setAttribute('aria-label', `${expanded ? 'Close' : 'Open'} ${title} settings`);
                panel.classList.toggle('is-collapsed', !expanded);
            };

            els.closeButton.addEventListener('click', () => {
                window.close();
            });

            els.panelHeaderTriggers.forEach((trigger) => {
                const toggle = getPanelToggle(trigger);
                setPanelExpanded(trigger, toggle.getAttribute('aria-expanded') === 'true');
                if (toggle !== trigger) {
                    toggle.addEventListener('click', () => {
                        setPanelExpanded(trigger, toggle.getAttribute('aria-expanded') !== 'true');
                    });
                }
                trigger.addEventListener('click', (event) => {
                    if (event.target.closest('input, button, select, textarea, a, label')) {
                        return;
                    }
                    setPanelExpanded(trigger, toggle.getAttribute('aria-expanded') !== 'true');
                });
                if (toggle === trigger) {
                    trigger.addEventListener('keydown', (event) => {
                        if (event.target !== trigger) {
                            return;
                        }
                        if (event.key !== 'Enter' && event.key !== ' ') {
                            return;
                        }
                        event.preventDefault();
                        setPanelExpanded(trigger, toggle.getAttribute('aria-expanded') !== 'true');
                    });
                }
            });

            const registerAutoSave = (control, eventName = 'change', options = {}) => {
                if (!control) return;
                control.addEventListener(eventName, () => {
                    if (options.skipWhenEmpty && control.value === '') {
                        return;
                    }
                    if (options.restoreWhenEmpty && control.value === '') {
                        appState.render();
                        return;
                    }
                    if (options.syncCards) {
                        ext.ui.popupRender.syncFeatureCards(appState.activeHost, els);
                    }
                    if (options.renderAfter) {
                        appState.render();
                    }
                    appState.scheduleAutoSave();
                });
            };

            // Feature toggle auto-save
            [
                els.featureUnblockCopyEnabled,
                els.featureGesturesEnabled,
                els.featureVideoFloatingEnabled,
                els.featureVideoScreenshotEnabled,
                els.featureQuickSearchEnabled,
                els.featureInlineTranslateEnabled,
                els.featureYoutubeSubtitlesEnabled,
                els.featureForumEnabled
            ].forEach((control) => {
                registerAutoSave(control, 'change', { syncCards: true });
            });

            // Offline translation toggle
            registerAutoSave(els.featureOfflineTranslateEnabled, 'change');

            // Read aloud (YouTube subtitles TTS): without a listener the controls render but never save.
            registerAutoSave(safeGetElementById('youtube-subtitles-tts-enabled'), 'change');
            registerAutoSave(safeGetElementById('youtube-subtitles-tts-voice'), 'change');
            registerAutoSave(safeGetElementById('youtube-subtitles-tts-rate'), 'change', { restoreWhenEmpty: true });
            registerAutoSave(safeGetElementById('youtube-subtitles-tts-duck'), 'change', { restoreWhenEmpty: true });
            // Number inputs also save on input (debounced by scheduleAutoSave), so
            // dismissing the popup without a blur-commit does not lose the edit.
            registerAutoSave(safeGetElementById('youtube-subtitles-tts-rate'), 'input', { skipWhenEmpty: true });
            registerAutoSave(safeGetElementById('youtube-subtitles-tts-duck'), 'input', { skipWhenEmpty: true });

            // Platform selector: nạp lại giá trị gestures của platform mới chọn
            // (desktop/mobile có config độc lập), không cần lưu config.
            if (els.gPlatform) {
                els.gPlatform.addEventListener('change', () => {
                    ext.ui.popupRender.renderGestures(appState.config, els);
                    ext.ui.popupRender.syncFeatureCards(appState.activeHost, els);
                });
            }

            // Simple change auto-save
            [
                safeGetElementById('inline-translate-hotkey-enabled'),
                safeGetElementById('inline-translate-hotkey'),
                safeGetElementById('inline-translate-selection-translate-enabled'),
                safeGetElementById('inline-translate-swipe-enabled'),
                safeGetElementById('inline-translate-swipe-dir'),
                safeGetElementById('youtube-subtitles-show-original'),
                safeGetElementById('quick-search-image-search-enabled'),
                safeGetElementById('unblock-copy-force-all'),
                els.forumWide,
                els.gLpEnabled,
                els.gLpMode,
                els.gRcEnabled,
                els.gRcMode,
                els.gCloseTabEnabled,
                els.gEdgeEnabled,
                els.gEdgeSide,
                els.gPagerEnabled,
                els.hostBlacklistToggle,
                els.videoFloatingBackgroundSeekBlocked,
                els.gestureBlockHostToggle
            ].forEach((control) => {
                registerAutoSave(control, 'change');
            });

            // API provider select auto-save (re-render to update API key fields)
            [els.apiTranslateProvider, els.apiTranslateFallbackProvider, els.apiOcrProvider, els.apiOcrFallbackProvider].forEach(
                (control) => {
                    registerAutoSave(control, 'change', { renderAfter: true });
                }
            );

            // API fallback toggles
            [safeGetElementById('api-translate-fallback-enabled'), safeGetElementById('api-ocr-fallback-enabled')].forEach((control) => {
                registerAutoSave(control, 'change');
            });

            // Text/color inputs with input+change dual-save
            [
                safeGetElementById('inline-translate-muted-color'),
                els.apiTranslateApiKey,
                els.apiTranslateFallbackApiKey,
                els.apiOcrApiKey,
                els.apiOcrFallbackApiKey,
                safeGetElementById('youtube-subtitles-target-lang'),
                safeGetElementById('youtube-subtitles-original-color'),
                safeGetElementById('youtube-subtitles-translated-color')
            ].forEach((control) => {
                registerAutoSave(control, 'input', { skipWhenEmpty: false });
                registerAutoSave(control, 'change', { restoreWhenEmpty: true });
            });

            // Number inputs with restore-on-empty
            [
                safeGetElementById('inline-translate-swipe-px'),
                safeGetElementById('inline-translate-swipe-max-duration-ms'),
                safeGetElementById('inline-translate-font-scale'),
                safeGetElementById('youtube-subtitles-font-size'),
                safeGetElementById('youtube-subtitles-translated-font-size'),
                safeGetElementById('quick-search-columns'),
                safeGetElementById('video-floating-min-distance'),
                safeGetElementById('video-floating-swipe-short'),
                safeGetElementById('video-floating-swipe-long'),
                safeGetElementById('video-floating-short-threshold'),
                safeGetElementById('video-floating-vertical-tolerance'),
                safeGetElementById('video-floating-diagonal-threshold'),
                safeGetElementById('video-floating-throttle'),
                safeGetElementById('video-floating-notice-font-size'),
                els.forumMinWidth,
                els.forumGap,
                els.forumFade,
                els.forumDelay,
                els.gLpMs,
                els.gCloseTabMs,
                els.gPagerHops,
                els.gEdgeWidth,
                els.gEdgeSpeed
            ].forEach((control) => {
                registerAutoSave(control, 'change', { restoreWhenEmpty: true });
                registerAutoSave(control, 'input', { skipWhenEmpty: true });
            });

            // Quick search provider checkboxes
            Object.values(els.quickSearchProviderInputs).forEach((control) => {
                registerAutoSave(control, 'change');
            });

            // ---- Offline translation (Bergamot): trạng thái + tải/xoá model ----
            const setOfflineUi = (status) => {
                const statusEl = els.offlineTranslateStatus;
                if (!statusEl) return;
                const info = status || {};
                const downloading = info.status === 'downloading';
                statusEl.textContent = downloading
                    ? `Đang tải ${info.step}/${info.totalSteps}: ${info.label || ''}`
                    : info.error
                      ? `Lỗi: ${info.error}`
                      : info.installed
                        ? `✅ Model sẵn sàng — dịch en→vi không cần mạng${info.lastFailure ? ` · lượt gần nhất rơi online (${info.lastFailure.reason})` : ''}`
                        : 'Chưa có model. Bật toggle và bấm Tải model.';
                if (els.offlineDownloadBtn) els.offlineDownloadBtn.disabled = downloading;
                if (els.offlineRemoveBtn) els.offlineRemoveBtn.disabled = downloading || !info.installed;
            };
            const setOfflineButtonsDisabled = (disabled) => {
                if (els.offlineDownloadBtn) els.offlineDownloadBtn.disabled = disabled;
                if (els.offlineRemoveBtn) els.offlineRemoveBtn.disabled = disabled;
            };
            const showOfflineError = (actionLabel, error) => {
                const message = error?.message ? String(error.message) : 'unknown error';
                if (els.offlineTranslateStatus) {
                    els.offlineTranslateStatus.textContent = `Lỗi ${actionLabel}: ${message}`;
                }
            };
            const refreshOfflineStatus = ({ preserveError = false } = {}) =>
                ext.shared.messaging
                    .sendRuntimeMessage('gesture-ext/offline-status', {}, { unwrapResult: true })
                    .then((result) => {
                        const info = result && result.status;
                        if (preserveError) {
                            const downloading = info?.status === 'downloading';
                            if (els.offlineDownloadBtn) els.offlineDownloadBtn.disabled = downloading;
                            if (els.offlineRemoveBtn) els.offlineRemoveBtn.disabled = downloading || !info?.installed;
                            return;
                        }
                        setOfflineUi(info);
                    })
                    .catch((error) => {
                        if (!preserveError) showOfflineError('kiểm tra model', error);
                    });
            const runOfflineAction = (messageType, actionLabel) => {
                setOfflineButtonsDisabled(true);
                let failed = false;
                ext.shared.messaging
                    .sendRuntimeMessage(messageType, {})
                    .catch((error) => {
                        failed = true;
                        showOfflineError(actionLabel, error);
                    })
                    .finally(() => {
                        setOfflineButtonsDisabled(false);
                        refreshOfflineStatus({ preserveError: failed });
                    });
            };
            if (els.offlineDownloadBtn) {
                els.offlineDownloadBtn.addEventListener('click', () => {
                    runOfflineAction('gesture-ext/offline-download', 'tải model');
                });
            }
            if (els.offlineRemoveBtn) {
                els.offlineRemoveBtn.addEventListener('click', () => {
                    runOfflineAction('gesture-ext/offline-remove', 'xoá model');
                });
            }
            chrome.runtime.onMessage.addListener((message) => {
                if (message && message.type === 'gesture-ext/offline-state') {
                    setOfflineUi(message.payload);
                }
                return undefined;
            });
            refreshOfflineStatus();
        }
    };
})();
