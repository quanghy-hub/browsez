(() => {
    'use strict';

    const ext = globalThis.GestureExtension;

    const createMountedController = () => {
        ext.videoFloating.core.config.loadCfgAsync?.();
        const cleanupSwipeSeek = ext.videoFloating.interactions.installTouchSwipeSeek();
        const cleanupWheelKeyboardSeek = ext.videoFloating.interactions.installWheelKeyboardSeek();
        let controller = null;
        let domReadyHandler = null;
        // Config pushed before the (deferred) top-frame mount must not be dropped: keep the latest
        // and replay it onto the controller as soon as it mounts.
        let pendingConfig = null;
        let hasPendingConfig = false;

        const mountController = () => {
            if (controller) {
                return controller;
            }
            controller = window !== window.top ? ext.videoFloating.createIframeController() : ext.videoFloating.createTopFrameController();
            if (hasPendingConfig) {
                const replay = pendingConfig;
                pendingConfig = null;
                hasPendingConfig = false;
                controller?.onConfigChange?.(replay);
            }
            return controller;
        };

        if (window !== window.top) {
            mountController();
        } else if (document.readyState === 'loading' || !document.body) {
            domReadyHandler = () => {
                domReadyHandler = null;
                mountController();
            };
            document.addEventListener('DOMContentLoaded', domReadyHandler, { once: true });
        } else {
            mountController();
        }

        return {
            onConfigChange(nextConfig) {
                if (controller) {
                    controller.onConfigChange?.(nextConfig);
                } else {
                    pendingConfig = nextConfig;
                    hasPendingConfig = true;
                }
            },
            destroy() {
                if (domReadyHandler) {
                    document.removeEventListener('DOMContentLoaded', domReadyHandler);
                    domReadyHandler = null;
                }
                cleanupSwipeSeek?.();
                cleanupWheelKeyboardSeek?.();
                try {
                    ext.videoFloating.interactions.destroySeekNoticeUI?.();
                } catch {
                    // Notice teardown is best-effort during destroy.
                }
                controller?.destroy?.();
                controller = null;
                pendingConfig = null;
                hasPendingConfig = false;
                window.__gestureVideoFloatingController = null;
            }
        };
    };

    const ensureStarted = () => {
        if (window.__gestureVideoFloatingController) {
            return window.__gestureVideoFloatingController;
        }
        window.__gestureVideoFloatingController = createMountedController();
        return window.__gestureVideoFloatingController;
    };

    ext.features.videoFloating = {
        shouldRun: ({ runtime, getConfig }) => runtime.isHttpPage() && getConfig()?.videoFloating?.enabled !== false,
        init() {
            return ensureStarted();
        }
    };
})();
