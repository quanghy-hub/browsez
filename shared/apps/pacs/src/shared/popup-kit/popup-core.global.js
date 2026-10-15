/**
 * Universal Popup JavaScript Utilities (Global IIFE build)
 * Cross-browser helpers for extension popup windows.
 */
(() => {
  function formatHostDisplay(rawUrl) {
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

  async function getActiveTab(chromeOrBrowserApi) {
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

  async function getActiveTabInfo(chromeOrBrowserApi) {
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

  function showPopupToast(toastEl, message, type = 'success', duration = 2000) {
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

  function bindDebouncedInput(inputEl, { onInput, delay = 300 }) {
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

  function bindToggle(checkboxEl, { onChange, initialValue }) {
    if (!checkboxEl) return;
    if (typeof initialValue === 'boolean') {
      checkboxEl.checked = initialValue;
    }
    checkboxEl.addEventListener('change', (e) => {
      onChange(e.target.checked);
    });
  }

  function renderStatusBadge(badgeEl, { state = 'idle', text = '' } = {}) {
    if (!badgeEl) return;
    badgeEl.className = `status-badge status-${state}`;
    badgeEl.textContent = text;
  }

  globalThis.BrowsezPopup = {
    formatHostDisplay,
    getActiveTab,
    getActiveTabInfo,
    showPopupToast,
    bindDebouncedInput,
    bindToggle,
    renderStatusBadge
  };
})();
