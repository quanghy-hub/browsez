/**
 * Universal Popup JavaScript Utilities
 * Cross-browser helpers for extension popup windows.
 */

/**
 * Extracts a clean hostname from a URL (stripping www. and path).
 *
 * @param {string} rawUrl
 * @returns {string}
 */
export function formatHostDisplay(rawUrl) {
  if (!rawUrl) return '';
  try {
    const url = new URL(rawUrl);
    if (!['http:', 'https:'].includes(url.protocol)) {
      return '';
    }
    return url.hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

/**
 * Retrieves the currently active browser tab object.
 *
 * @param {object} [chromeOrBrowserApi] Defaults to globalThis.browser || globalThis.chrome
 * @returns {Promise<object|null>}
 */
export async function getActiveTab(chromeOrBrowserApi) {
  const extApi = chromeOrBrowserApi || globalThis.browser || globalThis.chrome;
  if (!extApi?.tabs?.query) {
    return null;
  }
  try {
    const tabs = await extApi.tabs.query({ active: true, currentWindow: true });
    return (tabs && tabs[0]) || null;
  } catch {
    return null;
  }
}

/**
 * Retrieves the currently active browser tab info in the current window.
 *
 * @param {object} [chromeOrBrowserApi] Defaults to globalThis.browser || globalThis.chrome
 * @returns {Promise<{ url: string, host: string, tabId: number|null, title: string }>}
 */
export async function getActiveTabInfo(chromeOrBrowserApi) {
  const extApi = chromeOrBrowserApi || globalThis.browser || globalThis.chrome;
  const activeTab = await getActiveTab(extApi);
  if (!activeTab || !activeTab.url) {
    return { url: '', host: '', tabId: null, title: '' };
  }

  const host = formatHostDisplay(activeTab.url);
  return {
    url: activeTab.url,
    host,
    tabId: activeTab.id || null,
    title: activeTab.title || ''
  };
}

/**
 * Displays an auto-dismissing toast feedback message inside the popup.
 *
 * @param {HTMLElement} toastEl
 * @param {string} message
 * @param {'success'|'danger'|'warning'} [type='success']
 * @param {number} [duration=2000]
 */
export function showPopupToast(toastEl, message, type = 'success', duration = 2000) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.className = `popup-toast ${type} visible`;

  if (toastEl._dismissTimer) {
    clearTimeout(toastEl._dismissTimer);
  }

  toastEl._dismissTimer = setTimeout(() => {
    toastEl.classList.remove('visible');
  }, duration);
}

/**
 * Attaches a debounced input listener.
 *
 * @param {HTMLInputElement|HTMLTextAreaElement} inputEl
 * @param {object} options
 * @param {(value: string) => void} options.onInput
 * @param {number} [options.delay=300]
 * @returns {() => void} Cleanup function
 */
export function bindDebouncedInput(inputEl, { onInput, delay = 300 }) {
  if (!inputEl) return () => {};
  let timer = null;

  const handler = (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      onInput(e.target.value);
    }, delay);
  };

  inputEl.addEventListener('input', handler);
  return () => {
    clearTimeout(timer);
    inputEl.removeEventListener('input', handler);
  };
}

/**
 * Binds a toggle switch checkbox to a change handler.
 *
 * @param {HTMLInputElement} checkboxEl
 * @param {object} options
 * @param {(checked: boolean) => void} options.onChange
 * @param {boolean} [options.initialValue]
 */
export function bindToggle(checkboxEl, { onChange, initialValue }) {
  if (!checkboxEl) return;
  if (typeof initialValue === 'boolean') {
    checkboxEl.checked = initialValue;
  }
  checkboxEl.addEventListener('change', (e) => {
    onChange(e.target.checked);
  });
}

/**
 * Updates a status badge element with appropriate class and text.
 *
 * @param {HTMLElement} badgeEl
 * @param {object} options
 * @param {'syncing'|'success'|'error'|'idle'} [options.state='idle']
 * @param {string} [options.text='']
 */
export function renderStatusBadge(badgeEl, { state = 'idle', text = '' } = {}) {
  if (!badgeEl) return;
  badgeEl.className = `status-badge status-${state}`;
  badgeEl.textContent = text;
}
