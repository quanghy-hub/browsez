import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOWNLOADS_MODULE = path.join(__dirname, '..', 'downloads', 'index.js');

function datasetValue(el, attr) {
  if (attr.startsWith('data-')) {
    const key = attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    if (key in el.dataset) return String(el.dataset[key]);
  }
  if (attr in el.attributes) return el.attributes[attr];
  return undefined;
}

function matchesSelector(el, selector) {
  const s = selector.trim();
  if (s.startsWith('.')) return el.classList.contains(s.slice(1));
  const attr = s.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
  if (attr) {
    const value = datasetValue(el, attr[1]);
    if (value === undefined) return false;
    return attr[2] === undefined || value === attr[2];
  }
  return el.tagName.toLowerCase() === s.toLowerCase();
}

class FakeClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }
  add(...names) {
    names.forEach((name) => name && this.set.add(name));
    this._sync();
  }
  remove(...names) {
    names.forEach((name) => this.set.delete(name));
    this._sync();
  }
  toggle(name, force) {
    const on = force === undefined ? !this.set.has(name) : Boolean(force);
    if (on) this.set.add(name);
    else this.set.delete(name);
    this._sync();
    return on;
  }
  contains(name) {
    return this.set.has(name);
  }
  _sync() {
    this.el._className = [...this.set].join(' ');
  }
}

