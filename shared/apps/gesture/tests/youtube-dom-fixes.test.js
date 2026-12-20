// Regression tests for review findings in the YouTube subtitle DOM layer:
// fullscreen overlay host (container + floating buttons, VIDEO fullscreen),
// drag teardown retention, corrupt pinned-position guard, keyboard container
// drag, storage-load race, destroy cleanup, and write/rAF coalescing.
// Harness idioms copied from youtube-subtitles.test.js.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

class FakeClassList {
    constructor() {
        this.set = new Set();
    }
    add(name) {
        this.set.add(name);
    }
    remove(name) {
        this.set.delete(name);
    }
    contains(name) {
        return this.set.has(name);
    }
    toggle(name, force) {
        const next = force === undefined ? !this.set.has(name) : !!force;
        if (next) this.set.add(name);
        else this.set.delete(name);
        return next;
    }
}

class FakeElement {
    constructor(tagName, id = '') {
        this.tagName = String(tagName).toUpperCase();
        this.id = id;
        this.children = [];
        this.parentNode = null;
        this.style = {};
        this.dataset = {};
        this.classList = new FakeClassList();
        this.textContent = '';
        this.listeners = {};
        this.attributes = {};
        this.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
        this.offsetWidth = 200;
        this.offsetHeight = 50;
    }
    get isConnected() {
        return !!this.parentNode;
    }
    appendChild(child) {
        if (child.parentNode) child.parentNode.children = child.parentNode.children.filter((node) => node !== child);
        child.parentNode = this;
        this.children.push(child);
        return child;
    }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter((node) => node !== this);
        this.parentNode = null;
    }
    querySelector(selector) {
        const className = /^\.([\w-]+)$/.exec(selector)?.[1];
        return className ? this.children.find((child) => child.classList.contains(className)) || null : null;
    }
    getBoundingClientRect() {
        return this.rect;
    }
    addEventListener(type, fn) {
        (this.listeners[type] = this.listeners[type] || []).push(fn);
    }
    removeEventListener(type, fn) {
        this.listeners[type] = (this.listeners[type] || []).filter((entry) => entry !== fn);
    }
    emit(type, event = {}) {
        (this.listeners[type] || []).forEach((fn) => fn({ type, ...event }));
    }
    append(...nodes) {
        nodes.forEach((node) => this.appendChild(node));
    }
    setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === 'tabindex') this.tabIndex = Number(value);
    }
    getAttribute(name) {
        return name in this.attributes ? this.attributes[name] : null;
    }
    closest() {
        return null;
    }
    set innerHTML(markup) {
        this.children = [];
        for (const className of [...String(markup).matchAll(/class="([\w-]+)"/g)].map((match) => match[1])) {
            const child = new FakeElement('div');
            child.classList.add(className);
            this.appendChild(child);
        }
    }
}

