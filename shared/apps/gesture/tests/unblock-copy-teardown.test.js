// Behaviour test for teardown of content/unblock-copy: destroy gỡ listener và huỷ probe chuột phải.
// Module thật chạy trong vm sandbox trên fake DOM; helper nằm ở unblock-google-helpers.js.
const { createPage } = require('./unblock-google-helpers.js');

module.exports = async ({ runTest, assert }) => {
    await runTest('unblockCopy: destroy gỡ mọi listener và huỷ probe chuột phải đang chạy', () => {
        const page = createPage();
        page.document.addEventListener('contextmenu', (event) => event.preventDefault());
        const windowBefore = page.win.listeners.length;
        const documentBefore = page.document.listeners.length;
        const controller = page.startUnblockCopy();

        page.dispatch(page.body, 'contextmenu');
        assert.equal(
            page.mutationObservers.some((observer) => observer.connected),
            true,
            'the probe is running'
        );
        controller.destroy();
        assert.equal(
            page.mutationObservers.some((observer) => observer.connected),
            false,
            'the probe observer is disconnected'
        );
        page.advance(1000);
        assert.equal(page.isActive(), false, 'the probe timer was cleared');
        assert.deepEqual(page.toasts, []);
        assert.equal(page.win.listeners.length, windowBefore, 'every window listener the module added is removed');
        assert.equal(page.document.listeners.length, documentBefore, 'every document listener the module added is removed');
    });
};
