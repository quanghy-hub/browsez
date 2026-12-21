(() => {
    const ext = globalThis.GestureExtension;
    ext.gestures = ext.gestures || {};

    const OVERLAY_SELECTOR =
        'dialog[open], [aria-modal="true"], .fancybox-container, .fancybox-is-open, .lg-outer.lg-visible, .pswp--open, .lightbox--open';

    const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // Từ khóa chữ Latin (kể cả tiếng Việt) chỉ khớp nguyên từ: 'prev' không khớp 'Preview'.
    // Ký hiệu và CJK giữ includes.
    const toMatcher = (keyword) => {
        if (/^[\p{Script=Latin}\p{M}]+$/u.test(keyword)) {
            const pattern = new RegExp('(^|[^\\p{L}\\p{N}])' + escapeRegExp(keyword) + '($|[^\\p{L}\\p{N}])', 'iu');
            return (text) => pattern.test(text);
        }
        return (text) => text.includes(keyword);
    };

    const isHttpHref = (href) => {
        try {
            const protocol = new URL(href).protocol;
            return protocol === 'http:' || protocol === 'https:';
        } catch {
            return false;
        }
    };

    const hasRelToken = (el, targetRel) => {
        if (!targetRel) return false;
        const raw = el?.getAttribute?.('rel');
        if (!raw) return false;
        const expected = String(targetRel).toLowerCase();
        return String(raw).toLowerCase().split(/\s+/).includes(expected);
    };

    const findLink = (keywords, relType) => {
        if (relType) {
            let rel = null;
            try {
                rel = document.querySelector(`a[rel~="${relType}" i], link[rel~="${relType}" i]`);
            } catch {
                // Selector flag unsupported by minimal DOM; fall back to scanning [rel] below.
            }
            if (rel && hasRelToken(rel, relType) && rel.href && isHttpHref(rel.href)) return rel.href;
            for (const candidate of document.querySelectorAll?.('a[rel], link[rel]') || []) {
                if (hasRelToken(candidate, relType) && candidate?.href && isHttpHref(candidate.href)) return candidate.href;
            }
        }

        const matchers = keywords.map(toMatcher);
        const isVisibleAnchor = (anchor) => {
            if (anchor.hidden || anchor.getAttribute?.('hidden') !== null) return false;
            const style = anchor.getAttribute?.('style') || '';
            if (/display\s*:\s*none|visibility\s*:\s*hidden/.test(style)) return false;
            try {
                return typeof anchor.getClientRects !== 'function' || anchor.getClientRects().length > 0;
            } catch {
                return true;
            }
        };
        const anchorText = (anchor) =>
            (anchor.textContent || '').trim() || (anchor.innerText || '').trim() || (anchor.getAttribute?.('aria-label') || '').trim();
        const matchesKeywords = (anchor) => {
            const text = anchorText(anchor);
            // Link dài (đoạn văn, tiêu đề bài) thường không phải nút điều hướng trang.
            if (text.length > 40) return false;
            return matchers.some((matches) => matches(text.toLowerCase()));
        };
        const anchors = [...document.querySelectorAll('a[href]')].filter((anchor) => isVisibleAnchor(anchor) && isHttpHref(anchor.href));
        // Ưu tiên link phân trang thật: rel khớp, nằm trong nav/head/khối pagination.
        const preferred = anchors.filter((anchor) => {
            if (relType && hasRelToken(anchor, relType)) return true;
            try {
                return !!anchor.closest?.('nav, head, [role="navigation"], [class*="pag"]');
            } catch {
                return false;
            }
        });
        for (const anchor of [...preferred, ...anchors]) {
            if (matchesKeywords(anchor)) return anchor.href;
        }

        return null;
    };

    // Lightbox/modal đang mở thì phím mũi tên thuộc về trang, không lật trang.
    // Dùng querySelectorAll: dialog ẩn đứng trước không được che dialog đang mở phía sau.
    const isOverlayOpen = () => [...document.querySelectorAll(OVERLAY_SELECTOR)].some((el) => el.getClientRects().length > 0);

    // Hàm thuần (string in / string out): suy diễn quy luật số của URL phân trang
    // rồi nhảy `hops` bước một lần. Ưu tiên param query số, sau đó đến segment
    // path kết thúc bằng số. Trả về null nếu không tìm thấy pattern.
    const buildHoppedHref = (currentUrlString, nextUrlString, dir, hops) => {
        const current = new URL(currentUrlString);
        const next = new URL(nextUrlString, currentUrlString);

        const isPageLikeKey = (key) => /page|^(p|pg)$/i.test(key);
        for (const [key, value] of next.searchParams) {
            if (!/^\d+$/.test(value)) continue;
            // Chỉ nhảy trên param phân trang: param số đầu tiên khác trang hiện tại
            // có thể là id/năm/kích thước không liên quan. Param page-like chưa có trên
            // URL hiện tại thì suy ngược vị trí từ link đích như trước.
            if (!isPageLikeKey(key)) continue;
            const currentValue = current.searchParams.get(key);
            if (currentValue === value) continue;

            const currentNumber = currentValue !== null && /^\d+$/.test(currentValue) ? +currentValue : +value - dir;
            const step = +value - currentNumber;
            if (!step || Math.sign(step) !== Math.sign(dir)) continue;

            next.searchParams.set(key, String(Math.max(1, currentNumber + step * hops)));
            return next.href;
        }

        const currentParts = current.pathname.split('/');
        const nextParts = next.pathname.split('/');
        const splitTrailingNumber = (segment) => {
            const match = segment.match(/^(.*?)(\d+)$/);
            return match ? { prefix: match[1], value: +match[2] } : null;
        };

        for (let i = 0; i < Math.max(currentParts.length, nextParts.length); i += 1) {
            const currentPart = currentParts[i] || '';
            const nextPart = nextParts[i] || '';
            if (currentPart === nextPart) continue;

            const nextParsed = splitTrailingNumber(nextPart);
            if (!nextParsed) continue;

            const currentParsed = splitTrailingNumber(currentPart);
            // Không nhảy sang segment có tiền tố khác (vd. foo.123 -> bar.124 là hai chủ đề khác nhau).
            if (currentParsed && currentParsed.prefix !== nextParsed.prefix) continue;
            if (currentPart && !currentParsed) continue;

            const startValue = currentParsed ? currentParsed.value : nextParsed.value - dir;
            const step = nextParsed.value - startValue;
            if (!step || Math.sign(step) !== Math.sign(dir)) continue;

            nextParts[i] = `${nextParsed.prefix}${Math.max(1, startValue + step * hops)}`;
            next.pathname = nextParts.join('/');
            return next.href;
        }

        return null;
    };

    const goPage = (dir, hops = 1, isMax = false) => {
        const navigate = (href) => {
            if (href && isHttpHref(href)) location.href = href;
        };
        if (isMax) {
            const href = findLink(dir > 0 ? ['last', 'cuối', '末'] : ['first', 'đầu', '首'], dir > 0 ? 'last' : 'first');
            navigate(href);
            return;
        }

        const href = findLink(
            dir > 0 ? ['next', 'tiếp', 'sau', '»', '›', '下一'] : ['prev', 'trước', 'lùi', '«', '‹', '上一'],
            dir > 0 ? 'next' : 'prev'
        );
        if (!href) return;
        if (hops <= 1) {
            navigate(href);
            return;
        }

        try {
            navigate(buildHoppedHref(location.href, href, dir, hops) || href);
        } catch {
            navigate(href);
        }
    };

    const ensurePagerStyles = () => {
        if (document.getElementById('gesture-ext-pager-style')) return;
        const style = document.createElement('style');
        style.id = 'gesture-ext-pager-style';
        style.textContent =
            '#gesture-ext-pager{position:fixed;top:20px;left:50%;transform:translateX(-50%);background:#1a1a1ae6;color:#fff;padding:8px 16px;border-radius:20px;font:13px/1.4 system-ui;z-index:2147483647;pointer-events:none;opacity:0;transition:opacity .2s}#gesture-ext-pager.show{opacity:1}@media (prefers-reduced-motion: reduce){#gesture-ext-pager{transition:none}}';
        (document.head || document.documentElement).appendChild(style);
    };

    ext.gestures.desktopPager = {
        findLink,
        buildHoppedHref,
        goPage,
        ensurePagerStyles,
        isOverlayOpen
    };
})();
