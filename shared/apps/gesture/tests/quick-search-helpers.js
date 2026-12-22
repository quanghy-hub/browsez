// Shared fake DOM + timer helpers for quick-search VM tests.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const BLOCK_TAGS = new Set(['P', 'DIV', 'BODY', 'HTML', 'ARTICLE', 'LI', 'UL', 'OL', 'SECTION', 'H1', 'H2', 'H3', 'HEAD']);

const setConnectedDeep = (node, value) => {
    node.isConnected = value;
    (node.children || []).forEach((child) => setConnectedDeep(child, value));
    if (node.shadowRoot) setConnectedDeep(node.shadowRoot, value);
};

class FakeClassList {
    constructor(element) {
        this.element = element;
    }

    contains(name) {
        return this.element.className.split(/\s+/).includes(name);
    }
}

class FakeElement {
    constructor(tagName) {
        this.tagName = String(tagName).toUpperCase();
        this.nodeType = 1;
        this.className = '';
        this.classList = new FakeClassList(this);
        this.children = [];
        this.parentElement = null;
        this.innerText = '';
        this.textContent = '';
        this.display = BLOCK_TAGS.has(this.tagName) ? 'block' : 'inline';
        this.style = {};
        this.offsetWidth = 0;
        this.offsetHeight = 0;
        this.isConnected = true;
        this.blurCount = 0;
        this.focusCount = 0;
        this.attributes = {};
        this.attrs = this.attributes;
        this.listeners = {};
        this.ownerDocument = null;
    }

    get childNodes() {
        return this.children;
    }

    get nextElementSibling() {
        const siblings = this.parentElement ? this.parentElement.children : [];
        return siblings[siblings.indexOf(this) + 1] || null;
    }

    appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        setConnectedDeep(child, true);
        return child;
    }

    append(...nodes) {
        nodes.forEach((node) => this.appendChild(node));
    }

    replaceChildren() {
        this.children = [];
    }

    insertAdjacentElement(_position, element) {
        const siblings = this.parentElement.children;
        siblings.splice(siblings.indexOf(this) + 1, 0, element);
        element.parentElement = this.parentElement;
        setConnectedDeep(element, true);
        return element;
    }

    replaceWith(node) {
        const siblings = this.parentElement.children;
        siblings[siblings.indexOf(this)] = node;
        node.parentElement = this.parentElement;
        this.parentElement = null;
    }

    remove() {
        if (this.parentElement) {
            this.parentElement.children = this.parentElement.children.filter((node) => node !== this);
            this.parentElement = null;
        }
        setConnectedDeep(this, false);
    }

    attachShadow() {
        this.shadowRoot = new FakeElement('shadow-root');
        this.shadowRoot.host = this;
        return this.shadowRoot;
    }

    contains(node) {
        if (node === this) return true;
        return this.children.some((child) => child.contains(node));
    }

    setAttribute(name, value) {
        this.attributes[name] = String(value);
    }

    getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
    }

    addEventListener(type, fn) {
        (this.listeners[type] = this.listeners[type] || []).push(fn);
    }

    click() {
        (this.listeners.click || []).forEach((fn) => fn({ type: 'click', preventDefault() {}, stopPropagation() {} }));
    }

    focus() {
        this.focusCount += 1;
        if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }

    blur() {
        this.blurCount += 1;
        if (this.ownerDocument && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
    }

    getContext() {
        return { drawImage() {} };
    }

    toBlob(callback) {
        callback({ type: 'image/png' });
    }

    querySelector(selector) {
        const className = selector.replace(/^\./, '');
        const search = (node) => {
            for (const child of node.children) {
                if (child.classList.contains(className)) return child;
                const found = search(child);
                if (found) return found;
            }
            return null;
        };
        return search(this);
    }

    checkVisibility() {
        return true;
    }

    getBoundingClientRect() {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
}

class FakeInput extends FakeElement {
    constructor() {
        super('input');
        this.selectionStart = 0;
        this.selectionEnd = 0;
    }

    setSelectionRange(start, end) {
        this.selectionStart = start;
        this.selectionEnd = end;
    }
}

class FakeTextArea extends FakeElement {
    constructor() {
        super('textarea');
    }
}

class FakeImage extends FakeElement {
    constructor() {
        super('img');
    }
}

const createFakeTimers = () => {
    let now = 0;
    let nextId = 1;
    let pending = [];
    const nextDue = (until) => pending.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
    return {
        setTimeout(fn, ms = 0) {
            const id = nextId;
            nextId += 1;
            pending.push({ id, fn, at: now + Number(ms) });
            return id;
        },
        clearTimeout(id) {
            pending = pending.filter((timer) => timer.id !== id);
        },
        advance(ms) {
            const target = now + ms;
            let due = nextDue(target);
            while (due) {
                pending = pending.filter((timer) => timer !== due);
                now = due.at;
                due.fn();
                due = nextDue(target);
            }
            now = target;
        }
    };
};

const findById = (node, id) => {
    if (!node) return null;
    if (node.id === id) return node;
    for (const child of node.children || []) {
        const found = findById(child, id);
        if (found) return found;
    }
    return null;
};

const loadFiles = (sandbox, files) => {
    files.forEach((relativePath) => {
        vm.runInContext(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), sandbox, { filename: relativePath });
    });
};

module.exports = {
    ROOT,
    FakeClassList,
    FakeElement,
    FakeInput,
    FakeTextArea,
    FakeImage,
    createFakeTimers,
    findById,
    loadFiles
};
