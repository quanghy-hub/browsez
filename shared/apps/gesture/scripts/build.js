import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

// NOTE: this bundler only works on a built `dist/<platform>/gesture/` copy —
// the `shared/*-kit` inputs are copied there by build-platform (kit-copy),
// they do not exist in the source tree. From the repo root, build with:
//   node shared/scripts/build-platform.mjs --platform=chromez --app=gesture
// and run tests with:
//   node shared/scripts/test-apps.mjs --app=gesture

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
// Pin the banner time to SOURCE_DATE_EPOCH (set by pack-mobile.mjs) so rebuilds are byte-identical.
const BUILD_TIME = new Date(process.env.SOURCE_DATE_EPOCH ? Number(process.env.SOURCE_DATE_EPOCH) * 1000 : Date.now()).toISOString();

// Một nền tảng có thể bỏ cả tính năng khỏi bundle: overlay đặt `build-excludes.json` ở gốc app, ví dụ
// {"excludePrefixes": ["content/forum/"]}. Source vẫn nằm trong thư mục (test nạp trực tiếp) nhưng không vào bundle.
const validatedExcludePrefixes = new Set();
function loadExcludedPrefixes() {
    const file = path.join(ROOT_DIR, 'build-excludes.json');
    if (!fs.existsSync(file)) return [];
    const { excludePrefixes } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(excludePrefixes) || excludePrefixes.some((prefix) => typeof prefix !== 'string' || !prefix)) {
        throw new Error('build-excludes.json: excludePrefixes must be an array of non-empty strings');
    }
    // Fail the build on a typo'd prefix: a prefix matching nothing would
    // silently ship the feature the platform meant to exclude. Prefixes are
    // validated once per process: after a dist build removes the loose files,
    // a watch-mode rebuild must not re-fail on the (already removed) path.
    for (const prefix of excludePrefixes) {
        if (validatedExcludePrefixes.has(prefix)) continue;
        if (!fs.existsSync(path.join(ROOT_DIR, prefix))) {
            throw new Error(`build-excludes.json: exclude prefix matches nothing under app root (typo?): ${prefix}`);
        }
        validatedExcludePrefixes.add(prefix);
    }
    return excludePrefixes;
}
const IS_WATCH = process.argv.includes('--watch');
// `let`: watch-mode rebuilds re-load prefixes so editing build-excludes.json applies without a restart.
// In watch mode an invalid file at startup must not kill the watcher before
// it starts: log it, start with no exclusions, and let the next valid save
// (watched below) rebuild. One-shot builds keep failing fast.
let EXCLUDED_PREFIXES;
try {
    EXCLUDED_PREFIXES = loadExcludedPrefixes();
} catch (error) {
    if (!IS_WATCH) throw error;
    console.error(`\x1b[33m⚠ build-excludes.json invalid at startup (continuing in watch mode, next valid save rebuilds): ${error.message}\x1b[0m`);
    EXCLUDED_PREFIXES = [];
}

