// Dữ liệu chỉ nằm trong extension storage (không đụng localStorage của trang) và
// manifest tối thiểu: không web_accessible_resources, Firefox đủ mới cho world MAIN.
const fs = require('fs');
const path = require('path');
const { createSandbox, load, ROOT } = require('./content-helpers.js');

module.exports = async ({ runTest, assert }) => {
    await runTest('forum: cache cấu hình chỉ nằm trong extension storage, không ghi vào localStorage của trang', async () => {
        const pageStorage = {
            getItem: () => null,
            removeItem() {
                throw new Error('page localStorage must not be used');
            },
            setItem() {
                throw new Error('page localStorage must not be used');
            }
        };
        const sandbox = createSandbox({ localStorage: pageStorage });
        load(sandbox, 'content/forum/cache.js');
        const { forumCache } = sandbox.GestureExtension;
        await forumCache.write('forum.test', { enabled: true, wide: true, minWidth: 900, gap: 2, fadeTime: 120, initDelay: 80 });
        assert.equal(sandbox.memory[forumCache.STORAGE_PREFIX + 'forum.test'].minWidth, 900);
        const cached = await forumCache.read('forum.test');
        assert.equal(cached.fadeTime, 120);

        // fadeTime 0 là giá trị hợp lệ sau normalize, không được bị đổi thành mặc định 150.
        await forumCache.write('forum.test', { enabled: true, wide: false, minWidth: 900, gap: 0, fadeTime: 0, initDelay: 0 });
        const zeroCached = await forumCache.read('forum.test');
        assert.equal(zeroCached.fadeTime, 0);
        assert.equal(zeroCached.gap, 0);

        // Tắt forum thì cache bị xóa qua shared storage, không để lại cấu hình bật cũ cho early-hide.
        await forumCache.write('forum.test', { enabled: false });
        assert.equal(await forumCache.read('forum.test'), null);
    });

    await runTest('floating config: layout khung chỉ lưu trong extension storage, không đụng localStorage của trang', () => {
        const pageStorage = {
            getItem() {
                throw new Error('page localStorage must not be used');
            },
            setItem() {
                throw new Error('page localStorage must not be used');
            }
        };
        const saved = [];
        const sandbox = createSandbox({ localStorage: pageStorage });
        sandbox.GestureExtension.shared.storage.saveVideoLayout = (layout) => saved.push(layout);
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/config.js');
        const { config } = sandbox.GestureExtension.videoFloating.core;
        assert.equal(config.loadLayout(), null);
        const layout = { top: '10px', left: '20px', width: '400px', height: '225px', borderRadius: '12px' };
        config.saveLayout(layout);
        assert.equal(saved.length, 1);
        assert.equal(config.loadLayout(), layout);
    });

    await runTest('manifest: không expose web_accessible_resources (chống fingerprint) và Firefox min version đủ cho world MAIN', () => {
        const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
        assert.equal(manifest.web_accessible_resources, undefined);
        const gecko = manifest.browser_specific_settings?.gecko;
        if (gecko) {
            assert.ok(parseFloat(gecko.strict_min_version) >= 128, 'content_scripts world:MAIN needs Firefox 128+');
            assert.ok(gecko.data_collection_permissions, 'Firefox requires data_collection_permissions');
        }
    });
};