class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.title = '';
    this.type = '';
    this.scrollTop = 0;
    this._className = '';
    this._text = '';
    this.classList = new FakeClassList(this);
  }
  get className() {
    return this._className;
  }
  set className(value) {
    this._className = String(value || '');
    this.classList.set = new Set(this._className.split(/\s+/).filter(Boolean));
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this.children.map((child) => child.textContent).join('');
  }
  set textContent(value) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this._text = value == null ? '' : String(value);
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  getAttribute(name) {
    return name in this.attributes ? this.attributes[name] : null;
  }
  appendChild(child) {
    if (child.parentNode) child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...nodes) {
    nodes.forEach((node) => this.appendChild(node));
  }
  insertBefore(node, ref) {
    if (node === ref) return node;
    if (node.parentNode) node.remove();
    node.parentNode = this;
    if (!ref) {
      this.children.push(node);
      return node;
    }
    const index = this.children.indexOf(ref);
    if (index < 0) this.children.push(node);
    else this.children.splice(index, 0, node);
    return node;
  }
  replaceWith(node) {
    const parent = this.parentNode;
    if (!parent || node === this) return;
    if (node.parentNode) node.remove();
    const index = parent.children.indexOf(this);
    if (index < 0) return;
    node.parentNode = parent;
    parent.children[index] = node;
    this.parentNode = null;
  }
  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }
  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }
  addEventListener(type, handler) {
    (this.listeners[type] ||= []).push(handler);
  }
  focus() {
    globalThis.document.activeElement = this;
  }
  click() {
    (this.listeners.click || []).forEach((handler) => handler({ target: this }));
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function createFakeDocument() {
  const byId = new Map();
  const listeners = {};
  const root = new FakeElement('html');
  const doc = {
    hidden: false,
    activeElement: null,
    documentElement: root,
    body: root,
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    addEventListener: (type, handler) => {
      (listeners[type] ||= []).push(handler);
    },
    dispatch: (type) => {
      (listeners[type] || []).forEach((handler) => handler({}));
    },
    getElementById: (id) => byId.get(id) || null,
    querySelector: (selector) => root.querySelector(selector),
    querySelectorAll: (selector) => root.querySelectorAll(selector),
    register(id) {
      const el = new FakeElement('div');
      el.id = id;
      byId.set(id, el);
      root.appendChild(el);
      return el;
    },
  };
  return doc;
}

function flush() {
  let chain = Promise.resolve();
  for (let i = 0; i < 6; i += 1) chain = chain.then(() => {});
  return chain;
}

test('downloads window: polls update rows in place, keep focus, and stop while hidden', async () => {
  const doc = createFakeDocument();
  doc.register('summaryText');
  doc.register('errorBanner');
  const emptyState = doc.register('emptyState');
  emptyState.hidden = true;
  doc.register('emptyTitle');
  doc.register('emptyBody');
  const jobList = doc.register('jobList');
  doc.register('openFolderBtn');
  doc.register('clearFinishedBtn');
  for (const key of ['all', 'active', 'done', 'failed']) {
    const badge = doc.createElement('span');
    badge.className = 'dl-tab-count';
    badge.dataset.count = key;
    doc.documentElement.appendChild(badge);
    const tab = doc.createElement('button');
    tab.className = 'dl-tab';
    tab.dataset.filter = key;
    doc.documentElement.appendChild(tab);
  }

  let jobs = [
    {
      job_id: 'job-a',
      url: 'https://example.com/a',
      title: 'Job A',
      status: 'running',
      engine: 'ytdlp',
      progress: 10,
      size: '1MiB',
      speed: '1MiB/s',
      eta: '00:10',
      attempts: [],
      save_dir_label: 'Downloads',
      created_at: 2,
      updated_at: 2,
    },
    {
      job_id: 'job-b',
      url: 'https://example.com/b',
      title: 'Job B',
      status: 'done',
      engine: 'ytdlp',
      progress: 100,
      size: '2MiB',
      attempts: [],
      save_dir_label: 'Downloads',
      created_at: 1,
      updated_at: 1,
      finished_at: 1,
    },
  ];
  let listCalls = 0;
  const windowListeners = {};
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let nextTimerId = 1;
  const timers = new Map();
  globalThis.document = doc;
  globalThis.window = {
    addEventListener: (type, handler) => {
      (windowListeners[type] ||= []).push(handler);
    },
  };
  globalThis.chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(message, callback) {
        if (message.action === 'list_jobs') {
          listCalls += 1;
          callback({ success: true, data: { status: 'success', jobs: jobs.map((job) => ({ ...job })) } });
          return;
        }
        callback({ success: true, data: { status: 'success' } });
      },
    },
  };
  globalThis.setTimeout = (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { fn, ms });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers.delete(id);
  };

  try {
    await import(pathToFileURL(DOWNLOADS_MODULE).href);
    await flush();

    assert.equal(jobList.children.length, 2);
    const rowA = jobList.children[0];
    const rowB = jobList.children[1];
    const pauseBtn = rowA.querySelector('[data-action="pause"]');
    assert.ok(pauseBtn, 'running row has a pause button');
    assert.equal(rowA.querySelector('.job-progress-fill').style.width, '10%');
    pauseBtn.focus();
    assert.equal(doc.activeElement, pauseBtn);
    assert.equal(timers.size, 1);

    const refresh = async () => {
      doc.dispatch('visibilitychange');
      await flush();
    };

    // 1. Same data poll: no row is rebuilt, focus stays on the pause button.
    await refresh();
    assert.equal(jobList.children[0], rowA, 'unchanged running row is reused');
    assert.equal(jobList.children[1], rowB, 'unchanged finished row is reused');
    assert.equal(doc.activeElement, pauseBtn, 'focus survives a poll');

    // 2. Progress-only change: same row node, live text and bar patched in place.
    jobs = [{ ...jobs[0], progress: 55, speed: '2MiB/s' }, jobs[1]];
    await refresh();
    assert.equal(jobList.children[0], rowA, 'progress update keeps the row node');
    assert.equal(jobList.children[1], rowB);
    assert.equal(rowA.querySelector('.job-progress-fill').style.width, '55%');
    assert.match(rowA.querySelector('.job-sub').textContent, /55\.0%/);
    assert.match(rowA.querySelector('.job-sub').textContent, /2MiB\/s/);
    assert.equal(doc.activeElement, pauseBtn, 'focus survives a progress update');

    // 3. Structural change (running -> done): only that row is rebuilt.
    jobs = [{ ...jobs[0], status: 'done', progress: 100, finished_at: 100 }, jobs[1]];
    await refresh();
    assert.notEqual(jobList.children[0], rowA, 'status change rebuilds the row');
    assert.equal(jobList.children[1], rowB, 'other rows are not rebuilt');

    // 4. Hidden window: polling stops; showing it refreshes immediately.
    const callsBeforeHide = listCalls;
    doc.hidden = true;
    doc.dispatch('visibilitychange');
    await flush();
    assert.equal(timers.size, 0, 'no timer is armed while hidden');
    assert.equal(listCalls, callsBeforeHide, 'no poll fires while hidden');

    doc.hidden = false;
    doc.dispatch('visibilitychange');
    await flush();
    assert.ok(listCalls > callsBeforeHide, 'showing the window refreshes');
    assert.equal(timers.size, 1, 'polling resumes when visible');
  } finally {
    (windowListeners.beforeunload || []).forEach((handler) => handler({}));
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.chrome;
  }
  assert.equal(timers.size, 0, 'beforeunload clears the pending timer');
});
