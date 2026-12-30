(() => {
    const ext = globalThis.GestureExtension;
    const gestures = (ext.gestures = ext.gestures || {});
    const touch = ext.shared.touchCore;
    const { isEditable, isInteractive, getValidLink, dist, openTab, closeCurrentTab, addListenerHelper } = gestures.gestureUtils;
    // Xem gesture-utils.js: chỉ hành động mở/đóng tab khi sự kiện đến từ người dùng thật.
    const isUserEvent = gestures.gestureUtils.isUserEvent || ((event) => !!event && event.isTrusted !== false);
    const scroll = gestures.mobileScroll;
    const stateManagers = gestures.stateManagers;

    gestures.createMobileController = (context) => {
        const TOLERANCE = { move: 20 };
        const listeners = [];
        const state = {
            suppressUntil: 0,
            lpFired: false,
            lpFiredAt: 0,
            lp: { timer: null, active: false, x: 0, y: 0 },
            tap: { start: null, last: null },
            uiCheck: { checked: false, target: null },
            edge: {
                active: false,
                element: null,
                strength: 0,
                start: null,
                lock: null,
                lastY: 0,
                lastTime: 0,
                velocity: 0,
                velocityTime: 0,
                velocityDelta: 0,
                targetScrollTop: 0,
                renderRAF: null,
                renderTime: 0
            },
            momentumRAF: null,
            momentumTime: 0
        };

        const addListener = (target, event, handler, options) => {
            addListenerHelper(listeners, target, event, handler, options);
        };

        const getConfig = () => {
            const cfg = context.getConfig().gestures.mobile;
            if (ext.shared.config.isGestureHostExcluded?.(context.getConfig(), location.hostname)) {
                return { ...cfg, enabled: false };
            }
            return cfg;
        };
        // Snapshot cấu hình cho đường nóng touchmove: chỉ đọc lại khi onConfigChange,
        // tránh getConfig + kiểm tra host-excluded (kèm spread) ở mọi lần di chuyển.
        let configSnapshot = null;
        const refreshConfigSnapshot = () => {
            const cfg = getConfig();
            configSnapshot = {
                enabled: !!cfg.enabled,
                edgeEnabled: !!cfg.edge?.enabled,
                closeTabEnabled: !!cfg.closeTab?.enabled,
                speedMultiplier: Math.max(1, Number(cfg.edge?.speed) || 3)
            };
            return configSnapshot;
        };
        const suppress = (ms = 500) => {
            state.suppressUntil = Date.now() + ms;
        };
        const isMediaTarget = (el) => {
            let node = el;
            if (node?.nodeType === 3) node = node.parentElement;
            if (!node || node.nodeType !== 1) return false;
            const tag = String(node.tagName || '').toUpperCase();
            if (['IMG', 'VIDEO', 'PICTURE', 'FIGURE', 'CANVAS', 'SVG', 'AUDIO', 'EMBED', 'OBJECT'].includes(tag)) return true;
            try {
                return !!node.closest?.('img,video,picture,figure,canvas,svg,audio,embed,object');
            } catch {
                return false;
            }
        };
        const linkHref = (link) => {
            if (!link) return '';
            if (typeof link.href === 'string' && link.href) return link.href;
            const raw = link.getAttribute?.('href') || (typeof link.href?.baseVal === 'string' ? link.href.baseVal : '');
            if (!raw) return '';
            try {
                return new URL(raw, location.href).href;
            } catch {
                return '';
            }
        };
        const findTouchById = (touchList, id) => {
            if (!touchList || id === undefined) return null;
            for (const item of touchList) {
                if (item?.identifier === id) return item;
            }
            return null;
        };
        const hasTouchId = (touchList, id) => !!findTouchById(touchList, id);
        const openTabSafe = (...args) => {
            openTab(...args)?.catch?.(() => {});
        };
        const preventDefaultIfCancelable = (event) => {
            if (event.cancelable) {
                event.preventDefault();
            }
        };

        const guard = (event) => {
            if (Date.now() < state.suppressUntil) {
                preventDefaultIfCancelable(event);
                event.stopPropagation();
                return true;
            }
            return false;
        };

        const {
            stopMomentum,
            stopEdgeRender,
            requestEdgeRender,
            startMomentum,
            clampTargetScrollTop,
            destroy: destroyScrollManager
        } = scroll.createScrollManager(state);
        const { clearTapStart } = stateManagers.createTapManager(state);
        const { cancelLongPress } = stateManagers.createLongPressManager(state);
        const clearUiCheck = () => {
            state.uiCheck.checked = false;
            state.uiCheck.target = null;
        };
        const resetEdgeGesture = () => {
            state.edge.active = false;
            state.edge.velocity = 0;
            state.edge.velocityTime = 0;
            state.edge.velocityDelta = 0;
            state.edge.lock = null;
            stopEdgeRender();
            stopMomentum();
        };

        ['click', 'auxclick'].forEach((eventName) => {
            addListener(window, eventName, guard, true);
        });

        addListener(
            window,
            'contextmenu',
            (event) => {
                // lpFired chỉ chắn contextmenu ngay sau long-press (cửa sổ 1s) và được
                // tiêu thụ sau lần chắn đầu tiên, tránh chắn vô thời hạn các menu khác.
                const lpFresh = state.lpFired && Date.now() - (state.lpFiredAt || 0) <= 1000;
                if (lpFresh || state.lp.active || Date.now() < state.suppressUntil) {
                    preventDefaultIfCancelable(event);
                    event.stopPropagation();
                    if (lpFresh) state.lpFired = false;
                } else if (state.lpFired) {
                    state.lpFired = false;
                }
            },
            true
        );

        addListener(
            window,
            'touchstart',
            (event) => {
                const cfg = getConfig();
                state.lpFired = false;
                state.lpFiredAt = 0;
                stopMomentum();
                if (touch.isExtensionUiTarget(event)) {
                    cancelLongPress();
                    state.edge.active = false;
                    clearUiCheck();
                    return;
                }
                const path = event.composedPath?.() || [];
                const target = path[0] || event.target;
                state.uiCheck.checked = true;
                state.uiCheck.target = event.target ?? null;
                if (!cfg.enabled || isEditable(target)) return;

                if (!event.touches || event.touches.length !== 1) {
                    cancelLongPress();
                    clearTapStart();
                    resetEdgeGesture();
                    return;
                }

                const touchPoint = event.touches[0];
                state.tap.start = {
                    x: touchPoint.clientX,
                    y: touchPoint.clientY,
                    time: Date.now(),
                    target,
                    identifier: touchPoint.identifier,
                    cancelled: false
                };
                const edgeStrength = cfg.edge.enabled ? scroll.getEdgeStrength(touchPoint.clientX, cfg.edge.width, cfg.edge.side) : 0;
                // Không tìm được phần tử cuộn thì không bật edge scroll, để cuộn gốc của trình duyệt hoạt động.
                const edgeElement = edgeStrength > 0 ? scroll.findScrollTarget(path) : null;
                if (edgeElement) {
                    state.edge.active = true;
                    state.edge.element = edgeElement;
                    state.edge.identifier = touchPoint.identifier;
                    // Sàn độ mạnh 0.35: chạm ở rìa ngoài vùng edge vẫn cuộn ở tốc độ tối thiểu
                    // thay vì gần như đứng yên vì độ mạnh tuyến tính về 0 ở biên vùng.
                    state.edge.strength = Math.max(edgeStrength, 0.35);
                    state.edge.start = { x: touchPoint.clientX, y: touchPoint.clientY };
                    state.edge.lock = null;
                    state.edge.lastY = touchPoint.clientY;
                    state.edge.lastTime = Date.now();
                    state.edge.velocity = 0;
                    state.edge.velocityTime = 0;
                    state.edge.velocityDelta = 0;
                    state.edge.targetScrollTop = edgeElement.scrollTop;
                }

                if (!cfg.lpress.enabled) return;
                if (!isUserEvent(event)) return;
                const link = getValidLink(event);
                if (!link) return;

                cancelLongPress();
                const touchId = touchPoint.identifier;
                state.lp = {
                    timer: null,
                    active: true,
                    x: touchPoint.clientX,
                    y: touchPoint.clientY,
                    pointerId: touchId,
                    identifier: touchId
                };
                state.lp.timer = setTimeout(() => {
                    if (!state.lp.active) return;
                    if (touchId !== undefined && state.lp.identifier !== undefined && state.lp.identifier !== touchId) return;
                    state.lp.active = false;
                    const cfgNow = getConfig();
                    if (!cfgNow.enabled || !cfgNow.lpress.enabled) return;
                    const href = linkHref(link);
                    if (!href || !/^https?:/i.test(href)) return;
                    state.lpFired = true;
                    state.lpFiredAt = Date.now();
                    openTabSafe(href, cfgNow.lpress.mode, context, suppress);
                }, Number(cfg.lpress.ms) || 500);
            },
            // Never cancels: long-press and tap tracking only read the touch.
            { capture: true, passive: true }
        );

        const onTouchMove = (event) => {
            const snapshot = configSnapshot || refreshConfigSnapshot();
            if (!snapshot.enabled || (!state.lp.active && !state.edge.active && !state.tap.start)) {
                return;
            }
            const needsUiCheck = !state.uiCheck.checked || (event.target && event.target !== state.uiCheck.target);
            if (needsUiCheck && touch.isExtensionUiTarget(event)) {
                cancelLongPress();
                resetEdgeGesture();
                clearTapStart();
                clearUiCheck();
                return;
            }
            const touchList = event.touches;
            if (!touchList) {
                clearTapStart();
                return;
            }
            // Từ hai ngón tay trở lên (pinch): huỷ edge-scroll/long-press/tap của ngón đang
            // được theo dõi, không để ngón còn lại sau khi một ngón nhấc lên nối tiếp edge cũ.
            // Touchmove của ngón lạ (id không khớp) không được huỷ cử chỉ của ngón đang theo dõi.
            // Phần touchmove ngón đầu đã preventDefault trước khi ngón hai chạm đất thì không undo được.
            if (touchList.length !== 1) {
                const tracksTouchInList = (trackedId) => trackedId === undefined || !!findTouchById(touchList, trackedId);
                if (state.lp.active && tracksTouchInList(state.lp.identifier)) cancelLongPress();
                if (state.edge.active && tracksTouchInList(state.edge.identifier)) resetEdgeGesture();
                clearTapStart();
                return;
            }

            if (state.lp.active) {
                const lpTouch =
                    state.lp.identifier !== undefined
                        ? findTouchById(touchList, state.lp.identifier)
                        : touchList.length === 1
                          ? touchList[0]
                          : null;
                if (lpTouch && dist(lpTouch.clientX, lpTouch.clientY, state.lp.x, state.lp.y) > TOLERANCE.move) {
                    cancelLongPress();
                }
            }

            const edge = state.edge;
            const edgeTouch =
                edge.active &&
                touchList.length === 1 &&
                (edge.identifier !== undefined ? findTouchById(touchList, edge.identifier) : touchList[0]);

            if (!edge.active || !edgeTouch) {
                // Chỉ huỷ tap khi di chuyển thật (>12px) hoặc đa ngón tay; rung nhẹ dưới
                // ngưỡng vẫn giữ để double-tap đóng tab hoạt động.
                if (state.tap.start) {
                    if (touchList.length !== 1) {
                        clearTapStart();
                    } else {
                        const tapTouch =
                            state.tap.start.identifier !== undefined
                                ? findTouchById(touchList, state.tap.start.identifier)
                                : touchList[0];
                        if (tapTouch && dist(tapTouch.clientX, tapTouch.clientY, state.tap.start.x, state.tap.start.y) > 12) {
                            clearTapStart();
                        }
                    }
                }
                return;
            }

            const touchPoint = edgeTouch;
            // Khóa hướng khi đã đi đủ 8px: vuốt ngang thì nhả cho OS (back gesture), vuốt dọc thì giữ đến hết cử chỉ.
            let justLockedY = false;
            if (!edge.lock) {
                const moveX = Math.abs(touchPoint.clientX - edge.start.x);
                const moveY = Math.abs(touchPoint.clientY - edge.start.y);
                if (moveX + moveY >= 8) {
                    edge.lock = moveX > moveY * 1.4 ? 'x' : 'y';
                    justLockedY = edge.lock === 'y';
                }
            }
            if (edge.lock === 'x') {
                edge.active = false;
                clearTapStart();
                return;
            }
            // Chưa khoá hướng (chưa đủ 8px): không cuộn dọc, không preventDefault, để OS
            // tự xử lý các cử chỉ ngang sớm ở mép.
            if (edge.lock !== 'y') {
                edge.lastY = touchPoint.clientY;
                edge.lastTime = Date.now();
                return;
            }
            // Nếu trình duyệt đã bắt đầu cuộn gốc trước khi kịp khóa 8px, touchmove sẽ có
            // cancelable === false. Nhả lại cho cuộn gốc thay vì để JS scrollTop đánh nhau với compositor.
            if (event.cancelable === false) {
                resetEdgeGesture();
                return;
            }

            if (justLockedY && edge.element) {
                // Trước khi khóa hướng, trình duyệt đã tự cuộn native vài px đầu; neo lại đích
                // theo scrollTop hiện tại, nếu không bước đầu lại giật ngược về mốc touchstart.
                edge.targetScrollTop = edge.element.scrollTop;
            }
            const deltaY = edge.lastY - touchPoint.clientY;
            const now = Date.now();

            const speedMultiplier = (configSnapshot || refreshConfigSnapshot()).speedMultiplier;
            // Độ mạnh lấy lúc touchstart: ngón tay trôi khỏi mép giữa chừng vẫn cuộn tiếp.
            const scrollDelta = deltaY * edge.strength * speedMultiplier;
            // Kẹp theo max đã cache của scroll-manager (chỉ đọc lại khi vượt đáy đã cache);
            // clampScrollTop cũ đọc scrollHeight/clientHeight ở mọi touchmove, gây layout thrash.
            edge.targetScrollTop =
                typeof clampTargetScrollTop === 'function' && edge.element
                    ? clampTargetScrollTop(edge.targetScrollTop + scrollDelta, edge.element)
                    : edge.targetScrollTop + scrollDelta;
            requestEdgeRender();

            // Vận tốc momentum đo trên cửa sổ ≥8ms rồi làm mượt EWMA: mẫu tức thời theo từng
            // event dùng khoảng cách thời gian 1ms của Date.now(), cho spike giả hàng nghìn px/s.
            edge.velocityDelta = (edge.velocityDelta || 0) + scrollDelta;
            if (!edge.velocityTime) {
                edge.velocityTime = now;
                edge.velocityDelta = 0;
            } else if (now - edge.velocityTime >= 8) {
                const instantVelocity = (edge.velocityDelta * 1000) / (now - edge.velocityTime);
                edge.velocity = edge.velocity ? edge.velocity * 0.65 + instantVelocity * 0.35 : instantVelocity;
                edge.velocityTime = now;
                edge.velocityDelta = 0;
            }
            edge.lastY = touchPoint.clientY;
            edge.lastTime = now;

            if (state.tap.start && dist(touchPoint.clientX, touchPoint.clientY, state.tap.start.x, state.tap.start.y) > 12) {
                state.tap.start.cancelled = true;
            }

            preventDefaultIfCancelable(event);
        };

        // Non-passive chỉ khi edge scroll bật. Tắt thì passive, để Android không phải chờ main thread ở mọi lần cuộn.
        const touchMoveListeners = [];
        let touchMoveActive = null;
        const syncTouchMoveListener = () => {
            const snapshot = refreshConfigSnapshot();
            const active = !!(snapshot.enabled && snapshot.edgeEnabled);
            if (active === touchMoveActive) return;
            touchMoveActive = active;
            if (!active) state.edge.active = false;
            touchMoveListeners.splice(0).forEach((remove) => remove());
            addListenerHelper(
                touchMoveListeners,
                window,
                'touchmove',
                onTouchMove,
                active ? { capture: true, passive: false } : { capture: true, passive: true }
            );
        };
        syncTouchMoveListener();

        const onTouchEnd = (event) => {
            const matchesId = (trackedId) =>
                trackedId === undefined || !event.changedTouches || hasTouchId(event.changedTouches, trackedId);
            // Còn ngón khác đang chạm (pinch dở): chỉ huỷ theo dõi khi ngón kết thúc chính là
            // ngón đang được theo dõi; ngón lạ nhấc lên thì giữ nguyên long-press/edge/tap của
            // ngón còn lại. Không đánh giá double-tap khi vẫn còn ngón chạm.
            if (event.touches && event.touches.length > 0) {
                if (state.lp.active && matchesId(state.lp.identifier)) cancelLongPress();
                if (state.edge.active && matchesId(state.edge.identifier)) resetEdgeGesture();
                if (state.tap.start && matchesId(state.tap.start.identifier)) clearTapStart();
                return;
            }
            clearUiCheck();

            if (state.lp.active && matchesId(state.lp.identifier)) {
                cancelLongPress();
            }
            if (state.edge.active && matchesId(state.edge.identifier)) {
                state.edge.active = false;
                const velocityAge = Date.now() - (state.edge.velocityTime || 0);
                if (Math.abs(state.edge.velocity) > 120 && velocityAge <= 120) {
                    startMomentum(state.edge.velocity);
                }
                state.edge.velocity = 0;
                state.edge.velocityTime = 0;
                state.edge.velocityDelta = 0;
            }

            const start = state.tap.start;
            if (!start || !matchesId(start.identifier)) {
                return;
            }
            clearTapStart();
            if (start.cancelled || Date.now() - start.time > 250) {
                return;
            }

            const cfg = getConfig();
            if (!cfg.enabled || !cfg.closeTab?.enabled) return;

            const target = start.target;
            if (isEditable(target) || isInteractive(target)) {
                return;
            }
            const hasSelection = (() => {
                try {
                    const sel = globalThis.getSelection?.() || document.getSelection?.();
                    return !!sel && !sel.isCollapsed;
                } catch {
                    return false;
                }
            })();
            const isTextNodeTarget = (() => {
                if (!target) return false;
                if (target.nodeType === 3) return true;
                const children = target.childNodes;
                if (children) {
                    for (const child of children) {
                        if (child?.nodeType === 3 && String(child.nodeValue || '').trim()) return true;
                    }
                }
                return false;
            })();
            if (hasSelection || isTextNodeTarget || isMediaTarget(target)) {
                state.tap.last = null;
                return;
            }
            if (!isUserEvent(event)) return;

            const now = Date.now();
            const lastTap = state.tap.last;
            const maxMs = Number(cfg.closeTab.ms) || 150;
            if (lastTap && now - lastTap.time <= maxMs && dist(start.x, start.y, lastTap.x, lastTap.y) <= 40) {
                preventDefaultIfCancelable(event);
                event.stopPropagation();
                state.tap.last = null;
                closeCurrentTab(context, suppress);
                return;
            }

            state.tap.last = { x: start.x, y: start.y, time: now };
        };

        // Non-passive chỉ khi double-tap closeTab bật (nơi duy nhất cần preventDefault ở touchend);
        // còn lại passive để trình duyệt không phải chờ main thread, giống touchmove ở trên.
        const touchEndListeners = [];
        let touchEndActive = null;
        const syncTouchEndListener = () => {
            const snapshot = refreshConfigSnapshot();
            const active = !!(snapshot.enabled && snapshot.closeTabEnabled);
            if (active === touchEndActive) return;
            touchEndActive = active;
            touchEndListeners.splice(0).forEach((remove) => remove());
            addListenerHelper(
                touchEndListeners,
                window,
                'touchend',
                onTouchEnd,
                active ? { capture: true, passive: false } : { capture: true, passive: true }
            );
        };
        syncTouchEndListener();

        addListener(
            window,
            'touchcancel',
            (event) => {
                const matchesId = (trackedId) =>
                    trackedId === undefined || !event?.changedTouches || hasTouchId(event.changedTouches, trackedId);
                if (state.lp.active && matchesId(state.lp.identifier)) {
                    cancelLongPress();
                }
                if (!event?.changedTouches || matchesId(state.edge.identifier)) {
                    resetEdgeGesture();
                }
                if (state.tap.start && matchesId(state.tap.start.identifier)) {
                    clearTapStart();
                }
                if (!event?.touches || event.touches.length === 0) {
                    clearUiCheck();
                }
            },
            { capture: true, passive: true }
        );

        const cancelOnInterrupt = () => {
            cancelLongPress();
            resetEdgeGesture();
            clearTapStart();
            clearUiCheck();
        };
        if (typeof window?.addEventListener === 'function') {
            addListener(window, 'blur', cancelOnInterrupt);
        }
        if (typeof document?.addEventListener === 'function') {
            addListener(document, 'visibilitychange', () => {
                if (document.hidden) cancelOnInterrupt();
            });
        }

        return {
            onConfigChange() {
                const snapshot = refreshConfigSnapshot();
                syncTouchMoveListener();
                syncTouchEndListener();
                // Tắt giữa cử chỉ: dừng các RAF đã xếp hàng (edge render/momentum) và
                // long-press đang chờ, không chỉ đổi trạng thái listener.
                if (!snapshot.enabled) {
                    resetEdgeGesture();
                    cancelLongPress();
                } else if (!snapshot.edgeEnabled) {
                    resetEdgeGesture();
                }
            },
            destroy() {
                cancelLongPress();
                destroyScrollManager?.();
                state.edge.active = false;
                state.edge.element = null;
                state.edge.velocity = 0;
                state.edge.velocityTime = 0;
                state.edge.lock = null;
                clearTapStart();
                clearUiCheck();
                touchMoveListeners.splice(0).forEach((remove) => remove());
                touchEndListeners.splice(0).forEach((remove) => remove());
                listeners.splice(0).forEach((remove) => remove());
            }
        };
    };
})();
