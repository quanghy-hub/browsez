// Test cho layout 2 cột của forum (content/forum/layout.js) và controller của nó (content/forum/controller.js).
// Mỗi test nạp file thật vào một VM sandbox với DOM giả tối thiểu, không cần trình duyệt.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const POST_SELECTOR = 'article.message--post, article.message';

// Chỉ hỗ trợ "tag" và ".class" ghép lại; thuộc tính hay tổ hợp khác coi như không khớp.
const matchesCompound = (element, compound) => {
    const match = /^([a-z][a-z0-9]*)?((?:\.[\w-]+)*)$/i.exec(compound);
    if (!match) return false;
    const [, tag, classes] = match;
    if (tag && element.tagName !== tag.toUpperCase()) return false;
    return classes
        .split('.')
        .filter(Boolean)
        .every((name) => element.classList.contains(name));
};

class FakeClassList {
    constructor() {
        this.set = new Set();
    }
    add(...names) {
        names.forEach((name) => this.set.add(name));
    }
    remove(...names) {
        names.forEach((name) => this.set.delete(name));
    }
    contains(name) {
        return this.set.has(name);
    }
    toggle(name, force) {
        const on = force ?? !this.set.has(name);
        if (on) this.set.add(name);
        else this.set.delete(name);
        return on;
    }
}

class FakeStyle {
    constructor() {
        this.props = new Map();
    }
    setProperty(name, value) {
        this.props.set(name, value);
    }
    getPropertyValue(name) {
        return this.props.get(name) || '';
    }
    removeProperty(name) {
        this.props.delete(name);
    }
}

// Phần tử giả. reloads đếm số lần node bị gỡ rồi chèn lại bằng appendChild/insertBefore (iframe bên trong sẽ tải lại).
// moveBefore giữ nguyên trạng thái nên không tính.
class FakeElement {
    constructor(doc, tagName) {
        this.doc = doc;
        this.tagName = tagName.toUpperCase();
        this.parentNode = null;
        this.children = [];
        this.classList = new FakeClassList();
        this.style = new FakeStyle();
        this.dataset = {};
        this.attributes = {};
        this.fixedHeight = undefined;
        this.reloads = 0;
        if (doc.moveBeforeMode === 'missing') this.moveBefore = undefined;
    }

    set className(value) {
        this.classList.set = new Set(value.split(' ').filter(Boolean));
    }

    get isConnected() {
        let node = this;
        while (node.parentNode) node = node.parentNode;
        return node === this.doc.root;
    }

    get parentElement() {
        return this.parentNode;
    }

    // Chiều cao đặt tay nếu có, không thì bằng tổng chiều cao con (giống cột thật).
    get offsetHeight() {
        if (this.fixedHeight !== undefined) return this.fixedHeight;
        return this.children.reduce((sum, child) => sum + child.offsetHeight, 0);
    }

    set offsetHeight(value) {
        this.fixedHeight = value;
    }

    getAttribute(name) {
        return this.attributes[name] ?? null;
    }

    getBoundingClientRect() {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }

    matches(selector) {
        return selector.split(',').some((part) => matchesCompound(this, part.trim()));
    }

    querySelectorAll(selector) {
        const parts = selector.split(',').map((part) => part.trim());
        const found = [];
        const visit = (node) => {
            node.children.forEach((child) => {
                const hit = parts.some((part) => {
                    if (part.startsWith(':scope > ')) {
                        return child.parentNode === this && matchesCompound(child, part.slice(':scope > '.length));
                    }
                    return matchesCompound(child, part);
                });
                if (hit) found.push(child);
                visit(child);
            });
        };
        visit(this);
        return found;
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
    }

    insertNode(node, reference, keepState) {
        if (node.parentNode) {
            if (!keepState) node.reloads += 1;
            node.parentNode.removeChild(node);
        }
        const index = reference ? this.children.indexOf(reference) : -1;
        if (index < 0) this.children.push(node);
        else this.children.splice(index, 0, node);
        node.parentNode = this;
        return node;
    }

    appendChild(node) {
        return this.insertNode(node, null, false);
    }

    insertBefore(node, reference) {
        return this.insertNode(node, reference, false);
    }

    append(...nodes) {
        nodes.forEach((node) => this.insertNode(node, null, false));
    }

    moveBefore(node, reference) {
        this.doc.moveBeforeCalls.push(node);
        if (this.doc.moveBeforeMode === 'throws') throw new Error('HierarchyRequestError');
        this.insertNode(node, reference, true);
    }

    removeChild(node) {
        this.children.splice(this.children.indexOf(node), 1);
        node.parentNode = null;
        return node;
    }

