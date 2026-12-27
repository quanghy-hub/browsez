// Storage, cloudflare sync và message handlers của background: cấu hình mặc định, lưu
// cấu hình, mở/đóng tab, chụp màn hình, dịch và bootstrap profile.
const { sandbox } = require('./harness.js');

module.exports = async ({ runTest, assert }) => {
    const { storage, cloudflareSync } = sandbox.globalThis.GestureExtension.shared;
    const { messageHandlers } = sandbox.globalThis.GestureExtension.background;

    await runTest('storage: getConfig trả về default config chuẩn hóa', async () => {
        const config = await storage.getConfig();
        assert.equal(config.version, 1);
        assert.equal(config.unblockCopy.enabled, true);
    });

    await runTest('storage: saveConfig ghi cấu hình vào storage', async () => {
        const updated = await storage.saveConfig({ version: 1, unblockCopy: { enabled: false }, quickSearch: { columns: 6 } });
        assert.equal(updated.unblockCopy.enabled, false);
        assert.equal(updated.quickSearch.columns, 6);
        const read = await storage.getConfig();
        assert.equal(read.quickSearch.columns, 6);
    });

    await runTest('messageHandlers: handleOpenTab yêu cầu URL hợp lệ', async () => {
        const res = await messageHandlers.handleOpenTab({}, { tab: { id: 1 } });
        assert.equal(res.ok, false);
        assert.equal(res.error, 'Missing url');
    });

    await runTest('messageHandlers: handleOpenTab tạo tab thành công', async () => {
        // Privileged actions fail closed without a numeric frameId (real top-frame senders carry frameId: 0).
        const denied = await messageHandlers.handleOpenTab({ url: 'https://google.com', mode: 'fg' }, { tab: { id: 1, index: 0 } });
        assert.equal(denied.ok, false, 'sender không có frameId không được mở tab');
        const res = await messageHandlers.handleOpenTab({ url: 'https://google.com', mode: 'fg' }, { tab: { id: 1, index: 0 }, frameId: 0 });
        assert.equal(res.ok, true);
        assert.equal(res.tabId, 101);
    });

    await runTest('messageHandlers: handleCloseCurrentTab đóng tab người gửi', async () => {
        const res = await messageHandlers.handleCloseCurrentTab({ tab: { id: 5 }, frameId: 0 });
        assert.equal(res.ok, true);
    });

    await runTest('messageHandlers: handleCloseCurrentTab báo lỗi nếu không có tab id', async () => {
        const res = await messageHandlers.handleCloseCurrentTab({});
        assert.equal(res.ok, false);
        assert.equal(res.error, 'No sender tab');
    });

    await runTest('messageHandlers: handleCaptureVisibleTab chụp ảnh window thành công', async () => {
        const res = await messageHandlers.handleCaptureVisibleTab({ tab: { windowId: 10 }, frameId: 0 });
        assert.equal(res.ok, true);
        assert.ok(res.url.startsWith('data:image/png'));
    });

    await runTest('messageHandlers: handleTranslateText xử lý dịch văn bản', async () => {
        const res = await messageHandlers.handleTranslateText({ text: 'Hello' });
        assert.equal(res.ok, true);
        assert.equal(res.result.text, 'Hello');
    });

    await runTest('cloudflareSync: loadSettings nạp cấu hình mặc định', async () => {
        const settings = await cloudflareSync.loadSettings();
        assert.equal(settings.workerUrl, '');
        assert.equal(settings.profile, 'macbook');
        assert.equal(settings.mode, 'manual');
    });

    await runTest('cloudflareSync: saveSettings cập nhật thông số profile', async () => {
        const updated = await cloudflareSync.saveSettings({ profile: 'mobile', mode: 'auto' });
        assert.equal(updated.profile, 'mobile');
        assert.equal(updated.mode, 'auto');
    });

    await runTest('cloudflareSync: bootstrapProfile tải cấu hình từ cloud', async () => {
        const res = await cloudflareSync.bootstrapProfile({ profile: 'macbook', workerUrl: 'https://test.workers.dev', apiCode: 'secret' });
        assert.equal(res.action, 'pulled');
        assert.equal(res.state.revision, 5);
    });
};
