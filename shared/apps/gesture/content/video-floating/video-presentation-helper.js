(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});

    const originalVideoStyles = new WeakMap();

    const captureVideoPresentation = (video) => {
        if (video && !originalVideoStyles.has(video)) {
            originalVideoStyles.set(video, video.getAttribute('style'));
        }
    };

    const resetVideoPresentation = (video) => {
        if (!video) return;
        Object.assign(video.style, {
            width: '',
            height: '',
            objectFit: '',
            objectPosition: '',
            transform: '',
            transition: ''
        });
    };

    const restoreVideoPresentation = (video) => {
        if (!video) return;
        video.classList?.remove('fvp-rotated-side');
        if (!originalVideoStyles.has(video)) {
            resetVideoPresentation(video);
            return;
        }
        const originalStyle = originalVideoStyles.get(video);
        if (originalStyle === null) {
            video.removeAttribute('style');
        } else {
            video.setAttribute('style', originalStyle);
        }
        originalVideoStyles.delete(video);
    };

    // Element.moveBefore (Chromium 133+) moves a node without tearing it down: a player iframe keeps
    // playing instead of reloading, and a <video> keeps its state. Elsewhere it falls back to a plain
    // insert, which reloads iframes. Returns true when the node was kept alive.
    const moveNode = (parent, node, before = null) => {
        if (typeof parent.moveBefore === 'function' && node.isConnected && parent.isConnected) {
            try {
                parent.moveBefore(node, before);
                return true;
            } catch {
                // e.g. the node lives in another document; use a plain insert.
            }
        }
        try {
            parent.insertBefore(node, before);
        } catch {
            return false;
        }
        return false;
    };

    // Put a floated node back where its placeholder stands (the page may have moved it), else at the
    // end of its original parent. When the page already took that subtree out of the document (a feed
    // recycling its player), the node still goes back into it: the page's player keeps a reference to the
    // node, and a player left without its <video> never plays again when the feed returns to it.
    // Returns moveNode's result.
    const restoreNode = (node, parent, placeholder) => {
        if (!node) return false;
        const slot = placeholder?.parentNode;
        if (slot) {
            const kept = moveNode(slot, node, placeholder);
            placeholder.remove();
            return kept;
        }
        placeholder?.remove?.();
        if (parent) return moveNode(parent, node);
        node.remove();
        return false;
    };

    const createTransitionLayer = (video, className, el, wrapper) => {
        if (!video || !wrapper) return null;
        const layer = el('div', `fvp-transition-layer ${className}`);
        wrapper.appendChild(layer);
        moveNode(layer, video);
        return layer;
    };

    videoFloating.presentationHelper = {
        captureVideoPresentation,
        resetVideoPresentation,
        restoreVideoPresentation,
        moveNode,
        restoreNode,
        createTransitionLayer
    };
})();
