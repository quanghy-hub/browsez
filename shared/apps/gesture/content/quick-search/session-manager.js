(() => {
    const ext = globalThis.GestureExtension;
    const quickSearch = (ext.quickSearch = ext.quickSearch || {});

    quickSearch.createSessionManager = ({
        CONFIG,
        IS_ANDROID,
        getFeatureConfig,
        textSessionApi,
        imageSessionApi,
        selectionCore,
        bubbleManager,
        actionMenu
    }) => {
        const state = {
            textSession: null,
            imageSession: null,
            hoverImage: null,
            touchCandidate: null,
            suppressSelectionKey: '',
            suppressSelectionUntil: 0
        };

        const timers = {
            selection: 0,
            hover: 0,
            hide: 0,
            longPress: 0,
            selectionCleanup: 0
        };

        const suppressSelectionFor = (selectionKey, ms = CONFIG.suppressSelectionMs) => {
            state.suppressSelectionKey = selectionKey || '';
            state.suppressSelectionUntil = Date.now() + ms;
        };

        const clearSuppressedSelectionIfExpired = () => {
            if (state.suppressSelectionUntil && state.suppressSelectionUntil <= Date.now()) {
                state.suppressSelectionKey = '';
                state.suppressSelectionUntil = 0;
            }
        };

        const runSelectionCleanup = (expected = null) => {
            try {
                const activeElement = document.activeElement;
                if (expected) {
                    // Retry chỉ dọn lại đúng ô đã chụp cùng selection gốc: người dùng đã focus ô khác
                    // hoặc tự chọn chữ mới trong lúc chờ thì không cướp focus/giữ nguyên selection đó.
                    if (activeElement !== expected.element) return;
                    if (
                        expected.selectionStart !== null &&
                        (activeElement.selectionStart !== expected.selectionStart || activeElement.selectionEnd !== expected.selectionEnd)
                    ) {
                        return;
                    }
                }
                // Chỉ ô nhập mới được thu gọn selection và blur; focus ở nút/link khác của trang thì giữ nguyên.
                if (activeElement instanceof HTMLInputElement || activeElement instanceof HTMLTextAreaElement) {
                    const hasRange = typeof activeElement.selectionStart === 'number' && typeof activeElement.selectionEnd === 'number';
                    if (hasRange && activeElement.selectionStart !== activeElement.selectionEnd) {
                        activeElement.setSelectionRange(activeElement.selectionEnd, activeElement.selectionEnd);
                    }
                    activeElement.blur();
                }
                window.getSelection?.()?.removeAllRanges();
                document.getSelection?.()?.removeAllRanges();
            } catch {
                // Ignore selection cleanup failures on restrictive pages.
            }
        };

        const captureCleanupTarget = () => {
            try {
                const element = document.activeElement;
                if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
                    return {
                        element,
                        selectionStart: typeof element.selectionStart === 'number' ? element.selectionStart : null,
                        selectionEnd: typeof element.selectionEnd === 'number' ? element.selectionEnd : null
                    };
                }
            } catch {
                // Trang hạn chế: không chụp được target thì retry bỏ qua thay vì blur bừa.
            }
            return null;
        };

        const clearActiveSelection = () => {
            window.clearTimeout(timers.selectionCleanup);
            const expected = captureCleanupTarget();
            runSelectionCleanup();
            timers.selectionCleanup = window.setTimeout(() => {
                if (expected) runSelectionCleanup(expected);
                timers.selectionCleanup = window.setTimeout(() => {
                    if (expected) runSelectionCleanup(expected);
                }, CONFIG.selectionCleanupRetryMs);
            }, CONFIG.selectionCleanupDelayMs);
        };

        const hideTextBubble = () => {
            window.clearTimeout(timers.selection);
            bubbleManager.hideTextBubble();
            state.textSession = null;
        };

        const hideImageBubble = () => {
            window.clearTimeout(timers.hover);
            window.clearTimeout(timers.hide);
            bubbleManager.hideImageBubble();
            state.imageSession = null;
            if (state.hoverImage && !state.hoverImage.isConnected) {
                state.hoverImage = null;
            }
        };

        const hideAllBubbles = () => {
            hideTextBubble();
            hideImageBubble();
        };

        const resetHoverTimer = () => {
            window.clearTimeout(timers.hide);
        };

        const startHoverHideTimer = () => {
            timers.hide = window.setTimeout(() => {
                if (!state.hoverImage?.matches(':hover')) {
                    hideImageBubble();
                }
            }, CONFIG.hideDelay);
        };

        const startHoverHideTimerByImage = () => {
            if (state.imageSession) {
                window.clearTimeout(timers.hide);
                timers.hide = window.setTimeout(() => {
                    if (!bubbleManager.getImageBubble()?.bubble?.matches(':hover')) {
                        hideImageBubble();
                    }
                }, CONFIG.hideDelay);
            }
        };

        const updateTextSession = (snapshot) => {
            if (!snapshot?.text) {
                hideTextBubble();
                return;
            }

            clearSuppressedSelectionIfExpired();
            if (
                state.suppressSelectionUntil > Date.now() &&
                (state.suppressSelectionKey === '*' || (snapshot.key && state.suppressSelectionKey === snapshot.key))
            ) {
                hideTextBubble();
                return;
            }

            // Selection/vị trí không đổi thì giữ nguyên bubble: show lại vô ích sẽ rebuild nút + favicon.
            if (
                state.textSession &&
                state.textSession.text === snapshot.text &&
                state.textSession.key === snapshot.key &&
                state.textSession.x === snapshot.x &&
                state.textSession.y === snapshot.y
            ) {
                return;
            }
            const selection = window.getSelection?.();
            const anchorNode = selection?.anchorNode || null;
            state.textSession = { text: snapshot.text, key: snapshot.key, x: snapshot.x, y: snapshot.y, anchorNode };
            actionMenu.showTextActions(state.textSession);
        };

        const syncTextBubbleToSelection = () => {
            if (getFeatureConfig().enabled === false) {
                hideTextBubble();
                return;
            }
            const session = state.textSession;
            if (!session) {
                return;
            }
            const snapshot = textSessionApi.getSelectionSnapshot();
            if (!snapshot || snapshot.key !== session.key || snapshot.text !== session.text) {
                hideTextBubble();
                return;
            }
            state.textSession = { ...session, x: snapshot.x, y: snapshot.y };
            bubbleManager.getTextBubble()?.reposition(snapshot.x, snapshot.y);
        };

        const updateImageSession = (image, anchor, url) => {
            if (!(image instanceof HTMLImageElement) || !url || !anchor) {
                hideImageBubble();
                return;
            }
            if (
                state.imageSession &&
                state.imageSession.image === image &&
                state.imageSession.url === url &&
                state.imageSession.x === anchor.x &&
                state.imageSession.y === anchor.y
            ) {
                return;
            }
            state.imageSession = { image, url, x: anchor.x, y: anchor.y };
            actionMenu.showImageActions(state.imageSession);
        };

        const syncImageBubble = () => {
            const featureCfg = getFeatureConfig();
            if (featureCfg.enabled === false || featureCfg.imageSearchEnabled === false) {
                hideImageBubble();
                return;
            }
            const session = state.imageSession;
            if (!session?.image?.isConnected) {
                state.hoverImage = null;
                hideImageBubble();
                return;
            }
            const anchor = imageSessionApi.getImageAnchor(session.image);
            const url = imageSessionApi.resolveImageUrl(session.image);
            if (!anchor || !url) {
                hideImageBubble();
                return;
            }
            // SPA recycled this <img> to a new src: the open bubble's buttons close over the
            // old session object, so re-show actions with a fresh session instead of only
            // repositioning (otherwise Lens/Save/OCR/Copy act on the previous image).
            if (url !== session.url) {
                updateImageSession(session.image, anchor, url);
                return;
            }
            state.imageSession = { ...session, url, x: anchor.x, y: anchor.y };
            bubbleManager.getImageBubble()?.reposition(anchor.x, anchor.y);
        };

        const evaluateSelection = () => {
            // Gate theo config hiện hành: tắt tính năng là không bao giờ hiện bubble.
            if (getFeatureConfig().enabled === false) {
                hideAllBubbles();
                return;
            }
            if (selectionCore.isEditableTarget(document.activeElement)) {
                hideTextBubble();
                return;
            }
            const snapshot = textSessionApi.getSelectionSnapshot();
            if (!snapshot) {
                state.suppressSelectionKey = '';
                state.suppressSelectionUntil = 0;
                hideTextBubble();
                return;
            }
            updateTextSession(snapshot);
        };

        const scheduleSelectionEvaluation = (delay) => {
            // ?? giữ config 0 hợp lệ; chỉ thiếu/sai thì mới về mặc định 300.
            const raw = delay ?? getFeatureConfig().selectionDelay ?? 300;
            const parsed = Number(raw);
            const ms = Number.isFinite(parsed) && parsed >= 0 ? parsed : 300;
            window.clearTimeout(timers.selection);
            timers.selection = window.setTimeout(evaluateSelection, ms);
        };

        const scheduleSelectionEvaluationSoon = (delay = 80) => {
            // Keep a short debounce on Android so dragging selection handles does not thrash the bubble.
            scheduleSelectionEvaluation(IS_ANDROID ? Math.max(150, delay) : delay);
        };

        const evaluateImageCandidate = (image, event = null) => {
            const featureCfg = getFeatureConfig();
            if (featureCfg.enabled === false || featureCfg.imageSearchEnabled === false) {
                hideImageBubble();
                return;
            }
            if (!imageSessionApi.isSearchableImage(image)) {
                hideImageBubble();
                return;
            }
            const url = imageSessionApi.resolveImageUrl(image);
            const anchor = imageSessionApi.getImageAnchor(image, event);
            if (!url || !anchor) {
                hideImageBubble();
                return;
            }
            updateImageSession(image, anchor, url);
        };

        const scheduleImageEvaluation = (image, event) => {
            window.clearTimeout(timers.hover);
            timers.hover = window.setTimeout(
                () => {
                    evaluateImageCandidate(image, event);
                },
                IS_ANDROID ? 0 : CONFIG.hoverDelay
            );
        };

        const clearTouchLongPress = () => {
            window.clearTimeout(timers.longPress);
            state.touchCandidate = null;
        };

        const setHoverImage = (image) => {
            state.hoverImage = image;
        };

        const getHoverImage = () => state.hoverImage;

        const clearHoverTimer = () => {
            window.clearTimeout(timers.hover);
        };

        const setTouchCandidate = (candidate) => {
            state.touchCandidate = candidate;
        };

        const getTouchCandidate = () => state.touchCandidate;

        const setLongPressTimer = (handler, ms) => {
            window.clearTimeout(timers.longPress);
            timers.longPress = window.setTimeout(handler, ms);
        };

        const getCurrentSelectionKey = () => state.textSession?.key || '';

        const destroy = () => {
            window.clearTimeout(timers.selection);
            window.clearTimeout(timers.hover);
            window.clearTimeout(timers.hide);
            window.clearTimeout(timers.longPress);
            window.clearTimeout(timers.selectionCleanup);
            hideAllBubbles();
            state.textSession = null;
            state.imageSession = null;
            state.hoverImage = null;
            state.touchCandidate = null;
            state.suppressSelectionKey = '';
            state.suppressSelectionUntil = 0;
        };

        return {
            suppressSelectionFor,
            clearActiveSelection,
            hideTextBubble,
            hideImageBubble,
            hideAllBubbles,
            resetHoverTimer,
            startHoverHideTimer,
            startHoverHideTimerByImage,
            syncTextBubbleToSelection,
            syncImageBubble,
            scheduleSelectionEvaluation,
            scheduleSelectionEvaluationSoon,
            evaluateImageCandidate,
            scheduleImageEvaluation,
            clearTouchLongPress,
            setHoverImage,
            getHoverImage,
            clearHoverTimer,
            setTouchCandidate,
            getTouchCandidate,
            setLongPressTimer,
            getCurrentSelectionKey,
            destroy
        };
    };
})();
