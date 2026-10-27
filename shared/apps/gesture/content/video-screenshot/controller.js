(() => {
    const ext = globalThis.GestureExtension;
    const videoScreenshot = (ext.videoScreenshot = ext.videoScreenshot || {});

    videoScreenshot.createController = (context) => {
        const { ensureStyles } = videoScreenshot;

        let observer = null;
        let removeShortcutListener = () => {};
        let syncTimer = 0;

        const isFeatureEnabled = () => context?.getConfig?.()?.videoScreenshot?.enabled !== false;

        // Pass a proxy context to modules so they can always check feature flag
        const ctx = {
            isFeatureEnabled
        };

        const isExcludedPage = () => /(^|\.)tiktok\.com$/i.test(window.location.hostname);

        if (isExcludedPage()) {
            return {
                onConfigChange() {},
                destroy() {}
            };
        }

        const captureVideo = videoScreenshot.createCaptureVideo(ctx);
        const captureRegion = videoScreenshot.createCaptureRegion(ctx);
        const screenRecorder = videoScreenshot.createScreenRecorder(ctx, captureRegion);
        const trigger = videoScreenshot.createTrigger(ctx, captureVideo);
        const interactions = videoScreenshot.createInteractions(ctx, captureVideo, captureRegion, screenRecorder);

        // Cho phép các module ẩn/hiện floating UI của extension trong lúc
        // chụp vùng màn hình hoặc ghi hình để UI không bị dính vào sản phẩm.
        ctx.suspendFloatingOverlays = () => trigger.setSuppressed(true);
        ctx.restoreFloatingOverlays = () => trigger.setSuppressed(false);

        const queueSyncTrigger = () => {
            // Không tốn chi phí findActiveVideo khi tính năng đang tắt.
            if (!isFeatureEnabled()) {
                return;
            }
            if (syncTimer) {
                return;
            }
            syncTimer = window.setTimeout(() => {
                syncTimer = 0;
                trigger.syncTrigger();
            }, 80);
        };

        // Chỉ thay đổi DOM có thêm/bớt <video> mới cần đồng bộ nút chụp; mọi mutation khác (feed,
        // quảng cáo, đồng hồ) bỏ qua để không quét lại video liên tục.
        const touchesVideo = (node) =>
            node?.nodeType === 1 && (node.nodeName === 'VIDEO' || (!!node.firstElementChild && !!node.querySelector?.('video')));
        const hasVideoMutation = (records) =>
            records.some((record) => [...record.addedNodes].some(touchesVideo) || [...record.removedNodes].some(touchesVideo));

        const startObserver = () => {
            if (observer || !document.body) {
                return;
            }
            observer = new MutationObserver((records) => {
                if (hasVideoMutation(records)) {
                    queueSyncTrigger();
                }
            });
            observer.observe(document.body, {
                childList: true,
                subtree: true
            });
        };

        const stopObserver = () => {
            observer?.disconnect();
            observer = null;
        };

        const syncObserverLifecycle = () => {
            if (isFeatureEnabled()) {
                startObserver();
                queueSyncTrigger();
            } else {
                stopObserver();
            }
        };

        ensureStyles();
        trigger.ensureTrigger();
        trigger.syncTrigger();

        removeShortcutListener = interactions.bindKeyboardShortcut();
        window.addEventListener('resize', queueSyncTrigger);
        window.addEventListener('scroll', queueSyncTrigger, true);
        // Video có kích thước/khung hình muộn (lazy, autoplay) không tạo mutation: đồng bộ khi nó có metadata hoặc phát.
        document.addEventListener('loadedmetadata', queueSyncTrigger, true);
        document.addEventListener('play', queueSyncTrigger, true);

        if (document.body) {
            syncObserverLifecycle();
        } else {
            window.addEventListener(
                'DOMContentLoaded',
                () => {
                    trigger.syncTrigger();
                    startObserver();
                },
                { once: true }
            );
        }

        return {
            onConfigChange() {
                if (!isFeatureEnabled()) {
                    captureRegion.cancelRegionMode();
                    screenRecorder.stopScreenRecording();
                    stopObserver();
                    trigger.syncTrigger();
                    return;
                }
                // Unrelated config changes (popup edits, cloud-sync pulls) must not end an
                // in-progress recording or region capture; only disabling the feature does.
                syncObserverLifecycle();
            },
            destroy() {
                stopObserver();
                removeShortcutListener();
                captureRegion.cancelRegionMode();
                screenRecorder.stopScreenRecording();
                window.removeEventListener('resize', queueSyncTrigger);
                window.removeEventListener('scroll', queueSyncTrigger, true);
                document.removeEventListener('loadedmetadata', queueSyncTrigger, true);
                document.removeEventListener('play', queueSyncTrigger, true);
                window.clearTimeout(syncTimer);
                trigger.destroy();
            }
        };
    };
})();
