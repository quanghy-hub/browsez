(() => {
    const ext = globalThis.GestureExtension;
    const { safeGetElementById } = ext.ui.popupUtils;

    ext.ui.popupElements = {
        hostLabel: safeGetElementById('current-host'),
        closeButton: safeGetElementById('close-popup'),
        hostBlacklistLabel: safeGetElementById('host-blacklist-label'),
        hostBlacklistToggle: safeGetElementById('host-blacklist-toggle'),
        featureUnblockCopyEnabled: safeGetElementById('feature-unblock-copy-enabled'),
        featureOfflineTranslateEnabled: safeGetElementById('feature-offline-translate-enabled'),
        offlineTranslateStatus: safeGetElementById('offline-translate-status'),
        offlineDownloadBtn: safeGetElementById('offline-download-btn'),
        offlineRemoveBtn: safeGetElementById('offline-remove-btn'),
        featureGesturesEnabled: safeGetElementById('feature-gestures-enabled'),
        featureVideoFloatingEnabled: safeGetElementById('feature-video-floating-enabled'),
        featureVideoScreenshotEnabled: safeGetElementById('feature-video-screenshot-enabled'),
        featureQuickSearchEnabled: safeGetElementById('feature-quick-search-enabled'),
        featureInlineTranslateEnabled: safeGetElementById('feature-inline-translate-enabled'),
        featureYoutubeSubtitlesEnabled: safeGetElementById('feature-youtube-subtitles-enabled'),
        // Forum fields must stay null when the platform build has no Forum section
        // (mobile): a dummy fallback would look like a real toggle and silently
        // overwrite the synced desktop forum config on every save.
        featureForumEnabled: document.getElementById('feature-forum-enabled'),
        forumScopeLabel: document.getElementById('forum-scope'),
        apiTranslateProvider: safeGetElementById('api-translate-provider'),
        apiTranslateFallbackProvider: safeGetElementById('api-translate-fallback-provider'),
        apiTranslateApiKey: safeGetElementById('api-translate-api-key'),
        apiTranslateFallbackApiKey: safeGetElementById('api-translate-fallback-api-key'),
        apiOcrProvider: safeGetElementById('api-ocr-provider'),
        apiOcrFallbackProvider: safeGetElementById('api-ocr-fallback-provider'),
        apiOcrApiKey: safeGetElementById('api-ocr-api-key'),
        apiOcrFallbackApiKey: safeGetElementById('api-ocr-fallback-api-key'),
        videoFloatingBackgroundSeekHost: safeGetElementById('video-floating-background-seek-host'),
        videoFloatingBackgroundSeekBlocked: safeGetElementById('video-floating-background-seek-blocked'),
        forumWide: document.getElementById('forum-wide'),
        forumMinWidth: document.getElementById('forum-min-width'),
        forumGap: document.getElementById('forum-gap'),
        forumFade: document.getElementById('forum-fade'),
        forumDelay: document.getElementById('forum-delay'),
        gLpEnabled: safeGetElementById('g-lp-enabled'),
        gLpMode: safeGetElementById('g-lp-mode'),
        gLpMs: safeGetElementById('g-lp-ms'),
        gPlatform: safeGetElementById('g-platform'),
        gRcEnabled: safeGetElementById('g-rc-enabled'),
        gRcMode: safeGetElementById('g-rc-mode'),
        gCloseTabEnabled: safeGetElementById('g-close-tab-enabled'),
        gCloseTabMs: safeGetElementById('g-close-tab-ms'),
        gPagerEnabled: safeGetElementById('g-pager-enabled'),
        gPagerHops: safeGetElementById('g-pager-hops'),
        gEdgeEnabled: safeGetElementById('g-edge-enabled'),
        gEdgeSide: safeGetElementById('g-edge-side'),
        gEdgeWidth: safeGetElementById('g-edge-width'),
        gEdgeSpeed: safeGetElementById('g-edge-speed'),
        gestureBlockHostToggle: safeGetElementById('gesture-block-host-toggle'),
        gestureBlockHostLabel: safeGetElementById('gesture-block-host-label'),
        hostOnlyRows: Array.from(document.querySelectorAll('.host-only')),
        gestureDesktopOnlyRows: Array.from(document.querySelectorAll('.g-desktop-only')),
        gestureMobileOnlyRows: Array.from(document.querySelectorAll('.g-mobile-only')),
        popupRoot: document.querySelector('.popup'),
        panelCards: Array.from(document.querySelectorAll('.card[data-panel-id]')),
        panelHeaderTriggers: Array.from(document.querySelectorAll('[data-panel-header]')),
        dragHandles: Array.from(document.querySelectorAll('[data-drag-handle]'))
    };

    ext.ui.popupElements.hostBoundControls = [
        ext.ui.popupElements.forumWide,
        ext.ui.popupElements.forumMinWidth,
        ext.ui.popupElements.forumGap,
        ext.ui.popupElements.forumFade,
        ext.ui.popupElements.forumDelay
    ].filter(Boolean);

    ext.ui.popupElements.unblockCopyCard = ext.ui.popupElements.featureUnblockCopyEnabled.closest('.card');
    ext.ui.popupElements.gesturesCard = ext.ui.popupElements.featureGesturesEnabled.closest('.card');
    ext.ui.popupElements.videoFloatingCard = ext.ui.popupElements.featureVideoFloatingEnabled.closest('.card');
    ext.ui.popupElements.videoScreenshotCard = ext.ui.popupElements.featureVideoScreenshotEnabled.closest('.card');
    ext.ui.popupElements.quickSearchCard = ext.ui.popupElements.featureQuickSearchEnabled.closest('.card');
    ext.ui.popupElements.inlineTranslateCard = ext.ui.popupElements.featureInlineTranslateEnabled.closest('.card');
    ext.ui.popupElements.youtubeSubtitlesCard = ext.ui.popupElements.featureYoutubeSubtitlesEnabled.closest('.card');
    // Nền tảng không có tính năng forum (mobile) thì popup không có thẻ Forum.
    ext.ui.popupElements.forumCard = ext.ui.popupElements.featureForumEnabled?.closest('.card') ?? null;

    ext.ui.popupElements.quickSearchProviderIds = [
        'google',
        'perplexity',
        'chatgpt',
        'gemini',
        'claude',
        'copilot',
        'bing',
        'duckduckgo',
        'youtube',
        'google-images'
    ];
    ext.ui.popupElements.quickSearchProviderInputs = Object.fromEntries(
        ext.ui.popupElements.quickSearchProviderIds.map((providerId) => [
            providerId,
            safeGetElementById(`quick-search-provider-${providerId}`)
        ])
    );
})();