    remove() {
        this.parentNode?.removeChild(this);
    }
}

// DOM giả: html > (head, body). moveBeforeMode: 'yes' có moveBefore, 'missing' không có, 'throws' có nhưng luôn ném lỗi.
const createDocument = ({ moveBefore = 'yes' } = {}) => {
    const doc = { moveBeforeMode: moveBefore, moveBeforeCalls: [], readyState: 'complete' };
    doc.root = new FakeElement(doc, '#document');
    doc.createElement = (tagName) => new FakeElement(doc, tagName);
    doc.querySelector = (selector) => doc.root.querySelector(selector);
    doc.querySelectorAll = (selector) => doc.root.querySelectorAll(selector);
    doc.documentElement = doc.createElement('html');
    doc.head = doc.createElement('head');
    doc.body = doc.createElement('body');
    doc.documentElement.appendChild(doc.head);
    doc.documentElement.appendChild(doc.body);
    doc.root.appendChild(doc.documentElement);
    return doc;
};

const makePost = (doc, id, height) => {
    const post = doc.createElement('article');
    post.classList.add('message', 'message--post');
    post.dataset.id = id;
    post.offsetHeight = height;
    return post;
};

// Khung bài giống XenForo: một container chứa các bài có chiều cao cho trước, id lần lượt là p0, p1, ...
const buildThread = (doc, heights) => {
    const container = doc.createElement('div');
    container.classList.add('block-body', 'js-replyNewMessageContainer');
    const posts = heights.map((height, index) => makePost(doc, `p${index}`, height));
    posts.forEach((post) => container.appendChild(post));
    doc.body.appendChild(container);
    return { container, posts };
};

const setHeights = (posts, heights) => {
    posts.forEach((post, index) => {
        post.offsetHeight = heights[index];
    });
};

// Mảng được tạo trong sandbox khác realm nên luôn đổi sang mảng thường trước khi so sánh.
const ids = (element) => [...element.children].map((child) => child.dataset.id);
const columnIds = (instance) => [...instance.columns].map(ids);
const columnsOnPage = (doc) => [...doc.querySelectorAll('.fs-column')].map(ids);

// Nạp các file thật vào cùng một sandbox. window chính là sandbox; timer và listener được giả lập để test tự điều khiển.
const loadForum = (doc, files, extra = {}) => {
    const ext = { features: {}, ...extra };
    const observers = [];
    const listeners = {};
    const timers = new Map();
    let timerId = 0;
    const sandbox = {
        GestureExtension: ext,
        document: doc,
        Element: FakeElement,
        location: { host: 'example.com' },
        innerWidth: 1600,
        innerHeight: 900,
        requestAnimationFrame: () => 0,
        MutationObserver: class {
            constructor(callback) {
                this.callback = callback;
                observers.push(this);
            }
            observe() {}
            disconnect() {}
        },
        setTimeout: (callback) => {
            timerId += 1;
            timers.set(timerId, callback);
            return timerId;
        },
        clearTimeout: (id) => {
            timers.delete(id);
        },
        addEventListener: (type, listener) => {
            listeners[type] = [...(listeners[type] || []), listener];
        },
        removeEventListener: (type, listener) => {
            listeners[type] = (listeners[type] || []).filter((item) => item !== listener);
        }
    };
    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);
    files.forEach((file) => {
        vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
    });

    return {
        ext,
        doc,
        observers,
        forumLayout: ext.features.forumLayout,
        fire: (type) => (listeners[type] || []).forEach((listener) => listener()),
        flushTimers: () => {
            while (timers.size) {
                const [id, callback] = timers.entries().next().value;
                timers.delete(id);
                callback();
            }
        }
    };
};

// Controller cần thêm stub cho các module ngoài forum. debounce được đổi thành gọi ngay để test không phải chờ timer.
const loadController = (doc) => {
    doc.documentElement.dataset.template = 'xenforo';
    return loadForum(doc, ['content/forum/layout.js', 'content/forum/controller.js'], {
        shared: {
            runtime: { debounce: (fn) => fn },
            config: {
                getForumConfig: () => ({ enabled: true, minWidth: 1000, gap: 16, initDelay: 0, fadeTime: 0, wide: false })
            }
        },
        forumCache: { write() {} },
        forumEarlyStyle: { remove() {} },
        features: { forumStyles: { css: '' } }
    });
};

