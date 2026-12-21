// Guard trên trang gốc: unblock-copy chỉ trung hoà đúng loại sự kiện bị chặn, và
// contextmenu từ long-press cảm ứng không mở tab (tránh mở đôi trên Android).
const { createSandbox, load } = require('./content-helpers.js');

module.exports = async ({ runTest, assert }) => {
    await runTest('unblockCopy: chỉ trung hoà đúng loại sự kiện trang chặn (oncopy không đụng contextmenu)', () => {
        const run = (setup, type) => {
            const sandbox = createSandbox();
            load(sandbox, 'content/unblock-copy/index.js');
            setup(sandbox.document);
            const controller = sandbox.GestureExtension.unblockCopy.createController({
                getConfig: () => ({ unblockCopy: { enabled: true } })
            });
            const event = {
                type,
                target: sandbox.document.body,
                composedPath: () => [sandbox.document.body, sandbox.document.documentElement, sandbox.document, sandbox],
                stopImmediatePropagation() {
                    this.immediateStopped = true;
                }
            };
            // copy/cut listen on document; contextmenu/selectstart listen on window.
            (type === 'copy' ? sandbox.document : sandbox).emit(type, event);
            controller.destroy();
            return !!event.immediateStopped;
        };
        const copyOnlyPage = (doc) => {
            doc.body.setAttribute('oncopy', 'return false');
        };
        assert.equal(
            run(() => {}, 'copy'),
            false,
            'page without copy protection: copy handlers run untouched'
        );
        assert.equal(run(copyOnlyPage, 'contextmenu'), false, 'copy-only page keeps its own context menu');
        assert.equal(run(copyOnlyPage, 'copy'), true, 'copy blocked by the page is unblocked');
    });

    await runTest('unblockCopy: trang thường không bị chặn contextmenu/copy/drag; trang có copy-protection thì mở khoá', () => {
        const run = ({ forceAll = false, protect = false } = {}) => {
            const sandbox = createSandbox();
            load(sandbox, 'content/unblock-copy/index.js');
            if (protect) sandbox.document.body.setAttribute('oncontextmenu', 'return false');
            const controller = sandbox.GestureExtension.unblockCopy.createController({
                getConfig: () => ({ unblockCopy: { enabled: true, forceAll } })
            });
            const event = {
                type: 'contextmenu',
                target: sandbox.document.body,
                composedPath: () => [sandbox.document.body, sandbox.document.documentElement, sandbox.document, sandbox],
                stopImmediatePropagation() {
                    this.immediateStopped = true;
                }
            };
            sandbox.emit('contextmenu', event);
            const result = {
                stopped: !!event.immediateStopped,
                dragIntercepted: sandbox.document.hasListener('dragstart') || !!(sandbox.listeners.dragstart || []).length,
                handlerCleared: protect ? !sandbox.document.body.hasAttribute('oncontextmenu') : undefined
            };
            controller.destroy();
            return result;
        };

        const normal = run();
        assert.equal(normal.stopped, false, 'custom context menus on normal sites keep working');
        assert.equal(normal.dragIntercepted, false, 'drag-and-drop is never intercepted');

        const protectedPage = run({ protect: true });
        assert.equal(protectedPage.stopped, true);
        assert.equal(protectedPage.handlerCleared, true);

        assert.equal(run({ forceAll: true }).stopped, true, 'force-all keeps the old aggressive behaviour');
    });

    await runTest('gestures desktop: contextmenu từ long-press cảm ứng không mở tab (tránh mở đôi trên Android)', () => {
        const sandbox = createSandbox();
        const opened = [];
        const ext = sandbox.GestureExtension;
        ext.shared.touchCore = { isExtensionUiTarget: () => false };
        ext.shared.config = { isGestureHostExcluded: () => false, getForumConfig: () => ({ enabled: false }) };
        ext.gestures = {
            gestureUtils: {
                isEditable: () => false,
                isInteractive: () => false,
                getValidLink: () => ({ href: 'https://victim.test/next' }),
                dist: () => 0,
                openTab: (href) => opened.push(href),
                closeCurrentTab() {},
                addListenerHelper: (list, target, type, handler, options) => {
                    target.addEventListener(type, handler, options);
                    list.push(() => target.removeEventListener(type, handler, options));
                }
            },
            desktopPager: { ensurePagerStyles() {} },
            stateManagers: { createLongPressManager: () => ({ cancelLongPress() {} }) }
        };
        let now = 100000;
        sandbox.Date = class extends Date {
            static now() {
                return now;
            }
        };
        load(sandbox, 'content/gestures/desktop.js');
        ext.gestures.createDesktopController({
            getConfig: () => ({
                gestures: {
                    desktop: {
                        enabled: true,
                        rclick: { enabled: true, mode: 'bg' },
                        lpress: { enabled: true, ms: 400, mode: 'fg' },
                        closeTab: { enabled: false },
                        pager: { enabled: false }
                    }
                }
            })
        });
        // Advance past desktop.js's 1000ms post-load contextmenu guard.
        now += 1100;
        const contextMenu = (pointerType) => ({
            pointerType,
            target: sandbox.document.body,
            preventDefault() {},
            stopPropagation() {}
        });
        sandbox.emit('pointerdown', { pointerType: 'touch', button: 0, clientX: 1, clientY: 1, target: sandbox.document.body });
        sandbox.emit('contextmenu', contextMenu(undefined));
        assert.equal(opened.length, 0, 'touch long-press is left to the mobile controller');

        sandbox.emit('pointerdown', { pointerType: 'mouse', button: 2, clientX: 1, clientY: 1, target: sandbox.document.body });
        sandbox.emit('contextmenu', contextMenu('mouse'));
        assert.equal(opened.length, 1, 'mouse right-click still opens the link');
    });
};
