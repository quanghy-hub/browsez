// Quick search và cấu hình forum: encode query, dựng URL provider, suy diễn đuôi ảnh và
// kế thừa cấu hình forum theo host.
const { sandbox } = require('./harness.js');

module.exports = async ({ runTest, assert }) => {
    const { normalizeConfig, getForumConfig, updateForumHostConfig } = sandbox.globalThis.GestureExtension.shared.config;
    const { quickSearch } = sandbox.GestureExtension;

    runTest('quickSearch: encodeQuery chuẩn hóa khoảng trắng và encode URI', () => {
        assert.equal(quickSearch.encodeQuery('  cử   chỉ   chrome  '), 'c%E1%BB%AD%20ch%E1%BB%89%20chrome');
    });

    runTest('quickSearch: buildProviderUrl thay thế {{q}} và {{img}} chính xác', () => {
        const url = quickSearch.buildProviderUrl('https://www.google.com/search?q={{q}}&img={{img}}', {
            text: 'hello world',
            imageUrl: 'https://example.com/test.png'
        });
        assert.equal(url, 'https://www.google.com/search?q=hello%20world&img=https%3A%2F%2Fexample.com%2Ftest.png');
    });

    runTest('quickSearch: resolveImageExtension suy diễn đuôi file từ MIME và URL', () => {
        const { resolveImageExtension } = quickSearch;

        // MIME thật (từ dataUrl/blob) ưu tiên cao nhất
        assert.equal(resolveImageExtension({ mime: 'image/webp', url: 'https://x.com/a.jpg' }), 'webp');
        assert.equal(resolveImageExtension({ mime: 'image/png; charset=binary', url: '' }), 'png');
        // Đuôi trên URL khi không có MIME
        assert.equal(resolveImageExtension({ url: 'https://x.com/anh.PNG?w=100' }), 'png');
        assert.equal(resolveImageExtension({ url: 'https://x.com/anh.jpeg' }), 'jpg');
        // Bỏ qua query/hash khi đọc tên file (chỉ tính đuôi trên path)
        assert.equal(resolveImageExtension({ url: 'https://x.com/gallery/a.avif?w=100#frag' }), 'avif');
        assert.equal(resolveImageExtension({ url: 'https://x.com/get?file=a.avif' }), 'jpg');
        // Đuôi lạ hoặc thiếu hết → mặc định jpg
        assert.equal(resolveImageExtension({ mime: 'text/html', url: 'https://x.com/a.xyz' }), 'jpg');
        assert.equal(resolveImageExtension({}), 'jpg');
    });

    runTest('forumConfig: getForumConfig kế thừa defaults và host overrides', () => {
        const baseConfig = normalizeConfig({});
        const defaultConfig = getForumConfig(baseConfig, 'unknown-forum.com');
        assert.equal(defaultConfig.enabled, false);
        assert.equal(defaultConfig.wide, true);
        assert.equal(defaultConfig.minWidth, 1000);

        const updated = updateForumHostConfig(baseConfig, 'voz.vn', { enabled: true, minWidth: 1200 });
        const vozConfig = getForumConfig(updated, 'voz.vn');
        assert.equal(vozConfig.enabled, true);
        assert.equal(vozConfig.minWidth, 1200);
    });
};
