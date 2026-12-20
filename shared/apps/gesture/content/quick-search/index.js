(() => {
    const ext = globalThis.GestureExtension;

    ext.features.quickSearch = {
        shouldRun: ({ runtime, getConfig }) => window.top === window && runtime.isHttpPage() && getConfig()?.quickSearch?.enabled !== false,
        init: ({ tabActions, getConfig }) => {
            if (window.__gestureQuickSearchMounted) {
                return {
                    onConfigChange(nextConfig) {
                        // Uỷ quyền cho controller thật duy nhất để chạy đúng nhánh dọn dẹp khi tắt tính năng.
                        const controller = window.__gestureQuickSearchController;
                        if (controller?.onConfigChange) {
                            controller.onConfigChange(nextConfig);
                        } else {
                            window.__gestureQuickSearchConfig = nextConfig?.quickSearch || window.__gestureQuickSearchConfig || {};
                        }
                    },
                    destroy() {}
                };
            }

            let controller;
            try {
                controller = ext.quickSearch.createController({ tabActions, getConfig });
            } catch (error) {
                // Không để cờ mounted bị nhiễm độc: lần init sau phải thử tạo controller lại được.
                window.__gestureQuickSearchMounted = false;
                window.__gestureQuickSearchController = null;
                throw error;
            }
            window.__gestureQuickSearchController = controller;
            window.__gestureQuickSearchMounted = true;
            return controller;
        }
    };
})();
