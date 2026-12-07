// UI adoption + accessibility regressions: kit load order, keyboard panel reorder,
// native menu buttons and the floating z-index scale.
const fs = require('fs');
const path = require('path');
const { createSandbox, load, FakeElement } = require('./content-helpers.js');

const ROOT = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), 'utf8');

module.exports = async ({ runTest, assert }) => {
    await runTest('popup UI: kit load order, green accent hook và không còn outline:0 / appearance:none', () => {
        const shell = read('ui/popup/popup-shell.html');
        const tokens = shell.indexOf('ui-kit/tokens.css');
        const base = shell.indexOf('ui-kit/base.css');
        const app = shell.indexOf('popup.css');
        assert.ok(tokens >= 0 && base >= 0 && app >= 0, 'popup shell links tokens, base and popup.css');
        assert.ok(tokens < base && base < app, 'tokens -> base -> app css');

        const css = read('ui/popup/popup.css');
        assert.match(css, /--app-accent:\s*#22c55e/, 'gesture keeps its green accent through the kit hook');
        assert.doesNotMatch(css, /outline:\s*0(?:;|\s)/, 'inputs must not kill the focus ring');
        assert.doesNotMatch(css, /appearance:\s*none/, 'select keeps its native arrow');
        assert.match(css, /select\s*\{[^}]*min-width:\s*0/, 'select can shrink inside the value column');
    });

    await runTest('popup panel reorder: ArrowDown/ArrowUp di chuyển card và lưu thứ tự', () => {
        const sandbox = createSandbox();
        sandbox.GestureExtension.shared.config = { DEFAULT_POPUP_PANEL_ORDER: ['a', 'b', 'c'] };
        load(sandbox, 'ui/popup/popup-panel-reorder.js');
        const { initPanelReorder } = sandbox.GestureExtension.ui.popupPanelReorder;

        const root = new FakeElement('main');
        const cards = ['a', 'b', 'c'].map((panelId) => {
            const card = new FakeElement('section');
            card.dataset = { panelId };
            card.classList.add('card');
            card.matches = (selector) => selector === '.card[data-panel-id]' && Boolean(card.dataset.panelId);
            return card;
        });
        cards.forEach((card) => root.appendChild(card));
        cards.forEach((card) => {
            Object.defineProperty(card, 'nextElementSibling', {
                configurable: true,
                get: () => root.children[root.children.indexOf(card) + 1] || null
            });
            Object.defineProperty(card, 'previousElementSibling', {
                configurable: true,
                get: () => root.children[root.children.indexOf(card) - 1] || null
            });
        });
        root.querySelectorAll = (selector) => (selector === '.card[data-panel-id]' ? [...root.children] : []);

        const handles = cards.map((card) => {
            const handle = new FakeElement('button');
            handle.closest = () => card;
            handle.focus = () => {};
            return handle;
        });
        const config = {};
        let saves = 0;
        initPanelReorder({
            popupRoot: root,
            panelCards: cards,
            dragHandles: handles,
            getConfig: () => config,
            scheduleAutoSave: () => saves++
        });

        const press = (handle, key) => handle.emit('keydown', { key, preventDefault() {} });
        press(handles[0], 'ArrowDown');
        assert.deepEqual(
            root.children.map((card) => card.dataset.panelId),
            ['b', 'a', 'c']
        );
        assert.deepEqual([...config.runtime.popupPanelOrder], ['b', 'a', 'c']);
        assert.equal(saves, 1);

        press(handles[0], 'ArrowUp');
        assert.deepEqual(
            root.children.map((card) => card.dataset.panelId),
            ['a', 'b', 'c']
        );
        assert.equal(saves, 2);
    });

    await runTest('floating menu: entry là button thật, bấm được và label dài có chỗ ellipsis', () => {
        const sandbox = createSandbox({ innerWidth: 1200, innerHeight: 800 });
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        const { videoFloating } = sandbox.GestureExtension;
        videoFloating.core.config = { isFeatureEnabled: () => true };
        videoFloating.media = {
            detector: {
                getTrackedIframeEntries: () => [],
                getUntrackedVideoIframes: () => []
            }
        };
        load(sandbox, 'content/video-floating/ui/menu.js');

        const video = new FakeElement('video');
        const menuEl = new FakeElement('div');
        const floated = [];
        const menu = videoFloating.ui.createMenu({
            curVid: video,
            floatedIframe: null,
            iframeVideoMap: {},
            menuRef: {
                element: menuEl,
                hide: () => {},
                show: () => {},
                setPosition: () => {}
            }
        });
        menu.setFloatingSession({ getVideos: () => [video], float: (target) => floated.push(target), floatIframe: () => {} });
        const anchor = new FakeElement('button');
        anchor.rect = { left: 100, top: 100, right: 136, bottom: 136, width: 36, height: 36 };
        menu.openMenuAtAnchor(anchor);

        const item = menuEl.children[0];
        assert.equal(item.tagName, 'BUTTON');
        assert.equal(item.type, 'button');
        assert.equal(item.getAttribute('role'), null);
        assert.equal(item.children[1].className, 'fvp-menu-label');
        item.emit('click', {});
        assert.deepEqual(floated, [video], 'clicking the entry floats its video');
    });

    await runTest('floating z-index: player < menu < icon, không hard-code 2147483647 trong CSS', () => {
        const sandbox = createSandbox();
        load(sandbox, 'content/video-floating/constants.js');
        const { Z_INDEX } = sandbox.GestureExtension.videoFloating;
        assert.ok(Z_INDEX.player < Z_INDEX.menu, 'menu must paint above the player');
        assert.ok(Z_INDEX.menu < Z_INDEX.icon, 'icon stays on top');
        const shell = read('content/video-floating/ui/shell.js');
        assert.match(shell, /Z_INDEX\.menu/, 'menu takes its layer from the scale');
        assert.match(shell, /Z_INDEX\.player/, 'player takes its layer from the scale');
    });

    await runTest('floating layout: khung 120px cao vẫn xếp 8 nút thành 2 hàng, không tràn ngang', () => {
        const sandbox = createSandbox({ innerWidth: 1200, innerHeight: 800 });
        sandbox.getComputedStyle = () => ({ rowGap: '4px', gridAutoRows: '30px', display: 'grid', position: 'static' });
        load(sandbox, 'content/video-floating/constants.js');
        load(sandbox, 'content/video-floating/core/utils.js');
        load(sandbox, 'content/video-floating/ui/layout.js');
        const panel = new FakeElement('div');
        for (let index = 0; index < 8; index++) panel.appendChild(new FakeElement('button'));
        sandbox.document.byId.set('fvp-left-panel', panel);
        const box = new FakeElement('div');
        box.style.display = 'flex';
        box.clientWidth = 200;
        box.clientHeight = 120;
        const layout = sandbox.GestureExtension.videoFloating.ui.createLayoutManager({ box });
        layout.updateLeftPanelLayout();
        assert.equal(panel.style.gridTemplateRows, 'repeat(2, 30px)', 'two rows fit in the 120px box');
        assert.equal(panel.style.gridAutoColumns, '30px');
    });
};
