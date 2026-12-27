(() => {
    const ext = globalThis.GestureExtension;
    const inlineTranslate = (ext.inlineTranslate = ext.inlineTranslate || {});
    const { IS_REDDIT } = inlineTranslate;
    const detector = inlineTranslate.textBlockDetector;
    const selectionPanel = inlineTranslate.editableSelectionPanel;

    const { isClippedContainer } = detector;

    const STYLE_ID = 'gesture-inline-translate-style';
    const BOX_SELECTOR = '.gesture-inline-translate-box';
    const DEFAULT_APPEARANCE = { fontScale: 0.95, mutedColor: '#00bfff' };
    // Typography is sampled from the first elements of the block only; a long container would
    // otherwise cost one getComputedStyle per descendant.
    const TYPOGRAPHY_SAMPLE_LIMIT = 40;

    const BASE_CSS = `
        .gesture-inline-translate-box {
            position: relative;
            display: block;
            width: 100%;
            clear: both;
            margin: 8px 0 0;
            padding-top: 6px;
            box-sizing: border-box;
            cursor: pointer;
            animation: gesture-inline-translate-fade-in 0.2s ease;
        }
        .gesture-inline-translate-box:focus-visible {
            outline: 2px solid var(--gesture-ilt-fg);
            outline-offset: 2px;
        }
        .gesture-inline-translate-text {
            color: var(--gesture-ilt-fg);
            white-space: pre-wrap;
            font: italic var(--gesture-ilt-fs)/1.6 system-ui;
            padding: 6px 28px 6px 12px;
        }
        .gesture-inline-translate-close {
            position: absolute;
            top: 4px;
            right: 2px;
            border: 0;
            background: transparent;
            color: var(--gesture-ilt-fg);
            cursor: pointer;
            font: 16px/1 system-ui;
            padding: 4px 8px;
        }
        .gesture-inline-translate-close:focus-visible {
            outline: 2px solid var(--gesture-ilt-fg);
            outline-offset: 1px;
        }
        .gesture-inline-translate-text.is-error {
            color: #ff6b6b;
            font-style: normal;
            font-size: 0.8em;
        }
        .gesture-inline-translate-meta {
            opacity: 0.6;
            font-size: 0.75em;
            animation: gesture-inline-translate-pulse 1s infinite;
        }
        .gesture-inline-translate-selection-panel {
            position: fixed;
            display: none;
            min-width: 180px;
            max-width: min(360px, calc(100vw - 16px));
            padding: 10px 12px;
            border-radius: 12px;
            background: rgba(15, 23, 42, 0.98);
            color: #f8fafc;
            box-shadow: 0 14px 36px rgba(2, 6, 23, 0.35);
            z-index: 2147483647;
            pointer-events: auto;
            user-select: none;
            animation: gesture-inline-translate-fade-in 0.16s ease;
        }
        .gesture-inline-translate-selection-panel[data-mode="offer"],
        .gesture-inline-translate-selection-panel[data-mode="result"],
        .gesture-inline-translate-selection-panel[data-mode="error"] {
            cursor: pointer;
        }
        .gesture-inline-translate-selection-meta {
            margin-bottom: 6px;
            font: 600 11px/1.25 system-ui;
            letter-spacing: 0.02em;
            color: rgba(148, 163, 184, 0.95);
        }
        .gesture-inline-translate-selection-panel[data-mode="result"] .gesture-inline-translate-selection-meta,
        .gesture-inline-translate-selection-panel[data-mode="offer"] .gesture-inline-translate-selection-meta {
            color: rgba(125, 211, 252, 0.95);
        }
        .gesture-inline-translate-selection-panel[data-mode="loading"] .gesture-inline-translate-selection-meta {
            color: #facc15;
        }
        .gesture-inline-translate-selection-panel[data-mode="error"] .gesture-inline-translate-selection-meta {
            color: #fca5a5;
        }
        .gesture-inline-translate-selection-text {
            white-space: pre-wrap;
            font: 500 13px/1.45 system-ui;
            color: #f8fafc;
            word-break: break-word;
        }
        @keyframes gesture-inline-translate-fade-in {
            from { opacity: 0; transform: translateY(-5px); }
            to { opacity: 1; transform: translateY(0); }
        }
        @keyframes gesture-inline-translate-pulse {
            0%, 100% { opacity: 0.6; }
            50% { opacity: 0.2; }
        }
        @media (prefers-reduced-motion: reduce) {
            .gesture-inline-translate-box,
            .gesture-inline-translate-selection-panel,
            .gesture-inline-translate-meta {
                animation: none;
            }
        }
    `;

    let appearance = DEFAULT_APPEARANCE;

    const isCssColor = (value) => typeof value === 'string' && typeof CSS !== 'undefined' && CSS.supports?.('color', value) === true;

    const getFontScale = () => {
        const value = Number(appearance.fontScale);
        return Number.isFinite(value) && value > 0 ? value : DEFAULT_APPEARANCE.fontScale;
    };

    // Custom properties live on the boxes themselves, not on the page's <html> element.
    const buildStyleText = () => {
        const fontScale = getFontScale();
        const color = isCssColor(appearance.mutedColor) ? appearance.mutedColor : DEFAULT_APPEARANCE.mutedColor;
        return `${BASE_CSS}
        .gesture-inline-translate-box { --gesture-ilt-fs: ${fontScale}em; --gesture-ilt-fg: ${color}; }`;
    };

    // Nothing is added to a page until the first translation box or selection panel is shown.
    const ensureStyles = () => {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = buildStyleText();
        (document.head || document.documentElement).appendChild(style);
    };

    const removeStyles = () => {
        if (getBoxes().length) return;
        document.getElementById(STYLE_ID)?.remove?.();
    };

    const setAppearance = (settings) => {
        appearance = { ...DEFAULT_APPEARANCE, ...(settings || {}) };
        const style = document.getElementById(STYLE_ID);
        if (style) style.textContent = buildStyleText();
        // Box đã mở mang fontSize inline theo typography của block gốc nên đổi fontScale phải tính lại
        // từ cỡ gốc đã lưu, nếu không setting chỉ có hiệu lực với box tạo sau.
        const fontScale = getFontScale();
        for (const box of getBoxes()) {
            const content = box.firstElementChild;
            if (content?.classList?.contains('is-error')) continue;
            const baseFontSize = content?.__gestureBaseFontSize;
            if (Number.isFinite(baseFontSize)) {
                content.style.fontSize = `${Math.max(baseFontSize * fontScale, 12)}px`;
            }
            const baseLineHeight = content?.__gestureBaseLineHeight;
            if (Number.isFinite(baseLineHeight)) {
                content.style.lineHeight = `${Math.max(
                    baseLineHeight * (fontScale / DEFAULT_APPEARANCE.fontScale) * 0.98,
                    baseFontSize || 0
                )}px`;
            }
        }
    };

    // Boxes whose source node the page removed (SPA navigation, feed recycling) are removed too. The
    // observer only runs while at least one box exists.
    const ownedBoxes = new Set();
    let orphanObserver = null;
    let orphanSweepFrame = 0;
    const getBoxes = () => document.querySelectorAll(BOX_SELECTOR);
    const stopOrphanObserver = () => {
        orphanObserver?.disconnect();
        orphanObserver = null;
        if (orphanSweepFrame) {
            window.cancelAnimationFrame?.(orphanSweepFrame);
            orphanSweepFrame = 0;
        }
    };
    const sweepOrphans = () => {
        for (const box of [...ownedBoxes]) {
            const source = box.__gestureSourceNode;
            if (!box.isConnected || (source instanceof Node && !source.isConnected)) {
                ownedBoxes.delete(box);
                // Let the owner (block-translation manager) cancel work still pending on this box.
                try {
                    box.__gestureOnRemove?.();
                } catch {
                    // Hook của môi trường khác.
                }
                box.remove();
            }
        }
        if (!ownedBoxes.size) stopOrphanObserver();
    };
    // Trang bận bắn mutation liên tục: gộp mọi đợt quét thành tối đa một lần/frame thay vì quét
    // lại toàn bộ danh sách box sau mỗi đợt. Dọn chậm một frame không ảnh hưởng gì.
    const scheduleOrphanSweep = () => {
        if (orphanSweepFrame) return;
        if (typeof window.requestAnimationFrame !== 'function') {
            sweepOrphans();
            return;
        }
        orphanSweepFrame = window.requestAnimationFrame(() => {
            orphanSweepFrame = 0;
            sweepOrphans();
        });
    };
    const watchOrphanBoxes = () => {
        if (orphanObserver || typeof MutationObserver === 'undefined') return;
        const target = document.body || document.documentElement;
        if (!target) return;
        orphanObserver = new MutationObserver(scheduleOrphanSweep);
        orphanObserver.observe(target, { childList: true, subtree: true });
    };

    const collectTextTypography = (element, bucket) => {
        if (!(element instanceof Element) || bucket.length >= TYPOGRAPHY_SAMPLE_LIMIT) {
            return;
        }

        const style = window.getComputedStyle(element);
        const fontSize = parseFloat(style.fontSize);
        const lineHeight = parseFloat(style.lineHeight);
        const textLength = detector.normalizeBlockText(element.textContent || '').length;

        if (textLength) {
            bucket.push({
                element,
                textLength,
                fontSize: Number.isFinite(fontSize) ? fontSize : null,
                lineHeight: Number.isFinite(lineHeight) ? lineHeight : null
            });
        }

        for (const child of element.children) {
            collectTextTypography(child, bucket);
        }
    };

    const getSourceTypography = (element) => {
        if (!(element instanceof Element)) {
            return null;
        }

        const preferred = element.matches?.(
            '#content-text, yt-formatted-string, [id="content-text"], [class*="comment"], [class*="content"]'
        )
            ? element
            : element.querySelector?.('#content-text, yt-formatted-string');

        const candidates = [];
        collectTextTypography(preferred || element, candidates);

        if (candidates.length === 0) {
            const style = window.getComputedStyle(element);
            const fontSize = parseFloat(style.fontSize);
            const lineHeight = parseFloat(style.lineHeight);
            return {
                fontSize: Number.isFinite(fontSize) ? fontSize : null,
                lineHeight: Number.isFinite(lineHeight) ? lineHeight : null
            };
        }

        candidates.sort((left, right) => {
            if ((right.fontSize || 0) !== (left.fontSize || 0)) {
                return (right.fontSize || 0) - (left.fontSize || 0);
            }
            return right.textLength - left.textLength;
        });

        const best = candidates[0];
        return {
            fontSize: best.fontSize,
            lineHeight: best.lineHeight
        };
    };

    const getSafeTranslationAnchor = (node) => {
        if (!node?.parentElement) {
            return { host: node, mode: 'append' };
        }
        if (IS_REDDIT) {
            if (node.closest('h1, h2, h3, h4, [slot="title"]')) {
                return { host: node, mode: 'append' };
            }
            return { host: node, mode: 'afterend' };
        }
        if (isClippedContainer(node)) {
            return { host: node, mode: 'afterend' };
        }

        const nodeStyle = window.getComputedStyle(node);
        const parent = node.parentElement;
        const parentStyle = window.getComputedStyle(parent);
        const hasMultiElementContent = node.children.length > 1;
        const isInlineLike = /^(inline|contents)$/i.test(nodeStyle.display);
        const isFlexRow = parentStyle.display === 'flex' && !/^column/i.test(parentStyle.flexDirection || 'row');
        const isGridParent = parentStyle.display === 'grid' || parentStyle.display === 'inline-grid';

        if (isInlineLike || isFlexRow || isGridParent || hasMultiElementContent) {
            return { host: node, mode: 'afterend' };
        }
        return { host: node, mode: 'append' };
    };

    const ERROR_BOX_LINGER_MS = 5000;

    const removeTranslationBox = (box) => {
        try {
            box?.__gestureOnRemove?.();
        } catch {
            // Hook của môi trường khác.
        }
        if (box?.__gestureErrorTimer) {
            window.clearTimeout(box.__gestureErrorTimer);
            box.__gestureErrorTimer = 0;
        }
        ownedBoxes.delete(box);
        box?.remove();
        if (orphanObserver && !ownedBoxes.size) stopOrphanObserver();
    };

    const isInlineOwnedBox = (box) => {
        if (!box?.classList?.contains('gesture-inline-translate-box')) return false;
        const owner = box.dataset?.owner ?? box.getAttribute?.('data-owner');
        return owner !== 'quick-search';
    };

    const findTranslationBox = (node) => {
        const child = node.querySelector(`:scope > ${BOX_SELECTOR}`);
        if (isInlineOwnedBox(child)) return child;
        return isInlineOwnedBox(node.nextElementSibling) ? node.nextElementSibling : null;
    };

    inlineTranslate.dom = {
        hasMeaningfulText: detector.hasMeaningfulText,
        getTextKey: detector.getTextKey,
        ensureStyles,
        removeStyles,
        setAppearance,
        watchOrphanBoxes,
        // Quick-search boxes carry __gestureSourceNode too; track them in the same sweep so
        // an SPA-removed source does not leave them orphaned on screen.
        trackOrphanBox(box) {
            if (!box) return;
            ownedBoxes.add(box);
            watchOrphanBoxes();
        },
        // A box in its loading state; the result or error is filled in by setTranslationBox*.
        createTranslationBox({ textKey = '', targetNode = null } = {}) {
            ensureStyles();
            const wrapper = document.createElement('div');
            wrapper.className = 'gesture-inline-translate-box';
            wrapper.dataset.owner = 'inline-translate';
            wrapper.setAttribute?.('data-owner', 'inline-translate');
            wrapper.dataset.textKey = textKey ? String(textKey) : '';
            wrapper.title = 'Nhấn để đóng bản dịch';
            wrapper.tabIndex = 0;
            if (IS_REDDIT) {
                const slot = targetNode?.getAttribute('slot') || 'text-body';
                wrapper.setAttribute('slot', slot);
            }
            const content = document.createElement('div');
            content.className = 'gesture-inline-translate-text';
            content.setAttribute?.('aria-live', 'polite');
            content.setAttribute?.('aria-atomic', 'true');
            const typography = getSourceTypography(targetNode);
            if (typography?.fontSize) {
                // Cỡ chữ theo fontScale của người dùng (setting ở popup), lưu cỡ gốc để đổi setting
                // là tính lại được cho cả box đang mở trong setAppearance.
                const fontScale = getFontScale();
                content.__gestureBaseFontSize = typography.fontSize;
                content.style.fontSize = `${Math.max(typography.fontSize * fontScale, 12)}px`;
                if (typography?.lineHeight) {
                    content.__gestureBaseLineHeight = typography.lineHeight;
                    content.style.lineHeight = `${Math.max(
                        typography.lineHeight * (fontScale / DEFAULT_APPEARANCE.fontScale) * 0.98,
                        typography.fontSize || 0
                    )}px`;
                }
            }
            const meta = document.createElement('span');
            meta.className = 'gesture-inline-translate-meta';
            meta.textContent = 'đang dịch…';
            content.appendChild(meta);
            wrapper.appendChild(content);
            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'gesture-inline-translate-close';
            closeBtn.textContent = '×';
            closeBtn.title = 'Đóng bản dịch';
            closeBtn.setAttribute?.('aria-label', 'Đóng bản dịch');
            closeBtn.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                if (typeof wrapper.click === 'function') wrapper.click();
                else removeTranslationBox(wrapper);
            });
            wrapper.appendChild(closeBtn);
            wrapper.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                removeTranslationBox(wrapper);
            });
            // Enter/Space đóng box như một cú click (kể cả listener huỷ request đang chờ của manager);
            // trước đây box chỉ đóng được bằng chuột/chạm.
            wrapper.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                event.stopPropagation();
                if (typeof wrapper.click === 'function') wrapper.click();
                else removeTranslationBox(wrapper);
            });
            return wrapper;
        },
        setTranslationBoxResult(box, text) {
            if (box.__gestureErrorTimer) {
                window.clearTimeout(box.__gestureErrorTimer);
                box.__gestureErrorTimer = 0;
            }
            const content = box.firstElementChild;
            content.classList.remove('is-error');
            content.textContent = text;
        },
        setTranslationBoxError(box, message) {
            const content = box.firstElementChild;
            content.classList.add('is-error');
            content.style.fontSize = '';
            content.style.lineHeight = '';
            content.textContent = `⚠ ${String(message || 'Lỗi dịch tạm thời').slice(0, 120)}`;
            if (box.__gestureErrorTimer) {
                window.clearTimeout(box.__gestureErrorTimer);
            }
            box.__gestureErrorTimer = window.setTimeout(() => {
                box.__gestureErrorTimer = 0;
                removeTranslationBox(box);
            }, ERROR_BOX_LINGER_MS);
        },
        removeTranslationBox,
        removeAllTranslationBoxes() {
            for (const box of getBoxes()) {
                if (isInlineOwnedBox(box)) {
                    removeTranslationBox(box);
                }
            }
            if (!getBoxes().length) stopOrphanObserver();
        },
        insertTranslationBox(node, box) {
            const anchor = getSafeTranslationAnchor(node);
            box.__gestureSourceNode = node;
            if (anchor.mode === 'afterend') {
                anchor.host.insertAdjacentElement('afterend', box);
            } else {
                anchor.host.appendChild(box);
            }
            if (isInlineOwnedBox(box)) ownedBoxes.add(box);
            watchOrphanBoxes();
        },
        findRelatedTranslationBox(node, textKey) {
            const direct = findTranslationBox(node);
            if (direct) return direct;
            if (!textKey) return null;
            for (const box of document.querySelectorAll(`${BOX_SELECTOR}[data-text-key="${CSS.escape(String(textKey))}"]`)) {
                if (!isInlineOwnedBox(box)) continue;
                const sourceNode = box.__gestureSourceNode;
                if (!(sourceNode instanceof Node) || !(node instanceof Node)) continue;
                if (sourceNode === node || sourceNode.contains(node) || node.contains(sourceNode)) {
                    return box;
                }
            }
            return null;
        },
        showEditableSelectionOffer: selectionPanel.showEditableSelectionOffer.bind(selectionPanel),
        showEditableSelectionLoading: selectionPanel.showEditableSelectionLoading.bind(selectionPanel),
        showEditableSelectionResult: selectionPanel.showEditableSelectionResult.bind(selectionPanel),
        showEditableSelectionError: selectionPanel.showEditableSelectionError.bind(selectionPanel),
        hideEditableSelectionPanel: selectionPanel.hideEditableSelectionPanel.bind(selectionPanel),
        destroyEditableSelectionPanel: selectionPanel.destroyEditableSelectionPanel?.bind(selectionPanel),
        isEventInsideEditableSelectionPanel: selectionPanel.isEventInsideEditableSelectionPanel.bind(selectionPanel),
        hitTestTextBlock: detector.hitTestTextBlock,
        isInVideoZone: detector.isInVideoZone
    };
})();
