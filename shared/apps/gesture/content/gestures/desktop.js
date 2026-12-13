(() => {
    const ext = globalThis.GestureExtension;
    const gestures = (ext.gestures = ext.gestures || {});
    const touch = ext.shared.touchCore;
    const { isEditable, isInteractive, getValidLink, dist, openTab, closeCurrentTab, addListenerHelper } = gestures.gestureUtils;
    // Module test cũ thay cả cụm gestureUtils bằng stub không có isUserEvent; fallback giữ nguyên luật
    // (chỉ chặn sự kiện isTrusted === false) để không âm thầm mở khoá hành vi.
    const isUserEvent = gestures.gestureUtils.isUserEvent || ((event) => !!event && event.isTrusted !== false);
    const pager = gestures.desktopPager;
    const longPress = gestures.stateManagers;

    gestures.createDesktopController = (context) => {
        const TOLERANCE = { move: 20 };
        const state = {
            suppressUntil: 0,
            lpFired: false,
            rcHandled: false,
            closeClick: { last: null },
            lp: { timer: null, active: false, x: 0, y: 0 },
            pager: { timer: null, dir: 0, hops: 0 },
            pointer: { active: false, x: 0, y: 0 },
            lastPointerType: '',
            pagerIndicator: null
        };
        const listeners = [];

        const addListener = (target, event, handler, options) => {
            addListenerHelper(listeners, target, event, handler, options);
        };

        const getConfig = () => {
            const cfg = context.getConfig().gestures.desktop;
            if (ext.shared.config.isGestureHostExcluded?.(context.getConfig(), location.hostname)) {
                return { ...cfg, enabled: false };
            }
            return cfg;
        };
        const getForumConfig = () => ext.shared.config.getForumConfig(context.getConfig(), location.host);
        const suppress = (ms = 500) => {
            state.suppressUntil = Date.now() + ms;
        };
        // Shadow-DOM events are retargeted to the host at window; use the real target.
        const realTargetOf = (event) => event.composedPath?.()[0] || event.target;
        const markRcHandled = () => {
            state.rcHandled = true;
            // Reset promptly so a later (e.g. keyboard Menu) contextmenu is not blocked indefinitely.
            setTimeout(() => {
                state.rcHandled = false;
            }, 0);
        };
        const openTabSafe = (...args) => {
            openTab(...args)?.catch?.(() => {});
        };
        const shouldRunPagerForForum = () => {
            const forumConfig = getForumConfig();
            return forumConfig.enabled;
        };
        const updatePointerPosition = (event) => {
            state.pointer.active = true;
            state.pointer.x = event.clientX || 0;
            state.pointer.y = event.clientY || 0;
        };
        const isVideoAtPointer = () => {
            if (!state.pointer.active) return false;
            const helpers = globalThis.GestureExtension?.videoFloating?.helpers;
            return !!helpers?.getSeekableVideoAtPoint?.(state.pointer.x, state.pointer.y, { includeFloating: true });
        };

        const showPagerIcon = (dir, hops, maxHops) => {
            if (!state.pagerIndicator) {
                state.pagerIndicator = document.createElement('div');
                state.pagerIndicator.id = 'gesture-ext-pager';
                (document.body || document.documentElement).appendChild(state.pagerIndicator);
            }

            const isMax = hops > maxHops;
            const icon = isMax ? (dir > 0 ? '⏭' : '⏮') : dir > 0 ? '▶' : '◀';
            const label = isMax ? (dir > 0 ? 'Cuối' : 'Đầu') : `${hops} trang`;
            state.pagerIndicator.textContent = `${icon} ${label}`;
            state.pagerIndicator.classList.add('show');
        };

        const hidePagerIcon = () => {
            state.pagerIndicator?.classList.remove('show');
        };

        const guard = (event) => {
            if (Date.now() < state.suppressUntil) {
                event.preventDefault();
                event.stopPropagation();
                return true;
            }
            return false;
        };

        const { cancelLongPress } = longPress.createLongPressManager(state);

        pager.ensurePagerStyles();

        ['click', 'auxclick'].forEach((eventName) => {
            addListener(
                window,
                eventName,
                (event) => {
                    guard(event);
                },
                true
            );
        });

        addListener(
            window,
            'contextmenu',
            (event) => {
                if (guard(event)) return;
                if (state.lpFired || state.lp.active) {
                    event.preventDefault();
                    event.stopPropagation();
                }
            },
            true
        );

        addListener(
            window,
            'keydown',
            (event) => {
                const cfg = getConfig();
                if (!cfg.enabled || !cfg.pager.enabled) return;
                if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
                if (!isUserEvent(event)) return;
                if (event.defaultPrevented || pager.isOverlayOpen()) return;
                if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                if (!shouldRunPagerForForum()) return;
                // Trong shadow DOM event.target là host, nên lấy phần tử thật ở đầu composed path.
                const realTarget = event.composedPath?.()[0] || event.target;
                if (touch.isExtensionUiTarget(event) || isEditable(realTarget)) return;
                if (realTarget instanceof Element && realTarget.closest('#fvp-container')) return;
                if (isVideoAtPointer()) return;

                const dir = event.key === 'ArrowRight' ? 1 : -1;
                const maxHops = Math.max(1, Number(cfg.pager.hops) || 3);

                event.preventDefault();
                event.stopPropagation();
                clearTimeout(state.pager.timer);
                state.pager.hops = dir !== state.pager.dir ? 1 : event.repeat ? state.pager.hops : Math.min(state.pager.hops + 1, 50);
                state.pager.dir = dir;
                showPagerIcon(dir, state.pager.hops, maxHops);

                const currentDir = dir;
                const currentHops = state.pager.hops;
                state.pager.timer = window.setTimeout(() => {
                    hidePagerIcon();
                    if (state.pager.dir === currentDir && state.pager.hops === currentHops) {
                        state.pager.dir = 0;
                        state.pager.hops = 0;
                    }
                }, 180);

                pager.goPage(dir, Math.min(currentHops, maxHops), currentHops > maxHops);
            },
            // Bubble: trang đã tự xử lý phím (preventDefault) thì pager không can thiệp.
            false
        );

        addListener(
            window,
            'pointerdown',
            (event) => {
                updatePointerPosition(event);
                state.lpFired = false;
                state.lastPointerType = event.pointerType || '';
                const cfg = getConfig();
                if (event.pointerType && event.pointerType !== 'mouse') return;
                if (event.button !== 0) return;
                if (!cfg.enabled || !cfg.lpress.enabled || isEditable(realTargetOf(event))) return;
                if (!isUserEvent(event)) return;

                const link = getValidLink(event);
                if (!link) return;

                cancelLongPress();
                const pointerId = event.pointerId;
                state.lp = {
                    timer: null,
                    active: true,
                    x: event.clientX,
                    y: event.clientY,
                    pointerId,
                    button: event.button,
                    buttons: event.buttons
                };
                state.lp.timer = setTimeout(() => {
                    if (!state.lp.active) return;
                    if (pointerId !== undefined && state.lp.pointerId !== undefined && state.lp.pointerId !== pointerId) return;
                    state.lp.active = false;
                    // Pointer must still be down (left button bit) at fire time.
                    if (state.lp.buttons !== undefined && !(state.lp.buttons & 1)) return;
                    const cfgNow = getConfig();
                    if (!cfgNow.enabled || !cfgNow.lpress.enabled) return;
                    state.lpFired = true;
                    openTabSafe(link.href, cfgNow.lpress.mode, context, suppress);
                }, getConfig().lpress.ms);
            },
            true
        );

        addListener(
            window,
            'pointermove',
            (event) => {
                updatePointerPosition(event);
                if (
                    state.lp.active &&
                    (event.pointerId === undefined || state.lp.pointerId === undefined || event.pointerId === state.lp.pointerId)
                ) {
                    state.lp.buttons = event.buttons;
                }
                if (state.lp.active && dist(event.clientX, event.clientY, state.lp.x, state.lp.y) > TOLERANCE.move) {
                    cancelLongPress();
                }
            },
            true
        );

        ['pointerup', 'pointercancel', 'pointerleave'].forEach((eventName) => {
            addListener(window, eventName, cancelLongPress, true);
        });

        addListener(
            window,
            'click',
            (event) => {
                if (!state.lpFired) return;
                event.preventDefault();
                event.stopPropagation();
                state.lpFired = false;
            },
            true
        );

        addListener(
            window,
            'click',
            (event) => {
                const cfg = getConfig();
                if (!cfg.enabled || !cfg.closeTab?.enabled) return;
                if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                const realTarget = realTargetOf(event);
                if (touch.isExtensionUiTarget(event) || isEditable(realTarget) || isInteractive(realTarget)) return;
                if (!isUserEvent(event)) return;

                const now = Date.now();
                const lastClick = state.closeClick.last;
                const maxMs = Number(cfg.closeTab.ms) || 150;
                if (lastClick && now - lastClick.time <= maxMs && dist(event.clientX, event.clientY, lastClick.x, lastClick.y) <= 32) {
                    event.preventDefault();
                    event.stopPropagation();
                    state.closeClick.last = null;
                    closeCurrentTab(context, suppress);
                    return;
                }

                state.closeClick.last = { x: event.clientX, y: event.clientY, time: now };
            },
            true
        );

        const pageLoadTime = Date.now();
        addListener(
            window,
            'mousedown',
            (event) => {
                state.rcHandled = false;
                if (event.button !== 2 || isEditable(realTargetOf(event))) return;
                if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
                if (!isUserEvent(event)) return;

                const cfg = getConfig();
                const now = Date.now();
                if (now - pageLoadTime < 1000) return;

                const link = getValidLink(event);
                if (link && cfg.enabled && cfg.rclick.enabled) {
                    event.preventDefault();
                    event.stopPropagation();
                    markRcHandled();
                    openTabSafe(link.href, cfg.rclick.mode, context, suppress);
                    return;
                }
            },
            true
        );

        addListener(
            window,
            'contextmenu',
            (event) => {
                if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;

                if (state.rcHandled || guard(event)) {
                    event.preventDefault();
                    event.stopPropagation();
                    return;
                }

                // A touch long-press also fires contextmenu; that case belongs to the mobile
                // controller, so opening here too would open the link twice on Android.
                const pointerType = event.pointerType || state.lastPointerType;
                if ((pointerType && pointerType !== 'mouse') || event.sourceCapabilities?.firesTouchEvents) return;

                const cfg = getConfig();
                if (!cfg.enabled || !cfg.rclick.enabled) return;

                const link = getValidLink(event);
                if (!link) return;
                if (!isUserEvent(event)) return;

                event.preventDefault();
                event.stopPropagation();
                markRcHandled();
                openTabSafe(link.href, cfg.rclick.mode, context, suppress);
            },
            true
        );

        return {
            onConfigChange() {
                const cfg = getConfig();
                if (!cfg.enabled || !cfg.lpress.enabled) cancelLongPress();
            },
            destroy() {
                cancelLongPress();
                clearTimeout(state.pager.timer);
                hidePagerIcon();
                state.pagerIndicator?.remove();
                document.getElementById('gesture-ext-pager-style')?.remove();
                listeners.splice(0).forEach((remove) => remove());
            }
        };
    };
})();