const ISOLATED_FILES = [
    'shared/namespace.js',
    'shared/foundation-kit/index.global.js',
    'shared/url-kit/index.global.js',
    'shared/messaging.js',
    'shared/api-services.js',
    'shared/config-utils.js',
    'shared/config-schema.js',
    'shared/config-normalize.js',
    'shared/config.js',
    'shared/storage.js',
    'shared/runtime.js',
    'shared/tab-actions-client.js',
    'shared/extension-ui-guard.js',
    'shared/viewport-core.js',
    'shared/floating-utils.js',
    'shared/floating-behavior.js',
    'shared/floating-ui.js',
    'shared/floating-core.js',
    'shared/touch-core.js',
    'shared/toast-kit/index.global.js',
    'shared/toast-core.js',
    'shared/selection-query.js',
    'shared/selection-snapshot.js',
    'shared/selection-modifier.js',
    'shared/selection-core.js',
    'shared/dom-utils.js',
    'shared/ocr-core.js',
    'content/unblock-copy/index.js',

    'content/forum/styles.js',
    'content/forum/layout.js',
    'content/forum/cache.js',
    'content/forum/early-style.js',
    'content/forum/controller.js',
    'content/forum/index.js',
    'content/gestures/gesture-utils.js',
    'content/gestures/desktop-pager.js',
    'content/gestures/state-managers.js',
    'content/gestures/desktop.js',
    'content/gestures/mobile-scroll.js',
    'content/gestures/mobile.js',
    'content/gestures/index.js',
    'content/google-search/index.js',
    'content/quick-search/constants.js',
    'content/quick-search/ui.js',
    'content/quick-search/text-session.js',
    'content/quick-search/image-session.js',
    'content/quick-search/bubble-manager.js',
    'content/quick-search/action-menu.js',
    'content/quick-search/session-manager.js',
    'content/quick-search/actions.js',
    'content/quick-search/event-manager.js',
    'content/quick-search/controller.js',
    'content/quick-search/index.js',
    'shared/translate-core.js',
    'content/inline-translate/constants.js',
    'content/inline-translate/text-block-detector.js',
    'content/inline-translate/editable-selection-panel.js',
    'content/inline-translate/dom.js',
    'content/inline-translate/actions.js',
    'content/inline-translate/editable-selection-manager.js',
    'content/inline-translate/block-translation-manager.js',
    'content/inline-translate/event-handler.js',
    'content/inline-translate/controller.js',
    'content/inline-translate/index.js',
    'content/video-screenshot/constants.js',
    'content/video-screenshot/ui.js',
    'content/video-screenshot/trigger.js',
    'content/video-screenshot/capture-video.js',
    'content/video-screenshot/capture-region.js',
    'content/video-screenshot/screen-recorder.js',
    'content/video-screenshot/interactions.js',
    'content/video-screenshot/controller.js',
    'content/video-screenshot/index.js',
    'content/video-floating/constants.js',
    'content/video-floating/core/state.js',
    'content/video-floating/core/utils.js',
    'content/video-floating/core/config.js',
    'content/video-floating/frame-channel.js',
    'content/video-floating/media/detector.js',
    'content/video-floating/media/auto-sync.js',
    'content/video-floating/ui/layout.js',
    'content/video-floating/ui/shell.js',
    'content/video-floating/ui/menu.js',
    'content/video-floating/interactions/wheel-gesture.js',
    'content/video-floating/interactions/drag-resize.js',
    'content/video-floating/interactions/gestures.js',
    'content/video-floating/interactions/icon.js',
    'content/video-floating/interactions/video-target-finder.js',
    'content/video-floating/interactions/seek-notice-ui.js',
    'content/video-floating/interactions/touch-swipe-seek.js',
    'content/video-floating/interactions/wheel-keyboard-seek.js',
    'content/video-floating/interactions/global-gestures.js',
    'content/video-floating/iframe-video-manager.js',
    'content/video-floating/iframe-message-bridge.js',
    'content/video-floating/iframe-gestures.js',
    'content/video-floating/iframe-mode.js',
    'content/video-floating/video-presentation-helper.js',
    'content/video-floating/video-collection.js',
    'content/video-floating/video-lifecycle.js',
    'content/video-floating/video-switcher.js',
    'content/video-floating/iframe-lifecycle.js',
    'content/video-floating/floating-session.js',
    'content/video-floating/seek-controller.js',
    'content/video-floating/ui-controls.js',
    'content/video-floating/core/controller.js',
    'content/video-floating/index.js',
    'shared/lang-detect.js',
    'content/bootstrap.js'
];

// Phụ đề YouTube là tính năng chỉ chạy trên youtube.com nên tách thành bundle riêng, khai báo
// trong manifest trước content-bundle.js (cùng isolated world, dùng chung GestureExtension;
// bootstrap ở cuối content-bundle.js quét ext.features khi chạy). Các file shared/* mà nhóm này
// dùng phải truy cập lazy lúc gọi, vì bundle này nạp trước.
// LƯU Ý: dom-positioning/dom-controls/dom/dom-drag là fragment của MỘT IIFE nối tiếp — giữ nguyên thứ tự.
const SUBS_FILES = [
    // Bundle này chạy TRƯỚC content-bundle.js nên phải tự tạo GestureExtension
    // (namespace.js idempotent bằng các phép ||{} nên chạy lại ở bundle chính vô hại).
    'shared/namespace.js',
    'content/youtube-subtitles/constants.js',
    'content/youtube-subtitles/dom-positioning.js',
    'content/youtube-subtitles/dom-controls.js',
    'content/youtube-subtitles/dom.js',
    'content/youtube-subtitles/dom-drag.js',
    'content/youtube-subtitles/caption-source.js',
    'content/youtube-subtitles/timedtext-source.js',
    'content/youtube-subtitles/translator.js',
    'content/youtube-subtitles/prefetch.js',
    'content/youtube-subtitles/tts-speaker.js',
    'content/youtube-subtitles/tts-scheduler.js',
    'content/youtube-subtitles/caption-manager.js',
    'content/youtube-subtitles/video-sync.js',
    'content/youtube-subtitles/page-events.js',
    'content/youtube-subtitles/controller.js',
    'content/youtube-subtitles/index.js'
];

const MAIN_FILES = [
    'content/video-floating/page-api-meter.js',
    'content/video-floating/page-api-quality.js',
    'content/video-floating/page-api-guards.js',
    'content/video-floating/page-api-seek.js',
    'content/video-floating/page-api.js'
];

