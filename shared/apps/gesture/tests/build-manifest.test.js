// Build và manifest: bundle tồn tại đủ lớn, SW_IMPORT_PATHS hợp lệ, manifest tối thiểu
// quyền, không hardcode API key và build chạy sạch.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { sandbox, toMainContext } = require('./harness.js');

// Bảo đảm bundle đã có trước khi kiểm tra kích thước file trong dist/.
const contentBundle = path.resolve(__dirname, '..', 'dist/content-bundle.js');
if (!fs.existsSync(contentBundle)) {
    execFileSync(process.execPath, [path.resolve(__dirname, '..', 'scripts/build.js')]);
}

module.exports = async ({ runTest, assert }) => {
    runTest('buildBundle: file dist/content-bundle.js phải tồn tại và > 300KB (đã minify)', () => {
        const bundlePath = path.resolve(__dirname, '..', 'dist/content-bundle.js');
        assert.equal(fs.existsSync(bundlePath), true, 'dist/content-bundle.js does not exist');
        const stat = fs.statSync(bundlePath);
        assert.ok(stat.size > 300000, `Bundle size ${stat.size} bytes is too small`);
    });

    runTest('buildBundle: file dist/youtube-subtitles-bundle.js phải tồn tại và > 20KB, manifest nạp nó trước content-bundle', () => {
        const bundlePath = path.resolve(__dirname, '..', 'dist/youtube-subtitles-bundle.js');
        assert.equal(fs.existsSync(bundlePath), true, 'dist/youtube-subtitles-bundle.js does not exist');
        const stat = fs.statSync(bundlePath);
        assert.ok(stat.size > 20000, `Subs bundle size ${stat.size} bytes is too small`);
        const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'manifest.json'), 'utf8'));
        const jsEntries = (manifest.content_scripts || []).flatMap((entry) => entry.js || []);
        const subsIndex = jsEntries.indexOf('dist/youtube-subtitles-bundle.js');
        const mainIndex = jsEntries.indexOf('dist/content-bundle.js');
        assert.ok(subsIndex !== -1 && mainIndex !== -1 && subsIndex < mainIndex, 'youtube-subtitles-bundle.js must load before content-bundle.js (bootstrap scans features)');
        const subsEntry = manifest.content_scripts[subsIndex === 0 ? 0 : manifest.content_scripts.findIndex((e) => (e.js || []).includes('dist/youtube-subtitles-bundle.js'))];
        assert.deepEqual(subsEntry.matches, ['*://*.youtube.com/*']);
    });

    runTest('buildBundle: file dist/page-api-bundle.js phải tồn tại và > 5KB', () => {
        const bundlePath = path.resolve(__dirname, '..', 'dist/page-api-bundle.js');
        assert.equal(fs.existsSync(bundlePath), true, 'dist/page-api-bundle.js does not exist');
        const stat = fs.statSync(bundlePath);
        assert.ok(stat.size > 5000, `Bundle size ${stat.size} bytes is too small`);
    });

    runTest('swImports: mọi path trong SW_IMPORT_PATHS tồn tại trên disk và không trùng', () => {
        const paths = toMainContext(sandbox.globalThis.GestureExtension.background.SW_IMPORT_PATHS);
        assert.ok(Array.isArray(paths) && paths.length > 0, 'SW_IMPORT_PATHS must be a non-empty array');
        const seen = new Set();
        for (const rel of paths) {
            const clean = rel.replace(/^\//, '');
            assert.equal(seen.has(clean), false, `Duplicate SW import path: ${rel}`);
            seen.add(clean);
            assert.equal(fs.existsSync(path.resolve(__dirname, '..', clean)), true, `SW import file missing on disk: ${rel}`);
        }
    });

    runTest('swImports: service-worker.js chỉ import từ background/imports.js (single source of truth)', () => {
        const swSource = fs.readFileSync(path.resolve(__dirname, '..', 'background/service-worker.js'), 'utf8');
        assert.match(swSource, /importScripts\('\/shared\/namespace\.js', '\/background\/imports\.js'\)/);
        assert.match(swSource, /GestureExtension\.background\.SW_IMPORT_PATHS/, 'SW_IMPORT_PATHS from imports.js remains the single source of the import list (per-file try/catch loop is allowed)');
        // Không được phép có importScripts cứng với danh sách dài thủ công nữa
        const hardcodedList = swSource.match(/importScripts\([^)]*'\/shared\/(?!namespace)[^)]*\)/);
        assert.equal(hardcodedList, null, 'service-worker.js must not hardcode a manual importScripts list');
    });

    runTest('config: default OCR apiKey không được hardcode (privacy)', () => {
        const schema = sandbox.globalThis.GestureExtension.shared.configSchema;
        const apiKey = schema.DEFAULT_CONFIG.apiServices.ocr.providers.ocrspace.apiKey;
        assert.equal(apiKey, '');
        assert.notEqual(apiKey, 'helloworld');
        const apiKeyInRuntime = sandbox.globalThis.GestureExtension.background.ocrApi;
        assert.ok(apiKeyInRuntime, 'ocrApi must be loaded');
        const ocrApiSource = fs.readFileSync(path.resolve(__dirname, '..', 'background/api-services/ocr-api.js'), 'utf8');
        assert.equal(ocrApiSource.includes('helloworld'), false, 'ocr-api.js must not hardcode a demo API key');
        const configNormalizeSource = fs.readFileSync(path.resolve(__dirname, '..', 'shared/config-normalize.js'), 'utf8');
        assert.equal(configNormalizeSource.includes('helloworld'), false, 'config-normalize.js must not hardcode a demo API key');
    });

    runTest('manifest: permission surface tối thiểu (không khai báo quyền tabs)', () => {
        const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'manifest.json'), 'utf8'));
        const permissions = manifest.permissions;
        // Chromium needs offscreen for the translation document; the Firefox build removes it and
        // runs the engine in the background page instead.
        const isFirefox = Array.isArray(manifest.background?.scripts);
        const expected = ['storage', 'unlimitedStorage', 'downloads', 'clipboardWrite'];
        if (!isFirefox) expected.push('offscreen');
        expected.push('alarms');
        assert.deepEqual(permissions, expected);
        assert.equal(permissions.includes('scripting'), false, 'scripting chỉ cần cho dynamic registration đã bị xoá');
        assert.equal(permissions.includes('tabs'), false, 'tabs không được khai báo: dùng host permissions');
        // Dịch offline chạy WASM trong extension page → cần cho phép instantiate wasm
        assert.match(manifest.content_security_policy.extension_pages, /'wasm-unsafe-eval'/);
    });

    runTest('offline translation: module đăng ký vào SW imports + router offline-first', () => {
        const importsSource = fs.readFileSync(path.resolve(__dirname, '..', 'background/imports.js'), 'utf8');
        assert.match(importsSource, /\/background\/offline-translation\.js/);
        const handlersSource = fs.readFileSync(path.resolve(__dirname, '..', 'background/message-handlers.js'), 'utf8');
        assert.match(handlersSource, /tryTranslate\(/);
        assert.match(handlersSource, /bergamot-offline/);
    });

    runTest('build: validateSwImports + bundles chạy thành công qua npm run build', () => {
        const output = execFileSync(process.execPath, [path.resolve(__dirname, '..', 'scripts/build.js')], {
            encoding: 'utf8'
        });
        assert.match(output, /Service worker imports validated/);
        assert.match(output, /All bundles built successfully/);
    });

    runTest('build: scripts/build.js chạy được từ cwd khác (dùng import.meta.url thay vì process.cwd())', () => {
        const buildScript = path.resolve(__dirname, '..', 'scripts/build.js');
        const output = execFileSync(process.execPath, [buildScript], {
            cwd: os.tmpdir(),
            encoding: 'utf8'
        });
        assert.match(output, /Service worker imports validated/);
        assert.match(output, /All bundles built successfully/);
    });
};
