(() => {
    const ext = globalThis.GestureExtension;
    const videoScreenshot = (ext.videoScreenshot = ext.videoScreenshot || {});

    videoScreenshot.createController = (context) => {
        const { ensureStyles } = videoScreenshot;

        let observer = null;
        let removeShortcutListener = () => {};
        let syncTimer = 0;
        let destroyed = false;

        // Chỉ `true` mới bật tính năng. `undefined`/`null` = chưa cấu hình → mặc định bật
        // (config normalize ở upstream luôn điền enabled=true khi thiếu), còn false/0/'false'
        // hay mọi giá trị lạ khác đều coi là tắt để config lệch không âm thầm bật chụp.
        const isFeatureEnabled = () => {
            const enabled = context?.getConfig?.()?.videoScreenshot?.enabled;
            return enabled == null ? true : enabled === true;
        };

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
        // Build mobile loại screen-recorder.js khỏi bundle: vắng factory thì stub no-op.
        const screenRecorder = videoScreenshot.createScreenRecorder?.(ctx, captureRegion) ?? {
            isRecording: () => false,
            canUseScreenRecorder: () => false,
            toggleScreenRecording() {},
            stopScreenRecording() {},
            forceStopScreenRecording() {}
        };
        const trigger = videoScreenshot.createTrigger(ctx, captureVideo);
        const interactions = videoScreenshot.createInteractions(ctx, captureVideo, captureRegion, screenRecorder);

        // Cho phép các module ẩn/hiện floating UI của extension trong lúc
        // chụp vùng màn hình hoặc ghi hình để UI không bị dính vào sản phẩm.
        ctx.suspendFloatingOverlays = () => trigger.setSuppressed(true);
        ctx.restoreFloatingOverlays = () => trigger.setSuppressed(false);

        const queueSyncTrigger = () => {
            if (destroyed) {
                return;
            }
            // Không tốn chi phí findActiveVideo khi tính năng đang tắt.
            if (!isFeatureEnabled()) {
                return;
            }
            if (syncTimer) {
                return;
            }
            syncTimer = window.setTimeout(() => {
                syncTimer = 0;
                if (!destroyed) {
                    trigger.syncTrigger();
                }
            }, 80);
        };

        // Chỉ thay đổi DOM có thêm/bớt <video> mới cần đồng bộ nút chụp; mọi mutation khác (feed,
        // quảng cáo, đồng hồ) bỏ qua để không quét lại video liên tục.
        // VIDEO check first (no subtree scan); only added roots are queried, removed nodes
        // are already detached so a name check suffices — avoids scanning large feeds.
        const touchesVideo = (node, querySubtree) => {
            if (node?.nodeType !== 1) return false;
            if (node.nodeName === 'VIDEO') return true;
            return !!querySubtree && !!node.firstElementChild && !!node.querySelector?.('video');
        };
        const hasVideoMutation = (records) => {
            for (const record of records) {
                for (const node of record.addedNodes || []) if (touchesVideo(node, true)) return true;
                for (const node of record.removedNodes || []) if (touchesVideo(node, false)) return true;
            }
            return false;
        };

        const startObserver = () => {
            if (destroyed || observer || !document.body) {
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
            if (destroyed) return;
            if (isFeatureEnabled()) {
                startObserver();
                queueSyncTrigger();
            } else {
                stopObserver();
            }
        };

        ensureStyles();
        // Không tạo DOM nút chụp sẵn: syncTrigger tự ensureTrigger khi trang có video,
        // nên trang không video không tốn DOM/listener thừa.
        trigger.syncTrigger();

        removeShortcutListener = interactions.bindKeyboardShortcut();
        window.addEventListener('resize', queueSyncTrigger, { passive: true });
        window.addEventListener('scroll', queueSyncTrigger, { capture: true, passive: true });
        // Video có kích thước/khung hình muộn (lazy, autoplay) không tạo mutation: đồng bộ khi nó có metadata, dữ liệu frame hoặc phát.
        document.addEventListener('loadedmetadata', queueSyncTrigger, true);
        document.addEventListener('loadeddata', queueSyncTrigger, true);
        document.addEventListener('play', queueSyncTrigger, true);

        const onDomContentLoaded = () => {
            if (destroyed) return;
            trigger.syncTrigger();
            startObserver();
        };
        if (document.body) {
            syncObserverLifecycle();
        } else {
            window.addEventListener('DOMContentLoaded', onDomContentLoaded, { once: true });
        }

        return {
            onConfigChange() {
                if (destroyed) return;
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
                destroyed = true;
                window.removeEventListener('DOMContentLoaded', onDomContentLoaded);
                stopObserver();
                removeShortcutListener();
                captureRegion.cancelRegionMode();
                if (typeof screenRecorder.forceStopScreenRecording === 'function') screenRecorder.forceStopScreenRecording();
                else screenRecorder.stopScreenRecording();
                window.removeEventListener('resize', queueSyncTrigger);
                window.removeEventListener('scroll', queueSyncTrigger, true);
                document.removeEventListener('loadedmetadata', queueSyncTrigger, true);
                document.removeEventListener('loadeddata', queueSyncTrigger, true);
                document.removeEventListener('play', queueSyncTrigger, true);
                window.clearTimeout(syncTimer);
                trigger.destroy();
                document.getElementById?.('gesture-video-screenshot-style')?.remove();
            }
        };
    };
})();
