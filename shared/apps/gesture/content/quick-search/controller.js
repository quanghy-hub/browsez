(() => {
    const ext = globalThis.GestureExtension;
    const quickSearch = (ext.quickSearch = ext.quickSearch || {});

    quickSearch.createController = ({ tabActions, getConfig }) => {
        const touch = ext.shared.touchCore;
        const selectionCore = ext.shared.selectionCore;
        const { CONFIG, DEFAULT_SETTINGS, QUICK_GLYPHS, IS_ANDROID, buildProviderUrl } = quickSearch;
        const textSessionApi = quickSearch.textSession;
        const imageSessionApi = quickSearch.imageSession;
        const ui = quickSearch.ui;

        let featureConfig = (window.__gestureQuickSearchConfig = getConfig()?.quickSearch || {});

        const getFeatureConfig = () => featureConfig;

        const isEnabled = () => featureConfig.enabled !== false;
        const isImageSearchEnabled = () => isEnabled() && featureConfig.imageSearchEnabled !== false;

        const getLongPressMs = () => {
            const value = featureConfig.imageLongPressMs;
            if (value !== undefined && value !== null && value !== '') {
                const parsed = typeof value === 'number' ? value : Number(value);
                if (Number.isFinite(parsed) && parsed >= 0) {
                    return parsed;
                }
            }
            // Chỉ mặc định khi chưa cấu hình mới khác theo nền tảng (Android giữ 160 ms);
            // giá trị hợp lệ — kể cả 0 — áp dụng thống nhất mọi nền tảng.
            return IS_ANDROID ? 160 : 320;
        };

        let lastFocusedElement = null;
        let lastPointerTarget = null;
        let lastPointerImage = null;
        let pendingPointerEvent = null;
        let pointerMoveFrameId = 0;

        let sessionManager;

        const bubbleManager = quickSearch.createBubbleManager(
            ui,
            getConfig,
            () => sessionManager?.resetHoverTimer(),
            () => sessionManager?.startHoverHideTimer()
        );

        const actions = quickSearch.createActions({
            tabActions,
            hideAllBubbles: bubbleManager.hideAllBubbles,
            clearActiveSelection: () => sessionManager?.clearActiveSelection(),
            suppressSelectionFor: (key, ms) => sessionManager?.suppressSelectionFor(key, ms),
            getSelectionSnapshot: textSessionApi.getSelectionSnapshot,
            getCurrentSelectionKey: () => sessionManager?.getCurrentSelectionKey() || ''
        });

        const actionMenu = quickSearch.createActionMenu({
            CONFIG,
            DEFAULT_SETTINGS,
            QUICK_GLYPHS,
            buildProviderUrl,
            getFeatureConfig,
            actions,
            sessionManager: {
                suppressSelectionFor: (key, ms) => sessionManager?.suppressSelectionFor(key, ms),
                hideTextBubble: bubbleManager.hideTextBubble,
                hideImageBubble: bubbleManager.hideImageBubble
            },
            bubbleManager
        });

        sessionManager = quickSearch.createSessionManager({
            CONFIG,
            IS_ANDROID,
            getFeatureConfig,
            textSessionApi,
            imageSessionApi,
            selectionCore,
            bubbleManager,
            actionMenu
        });

        const onPointerUp = () => {
            if (!isEnabled()) {
                return;
            }
            if (!IS_ANDROID) {
                sessionManager.scheduleSelectionEvaluation();
            }
        };

        const handlePointerMove = (event) => {
            // Cache theo target: pointermove liên tiếp trên cùng phần tử không phải truy vấn DOM lại.
            let image;
            if (event.target === lastPointerTarget) {
                image = lastPointerImage;
            } else {
                image = imageSessionApi.getImageElement(event.target);
                lastPointerTarget = event.target;
                lastPointerImage = image;
            }
            const prevHoverImage = sessionManager.getHoverImage();
            if (image !== prevHoverImage) {
                if (image) {
                    sessionManager.resetHoverTimer();
                } else if (bubbleManager.getImageBubble()) {
                    sessionManager.startHoverHideTimerByImage();
                }
                sessionManager.setHoverImage(image);
                sessionManager.clearHoverTimer();
            }
            if (!image || image === prevHoverImage) {
                return;
            }
            sessionManager.scheduleImageEvaluation(image, event);
        };

        const onPointerMove = (event) => {
            // Bỏ sớm trước mọi DOM query khi tính năng (hoặc image search) tắt,
            // rồi gom các lần di chuyển trong cùng khung hình thành một lần xử lý.
            if (!isImageSearchEnabled()) {
                return;
            }
            pendingPointerEvent = event;
            if (pointerMoveFrameId) {
                return;
            }
            const run = () => {
                pointerMoveFrameId = 0;
                const pending = pendingPointerEvent;
                pendingPointerEvent = null;
                if (pending && isImageSearchEnabled()) {
                    handlePointerMove(pending);
                }
            };
            if (typeof requestAnimationFrame === 'function') {
                pointerMoveFrameId = requestAnimationFrame(run);
            } else {
                run();
            }
        };

        const onPointerDown = (event) => {
            if (!isEnabled()) {
                return;
            }
            if (!bubbleManager.isEventInsideTextBubble(event)) {
                sessionManager.hideTextBubble();
            }
            if (!bubbleManager.isEventInsideImageBubble(event)) {
                sessionManager.hideImageBubble();
            }
        };

        const onScrollOrResize = () => {
            if (!isEnabled()) {
                return;
            }
            sessionManager.syncTextBubbleToSelection();
            sessionManager.syncImageBubble();
        };

        const hasVisibleBubble = () => {
            const isVisible = (bubble) => {
                if (!bubble) {
                    return false;
                }
                const display = bubble.bubble?.style?.display;
                return display === undefined || display === 'block';
            };
            return isVisible(bubbleManager.getTextBubble?.()) || isVisible(bubbleManager.getImageBubble?.());
        };

        const onKeyDown = (event) => {
            if (event.key === 'Escape') {
                if (!hasVisibleBubble()) {
                    return;
                }
                sessionManager.hideAllBubbles();
                const target = lastFocusedElement;
                lastFocusedElement = null;
                try {
                    if (target && target.isConnected !== false && typeof target.focus === 'function') {
                        target.focus();
                    }
                } catch {
                    // Phần tử đã nhớ có thể không focus được nữa; bỏ qua.
                }
            }
        };

        const onFocusIn = (event) => {
            if (!isEnabled()) {
                return;
            }
            const target = event?.target;
            if (!target || bubbleManager.isEventInsideTextBubble(event) || bubbleManager.isEventInsideImageBubble(event)) {
                return;
            }
            // Nhớ phần tử focus ngoài bubble để Escape trả focus về; focus trong bubble không ghi đè.
            if (typeof target.focus === 'function') {
                lastFocusedElement = target;
            }
            if (!isImageSearchEnabled()) {
                return;
            }
            const image = imageSessionApi.getImageElement(target);
            if (image && imageSessionApi.isSearchableImage(image)) {
                sessionManager.evaluateImageCandidate(image, null);
            }
        };

        const onTouchStart = (event) => {
            if (!isEnabled()) {
                return;
            }
            if (
                bubbleManager.isEventInsideTextBubble(event) ||
                bubbleManager.isEventInsideImageBubble(event) ||
                !event.touches ||
                event.touches.length !== 1
            ) {
                return;
            }
            const point = touch.getPrimaryPoint(event);
            if (!point) {
                return;
            }
            const image = imageSessionApi.getImageElement(event.target);
            sessionManager.setTouchCandidate({ x: point.x, y: point.y, image });
            if (
                featureConfig.imageSearchEnabled === false ||
                !(image instanceof HTMLImageElement) ||
                !imageSessionApi.isSearchableImage(image)
            ) {
                return;
            }
            sessionManager.setLongPressTimer(
                () => {
                    // Kiểm tra lại config lúc timer bắn: tính năng có thể đã tắt trong lúc chờ.
                    if (!isImageSearchEnabled()) {
                        sessionManager.clearTouchLongPress();
                        return;
                    }
                    const candidate = sessionManager.getTouchCandidate();
                    if (candidate?.image?.isConnected) {
                        sessionManager.evaluateImageCandidate(candidate.image, { clientX: candidate.x, clientY: candidate.y });
                    }
                },
                getLongPressMs()
            );
        };

        const onTouchMove = (event) => {
            if (!isEnabled()) {
                sessionManager.clearTouchLongPress();
                return;
            }
            if (!sessionManager.getTouchCandidate() || !event.touches || event.touches.length !== 1) {
                sessionManager.clearTouchLongPress();
                return;
            }
            const point = touch.getPrimaryPoint(event);
            if (!point) {
                sessionManager.clearTouchLongPress();
                return;
            }
            if (touch.getDistance(point, sessionManager.getTouchCandidate()) > 18) {
                sessionManager.clearTouchLongPress();
            }
        };

        const onTouchEnd = () => {
            sessionManager.clearTouchLongPress();
            if (!isEnabled()) {
                return;
            }
            if (!IS_ANDROID) {
                sessionManager.scheduleSelectionEvaluationSoon(140);
            }
        };

        const onSelectionChange = () => {
            if (!isEnabled()) {
                return;
            }
            sessionManager.scheduleSelectionEvaluationSoon(120);
        };

        const onPageShow = () => {
            sessionManager.clearTouchLongPress();
            sessionManager.hideAllBubbles();
            sessionManager.clearActiveSelection();
        };

        const eventManager = quickSearch.createEventManager({
            onPointerUp,
            onPointerMove,
            onPointerDown,
            onTouchStart,
            onTouchMove,
            onTouchEnd,
            onTouchCancel: sessionManager.clearTouchLongPress,
            onSelectionChange,
            onKeyDown,
            onPageShow,
            onScrollOrResize,
            onFocusIn,
            hasVisibleBubble
        });

        const controller = {
            onConfigChange(nextConfig) {
                featureConfig = window.__gestureQuickSearchConfig = nextConfig?.quickSearch || featureConfig;
                if (featureConfig.enabled === false) {
                    // Tắt cả tính năng: huỷ long-press đang chờ, thu hồi vùng chọn đang giữ và ẩn bubble,
                    // không đánh giá selection nữa (hide cũng huỷ các timer selection/hover đã lên lịch).
                    sessionManager.clearTouchLongPress();
                    sessionManager.hideAllBubbles();
                    sessionManager.clearActiveSelection();
                    actions.cleanupTranslateBoxes?.();
                    return;
                }
                if (featureConfig.imageSearchEnabled === false) {
                    // Chỉ tắt image search: huỷ long-press/hover ảnh đang chờ, giữ nguyên vùng chọn chữ.
                    sessionManager.clearTouchLongPress();
                    sessionManager.hideImageBubble();
                }
                sessionManager.scheduleSelectionEvaluationSoon(0);
            },
            destroy() {
                if (pointerMoveFrameId && typeof cancelAnimationFrame === 'function') {
                    cancelAnimationFrame(pointerMoveFrameId);
                }
                pointerMoveFrameId = 0;
                pendingPointerEvent = null;
                lastPointerTarget = null;
                lastPointerImage = null;
                lastFocusedElement = null;
                if (typeof actions.destroy === 'function') actions.destroy();
                else actions.cleanupTranslateBoxes?.();
                sessionManager.destroy();
                eventManager.destroy();
                ui.teardown();
                if (window.__gestureQuickSearchController === controller) {
                    window.__gestureQuickSearchController = null;
                }
                window.__gestureQuickSearchMounted = false;
            }
        };
        return controller;
    };
})();
