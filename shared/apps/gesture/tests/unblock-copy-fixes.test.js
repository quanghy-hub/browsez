// Regression tests for the unblock-copy review findings: per-type handler
// clearing, capture-phase trust/editable guards, empty-selection learning,
// Ctrl+A ownership, disabled-state forgetting, style scoping and probe leaks.
// Harnesses copied from unblock-google-helpers.js / content-helpers.js based tests.
const { FakeText, createClipboard, createPage, selectstartPage } = require('./unblock-google-helpers.js');
const { createSandbox, load } = require('./content-helpers.js');

const LONG = 'Đoạn văn đủ dài để được coi là nội dung cần bôi đen.';

module.exports = async ({ runTest, assert }) => {
    await runTest('unblockCopy fixes: chỉ gỡ handler của loại bị chặn, giữ oncontextmenu khi copy bị chặn (finding 45)', () => {
        const page = createPage({ selectionText: 'chữ' });
        page.startUnblockCopy();
        page.body.setAttribute('oncopy', 'return false');
        page.body.setAttribute('oncontextmenu', 'return false');

        page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });

        assert.equal(page.body.hasAttribute('oncopy'), false, 'the blocked copy handler is removed');
        assert.equal(page.body.hasAttribute('oncontextmenu'), true, 'an unblocked type keeps its inline handler');
    });

    await runTest('unblockCopy fixes: capture path bỏ qua synthetic events và ô nhập liệu (finding 138)', () => {
        const page = createPage({ selectionText: 'chữ' });
        page.body.setAttribute('oncontextmenu', 'return false');
        page.body.setAttribute('oncopy', 'return false');
        page.startUnblockCopy();
        assert.equal(page.isActive(), true, 'setup: page protection was detected at start');

        const synthetic = page.dispatch(page.body, 'contextmenu', { isTrusted: false });
        assert.equal(synthetic.immediateStopped, false, 'a synthetic page event is not hijacked in capture phase');

        const input = page.addElement(page.body, 'input');
        const editable = page.dispatch(input, 'copy', { clipboardData: createClipboard() });
        assert.equal(editable.immediateStopped, false, 'copy inside an editable field is not hijacked in capture phase');
    });

    await runTest('unblockCopy fixes: copy bị huỷ mà vùng chọn rỗng không học chặn vĩnh viễn (finding 247)', async () => {
        const page = createPage({ selectionText: '' });
        page.document.addEventListener('copy', (event) => event.preventDefault());
        page.startUnblockCopy();

        page.dispatch(page.body, 'copy', { clipboardData: createClipboard() });

        assert.equal(page.isActive(), false, 'empty selection must not permanently activate copy unblocking');
        assert.deepEqual(page.copied, []);
    });

    await runTest('unblockCopy fixes: Ctrl+A do app tự chọn thì không ghi đè bằng chọn toàn body (finding 288)', () => {
        const page = createPage();
        const paragraph = page.addElement(page.body, 'p', LONG);
        const appRange = { node: paragraph };
        page.document.addEventListener('keydown', (event) => {
            if (!event.ctrlKey || event.key !== 'a') return;
            event.preventDefault();
            page.win.selection.text = 'app tự chọn';
            page.win.selection.removeAllRanges();
            page.win.selection.addRange(appRange);
        });
        page.startUnblockCopy();

        page.dispatch(page.body, 'keydown', { key: 'a', ctrlKey: true });

        assert.equal(page.win.selection.ranges.length, 1);
        assert.equal(page.win.selection.ranges[0].node === page.body, false, 'the app selection is not replaced by selectPageText()');
        assert.equal(page.isActive(), false, 'an app-owned select-all does not learn selectstart blocking');
    });

    await runTest('unblockCopy fixes: Ctrl+A bị huỷ mà app không đổi vùng chọn vẫn mở khoá (finding 288)', () => {
        const page = createPage();
        page.document.addEventListener('keydown', (event) => {
            if (event.ctrlKey && event.key === 'a') event.preventDefault();
        });
        page.startUnblockCopy();

        page.dispatch(page.body, 'keydown', { key: 'a', ctrlKey: true });

        assert.equal(page.isActive(), true);
        assert.equal(page.win.selection.ranges.length, 1);
        assert.equal(page.win.selection.ranges[0].node, page.body);
    });

    await runTest('unblockCopy fixes: learnedTypes bị quên khi tắt enabled rồi bật lại (finding 122)', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/unblock-copy/index.js');
        const ext = sandbox.GestureExtension;
        ext.shared.extensionUiGuard = { isExtensionUiTarget: () => false };
        let enabled = true;
        sandbox.document.body.setAttribute('oncopy', 'return false');
        const controller = ext.unblockCopy.createController({
            getConfig: () => ({ unblockCopy: { enabled } })
        });
        const makeEvent = (type) => ({
            type,
            target: sandbox.document.body,
            composedPath: () => [sandbox.document.body, sandbox.document.documentElement, sandbox.document, sandbox],
            stopImmediatePropagation() {
                this.immediateStopped = true;
            }
        });

        const first = makeEvent('copy');
        sandbox.document.emit('copy', first);
        assert.equal(first.immediateStopped, true, 'setup: copy is unblocked while enabled');

        enabled = false;
        controller.onConfigChange();
        enabled = true;
        controller.onConfigChange();

        const afterReenable = makeEvent('copy');
        sandbox.document.emit('copy', afterReenable);
        assert.equal(!!afterReenable.immediateStopped, false, 'explicit config-off forgets learned blockers');
        controller.destroy();
    });

    await runTest('unblockCopy fixes: style user-select được thu hẹp, không phủ button/UI extension (finding 108)', () => {
        const page = selectstartPage();
        const paragraph = page.addElement(page.body, 'p', LONG);
        page.dispatch(paragraph.append(new FakeText(LONG)), 'selectstart');
        assert.equal(page.isActive(), true);

        const style = page.document.head.children.find((node) => node.tagName === 'STYLE');
        assert.ok(style, 'selectstart activation injects the style');
        assert.match(style.textContent, /:not\([^)]*button/, 'interactive elements are excluded');
        assert.match(style.textContent, /#fvp-container/, 'extension UI elements are excluded');
    });

    await runTest('unblockCopy fixes: probe bỏ qua mutation không phải menu và có fallback khi bubble không tới (finding 310)', () => {
        const page = createPage();
        page.document.addEventListener('contextmenu', (event) => event.preventDefault());
        page.startUnblockCopy();

        page.dispatch(page.body, 'contextmenu', { clientX: 10, clientY: 20 });
        const probeObserver = page.mutationObservers[page.mutationObservers.length - 1];
        assert.equal(probeObserver.connected, true, 'setup: probe is armed');

        const noise = page.addElement(page.body, 'div', 'quảng cáo mới');
        probeObserver.callback([{ type: 'childList', target: noise, addedNodes: [noise] }], probeObserver);
        page.advance(300);
        assert.equal(page.isActive(), true, 'an unrelated mutation does not cancel contextmenu detection');

        const stuck = createPage();
        stuck.document.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            event.stopPropagation();
        });
        stuck.startUnblockCopy();
        stuck.dispatch(stuck.body, 'contextmenu');
        stuck.advance(1000);
        assert.equal(stuck.isActive(), true, 'fallback learns the first cancelled gesture when the bubble outcome never arrives');
        assert.equal(
            stuck.mutationObservers.some((observer) => observer.connected),
            true,
            'probe is replaced by the unlearn watch after fallback learning'
        );
    });
};
