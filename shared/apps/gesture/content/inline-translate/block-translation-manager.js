(() => {
    const ext = globalThis.GestureExtension;
    const inlineTranslate = (ext.inlineTranslate = ext.inlineTranslate || {});

    inlineTranslate.createBlockTranslationManager = (deps) => {
        const { dom, actions } = deps;
        const activeKeys = new Set();

        // Same gesture on a translated block closes its translation; otherwise the block is translated.
        const toggleTranslationAtPoint = async (x, y) => {
            const hit = dom.hitTestTextBlock(x, y);
            if (!hit || !dom.hasMeaningfulText(hit.text)) {
                return;
            }

            const textKey = dom.getTextKey(hit.text);
            const existing = dom.findRelatedTranslationBox(hit.node, textKey);
            if (existing) {
                dom.removeTranslationBox(existing);
                return;
            }
            if (activeKeys.has(textKey)) {
                return;
            }
            activeKeys.add(textKey);

            const box = dom.createTranslationBox({ textKey, targetNode: hit.node });
            dom.insertTranslationBox(hit.node, box);

            try {
                const translatedText = await actions.translateText(hit.text);
                if (box.isConnected) dom.setTranslationBoxResult(box, translatedText);
            } catch (error) {
                if (box.isConnected) dom.setTranslationBoxError(box, error?.message);
            } finally {
                activeKeys.delete(textKey);
            }
        };

        return {
            toggleTranslationAtPoint
        };
    };
})();
