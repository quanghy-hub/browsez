(() => {
    const ext = globalThis.GestureExtension;
    const gestures = (ext.gestures = ext.gestures || {});
    const touch = ext.shared.touchCore;

    const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

    const isEditable = (el) => el && (EDITABLE_TAGS.has(el.tagName) || el.isContentEditable);

    const isInteractive = (el) =>
        el instanceof Element &&
        !!el.closest(
            'a[href], button, input, textarea, select, summary, video, audio, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"], [role="slider"], [role="option"]'
        );

    // Chỉ coi là link thật: http(s), href không rỗng và không phải neo '#', không trỏ về trang hiện tại,
    // và không phải nút giả lập bằng role="button". Thiếu các điều kiện này thì right-click sẽ mở trang hiện tại.
    const getValidLink = (event) => {
        const closestAnchor = (node) => {
            try {
                return node?.nodeType === 1 ? node.closest?.('a[href]') || null : null;
            } catch {
                return null;
            }
        };
        const seen = new Set();
        for (const node of event.composedPath?.() || []) {
            // SVG <a>: tagName là 'a' thường và href là SVGAnimatedString, nên nhận qua
            // SVGAElement/closest('a[href]') và resolve bằng getAttribute('href').
            let anchorNode = closestAnchor(node);
            if (!anchorNode) {
                const isSvgLink = typeof SVGAElement !== 'undefined' && node instanceof SVGAElement;
                if (!isSvgLink && String(node?.tagName || '').toUpperCase() !== 'A') continue;
                anchorNode = node;
            }
            if (seen.has(anchorNode)) continue;
            seen.add(anchorNode);
            const rawHref = (anchorNode.getAttribute?.('href') || '').trim();
            if (!rawHref || rawHref.startsWith('#')) continue;
            let resolvedHref;
            try {
                resolvedHref = new URL(rawHref, location.href).href;
            } catch {
                continue;
            }
            if (!/^https?:/i.test(resolvedHref)) continue;
            if (resolvedHref.split('#')[0] === location.href.split('#')[0]) continue;
            if (anchorNode.getAttribute?.('role') === 'button') continue;
            // Caller dùng link.href dạng chuỗi; với SVG href là object nên gắn chuỗi đã resolve.
            if (typeof anchorNode.href !== 'string') {
                try {
                    Object.defineProperty(anchorNode, 'href', { value: resolvedHref, configurable: true });
                } catch {
                    // Giữ nguyên node; desktop tự resolve khi mở tab.
                }
            }
            return anchorNode;
        }
        return null;
    };

    const dist = (x1, y1, x2, y2) => touch.getDistance({ x: x1, y: y1 }, { x: x2, y: y2 });

    // Cờ CHỈ DÀNH CHO TEST: harness Node đặt ext.gestures.gestureUtils.allowSyntheticEvents = true trong
    // lúc setup để chạy được đúng nhánh cử chỉ với sự kiện tự tạo (isTrusted === false). Build phát hành
    // không bao giờ bật cờ này, nên sự kiện do trang tự dispatch vẫn bị chặn.
    const syntheticEventsAllowed = () => gestures.gestureUtils?.allowSyntheticEvents === true;

    // Trang có thể tự dispatchEvent(new MouseEvent('contextmenu')) để mượn quyền extension mà mở tab,
    // đóng tab hay điều hướng. Trình duyệt đánh dấu sự kiện của người dùng thật bằng isTrusted = true;
    // sự kiện do script sinh ra có isTrusted = false. Chỉ chặn đúng giá trị false để môi trường không
    // cung cấp isTrusted (frame giả lập, test cũ) giữ nguyên hành vi.
    const isUserEvent = (event) => {
        if (!event || typeof event !== 'object') return false;
        if (event.isTrusted === false) return syntheticEventsAllowed();
        return true;
    };

    // Chỉ cần chặn click tổng hợp phát sinh ngay sau pointerup/touchend (bắn trong
    // vài ms). 300ms đủ an toàn mà không nuốt click thật nếu người dùng thao tác tiếp.
    const SUPPRESS_MS = 300;

    const isHttpUrl = (url) => {
        if (typeof url !== 'string' || !url.trim()) return false;
        try {
            const protocol = new URL(url, location.href).protocol;
            return protocol === 'http:' || protocol === 'https:';
        } catch {
            return false;
        }
    };

    const openTab = async (url, mode, context, suppress) => {
        if (!isHttpUrl(url)) return;
        // Suppress BEFORE the await so a slow/rejected open cannot leak the browser's
        // synthetic click to the page; suppress again afterwards to cover the whole window.
        suppress(SUPPRESS_MS);
        let response;
        try {
            response = await context.tabActions.openTab(url, mode);
        } catch {
            response = null;
        }
        if (!response?.ok) {
            try {
                window.open(url, '_blank', 'noopener');
            } catch {
                // Trình duyệt chặn popup: bỏ qua — suppress phía trên đã chặn click rò.
            }
        }
        suppress(SUPPRESS_MS);
    };

    const closeCurrentTab = async (context, suppress) => {
        suppress(SUPPRESS_MS);
        await context.tabActions.closeCurrentTab();
    };

    const addListenerHelper = (listeners, target, event, handler, options) => {
        target.addEventListener(event, handler, options);
        listeners.push(() => target.removeEventListener(event, handler, options));
    };

    gestures.gestureUtils = {
        isEditable,
        isInteractive,
        getValidLink,
        isUserEvent,
        dist,
        openTab,
        closeCurrentTab,
        addListenerHelper
    };
})();
