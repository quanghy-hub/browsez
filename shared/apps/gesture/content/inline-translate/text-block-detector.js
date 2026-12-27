(() => {
    const ext = globalThis.GestureExtension;
    const inlineTranslate = (ext.inlineTranslate = ext.inlineTranslate || {});
    const { JUNK, IS_REDDIT, REDDIT_SELECTORS, REDDIT_TITLE_SELECTORS, VALID_TAGS, PARAGRAPH_TAGS, HEADING_TAGS, CONTAINER_FALLBACK_TAGS } =
        inlineTranslate;

    const hasMeaningfulText = (text) => text.replace(JUNK, '').length > 0;
    const normalizeBlockText = (text) =>
        String(text || '')
            .replace(/\s+/g, ' ')
            .trim();
    // Key gồm tối đa 1000 ký tự đầu + tổng độ dài: hai block trùng tiền tố dài nhưng
    // khác độ dài không còn bị coi là một. Text ngắn (≤1000) giữ nguyên key như trước.
    const getTextKey = (text) => {
        const normalized = normalizeBlockText(text);
        return normalized.length > 1000 ? `${normalized.slice(0, 1000)}|${normalized.length}` : normalized;
    };
    const OWN_TRANSLATION_BOX_SELECTOR = '.gesture-inline-translate-box';
    const isOwnTranslationBox = (element) =>
        !!element?.classList?.contains?.(OWN_TRANSLATION_BOX_SELECTOR) || !!element?.matches?.(OWN_TRANSLATION_BOX_SELECTOR);
    // Candidate text must never include our own translation box: when an ancestor is
    // promoted, the polluted textKey misses the existing box and the old translation is
    // re-sent as if it were source text. Detach own boxes only for the read, then restore.
    const readElementTextWithoutOwnBoxes = (element) => {
        if (!element || isOwnTranslationBox(element)) return '';
        const read = () => String(element.innerText || element.textContent || '');
        let boxes;
        try {
            boxes = typeof element.querySelectorAll === 'function' ? [...element.querySelectorAll(OWN_TRANSLATION_BOX_SELECTOR)] : [];
        } catch {
            boxes = [];
        }
        if (!boxes.length) return read();
        const detached = boxes.map((box) => ({ box, parent: box.parentNode || box.parentElement || null, next: box.nextSibling || null }));
        for (const { box } of detached) box.remove?.();
        try {
            return read();
        } finally {
            for (const { box, parent, next } of [...detached].reverse()) {
                if (!parent) continue;
                try {
                    if (typeof parent.insertBefore === 'function' && next) parent.insertBefore(box, next);
                    else parent.appendChild?.(box);
                } catch {
                    // Box đã bị trang gỡ trong lúc đọc: không chèn lại được thì bỏ qua.
                }
            }
        }
    };
    const getElementText = (element) => normalizeBlockText(readElementTextWithoutOwnBoxes(element));

    // Bản dịch giữ xuống dòng (list, thơ, block nhiều dòng). Heuristic vẫn dùng normalizeBlockText.
    const normalizeTranslatableText = (text) =>
        String(text || '')
            .replace(/\r\n?/g, '\n')
            .replace(/[^\S\n]/g, ' ')
            .replace(/ {2,}/g, ' ')
            .split('\n')
            .map((line) => line.trim())
            .join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();

    const SKIP_TAGS =
        /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|CANVAS|IFRAME|VIDEO|AUDIO|BUTTON|INPUT|SELECT|TEXTAREA|IMG|PICTURE|SOURCE|MAP|AREA|FORM|LABEL|TABLE|UL|OL|DL)$/;
    const MAX_WALK_DEPTH = 14;
    // The background translator splits long text into chunks, so a long paragraph is
    // translatable instead of being rejected outright; still cap to bound one request.
    const MAX_BLOCK_CHARS = 10000;
    const MAX_REDDIT_BLOCK_CHARS = 10000;

    const isHiddenElement = (element) => {
        // checkVisibility rẻ hơn nhiều so với getComputedStyle (không ép full recalc)
        if (typeof element.checkVisibility === 'function') {
            return !element.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
        }
        return window.getComputedStyle(element).display === 'none';
    };

    const getMeaningfulChildBlocks = (element, textCache = null) => {
        const result = [];
        const children = element?.children || [];
        // Container feed có thể hàng trăm con: chặn số lượng quét để tránh
        // gọi innerText hàng loạt (mỗi lần là một layout pass tiềm ẩn).
        const limit = Math.min(children.length, 80);
        for (let index = 0; index < limit; index += 1) {
            const child = children[index];
            if (!(child instanceof HTMLElement) || child.classList.contains('gesture-inline-translate-box')) {
                continue;
            }
            const text = getCachedElementText(child, textCache);
            if (hasMeaningfulText(text) && text.length >= 24) {
                result.push(child);
            }
        }
        return result;
    };

    const getCachedElementText = (element, textCache) => {
        if (!textCache || !element) return getElementText(element);
        if (textCache.has(element)) return textCache.get(element);
        const text = getElementText(element);
        textCache.set(element, text);
        return text;
    };

    const isParagraphLikeCandidate = (element, text, textCache = null) => {
        if (!(element instanceof HTMLElement) || !VALID_TAGS.test(element.tagName)) return false;
        if (!hasMeaningfulText(text) || text.length > MAX_BLOCK_CHARS) return false;
        if (PARAGRAPH_TAGS.test(element.tagName)) return text.length >= 20;
        if (HEADING_TAGS.test(element.tagName)) return text.length >= 20;
        if (!CONTAINER_FALLBACK_TAGS.test(element.tagName)) return false;

        const childBlocks = getMeaningfulChildBlocks(element, textCache);
        const childCount = childBlocks.length;
        const textNodes = [...element.childNodes].filter(
            (node) => node.nodeType === Node.TEXT_NODE && normalizeBlockText(node.textContent || '').length >= 20
        );
        const ownParagraphChildren = childBlocks.filter((child) => PARAGRAPH_TAGS.test(child.tagName) || HEADING_TAGS.test(child.tagName));

        if (childCount === 0) return text.length >= 30;
        if (childCount === 1) return getCachedElementText(childBlocks[0], textCache) === text;
        if (textNodes.length > 0 && childCount <= 2) return text.length >= 40;
        if (ownParagraphChildren.length === 1 && childCount <= 2 && text.length <= 700) return true;
        return false;
    };

    const pickBetterBlock = (currentBest, candidate, candidateText, depth) => {
        if (!currentBest) {
            return { text: candidateText, node: candidate, depth };
        }

        const bestIsParagraph = PARAGRAPH_TAGS.test(currentBest.node.tagName) || HEADING_TAGS.test(currentBest.node.tagName);
        const nextIsParagraph = PARAGRAPH_TAGS.test(candidate.tagName) || HEADING_TAGS.test(candidate.tagName);

        if (nextIsParagraph && !bestIsParagraph) {
            return { text: candidateText, node: candidate, depth };
        }
        if (nextIsParagraph === bestIsParagraph) {
            const depthDelta = currentBest.depth - depth;
            if (Math.abs(depthDelta) <= 1) {
                if (Math.abs(candidateText.length - 280) < Math.abs(currentBest.text.length - 280)) {
                    return { text: candidateText, node: candidate, depth };
                }
            } else if (depth < currentBest.depth) {
                return { text: candidateText, node: candidate, depth };
            }
        }

        return currentBest;
    };

    const isClippedContainer = (element) => {
        for (
            let current = element, depth = 0;
            current && current !== document.body && depth < 3;
            current = current.parentElement, depth += 1
        ) {
            const style = window.getComputedStyle(current);
            if (/hidden|scroll|auto|clip/.test(`${style.overflow}${style.overflowY}`)) {
                return true;
            }
            if (style.maxHeight && style.maxHeight !== 'none') {
                return true;
            }
        }
        return false;
    };

    const pointInElement = (element, x, y) => {
        if (!(element instanceof Element)) {
            return false;
        }
        const rect = element.getBoundingClientRect();
        return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };

    const FLAIR_SELECTOR = '[slot="flair"], [data-testid*="flair" i], .flair, [id*="flair" i], faceplate-hovercard';

    const isFlairElement = (element) => {
        if (!(element instanceof Element)) return false;
        return !!element.matches?.(FLAIR_SELECTOR) || !!element.closest?.(FLAIR_SELECTOR);
    };

    // Text trả về lấy từ đúng node đã chọn, giữ xuống dòng, không kể box dịch của chính ta.
    const toTextBlock = (node, maxChars = MAX_BLOCK_CHARS) => {
        if (!node || isOwnTranslationBox(node)) return null;
        const text = normalizeTranslatableText(readElementTextWithoutOwnBoxes(node));
        return hasMeaningfulText(text) && text.length <= maxChars ? { text, node } : null;
    };

    const getRedditCommentBlock = (comment, originElement, x, y) => {
        if (!(comment instanceof Element)) return null;
        const selectors = [
            '[slot="comment"]',
            'div[id$="-comment-rtjson-content"]',
            'div[id$="-rtjson-content"]',
            '.md',
            '[data-click-id="text"]',
            'p'
        ];
        const seen = new Set();
        const candidates = [];
        for (const selector of selectors) {
            for (const el of comment.querySelectorAll(selector)) {
                if (seen.has(el)) continue;
                seen.add(el);
                if (isFlairElement(el)) continue;
                const raw = readElementTextWithoutOwnBoxes(el);
                const text = normalizeBlockText(raw);
                if (!text || !hasMeaningfulText(text)) continue;
                if (text.length < 24) continue;
                if (el.closest?.('header, [slot="commentMeta"], [slot="authorName"], faceplate-tracker')) {
                    if (text.length < 50) continue;
                }
                candidates.push({ el, text });
            }
        }
        if (candidates.length) {
            const inside = candidates.filter((candidate) => pointInElement(candidate.el, x, y));
            const ordered = inside.length ? inside : candidates.sort((a, b) => b.text.length - a.text.length);
            for (const candidate of ordered) {
                const block = toTextBlock(candidate.el, MAX_REDDIT_BLOCK_CHARS);
                if (block) {
                    return block;
                }
            }
            return null;
        }
        let current = originElement;
        while (current && current !== comment) {
            if (current instanceof HTMLElement && !isFlairElement(current)) {
                const t = normalizeBlockText(readElementTextWithoutOwnBoxes(current));
                if (hasMeaningfulText(t) && t.length >= 30 && isParagraphLikeCandidate(current, t)) {
                    const block = toTextBlock(current);
                    if (block) {
                        return block;
                    }
                }
            }
            current = current.parentElement;
        }
        return null;
    };

    const getTextBlock = (element, x = 0, y = 0) => {
        if (!element || element === document.body) {
            return null;
        }

        if (IS_REDDIT) {
            const post = element.closest('shreddit-post');
            if (post) {
                for (const selector of REDDIT_TITLE_SELECTORS) {
                    for (const candidate of post.querySelectorAll(selector)) {
                        if (isFlairElement(candidate)) continue;
                        if (!pointInElement(candidate, x, y)) continue;
                        const block = toTextBlock(candidate, MAX_REDDIT_BLOCK_CHARS);
                        if (block) {
                            return block;
                        }
                    }
                }
            }
            const comment = element.closest('shreddit-comment');
            if (comment) {
                const redditCommentBlock = getRedditCommentBlock(comment, element, x, y);
                if (redditCommentBlock) {
                    return redditCommentBlock;
                }
            }
            if (post) {
                const body = post.querySelector('shreddit-post-text-body');
                if (body) {
                    for (const selector of REDDIT_SELECTORS) {
                        const candidate = body.querySelector(selector);
                        if (!candidate || isFlairElement(candidate)) continue;
                        if (!pointInElement(candidate, x, y)) continue;
                        const block = toTextBlock(candidate, MAX_REDDIT_BLOCK_CHARS);
                        if (block) {
                            return block;
                        }
                    }
                }
            }
        }

        let current = element;
        let best = null;
        let depth = 0;
        const textCache = new Map();
        while (current && current !== document.body && depth < MAX_WALK_DEPTH) {
            if (IS_REDDIT && isFlairElement(current)) {
                current = current.parentElement;
                depth += 1;
                continue;
            }
            const tagName = current.tagName || '';
            // Bỏ qua nhanh tag phi văn bản TRƯỚC khi tính innerText (mỗi lần
            // innerText là một layout pass tiềm ẩn trên subtree lớn).
            if (!SKIP_TAGS.test(tagName)) {
                if (isHiddenElement(current)) {
                    current = current.parentElement;
                    depth += 1;
                    continue;
                }
                // Chỉ tính text với tag có cơ hội trở thành block; các tag còn
                // lại (FORM/TABLE/UL/…) trước đây bị loại sau khi đã tốn innerText.
                if (
                    PARAGRAPH_TAGS.test(tagName) ||
                    HEADING_TAGS.test(tagName) ||
                    CONTAINER_FALLBACK_TAGS.test(tagName) ||
                    VALID_TAGS.test(tagName)
                ) {
                    const text = getCachedElementText(current, textCache);
                    if (isParagraphLikeCandidate(current, text, textCache)) {
                        best = pickBetterBlock(best, current, text, depth);
                        if (PARAGRAPH_TAGS.test(tagName)) {
                            break;
                        }
                    }
                }
            }
            depth += 1;
            current = current.parentElement;
        }
        return best ? toTextBlock(best.node) : null;
    };

    const hitTestTextBlock = (x, y) => {
        const stack = document.elementsFromPoint(x, y);
        // Block chứa điểm chạm gần như luôn nằm trong vài layer gần nhất;
        // giới hạn tránh full-walk lặp lại trên các overlay trang trí.
        const limit = Math.min(stack.length, 8);
        for (let index = 0; index < limit; index += 1) {
            if (stack[index].closest('.gesture-inline-translate-box')) {
                continue;
            }
            const block = getTextBlock(stack[index], x, y);
            if (block) {
                return block;
            }
        }
        return null;
    };

    const MEDIA_CACHE_TTL_MS = 1500;
    let mediaCache = { at: 0, videos: [], frames: [] };

    // querySelectorAll('video'/'iframe') mỗi sự kiện chạm là phí vô ích: danh
    // sách media ít đổi trong ngắn hạn → cache TTL 1.5s (vị trí vẫn lấy live
    // qua getBoundingClientRect lúc gọi).
    const getMediaElements = () => {
        const now = Date.now();
        if (now - mediaCache.at > MEDIA_CACHE_TTL_MS) {
            mediaCache = {
                at: now,
                videos: [...document.querySelectorAll('video')],
                frames: [...document.querySelectorAll('iframe')]
            };
        }
        return mediaCache;
    };

    const isInVideoZone = (x, y) => {
        const inRect = (element) => {
            const rect = element.getBoundingClientRect();
            return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
        };
        const { videos, frames } = getMediaElements();
        return (
            videos.some((video) => video.offsetWidth && inRect(video)) ||
            frames.some(
                (frame) => frame.offsetWidth && inRect(frame) && /youtube|vimeo|dailymotion|twitch|facebook.*video|tiktok/i.test(frame.src)
            ) ||
            document
                .elementsFromPoint(x, y)
                .some((element) => element.closest?.('video, .html5-video-player, .jwplayer, .vjs-tech, .plyr, .flowplayer'))
        );
    };

    inlineTranslate.textBlockDetector = {
        hasMeaningfulText,
        normalizeBlockText,
        normalizeTranslatableText,
        getTextKey,
        isClippedContainer,
        getTextBlock,
        hitTestTextBlock,
        isInVideoZone
    };
})();
