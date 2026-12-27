(() => {
    const ext = globalThis.GestureExtension;
    const inlineTranslate = (ext.inlineTranslate = ext.inlineTranslate || {});

    inlineTranslate.createBlockTranslationManager = (deps) => {
        const { dom, actions, getSettings } = deps;
        const activeNodes = new Set();
        const controllers = new Map();

        const abortTranslation = (node) => {
            if (!node) return;
            try {
                controllers.get(node)?.abort();
            } catch {
                // AbortController của môi trường khác
            }
            controllers.delete(node);
            activeNodes.delete(node);
        };

        // Same gesture on a translated block closes its translation; otherwise the block is translated.
        const toggleTranslationAtPoint = async (x, y) => {
            // Chặn tại điểm nghẽn này thì mọi đường kích hoạt (phím tắt, vuốt, chạm 3 ngón) đều tắt theo.
            if (getSettings?.()?.enabled === false) return;
            // Forget (and abort) pending entries whose node the SPA already removed, so a
            // recycled node is not blocked by a stale active entry until reload.
            for (const pendingNode of [...activeNodes]) {
                if (pendingNode?.isConnected === false) abortTranslation(pendingNode);
            }
            const hit = dom.hitTestTextBlock(x, y);
            if (!hit || !dom.hasMeaningfulText(hit.text) || hit.node?.isConnected === false) {
                return;
            }

            const textKey = dom.getTextKey(hit.text);
            const existing = dom.findRelatedTranslationBox(hit.node, textKey);
            if (existing) {
                abortTranslation(existing.__gestureSourceNode || hit.node);
                dom.removeTranslationBox(existing);
                return;
            }
            if (activeNodes.has(hit.node)) {
                return;
            }
            activeNodes.add(hit.node);

            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            if (controller) controllers.set(hit.node, controller);

            const box = dom.createTranslationBox({ textKey, targetNode: hit.node });
            box.__gestureTextKey = textKey;
            dom.insertTranslationBox(hit.node, box);
            // Orphan sweep / removeAll fires this hook when the box disappears, cancelling
            // the pending request instead of leaking the entry until it settles.
            box.__gestureOnRemove = () => abortTranslation(hit.node);
            try {
                box.addEventListener?.('click', () => abortTranslation(hit.node));
            } catch {
                // Box giả lập trong test có thể không có addEventListener
            }

            try {
                const translatedText = await actions.translateText(hit.text, controller ? { signal: controller.signal } : {});
                if (box.isConnected) dom.setTranslationBoxResult(box, translatedText);
            } catch (error) {
                if (box.isConnected && error?.name !== 'AbortError') dom.setTranslationBoxError(box, error?.message);
            } finally {
                if (controllers.get(hit.node) === controller) {
                    activeNodes.delete(hit.node);
                    controllers.delete(hit.node);
                }
            }
        };

        return {
            toggleTranslationAtPoint,
            abortAll() {
                for (const node of [...controllers.keys()]) abortTranslation(node);
            }
        };
    };
})();
