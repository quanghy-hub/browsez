(() => {
    'use strict';

    const ext = globalThis.GestureExtension;

    const createMountedController = () => {
        ext.videoFloating.core.config.loadCfgAsync?.();
        const cleanupSwipeSeek = ext.videoFloating.interactions.installTouchSwipeSeek();
        const cleanupWheelKeyboardSeek = ext.videoFloating.interactions.installWheelKeyboardSeek();
        let controller = null;
        let domReadyHandler = null;

        const mountController = () => {
            if (controller) {
                return controller;
            }
            controller = window !== window.top ? ext.videoFloating.createIframeController() : ext.videoFloating.createTopFrameController();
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

        const handle = {
            onConfigChange(nextConfig) {
                controller?.onConfigChange?.(nextConfig);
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
                if (window.__gestureVideoFloatingController === handle) {
                    window.__gestureVideoFloatingController = null;
                }
            }
        };
        return handle;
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
