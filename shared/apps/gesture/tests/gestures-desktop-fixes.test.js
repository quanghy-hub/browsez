// Regression tests for desktop gesture review fixes. Harness idioms copied from gestures-behavior.test.js:
// real modules loaded into a fresh VM sandbox backed by a tiny fake DOM.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const PAGE_URL = 'https://victim.test/page';

const matchesSimple = (el, sel) => {
    sel = sel.trim();
    if (sel === 'a[href]') return ['A', 'a'].includes(el.tagName) && el.getAttribute('href') !== null;
    if (sel === 'nav') return el.tagName === 'NAV';
    if (sel === 'head') return el.tagName === 'HEAD';
    if (sel.startsWith('[role="')) return el.getAttribute('role') === sel.slice(7, -2);
    if (sel.startsWith('[class*="')) return (el.getAttribute('class') || '').includes(sel.slice(9, -2));
    if (sel.startsWith('#')) return el.id === sel.slice(1);
    return el.tagName === sel.toUpperCase();
};

class FakeElement {
    constructor(tagName, props = {}) {
        this.tagName = String(tagName).toUpperCase();
        this.nodeType = 1;
        this.attrs = new Map();
        this.innerText = '';
        this.textContent = '';
        this.childNodes = [];
        this.children = [];
        this.parent = null;
        this.visible = true;
        this.id = '';
        const classes = new Set();
        this.classList = {
            add: (c) => classes.add(c),
            remove: (c) => classes.delete(c),
            contains: (c) => classes.has(c)
        };
        Object.assign(this, props);
        if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) this.setAttribute(k, v);
    }
    getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
    setAttribute(name, value) { this.attrs.set(name, String(value)); if (name === 'id') this.id = String(value); }
    getClientRects() { return this.visible ? [{}] : []; }
    appendChild(child) { child.parent = this; this.children.push(child); if (child.id && this._registerId) this._registerId(child); return child; }
    remove() { this.removed = true; if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
    closest(selector) {
        for (const sel of String(selector).split(',')) {
            let node = this;
            while (node) { if (matchesSimple(node, sel)) return node; node = node.parent; }
        }
        return null;
    }
    matches(selector) { return String(selector).split(',').some((sel) => matchesSimple(this, sel)); }
}
class FakeSVGAElement extends FakeElement {}

const createEnv = () => {
    const listeners = {};
    const registrations = [];
    const body = new FakeElement('body');
    const html = new FakeElement('html');
    const head = new FakeElement('head');
    const byId = new Map();
    const registerId = (el) => byId.set(el.id, el);
    head._registerId = registerId; html._registerId = registerId; body._registerId = registerId;
    const selection = { isCollapsed: true };
    const document = {
        readyState: 'complete', body, head, documentElement: html, scrollingElement: html,
        anchors: [], overlays: [],
        getSelection: () => selection,
        createElement: (tagName) => new FakeElement(tagName),
        getElementById: (id) => (byId.get(id) && !byId.get(id).removed ? byId.get(id) : null),
        querySelector: (sel) => {
            const m = String(sel).match(/\[rel="([^"]+)"\]/);
            if (m) return [...document.anchors, ...document.linksList].find((a) => a.getAttribute('rel') === m[1]) || null;
            return null;
        },
        querySelectorAll: (sel) => (sel === 'a[href]' ? document.anchors : document.overlays),
        linksList: []
    };
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout, clearTimeout, URL,
        Element: FakeElement, SVGAElement: FakeSVGAElement,
        document, location: { href: PAGE_URL, hostname: 'victim.test', host: 'victim.test' },
        innerWidth: 400,
        getSelection: () => selection,
        getComputedStyle: (el) => ({ overflowY: el.overflowY || 'visible' }),
        requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
        addEventListener(type, handler, options) { registrations.push({ type, options }); (listeners[type] = listeners[type] || []).push({ handler, options }); },
        removeEventListener(type, handler) { listeners[type] = (listeners[type] || []).filter((e) => e.handler !== handler); },
        GestureExtension: { shared: {}, features: {} }
    };
    sandbox.globalThis = sandbox; sandbox.window = sandbox;
    vm.createContext(sandbox);
    const load = (p) => vm.runInContext(fs.readFileSync(path.join(ROOT, p), 'utf8'), sandbox, { filename: p });
    const emit = (type, event) => { for (const e of [...(listeners[type] || [])]) e.handler(event); };
    return { sandbox, document, body, head, html, listeners, registrations, load, emit, selection };
};

