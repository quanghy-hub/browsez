/**
 * @browsez/toast-kit
 * Lightweight self-injecting in-page toast notifications.
 */

const TOAST_STYLE_ID = 'browsez-toast-stylesheet';

const TOAST_CSS = `
.browsez-toast-container {
  position: fixed;
  z-index: 2147483647;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
}
.browsez-toast-container.corner-bottom-right {
  bottom: 16px;
  right: 16px;
  align-items: flex-end;
}
.browsez-toast-container.corner-top-right {
  top: 16px;
  right: 16px;
  align-items: flex-end;
}
.browsez-toast {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-radius: 8px;
  background: rgba(30, 30, 32, 0.92);
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  color: #ffffff;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28), 0 0 0 0.5px rgba(255, 255, 255, 0.12);
  transition: opacity 0.2s cubic-bezier(0.16, 1, 0.3, 1), transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  max-width: min(380px, calc(100vw - 16px));
  word-break: break-word;
}
.browsez-toast.cursor-mode {
  position: fixed;
  z-index: 2147483647;
  padding: 6px 12px;
  font-size: 12px;
  border-radius: 6px;
  box-shadow: 0 5px 15px rgba(0, 0, 0, 0.35);
}
.browsez-toast.type-success { border-left: 3px solid #30d158; }
.browsez-toast.type-error { border-left: 3px solid #ff453a; }
.browsez-toast.type-info { border-left: 3px solid #0a84ff; }
.browsez-toast.toast-exit {
  opacity: 0;
  transform: translateY(6px) scale(0.96);
}
.browsez-toast-close {
  cursor: pointer;
  opacity: 0.6;
  font-size: 13px;
  padding: 2px 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  line-height: 1;
  user-select: none;
}
.browsez-toast-close:hover {
  opacity: 1;
  background: rgba(255, 255, 255, 0.15);
}
`;

export function ensureToastStyles(doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc) return;
  if (doc.getElementById(TOAST_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = TOAST_STYLE_ID;
  style.textContent = TOAST_CSS;
  (doc.head || doc.documentElement).appendChild(style);
}

let activeCursorToast = null;
let activeCursorTimer = null;

/**
 * Displays a toast notification on the active webpage.
 *
 * @param {string} message
 * @param {object} [options={}]
 * @param {'info'|'success'|'error'} [options.type='info']
 * @param {'corner'|'cursor'} [options.mode='corner']
 * @param {'bottom-right'|'top-right'} [options.position='bottom-right']
 * @param {number} [options.x]
 * @param {number} [options.y]
 * @param {number} [options.duration=2800]
 * @param {boolean} [options.closable]
 * @param {Document} [options.doc]
 * @returns {{ dismiss: () => void, el: HTMLElement|null }}
 */
export function showToast(message, options = {}) {
  const doc = options.doc || (typeof document !== 'undefined' ? document : null);
  if (!doc || !message) return { dismiss: () => {}, el: null };

  ensureToastStyles(doc);

  const mode = options.mode || (options.x !== undefined && options.y !== undefined ? 'cursor' : 'corner');
  const type = options.type || 'info';
  const duration = options.duration ?? 2800;

  // Cursor Mode: floating directly near (x, y)
  if (mode === 'cursor') {
    if (activeCursorToast) {
      activeCursorToast.remove();
      clearTimeout(activeCursorTimer);
      activeCursorToast = null;
    }

    const toast = doc.createElement('div');
    toast.className = `browsez-toast cursor-mode type-${type}`;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.textContent = message;
    doc.documentElement.appendChild(toast);

    const x = options.x ?? 20;
    const y = options.y ?? 20;
    const rect = toast.getBoundingClientRect?.() || { width: 120, height: 32 };
    const winW = typeof window !== 'undefined' ? window.innerWidth : 1000;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 800;

    const left = Math.min(Math.max(8, x - rect.width / 2), winW - rect.width - 8);
    const top = Math.min(Math.max(8, y - rect.height - 12), winH - rect.height - 8);

    toast.style.left = `${Math.round(left)}px`;
    toast.style.top = `${Math.round(top)}px`;

    activeCursorToast = toast;

    let timer = null;
    const dismiss = () => {
      if (timer) clearTimeout(timer);
      toast.classList.add('toast-exit');
      setTimeout(() => {
        if (toast.parentNode) toast.remove();
        if (activeCursorToast === toast) activeCursorToast = null;
      }, 200);
    };

    if (duration > 0) {
      timer = setTimeout(dismiss, duration);
      activeCursorTimer = timer;
    }

    return { dismiss, el: toast };
  }

  // Corner Mode: container-based in viewport corners
  const position = options.position || 'bottom-right';
  const containerId = `browsez-toast-container-${position}`;
  let container = doc.getElementById(containerId);

  if (!container) {
    container = doc.createElement('div');
    container.id = containerId;
    container.className = `browsez-toast-container corner-${position}`;
    doc.body ? doc.body.appendChild(container) : doc.documentElement.appendChild(container);
  }

  const toast = doc.createElement('div');
  toast.className = `browsez-toast type-${type}`;
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');

  const msgSpan = doc.createElement('span');
  msgSpan.textContent = message;
  toast.appendChild(msgSpan);

  const isClosable = options.closable ?? true;
  if (isClosable) {
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'browsez-toast-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.textContent = '✕';
    closeBtn.onclick = () => dismiss();
    toast.appendChild(closeBtn);
  }

  container.appendChild(toast);

  let timer = null;
  function dismiss() {
    if (timer) clearTimeout(timer);
    toast.classList.add('toast-exit');
    setTimeout(() => {
      if (toast.parentNode) toast.remove();
      if (container && container.childNodes.length === 0) {
        container.remove();
      }
    }, 200);
  }

  if (duration > 0) {
    timer = setTimeout(dismiss, duration);
  }

  return { dismiss, el: toast };
}
