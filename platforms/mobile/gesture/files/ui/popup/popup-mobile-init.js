(() => {
    // Mobile popup viewports are sized by content, so 100vh/100dvh resolve to the
    // small initial height and the sheet grows progressively. Pin an explicit pixel
    // height from the screen before first paint (same pattern as session's platform-flags.js).
    try {
        const s = window.screen || {};
        const h = typeof s.height === 'number' && s.height > 0 ? s.height : s.availHeight;
        if (typeof h === 'number' && h > 0) {
            document.documentElement.style.setProperty('--popup-h', `${h}px`);
        }
    } catch {
        // Screen height is a progressive enhancement; CSS fallback still applies.
    }
})();
