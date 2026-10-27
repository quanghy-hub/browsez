(() => {
    const ext = globalThis.GestureExtension;
    const inlineTranslate = (ext.inlineTranslate = ext.inlineTranslate || {});

    // Runs in every frame (articles and comment widgets are often embedded) and only once per frame. The
    // guard lives in the extension's own world: a marker on the page's DOM would let any site detect it.
    ext.features.inlineTranslate = {
        shouldRun: ({ getConfig, runtime }) => runtime.isHttpPage() && !!getConfig()?.inlineTranslate?.enabled,
        init: ({ getConfig }) => {
            if (inlineTranslate.mounted) {
                return {
                    onConfigChange() {},
                    destroy() {}
                };
            }
            inlineTranslate.mounted = true;

            const controller = inlineTranslate.createController({ getConfig });

            return {
                ...controller,
                destroy() {
                    controller.destroy();
                    inlineTranslate.mounted = false;
                }
            };
        }
    };
})();
