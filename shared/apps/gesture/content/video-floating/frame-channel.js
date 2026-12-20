(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});

    // Commands and playback state between the top-frame controller and the agents in player iframes
    // travel over extension messaging, relayed by the background to the frames of the same tab. Page
    // scripts can neither read nor forge those messages, so no secret ever crosses window.postMessage:
    // that channel only carries a frame's routing key (FRAME_KEY_PATTERN), which grants nothing.
    const RELAY_TYPE = 'gesture-ext/fvp-relay';
    const DELIVER_TYPE = 'gesture-ext/fvp-relay-deliver';
    const FRAME_KEY_PATTERN = /^[0-9a-f]{32}$/;

    const createFrameKey = () => {
        const bytes = new Uint8Array(16);
        globalThis.crypto.getRandomValues(bytes);
        return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    };

    videoFloating.isFrameKey = (value) => typeof value === 'string' && FRAME_KEY_PATTERN.test(value);

    videoFloating.createFrameChannel = () => {
        const key = createFrameKey();
        const handlers = new Set();
        let listening = false;
        let destroyed = false;

        const onRuntimeMessage = (message) => {
            if (message?.type !== DELIVER_TYPE || message.to !== key) return;
            const { data, from } = message;
            if (!data || typeof data !== 'object') return;
            handlers.forEach((handler) => {
                try {
                    handler(data, from);
                } catch {
                    // One failing consumer must not starve the others.
                }
            });
        };

        const listen = () => {
            if (listening) return;
            try {
                chrome.runtime.onMessage.addListener(onRuntimeMessage);
                listening = true;
            } catch {
                // Extension context is gone (reloaded under the page).
            }
        };

        return {
            key,
            send(to, data) {
                if (destroyed || !videoFloating.isFrameKey(to) || !data || typeof data !== 'object') return;
                try {
                    chrome.runtime.sendMessage({ type: RELAY_TYPE, payload: { to, from: key, data } })?.catch?.(() => {});
                } catch {
                    // Extension context is gone (reloaded under the page).
                }
            },
            onMessage(handler) {
                listen();
                handlers.add(handler);
                return () => handlers.delete(handler);
            },
            destroy() {
                destroyed = true;
                handlers.clear();
                if (!listening) return;
                listening = false;
                try {
                    chrome.runtime.onMessage.removeListener(onRuntimeMessage);
                } catch {
                    /* ignore */
                }
            }
        };
    };

    videoFloating.FRAME_RELAY = Object.freeze({ RELAY_TYPE, DELIVER_TYPE });
})();