const deferred = () => {
    let resolve;
    const promise = new Promise((res) => {
        resolve = res;
    });
    return { promise, resolve };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const createDocument = () => {
    const listeners = {};
    const documentElement = new FakeElement('html');
    documentElement.parentNode = { children: [] };
    documentElement.style = {
        props: {},
        writes: 0,
        setProperty(name, value) {
            this.writes += 1;
            this.props[name] = value;
        },
        removeProperty(name) {
            delete this.props[name];
        }
    };
    const body = documentElement.appendChild(new FakeElement('body'));
    const head = documentElement.appendChild(new FakeElement('head'));
    const byId = () => {
        const out = [];
        const walk = (node) => node.children.forEach((child) => (out.push(child), walk(child)));
        walk(documentElement);
        return out;
    };
    return {
        documentElement,
        body,
        head,
        fullscreenElement: null,
        listeners,
        createElement: (tag) => new FakeElement(tag),
        getElementById: (id) => byId().find((node) => node.id === id) || null,
        querySelector(selector) {
            const ids = [...String(selector).matchAll(/#([\w-]+)/g)].map((match) => match[1]);
            return byId().find((node) => ids.includes(node.id)) || null;
        },
        addEventListener(type, fn) {
            (listeners[type] = listeners[type] || []).push(fn);
        },
        removeEventListener(type, fn) {
            listeners[type] = (listeners[type] || []).filter((entry) => entry !== fn);
        },
        emit(type) {
            (listeners[type] || []).forEach((fn) => fn({ type }));
        }
    };
};

const SETTINGS = {
    enabled: true,
    targetLang: 'vi',
    showOriginal: true,
    fontSize: 16,
    translatedFontSize: 16,
    originalColor: '#ffffff',
    translatedColor: '#0e8cef',
    containerPosition: { x: '5%', y: '70px' },
    containerAlignment: 'left',
    containerPinned: false
};

const createHarness = () => {
    const document = createDocument();
    const storageLoads = [];
    const bindCalls = [];
    const rafQueue = [];
    const clampFixedPosition = ({ left = 0, top = 0, width = 0, height = 0, margin = 12 }) => ({
        left: Math.min(Math.max(Number(left) || 0, margin), Math.max(margin, 1280 - width - margin)),
        top: Math.min(Math.max(Number(top) || 0, margin), Math.max(margin, 800 - height - margin))
    });
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        Date,
        URL,
        document,
        HTMLElement: FakeElement,
        innerWidth: 1280,
        innerHeight: 800,
        location: { hostname: 'www.youtube.com', href: 'https://www.youtube.com/watch?v=vid' },
        getSelection: () => ({ toString: () => '' }),
        requestAnimationFrame: (cb) => {
            rafQueue.push(cb);
            return rafQueue.length;
        },
        cancelAnimationFrame: (id) => {
            rafQueue.splice(id - 1, 1);
        },
        GestureExtension: {
            features: {},
            shared: {
                domUtils: { queryDeep: () => null, queryAllDeep: () => [] },
                floatingCore: {
                    icons: { translate: '', translateActive: '' },
                    ensureSharedActionButtonStyles() {},
                    stopFloatingEvent(event) {
                        event?.stopPropagation?.();
                    },
                    clampFixedPosition,
                    createPositionStorage: (key) => {
                        const pending = deferred();
                        const entry = { key, pending, saves: [] };
                        storageLoads.push(entry);
                        return {
                            load: () => pending.promise,
                            save(left, top) {
                                entry.saves.push([left, top]);
                            }
                        };
                    },
                    createActionButton: ({ id, parent }) => {
                        const element = new FakeElement('button', id);
                        element.type = 'button';
                        if (parent) parent.appendChild(element);
                        return {
                            element,
                            setPosition(left, top) {
                                element.style.left = `${left}px`;
                                element.style.top = `${top}px`;
                            }
                        };
                    },
                    bindDragBehavior: (options) => {
                        const call = { options, unbindCalls: 0 };
                        bindCalls.push(call);
                        return () => {
                            call.unbindCalls += 1;
                        };
                    }
                }
            }
        }
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    sandbox.top = sandbox;
    vm.createContext(sandbox);
    const load = (file) => {
        const files =
            file === 'content/youtube-subtitles/dom.js'
                ? [
                      'content/youtube-subtitles/dom-positioning.js',
                      'content/youtube-subtitles/dom-controls.js',
                      'content/youtube-subtitles/dom.js',
                      'content/youtube-subtitles/dom-drag.js'
                  ]
                : [file];
        const code = files.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
        vm.runInContext(code, sandbox, { filename: file });
    };
    load('content/youtube-subtitles/constants.js');
    load('content/youtube-subtitles/dom.js');
    const player = document.body.appendChild(new FakeElement('div', 'movie_player'));
    player.rect = { left: 100, top: 50, right: 1100, bottom: 610, width: 1000, height: 560 };
    return {
        sandbox,
        document,
        load,
        ns: sandbox.GestureExtension.youtubeSubtitles,
        player,
        storageLoads,
        bindCalls,
        flushRaf() {
            const queued = rafQueue.splice(0);
            queued.forEach((cb) => cb());
        }
    };
};

const mountBoth = (h) => h.ns.dom.mountControlButtons({ onToggleTranslate() {}, onToggleTts() {} });

module.exports = async ({ runTest, assert }) => {
    await runTest('youtube-dom-fixes: floating buttons follow the fullscreen host with the container', () => {
        const h = createHarness();
        const unbind = h.ns.dom.bindOverlayHost(() => SETTINGS);
        const container = h.ns.dom.ensureSubtitleContainer();
        mountBoth(h);
        const toggle = h.document.getElementById('gesture-youtube-subtitles-toggle');
        const tts = h.document.getElementById('gesture-youtube-subtitles-tts-toggle');
        assert.ok(toggle && tts, 'both floating buttons mounted');

        h.document.fullscreenElement = h.player;
        h.document.emit('fullscreenchange');
        assert.equal(container.parentNode, h.player);
        assert.equal(toggle.parentNode, h.player, 'translate button moved into the fullscreen element');
        assert.equal(tts.parentNode, h.player, 'TTS button moved into the fullscreen element');

        h.document.fullscreenElement = null;
        h.document.emit('fullscreenchange');
        assert.equal(container.parentNode, h.document.body);
        assert.equal(tts.parentNode, h.document.body, 'buttons move back out of fullscreen');
        assert.notEqual(toggle.parentNode, h.player);
        unbind();
    });

    await runTest('youtube-dom-fixes: VIDEO fullscreen appends to the element and does not hide native captions', () => {
        const h = createHarness();
        const unbind = h.ns.dom.bindOverlayHost(() => SETTINGS);
        const container = h.ns.dom.ensureSubtitleContainer();
        const video = h.document.body.appendChild(new FakeElement('video'));

        h.document.fullscreenElement = video;
        h.document.emit('fullscreenchange');
        assert.equal(container.parentNode, video, 'container appended to the fullscreen element itself');
        h.ns.dom.setPlayerTranslating(true);
        assert.equal(
            h.document.documentElement.classList.contains('ext-yt-translating'),
            false,
            'native captions stay visible when the overlay host cannot render (VIDEO fullscreen)'
        );

        h.document.fullscreenElement = null;
        h.document.emit('fullscreenchange');
        assert.equal(container.parentNode, h.document.body);
        h.ns.dom.setPlayerTranslating(true);
        assert.equal(h.document.documentElement.classList.contains('ext-yt-translating'), true, 'hiding resumes after fullscreen');
        unbind();
    });

    await runTest('youtube-dom-fixes: removeTranslateButtons unbinds retained drag and pointerdown listeners', () => {
        const h = createHarness();
        mountBoth(h);
        const toggle = h.document.getElementById('gesture-youtube-subtitles-toggle');
        const tts = h.document.getElementById('gesture-youtube-subtitles-tts-toggle');
        assert.ok(h.bindCalls.length >= 2, 'drag behaviour bound for both buttons');
        assert.ok((toggle.listeners.pointerdown || []).length >= 1, 'pointerdown guard registered');

        h.ns.dom.removeTranslateButtons();
        assert.equal(toggle.parentNode, null);
        assert.equal(tts.parentNode, null);
        h.bindCalls.forEach((call) => assert.equal(call.unbindCalls, 1, 'returned unbind called exactly once'));
        assert.equal((toggle.listeners.pointerdown || []).length, 0, 'pointerdown listener removed');

        h.ns.dom.removeTranslateButtons();
        h.bindCalls.forEach((call) => assert.equal(call.unbindCalls, 1, 'second removal is idempotent, no double unbind'));
    });

    await runTest('youtube-dom-fixes: removeSubtitleContainer unbinds the retained container drag', () => {
        const h = createHarness();
        const container = h.ns.dom.ensureSubtitleContainer();
        container.rect = { left: 100, top: 100, right: 300, bottom: 150, width: 200, height: 50 };
        h.ns.dom.makeContainerDraggable(container, async () => {});
        const dragCall = h.bindCalls[h.bindCalls.length - 1];
        assert.equal(dragCall.options.target, container);

        h.ns.dom.removeSubtitleContainer();
        assert.equal(container.parentNode, null);
        assert.equal(dragCall.unbindCalls, 1, 'container drag unbind retained and called');
        assert.equal((container.listeners.keydown || []).length, 0, 'keyboard listener removed with the container');
    });

    await runTest('youtube-dom-fixes: positionPinned survives partial/corrupt containerPosition', () => {
        const h = createHarness();
        const container = h.ns.dom.ensureSubtitleContainer();
        const base = { containerPinned: true, containerAlignment: 'left' };

        h.ns.dom.repositionContainer({ ...base, containerPosition: undefined });
        assert.ok(container.style.left, 'missing position falls back to a sane left');
        h.ns.dom.repositionContainer({ ...base, containerPosition: { x: '40px' } });
        assert.equal(container.style.bottom, '10%', 'missing y falls back instead of throwing on includes');
        h.ns.dom.repositionContainer({ ...base, containerPosition: null });
        h.ns.dom.repositionContainer({ containerPinned: true, containerAlignment: 'right', containerPosition: { x: 44, y: 123 } });
        assert.equal(container.style.right, '44', 'numeric x coerced to string');
        assert.equal(container.style.top, '123', 'numeric y coerced to string');
        h.ns.dom.repositionContainer({ containerPinned: true, containerPosition: {} });
        assert.ok(container.style.left === '50%' || container.style.left, 'empty position does not throw');
    });

    await runTest('youtube-dom-fixes: keyboard arrows move the container and persist like a drag end', async () => {
        const h = createHarness();
        const container = h.ns.dom.ensureSubtitleContainer();
        container.offsetWidth = 200;
        container.offsetHeight = 50;
        container.rect = { left: 100, top: 100, right: 300, bottom: 150, width: 200, height: 50 };
        const persisted = [];
        h.ns.dom.makeContainerDraggable(container, async (partial) => {
            persisted.push(partial);
        });
        assert.equal(container.tabIndex, 0, 'container is focusable');
        assert.equal(container.attributes.tabindex, '0');

        container.emit('keydown', { key: 'ArrowRight', preventDefault() {} });
        assert.equal(container.style.left, '110px', 'ArrowRight moves +10px');
        container.emit('keydown', { key: 'ArrowDown', preventDefault() {} });
        assert.equal(container.style.top, '110px');
        const lastPersist = persisted[persisted.length - 1];
        assert.equal(lastPersist.containerPosition.x, '110px');
        assert.equal(lastPersist.containerPosition.y, '110px');
        assert.equal(lastPersist.containerAlignment, 'left');
        assert.equal(lastPersist.containerPinned, true);

        container.emit('keydown', { key: 'a', preventDefault() {} });
        assert.equal(persisted.length, 2, 'non-arrow keys do not persist');
    });

    await runTest('youtube-dom-fixes: late storage.load does not clobber a user drag or a removed button', async () => {
        const h = createHarness();
        mountBoth(h);
        const toggle = h.document.getElementById('gesture-youtube-subtitles-toggle');
        const toggleCall = h.bindCalls.find((call) => call.options.target === toggle);
        toggleCall.options.onMove({ event: {}, deltaX: 50, deltaY: 20, origin: { left: 0, top: 0 } });
        assert.equal(toggle.style.left, '50px');

        h.storageLoads.forEach((entry) => entry.pending.resolve({ left: 999, top: 999 }));
        await flush();
        assert.equal(toggle.style.left, '50px', 'stored position arriving after a drag is ignored');

        const h2 = createHarness();
        mountBoth(h2);
        const removed = h2.document.getElementById('gesture-youtube-subtitles-toggle');
        h2.ns.dom.removeTranslateButtons();
        h2.storageLoads.forEach((entry) => entry.pending.resolve({ left: 999, top: 999 }));
        await flush();
        assert.notEqual(removed.style.left, '999px', 'stored position arriving after removal is ignored');
        assert.notEqual(removed.style.left, '1222px', 'clamped stored position is not applied to a detached button');
    });

    await runTest('youtube-dom-fixes: index destroy removes container, translating classes and injected style', () => {
        const h = createHarness();
        h.ns.createController = () => ({
            settings: () => SETTINGS,
            startTranslationMode() {},
            toggleTranslationMode() {},
            toggleTts() {},
            destroy() {}
        });
        h.load('content/youtube-subtitles/index.js');
        const feature = h.sandbox.GestureExtension.features.youtubeSubtitles;
        const handle = feature.init({ getConfig: () => ({}), storage: {} });
        const container = h.ns.dom.ensureSubtitleContainer();
        h.ns.dom.ensureStyles();
        h.ns.dom.setPlayerTranslating(true);
        assert.ok(h.document.getElementById('gesture-youtube-subtitles-style'), 'style injected before destroy');

        handle.destroy();
        assert.equal(h.document.getElementById('yt-bilingual-subtitles'), null, 'container removed');
        assert.equal(h.document.getElementById('gesture-youtube-subtitles-style'), null, 'injected style removed');
        assert.equal(h.document.getElementById('gesture-youtube-subtitles-toggle'), null, 'buttons removed');
        assert.equal(h.document.documentElement.classList.contains('ext-yt-translating'), false, 'translating classes cleared');
        assert.equal(container.parentNode, null);
        handle.destroy();
        assert.equal(h.document.getElementById('yt-bilingual-subtitles'), null, 'destroy is idempotent');
    });

    await runTest('youtube-dom-fixes: unchanged reposition writes no styles; drag moves are rAF-coalesced', () => {
        const h = createHarness();
        const container = h.ns.dom.ensureSubtitleContainer();
        let writes = 0;
        const target = {};
        container.style = new Proxy(target, {
            set(obj, prop, value) {
                writes += 1;
                obj[prop] = value;
                return true;
            }
        });
        const pinned = { ...SETTINGS, containerPinned: true, containerPosition: { x: '40px', y: '300px' } };
        h.ns.dom.repositionContainer(pinned);
        const afterFirst = writes;
        assert.ok(afterFirst > 0, 'first reposition writes styles');
        h.ns.dom.repositionContainer(pinned);
        h.ns.dom.repositionContainer(pinned);
        assert.equal(writes, afterFirst, 'unchanged values cause no further style writes');

        const h2 = createHarness();
        const box = h2.ns.dom.ensureSubtitleContainer();
        box.offsetWidth = 200;
        box.offsetHeight = 50;
        box.rect = { left: 100, top: 100, right: 300, bottom: 150, width: 200, height: 50 };
        const persisted = [];
        h2.ns.dom.makeContainerDraggable(box, async (partial) => persisted.push(partial));
        const drag = h2.bindCalls[h2.bindCalls.length - 1].options;
        const moveEvent = { preventDefault() {} };
        drag.onMove({ event: moveEvent, deltaX: 10, deltaY: 0, origin: { left: 100, top: 100 } });
        drag.onMove({ event: moveEvent, deltaX: 40, deltaY: 5, origin: { left: 100, top: 100 } });
        assert.notEqual(box.style.left, '140px', 'pointermove writes are deferred to the animation frame');
        h2.flushRaf();
        assert.equal(box.style.left, '140px', 'only the latest move is applied');
        drag.onDragEnd();
        assert.equal(persisted[0].containerPosition.x, '140px');
        assert.equal(persisted[0].containerPosition.y, '105px');
    });
};
