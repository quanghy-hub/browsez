(() => {
    const ext = globalThis.GestureExtension;
    ext.shared = ext.shared || {};
    const EDITABLE_SELECTOR =
        'input, textarea, [contenteditable=""], [contenteditable="true" i], [contenteditable="plaintext-only" i]';

    const isEditableTarget = (element) => {
        if (!(element instanceof Element)) return false;
        if (element instanceof HTMLInputElement) {
            if (element.disabled || element.readOnly) return false;
            const type = (element.type || 'text').toLowerCase();
            return !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'password', 'radio', 'range', 'reset', 'submit'].includes(
                type
            );
        }
        if (element instanceof HTMLTextAreaElement) {
            return !element.disabled && !element.readOnly;
        }
        return Boolean((/** @type {HTMLElement} */ (element)).isContentEditable);
    };

    const getEditableTarget = (node) => {
        const element = node instanceof Element ? node : node?.parentElement;
        if (!(element instanceof Element)) return null;
        if (
            (/** @type {HTMLElement} */ (element)).isContentEditable === false &&
            !(element instanceof HTMLInputElement) &&
            !(element instanceof HTMLTextAreaElement)
        ) {
            return null;
        }
        const direct = element.closest(EDITABLE_SELECTOR);
        return isEditableTarget(direct) ? direct : null;
    };

    ext.shared.selectionQuery = {
        isEditableTarget,
        getEditableTarget
    };
})();
