// Test cho block dịch inline (text-block-detector) và thay thế text đã chọn (selection-modifier).
// Mỗi test nạp file thật vào một VM sandbox với DOM giả tối thiểu, không cần trình duyệt.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

class FakeClassList {
    constructor() {
        this.set = new Set();
    }
    contains(name) {
        return this.set.has(name);
    }
}

class FakeElement {
    constructor(tagName, { innerText = '', children = [], rect } = {}) {
        this.tagName = tagName.toUpperCase();
        this.nodeType = 1;
        this.innerText = innerText;
        this.textContent = innerText;
        this.children = children;
        this.childNodes = children;
        this.parentElement = null;
        this.classList = new FakeClassList();
        this.rect = rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
        children.forEach((child) => {
            child.parentElement = this;
        });
    }

    checkVisibility() {
        return true;
    }

    closest() {
        return null;
    }

    getBoundingClientRect() {
        return this.rect;
    }
}

// Input ghi lại mọi lần bị focus, chọn vùng và bắn event để test kiểm tra đúng thứ tự.
class FakeInput extends FakeElement {
    constructor(value, start, end) {
        super('input', { rect: { left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 } });
        this.value = value;
        this.selectionStart = start;
        this.selectionEnd = end;
        this.type = 'text';
        this.isConnected = true;
        this.focusCalls = [];
        this.selectionCalls = [];
        this.events = [];
    }

    focus(options) {
        this.focusCalls.push(options);
    }

    setSelectionRange(start, end) {
        this.selectionStart = start;
        this.selectionEnd = end;
        this.selectionCalls.push([start, end]);
    }

    dispatchEvent(event) {
        this.events.push(event.type);
        return true;
    }
}

class FakeEvent {
    constructor(type, init = {}) {
        this.type = type;
        this.bubbles = !!init.bubbles;
    }
}

const createSandbox = ({ hostname = 'victim.test' } = {}) => {
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
        Element: FakeElement,
        HTMLElement: FakeElement,
        HTMLInputElement: FakeInput,
        HTMLTextAreaElement: class FakeTextArea {},
        Event: FakeEvent,
        location: { hostname, href: `https://${hostname}/page` },
        document: {
            body: new FakeElement('body'),
            documentElement: new FakeElement('html'),
            activeElement: null,
            elementsFromPoint: () => []
        },
        GestureExtension: {}
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    return sandbox;
};

const load = (sandbox, relativePath) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
};

const createTextBlockSandbox = (options) => {
    const sandbox = createSandbox(options);
    load(sandbox, 'content/inline-translate/constants.js');
    load(sandbox, 'content/inline-translate/text-block-detector.js');
    return sandbox;
};

const detectorOf = (sandbox) => sandbox.GestureExtension.inlineTranslate.textBlockDetector;

const createSelectionSandbox = () => {
    const sandbox = createSandbox();
    load(sandbox, 'shared/selection-query.js');
    load(sandbox, 'shared/selection-snapshot.js');
    load(sandbox, 'shared/selection-modifier.js');
    const { shared } = sandbox.GestureExtension;
    return {
        sandbox,
        replaceSelectionSnapshot: shared.selectionModifier.replaceSelectionSnapshot,
        snapshotOf: (input) => shared.selectionSnapshot.getEditableSelectionSnapshot(input)
    };
};

