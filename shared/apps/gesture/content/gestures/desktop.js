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
            lpFiredAt: 0,
            rcHandled: false,
            rcHandledAt: 0,
            closeClick: { last: null },
            lp: { timer: null, active: false, x: 0, y: 0 },
            pager: { timer: null, dir: 0, hops: 0 },
            pointer: { active: false, x: 0, y: 0 },
            lastPointerType: '',
            lastPointerTypeAt: 0,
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
            // Latch tới pointerdown tiếp theo: contextmenu đến muộn (giữ chuột phải) không mở tab thứ hai.
            state.rcHandled = true;
            state.rcHandledAt = Date.now();
        };
        const clearRcHandled = () => {
            state.rcHandled = false;
            state.rcHandledAt = 0;
        };
        const hasNonCollapsedSelection = () => {
            try {
                const selection = globalThis.getSelection?.() || document.getSelection?.();
                return !!selection && !selection.isCollapsed;
            } catch {
                return false;
            }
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
        const isTextTarget = (el) => {
            if (!el) return false;
            if (el.nodeType === 3) return true;
            const children = el.childNodes;
            if (children) {
                for (const child of children) {
                    if (child?.nodeType === 3 && String(child.nodeValue || '').trim()) return true;
                }
            }
            return false;
        };
        const linkHref = (link) => {
            if (!link) return '';
            if (typeof link.href === 'string' && link.href) return link.href;
            const raw = link.getAttribute?.('href') || (typeof link.href?.baseVal === 'string' ? link.href.baseVal : '');
            try {
                return raw ? new URL(raw, location.href).href : '';
            } catch {
                return '';
            }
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
                state.pagerIndicator.setAttribute?.('aria-live', 'polite');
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

        const resetPagerState = () => {
            clearTimeout(state.pager.timer);
            state.pager.timer = null;
            state.pager.dir = 0;
            state.pager.hops = 0;
            hidePagerIcon();
            state.pagerIndicator?.remove();
            state.pagerIndicator = null;
            document.getElementById('gesture-ext-pager-style')?.remove();
        };

        const resetAllState = () => {
            cancelLongPress();
            resetPagerState();
            state.lpFired = false;
            state.lpFiredAt = 0;
            clearRcHandled();
            state.closeClick.last = null;
            state.suppressUntil = 0;
        };

        if (getConfig().enabled && getConfig().pager?.enabled) pager.ensurePagerStyles();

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
                // lpFired chỉ chắn contextmenu trong cửa sổ 1s (như mobile) và được tiêu thụ
                // sau lần chắn đầu tiên, tránh chắn vô thời hạn khi người dùng thả chuột ngoài cửa sổ.
                const lpFresh = state.lpFired && Date.now() - (state.lpFiredAt || 0) <= 1000;
                if (lpFresh || state.lp.active) {
                    event.preventDefault();
                    event.stopPropagation();
                    if (lpFresh) {
                        state.lpFired = false;
                        state.lpFiredAt = 0;
                    }
                } else if (state.lpFired) {
                    state.lpFired = false;
                    state.lpFiredAt = 0;
                }
            },
            true
        );

        // Vùng overflow-x cuộn được (kể cả có tabindex) giữ ArrowLeft/Right của chính nó:
        // pager không được cướp phím ở đó. body/html là vùng cuộn của trang thì pager vẫn chạy.
        const isInHorizontallyScrollableRegion = (event) => {
            const path = event.composedPath?.() || [event.target];
            for (const node of path) {
                if (!(node instanceof Element)) continue;
                const tag = String(node.tagName || '').toUpperCase();
                if (tag === 'BODY' || tag === 'HTML') continue;
                const hasScrollableBox =
                    typeof node.scrollWidth === 'number' && typeof node.clientWidth === 'number' && node.scrollWidth > node.clientWidth + 1;
                if (!hasScrollableBox) continue;
                const getOverflowX = () => {
                    try {
                        return typeof getComputedStyle === 'function' ? getComputedStyle(node).overflowX || '' : '';
                    } catch {
                        return '';
                    }
                };
                const overflowX = getOverflowX();
                const scrollableOverflow = overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay';
                // tabIndex alone is not proof of scrollability: require an actual scrollable
                // overflow style too (hasScrollableBox above already requires real overflow).
                if (scrollableOverflow) return true;
            }
            return false;
        };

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
                if (hasNonCollapsedSelection()) return;
                // Slider/tablist/carousel dùng ArrowLeft/Right của riêng chúng.
                try {
                    if (
                        realTarget instanceof Element &&
                        realTarget.closest('[role="slider"], [role="tablist"], [role="tree"], [role="grid"], [role="treegrid"], [role="listbox"], [role="spinbutton"]')
                    )
                        return;
                } catch {
                    // closest không hỗ trợ selector: rơi xuống kiểm tra role ở path.
                }
                for (const node of event.composedPath?.() || [realTarget]) {
                    const role = node?.getAttribute?.('role');
                    if (role === 'slider' || role === 'tablist' || role === 'tree' || role === 'grid' || role === 'treegrid' || role === 'listbox' || role === 'spinbutton') return;
                    if (node?.getAttribute?.('aria-roledescription') === 'carousel') return;
                }
                if (isInHorizontallyScrollableRegion(event)) return;
                if (isVideoAtPointer()) return;

                const dir = event.key === 'ArrowRight' ? 1 : -1;
                const maxHops = Math.max(1, Number(cfg.pager.hops) || 3);

                event.preventDefault();
                event.stopPropagation();
                // Key-repeat khi giữ phím không cộng hop: chỉ gia hạn debounce, tránh
                // giữ phím ~0.5s là overshoot tới trang First/Last.
                if (!event.repeat) {
                    clearTimeout(state.pager.timer);
                    state.pager.hops = dir !== state.pager.dir ? 1 : Math.min(state.pager.hops + 1, 50);
                    state.pager.dir = dir;
                } else if (dir !== state.pager.dir || !state.pager.hops) {
                    state.pager.hops = 1;
                    state.pager.dir = dir;
                }
                showPagerIcon(dir, state.pager.hops, maxHops);

                const currentDir = dir;
                const currentHops = state.pager.hops;
                clearTimeout(state.pager.timer);
                state.pager.timer = window.setTimeout(() => {
                    state.pager.timer = null;
                    hidePagerIcon();
                    const isStale = !(state.pager.dir === currentDir && state.pager.hops === currentHops);
                    if (state.pager.dir === currentDir && state.pager.hops === currentHops) {
                        state.pager.dir = 0;
                        state.pager.hops = 0;
                    }
                    if (!isStale) pager.goPage(currentDir, Math.min(currentHops, maxHops), currentHops > maxHops);
                }, 180);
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
                state.lpFiredAt = 0;
                clearRcHandled();
                state.lastPointerType = event.pointerType || '';
                state.lastPointerTypeAt = Date.now();
                const cfg = getConfig();
                if (event.pointerType && event.pointerType !== 'mouse') return;
                if (event.button !== 0) return;
                if (!cfg.enabled || !cfg.lpress.enabled || isEditable(realTargetOf(event))) return;
                if (hasNonCollapsedSelection()) return;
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
                    if (hasNonCollapsedSelection()) return;
                    const href = linkHref(link);
                    if (!href || !/^https?:/i.test(href)) return;
                    state.lpFired = true;
                    state.lpFiredAt = Date.now();
                    openTabSafe(href, cfgNow.lpress.mode, context, suppress);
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

        ['pointerup', 'pointercancel'].forEach((eventName) => {
            addListener(
                window,
                eventName,
                (event) => {
                    if (
                        state.lp.active &&
                        event?.pointerId !== undefined &&
                        state.lp.pointerId !== undefined &&
                        event.pointerId !== state.lp.pointerId
                    ) {
                        return;
                    }
                    cancelLongPress();
                },
                true
            );
        });

        // pointerleave ở capture trên window cũng bắn cho descendant rời phần tử con;
        // chỉ hủy long-press khi pointer thật sự rời cửa sổ/document.
        addListener(
            window,
            'pointerleave',
            (event) => {
                if (event.target === window || event.target === document || event.relatedTarget == null) cancelLongPress();
            },
            true
        );

        // Bắt đầu kéo/chọn chữ thì long-press không được cướp thao tác.
        addListener(window, 'dragstart', cancelLongPress, true);
        addListener(window, 'selectionchange', cancelLongPress, true);
        // Alt-Tab/ẩn tab khi đang giữ chuột: huỷ long-press như mobile, không mở tab khi unfocused.
        addListener(window, 'blur', cancelLongPress);
        if (typeof document?.addEventListener === 'function') {
            addListener(document, 'visibilitychange', () => {
                if (document.hidden) cancelLongPress();
            });
        }

        addListener(
            window,
            'click',
            (event) => {
                if (!state.lpFired) return;
                const lpFresh = Date.now() - (state.lpFiredAt || 0) <= 1000;
                state.lpFired = false;
                state.lpFiredAt = 0;
                if (!lpFresh) return;
                event.preventDefault();
                event.stopPropagation();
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
                if (touch.isExtensionUiTarget(event) || isEditable(realTarget) || isInteractive(realTarget)) {
                    state.closeClick.last = null;
                    return;
                }
                // Double-click chọn chữ/chụp ảnh (img/figure/svg...) không đóng tab: chỉ cử chỉ ở vùng trống mới đóng.
                if (hasNonCollapsedSelection() || isTextTarget(realTarget) || isMediaTarget(realTarget)) {
                    state.closeClick.last = null;
                    return;
                }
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
        // Right-click mở tab chỉ qua contextmenu bên dưới: mở ngay ở mousedown sẽ
        // preventDefault/stopPropagation và giết right-drag (kéo link lên thanh địa chỉ...).

        addListener(
            window,
            'contextmenu',
            (event) => {
                if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;

                const isKeyboardContextMenu = !event.pointerType && event.button === 0;
                if (guard(event) || (state.rcHandled && !isKeyboardContextMenu)) {
                    event.preventDefault();
                    event.stopPropagation();
                    return;
                }
                if (isKeyboardContextMenu && state.rcHandled) {
                    clearRcHandled();
                }

                // A touch long-press also fires contextmenu; that case belongs to the mobile
                // controller, so opening here too would open the link twice on Android.
                // Chỉ dùng fallback khi event không có pointerType và vừa xảy ra pointerdown
                // đó; keyboard Menu lâu sau touch tap không bị bỏ qua oan.
                if (event.pointerType) {
                    if (event.pointerType !== 'mouse') return;
                } else if (state.lastPointerType && state.lastPointerType !== 'mouse' && Date.now() - state.lastPointerTypeAt <= 1000) {
                    return;
                }
                if (event.sourceCapabilities?.firesTouchEvents) return;
                if (Date.now() - pageLoadTime < 1000) return;

                const cfg = getConfig();
                if (!cfg.enabled || !cfg.rclick.enabled) return;

                const link = getValidLink(event);
                if (!link) return;
                if (!isUserEvent(event)) return;

                event.preventDefault();
                event.stopPropagation();
                markRcHandled();
                openTabSafe(linkHref(link), cfg.rclick.mode, context, suppress);
            },
            true
        );

        return {
            onConfigChange() {
                const cfg = getConfig();
                if (!cfg.enabled) {
                    resetAllState();
                    return;
                }
                if (cfg.pager?.enabled) pager.ensurePagerStyles();
                else resetPagerState();
                if (!cfg.lpress.enabled) cancelLongPress();
            },
            destroy() {
                resetAllState();
                listeners.splice(0).forEach((remove) => remove());
            }
        };
    };
})();
