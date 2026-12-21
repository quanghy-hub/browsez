// Entry point của suite gesture: in banner, nạp môi trường VM (harness.js) rồi chạy lần
// lượt các nhóm test. Helper chạy test và bộ đếm nằm ở harness.js, mỗi nhóm test là một
// module riêng được require theo thứ tự dưới đây.
const assert = require('assert').strict;

console.log('\x1b[36m==================================================\x1b[0m');
console.log('\x1b[36m    CHẠY BỘ KIỂM THỬ TỰ ĐỘNG - GESTURE SUITE      \x1b[0m');
console.log('\x1b[36m==================================================\x1b[0m');

// Nạp sandbox + helper; harness in dòng "Nạp các module thành công." khi xong.
const { runTest, counts } = require('./harness.js');

async function runAllTests() {
    await require('./config-gestures.test.js')({ runTest, assert });
    await require('./video-floating-media.test.js')({ runTest, assert });
    await require('./translate-split.test.js')({ runTest, assert });
    await require('./youtube-caption-display.test.js')({ runTest, assert });
    await require('./youtube-translator.test.js')({ runTest, assert });
    await require('./youtube-prefetch.test.js')({ runTest, assert });
    await require('./extension-runtime.test.js')({ runTest, assert });
    await require('./storage-sync-messages.test.js')({ runTest, assert });
    await require('./shared-kit.test.js')({ runTest, assert });
    await require('./ui-adoption.test.js')({ runTest, assert });
    await require('./pacs-gesture-a11y.test.js')({ runTest, assert });
    await require('./quick-search-forum.test.js')({ runTest, assert });
    await require('./build-manifest.test.js')({ runTest, assert });

    // ============================================================================
    // Content hardening behaviour tests (fake DOM sandbox)
    // ============================================================================
    await require('./content-floating-security.test.js')({ runTest, assert });
    await require('./content-page-api.test.js')({ runTest, assert });
    await require('./content-floating-interactions.test.js')({ runTest, assert });
    await require('./content-iframe-channel.test.js')({ runTest, assert });
    await require('./content-page-guards.test.js')({ runTest, assert });
    await require('./content-storage-manifest.test.js')({ runTest, assert });
    await require('./inline-translate.test.js')({ runTest, assert });
    await require('./inline-text-block.test.js')({ runTest, assert });
    await require('./translate-pipeline.test.js')({ runTest, assert });
    await require('./youtube-caption-source.test.js')({ runTest, assert });
    await require('./youtube-timedtext.test.js')({ runTest, assert });
    await require('./youtube-subtitles.test.js')({ runTest, assert });
    await require('./youtube-tts.test.js')({ runTest, assert });
    await require('./youtube-controller-modes.test.js')({ runTest, assert });
    await require('./gestures-behavior.test.js')({ runTest, assert });
    await require('./forum-layout.test.js')({ runTest, assert });
    await require('./unblock-google.test.js')({ runTest, assert });
    await require('./quick-search-behavior.test.js')({ runTest, assert });
    await require('./platform-core.test.js')({ runTest, assert });
    await require('./privilege-guards.test.js')({ runTest, assert });
    await require('./tiktok-floating.test.js')({ runTest, assert });
    await require('./poll-backoff.test.js')({ runTest, assert });

    // ============================================================================
    // Regression tests của đợt rà soát toàn bộ tính năng (mỗi tính năng một module)
    // ============================================================================
    await require('./gestures-desktop-fixes.test.js')({ runTest, assert });
    await require('./gestures-mobile-fixes.test.js')({ runTest, assert });
    await require('./quick-search-actions-fixes.test.js')({ runTest, assert });
    await require('./quick-search-controller-fixes.test.js')({ runTest, assert });
    await require('./quick-search-ui-fixes.test.js')({ runTest, assert });
    await require('./screenshot-fixes.test.js')({ runTest, assert });
    await require('./screenshot-recorder-fixes.test.js')({ runTest, assert });
    await require('./unblock-copy-fixes.test.js')({ runTest, assert });
    await require('./youtube-captions-fixes.test.js')({ runTest, assert });
    await require('./youtube-controller-fixes.test.js')({ runTest, assert });
    await require('./youtube-dom-fixes.test.js')({ runTest, assert });
    await require('./youtube-network-fixes.test.js')({ runTest, assert });
    await require('./youtube-tts-fixes.test.js')({ runTest, assert });

    // ============================================================================
    // Standardized audit & security regression suites (all platforms)
    // ============================================================================
    await require('./platform-firefox-parity.test.js')({ runTest, assert });
    await require('./security-ssrf-sync.test.js')({ runTest, assert });
    await require('./popup-behavior-a11y.test.js')({ runTest, assert });
    await require('./offline-translate-fixes.test.js')({ runTest, assert });
    await require('./inline-quick-search-audit-fixes.test.js')({ runTest, assert });
    await require('./screenshot-youtube-audit-fixes.test.js')({ runTest, assert });
    await require('./gestures-forum-audit-fixes.test.js')({ runTest, assert });

    // ============================================================================
    // Kết luận
    // ============================================================================
    console.log('\x1b[36m==================================================\x1b[0m');
    console.log(`Kết quả: \x1b[32m${counts.success} thành công\x1b[0m, \x1b[31m${counts.fail} thất bại\x1b[0m`);
    console.log('\x1b[36m==================================================\x1b[0m');

    if (counts.fail > 0) {
        process.exit(1);
    } else {
        process.exit(0);
    }
}

runAllTests().catch((err) => {
    console.error('Unhandled test execution error:', err);
    process.exit(1);
});