module.exports = async ({ runTest, assert }) => {
    await runTest('forum layout: createMasonry giữ thứ tự bài trong mỗi cột', async () => {
        const doc = createDocument();
        // Chiều cao lệch làm thuật toán tham lam xen kẽ bài giữa hai cột, nhưng thứ tự gốc trong cột vẫn phải giữ.
        const { container } = buildThread(doc, [500, 100, 100, 100, 500]);
        const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);

        const instance = forumLayout.createMasonry(container, POST_SELECTOR);

        assert.deepEqual(columnIds(instance), [['p0'], ['p1', 'p2', 'p3', 'p4']]);
    });

    await runTest('forum layout: absorbNewItems xếp bài mới vào cột ngắn hơn và nhận vào items', async () => {
        const doc = createDocument();
        const { container } = buildThread(doc, [300, 100]);
        const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);
        const instance = forumLayout.createMasonry(container, POST_SELECTOR);

        // XenForo chèn bài trả lời nhanh vào container đang bị ẩn.
        container.appendChild(makePost(doc, 'p2', 50));

        assert.equal(instance.absorbNewItems(), 1);
        assert.deepEqual(columnIds(instance), [['p0'], ['p1', 'p2']]);
        assert.equal(instance.items.length, 3);
        assert.equal(instance.absorbNewItems(), 0);
    });

    await runTest('forum layout: moveBefore giữ iframe, không tải lại bài khi dời cột', async () => {
        const doc = createDocument({ moveBefore: 'yes' });
        const { container, posts } = buildThread(doc, [100, 100, 100, 100]);
        const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);

        forumLayout.createMasonry(container, POST_SELECTOR);

        posts.forEach((post) => assert.equal(post.reloads, 0));
        assert.ok(doc.moveBeforeCalls.length >= posts.length);
    });

    await runTest('forum layout: thiếu hoặc lỗi moveBefore thì rơi về appendChild', async () => {
        for (const mode of ['missing', 'throws']) {
            const doc = createDocument({ moveBefore: mode });
            const { container, posts } = buildThread(doc, [100, 100, 100]);
            const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);

            const instance = forumLayout.createMasonry(container, POST_SELECTOR);

            assert.deepEqual(columnIds(instance), [['p0', 'p2'], ['p1']], mode);
            posts.forEach((post) => assert.ok(post.reloads > 0, mode));
            if (mode === 'throws') assert.ok(doc.moveBeforeCalls.length > 0, mode);
        }
    });

    await runTest('forum layout: destroyMasonry không trả lại bài page đã xóa khỏi cột', async () => {
        const doc = createDocument();
        const { container, posts } = buildThread(doc, [100, 100, 100]);
        const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);
        const instance = forumLayout.createMasonry(container, POST_SELECTOR);

        posts[1].remove();
        forumLayout.destroyMasonry(instance);

        assert.deepEqual(ids(container), ['p0', 'p2']);
        assert.equal(posts[1].parentNode, null);
        assert.equal(container.classList.contains('fs-original-hidden'), false);
        assert.equal(doc.querySelector('.fs-wrapper'), null);
    });

    await runTest('forum layout: destroyMasonry trả bài đúng thứ tự gốc, node không phải bài không bị xáo lên đầu', async () => {
        const doc = createDocument();
        // Xen kẽ dòng quảng cáo giữa các chủ đề: append tuần tự từng bài khi dọn sẽ đẩy quảng cáo lên đầu container.
        const container = doc.createElement('div');
        container.classList.add('structItemContainer-group', 'js-threadList');
        const specs = [
            ['t0', false],
            ['ad0', true],
            ['t1', false],
            ['ad1', true],
            ['t2', false]
        ];
        specs.forEach(([id, ad]) => {
            const item = doc.createElement('div');
            item.classList.add('structItem', 'structItem--thread');
            if (ad) item.classList.add('samUnitWrapper');
            item.dataset.id = id;
            item.offsetHeight = 60;
            container.appendChild(item);
        });
        doc.body.appendChild(container);
        const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);

        const instance = forumLayout.createMasonry(container, '.structItem--thread, .structItem');
        const lateAd = doc.createElement('div');
        lateAd.classList.add('structItem', 'structItem--thread', 'samUnitWrapper');
        lateAd.dataset.id = 'late-ad';
        lateAd.offsetHeight = 60;
        container.appendChild(lateAd);
        forumLayout.destroyMasonry(instance);

        assert.deepEqual(ids(container), ['t0', 'ad0', 't1', 'ad1', 't2', 'late-ad'], 'thứ tự gốc giữ nguyên, node chèn thêm sau ở cuối');
    });

    await runTest('forum layout: bài page đã xóa bị quên khỏi items khi absorb/rebalance', async () => {
        const doc = createDocument();
        const { container, posts } = buildThread(doc, [100, 100, 100]);
        const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);
        const instance = forumLayout.createMasonry(container, POST_SELECTOR);

        posts[1].remove();
        instance.rebalance();

        assert.equal(instance.items.length, 2, 'bài đã gỡ không còn trong danh sách theo dõi');
        assert.equal(instance.absorbNewItems(), 0);
        assert.equal(instance.items.length, 2, 'absorb cũng không giữ bài chết');
    });

    await runTest('forum layout: rebalance sửa cột lệch và giữ thứ tự bài trong mỗi cột', async () => {
        const doc = createDocument();
        const { container, posts } = buildThread(doc, [100, 100, 100, 100, 100]);
        const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);
        const instance = forumLayout.createMasonry(container, POST_SELECTOR);
        assert.deepEqual(columnIds(instance), [
            ['p0', 'p2', 'p4'],
            ['p1', 'p3']
        ]);

        // Ảnh tải xong làm bài đổi chiều cao, hai cột lệch nhau.
        setHeights(posts, [500, 100, 100, 100, 500]);
        instance.rebalance();

        assert.deepEqual(columnIds(instance), [['p0'], ['p1', 'p2', 'p3', 'p4']]);
    });

    await runTest('forum layout: rebalance khi đã cân bằng không dời bài nào', async () => {
        const doc = createDocument();
        const { container } = buildThread(doc, [100, 100, 100, 100]);
        const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);
        const instance = forumLayout.createMasonry(container, POST_SELECTOR);
        const movesBefore = doc.moveBeforeCalls.length;

        instance.rebalance();

        assert.equal(doc.moveBeforeCalls.length, movesBefore);
        assert.deepEqual(columnIds(instance), [
            ['p0', 'p2'],
            ['p1', 'p3']
        ]);
    });

    // Danh sách chủ đề của voz: ngoài chủ đề thật còn có dòng quảng cáo cùng class .structItem--thread.
    const THREAD_SELECTOR = '.structItem--thread, .structItem';
    const makeThread = (doc, id, { ad = '' } = {}) => {
        const item = doc.createElement('div');
        item.classList.add('structItem', 'structItem--thread');
        item.dataset.id = id;
        item.offsetHeight = 60;
        if (ad === 'wrapper') item.classList.add('samUnitWrapper');
        if (ad === 'slot' || ad === 'pubpower') {
            const slot = doc.createElement('div');
            slot.classList.add(ad === 'slot' ? 'voz-adSlot' : 'adsbypubpower');
            item.appendChild(slot);
        }
        return item;
    };
    const buildThreadList = (doc, specs) => {
        const container = doc.createElement('div');
        container.classList.add('structItemContainer-group', 'js-threadList');
        const items = specs.map(([id, ad]) => makeThread(doc, id, { ad }));
        items.forEach((item) => container.appendChild(item));
        doc.body.appendChild(container);
        return { container, items };
    };

    await runTest('forum layout: dòng quảng cáo trong danh sách chủ đề không bị dựng vào cột, ở lại container gốc', async () => {
        const doc = createDocument();
        const { container } = buildThreadList(doc, [
            ['t0', ''],
            ['ad-wrapper', 'wrapper'],
            ['t1', ''],
            ['ad-slot', 'slot'],
            ['t2', ''],
            ['ad-pubpower', 'pubpower'],
            ['t3', '']
        ]);
        const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);

        const instance = forumLayout.createMasonry(container, THREAD_SELECTOR);

        assert.deepEqual(columnIds(instance), [
            ['t0', 't2'],
            ['t1', 't3']
        ]);
        assert.deepEqual(ids(container), ['ad-wrapper', 'ad-slot', 'ad-pubpower'], 'quảng cáo ở lại trong container đang ẩn');
        assert.equal(instance.items.length, 4);
    });

    await runTest('forum layout: khung bọc không có thuộc tính style (bộ chặn quảng cáo hay ẩn div[style]:has(...))', async () => {
        const doc = createDocument();
        const { container } = buildThreadList(doc, [
            ['t0', ''],
            ['t1', ''],
            ['t2', '']
        ]);
        const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);

        const instance = forumLayout.createMasonry(container, THREAD_SELECTOR);

        assert.equal(instance.wrapper.style.props.size, 0, 'không đặt biến CSS nào lên khung bọc');
        assert.equal(instance.columns[0].style.props.size, 0);
    });

    await runTest('forum layout: chỉ có quảng cáo và một chủ đề thì không dựng cột (cần ít nhất hai chủ đề thật)', async () => {
        const doc = createDocument();
        const { container } = buildThreadList(doc, [
            ['t0', ''],
            ['ad', 'wrapper'],
            ['ad2', 'slot']
        ]);
        const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);

        assert.equal(forumLayout.createMasonry(container, THREAD_SELECTOR), null);
        assert.equal(doc.querySelector('.fs-wrapper'), null);
        assert.equal(container.classList.contains('fs-original-hidden'), false);
    });

    await runTest('forum layout: dòng quảng cáo XenForo chèn thêm sau đó cũng không bị hút vào cột', async () => {
        const doc = createDocument();
        const { container } = buildThreadList(doc, [
            ['t0', ''],
            ['t1', '']
        ]);
        const { forumLayout } = loadForum(doc, ['content/forum/layout.js']);
        const instance = forumLayout.createMasonry(container, THREAD_SELECTOR);

        container.appendChild(makeThread(doc, 'late-ad', { ad: 'pubpower' }));
        container.appendChild(makeThread(doc, 't2'));

        assert.equal(instance.absorbNewItems(), 1);
        assert.deepEqual(columnsOnPage(doc).flat().sort(), ['t0', 't1', 't2']);
        assert.deepEqual(ids(container), ['late-ad']);
    });

    await runTest('forum controller: khoảng cách cột là biến --fs-gap trên <html>, gỡ đi khi tắt layout', async () => {
        const doc = createDocument();
        buildThread(doc, [100, 100, 100, 100]);
        const ctl = loadController(doc);
        const controller = ctl.ext.forum.createController({ getConfig: () => ({}) });
        ctl.flushTimers();

        assert.equal(doc.documentElement.style.getPropertyValue('--fs-gap'), '16px');
        assert.equal(doc.querySelector('.fs-wrapper').style.getPropertyValue('--fs-gap'), '');

        controller.destroy();
        assert.equal(doc.documentElement.style.getPropertyValue('--fs-gap'), '');
    });

    await runTest('forum controller: không có container nào thì không bám fs-active/fs-wide lên trang', async () => {
        const doc = createDocument();
        const ctl = loadController(doc);
        ctl.ext.forum.createController({ getConfig: () => ({}) });
        ctl.flushTimers();

        assert.equal(doc.querySelector('.fs-wrapper'), null);
        assert.equal(doc.documentElement.classList.contains('fs-active'), false, 'fs-active ẩn sidebar và ép trang tràn ngang, không được bật khi chưa dựng cột nào');
        assert.equal(doc.documentElement.classList.contains('fs-wide'), false);
        assert.equal(doc.documentElement.style.getPropertyValue('--fs-gap'), '');
    });

    await runTest(
        'forum styles: .p-body-content về block khi layout bật (ô table-cell phình theo nội dung làm trang tràn ngang)',
        async () => {
            const doc = createDocument();
            const { ext } = loadForum(doc, ['content/forum/styles.js']);
            const { css } = ext.features.forumStyles;

            // .p-body-main đã bị ép block; .p-body-content mà vẫn là table-cell thì nằm trong bảng ẩn danh co theo nội dung (xamvn.com: 5289px).
            assert.match(css, /html\.fs-active \.p-body-main[^{]*\{display:block!important\}/);
            assert.match(css, /html\.fs-active \.p-body-content\{display:block!important;/);
        }
    );

    await runTest('forum controller: bài mới chèn vào container đang ẩn được xếp qua MutationObserver', async () => {
        const doc = createDocument();
        const { container } = buildThread(doc, [300, 100]);
        const ctl = loadController(doc);
        ctl.ext.forum.createController({ getConfig: () => ({}) });
        ctl.flushTimers();

        // XenForo chèn bài vào container đang bị ẩn rồi báo cho observer. target không quan trọng, chỉ xét node thêm vào.
        const fresh = makePost(doc, 'new', 50);
        container.appendChild(fresh);
        ctl.observers[0].callback([{ target: doc.body, addedNodes: [fresh], removedNodes: [] }]);

        assert.deepEqual(columnsOnPage(doc), [['p0'], ['p1', 'new']]);
    });

    await runTest('forum controller: resize chỉ cân lại cột, không dựng lại wrapper', async () => {
        const doc = createDocument();
        const { posts } = buildThread(doc, [100, 100, 100, 100]);
        const ctl = loadController(doc);
        ctl.ext.forum.createController({ getConfig: () => ({}) });
        ctl.flushTimers();
        const wrapper = doc.querySelector('.fs-wrapper');

        setHeights(posts, [300, 10, 10, 10]);
        ctl.fire('resize');

        assert.equal(doc.querySelector('.fs-wrapper'), wrapper);
        assert.deepEqual(columnsOnPage(doc), [['p0'], ['p1', 'p2', 'p3']]);
    });
};
