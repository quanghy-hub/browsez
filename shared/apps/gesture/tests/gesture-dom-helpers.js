// Shared lightweight FakeElement for gesture & privilege-guard VM tests.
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
        this.scrollTop = 0;
        this.scrollHeight = 0;
        this.clientHeight = 0;
        this.overflowY = 'visible';
        this.visible = true;
        this.id = '';
        const classes = new Set();
        this.classList = {
            add: (c) => classes.add(c),
            remove: (c) => classes.delete(c),
            contains: (c) => classes.has(c)
        };
        Object.assign(this, props);
        if (props.attrs) {
            for (const [k, v] of Object.entries(props.attrs)) this.setAttribute(k, v);
        }
    }

    getAttribute(name) {
        return this.attrs.has(name) ? this.attrs.get(name) : null;
    }

    setAttribute(name, value) {
        this.attrs.set(name, String(value));
        if (name === 'id') this.id = String(value);
    }

    getClientRects() {
        return this.visible ? [{}] : [];
    }

    appendChild(child) {
        child.parent = this;
        this.children.push(child);
        if (child.id && this._registerId) this._registerId(child);
        return child;
    }

    remove() {
        this.removed = true;
        if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    }

    closest(selector) {
        for (const sel of String(selector).split(',')) {
            let node = this;
            while (node) {
                if (matchesSimple(node, sel)) return node;
                node = node.parent;
            }
        }
        return null;
    }

    matches(selector) {
        return String(selector)
            .split(',')
            .some((sel) => matchesSimple(this, sel));
    }
}

module.exports = { FakeElement, matchesSimple };
