(() => {
    const ext = globalThis.GestureExtension;
    const videoFloating = (ext.videoFloating = ext.videoFloating || {});
    videoFloating.interactions = videoFloating.interactions || {};

    const targetFinder = videoFloating.interactions.createVideoTargetFinder();
    const noticeUI = videoFloating.interactions.createSeekNoticeUI();

    // Shared seek-notice teardown, called from the mounted controller's destroy (index.js) so the
    // .vf-notice node does not outlive the feature.
    videoFloating.interactions.destroySeekNoticeUI = () => noticeUI.destroySeekNotice?.();
    videoFloating.interactions.removeSeekNoticeUI = videoFloating.interactions.destroySeekNoticeUI;

    videoFloating.interactions.installTouchSwipeSeek = videoFloating.interactions.createTouchSwipeSeek(targetFinder, noticeUI).install;
    // Build mobile loại wheel-keyboard-seek.js khỏi bundle: vắng factory thì installer no-op.
    videoFloating.interactions.installWheelKeyboardSeek =
        videoFloating.interactions.createWheelKeyboardSeek?.(targetFinder, noticeUI).install ?? (() => () => {});
})();
