(() => {
    const ext = globalThis.GestureExtension;
    const uiGuard = ext.shared.extensionUiGuard;

    // Prefer the first touch point; fall back to the event itself (mouse/pointer).
    // Return null when no candidate carries finite coordinates instead of fabricating
    // { x: undefined, y: undefined } — callers that cannot handle a missing point must
    // guard (video-floating already does: `getPrimaryPoint(event) || { x: 0, y: 0 }`).
    const getPrimaryPoint = (event) => {
        const candidates = [event?.touches?.[0], event?.changedTouches?.[0], event];
        const point = candidates.find((candidate) => candidate && Number.isFinite(candidate.clientX) && Number.isFinite(candidate.clientY));
        return point ? { x: point.clientX, y: point.clientY } : null;
    };

    const getDistance = (pointA, pointB) => Math.hypot((pointA?.x || 0) - (pointB?.x || 0), (pointA?.y || 0) - (pointB?.y || 0));

    const isTouchLikeEvent = (event) => !!(event?.touches || event?.changedTouches);

    const preventCancelable = (event) => {
        if (event?.cancelable) {
            event.preventDefault();
        }
    };

    const isExtensionUiTarget = (eventOrTarget, extraSelectors = []) =>
        uiGuard?.isExtensionUiTarget?.(eventOrTarget, extraSelectors) || false;

    ext.shared.touchCore = {
        getDistance,
        getPrimaryPoint,
        isExtensionUiTarget,
        isTouchLikeEvent,
        preventCancelable
    };
})();