// Content CSS is injected into arbitrary pages, so the UI kit is scoped to our own overlay
// roots instead of leaking :root tokens (and color-scheme) into the host page. base.css is
// intentionally not bundled: its global reset would repaint every site.
const CONTENT_CSS_SCOPE =
    '#fvp-master-icon, #fvp-menu, #fvp-container, .gesture-google-search-trigger, .gesture-google-search-panel';
const CSS_FILES = [
    { path: 'shared/ui-kit/tokens.css', scope: CONTENT_CSS_SCOPE },
    'content/video-floating/styles.css',
    'content/google-search/styles.css'
];

/**
 * Đọc danh sách import của service worker từ background/imports.js
 * (single source of truth) để build-time validation.
 */
function readSwImportPaths() {
    const importsPath = path.join(ROOT_DIR, 'background', 'imports.js');
    if (!fs.existsSync(importsPath)) {
        throw new Error('Missing background/imports.js (service worker import manifest)');
    }
    const code = fs.readFileSync(importsPath, 'utf8');
    const sandbox = { GestureExtension: {} };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(code, sandbox, { filename: 'background/imports.js' });
    return sandbox.GestureExtension?.background?.SW_IMPORT_PATHS || [];
}

/**
 * Kiểm tra danh sách import của service worker:
 * - Mọi path phải tồn tại trên disk (tránh lỗi importScripts làm chết SW).
 * - Không trùng lặp.
 *
 * Lưu ý: không ép danh sách này là subset của ISOLATED_FILES vì có những
 * shared file chỉ dùng cho SW (vd: cloudflare-sync-*) và ngược lại
 * (vd: touch-core, floating-*) — hai danh sách được phép khác nhau,
 * nhưng mỗi danh sách chỉ tồn tại ở MỘT nơi (background/imports.js).
 */
