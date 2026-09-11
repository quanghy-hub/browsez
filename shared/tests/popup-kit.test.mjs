import test from 'node:test';
import assert from 'node:assert/strict';
import { formatHostDisplay, getActiveTab, getActiveTabInfo, bindToggle, renderStatusBadge } from '../popup-kit/popup-core.js';
import { createMockChrome } from '../test-kit/mock-chrome.js';

test('popup-kit: formatHostDisplay extracts clean hostnames', () => {
  assert.equal(formatHostDisplay('https://www.youtube.com/watch?v=123'), 'youtube.com');
  assert.equal(formatHostDisplay('http://voz.vn/t/threads'), 'voz.vn');
  assert.equal(formatHostDisplay('https://sub.domain.example.com/'), 'sub.domain.example.com');
  assert.equal(formatHostDisplay('chrome://extensions'), '');
  assert.equal(formatHostDisplay('about:blank'), '');
  assert.equal(formatHostDisplay(''), '');
  assert.equal(formatHostDisplay(null), '');
});

test('popup-kit: getActiveTab retrieves active tab from mock API', async () => {
  const mockApi = createMockChrome();
  const tab = await getActiveTab(mockApi);
  assert.ok(tab);
  assert.equal(tab.id, 1);
  assert.equal(tab.url, 'https://example.com/page');
});

test('popup-kit: getActiveTabInfo resolves active tab data via mock API', async () => {
  const mockApi = createMockChrome();
  const info = await getActiveTabInfo(mockApi);

  assert.equal(info.url, 'https://example.com/page');
  assert.equal(info.host, 'example.com');
  assert.equal(info.tabId, 1);
  assert.equal(info.title, 'Example Page');
});

test('popup-kit: bindToggle handles initial state and change callback', () => {
  let changeValue = null;
  const mockCheckbox = {
    checked: false,
    addEventListener: (event, handler) => {
      mockCheckbox._handler = handler;
    }
  };

  bindToggle(mockCheckbox, {
    initialValue: true,
    onChange: (checked) => { changeValue = checked; }
  });

  assert.equal(mockCheckbox.checked, true);

  // Trigger change event
  mockCheckbox._handler({ target: { checked: false } });
  assert.equal(changeValue, false);
});

test('popup-kit: renderStatusBadge updates class and text', () => {
  const badgeEl = { className: '', textContent: '' };
  renderStatusBadge(badgeEl, { state: 'syncing', text: 'Syncing...' });
  assert.equal(badgeEl.className, 'status-badge status-syncing');
  assert.equal(badgeEl.textContent, 'Syncing...');

  renderStatusBadge(badgeEl, { state: 'success', text: 'Up to date' });
  assert.equal(badgeEl.className, 'status-badge status-success');
  assert.equal(badgeEl.textContent, 'Up to date');
});
