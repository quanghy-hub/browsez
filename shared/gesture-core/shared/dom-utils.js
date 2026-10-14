(() => {
    const ext = globalThis.GestureExtension;
    const foundation = globalThis.BrowsezFoundation;

    ext.shared.domUtils = {
        sanitizeFilename: (input) =>
            typeof input === 'string'
                ? input
                      .replace(/[<>:"/\\|?*]+/g, '_')
                      .replace(/\s+/g, ' ')
                      .trim()
                : '',
        copyText: async (value) => {
            if (foundation?.copyText) {
                return foundation.copyText(value);
            }
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(String(value ?? ''));
                    return true;
                }
            } catch {
                // Clipboard write can be refused (no user gesture, permissions policy); fall through.
            }
            return false;
        },
        hasVisibleSize: (node, minW = 0, minH = 0) =>
            foundation?.hasVisibleSize
                ? foundation.hasVisibleSize(node, minW, minH)
                : Boolean(node && (node.offsetWidth > minW || node.clientWidth > minW)),
        queryAllDeep: (selector, root = document) =>
            foundation?.queryAllDeep ? foundation.queryAllDeep(selector, root) : Array.from(root.querySelectorAll?.(selector) || []),
        queryDeep: (selector, root = document) =>
            foundation?.queryDeep ? foundation.queryDeep(selector, root) : root.querySelector?.(selector) || null
    };
})();
