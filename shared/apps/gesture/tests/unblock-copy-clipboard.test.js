// Behaviour tests for outcome-based copy unblocking (content/unblock-copy): copy/Ctrl+C bị trang chặn.
// Module thật chạy trong vm sandbox trên fake DOM; helper nằm ở unblock-google-helpers.js.
const { createClipboard, createPage } = require('./unblock-google-helpers.js');

// copyUnblocked nay await clipboard write trước khi hiện toast thành công,
// nên test phải xả hết microtask (1 macrotask) rồi mới khẳng định toast.
const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

module.exports = async ({ runTest, assert }) => {
    await runTest('unblockCopy: copy bị trang huỷ mà không đặt dữ liệu clipboard → mở khoá và tự copy vùng chọn', async () => {
        const page = createPage({ selectionText: 'đoạn văn cần copy' });
        let pageCopies = 0;
        page.document.addEventListener('copy', (event) => {
            pageCopies += 1;
            event.preventDefault();
        });
        page.startUnblockCopy();

        page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        await flushMicrotasks();
        assert.deepEqual(page.copied, ['đoạn văn cần copy'], 'the script copies what the page refused to copy');
        assert.equal(page.isActive(), true);
        assert.deepEqual(page.toasts, [{ message: 'Đã mở khoá copy trên trang này', x: 600, y: 400, duration: 1600 }]);

        const next = page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        assert.equal(next.immediateStopped, true, 'the next copy is stopped before it reaches the page blocker');
        assert.equal(pageCopies, 1);
        assert.deepEqual(page.copied, ['đoạn văn cần copy']);
    });

    await runTest('unblockCopy: chặn đã phát hiện qua hành vi vẫn giữ sau sự kiện load và khi đổi config', () => {
        const page = createPage({ selectionText: 'đoạn văn cần copy' });
        let pageCopies = 0;
        page.document.addEventListener('copy', (event) => {
            pageCopies += 1;
            event.preventDefault();
        });
        const controller = page.startUnblockCopy();
        page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        assert.equal(page.isActive(), true);

        controller.onConfigChange();
        const next = page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        assert.equal(next.immediateStopped, true, 'an unrelated config change does not forget the blocker');
        assert.equal(pageCopies, 1);
    });

    await runTest('unblockCopy: trang tự đặt dữ liệu clipboard khi huỷ copy (Docs, "đọc thêm") → không mở khoá', () => {
        const page = createPage({ selectionText: 'đoạn văn' });
        let pageCopies = 0;
        page.document.addEventListener('copy', (event) => {
            pageCopies += 1;
            event.clipboardData.setData('text/plain', 'đoạn văn\n\nĐọc thêm: https://victim.test');
            event.preventDefault();
        });
        page.startUnblockCopy();

        page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        const next = page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        assert.equal(page.isActive(), false);
        assert.deepEqual(page.copied, []);
        assert.deepEqual(page.toasts, []);
        assert.equal(next.immediateStopped, false);
        assert.equal(pageCopies, 2, 'the page keeps its own copy handler');
    });

    await runTest('unblockCopy: Ctrl+C bị huỷ ở keydown → copy vùng chọn; trong ô nhập liệu thì bỏ qua', async () => {
        const page = createPage({ selectionText: 'chữ được chọn' });
        let pageKeys = 0;
        page.document.addEventListener('keydown', (event) => {
            if (!event.ctrlKey || event.key !== 'c') return;
            pageKeys += 1;
            event.preventDefault();
        });
        page.startUnblockCopy();

        page.dispatch(page.body, 'pointermove', { clientX: 300, clientY: 220 });
        page.dispatch(page.body, 'keydown', { key: 'c', ctrlKey: true });
        await flushMicrotasks();
        assert.deepEqual(page.copied, ['chữ được chọn']);
        assert.deepEqual(page.toasts, [{ message: 'Đã mở khoá copy trên trang này', x: 300, y: 220, duration: 1600 }]);
        assert.equal(page.isActive(), true);

        const again = page.dispatch(page.body, 'keydown', { key: 'c', ctrlKey: true });
        assert.equal(again.immediateStopped, true, 'the next Ctrl+C is not blocked');
        assert.equal(pageKeys, 1);

        const field = createPage({ selectionText: 'chữ được chọn' });
        field.document.addEventListener('keydown', (event) => event.preventDefault());
        field.startUnblockCopy();
        const input = field.addElement(field.body, 'input');
        field.dispatch(input, 'keydown', { key: 'c', ctrlKey: true });
        assert.deepEqual(field.copied, []);
        assert.equal(field.isActive(), false, 'copy inside a text field is left to the page');
    });

    await runTest('unblockCopy: sự kiện từ UI của extension bị bỏ qua', () => {
        const page = createPage({ selectionText: 'chữ' });
        page.document.addEventListener('copy', (event) => event.preventDefault());
        page.startUnblockCopy();
        page.state.extensionUi = true;

        page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });
        assert.deepEqual(page.copied, []);
        assert.equal(page.isActive(), false);
    });
};
