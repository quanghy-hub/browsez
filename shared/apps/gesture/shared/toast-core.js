(() => {
    const ext = globalThis.GestureExtension;

    ext.shared.toastCore = {
        createToast: (message, x, y, duration = 2400) => {
            if (globalThis.BrowsezToast?.showToast) {
                return globalThis.BrowsezToast.showToast(message, {
                    mode: 'cursor',
                    x,
                    y,
                    duration
                });
            }
        }
    };
})();
