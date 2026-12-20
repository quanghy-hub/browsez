(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.core = videoFloating.core || {};

    const viewport = ext?.shared?.viewportCore;
    const touch = ext?.shared?.touchCore;

    // `text` is rendered with textContent so page-supplied strings (quality labels,
    // iframe hosts, titles) can never inject markup into the host page.
    const el = (tag, cls, text) => {
        const element = document.createElement(tag);
        if (cls) element.className = cls;
        if (text !== undefined && text !== null && text !== '') element.textContent = String(text);
        return element;
    };

    // Only for static markup authored in this extension — never pass page data here.
    const elHtml = (tag, cls, trustedHtml) => {
        const element = document.createElement(tag);
        if (cls) element.className = cls;
        if (trustedHtml) element.innerHTML = trustedHtml;
        return element;
    };

    // Content script -> page world (page-api.js) over same-window postMessage with the bridge
    // marker. Structured clone works across Firefox Xrays, unlike CustomEvent.detail objects.
    const postToPageWorld = (payload) => {
        try {
            window.postMessage({ source: videoFloating.FVP_IFRAME_BRIDGE || 'fvp-page-bridge', ...payload }, '*');
        } catch {
            // Bridge delivery is best-effort.
        }
    };

    // Origin to address cross-frame messages to. Returns '' for unknown or opaque origins, and
    // callers then skip the message rather than falling back to '*' (tokens must never leak).
    const getOriginOf = (url) => {
        if (!url) return '';
        try {
            const origin = new URL(String(url), document.baseURI).origin;
            return origin && origin !== 'null' ? origin : '';
        } catch {
            return '';
        }
    };

    // The <iframe> element in this document whose window is `source` (light DOM first, then open shadow roots).
    // Window messages arrive constantly, so cache Window -> element: repeat messages hit the cache and
    // skip both scans. `expectedOrigin` gates before any deep walk — a light-DOM or cached match whose
    // src origin differs is dropped without walking shadow roots. Invalidated on frame load (controller).
    const frameElementCache = new WeakMap();
    const frameOriginOf = (iframe) => getOriginOf(iframe?.src || iframe?.getAttribute?.('src'));
    const originMismatches = (iframe, expectedOrigin) => {
        if (!expectedOrigin) return false;
        const origin = frameOriginOf(iframe);
        return !!origin && origin !== expectedOrigin;
    };
    const findFrameElement = (source, expectedOrigin) => {
        if (!source) return null;
        const cached = frameElementCache.get(source);
        if (cached) {
            if (cached.contentWindow === source && cached.isConnected !== false) {
                return originMismatches(cached, expectedOrigin) ? null : cached;
            }
            frameElementCache.delete(source);
        }
        const match = (list) => Array.from(list).find((iframe) => iframe.contentWindow === source) || null;
        const light = match(document.querySelectorAll('iframe'));
        if (light) {
            if (originMismatches(light, expectedOrigin)) return null;
            frameElementCache.set(source, light);
            return light;
        }
        const deep = match(queryAllDeep('iframe'));
        if (deep) {
            if (originMismatches(deep, expectedOrigin)) return null;
            frameElementCache.set(source, deep);
        }
        return deep;
    };
    const invalidateFrameElementCache = (source) => {
        if (source) frameElementCache.delete(source);
    };

    const QUALITY_LEVEL_TYPES = new Set(['yt', 'videojs', 'hls', 'shaka', 'plyr', 'src']);
    // Quality levels arrive from the page world / iframes, so they are untrusted: keep only
    // well-formed entries with plain-text labels and primitive values.
    const sanitizeQualityLevels = (levels) => {
        if (!Array.isArray(levels)) return [];
        const result = [];
        for (const level of levels.slice(0, 50)) {
            if (!level || typeof level !== 'object') continue;
            const type = String(level.type || '');
            if (!QUALITY_LEVEL_TYPES.has(type)) continue;
            const { value } = level;
            if (typeof value === 'number') {
                if (!Number.isFinite(value)) continue;
            } else if (typeof value !== 'string' || value.length > 2048) {
                continue;
            }
            const label =
                String(level.label ?? '')
                    .trim()
                    .slice(0, 40) || String(value).slice(0, 40);
            result.push({ label, value, active: level.active === true, type });
        }
        return result;
    };

    const PLACEHOLDER_HTML = '<div style="font-size:20px;opacity:.5">📺</div>';
    const createPlaceholder = () => elHtml('div', 'fvp-ph', PLACEHOLDER_HTML);

    const $ = (id) => document.getElementById(id);

    const getCoord = (event) => touch?.getPrimaryPoint?.(event) || { x: 0, y: 0 };

    // m:ss, or h:mm:ss from one hour; live streams (Infinity) and unknown durations read 0:00.
    const formatTime = (seconds) => {
        const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
        const hours = Math.floor(total / 3600);
        const minutes = Math.floor((total % 3600) / 60);
        const secs = String(total % 60).padStart(2, '0');
        return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}` : `${minutes}:${secs}`;
    };

    // Non-finite input (NaN seek ratio from a stateless agent) falls back to the finite min instead of
    // propagating NaN into commands/DOM styles.
    const clamp = (value, min, max) => {
        const fallback = Number.isFinite(min) ? min : 0;
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) return fallback;
        const result = viewport?.clamp?.(numeric, min, max) ?? Math.max(min, Math.min(max, numeric));
        return Number.isFinite(result) ? result : fallback;
    };

    const getRect = (node) => node?.getBoundingClientRect?.() || { width: 0, height: 0, left: 0, right: 0, top: 0, bottom: 0 };

    const isPointInRect = (x, y, rect) =>
        !!rect && rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

    // CSS transform for the floating media: a quarter-turn rotation plus zoom, and an optional
    // non-uniform fit scale (used to cover/fill with a floated iframe).
    const buildMediaTransform = ({ angle = 0, zoom = 1, scaleX = 1, scaleY = 1 } = {}) => {
        const transforms = [];
        if (angle) transforms.push(`rotate(${angle}deg)`);
        const sx = zoom * scaleX;
        const sy = zoom * scaleY;
        if (sx !== 1 || sy !== 1) transforms.push(sx === sy ? `scale(${sx})` : `scale(${sx}, ${sy})`);
        return transforms.join(' ');
    };

    const isSidewaysAngle = (angle) => angle === 90 || angle === 270;

    // Discovering open shadow roots needs a full `*` walk, which is the expensive part of
    // deep queries. Cache the list for the document root briefly so several queries in one
    // detection pass (videos, iframes, hit tests) share a single walk.
    const SHADOW_ROOT_CACHE_MS = 1000;
    let shadowRootCache = { at: 0, roots: [] };

    // Iterative walk with depth/node budgets: a hostile page nesting shadow hosts thousands deep must
    // not overflow the stack (recursive walk) or hang detection (unbounded scan).
    const SHADOW_WALK_MAX_DEPTH = 32;
    const SHADOW_WALK_MAX_NODES = 10000;
    const SHADOW_WALK_MAX_ROOTS = 500;
    const collectShadowRoots = (root) => {
        const roots = [];
        const visited = new Set();
        let budget = SHADOW_WALK_MAX_NODES;
        const stack = [{ currentRoot: root, depth: 0 }];
        while (stack.length && budget > 0 && roots.length < SHADOW_WALK_MAX_ROOTS) {
            const { currentRoot, depth } = stack.pop();
            if (!currentRoot || visited.has(currentRoot) || typeof currentRoot.querySelectorAll !== 'function') continue;
            visited.add(currentRoot);
            for (const host of currentRoot.querySelectorAll('*')) {
                if (--budget < 0 || roots.length >= SHADOW_WALK_MAX_ROOTS) break;
                if (host.shadowRoot && !visited.has(host.shadowRoot)) {
                    roots.push(host.shadowRoot);
                    if (depth < SHADOW_WALK_MAX_DEPTH) stack.push({ currentRoot: host.shadowRoot, depth: depth + 1 });
                }
            }
        }
        return roots;
    };

    const getShadowRoots = (root) => {
        if (root !== document) return collectShadowRoots(root);
        const now = Date.now();
        if (now - shadowRootCache.at > SHADOW_ROOT_CACHE_MS) {
            shadowRootCache = { at: now, roots: collectShadowRoots(root) };
        }
        return shadowRootCache.roots;
    };

    const queryAllDeep = (selector, root = document) => {
        if (!root || typeof root.querySelectorAll !== 'function') return [];
        const results = [...root.querySelectorAll(selector)];
        for (const shadowRoot of getShadowRoots(root)) {
            if (!shadowRoot.host?.isConnected) continue;
            for (const node of shadowRoot.querySelectorAll(selector)) results.push(node);
        }
        return results;
    };

    // Poll schedule for the media scanner. An idle frame backs off instead of re-walking the whole
    // DOM forever: one idle hour is ~123 polls (~13 deep walks) instead of 600 full scans.
    const DETECTION_POLL_SCHEDULE = Object.freeze({
        activeMs: 6000,
        slowMs: 12000,
        idleMs: 30000,
        slowAfterIdleScans: 3,
        idleAfterIdleScans: 4,
        deepRescanEveryIdleScans: 10
    });

    const getDetectionPollDelay = (idleScans) => {
        const { activeMs, slowMs, idleMs, slowAfterIdleScans, idleAfterIdleScans } = DETECTION_POLL_SCHEDULE;
        if (idleScans < slowAfterIdleScans) return activeMs;
        if (idleScans < idleAfterIdleScans) return slowMs;
        return idleMs;
    };

    // Cheap probe before a deep scan: one native selector run over the light DOM, no shadow walk and
    // no layout. When it finds nothing, the deep scan would only repeat the previous answer.
    const MEDIA_HOST_SELECTOR = 'video, audio, iframe, embed';
    const hasMediaHost = () => !!document?.querySelector?.(MEDIA_HOST_SELECTOR);
    // Media can also appear inside a shadow tree without a light-DOM mutation the observer would see,
    // so a frame whose last walk found shadow roots always gets the deep scan.
    const hasLiveShadowRoots = () => shadowRootCache.roots.some((root) => root?.host?.isConnected);

    // Event-driven media detection: run `fn` (debounced) when media/iframes are added or
    // removed or start playing, plus a fallback poll for CSS/visibility-only changes.
    // `fn` reports whether it found media, so a frame that keeps finding nothing can back off.
    // Never runs while the tab is hidden.
    const MEDIA_NODE_RE = /^(VIDEO|AUDIO|IFRAME)$/;
    const isMediaNode = (node) =>
        node?.nodeType === 1 &&
        (MEDIA_NODE_RE.test(node.nodeName) ||
            (node.firstElementChild && typeof node.querySelector === 'function' && !!node.querySelector('video, audio, iframe')));

    const createDetectionScheduler = (fn, { debounceMs = 250, observe = true } = {}) => {
        let debounceTimer = 0;
        let pollTimer = 0;
        let destroyed = false;
        let idleScans = 0;
        // null = no scan yet, otherwise the result of the last deep scan.
        let lastScanFoundMedia = null;
        let skippedScans = 0;

        const shouldSkipDeepScan = () =>
            lastScanFoundMedia === false &&
            skippedScans < DETECTION_POLL_SCHEDULE.deepRescanEveryIdleScans &&
            !hasMediaHost() &&
            !hasLiveShadowRoots();

        const run = () => {
            if (destroyed || document.hidden) return;
            if (shouldSkipDeepScan()) {
                // A skipped scan counts as idle: the deep walk would have found nothing.
                skippedScans += 1;
                idleScans += 1;
                return;
            }
            skippedScans = 0;
            let found = false;
            try {
                found = Boolean(fn());
            } catch {
                // Detection is best-effort.
            }
            lastScanFoundMedia = found;
            idleScans = found ? 0 : idleScans + 1;
        };

        const schedulePoll = () => {
            if (pollTimer) clearTimeout(pollTimer);
            pollTimer = 0;
            if (destroyed || document.hidden) return;
            pollTimer = setTimeout(() => {
                pollTimer = 0;
                run();
                schedulePoll();
            }, getDetectionPollDelay(idleScans));
        };

        const schedule = () => {
            if (destroyed || document.hidden) return;
            // Any DOM/media/visibility hit puts this frame straight back on the active interval.
            idleScans = 0;
            schedulePoll();
            if (debounceTimer) return;
            debounceTimer = setTimeout(() => {
                debounceTimer = 0;
                run();
            }, debounceMs);
        };
        const onMediaEvent = () => schedule();
        const onVisibilityChange = () => {
            if (!document.hidden) schedule();
        };
        // A user scrolling an idle frame is activity too: back to the active interval. The cheap
        // `idleScans` guard keeps the listener free while the frame is already on 6 s.
        const onUserScroll = () => {
            if (idleScans) schedule();
        };
        let observer = null;
        if (observe && typeof MutationObserver === 'function' && document.documentElement) {
            observer = new MutationObserver((records) => {
                if (debounceTimer) return;
                for (const record of records) {
                    for (const node of record.addedNodes) {
                        if (isMediaNode(node)) return schedule();
                    }
                    for (const node of record.removedNodes) {
                        if (isMediaNode(node)) return schedule();
                    }
                }
            });
            observer.observe(document.documentElement, { childList: true, subtree: true });
        }
        const MEDIA_EVENTS = ['play', 'loadedmetadata', 'emptied'];
        MEDIA_EVENTS.forEach((type) => window.addEventListener(type, onMediaEvent, true));
        document.addEventListener('visibilitychange', onVisibilityChange);
        window.addEventListener('scroll', onUserScroll, { capture: true, passive: true });
        schedulePoll();
        return {
            schedule,
            runNow: run,
            destroy() {
                destroyed = true;
                clearTimeout(debounceTimer);
                clearTimeout(pollTimer);
                observer?.disconnect();
                MEDIA_EVENTS.forEach((type) => window.removeEventListener(type, onMediaEvent, true));
                window.removeEventListener('scroll', onUserScroll, { capture: true });
                document.removeEventListener('visibilitychange', onVisibilityChange);
            }
        };
    };

    const getViewportIntersection = (rect) => {
        if (!rect?.width || !rect?.height) {
            return { area: 0, ratio: 0 };
        }
        const left = Math.max(0, rect.left);
        const right = Math.min(window.innerWidth || 0, rect.right);
        const top = Math.max(0, rect.top);
        const bottom = Math.min(window.innerHeight || 0, rect.bottom);
        const width = Math.max(0, right - left);
        const height = Math.max(0, bottom - top);
        const area = width * height;
        return {
            area,
            ratio: area / Math.max(1, rect.width * rect.height)
        };
    };

    const getViewportCenterDistance = (rect) => {
        const centerX = (window.innerWidth || 0) / 2;
        const centerY = (window.innerHeight || 0) / 2;
        const videoX = rect.left + rect.width / 2;
        const videoY = rect.top + rect.height / 2;
        return Math.hypot(videoX - centerX, videoY - centerY);
    };

    const getTopVideoAtPoint = (x, y) => {
        if (typeof document.elementsFromPoint === 'function') {
            for (const node of document.elementsFromPoint(x, y)) {
                if (!(node instanceof Element)) continue;
                const video = node.tagName === 'VIDEO' || node.tagName === 'AUDIO' ? node : node.closest?.('video, audio');
                if (video?.isConnected && !video.closest('#fvp-wrapper')) return video;
            }
        }
        return null;
    };

    const isPointInFloatingUI = (x, y) =>
        ['fvp-container', 'fvp-master-icon', 'fvp-menu'].some((id) => {
            const node = $(id);
            return !!node?.isConnected && isPointInRect(x, y, getRect(node));
        });

    const getFullscreenEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;

    videoFloating.core.utils = {
        el,
        elHtml,
        createPlaceholder,
        postToPageWorld,
        getOriginOf,
        findFrameElement,
        invalidateFrameElementCache,
        createDetectionScheduler,
        DETECTION_POLL_SCHEDULE,
        sanitizeQualityLevels,
        $,
        getCoord,
        formatTime,
        clamp,
        getRect,
        isPointInRect,
        buildMediaTransform,
        isSidewaysAngle,
        queryAllDeep,
        getViewportIntersection,
        getViewportCenterDistance,
        getTopVideoAtPoint,
        isPointInFloatingUI,
        getFullscreenEl
    };
})();
