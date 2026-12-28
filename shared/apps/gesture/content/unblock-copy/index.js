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
    const TYPE_BY_HANDLER_NAME = Object.fromEntries(
        Object.entries(HANDLERS_BY_TYPE).flatMap(([type, names]) => names.map((name) => [name, type]))
    );
    const handlerNamesForTypes = (types) => [...new Set([...(types || ALL_TYPES)].flatMap((type) => HANDLERS_BY_TYPE[type] || []))];
    const SHORTCUT_TYPES = new Map([
        ['a', 'selectstart'],
        ['c', 'copy'],
        ['x', 'cut']
    ]);
    const COPY_TYPES = ['copy', 'cut', 'beforecopy', 'beforecut'];
    // user-select:none blocks selection (and therefore copy/cut of it), but not the context menu.
    const CSS_BLOCKED_TYPES = ['selectstart', ...COPY_TYPES];
    const EDITABLE_TAGS = ['INPUT', 'TEXTAREA', 'SELECT'];
    // A cancelled selectstart inside these is intentional (buttons, media, form fields), not a copy block.
    const NON_TEXT_SELECTOR = 'button, [draggable="true"], canvas, svg, video, [role="slider"], [role="button"], input, textarea, select';
    // Extension UI roots from shared/extension-ui-guard.js are never forced selectable.
    const getStyleExcludedSelector = () => {
        const uiSelectors = UI_GUARD?.getSelectorList?.() || UI_GUARD?.BASE_EXTENSION_UI_SELECTORS || [];
        return [NON_TEXT_SELECTOR, ...uiSelectors].filter(Boolean).join(', ');
    };
    const MIN_TEXT_LENGTH = 20;
    const CONTEXT_MENU_PROBE_MS = 300;
    // After a probe learns `contextmenu`, keep watching briefly: an app that builds its
    // menu >300ms after right-click gets its learned block revoked when that menu appears.
    const CONTEXT_MENU_UNLEARN_WATCH_MS = 3000;
    const BLOCKED_HANDLER_SELECTOR = BLOCKED_HANDLER_NAMES.map((name) => `[${name}]`).join(',');

    // Only inline handler ATTRIBUTES are visible from this isolated world: handlers the page assigns with
    // JavaScript (`document.oncontextmenu = …`) read as null here, so they are handled by stopping the event
    // (unblockEvent) and detected from their outcome (see the outcome handlers below).
    // Removes only the handler attributes for `types` (default: all). Non-Element/Document roots
    // (e.g. window, whose handler props are not visible here) are ignored.
    const clearBlockingHandlers = (root, types = ALL_TYPES, deep = true) => {
        if (!(root instanceof Element || (typeof Document !== 'undefined' && root instanceof Document) || root === document)) return;
        const names = handlerNamesForTypes(types);
        if (!names.length) return;
        const hasHandler = (node) => node instanceof Element && names.some((name) => node.hasAttribute?.(name));
        const nodes = [];
        const consider = (node) => {
            if (hasHandler(node) && !nodes.includes(node)) nodes.push(node);
        };
        if (root instanceof Element) consider(root);
        else [root.documentElement, root.body].forEach(consider);
        if (deep) {
            const selector = names.map((name) => `[${name}]`).join(',');
            root.querySelectorAll?.(selector).forEach(consider);
        }
        for (const node of nodes) {
            if (UI_GUARD?.isExtensionUiTarget?.(node)) continue;
            names.forEach((name) => node.removeAttribute(name));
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
            html.gesture-unblock-copy body *:not(${getStyleExcludedSelector()}) {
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

    // Mere presence of an inline handler is not blocking (`oncopy="track()"` returns true).
    // Its attribute *value* is evidence only when it actually cancels the event
    // (`return false` / `preventDefault()`); anything else is a harmless hint.
    const inlineHandlerValue = (node, name) => {
        try {
            return node.getAttribute?.(name) ?? node.attributes?.get?.(name) ?? node.attrs?.get?.(name) ?? '';
        } catch {
            return '';
        }
    };
    const isCancellingInlineHandler = (node, name) =>
        node instanceof Element &&
        node.hasAttribute?.(name) &&
        /return\s*(?:false|!1)\b|preventDefault\s*\(/.test(String(inlineHandlerValue(node, name) || ''));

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
    // Cached per page load; refresh() invalidates it. Event-time callers must not re-scan the
    // whole document (and re-run getComputedStyle) for every guarded event.
    let detectionCache = null;
    const invalidateDetectionCache = () => {
        detectionCache = null;
    };

    const detectCopyProtection = () => {
        if (detectionCache) return new Set(detectionCache);
        const blocked = new Set();
        const roots = [document.documentElement, document.body];
        for (const type of ALL_TYPES) {
            if (roots.some((node) => HANDLERS_BY_TYPE[type].some((name) => isCancellingInlineHandler(node, name)))) blocked.add(type);
        }
        // One combined scan for the rest of the document instead of one query per type.
        document.querySelectorAll?.(BLOCKED_HANDLER_SELECTOR).forEach((node) => {
            for (const type of ALL_TYPES) {
                if (HANDLERS_BY_TYPE[type].some((name) => isCancellingInlineHandler(node, name))) blocked.add(type);
            }
        });
        // user-select:none on the page blocks selection (and copy/cut of it), not the context menu.
        // Track CSS-only hits separately so Ctrl+C/X/A in SPA editors aren't swallowed via stopImmediatePropagation.
        if (isSelectionBlockedByCss(document.body) || isSelectionBlockedByCss(document.documentElement)) {
            CSS_BLOCKED_TYPES.forEach((type) => {
                if (!blocked.has(type)) blocked.cssOnly = (blocked.cssOnly || new Set()).add(type);
                blocked.add(type);
            });
        }
        detectionCache = blocked;
        const copy = new Set(blocked);
        if (blocked.cssOnly) copy.cssOnly = new Set(blocked.cssOnly);
        return copy;
    };

    unblockCopy.createController = ({ getConfig }) => {
        const listeners = [];
        let observer = null;
        let active = false;
        let destroyed = false;
        // Types blocked only by CSS `user-select:none`: they get the style override, but
        // copy/cut/select events are never intercepted/stopped for them (see shouldAllow).
        const cssOnlyTypes = new Set();
        let contextMenuWatch = null;
        // Event types this page blocks; only these are neutralised (see HANDLERS_BY_TYPE).
        const blockedTypes = new Set();
        // Types learned from what the page did (outcome detection). Kept across refresh(): the load event and
        // unrelated config changes must not forget a blocker the user already ran into.
        const learnedTypes = new Set();
        // Last pointer position, so the toast appears where the user is working.
        let lastPointer = null;
        let pointerMoveRegistered = false;
        // Selection snapshot taken in capture phase, before the page's keydown handler runs,
        // so Ctrl+A outcome detection can tell "app selected itself" from "page blocked".
        let shortcutSelectionBefore = null;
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
            // CSS-only pages keep their JS rich-copy/shortcut handlers: only an outcome-learned
            // block (or forceAll) may intercept. Mirrors the old shortcut-only cssOnly guard.
            if (cssOnlyTypes.has(type) && !learnedTypes.has(type) && !isForcedEverywhere()) return false;
            // Same guards as the outcome path: synthetic page events and editable targets are never hijacked.
            if (!isUserEvent(event) || isEditableEvent(event)) return false;
            return !UI_GUARD?.isExtensionUiTarget?.(event);
        };

        const activate = (types) => {
            const fresh = [...types].filter((type) => !blockedTypes.has(type));
            if (!fresh.length) return;
            fresh.forEach((type) => blockedTypes.add(type));
            if (!active) {
                active = true;
                setActiveClass(true);
                startObserver();
            }
            // The user-select override is only needed when selection itself is blocked.
            if (fresh.includes('selectstart')) ensureStyle();
            clearBlockingHandlers(document, types);
        };

        const stopContextMenuWatch = () => {
            if (!contextMenuWatch) return;
            contextMenuWatch.observer.disconnect();
            clearTimeout(contextMenuWatch.timer);
            contextMenuWatch = null;
        };

        const deactivate = () => {
            active = false;
            blockedTypes.clear();
            cssOnlyTypes.clear();
            setActiveClass(false);
            removeStyle();
            observer?.disconnect();
            observer = null;
            stopProbe();
            stopContextMenuWatch();
        };

        // An inline handler whose value cancels (return false/preventDefault) is
        // evidence it blocks this type: activate just that type before the page runs it.
        // Harmless handlers (track(), analytics) keep merely being a hint and run normally.
        // JS-assigned handlers stay invisible here and are learned from outcomes below.
        const detectFromEvent = (event) => {
            const names = HANDLERS_BY_TYPE[event.type];
            if (!names || !isEnabled() || blockedTypes.has(event.type)) return;
            if (!isUserEvent(event) || isEditableEvent(event)) return;
            const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target, document, window];
            if (path.some((node) => names.some((name) => isCancellingInlineHandler(node, name)))) {
                activate([event.type]);
            }
        };

        const unblockEvent = (event) => {
            detectFromEvent(event);
            if (!shouldAllow(event)) return;
            clearBlockingHandlers(event.target, [event.type], false);
            event.stopImmediatePropagation();
        };

        const APP_EDITOR_SELECTOR = '[role="textbox"], [role="combobox"], [role="searchbox"], [role="application"], .monaco-editor, .CodeMirror, .cm-editor';

        // Ctrl+C/X/A are only swallowed when the page blocks the matching copy/cut/selection event,
        // because keyboard-driven copy blockers cancel the shortcut before any copy event fires.
        const unblockCopyShortcut = (event) => {
            if (!isEnabled()) return;
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
            const type = SHORTCUT_TYPES.get(String(event.key || '').toLowerCase());
            if (!type) return;
            if (!isUserEvent(event) || isEditableEvent(event)) return;
            const targetEl = event.target instanceof Element ? event.target : null;
            if (targetEl?.closest?.(APP_EDITOR_SELECTOR)) return;
            if (type === 'selectstart') shortcutSelectionBefore = selectionSnapshot();
            const detected = detectCopyProtection();
            // Only a cancelling inline handler (`return false`, not a cssOnly hit) activates
            // here; other blocks are learned from the shortcut outcome (defaultPrevented).
            if (!blockedTypes.has(type) && detected.has(type) && !detected.cssOnly?.has(type)) activate([type]);
            if (!shouldAllow(event, type)) return;
            clearBlockingHandlers(event.target, [type], false);
            // If only CSS user-select:none triggered (no explicit JS/inline handler or learned block),
            // let SPA shortcut handlers (Figma, Linear, custom grids) receive the keystroke normally.
            if (detected.cssOnly?.has(type) && !learnedTypes.has(type)) return;
            event.stopImmediatePropagation();
        };

        const startObserver = () => {
            if (observer || !document.documentElement || typeof MutationObserver !== 'function') return;
            observer = new MutationObserver((records) => {
                if (!active || !isEnabled()) return;
                const seenRoots = new Set();
                const visitAddedNode = (node) => {
                    if (!node || typeof node !== 'object') return;
                    // A node already covered by an ancestor's scan needs no second subtree scan.
                    for (let cursor = node; cursor; cursor = cursor.parentElement || cursor.parent) {
                        if (seenRoots.has(cursor)) return;
                    }
                    seenRoots.add(node);
                    clearBlockingHandlers(node, blockedTypes, true);
                };
                for (const record of records) {
                    if (record.type === 'attributes') {
                        const type = TYPE_BY_HANDLER_NAME[record.attributeName];
                        // Attribute records concern the target itself; never re-scan its subtree.
                        if (type && blockedTypes.has(type)) clearBlockingHandlers(record.target, [type], false);
                        continue;
                    }
                    record.addedNodes.forEach(visitAddedNode);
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
            if (!isEnabled()) return;
            lastPointer = { x: event.clientX, y: event.clientY };
        };

        // Registered only once the feature is enabled (not at creation while disabled).
        // Tracking while enabled-but-inactive is required: the toast position is captured
        // from pointermove that happens before the first learn().
        const ensurePointerTracking = () => {
            if (pointerMoveRegistered || !isEnabled()) return;
            pointerMoveRegistered = true;
            addListener(window, 'pointermove', trackPointer, { passive: true });
        };

        const selectedText = () => String(window.getSelection?.() || '');

        const selectionSnapshot = () => {
            const selection = window.getSelection?.();
            return {
                text: String(selection || ''),
                ranges: selection?.rangeCount ?? selection?.ranges?.length ?? 0
            };
        };

        const learn = (types) => {
            types.forEach((type) => learnedTypes.add(type));
            activate(types);
        };

        // The page cancelled the browser's copy, so the selection is copied from here instead.
        // The clipboard write is awaited: the success toast only shows when the write actually
        // succeeded (domUtils.copyText resolves false / throws when the browser denies it).
        const copyUnblocked = async () => {
            const text = selectedText();
            if (!text) return;
            learn(COPY_TYPES);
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
            if (event.clipboardData?.types?.length > 0 || (event.clipboardData?.getData?.('text/plain') || '') !== '') return;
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
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || !event.defaultPrevented) return;
            if (!canDetect(event) || isEditableEvent(event)) return;
            // Canvas/non-editor apps (Figma-like) preventDefault Ctrl+A to select objects,
            // not page text: same editor exclusion as the capture-phase shortcut path.
            if (eventElement(event)?.closest?.(APP_EDITOR_SELECTOR)) return;
            const type = SHORTCUT_TYPES.get(String(event.key || '').toLowerCase());
            if (!type) return;
            if (type === 'selectstart') {
                if (blockedTypes.has('selectstart')) {
                    selectPageText();
                    return;
                }
                // Only hijack when the app did not change the selection itself.
                const before = shortcutSelectionBefore;
                shortcutSelectionBefore = null;
                if (before) {
                    const now = selectionSnapshot();
                    if (before.text !== now.text || before.ranges !== now.ranges) return;
                }
                learn(['selectstart']);
                selectPageText();
            } else if (!blockedTypes.has(type) && selectedText()) {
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

        const isMenuLikeNode = (node) => {
            for (let cursor = node; cursor; cursor = cursor.parentElement || cursor.parent) {
                const tag = String(cursor.tagName || '').toUpperCase();
                if (tag === 'MENU' || tag === 'DIALOG') return true;
                const role =
                    typeof cursor.getAttribute === 'function'
                        ? cursor.getAttribute('role')
                        : cursor.attributes?.get?.('role') || '';
                if (['menu', 'menubar', 'listbox', 'dialog'].includes(String(role || '').toLowerCase())) return true;
                if (cursor.hasAttribute?.('popover')) return true;
                const classText =
                    typeof cursor.className === 'string'
                        ? cursor.className
                        : cursor.classList?.names
                          ? [...cursor.classList.names].join(' ')
                          : '';
                const id = cursor.id || '';
                if (/(?:^|[-_\s])(context-?menu|popup-?menu|dropdown-?menu|popover)(?:$|[-_\s])/i.test(`${classText} ${id}`)) return true;
            }
            return false;
        };

        // Records without any node info cannot be classified; treat them as menu-like
        // (conservative: stop the probe) rather than learning over a real menu.
        const isMenuLikeMutation = (records) => {
            let sawNode = false;
            for (const record of records || []) {
                for (const node of [record.target, ...(record.addedNodes || [])]) {
                    if (!node || typeof node !== 'object') continue;
                    sawNode = true;
                    if (isMenuLikeNode(node)) return true;
                }
            }
            return !sawNode;
        };

        const armContextMenuProbe = (event) => {
            stopProbe();
            if (
                !canDetect(event) ||
                isEditableEvent(event) ||
                blockedTypes.has('contextmenu') ||
                !document.documentElement ||
                typeof MutationObserver !== 'function'
            ) {
                return;
            }
            const observer = new MutationObserver((records) => {
                if (isMenuLikeMutation(records)) stopProbe();
            });
            observer.observe(document.documentElement, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['style', 'class', 'hidden', 'open']
            });
            // Fallback: if the bubble-phase outcome never arrives (page stopped propagation
            // before the window bubble handler), the probe must not leak — and the first
            // real cancelled gesture is not lost: learn from the stored event's outcome
            // here, under the same user-event/editable guards as detectContextMenu.
            probe = {
                observer,
                event,
                timer: setTimeout(() => {
                    const probeEvent = event;
                    stopProbe();
                    if (!probeEvent?.defaultPrevented || !canDetect(probeEvent) || isEditableEvent(probeEvent)) return;
                    if (!isEnabled() || blockedTypes.has('contextmenu')) return;
                    const { clientX: x, clientY: y } = probeEvent;
                    learn(['contextmenu']);
                    armContextMenuWatch();
                    ext.shared.toastCore?.createToast?.('Đã mở khoá chuột phải — bấm lại', x, y, 2000);
                }, CONTEXT_MENU_PROBE_MS)
            };
        };

        // The 300ms probe can fire before a slow app (fetch/lazy render) builds its menu.
        // Keep watching after learning: if a menu-like node appears within the watch window,
        // the 'blocker' was really a delayed menu, so unlearn it (unless forceAll is on).
        // Residual: a menu that appears only after the watch window still stays blocked.
        const armContextMenuWatch = () => {
            stopContextMenuWatch();
            if (!document.documentElement || typeof MutationObserver !== 'function') return;
            const observer = new MutationObserver((records) => {
                // Unlearn only when menu content actually changed: added/removed menu-like
                // nodes, or a visibility attribute flipping on a menu-like node. Unrelated
                // attribute churn (class toggles) within the watch window must not unlearn.
                const contentChanged = (records || []).some((record) => {
                    const changedNodes = [...(record.addedNodes || []), ...(record.removedNodes || [])];
                    if (changedNodes.length) return changedNodes.some((node) => node && typeof node === 'object' && isMenuLikeNode(node));
                    if (record.attributeName !== 'hidden' && record.attributeName !== 'open') return false;
                    return !!record.target && isMenuLikeNode(record.target);
                });
                if (!contentChanged) return;
                stopContextMenuWatch();
                if (destroyed || isForcedEverywhere() || !learnedTypes.has('contextmenu')) return;
                learnedTypes.delete('contextmenu');
                refresh();
            });
            observer.observe(document.documentElement, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['style', 'class', 'hidden', 'open']
            });
            contextMenuWatch = { observer, timer: setTimeout(() => stopContextMenuWatch(), CONTEXT_MENU_UNLEARN_WATCH_MS) };
        };

        const detectContextMenu = (event) => {
            if (!probe) return;
            if (!event.defaultPrevented || !canDetect(event) || isEditableEvent(event)) {
                stopProbe();
                return;
            }
            const { clientX: x, clientY: y } = event;
            clearTimeout(probe.timer);
            probe.timer = setTimeout(() => {
                stopProbe();
                if (!isEnabled() || blockedTypes.has('contextmenu')) return;
                learn(['contextmenu']);
                armContextMenuWatch();
                ext.shared.toastCore?.createToast?.('Đã mở khoá chuột phải — bấm lại', x, y, 2000);
            }, CONTEXT_MENU_PROBE_MS);
        };

        // Recomputes the blocked types from scratch, so turning forceAll off drops the forced types.
        const refresh = () => {
            if (destroyed) return;
            deactivate();
            invalidateDetectionCache();
            if (!isEnabled()) {
                learnedTypes.clear();
                return;
            }
            ensurePointerTracking();
            // Activate only from forceAll, cancelling inline handlers (`return false`),
            // or outcomes learned below. Harmless inline handlers and cssOnly types are
            // hints only; cssOnly gets the style override below, never interception.
            const detected = detectCopyProtection();
            detected.cssOnly?.forEach((type) => cssOnlyTypes.add(type));
            const inlineTypes = [...detected].filter((type) => !detected.cssOnly?.has(type));
            const types = isForcedEverywhere() ? ALL_TYPES : [...new Set([...inlineTypes, ...learnedTypes])];
            if (types.length) activate(types);
            // CSS-only: apply the user-select override (no event interception for it).
            if (!isForcedEverywhere() && cssOnlyTypes.has('selectstart') && !blockedTypes.has('selectstart')) {
                active = true;
                setActiveClass(true);
                ensureStyle();
            }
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
        // First-gesture selectstart learning even when the page stops propagation before
        // the window bubble handler: re-check the outcome after dispatch (macrotask) under
        // detectSelectStart's own real-user-event/editable/text guards.
        addListener(
            window,
            'selectstart',
            (event) => {
                setTimeout(() => {
                    if (event.defaultPrevented) detectSelectStart(event);
                }, 0);
            },
            { capture: true, passive: true }
        );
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
        // pointermove is registered lazily by ensurePointerTracking() once enabled.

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
                destroyed = true;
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
