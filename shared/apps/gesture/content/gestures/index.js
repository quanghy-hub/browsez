(() => {
    const ext = globalThis.GestureExtension;
    const { isHttpPage } = ext.shared.runtime;

    ext.features.gesturesDesktop = {
        shouldRun() {
            return isHttpPage();
        },

        init(context) {
            // Build mobile loại desktop.js khỏi bundle: factory vắng thì trả controller rỗng.
            return ext.gestures.createDesktopController?.(context) ?? { destroy() {} };
        }
    };

    ext.features.gesturesMobile = {
        shouldRun() {
            return isHttpPage();
        },

        init(context) {
            return ext.gestures.createMobileController(context);
        }
    };
})();
