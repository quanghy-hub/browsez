(() => {
    const ext = globalThis.GestureExtension;
    const quickSearch = (ext.quickSearch = ext.quickSearch || {});
    const viewport = ext.shared.viewportCore;

    let uiHost;
    let uiShadow;
    let uiLayer;

    const createFallbackIcon = (label) => {
        const fallback = document.createElement('span');
        fallback.className = 'gesture-quick-search-glyph';
        // Lặp theo code point: [0] theo UTF-16 sẽ tách cặp surrogate của emoji astral-plane.
        fallback.textContent = [...(label?.trim() || '')][0] || '🔗';
        fallback.setAttribute?.('aria-hidden', 'true');
        return fallback;
    };

    const FAVICON_SIZE = 64;
    const FAVICON_CACHE_LIMIT = 64;
    const FAVICON_NEG_TTL_MS = 60 * 1000;
    // domain -> { promise: Promise<dataUrl|''>, expiresAt: number }; LRU ~64 domain.
    // Negative result giữ TTL ngắn để tránh dập lại s2/favicons liên tục khi domain lỗi/offline.
    const faviconCache = new Map();

    // Tải qua background: <img> trực tiếp bị CSP img-src của trang chặn.
    const loadFavicon = (domain) => {
        const now = Date.now();
        if (faviconCache.has(domain)) {
            const cached = faviconCache.get(domain);
            if (!cached.expiresAt || cached.expiresAt > now) {
                faviconCache.delete(domain);
                faviconCache.set(domain, cached);
                return cached.promise;
            }
            faviconCache.delete(domain);
        }
        const url = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=${FAVICON_SIZE}`;
        const send = ext.shared.messaging?.sendRuntimeMessage;
        const entry = { promise: null, expiresAt: 0 };
        entry.promise = (send ? send('gesture-ext/fetch-image-data-url', { url }, { alwaysResolve: true }) : Promise.resolve(null))
            .then((response) => (response?.ok && response.dataUrl ? response.dataUrl : ''))
            .catch(() => '');
        faviconCache.set(domain, entry);
        while (faviconCache.size > FAVICON_CACHE_LIMIT) {
            faviconCache.delete(faviconCache.keys().next().value);
        }
        entry.promise.then((dataUrl) => {
            if (faviconCache.get(domain) !== entry) return;
            if (!dataUrl) entry.expiresAt = Date.now() + FAVICON_NEG_TTL_MS;
        });
        return entry.promise;
    };

    const isSafeCssColor = (value) => {
        if (typeof value !== 'string') return false;
        if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
            return CSS.supports('color', value) === true;
        }
        return /^#[0-9a-f]{3,8}$/i.test(value.trim());
    };

    const createBadgeIcon = (item) => {
        if (!item.badge) {
            return createFallbackIcon(item.label);
        }
        const badge = document.createElement('span');
        badge.className = 'gesture-quick-search-badge';
        badge.textContent = item.badge;
        if (isSafeCssColor(item.color)) {
            badge.style.background = item.color;
        }
        return badge;
    };

    const createIconElement = (item) => {
        if (item.glyph) {
            return createFallbackIcon(item.glyph);
        }

        const fallback = createBadgeIcon(item);
        if (item.domain) {
            loadFavicon(item.domain).then((dataUrl) => {
                if (!dataUrl || !fallback.parentElement) return;
                const image = document.createElement('img');
                image.className = 'gesture-quick-search-favicon';
                image.alt = '';
                image.src = dataUrl;
                fallback.replaceWith(image);
            });
        }
        return fallback;
    };

    const UI_STYLES = `
        :host { all: initial; }
        .gesture-quick-search-ui-root {
            position: fixed;
            inset: 0;
            z-index: 2147483646;
            pointer-events: none;
            font-family: Inter, Arial, sans-serif;
            color: #eee;
            line-height: 1;
            text-transform: none;
            letter-spacing: normal;
            -webkit-font-smoothing: antialiased;
            -moz-osx-font-smoothing: grayscale;
        }
        .gesture-quick-search-ui-root,
        .gesture-quick-search-ui-root *,
        .gesture-quick-search-ui-root *::before,
        .gesture-quick-search-ui-root *::after {
            box-sizing: border-box;
        }
        .gesture-quick-search-bubble {
            position: fixed;
            z-index: 1;
            display: none;
            padding: 1px;
            border-radius: 8px;
            background: #1a1a1a;
            box-shadow: 0 8px 25px rgba(0, 0, 0, 0.5);
            pointer-events: auto;
        }
        .gesture-quick-search-grid {
            display: grid;
            gap: 1px;
        }
        .gesture-quick-search-item {
            appearance: none;
            -webkit-appearance: none;
            width: 28px;
            height: 28px;
            min-width: 28px;
            min-height: 28px;
            margin: 0;
            padding: 0;
            border: none;
            border-radius: 5px;
            background: transparent;
            color: #eee;
            display: flex;
            align-items: center;
            justify-content: center;
            font: inherit;
            line-height: 1;
            text-align: center;
            vertical-align: middle;
            cursor: pointer;
            transition: background 0.15s ease;
        }
        .gesture-quick-search-item:hover {
            background: rgba(255, 255, 255, 0.15);
        }
        .gesture-quick-search-item:focus-visible {
            outline: 2px solid #8ab4f8;
            outline-offset: 1px;
        }
        @media (pointer: coarse) {
            .gesture-quick-search-item {
                width: 44px;
                height: 44px;
                min-width: 44px;
                min-height: 44px;
            }
        }
        @media (prefers-reduced-motion: reduce) {
            .gesture-quick-search-item {
                transition: none;
            }
        }
        .gesture-quick-search-favicon {
            width: 18px;
            height: 18px;
            display: block;
            flex: 0 0 auto;
            object-fit: contain;
            margin: 0;
            padding: 0;
            border: 0;
        }
        .gesture-quick-search-glyph {
            display: flex;
            align-items: center;
            justify-content: center;
            width: 18px;
            height: 18px;
            flex: 0 0 auto;
            color: #eee;
            font-family: 'Segoe UI Symbol', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif;
            font-size: 18px;
            font-weight: 400;
            line-height: 1;
            text-align: center;
            letter-spacing: 0;
        }
        .gesture-quick-search-badge {
            display: flex;
            align-items: center;
            justify-content: center;
            width: 18px;
            height: 18px;
            flex: 0 0 auto;
            overflow: hidden;
            border-radius: 4px;
            color: #fff;
            font-family: Inter, Arial, sans-serif;
            font-size: 10px;
            font-weight: 700;
            line-height: 1;
            text-align: center;
            white-space: nowrap;
            letter-spacing: 0;
        }
    `;

    // adoptedStyleSheets không chịu ràng buộc bởi CSP style-src của trang
    // (khác với <style> element); fallback về <style> cho engine cũ.
    const attachUiStyles = (shadowRoot) => {
        if (typeof CSSStyleSheet === 'function' && typeof CSSStyleSheet.prototype.replaceSync === 'function') {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(UI_STYLES);
            shadowRoot.adoptedStyleSheets = [...shadowRoot.adoptedStyleSheets, sheet];
            return;
        }
        const style = document.createElement('style');
        style.textContent = UI_STYLES;
        shadowRoot.append(style);
    };

    const ensureUiRoot = () => {
        if (uiLayer?.isConnected) {
            return uiLayer;
        }

        uiHost = document.createElement('div');
        uiHost.id = 'gesture-quick-search-ui-host';
        uiShadow = uiHost.attachShadow({ mode: 'open' });
        attachUiStyles(uiShadow);

        uiLayer = document.createElement('div');
        uiLayer.className = 'gesture-quick-search-ui-root';
        uiShadow.append(uiLayer);
        document.documentElement.appendChild(uiHost);
        return uiLayer;
    };

    const applyBubblePosition = (bubble, x, y) => {
        const width = bubble.offsetWidth;
        const height = bubble.offsetHeight;
        const centeredLeft = x - width / 2;
        const next = viewport?.fitPanelToViewport?.({
            preferredLeft: centeredLeft,
            preferredTop: y,
            panelWidth: width,
            panelHeight: height,
            margin: 6
        }) || {
            left: Math.max(6, Math.min(centeredLeft, window.innerWidth - width - 6)),
            top: Math.max(6, Math.min(y, window.innerHeight - height - 6))
        };

        bubble.style.left = `${next.left}px`;
        bubble.style.top = `${next.top}px`;
    };

    quickSearch.ui = {
        createBubble(type) {
            const root = ensureUiRoot();
            const bubble = document.createElement('div');
            bubble.className = `gesture-quick-search-bubble gesture-quick-search-bubble-${type}`;
            const grid = document.createElement('div');
            grid.className = 'gesture-quick-search-grid';
            grid.setAttribute?.('role', 'toolbar');
            grid.setAttribute?.('aria-label', type === 'image' ? 'Tìm kiếm ảnh nhanh' : 'Tìm kiếm nhanh');
            bubble.appendChild(grid);
            root.appendChild(bubble);

            let lastShowKey = null;
            let buttonHolders = [];
            let previouslyFocusedElement = null;

            grid.addEventListener('keydown', (event) => {
                const isNext = event.key === 'ArrowRight' || event.key === 'ArrowDown';
                const isPrev = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
                if (!isNext && !isPrev) return;
                const buttons = [...grid.children];
                if (!buttons.length) return;
                const active = getFocusedInsideBubble();
                const currentIndex = buttons.indexOf(active);
                const delta = isNext ? 1 : -1;
                const nextIndex = currentIndex >= 0 ? (currentIndex + delta + buttons.length) % buttons.length : 0;
                event.preventDefault?.();
                event.stopPropagation?.();
                buttons[nextIndex]?.focus?.();
            });

            const getFocusedInsideBubble = () => {
                try {
                    const rootNode = bubble.getRootNode?.();
                    const activeInRoot = rootNode?.activeElement;
                    if (activeInRoot && bubble.contains?.(activeInRoot)) return activeInRoot;
                    const active = document.activeElement;
                    if (active && active !== uiHost && bubble.contains?.(active)) return active;
                } catch {
                    // DOM lạ: coi như focus không nằm trong bubble.
                }
                return null;
            };

            const captureExternalFocus = () => {
                if (getFocusedInsideBubble()) return;
                const active = document.activeElement;
                if (active && active !== uiHost) previouslyFocusedElement = active;
            };

            const restoreFocus = () => {
                const target = previouslyFocusedElement;
                previouslyFocusedElement = null;
                if (!target || target === uiHost) return;
                try {
                    if (target.isConnected !== false && typeof target.focus === 'function') target.focus();
                } catch {
                    // Phần tử đã nhớ có thể không focus được nữa; bỏ qua.
                }
            };

            const focusFirstButton = () => {
                try {
                    grid.children[0]?.focus?.();
                } catch {
                    // Nút không focus được thì bỏ qua, bubble vẫn dùng bằng chuột/chạm.
                }
            };

            const showKeyOf = (items, x, y, columns) =>
                JSON.stringify([
                    x,
                    y,
                    columns,
                    items.map((item) => [item.title || '', item.label || '', item.name || '', item.domain || '', item.glyph || '', item.badge || '', item.color || ''])
                ]);

            return {
                bubble,
                show(items, x, y, columns = 4, options = {}) {
                    const autoFocus = options?.focus !== false;
                    // Trang có thể đã xoá host: dựng lại root và gắn lại bubble trước khi hiện.
                    const layer = ensureUiRoot();
                    if (!bubble.isConnected || bubble.parentElement !== layer) {
                        layer.appendChild(bubble);
                    }
                    const showKey = showKeyOf(items, x, y, columns);
                    const isVisible = bubble.style.display === 'block';
                    if (isVisible && showKey === lastShowKey && grid.children.length === items.length) {
                        // Items + vị trí không đổi: không rebuild nút/favicon, chỉ cập nhật handler mới nhất.
                        items.forEach((item, index) => {
                            if (buttonHolders[index]) buttonHolders[index].item = item;
                        });
                        if (autoFocus && !getFocusedInsideBubble()) {
                            captureExternalFocus();
                            focusFirstButton();
                        }
                        return;
                    }
                    if (autoFocus) captureExternalFocus();
                    grid.replaceChildren();
                    buttonHolders = [];
                    const columnCount = Math.max(1, Math.min(columns, Math.ceil(items.length / 2)));
                    grid.style.gridTemplateColumns = `repeat(${columnCount}, auto)`;
                    items.forEach((item) => {
                        const button = document.createElement('button');
                        button.type = 'button';
                        button.className = 'gesture-quick-search-item';
                        button.title = item.title || '';
                        // Nội dung nút chỉ là img alt-rỗng/glyph 1 ký tự nên title một mình không đủ tên truy cập.
                        const accessibleName = item.title || item.label || item.name || '';
                        if (accessibleName) button.setAttribute?.('aria-label', accessibleName);
                        button.appendChild(createIconElement(item));
                        const holder = { item };
                        buttonHolders.push(holder);
                        button.addEventListener('click', (event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            holder.item.onClick();
                        });
                        grid.appendChild(button);
                    });
                    bubble.style.display = 'block';
                    applyBubblePosition(bubble, x, y);
                    lastShowKey = showKey;
                    if (autoFocus) focusFirstButton();
                },
                reposition(x, y) {
                    if (bubble.style.display === 'block') {
                        applyBubblePosition(bubble, x, y);
                    }
                },
                hide() {
                    const hadFocusInside = !!getFocusedInsideBubble();
                    bubble.style.display = 'none';
                    lastShowKey = null;
                    if (hadFocusInside) restoreFocus();
                    else previouslyFocusedElement = null;
                },
                remove() {
                    const hadFocusInside = !!getFocusedInsideBubble();
                    bubble.remove?.();
                    lastShowKey = null;
                    if (hadFocusInside) restoreFocus();
                    else previouslyFocusedElement = null;
                }
            };
        },
        teardown() {
            uiHost?.remove();
            uiHost = null;
            uiShadow = null;
            uiLayer = null;
            faviconCache.clear();
        }
    };
})();