function validateSwImports() {
    const swPaths = readSwImportPaths();
    if (!Array.isArray(swPaths) || swPaths.length === 0) {
        throw new Error('background/imports.js must define a non-empty SW_IMPORT_PATHS array');
    }
    const seen = new Set();
    for (const rel of swPaths) {
        const clean = String(rel).replace(/^\//, '');
        if (seen.has(clean)) {
            throw new Error(`Duplicate SW import path: ${rel}`);
        }
        seen.add(clean);
        if (!fs.existsSync(path.join(ROOT_DIR, clean))) {
            throw new Error(`SW import file missing on disk: ${rel}`);
        }
    }
    return swPaths.length;
}

// Optional minify: terser is a repo-root devDependency, so from inside the repo
// the dynamic import below resolves upward to <repo>/node_modules. Standalone
// dist copies have no terser and silently keep the unminified bundle.
let terserPromise = null;
function loadTerser() {
    if (!terserPromise) {
        terserPromise = import('terser').catch(() => null);
    }
    return terserPromise;
}

async function minifyJsBundle(outputPath) {
    try {
        const terser = await loadTerser();
        if (!terser || typeof terser.minify !== 'function') return;
        const code = fs.readFileSync(outputPath, 'utf8');
        // Preserve the generated banner as a preamble; strip it before minifying.
        let banner = '';
        let body = code;
        if (code.startsWith('/**')) {
            const bannerEnd = code.indexOf('*/');
            if (bannerEnd > 0) {
                banner = code.slice(0, bannerEnd + 2);
                body = code.slice(bannerEnd + 2);
            }
        }
        const result = await terser.minify(body, {
            compress: true,
            mangle: false,
            format: { comments: false },
        });
        if (result.error) throw result.error;
        if (!result.code) return;
        fs.writeFileSync(outputPath, banner ? `${banner}\n${result.code}\n` : `${result.code}\n`, 'utf8');
    } catch (error) {
        console.warn(`\x1b[33m⚠ Minify skipped for ${path.basename(outputPath)}: ${error.message} (keeping original)\x1b[0m`);
    }
}

async function buildBundle(fileList, outputFileName) {
    const startTime = Date.now();
    const contents = [];

    contents.push(`/**\n * Gesture Extension Bundle: ${outputFileName}\n * Generated: ${BUILD_TIME}\n */\n`);

    for (const relativePath of fileList) {
        if (EXCLUDED_PREFIXES.some((prefix) => relativePath.startsWith(prefix))) continue;
        const absolutePath = path.join(ROOT_DIR, relativePath);
        if (!fs.existsSync(absolutePath)) {
            throw new Error(`Source file missing: ${relativePath}`);
        }
        const fileCode = fs.readFileSync(absolutePath, 'utf8');
        contents.push(`/* --- Source: ${relativePath} --- */`);
        contents.push(fileCode.trim());
        contents.push('\n');
    }

    if (!fs.existsSync(DIST_DIR)) {
        fs.mkdirSync(DIST_DIR, { recursive: true });
    }

    const outputPath = path.join(DIST_DIR, outputFileName);
    const bundleContent = contents.join('\n');
    fs.writeFileSync(outputPath, bundleContent, 'utf8');
    await minifyJsBundle(outputPath);

    const duration = Date.now() - startTime;
    const sizeKb = (fs.statSync(outputPath).size / 1024).toFixed(1);
    console.log(`\x1b[32m✔ Built ${outputFileName}\x1b[0m (${sizeKb} KB) in ${duration}ms`);
}

function buildCssBundle(fileList, outputFileName) {
    const startTime = Date.now();
    const contents = [];

    contents.push(`/**\n * Gesture Extension CSS Bundle: ${outputFileName}\n * Generated: ${BUILD_TIME}\n */\n`);

    for (const entry of fileList) {
        const relativePath = typeof entry === 'string' ? entry : entry.path;
        const scope = typeof entry === 'string' ? '' : entry.scope;
        const absolutePath = path.join(ROOT_DIR, relativePath);
        if (!fs.existsSync(absolutePath)) {
            throw new Error(`Source CSS missing: ${relativePath}`);
        }
        let fileCode = fs.readFileSync(absolutePath, 'utf8').trim();
        if (scope) {
            fileCode = fileCode.replace(/^(\s*):root\b/gm, `$1:where(${scope})`);
        }
        contents.push(`/* --- Source: ${relativePath}${scope ? ' (scoped)' : ''} --- */`);
        contents.push(fileCode);
        contents.push('\n');
    }

    if (!fs.existsSync(DIST_DIR)) {
        fs.mkdirSync(DIST_DIR, { recursive: true });
    }

    const outputPath = path.join(DIST_DIR, outputFileName);
    const bundleContent = contents.join('\n');
    fs.writeFileSync(outputPath, bundleContent, 'utf8');

    const duration = Date.now() - startTime;
    const sizeKb = (Buffer.byteLength(bundleContent, 'utf8') / 1024).toFixed(1);
    console.log(`\x1b[32m✔ Built ${outputFileName}\x1b[0m (${sizeKb} KB) in ${duration}ms`);
}

// NOTE: loose source files under excluded prefixes intentionally stay in the
// dist tree. Excluded prefixes only affect bundle inclusion; the dist-based
// test harness loads loose sources directly (e.g. content/forum on mobile),
// so deleting them here would break the test gate on excluded platforms.

let buildRunning = false;
let rebuildQueued = false;
async function build() {
    if (buildRunning) {
        // Queue one follow-up instead of dropping changes made mid-build.
        rebuildQueued = true;
        return;
    }
    buildRunning = true;
    console.log('\x1b[36mBuilding Gesture Extension content bundles...\x1b[0m');
    try {
        EXCLUDED_PREFIXES = loadExcludedPrefixes();
        const swImportCount = validateSwImports();
        console.log(`\x1b[36m✔ Service worker imports validated (${swImportCount} files).\x1b[0m`);
        await buildBundle(ISOLATED_FILES, 'content-bundle.js');
        await buildBundle(SUBS_FILES, 'youtube-subtitles-bundle.js');
        await buildBundle(MAIN_FILES, 'page-api-bundle.js');
        buildCssBundle(CSS_FILES, 'content-bundle.css');
        console.log('\x1b[32m✔ All bundles built successfully.\x1b[0m');
    } catch (error) {
        if (IS_WATCH) {
            // Keep watching: the next valid save (e.g. fixing
            // build-excludes.json mid-edit) triggers a rebuild below/in watch.
            console.error(`\x1b[33m⚠ Build failed (watch mode, continuing):\x1b[0m ${error.message}`);
        } else {
            console.error('\x1b[31m✘ Build failed:\x1b[0m', error.message);
            process.exit(1);
        }
    } finally {
        buildRunning = false;
        if (rebuildQueued) {
            rebuildQueued = false;
            void build();
        }
    }
}

if (IS_WATCH) {
    void build();
    console.log('\x1b[35mWatching for changes in shared/, content/ and background/...\x1b[0m');
    const watchDirs = ['shared', 'content', 'background'].map((d) => path.join(ROOT_DIR, d));
    let debounceTimer = null;
    const scheduleRebuild = (filename) => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            console.log(`\x1b[33mFile changed: ${filename}. Rebuilding...\x1b[0m`);
            void build();
        }, 100);
    };
    watchDirs.forEach((dir) => {
        if (fs.existsSync(dir)) {
            fs.watch(dir, { recursive: true }, (eventType, filename) => {
                if (!filename || (!filename.endsWith('.js') && !filename.endsWith('.css'))) return;
                scheduleRebuild(filename);
            });
        }
    });
    // build-excludes.json sits at the app root (outside the watched dirs).
    fs.watch(ROOT_DIR, { recursive: false }, (eventType, filename) => {
        if (filename === 'build-excludes.json') scheduleRebuild(filename);
    });
} else {
    void build();
}
