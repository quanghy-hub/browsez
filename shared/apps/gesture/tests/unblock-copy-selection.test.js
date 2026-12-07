// Behaviour tests for outcome-based copy unblocking (content/unblock-copy): chuột phải, bôi đen, Ctrl+A.
// Module thật chạy trong vm sandbox trên fake DOM; helper nằm ở unblock-google-helpers.js.
const { FakeText, createPage, rightClickPage, selectstartPage } = require('./unblock-google-helpers.js');

module.exports = async ({ runTest, assert }) => {
    await runTest('unblockCopy: chuột phải bị huỷ và DOM đứng yên 300 ms → mở khoá; menu tự vẽ → không mở khoá', () => {
        const { page, calls } = rightClickPage();
        const first = page.dispatch(page.body, 'contextmenu', { clientX: 40, clientY: 90 });
        assert.equal(first.defaultPrevented, true);
        page.advance(299);
        assert.equal(page.isActive(), false, 'the probe waits the full 300 ms');
        page.advance(1);
        assert.equal(page.isActive(), true, 'a cancelled right-click with no DOM change is a pure blocker');
        assert.deepEqual(page.toasts, [{ message: 'Đã mở khoá chuột phải — bấm lại', x: 40, y: 90, duration: 2000 }]);

        const second = page.dispatch(page.body, 'contextmenu', { clientX: 40, clientY: 90 });
        assert.equal(second.immediateStopped, true, 'the next right-click reaches the native menu');
        assert.equal(calls.count, 1);

        const synchronous = rightClickPage((p) => p.mutateDom());
        synchronous.page.dispatch(synchronous.page.body, 'contextmenu');
        synchronous.page.advance(1000);
        assert.equal(synchronous.page.isActive(), false, 'a menu the handler draws synchronously is not unblocked');
        assert.deepEqual(synchronous.page.toasts, []);

        const late = rightClickPage((p) => p.after(100, () => p.mutateDom()));
        late.page.dispatch(late.page.body, 'contextmenu');
        late.page.advance(1000);
        assert.equal(late.page.isActive(), false, 'a menu that appears within 300 ms keeps the page as it is');
    });

    await runTest('unblockCopy: selectstart bị huỷ trên đoạn văn dài → mở khoá; trên button hoặc đoạn ngắn → không', () => {
        const LONG = 'Đoạn văn đủ dài để được coi là nội dung cần bôi đen.';

        const article = selectstartPage();
        const paragraph = article.addElement(article.body, 'p', LONG);
        article.dispatch(paragraph.append(new FakeText(LONG)), 'selectstart');
        assert.equal(article.isActive(), true);

        const button = selectstartPage();
        const label = button.addElement(button.body, 'button', LONG);
        button.dispatch(label.append(new FakeText(LONG)), 'selectstart');
        assert.equal(button.isActive(), false, 'buttons cancel selection on purpose');

        const short = selectstartPage();
        const tiny = short.addElement(short.body, 'p', 'Ngắn');
        short.dispatch(tiny.append(new FakeText('Ngắn')), 'selectstart');
        assert.equal(short.isActive(), false, 'short text is not a content block');
    });

    await runTest('unblockCopy: Ctrl+A bị huỷ ở keydown → script tự chọn toàn trang và mở khoá selectstart', () => {
        const page = createPage();
        page.document.addEventListener('keydown', (event) => {
            if (event.ctrlKey && event.key === 'a') event.preventDefault();
        });
        page.startUnblockCopy();

        page.dispatch(page.body, 'keydown', { key: 'a', ctrlKey: true });
        assert.equal(page.win.selection.ranges.length, 1);
        assert.equal(page.win.selection.ranges[0].node, page.body);
        assert.equal(page.isActive(), true);
    });
};
