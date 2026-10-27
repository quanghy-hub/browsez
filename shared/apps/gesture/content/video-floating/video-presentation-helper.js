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
        parent.insertBefore(node, before);
        return false;
    };

    // Put a floated node back where its placeholder stands (the page may have moved it), else at the
    // end of its original parent; if the page removed both, the node goes too. Returns moveNode's result.
    const restoreNode = (node, parent, placeholder) => {
        if (!node) return false;
        const slot = placeholder?.parentNode;
        if (slot?.isConnected) {
            const kept = moveNode(slot, node, placeholder);
            placeholder.remove();
            return kept;
        }
        placeholder?.remove?.();
        if (parent?.isConnected) return moveNode(parent, node);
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