module.exports = async ({ runTest, assert }) => {
    await runTest('normalizeTranslatableText: giữ xuống dòng, gộp 3+ dòng trống thành 2, gộp khoảng trắng và trim từng dòng', () => {
        const { normalizeTranslatableText } = detectorOf(createTextBlockSandbox());
        assert.equal(normalizeTranslatableText('a\r\nb\rc'), 'a\nb\nc');
        assert.equal(normalizeTranslatableText('  x   y \t z  \n   w  '), 'x y z\nw');
        assert.equal(normalizeTranslatableText('a\n\n\n\n\nb'), 'a\n\nb');
        assert.equal(normalizeTranslatableText('a  b'), 'a b', 'nbsp đổi thành space');
        assert.equal(normalizeTranslatableText(' \n\n '), '');
    });

    await runTest('getTextKey và normalizeBlockText vẫn một dòng, không đổi theo bản dịch nhiều dòng', () => {
        const detector = detectorOf(createTextBlockSandbox());
        assert.equal(detector.getTextKey('a\n\nb  c'), 'a b c');
        assert.equal(detector.normalizeBlockText('a\n\nb  c'), 'a b c');
    });

    await runTest('getTextBlock: <p> có xuống dòng trả về text còn nguyên xuống dòng; heuristic độ dài vẫn hoạt động', () => {
        const detector = detectorOf(createTextBlockSandbox());
        const poem = new FakeElement('p', {
            innerText: 'Dòng đầu tiên của bài thơ\nDòng thứ hai của bài thơ\n\n\n\nKhổ mới'
        });
        const block = detector.getTextBlock(poem);
        assert.equal(block.node, poem);
        assert.equal(block.text, 'Dòng đầu tiên của bài thơ\nDòng thứ hai của bài thơ\n\nKhổ mới');

        assert.equal(detector.getTextBlock(new FakeElement('p', { innerText: 'quá\nngắn' })), null, 'đoạn dưới 20 ký tự bị bỏ');
    });

    await runTest('getTextBlock: đoạn 2100 ký tự được trả về đủ, không cắt ở 2000', () => {
        const detector = detectorOf(createTextBlockSandbox());
        const long = 'abcdefghij'.repeat(210);
        const block = detector.getTextBlock(new FakeElement('p', { innerText: long }));
        assert.equal(block.text.length, 2100);
        assert.equal(block.text, long);
    });

    await runTest('getTextBlock: đoạn 2500 ký tự được trả về đủ (cap 10000), quá cap bị bỏ, không cắt lấy phần đầu', () => {
        const detector = detectorOf(createTextBlockSandbox());
        const block = detector.getTextBlock(new FakeElement('p', { innerText: 'abcdefghij'.repeat(250) }));
        assert.equal(block?.text.length, 2500, '2500-char paragraph is a candidate under the 10000 cap');
        assert.equal(detector.getTextBlock(new FakeElement('p', { innerText: 'abcdefghij'.repeat(1100) })), null, '11000-char paragraph exceeds the cap and is rejected whole');
    });

    await runTest('getTextBlock: block giữ xuống dòng ≤ cap được trả về nguyên; quá cap thì bỏ, không cắt', () => {
        const detector = detectorOf(createTextBlockSandbox());
        const multiline = Array(200).fill('abcdefghij').join('\n\n'); // 2398 ký tự giữ xuống dòng
        const block = detector.getTextBlock(new FakeElement('p', { innerText: multiline }));
        assert.equal(block?.text, multiline, 'multiline text under the cap is returned intact');
        const overCap = Array(900).fill('abcdefghij').join('\n\n'); // 10798 ký tự
        assert.equal(detector.getTextBlock(new FakeElement('p', { innerText: overCap })), null, 'multiline text over the cap is rejected whole');
    });

    await runTest('hitTestTextBlock: block dưới điểm chạm đi lên từ span và giữ xuống dòng', () => {
        const sandbox = createTextBlockSandbox();
        const detector = detectorOf(sandbox);
        const span = new FakeElement('span', { innerText: 'mục hai dài' });
        const list = new FakeElement('p', { innerText: 'Danh sách:\n- mục một dài\n- mục hai dài', children: [span] });
        sandbox.document.elementsFromPoint = () => [span, list];

        const block = detector.hitTestTextBlock(5, 5);
        assert.equal(block.node, list);
        assert.equal(block.text, 'Danh sách:\n- mục một dài\n- mục hai dài');
    });

    await runTest('getTextBlock (Reddit): tiêu đề trả về text giữ xuống dòng', () => {
        const sandbox = createTextBlockSandbox({ hostname: 'www.reddit.com' });
        const detector = detectorOf(sandbox);
        const title = new FakeElement('h1', {
            innerText: 'Tiêu đề bài viết\nphụ đề dài',
            rect: { left: 0, top: 0, right: 300, bottom: 60, width: 300, height: 60 }
        });
        const post = new FakeElement('shreddit-post');
        post.querySelectorAll = (selector) => (selector === '[slot="title"]' ? [title] : []);
        const target = new FakeElement('span', { innerText: 'Tiêu đề bài viết' });
        target.closest = (selector) => (selector === 'shreddit-post' ? post : null);

        const block = detector.getTextBlock(target, 10, 10);
        assert.equal(block.node, title);
        assert.equal(block.text, 'Tiêu đề bài viết\nphụ đề dài');
    });

    await runTest('IS_REDDIT: chỉ reddit.com và subdomain thật, không khớp hostname giả mạo', () => {
        const isReddit = (hostname) => createTextBlockSandbox({ hostname }).GestureExtension.inlineTranslate.IS_REDDIT;
        assert.equal(isReddit('www.reddit.com'), true);
        assert.equal(isReddit('reddit.com'), true);
        assert.equal(isReddit('notreddit.com'), false);
        assert.equal(isReddit('reddit.com.evil.com'), false);
    });

    await runTest('replaceSelectionSnapshot (input): dùng execCommand insertText để giữ undo, code không tự bắn thêm event', () => {
        const { sandbox, replaceSelectionSnapshot, snapshotOf } = createSelectionSandbox();
        const input = new FakeInput('Hello World', 6, 11);
        const snapshot = snapshotOf(input);
        const execCalls = [];
        sandbox.document.execCommand = (command, showUI, text) => {
            execCalls.push([command, showUI, text]);
            // Trình duyệt tự thay vùng đang chọn rồi tự bắn input.
            input.value = `${input.value.slice(0, input.selectionStart)}${text}${input.value.slice(input.selectionEnd)}`;
            input.dispatchEvent(new sandbox.Event('input', { bubbles: true }));
            return true;
        };

        assert.equal(replaceSelectionSnapshot(snapshot, 'Vietnam'), true);
        assert.deepEqual(execCalls, [['insertText', false, 'Vietnam']]);
        assert.equal(input.value, 'Hello Vietnam');
        assert.deepEqual(input.events, ['input'], 'chỉ có event của trình duyệt, code không bắn change/input thêm');
        assert.deepEqual(input.selectionCalls, [[6, 11]], 'vùng chọn được đặt trước khi insertText');
        assert.equal(input.focusCalls.length, 1);
        assert.equal(input.focusCalls[0].preventScroll, true);
    });

    await runTest('replaceSelectionSnapshot (input): thiếu execCommand thì gán value rồi bắn input và change', () => {
        const { sandbox, replaceSelectionSnapshot, snapshotOf } = createSelectionSandbox();
        const input = new FakeInput('Hello World', 6, 11);
        const snapshot = snapshotOf(input);
        assert.equal(sandbox.document.execCommand, undefined);

        assert.equal(replaceSelectionSnapshot(snapshot, 'Vietnam'), true);
        assert.equal(input.value, 'Hello Vietnam');
        assert.deepEqual(input.events, ['input', 'change']);
        assert.deepEqual(input.selectionCalls, [
            [6, 11],
            [13, 13]
        ]);
    });

    await runTest('replaceSelectionSnapshot (input): execCommand trả false hoặc trả true nhưng value không đổi thì fallback', () => {
        const cases = [
            { name: 'trả false', execCommand: () => false },
            { name: 'trả true nhưng value không đổi', execCommand: () => true }
        ];
        for (const { name, execCommand } of cases) {
            const { sandbox, replaceSelectionSnapshot, snapshotOf } = createSelectionSandbox();
            const input = new FakeInput('Hello World', 6, 11);
            const snapshot = snapshotOf(input);
            let calls = 0;
            sandbox.document.execCommand = (...args) => {
                calls += 1;
                return execCommand(...args);
            };

            assert.equal(replaceSelectionSnapshot(snapshot, 'Vietnam'), true, name);
            assert.equal(calls, 1, `${name}: execCommand được thử đúng một lần`);
            assert.equal(input.value, 'Hello Vietnam', `${name}: value đúng sau fallback`);
            assert.deepEqual(input.events, ['input', 'change'], `${name}: fallback bắn input và change`);
        }
    });
};
