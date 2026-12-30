(() => {
    // Mobile popup viewports are sized by content, so 100vh/100dvh resolve to the
    // small initial height and the sheet grows progressively. Pin an explicit pixel
    // height before first paint (same pattern as session's platform-flags.js), then
    // keep it in sync with visualViewport/orientation: rotating to landscape must
    // shrink the sheet instead of overflowing (min-height: 600px is dropped in
    // landscape in popup-mobile.css).
    const computePopupHeight = () => {
        const s = window.screen || {};
        const vv = window.visualViewport;
        const landscape = (typeof s.orientation?.type === 'string' && s.orientation.type.startsWith('landscape'))
            || window.innerWidth > window.innerHeight;
        if (landscape && typeof vv?.height === 'number' && vv.height > 0) return vv.height;
        if (typeof s.height === 'number' && s.height > 0) return s.height;
        if (typeof s.availHeight === 'number' && s.availHeight > 0) return s.availHeight;
        return typeof vv?.height === 'number' && vv.height > 0 ? vv.height : 0;
    };
    const applyPopupHeight = () => {
        const h = computePopupHeight();
        if (h > 0) {
            document.documentElement.style.setProperty('--popup-h', `${h}px`);
        }
    };
    try {
        applyPopupHeight();
    } catch {
        // Screen height is a progressive enhancement; CSS fallback still applies.
    }
    try {
        window.visualViewport?.addEventListener('resize', applyPopupHeight);
        window.addEventListener?.('orientationchange', applyPopupHeight);
    } catch {
        // Static pin from first paint still applies.
    }
})();
