(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.interactions = videoFloating.interactions || {};

    // Wheel over a floating player: horizontal scrolling scrubs relative to where the gesture started,
    // vertical scrolling switches video once per gesture. Shared by the floating box (gestures.js) and
    // the agent inside a floated iframe (iframe-gestures.js).
    //   onSeek(offsetSeconds, isGestureStart) - offset accumulated since the gesture started
    //   onSwitch(dir)                         - +1 next, -1 previous
    videoFloating.interactions.createWheelGesture = ({ onSeek, onSwitch }) => {
        const { switchThreshold, switchCooldownMs, idleMs, seekSecondsPerPixel } = videoFloating.WHEEL_GESTURE;
        let deltaY = 0;
        let seekPixels = null;
        let switched = false;
        let lastSwitchAt = 0;
        let resetTimer = 0;

        const reset = () => {
            deltaY = 0;
            seekPixels = null;
            switched = false;
            resetTimer = 0;
        };

        const getDeltaPixels = (event, value) => {
            const delta = Number(value) || 0;
            if (event?.deltaMode === 1) return delta * 16; // DOM_DELTA_LINE
            if (event?.deltaMode === 2) return delta * Math.max(1, window.innerHeight || 0); // DOM_DELTA_PAGE
            return delta;
        };
        const getDeltaYPixels = (event) => getDeltaPixels(event, event?.deltaY);

        const handle = (event) => {
            clearTimeout(resetTimer);
            resetTimer = setTimeout(reset, idleMs);

            const deltaXPixels = getDeltaPixels(event, event.deltaX);
            const absX = Math.abs(deltaXPixels);
            const absY = Math.abs(getDeltaYPixels(event));
            if (absX > 0 && absX >= absY * 0.8) {
                const isStart = seekPixels === null;
                seekPixels = (seekPixels || 0) - deltaXPixels;
                onSeek?.(seekPixels * seekSecondsPerPixel, isStart);
                return true;
            }

            if (switched) return false;
            deltaY += getDeltaYPixels(event);
            if (Math.abs(deltaY) < switchThreshold) return false;
            const now = performance.now();
            if (now - lastSwitchAt < switchCooldownMs) return false;
            const dir = deltaY > 0 ? 1 : -1;
            switched = true;
            deltaY = 0;
            lastSwitchAt = now;
            onSwitch?.(dir);
            return true;
        };

        return {
            handle,
            destroy() {
                clearTimeout(resetTimer);
                reset();
            }
        };
    };
})();
