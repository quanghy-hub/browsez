(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});

    videoFloating.FVP_IFRAME_BRIDGE = 'fvp-page-bridge';
    // One z-index scale for the floating UI: player < menu < icon. Keep the tiers close so the
    // whole feature stays inside the top of the page's stacking order.
    videoFloating.Z_INDEX = Object.freeze({ player: 2147483000, menu: 2147483001, icon: 2147483002 });
    videoFloating.FIT_MODES = Object.freeze(['contain', 'cover', 'fill']);
    videoFloating.FIT_ICONS = Object.freeze(['⤢', '🔍', '↔']);
    videoFloating.ZOOM_LEVELS = Object.freeze([1, 1.5, 2, 3]);
    videoFloating.ZOOM_ICONS = Object.freeze(['+', '++', '+++', '-']);
    videoFloating.WHEEL_GESTURE = Object.freeze({
        switchThreshold: 24,
        switchCooldownMs: 90,
        idleMs: 180,
        seekSecondsPerPixel: 0.07
    });
    videoFloating.VIDEO_IFRAME_PATTERN =
        /youtube\.com|youtu\.be|youtube-nocookie\.com|player\.vimeo\.com|vimeo\.com|dailymotion\.com|twitch\.tv|tiktok\.com|facebook\.com|jwplayer|brightcove|wistia|v\.redd\.it|redditmedia\.com|reddit\.com\/media|embed|player|video/i;
    videoFloating.DEFAULT_VIDEO_FLOATING_CONFIG = Object.freeze({
        enabled: true,
        swipeLong: 0.3,
        swipeShort: 0.15,
        shortThreshold: 200,
        minSwipeDistance: 30,
        verticalTolerance: 80,
        diagonalThreshold: 1.5,
        realtimePreview: true,
        throttle: 15,
        forwardStep: 5,
        hotkeys: true,
        noticeFontSize: 14,
        backgroundSeekExcludedHosts: []
    });
})();
