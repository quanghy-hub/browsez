/**
 * Keeps keyboard focus across a full re-render.
 *
 * The home grids are rebuilt from scratch on every tab switch, save and undo,
 * so the focused element is remembered by its data-id / group name and its
 * replacement is focused once the new DOM exists.
 */

const FOCUS_TARGETS = [
  {
    match: '.link-item[data-id]',
    value: (el) => el.dataset.id,
    selector: (value) => `.link-item[data-id="${escapeAttrValue(value)}"]`
  },
  {
    match: '#group-tabs .tab[data-group-name]',
    value: (el) => el.dataset.groupName,
    selector: (value) => `#group-tabs .tab[data-group-name="${escapeAttrValue(value)}"]`
  },
  {
    match: '.pinned-group-header[data-group-name]',
    value: (el) => el.dataset.groupName,
    selector: (value) => `.pinned-group-header[data-group-name="${escapeAttrValue(value)}"]`
  }
];

// Safety valve only: the real bound is time + element existence (below),
// so a modal that stays open a long time no longer drops the restore
// after ~20 frames. 1000 synchronous retries still terminates in tests
// with an immediately-invoking schedule stub.
const MAX_MODAL_DEFERRALS = 1000;
const MODAL_DEFER_MS = 10000;

/** Escapes a value for use inside a double-quoted attribute selector. */
function escapeAttrValue(value) {
  let out = '';
  for (const ch of String(value)) {
    const code = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (code < 0x20 || code === 0x7f)
      // Control characters (including newlines) are written as CSS hex
      // escapes terminated by a space, e.g. a newline becomes a backslash,
      // "a", space. A literal newline would terminate the string.
      out += `\\${code.toString(16)} `;
    else out += ch;
  }
  return out;
}

/**
 * Describes what to focus after the next render, or null when the focused
 * element is not one of the re-rendered ones (an input inside the modal, body…).
 */
export function describeFocus(element) {
  if (!element || typeof element.closest !== 'function') return null;
  for (const target of FOCUS_TARGETS) {
    let match;
    try {
      match = element.closest(target.match);
    } catch {
      return null;
    }
    const value = match ? target.value(match) : '';
    if (value) return { selector: target.selector(value) };
  }
  return null;
}

function safeQuerySelector(scope, selector) {
  try {
    return typeof scope?.querySelector === 'function' ? scope.querySelector(selector) : null;
  } catch {
    // A selector that still cannot be parsed (SyntaxError) must never throw
    // out of a render path; treat it like a missing element.
    return null;
  }
}

/**
 * Focuses the replacement described by describeFocus once the DOM is updated.
 * Silent when the target is gone (the item was deleted, the group removed).
 *
 * While a modal dialog is open the restore is deferred (retried on the next
 * scheduled frame) instead of stealing focus from the dialog or being
 * dropped outright. Retrying is bounded by a time deadline and by the
 * target element existing, not by a fixed frame count.
 *
 * @param {{ selector: string } | null | undefined} target
 * @param {{ root?: any, schedule?: (task: () => void) => void }} [options]
 */
export function restoreFocus(
  target,
  { root, schedule = (task) => requestAnimationFrame(task) } = {}
) {
  if (!target?.selector) return;
  const deadline = Date.now() + MODAL_DEFER_MS;
  const attempt = (deferralsLeft) => {
    const scope = root ?? (typeof document !== 'undefined' ? document : null);
    if (!scope) return;
    if (safeQuerySelector(scope, '.modal-overlay:not(.hidden)')) {
      if (deferralsLeft <= 0 || Date.now() >= deadline) return;
      try {
        schedule(() => attempt(deferralsLeft - 1));
      } catch {
        return;
      }
      return;
    }
    const el = safeQuerySelector(scope, target.selector);
    if (!el) return;
    let active;
    try {
      active = scope.activeElement ?? null;
    } catch {
      active = null;
    }
    if (active === el) return;
    if (typeof el.focus !== 'function') return;
    try {
      el.focus({ preventScroll: true });
    } catch {
      try {
        el.focus();
      } catch {
        // Element vanished between lookup and focus.
      }
    }
  };
  try {
    schedule(() => attempt(MAX_MODAL_DEFERRALS));
  } catch {
    return;
  }
}
