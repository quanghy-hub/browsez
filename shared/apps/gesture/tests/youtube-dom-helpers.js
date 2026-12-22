// Shared FakeClassList + FakeElement for YouTube subtitle and video-screenshot VM tests.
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
        this.nodeName = this.tagName;
        this.nodeType = 1;
        this.id = id;
        this.className = '';
        this.children = [];
        this.parentNode = null;
        this.style = {};
        this.dataset = {};
        this.attributes = {};
        this.attrs = this.attributes;
        this.classList = new FakeClassList();
        this.textContent = '';
        this.listeners = {};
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
    append(...nodes) {
        nodes.forEach((node) => this.appendChild(node));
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
        (this.listeners[type] || []).slice().forEach((fn) => fn({ type, ...event }));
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
    focus() {}
    setPointerCapture() {}
    set innerHTML(markup) {
        // Only static subtitle markup is assigned here.
        this.children = [];
        for (const className of [...String(markup).matchAll(/class="([\w-]+)"/g)].map((match) => match[1])) {
            const child = new FakeElement('div');
            child.classList.add(className);
            this.appendChild(child);
        }
    }
}

module.exports = { FakeClassList, FakeElement };
