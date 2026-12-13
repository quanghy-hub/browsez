(() => {
    const ext = globalThis.GestureExtension;
    const unblockCopy = (ext.unblockCopy = ext.unblockCopy || {});
    const UI_GUARD = ext.shared.extensionUiGuard;

    const STYLE_ID = 'gesture-unblock-copy-style';
    // dragstart is deliberately not touched: intercepting it breaks HTML5 drag-and-drop
    // (sortable lists, file uploads, Gmail) and has nothing to do with copying text.
    const WINDOW_BLOCKED_EVENT_NAMES = ['contextmenu', 'selectstart'];
    const DOCUMENT_BLOCKED_EVENT_NAMES = [...WINDOW_BLOCKED_EVENT_NAMES, 'copy', 'cut', 'beforecopy', 'beforecut'];
    const BLOCKED_HANDLER_NAMES = ['oncontextmenu', 'oncopy', 'oncut', 'onbeforecopy', 'onbeforecut', 'onselectstart'];
    // Which page handler blocks which event type. Only the types a page actually blocks are
    // neutralised there, so e.g. an oncopy-only page keeps working right-click menus.
    const HANDLERS_BY_TYPE = {
        contextmenu: ['oncontextmenu'],
        selectstart: ['onselectstart'],
        copy: ['oncopy'],
        beforecopy: ['onbeforecopy'],
        cut: ['oncut'],
        beforecut: ['onbeforecut']
    };
    const ALL_TYPES = Object.keys(HANDLERS_BY_TYPE);
    const SHORTCUT_TYPES = new Map([
        ['a', 'selectstart'],
        ['c', 'copy'],
        ['x', 'cut']
    ]);
    const COPY_TYPES = ['copy', 'cut', 'beforecopy', 'beforecut'];
    const EDITABLE_TAGS = ['INPUT', 'TEXTAREA', 'SELECT'];
    // A cancelled selectstart inside these is intentional (buttons, media, form fields), not a copy block.
    const NON_TEXT_SELECTOR = 'button, [draggable="true"], canvas, svg, video, [role="slider"], [role="button"], input, textarea, select';
    const MIN_TEXT_LENGTH = 20;
    const CONTEXT_MENU_PROBE_MS = 300;
    const BLOCKED_HANDLER_SELECTOR = BLOCKED_HANDLER_NAMES.map((name) => `[${name}]`).join(',');

    // Only inline handler ATTRIBUTES are visible from this isolated world: handlers the page assigns with
    // JavaScript (`document.oncontextmenu = …`) read as null here, so they are handled by stopping the event
    // (unblockEvent) and detected from their outcome (see the outcome handlers below).
    const clearBlockingHandlers = (root) => {
        if (!(root instanceof Element || root instanceof Document)) return;
        const nodes = root instanceof Element ? [root] : [];
        root.querySelectorAll?.(BLOCKED_HANDLER_SELECTOR).forEach((node) => nodes.push(node));
        for (const node of nodes) {
            if (UI_GUARD?.isExtensionUiTarget?.(node)) continue;
            BLOCKED_HANDLER_NAMES.forEach((name) => node.removeAttribute(name));
        }
    };

    // The element an event really happened on; a text node (nodeType 3) maps to its parent element.
    const eventElement = (event) => {
        const node = event.composedPath?.()[0] || event.target;
        return node?.nodeType === 3 ? node.parentElement : node;
    };

    const isEditableEvent = (event) => {
        const element = eventElement(event);
        return !!element && (EDITABLE_TAGS.includes(element.tagName) || !!element.isContentEditable);
    };

    const ensureStyle = () => {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            html.gesture-unblock-copy,
            html.gesture-unblock-copy body,
            html.gesture-unblock-copy body * {
                -webkit-user-select: text !important;
                user-select: text !important;
            }
        `;
        (document.head || document.documentElement).appendChild(style);
    };

    const setActiveClass = (enabled) => {
        document.documentElement?.classList.toggle('gesture-unblock-copy', enabled);
    };

    const removeStyle = () => {
        document.getElementById(STYLE_ID)?.remove?.();
    };

    const hasInlineHandler = (node, names = BLOCKED_HANDLER_NAMES) =>
        node instanceof Element && names.some((name) => node.hasAttribute(name));

    const isSelectionBlockedByCss = (node) => {
        if (!(node instanceof Element)) return false;
        try {
            const style = getComputedStyle(node);
            return (style.userSelect || style.webkitUserSelect) === 'none';
        } catch {
            return false;
        }
    };

    // Static signatures visible from this world: inline handler attributes (`oncontextmenu="return false"`)
    // and `user-select: none` on <html>/<body>. Script-assigned blockers are caught by the outcome handlers.
    // Returns the set of event types the page blocks (empty set = nothing to unblock).
    const detectCopyProtection = () => {
        const blocked = new Set();
        const roots = [document.documentElement, document.body];
        for (const type of ALL_TYPES) {
            const names = HANDLERS_BY_TYPE[type];
            const selector = names.map((name) => `[${name}]`).join(',');
            if (roots.some((node) => hasInlineHandler(node, names)) || document.querySelector?.(selector)) blocked.add(type);
        }
        // user-select:none on the page is the other common signature: it blocks selection, copy and cut.
        if (isSelectionBlockedByCss(document.body) || isSelectionBlockedByCss(document.documentElement)) {
            ALL_TYPES.forEach((type) => blocked.add(type));
        }
        return blocked;
    };

    unblockCopy.detectCopyProtection = detectCopyProtection;

    unblockCopy.createController = ({ getConfig }) => {
        const listeners = [];
        let observer = null;
        let active = false;
        // Event types this page blocks; only these are neutralised (see HANDLERS_BY_TYPE).
        const blockedTypes = new Set();
        // Types learned from what the page did (outcome detection). Kept across refresh(): the load event and
        // unrelated config changes must not forget a blocker the user already ran into.
        const learnedTypes = new Set();
        // Last pointer position, so the toast appears where the user is working.
        let lastPointer = null;
        // The one running context-menu probe, see armContextMenuProbe.
        let probe = null;

        const isEnabled = () => getConfig()?.unblockCopy?.enabled !== false;
        const isForcedEverywhere = () => getConfig()?.unblockCopy?.forceAll === true;

        const addListener = (target, event, handler, options) => {
            target.addEventListener(event, handler, options);
            listeners.push(() => target.removeEventListener(event, handler, options));
        };

        const shouldAllow = (event, type = event.type) => {
            if (!active || !isEnabled() || !blockedTypes.has(type)) return false;
            return !UI_GUARD?.isExtensionUiTarget?.(event);
        };

        const activate = (types) => {
            const fresh = [...types].filter((type) => !blockedTypes.has(type));
            if (!fresh.length) return;
            fresh.forEach((type) => blockedTypes.add(type));
            if (!active) {
                active = true;
                ensureStyle();
                setActiveClass(true);
                startObserver();
            }
            clearBlockingHandlers(window);
            clearBlockingHandlers(document);
            clearBlockingHandlers(document.documentElement);
        };

        const deactivate = () => {
            active = false;
            blockedTypes.clear();
            setActiveClass(false);
            removeStyle();
            observer?.disconnect();
            observer = null;
            stopProbe();
        };

        // Late-assigned handlers (`document.oncontextmenu = ...` after load) are only visible at
        // event time, so re-check the event path the first time a guarded event fires.
        const detectFromEvent = (event) => {
            const names = HANDLERS_BY_TYPE[event.type];
            if (!names || !isEnabled() || blockedTypes.has(event.type)) return;
            const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target, document, window];
            if (path.some((node) => hasInlineHandler(node, names)) || detectCopyProtection().has(event.type)) {
                activate([event.type]);
            }
        };

        const unblockEvent = (event) => {
            detectFromEvent(event);
            if (!shouldAllow(event)) return;
            clearBlockingHandlers(event.target);
            event.stopImmediatePropagation();
        };

        // Ctrl+C/X/A are only swallowed when the page blocks the matching copy/cut/selection event,
        // because keyboard-driven copy blockers cancel the shortcut before any copy event fires.
        const unblockCopyShortcut = (event) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
            const type = SHORTCUT_TYPES.get(String(event.key || '').toLowerCase());
            if (!type) return;
            if (isEnabled() && !blockedTypes.has(type) && detectCopyProtection().has(type)) activate([type]);
            if (!shouldAllow(event, type)) return;
            clearBlockingHandlers(event.target);
            event.stopImmediatePropagation();
        };

        const startObserver = () => {
            if (observer || !document.documentElement) return;
            observer = new MutationObserver((records) => {
                if (!active || !isEnabled()) return;
                for (const record of records) {
                    if (record.type === 'attributes') {
                        clearBlockingHandlers(record.target);
                        continue;
                    }
                    record.addedNodes.forEach((node) => clearBlockingHandlers(node));
                }
            });
            observer.observe(document.documentElement, {
                subtree: true,
                childList: true,
                attributes: true,
                attributeFilter: BLOCKED_HANDLER_NAMES
            });
        };

        // Outcome-based detection. The page's JS handlers are invisible from this isolated world, but what they
        // did is not: a cancelled event the script has to finish itself means a blocker. These run in the bubble
        // phase on window, after the page's own handlers.
        // Page scripts can dispatch synthetic events (isTrusted === false) to borrow the extension's
        // privileges: overwriting the clipboard or selecting page text on their behalf must not happen.
        // Same test-only escape as gesture-utils: the Node harness sets allowSyntheticEvents = true;
        // production builds never set it. Events without isTrusted (undefined) keep working, as before.
        const isUserEvent = (event) => {
            if (!event || typeof event !== 'object') return false;
            if (event.isTrusted === false) return ext.gestures?.gestureUtils?.allowSyntheticEvents === true;
            return true;
        };

        const canDetect = (event) => isUserEvent(event) && isEnabled() && !UI_GUARD?.isExtensionUiTarget?.(event);

        const trackPointer = (event) => {
            lastPointer = { x: event.clientX, y: event.clientY };
        };

        const selectedText = () => String(window.getSelection?.() || '');

        const learn = (types) => {
            types.forEach((type) => learnedTypes.add(type));
            activate(types);
        };

        // The page cancelled the browser's copy, so the selection is copied from here instead.
        // The clipboard write is awaited: the success toast only shows when the write actually
        // succeeded (domUtils.copyText resolves false / throws when the browser denies it).
        const copyUnblocked = async () => {
            learn(COPY_TYPES);
            const text = selectedText();
            if (!text) return;
            const { x, y } = lastPointer || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
            try {
                const copyText = ext.shared.domUtils?.copyText;
                if (typeof copyText !== 'function') throw new Error('Clipboard write unavailable');
                const copied = await copyText(text);
                if (copied === false) throw new Error('Clipboard write denied');
                ext.shared.toastCore?.createToast?.('Đã mở khoá copy trên trang này', x, y, 1600);
            } catch {
                ext.shared.toastCore?.createToast?.('Không chép được vào clipboard', x, y, 2000);
            }
        };

        const detectClipboard = (event) => {
            if (!event.defaultPrevented || blockedTypes.has(event.type) || !canDetect(event) || isEditableEvent(event)) return;
            // Pages that cancel and supply their own clipboard data (Docs, "read more" appenders) are left alone.
            if ((event.clipboardData?.getData?.('text/plain') || '') !== '') return;
            copyUnblocked();
        };

        const detectSelectStart = (event) => {
            if (!event.defaultPrevented || blockedTypes.has('selectstart') || !canDetect(event) || isEditableEvent(event)) return;
            const element = eventElement(event);
            if (!element || element.closest?.(NON_TEXT_SELECTOR)) return;
            if ((element.textContent || '').trim().length < MIN_TEXT_LENGTH) return;
            learn(['selectstart']);
        };

        const selectPageText = () => {
            const selection = window.getSelection?.();
            if (!selection || !document.body) return;
            const range = document.createRange();
            range.selectNodeContents(document.body);
            selection.removeAllRanges();
            selection.addRange(range);
        };

        const detectShortcut = (event) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || !event.defaultPrevented) return;
            if (!canDetect(event) || isEditableEvent(event)) return;
            const type = SHORTCUT_TYPES.get(String(event.key || '').toLowerCase());
            if (!type || blockedTypes.has(type)) return;
            if (type === 'selectstart') {
                learn(['selectstart']);
                selectPageText();
            } else if (selectedText()) {
                copyUnblocked();
            }
        };

        // A cancelled right-click is either a pure blocker or an app drawing its own menu, and only DOM changes
        // tell them apart. The observer starts in the capture phase, before the page's handler runs, so a menu the
        // handler builds synchronously is not missed. The 300 ms wait only starts once the event comes back cancelled.
        const stopProbe = () => {
            if (!probe) return;
            probe.observer.disconnect();
            clearTimeout(probe.timer);
            probe = null;
        };

        const armContextMenuProbe = (event) => {
            stopProbe();
            if (!canDetect(event) || blockedTypes.has('contextmenu') || !document.documentElement) return;
            const observer = new MutationObserver(() => stopProbe());
            observer.observe(document.documentElement, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['style', 'class', 'hidden', 'open']
            });
            probe = { observer, timer: null };
        };

        const detectContextMenu = (event) => {
            if (!probe) return;
            if (!event.defaultPrevented || !canDetect(event)) {
                stopProbe();
                return;
            }
            const { clientX: x, clientY: y } = event;
            probe.timer = setTimeout(() => {
                stopProbe();
                if (!isEnabled() || blockedTypes.has('contextmenu')) return;
                learn(['contextmenu']);
                ext.shared.toastCore?.createToast?.('Đã mở khoá chuột phải — bấm lại', x, y, 2000);
            }, CONTEXT_MENU_PROBE_MS);
        };

        // Recomputes the blocked types from scratch, so turning forceAll off drops the forced types.
        const refresh = () => {
            deactivate();
            if (!isEnabled()) return;
            const types = isForcedEverywhere() ? ALL_TYPES : [...detectCopyProtection(), ...learnedTypes];
            if (types.length) activate(types);
        };

        WINDOW_BLOCKED_EVENT_NAMES.forEach((eventName) => {
            addListener(window, eventName, unblockEvent, { capture: true, passive: true });
        });
        DOCUMENT_BLOCKED_EVENT_NAMES.forEach((eventName) => {
            addListener(document, eventName, unblockEvent, { capture: true, passive: true });
        });
        addListener(window, 'keydown', unblockCopyShortcut, true);
        addListener(document, 'keydown', unblockCopyShortcut, true);

        addListener(window, 'contextmenu', armContextMenuProbe, { capture: true, passive: true });
        const outcomeHandlers = {
            contextmenu: detectContextMenu,
            selectstart: detectSelectStart,
            copy: detectClipboard,
            cut: detectClipboard,
            keydown: detectShortcut
        };
        Object.entries(outcomeHandlers).forEach(([eventName, handler]) => {
            addListener(window, eventName, handler, { capture: false, passive: true });
        });
        addListener(window, 'pointermove', trackPointer, { passive: true });

        // The body (and its inline handlers / CSS) usually isn't parsed yet at document_start.
        const recheck = () => refresh();
        if (document.readyState === 'loading') addListener(document, 'DOMContentLoaded', recheck, { once: true });
        addListener(window, 'load', recheck, { once: true });

        refresh();

        return {
            onConfigChange() {
                refresh();
            },
            destroy() {
                deactivate();
                listeners.splice(0).forEach((remove) => remove());
            }
        };
    };

    ext.features.unblockCopy = {
        shouldRun: ({ runtime }) => runtime.isHttpPage() && runtime.isHtmlDocument(),
        init: ({ getConfig }) => unblockCopy.createController({ getConfig })
    };
})();
