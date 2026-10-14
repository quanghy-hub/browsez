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

    // Shared secret between this extension's frames (top-frame controller <-> iframe agents).
    // It lives in extension storage, which page scripts cannot read, so a hostile embedding
    // page cannot forge `fvp-iframe-command` messages into a third-party player iframe.
    const FRAME_BRIDGE_TOKEN_KEY = 'fvpFrameBridgeToken';
    let frameBridgeToken = '';
    let frameBridgeTokenPromise = null;
    let frameBridgeTokenListening = false;

    const createRandomToken = () => {
        const bytes = new Uint8Array(16);
        globalThis.crypto.getRandomValues(bytes);
        return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    };

    const isValidBridgeToken = (value) => typeof value === 'string' && value.length >= 16;

    const listenForBridgeTokenChanges = () => {
        if (frameBridgeTokenListening) return;
        frameBridgeTokenListening = true;
        try {
            globalThis.chrome?.storage?.onChanged?.addListener((changes, areaName) => {
                if (areaName !== 'local' || !changes?.[FRAME_BRIDGE_TOKEN_KEY]) return;
                const next = changes[FRAME_BRIDGE_TOKEN_KEY].newValue;
                if (isValidBridgeToken(next)) frameBridgeToken = next;
            });
        } catch {
            // Storage events are optional; the token is re-read on demand.
        }
    };

    const ensureFrameBridgeToken = () => {
        if (frameBridgeToken) return Promise.resolve(frameBridgeToken);
        if (frameBridgeTokenPromise) return frameBridgeTokenPromise;
        const storage = ext?.shared?.storage;
        if (!storage?.getLocal || !storage?.setLocal) return Promise.resolve('');
        listenForBridgeTokenChanges();
        frameBridgeTokenPromise = (async () => {
            const stored = (await storage.getLocal([FRAME_BRIDGE_TOKEN_KEY]))?.[FRAME_BRIDGE_TOKEN_KEY];
            if (isValidBridgeToken(stored)) return stored;
            await storage.setLocal({ [FRAME_BRIDGE_TOKEN_KEY]: createRandomToken() });
            // Re-read so concurrent frames converge on the last written value.
            return (await storage.getLocal([FRAME_BRIDGE_TOKEN_KEY]))?.[FRAME_BRIDGE_TOKEN_KEY] || '';
        })()
            .then((token) => {
                if (isValidBridgeToken(token) && !frameBridgeToken) frameBridgeToken = token;
                return frameBridgeToken;
            })
            .catch(() => '')
            .finally(() => {
                frameBridgeTokenPromise = null;
            });
        return frameBridgeTokenPromise;
    };

    const getFrameBridgeToken = () => frameBridgeToken;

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

    const formatTime = (seconds) => `${Math.floor(seconds / 60)}.${(Math.floor(seconds) % 60).toString().padStart(2, '0')}`;

    const clamp = (value, min, max) => viewport?.clamp?.(value, min, max) ?? Math.max(min, Math.min(max, value));

    const getRect = (node) => node?.getBoundingClientRect?.() || { width: 0, height: 0, left: 0, right: 0, top: 0, bottom: 0 };

    // Discovering open shadow roots needs a full `*` walk, which is the expensive part of
    // deep queries. Cache the list for the document root briefly so several queries in one
    // detection pass (videos, iframes, hit tests) share a single walk.
    const SHADOW_ROOT_CACHE_MS = 1000;
    let shadowRootCache = { at: 0, roots: [] };

    const collectShadowRoots = (root) => {
        const roots = [];
        const visited = new Set();
        const walk = (currentRoot) => {
            if (!currentRoot || visited.has(currentRoot) || typeof currentRoot.querySelectorAll !== 'function') return;
            visited.add(currentRoot);
            for (const host of currentRoot.querySelectorAll('*')) {
                if (host.shadowRoot) {
                    roots.push(host.shadowRoot);
                    walk(host.shadowRoot);
                }
            }
        };
        walk(root);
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

    // Event-driven media detection: run `fn` (debounced) when media/iframes are added or
    // removed or start playing, plus a slow fallback poll for CSS/visibility-only changes.
    // Never runs while the tab is hidden.
    const MEDIA_NODE_RE = /^(VIDEO|AUDIO|IFRAME)$/;
    const isMediaNode = (node) =>
        node?.nodeType === 1 &&
        (MEDIA_NODE_RE.test(node.nodeName) ||
            (node.firstElementChild && typeof node.querySelector === 'function' && !!node.querySelector('video, audio, iframe')));

    const createDetectionScheduler = (fn, { debounceMs = 250, fallbackMs = 6000, observe = true } = {}) => {
        let timer = 0;
        let destroyed = false;
        const run = () => {
            timer = 0;
            if (destroyed || document.hidden) return;
            try {
                fn();
            } catch {
                // Detection is best-effort.
            }
        };
        const schedule = () => {
            if (destroyed || timer || document.hidden) return;
            timer = setTimeout(run, debounceMs);
        };
        const onMediaEvent = () => schedule();
        const onVisibilityChange = () => {
            if (!document.hidden) schedule();
        };
        let observer = null;
        if (observe && typeof MutationObserver === 'function' && document.documentElement) {
            observer = new MutationObserver((records) => {
                if (timer) return;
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
        const pollTimer = setInterval(() => {
            if (!document.hidden) run();
        }, fallbackMs);
        return {
            schedule,
            runNow: run,
            destroy() {
                destroyed = true;
                clearTimeout(timer);
                clearInterval(pollTimer);
                observer?.disconnect();
                MEDIA_EVENTS.forEach((type) => window.removeEventListener(type, onMediaEvent, true));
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

    const isPointInFloatingUI = (x, y) => {
        for (const id of ['fvp-container', 'fvp-master-icon', 'fvp-menu']) {
            const node = $(id);
            if (node?.isConnected) {
                const rect = getRect(node);
                if (rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
                    return true;
                }
            }
        }
        return false;
    };

    const getFullscreenEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;

    videoFloating.core.utils = {
        el,
        elHtml,
        createPlaceholder,
        postToPageWorld,
        getOriginOf,
        ensureFrameBridgeToken,
        getFrameBridgeToken,
        createDetectionScheduler,
        sanitizeQualityLevels,
        $,
        getCoord,
        formatTime,
        clamp,
        getRect,
        queryAllDeep,
        getViewportIntersection,
        getViewportCenterDistance,
        getTopVideoAtPoint,
        isPointInFloatingUI,
        getFullscreenEl
    };
})();
