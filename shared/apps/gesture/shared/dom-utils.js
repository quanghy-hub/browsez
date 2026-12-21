(() => {
    const ext = globalThis.GestureExtension;
    const foundation = globalThis.BrowsezFoundation;

    const WINDOWS_RESERVED_FILENAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
    const MAX_FILENAME_LENGTH = 200;

    ext.shared.domUtils = {
        sanitizeFilename: (input) => {
            if (typeof input !== 'string') return '';
            let name = input
                // eslint-disable-next-line no-control-regex
                .replace(/[\x00-\x1f\x7f]+/g, '')
                .replace(/[<>:"/\\|?*]+/g, '_')
                .replace(/\s+/g, ' ')
                .trim()
                .replace(/[. ]+$/g, '');
            if (name.length > MAX_FILENAME_LENGTH) {
                name = name.slice(0, MAX_FILENAME_LENGTH).replace(/[. ]+$/g, '');
            }
            if (WINDOWS_RESERVED_FILENAME.test(name)) {
                name = `_${name}`;
                if (name.length > MAX_FILENAME_LENGTH) {
                    name = name.slice(0, MAX_FILENAME_LENGTH).replace(/[. ]+$/g, '');
                }
            }
            return name;
        },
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
        queryAllDeep: (selector, root = document) =>
            foundation?.queryAllDeep ? foundation.queryAllDeep(selector, root) : Array.from(root.querySelectorAll?.(selector) || []),
        queryDeep: (selector, root = document) =>
            foundation?.queryDeep ? foundation.queryDeep(selector, root) : root.querySelector?.(selector) || null
    };
})();
