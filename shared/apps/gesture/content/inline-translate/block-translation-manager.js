(() => {
    const ext = globalThis.GestureExtension;
    const inlineTranslate = (ext.inlineTranslate = ext.inlineTranslate || {});

    inlineTranslate.createBlockTranslationManager = (deps) => {
        const { dom, actions } = deps;
        const activeKeys = new Set();
        const controllers = new Map();

        const abortTranslation = (textKey) => {
            try {
                controllers.get(textKey)?.abort();
            } catch {
                // AbortController của môi trường khác
            }
            controllers.delete(textKey);
        };

        // Same gesture on a translated block closes its translation; otherwise the block is translated.
        const toggleTranslationAtPoint = async (x, y) => {
            const hit = dom.hitTestTextBlock(x, y);
            if (!hit || !dom.hasMeaningfulText(hit.text)) {
                return;
            }

            const textKey = dom.getTextKey(hit.text);
            const existing = dom.findRelatedTranslationBox(hit.node, textKey);
            if (existing) {
                // Đóng khung dịch cũng huỷ request đang chờ cho block đó.
                abortTranslation(textKey);
                dom.removeTranslationBox(existing);
                return;
            }
            if (activeKeys.has(textKey)) {
                return;
            }
            activeKeys.add(textKey);

            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            if (controller) controllers.set(textKey, controller);

            const box = dom.createTranslationBox({ textKey, targetNode: hit.node });
            dom.insertTranslationBox(hit.node, box);
            // Click đóng khung (listener trong dom.js) cũng phải huỷ, không chỉ toggle bằng gesture.
            try {
                box.addEventListener?.('click', () => abortTranslation(textKey));
            } catch {
                // Box giả lập trong test có thể không có addEventListener
            }

            try {
                const translatedText = await actions.translateText(hit.text, controller ? { signal: controller.signal } : {});
                if (box.isConnected) dom.setTranslationBoxResult(box, translatedText);
            } catch (error) {
                if (box.isConnected && error?.name !== 'AbortError') dom.setTranslationBoxError(box, error?.message);
            } finally {
                activeKeys.delete(textKey);
                if (controllers.get(textKey) === controller) controllers.delete(textKey);
            }
        };

        return {
            toggleTranslationAtPoint,
            abortAll() {
                for (const textKey of [...controllers.keys()]) abortTranslation(textKey);
            }
        };
    };
})();
