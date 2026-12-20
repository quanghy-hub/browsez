// ============================================
// PAGE CONTEXT API (runs in MAIN world)
// Provides access to YouTube/HLS/player APIs
// that are not available from isolated world
// ============================================
(function () {
    'use strict';

    const FVP_IFRAME_BRIDGE = 'fvp-page-bridge';

    // Free-preview meters on watch pages count wall-clock seconds in a slow interval and, once the
    // allowance is spent, write a lock flag and replace the player. The media itself is complete, so
    // the counter is the only thing that ends the video early. The meter identifies itself by saving
    // its progress key; reading that key is enough to know the tab meters previews. Reading leaves
    // every page API native: this script never replaces timers or storage methods.
    // Strict shape: the suffix is alphanumerics, underscore or hyphen only, so a storage key can
    // never smuggle cookie separators (';', '=', whitespace) into the document.cookie writes below.
    const METER_KEY_PATTERN = /^vip_(locked_movie|watch_sec)_[A-Za-z0-9_-]+$/i;
    // The meter starts only after the player is ready, so the key is looked for again a few times.
    const METER_LOOK_MS = [400, 1200, 3000, 6000, 10000, 15000];

    // One flag for the whole tab: the frame that sees the meter sets it, and every same-origin frame
    // below reads it. The flag is used twice: the top frame's value is the licence to lift the
    // player's own cap (meteredTab below), while the message-mute listener uses this frame's own
    // value and never reads window.top (see mute listener). Both limits cut the same video short.
    let meterStopped = false;
    const markMeterStopped = () => {
        meterStopped = true;
        try {
            window.__fvpPreviewMeterStopped = true;
        } catch {
            // The cross-frame hint is best-effort.
        }
    };

    // Which meter keys the page holds right now, across both stores and the cookie jar.
    const meterKeys = () => {
        const keys = new Set();
        for (const storeName of ['localStorage', 'sessionStorage']) {
            try {
                const store = window[storeName];
                if (!store) continue;
                for (let i = 0; i < store.length; i += 1) {
                    const key = store.key(i);
                    if (typeof key === 'string' && METER_KEY_PATTERN.test(key)) keys.add(key);
                }
            } catch {
                // Blocked storage just means this store cannot answer.
            }
        }
        try {
            const jar = String(document.cookie || '').split(';');
            for (const entry of jar) {
                const name = entry.split('=')[0].trim();
                if (name && METER_KEY_PATTERN.test(name)) keys.add(name);
            }
        } catch {
            // Cookie access can throw in sandboxed frames.
        }
        return [...keys];
    };

    // A spent allowance is saved under the meter's own key and would shorten the next visit, so those
    // keys are dropped once. Nothing else in the page's state is read or written.
    const resetMeterState = () => {
        const keys = meterKeys();
        if (keys.length === 0) return false;
        for (const storeName of ['localStorage', 'sessionStorage']) {
            let store;
            try {
                store = window[storeName];
            } catch {
                continue;
            }
            if (!store) continue;
            for (const key of keys) {
                try {
                    store.removeItem(key);
                } catch {
                    // Nothing to do when the store refuses.
                }
            }
        }
        for (const key of keys.filter((candidate) => METER_KEY_PATTERN.test(candidate))) {
            try {
                document.cookie = `${key}=; Max-Age=0; path=/`;
                document.cookie = `${key}=; Max-Age=0; path=/; domain=.${window.location.hostname.replace(/^www\./, '')}`;
            } catch {
                // Cookie access can throw in sandboxed frames.
            }
        }
        return true;
    };

    // Deleting meter state mutates the site's storage/cookies, so it is gated on an explicit
    // float signal: the bridge guard-mode flag (page-api.js), a wrapped floating element, or a
    // verified Artplayer video. Detection alone (below) never writes, so config-off or
    // never-floated pages keep their state untouched.
    const meterFloatActive = () => {
        try {
            if (typeof guardModeActive !== 'undefined' && guardModeActive) return true;
        } catch {
            // guardModeActive is declared later in this bundle; during initial load it is unreadable.
        }
        try {
            if (document.querySelector?.('#fvp-wrapper video, #fvp-wrapper audio')) return true;
        } catch {
            // A hostile document just means no float signal from the DOM.
        }
        return !!(window.artInstance && window.artInstance.video);
    };

    // Look, do not hook: the meter's own progress key is the whole signal. Detection flags the
    // tab immediately; the destructive reset (and the guard sweep that needs it) waits for float.
    const noteMeter = () => {
        if (meterKeys().length === 0 && !meterStopped) return;
        markMeterStopped();
        if (!meterFloatActive()) return;
        resetMeterState();
        suspendPlaybackGuards();
    };

    if (meterKeys().length > 0) markMeterStopped();
    METER_LOOK_MS.forEach((delay) => setTimeout(noteMeter, delay));
