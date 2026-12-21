(() => {
    const ext = globalThis.GestureExtension;

    const BASE_EXTENSION_UI_SELECTORS = [
        '#fvp-master-icon',
        '#fvp-menu',
        '#fvp-container',
        '#gesture-ext-pager',
        '.gesture-google-search-trigger',
        '.gesture-google-search-panel',
        '#gesture-quick-search-ui-host',
        '.gesture-quick-search-bubble'
    ];

    const getSelectorList = (extraSelectors = []) => [...new Set([...BASE_EXTENSION_UI_SELECTORS, ...extraSelectors].filter(Boolean))];

    const matchesExtensionUi = (node, selector) => {
        if (!(node instanceof Element)) return false;
        try {
            return !!node.closest?.(selector);
        } catch {
            return false;
        }
    };

    const isExtensionUiTarget = (eventOrTarget, extraSelectors = []) => {
        const selector = getSelectorList(extraSelectors).join(', ');
        if (!selector) return false;

        if (typeof eventOrTarget?.composedPath === 'function') {
            return eventOrTarget.composedPath().some((node) => matchesExtensionUi(node, selector));
        }

        return matchesExtensionUi(eventOrTarget, selector);
    };

    ext.shared.extensionUiGuard = {
        BASE_EXTENSION_UI_SELECTORS,
        getSelectorList,
        isExtensionUiTarget
    };
})();
