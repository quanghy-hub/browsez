import test from 'node:test';
import assert from 'node:assert/strict';
import { showToast, ensureToastStyles } from '../toast-kit/index.js';

function createMockDocument() {
  const elements = new Map();
  const doc = {
    head: {
      appendChild: (node) => {
        if (node.id) elements.set(node.id, node);
      }
    },
    body: {
      appendChild: (node) => {
        if (node.id) elements.set(node.id, node);
      }
    },
    documentElement: {
      appendChild: (node) => {
        if (node.id) elements.set(node.id, node);
      }
    },
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => {
      const el = {
        tagName: tag.toUpperCase(),
        className: '',
        style: {},
        classList: {
          add: (cls) => { el.className = `${el.className} ${cls}`.trim(); },
          remove: (cls) => {
            el.className = el.className.split(' ').filter((c) => c !== cls).join(' ');
          }
        },
        children: [],
        childNodes: [],
        appendChild: (child) => {
          el.children.push(child);
          el.childNodes.push(child);
          child.parentNode = el;
          return child;
        },
        remove: () => {
          if (el.parentNode) {
            const idx = el.parentNode.childNodes.indexOf(el);
            if (idx >= 0) el.parentNode.childNodes.splice(idx, 1);
            const cIdx = el.parentNode.children.indexOf(el);
            if (cIdx >= 0) el.parentNode.children.splice(cIdx, 1);
            el.parentNode = null;
          }
          if (el.id) elements.delete(el.id);
        }
      };
      return el;
    }
  };
  return doc;
}

test('toast-kit: ensureToastStyles injects stylesheet once', () => {
  const mockDoc = createMockDocument();
  ensureToastStyles(mockDoc);
  const styleEl = mockDoc.getElementById('browsez-toast-stylesheet');
  assert.ok(styleEl);
  assert.equal(styleEl.tagName, 'STYLE');

  // Second call should not duplicate
  ensureToastStyles(mockDoc);
  assert.ok(mockDoc.getElementById('browsez-toast-stylesheet'));
});

test('toast-kit: showToast creates corner container and toast element', () => {
  const mockDoc = createMockDocument();
  const { el, dismiss } = showToast('Download completed!', {
    doc: mockDoc,
    type: 'success',
    position: 'bottom-right',
    duration: 0
  });

  assert.ok(el);
  assert.ok(el.className.includes('type-success'));
  const container = mockDoc.getElementById('browsez-toast-container-bottom-right');
  assert.ok(container);
  assert.equal(container.children.length, 1);

  // Dismiss removes element
  dismiss();
});

test('toast-kit: showToast in cursor mode creates cursor toast', () => {
  const mockDoc = createMockDocument();
  const { el } = showToast('Translating...', {
    doc: mockDoc,
    mode: 'cursor',
    x: 150,
    y: 200,
    duration: 0
  });

  assert.ok(el);
  assert.ok(el.className.includes('cursor-mode'));
  assert.equal(el.style.left, '90px');
  assert.equal(el.style.top, '156px');
});
