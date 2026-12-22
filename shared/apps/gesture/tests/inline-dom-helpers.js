// Shared fake DOM for inline-translate and inline-quick-search-audit VM tests.
class FakeEventTarget {
    constructor() {
        this.listeners = {};
    }
    addEventListener(type, fn, options) {
        (this.listeners[type] = this.listeners[type] || []).push({ fn, options });
    }
    removeEventListener(type, fn) {
        this.listeners[type] = (this.listeners[type] || []).filter((entry) => entry.fn !== fn);
    }
    emit(type, event = {}) {
        for (const entry of [...(this.listeners[type] || [])]) entry.fn.call(this, event);
    }
}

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
}

const createDom = () => {
    class FakeNode extends FakeEventTarget {}
    class FakeElement extends FakeNode {
        constructor(tagName) {
            super();
            this.tagName = String(tagName).toUpperCase();
            this.nodeType = 1;
            this.children = [];
            this.parentNode = null;
            this.style = {};
            this.dataset = {};
            this.attrs = new Map();
            this.classList = new FakeClassList();
            this.id = '';
            this.text = '';
            this.title = '';
            this.focusCount = 0;
            this.tabIndex = -1;
            this.ownerDocument = document;
        }
        set className(value) {
            this.classList = new FakeClassList();
            String(value)
                .split(/\s+/)
                .filter(Boolean)
                .forEach((name) => this.classList.add(name));
        }
        get className() {
            return [...this.classList.set].join(' ');
        }
        get textContent() {
            return this.children.length ? this.children.map((child) => child.textContent).join('') : this.text;
        }
        set textContent(value) {
            this.children = [];
            this.text = String(value);
        }
        get firstElementChild() {
            return this.children[0] || null;
        }
        get parentElement() {
            return this.parentNode instanceof FakeElement ? this.parentNode : null;
        }
        get childNodes() {
            return this.children;
        }
        get isConnected() {
            for (let node = this; node; node = node.parentNode) if (node === document.documentElement) return true;
            return false;
        }
        appendChild(child) {
            if (child.parentNode?.children) {
                child.parentNode.children = child.parentNode.children.filter((node) => node !== child);
            }
            child.parentNode = this;
            this.children.push(child);
            return child;
        }
        append(...children) {
            children.forEach((child) => this.appendChild(child));
        }
        replaceChildren() {
            this.children = [];
        }
        replaceWith(node) {
            const siblings = this.parentNode?.children || [];
            const idx = siblings.indexOf(this);
            if (idx >= 0) {
                siblings[idx] = node;
                node.parentNode = this.parentNode;
                this.parentNode = null;
            }
        }
        insertAdjacentElement(_position, element) {
            const parent = this.parentNode;
            const index = parent.children.indexOf(this);
            element.parentNode = parent;
            parent.children.splice(index + 1, 0, element);
            return element;
        }
        remove() {
            if (!this.parentNode) return;
            this.parentNode.children = this.parentNode.children.filter((node) => node !== this);
            this.parentNode = null;
        }
        attachShadow() {
            const sr = new FakeElement('shadow-root');
            sr.host = this;
            sr.activeElement = null;
            this.shadowRoot = sr;
            return sr;
        }
        getRootNode() {
            let cur = this;
            while (cur.parentNode) cur = cur.parentNode;
            return cur;
        }
        setAttribute(name, value) {
            this.attrs.set(name, String(value));
        }
        getAttribute(name) {
            return this.attrs.has(name) ? this.attrs.get(name) : null;
        }
        contains(node) {
            for (let current = node; current; current = current.parentNode) if (current === this) return true;
            return false;
        }
        closest() {
            return null;
        }
        matches() {
            return false;
        }
        focus() {
            this.focusCount += 1;
            const root = this.getRootNode();
            if (root?.tagName === 'SHADOW-ROOT') {
                root.activeElement = this;
                document.activeElement = root.host;
            } else {
                document.activeElement = this;
            }
        }
        blur() {
            if (document.activeElement === this) document.activeElement = null;
        }
        click() {
            this.emit('click', { type: 'click', preventDefault() {}, stopPropagation() {} });
        }
        querySelector(selector) {
            const childClass = /^:scope > \.([\w-]+)$/.exec(selector)?.[1];
            return childClass ? this.children.find((child) => child.classList.contains(childClass)) || null : null;
        }
        querySelectorAll(selector) {
            const className = /^\.([\w-]+)$/.exec(selector)?.[1];
            if (!className) return [];
            const out = [];
            const walk = (node) => {
                for (const child of node.children) {
                    if (child.classList.contains(className)) out.push(child);
                    walk(child);
                }
            };
            walk(this);
            return out;
        }
        get nextElementSibling() {
            const siblings = this.parentNode?.children || [];
            return siblings[siblings.indexOf(this) + 1] || null;
        }
        get offsetWidth() {
            return 200;
        }
        get offsetHeight() {
            return 40;
        }
        getBoundingClientRect() {
            return { left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 };
        }
        getContext() {
            return null;
        }
    }
    class FakeImage extends FakeElement {
        constructor() {
            super('img');
            this.naturalWidth = 200;
            this.naturalHeight = 200;
            this.complete = true;
            this.src = 'https://cdn.test/pic.png';
        }
    }
    const all = () => {
        const out = [];
        const walk = (node) => {
            for (const child of node.children) {
                out.push(child);
                walk(child);
                if (child.shadowRoot) walk(child.shadowRoot);
            }
        };
        walk(document.documentElement);
        return out;
    };
    const document = new FakeEventTarget();
    document.documentElement = new FakeElement('html');
    document.head = document.documentElement.appendChild(new FakeElement('head'));
    document.body = document.documentElement.appendChild(new FakeElement('body'));
    document.createElement = (tag) => new FakeElement(tag);
    document.getElementById = (id) => all().find((node) => node.id === id) || null;
    document.querySelectorAll = (selector) => {
        const className = /^\.([\w-]+)$/.exec(selector)?.[1];
        return className ? all().filter((node) => node.classList.contains(className)) : [];
    };
    document.elementsFromPoint = () => [];
    document.activeElement = null;
    return { document, FakeElement, FakeNode, FakeImage, all };
};

module.exports = { FakeEventTarget, FakeClassList, createDom };