const makeEvent = (fields = {}) => ({
    cancelable: true, defaultPrevented: false, prevented: 0, isTrusted: true,
    preventDefault() { this.defaultPrevented = true; this.prevented += 1; },
    stopPropagation() {}, ...fields
});
const touchCore = () => ({ getDistance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y), isExtensionUiTarget: () => false });
const anchor = (rawHref, attrs = {}, props = {}) => {
    const node = new FakeElement('a', { href: new URL(rawHref, PAGE_URL).href, ...props });
    node.setAttribute('href', rawHref);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const baseConfig = () => ({
    enabled: true,
    pager: { enabled: true, hops: 3 },
    lpress: { enabled: true, ms: 50, mode: 'fg' },
    rclick: { enabled: true, mode: 'bg' },
    closeTab: { enabled: true, ms: 150 }
});

const createDesktop = (mutate) => {
    const env = createEnv();
    const cfg = baseConfig(); if (mutate) mutate(cfg);
    env.sandbox.GestureExtension.shared = {
        touchCore: touchCore(),
        config: { isGestureHostExcluded: () => false, getForumConfig: () => ({ enabled: true }) }
    };
    for (const f of ['content/gestures/state-managers.js', 'content/gestures/gesture-utils.js', 'content/gestures/desktop-pager.js', 'content/gestures/desktop.js']) env.load(f);
    const { gestures } = env.sandbox.GestureExtension;
    const goPageCalls = []; gestures.desktopPager.goPage = (...a) => goPageCalls.push(a);
    const opened = []; const closed = [];
    const controller = gestures.createDesktopController({
        getConfig: () => ({ gestures: { desktop: cfg } }),
        tabActions: { openTab: async (url, mode) => { opened.push({ url, mode }); return { ok: true }; }, closeCurrentTab: async () => { closed.push(1); return { ok: true }; } }
    });
    return { ...env, cfg, controller, goPageCalls, opened, closed, gestures };
};

const keyDown = (env, key, opts = {}) => {
    const { target = env.body, path: composed = [target], ...fields } = opts;
    return makeEvent({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, target, composedPath: () => composed, ...fields });
};
const clickAt = (env, target, x = 100, y = 20) => makeEvent({ button: 0, clientX: x, clientY: y, target, composedPath: () => [target, env.body] });

module.exports = async ({ runTest, assert }) => {
    await runTest('desktop-fixes 257: dblclick với selection không collapsed / target text không đóng tab, empty-area vẫn đóng', () => {
        const env = createDesktop();
        const para = new FakeElement('p');
        para.childNodes = [{ nodeType: 3, nodeValue: 'hello' }];
        env.emit('click', clickAt(env, para)); env.emit('click', clickAt(env, para, 101));
        assert.equal(env.closed.length, 0, 'text target must not close');
        env.selection.isCollapsed = false;
        env.emit('click', clickAt(env, env.body)); env.emit('click', clickAt(env, env.body, 101));
        assert.equal(env.closed.length, 0, 'non-collapsed selection must not close');
        env.selection.isCollapsed = true;
        env.emit('click', clickAt(env, env.body)); env.emit('click', clickAt(env, env.body, 101));
        assert.equal(env.closed.length, 1, 'empty-area dblclick still closes');
    });

    await runTest('desktop-fixes 47: rcHandled latch qua tick 0, pointerdown tiếp theo mới gỡ', async () => {
        const env = createDesktop();
        await wait(1100); // qua cửa sổ 1s sau load ở mousedown handler
        const link = anchor('https://other.test/post');
        const md = makeEvent({ button: 2, clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] });
        env.emit('mousedown', md);
        assert.equal(env.opened.length, 1);
        await wait(30); // setTimeout 0 cũ đã kịp gỡ cờ
        const cm = makeEvent({ button: 2, pointerType: 'mouse', clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] });
        env.emit('contextmenu', cm);
        assert.equal(env.opened.length, 1, 'late contextmenu after long hold must not open second tab');
        env.emit('pointerdown', makeEvent({ button: 0, pointerType: 'mouse', clientX: 1, clientY: 1, target: env.body, composedPath: () => [env.body] }));
        await wait(350); // qua cửa sổ suppress 300ms của openTab để guard() không chặn
        env.emit('contextmenu', makeEvent({ button: 2, pointerType: 'mouse', clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] }));
        assert.equal(env.opened.length, 2, 'after next pointerdown latch is cleared');
    });

    await runTest('desktop-fixes 161: pager tích lũy hops (gồm repeat), chỉ navigate một lần khi timer bắn', async () => {
        const env = createDesktop();
        env.emit('keydown', keyDown(env, 'ArrowRight'));
        env.emit('keydown', keyDown(env, 'ArrowRight', { repeat: true }));
        env.emit('keydown', keyDown(env, 'ArrowRight', { repeat: true }));
        assert.deepEqual(env.goPageCalls, [], 'no navigation before debounce fires');
        await wait(240);
        assert.deepEqual(env.goPageCalls, [[1, 3, false]]);
    });

    await runTest('desktop-fixes 137: ArrowRight trên slider/tablist hoặc khi có selection thì không lật trang', () => {
        const env = createDesktop();
        const slider = new FakeElement('div'); slider.setAttribute('role', 'slider');
        const inner = new FakeElement('span'); inner.parent = slider;
        const ev = keyDown(env, 'ArrowRight', { target: inner, path: [inner, slider, env.body] });
        env.emit('keydown', ev);
        assert.deepEqual(env.goPageCalls, []);
        assert.equal(ev.defaultPrevented, false);
        env.selection.isCollapsed = false;
        const ev2 = keyDown(env, 'ArrowRight');
        env.emit('keydown', ev2);
        assert.deepEqual(env.goPageCalls, []);
        assert.equal(ev2.defaultPrevented, false);
    });

    await runTest('desktop-fixes 228: pointerleave của descendant không hủy long-press; relatedTarget null thì hủy', async () => {
        const env = createDesktop();
        const link = anchor('https://other.test/a');
        const child = new FakeElement('span'); child.parent = link;
        env.emit('pointerdown', makeEvent({ pointerType: 'touch', button: 0, buttons: 1, pointerId: 7, clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] }));
        // pointerdown touch bị handler bỏ qua (chỉ mouse) nên dùng lại env mouse:
        const env2 = createDesktop();
        env2.emit('pointerdown', makeEvent({ pointerType: 'mouse', button: 0, buttons: 1, pointerId: 7, clientX: 10, clientY: 10, target: link, composedPath: () => [link, env2.body] }));
        env2.emit('pointerleave', makeEvent({ pointerType: 'mouse', pointerId: 7, target: child, relatedTarget: env2.body, composedPath: () => [child, link, env2.body] }));
        await wait(90);
        assert.equal(env2.opened.length, 1, 'descendant pointerleave must not cancel');
        const env3 = createDesktop();
        env3.emit('pointerdown', makeEvent({ pointerType: 'mouse', button: 0, buttons: 1, pointerId: 7, clientX: 10, clientY: 10, target: link, composedPath: () => [link, env3.body] }));
        env3.emit('pointerleave', makeEvent({ pointerType: 'mouse', pointerId: 7, target: child, relatedTarget: null, composedPath: () => [child, link, env3.body] }));
        await wait(90);
        assert.equal(env3.opened.length, 0, 'pointerleave to null relatedTarget cancels');
    });

    await runTest('desktop-fixes 59: buildHoppedHref chỉ param page-like, step khớp dir, clamp >=1', () => {
        const env = createEnv(); env.load('content/gestures/desktop-pager.js');
        const { buildHoppedHref } = env.sandbox.GestureExtension.gestures.desktopPager;
        assert.equal(buildHoppedHref('https://x.com/t?id=10', 'https://x.com/t?id=11', 1, 3), null, 'non-page param skipped');
        assert.equal(buildHoppedHref('https://x.com/t?page=5', 'https://x.com/t?page=6', -1, 2), null, 'step sign must match dir');
        assert.equal(buildHoppedHref('https://x.com/t?page=2', 'https://x.com/t?page=1', -1, 5), 'https://x.com/t?page=1', 'clamp >=1 not 0');
        assert.equal(buildHoppedHref('https://x.com/t?page=2', 'https://x.com/t?page=3', 1, 2), 'https://x.com/t?page=4');
    });

    await runTest('desktop-fixes 220: long-press hủy khi selection xuất hiện / dragstart', async () => {
        const env = createDesktop();
        const link = anchor('https://other.test/a');
        env.emit('pointerdown', makeEvent({ pointerType: 'mouse', button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] }));
        env.selection.isCollapsed = false;
        env.emit('selectionchange', makeEvent({}));
        await wait(90);
        assert.equal(env.opened.length, 0);
        const env2 = createDesktop();
        env2.emit('pointerdown', makeEvent({ pointerType: 'mouse', button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10, target: link, composedPath: () => [link, env2.body] }));
        env2.emit('dragstart', makeEvent({ target: link, composedPath: () => [link, env2.body] }));
        await wait(90);
        assert.equal(env2.opened.length, 0);
    });

    await runTest('desktop-fixes 37: findLink bỏ anchor ẩn, ưu tiên nav pagination, dùng textContent', () => {
        const env = createEnv(); env.load('content/gestures/desktop-pager.js');
        const { findLink } = env.sandbox.GestureExtension.gestures.desktopPager;
        const hidden = anchor('https://x.test/hidden', {}, { textContent: 'Next', visible: false });
        const plain = anchor('https://x.test/plain', {}, { textContent: 'Next' });
        const nav = new FakeElement('nav');
        const navLink = anchor('https://x.test/nav', {}, { textContent: 'Next' }); navLink.parent = nav;
        env.document.anchors = [hidden, plain, navLink];
        assert.equal(findLink(['next'], 'next'), 'https://x.test/nav', 'nav pagination preferred over earlier plain, hidden skipped');
        env.document.anchors = [hidden];
        assert.equal(findLink(['next']), null, 'hidden anchors skipped');
        env.document.anchors = [anchor('https://x.test/tc', {}, { textContent: 'Trang sau' })];
        assert.equal(findLink(['sau']), 'https://x.test/tc', 'textContent works when innerText empty');
    });

    await runTest('desktop-fixes 310: contextmenu fallback pointerType chỉ dùng ngay sau pointerdown đó', async () => {
        const env = createDesktop();
        const link = anchor('https://other.test/post');
        env.emit('pointerdown', makeEvent({ pointerType: 'touch', button: 0, clientX: 5, clientY: 5, target: env.body, composedPath: () => [env.body] }));
        env.emit('contextmenu', makeEvent({ button: 2, clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] }));
        assert.equal(env.opened.length, 0, 'recent touch fallback still bails');
        await wait(1100);
        env.emit('contextmenu', makeEvent({ button: 2, clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] }));
        assert.equal(env.opened.length, 1, 'keyboard Menu long after touch tap is not ignored');
    });

    await runTest('desktop-fixes 329: onConfigChange khi tắt dọn hết state, indicator và style; bật lại gắn style', async () => {
        const env = createDesktop();
        const link = anchor('https://other.test/a');
        env.emit('keydown', keyDown(env, 'ArrowRight'));
        assert.ok(env.document.getElementById('gesture-ext-pager-style'), 'style present while enabled');
        env.emit('pointerdown', makeEvent({ pointerType: 'mouse', button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10, target: link, composedPath: () => [link, env.body] }));
        env.cfg.enabled = false;
        env.controller.onConfigChange();
        await wait(90);
        assert.equal(env.opened.length, 0, 'long-press cancelled on disable');
        assert.deepEqual(env.goPageCalls, [], 'pending pager navigation cancelled on disable');
        assert.equal(env.document.getElementById('gesture-ext-pager-style'), null, 'style removed on disable');
        assert.equal(env.body.children.some((c) => c.id === 'gesture-ext-pager' && !c.removed), false, 'indicator removed on disable');
        env.cfg.enabled = true;
        env.controller.onConfigChange();
        assert.ok(env.document.getElementById('gesture-ext-pager-style'), 'style re-added on re-enable');
    });

    await runTest('desktop-fixes 18: getValidLink nhận SVG a (tagName a, href object) qua getAttribute', () => {
        const env = createEnv();
        env.sandbox.GestureExtension.shared = { touchCore: touchCore() };
        env.load('content/gestures/gesture-utils.js');
        const { getValidLink } = env.sandbox.GestureExtension.gestures.gestureUtils;
        const svgA = new FakeSVGAElement('a', { href: { baseVal: '/svg-post' } });
        svgA.tagName = 'a'; svgA.setAttribute('href', '/svg-post');
        const child = new FakeElement('path'); child.parent = svgA;
        const found = getValidLink({ composedPath: () => [child, svgA, env.body] });
        assert.equal(found, svgA);
        assert.equal(found.href, 'https://victim.test/svg-post');
    });

    await runTest('desktop-fixes 71: pager indicator aria-live polite và style tôn trọng prefers-reduced-motion', () => {
        const env = createDesktop();
        env.emit('keydown', keyDown(env, 'ArrowRight'));
        const indicator = env.body.children.find((c) => c.id === 'gesture-ext-pager');
        assert.ok(indicator, 'indicator created');
        assert.equal(indicator.getAttribute('aria-live'), 'polite');
        const style = env.document.getElementById('gesture-ext-pager-style');
        assert.ok(style && style.textContent.includes('prefers-reduced-motion'));
    });
};
