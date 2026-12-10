'use strict';
/*
 * ClipSync content script:
 * - captures copy/cut selections (field selections via selectionStart/End,
 *   page selections via window.getSelection) and forwards them to background;
 * - shows a floating clipboard button near the focused editable field and an
 *   in-page panel to pick a previous clip and insert it at the cursor.
 */
(() => {
  const MAX_CHARS = 10240;
  const NON_EDITABLE_INPUT_TYPES = new Set([
    'password',
    'button',
    'submit',
    'reset',
    'image',
    'file',
    'checkbox',
    'radio',
    'range',
    'color',
    'hidden',
  ]);

  function isEditableTarget(el) {
    if (!el || typeof el !== 'object') return false;
    if (el.readOnly || el.disabled) return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
      const type = String(el.type || 'text').toLowerCase();
      return !NON_EDITABLE_INPUT_TYPES.has(type);
    }
    if (el.isContentEditable) return true;
    const ce = typeof el.getAttribute === 'function' ? el.getAttribute('contenteditable') : null;
    return ce != null && String(ce).toLowerCase() !== 'false';
  }

  function elementInside(el, root) {
    if (!el || !root) return false;
    if (el === root) return true;
    return typeof root.contains === 'function' ? root.contains(el) : false;
  }

  function isClipUiTarget(target) {
    return elementInside(target, fab) || elementInside(target, panel);
  }

  function getFieldSelectionText(el) {
    if (!el || typeof el.selectionStart !== 'number' || typeof el.selectionEnd !== 'number') {
      return null;
    }
    if (!String(el.value ?? '')) return null;
    return String(el.value).slice(el.selectionStart, el.selectionEnd);
  }

  function getCopyText() {
    const ae = document.activeElement;
    if (ae && String(ae.type || '').toLowerCase() === 'password') return '';
    if (ae && isEditableTarget(ae)) {
      const fieldText = getFieldSelectionText(ae);
      if (fieldText) return fieldText;
    }
    return window.getSelection ? String(window.getSelection()) : '';
  }

  function insertTextAtActive(text, activeField) {
    const el = activeField || document.activeElement;
    if (!isEditableTarget(el)) return false;
    const tag = String(el.tagName || '').toUpperCase();
    try {
      if ((tag === 'INPUT' || tag === 'TEXTAREA') && typeof el.setRangeText === 'function') {
        const value = String(el.value || '');
        const start = typeof el.selectionStart === 'number' ? el.selectionStart : value.length;
        const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
        el.setRangeText(text, start, end, 'end');
        try {
          el.selectionStart = start + text.length;
          el.selectionEnd = start + text.length;
        } catch (_e) {
          /* selection is best-effort */
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      if (el.isContentEditable && typeof document.execCommand === 'function') {
        if (typeof el.focus === 'function') el.focus();
        return document.execCommand('insertText', false, text);
      }
    } catch (_e) {
      /* fall through to clipboard */
    }
    return false;
  }

  function sendClip(msg) {
    try {
      const pending = chrome.runtime.sendMessage(msg);
      if (pending && typeof pending.then === 'function') return pending;
      return Promise.resolve(undefined);
    } catch (_e) {
      return Promise.reject(_e);
    }
  }

  /* --- Floating button + panel --- */

  let fab = null;
  let panel = null;
  let panelSearchEl = null;
  let panelListEl = null;
  let panelOpen = false;
  let activeField = null;
  let panelItems = [];

  function ensureStyle() {
    if (document.getElementById('clipsync-float-style')) return;
    const style = document.createElement('style');
    style.id = 'clipsync-float-style';
    style.textContent = [
      '.clipsync-fab{position:fixed;z-index:2147483647;width:34px;height:34px;border-radius:10px;border:1px solid rgba(255,255,255,.22);background:#2563eb;color:#fff;box-shadow:0 4px 16px rgba(0,0,0,.35);cursor:pointer;display:none;align-items:center;justify-content:center;padding:0}',
      '.clipsync-panel{position:fixed;z-index:2147483646;width:300px;max-width:calc(100vw - 16px);max-height:min(360px,70vh);overflow-y:auto;background:#1c1c1e;color:#fff;border:1px solid rgba(255,255,255,.16);border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.5);padding:8px;font:12px system-ui,-apple-system,sans-serif}',
      '.clipsync-panel-search{width:100%;box-sizing:border-box;height:30px;border-radius:8px;border:1px solid rgba(255,255,255,.2);background:#2c2c2e;color:#fff;padding:0 8px;margin:0 0 8px}',
      '.clipsync-panel-list{list-style:none;margin:0;padding:0}',
      '.clipsync-panel-item{display:block;width:100%;text-align:left;background:transparent;color:#fff;border:0;border-radius:8px;padding:7px 8px;cursor:pointer;font:inherit;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.clipsync-panel-item:hover{background:rgba(255,255,255,.1)}',
      '.clipsync-panel-empty{color:rgba(235,235,245,.65);padding:8px}',
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  function ensureFab() {
    if (fab) return fab;
    ensureStyle();
    fab = document.createElement('button');
    fab.type = 'button';
    fab.className = 'clipsync-fab';
    fab.innerHTML =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4a2 2 0 0 1 6 0"/><path d="M9 11h6M9 15h4"/></svg>';
    if (typeof fab.setAttribute === 'function') {
      fab.setAttribute('aria-label', 'ClipSync: mở lịch sử clipboard');
    }
    fab.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    fab.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      togglePanel();
    });
    document.body.appendChild(fab);
    return fab;
  }

  function positionFab(field) {
    if (!fab || !field || typeof field.getBoundingClientRect !== 'function') return;
    const r = field.getBoundingClientRect();
    if (!r || (r.width === 0 && r.height === 0)) return;
    const vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 360;
    const vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 600;
    let left = r.right - 40;
    let top = r.bottom + 6;
    if (top + 40 > vh) top = Math.max(8, r.top - 40);
    left = Math.min(Math.max(8, left), Math.max(8, vw - 42));
    fab.style.left = `${Math.round(left)}px`;
    fab.style.top = `${Math.round(top)}px`;
  }

  function hidePanel() {
    if (panel) panel.style.display = 'none';
    panelOpen = false;
  }

  function hideFab() {
    hidePanel();
    if (fab) fab.style.display = 'none';
  }

  function showFab(field) {
    if (!isEditableTarget(field)) return;
    activeField = field;
    ensureFab();
    positionFab(field);
    fab.style.display = 'flex';
  }

  function renderPanelItems() {
    if (!panelListEl) return;
    const query = panelSearchEl ? String(panelSearchEl.value || '').toLowerCase() : '';
    panelListEl.textContent = '';
    const shown = query
      ? panelItems.filter((it) => String(it.text || '').toLowerCase().includes(query))
      : panelItems;
    if (shown.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'clipsync-panel-empty';
      empty.textContent = 'Chưa có mục nào đã sao chép.';
      panelListEl.appendChild(empty);
      return;
    }
    for (const item of shown) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'clipsync-panel-item';
      btn.textContent = item.text;
      btn.title = item.text;
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
      });
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        let inserted = false;
        try {
          inserted = insertTextAtActive(item.text, activeField);
        } catch (_e2) {
          inserted = false;
        }
        if (!inserted) {
          try {
            await navigator.clipboard.writeText(item.text);
          } catch (_e3) {
            /* clipboard is best-effort */
          }
        }
        hidePanel();
      });
      panelListEl.appendChild(btn);
    }
  }

  async function refreshPanelItems() {
    try {
      const res = await sendClip({ type: 'clip-list' });
      panelItems = res && Array.isArray(res.items) ? res.items : [];
    } catch (_e) {
      panelItems = [];
    }
    renderPanelItems();
  }

  function ensurePanel() {
    if (panel) return panel;
    ensureStyle();
    panel = document.createElement('div');
    panel.className = 'clipsync-panel';
    panel.style.display = 'none';
    panelSearchEl = document.createElement('input');
    panelSearchEl.type = 'search';
    panelSearchEl.className = 'clipsync-panel-search';
    panelSearchEl.placeholder = 'Tìm nội dung đã sao chép…';
    panelSearchEl.addEventListener('input', renderPanelItems);
    panelSearchEl.addEventListener('mousedown', (e) => {
      e.stopPropagation();
    });
    panelListEl = document.createElement('div');
    panelListEl.className = 'clipsync-panel-list';
    panel.appendChild(panelSearchEl);
    panel.appendChild(panelListEl);
    document.body.appendChild(panel);
    return panel;
  }

  async function togglePanel() {
    if (panelOpen) {
      hidePanel();
      return;
    }
    ensurePanel();
    if (fab) {
      const vw = window.innerWidth || 360;
      let left = Number.parseInt(fab.style.left || '8', 10);
      if (!Number.isFinite(left)) left = 8;
      left = Math.min(left, Math.max(8, vw - 308));
      panel.style.left = `${left}px`;
      const top = Number.parseInt(fab.style.top || '8', 10);
      panel.style.top = `${Number.isFinite(top) ? top + 40 : 48}px`;
    }
    panel.style.display = 'block';
    panelOpen = true;
    await refreshPanelItems();
  }

  /* --- Capture + visibility wiring --- */

  function onCopy() {
    try {
      const text = getCopyText();
      if (!text.trim() || text.length > MAX_CHARS) return;
      sendClip({ type: 'clip-capture', text, sourceUrl: location.href }).catch(() => {});
    } catch (_e) {
      /* never break the host page */
    }
  }

  document.addEventListener('copy', onCopy, true);
  document.addEventListener('cut', onCopy, true);

  function handleFocusShow(e) {
    try {
      const target = e.target;
      if (isClipUiTarget(target)) return;
      if (isEditableTarget(target)) showFab(target);
    } catch (_e) {
      /* ignore */
    }
  }

  document.addEventListener('focusin', handleFocusShow, true);
  document.addEventListener('focus', handleFocusShow, true);

  document.addEventListener(
    'mousedown',
    (e) => {
      try {
        const target = e.target;
        if (isClipUiTarget(target)) return;
        if (isEditableTarget(target)) showFab(target);
      } catch (_e) {
        /* ignore */
      }
    },
    true,
  );

  document.addEventListener(
    'focusout',
    (e) => {
      try {
        const rt = e.relatedTarget;
        if (rt && fab && rt === fab) return;
        if (rt && panel && typeof panel.contains === 'function' && panel.contains(rt)) return;
        if (!panelOpen) hideFab();
      } catch (_e) {
        /* ignore */
      }
    },
    true,
  );

  document.addEventListener(
    'scroll',
    () => {
      hideFab();
    },
    true,
  );

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') hideFab();
    },
    true,
  );

  document.addEventListener(
    'mousedown',
    (e) => {
      if (!panelOpen) return;
      const t = e.target;
      if (fab && (t === fab || (typeof fab.contains === 'function' && fab.contains(t)))) return;
      if (panel && (t === panel || (typeof panel.contains === 'function' && panel.contains(t)))) return;
      hidePanel();
    },
    true,
  );

  try {
    const ae = document.activeElement;
    if (isEditableTarget(ae) && !isClipUiTarget(ae)) showFab(ae);
  } catch (_e) {
    /* ignore */
  }

  try {
    globalThis.__clipsyncFloat = {
      isEditableTarget,
      elementInside,
      getCopyText,
      insertTextAtActive,
      MAX_CHARS,
    };
  } catch (_e) {
    /* test hook is best-effort */
  }
})();
