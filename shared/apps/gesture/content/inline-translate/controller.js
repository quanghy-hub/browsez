(() => {
    const ext = globalThis.GestureExtension;
    const inlineTranslate = (ext.inlineTranslate = ext.inlineTranslate || {});

    inlineTranslate.createController = ({ getConfig }) => {
        let settings = getConfig().inlineTranslate;
        const dom = inlineTranslate.dom;
        const actions = inlineTranslate.createActions({
            getSettings: () => settings
        });

        const state = {
            editableSelectionTimer: 0,
            editableSelectionRequestId: 0,
            snapshot: null,
            translatedText: '',
            error: '',
            loading: false
        };

        const hideEditableSelectionPanelRef = { current: null };

        const editableSelectionManager = inlineTranslate.createEditableSelectionManager({
            getSettings: () => settings,
            dom,
            hideEditableSelectionPanelRef,
            getEditableSelectionState: () => state
        });

        const blockTranslationManager = inlineTranslate.createBlockTranslationManager({
            dom,
            actions,
            getSettings: () => settings
        });

        const eventHandler = inlineTranslate.createEventHandler({
            dom,
            getSettings: () => settings,
            editableSelectionManager,
            blockTranslationManager
        });

        // Styles and the orphan observer are created lazily by dom.js on first use, so a page that is
        // never translated carries nothing from this feature but its event listeners.
        dom.setAppearance(settings);
        const uninstallEvents = eventHandler.install();

        return {
            onConfigChange(nextConfig) {
                settings = nextConfig.inlineTranslate;
                dom.setAppearance(settings);
                if (!settings.enabled) {
                    // Tắt trong popup phải có hiệu lực ngay: đóng mọi khung đang mở và huỷ request chờ.
                    // Việc chặn kích hoạt mới nằm ở block/Selection manager qua getSettings.
                    hideEditableSelectionPanelRef.current?.();
                    blockTranslationManager.abortAll?.();
                    dom.removeAllTranslationBoxes();
                    return;
                }
                if (!settings.selectionTranslateEnabled) {
                    editableSelectionManager.hideEditableSelectionPanel();
                    return;
                }
                editableSelectionManager.scheduleEditableSelectionEvaluation(0);
            },
            destroy() {
                window.clearTimeout(state.editableSelectionTimer);
                state.editableSelectionTimer = 0;
                editableSelectionManager.destroy?.();
                hideEditableSelectionPanelRef.current?.();
                dom.destroyEditableSelectionPanel?.();
                // Huỷ mọi request dịch đang chờ + đóng các khung đang mở.
                blockTranslationManager.abortAll?.();
                actions.clearCache();
                uninstallEvents();
                dom.removeAllTranslationBoxes();
                dom.removeStyles?.();
            }
        };
    };
})();
