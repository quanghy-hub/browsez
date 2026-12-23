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

/** Escapes a value for use inside a double-quoted attribute selector. */
function escapeAttrValue(value) {
  return String(value).replace(/["\\]/g, '\\$&');
}

/**
 * Describes what to focus after the next render, or null when the focused
 * element is not one of the re-rendered ones (an input inside the modal, body…).
 */
export function describeFocus(element) {
  if (!element || typeof element.closest !== 'function') return null;
  for (const target of FOCUS_TARGETS) {
    const match = element.closest(target.match);
    const value = match ? target.value(match) : '';
    if (value) return { selector: target.selector(value) };
  }
  return null;
}

/**
 * Focuses the replacement described by describeFocus once the DOM is updated.
 * Silent when the target is gone (the item was deleted, the group removed).
 *
 * @param {{ selector: string } | null | undefined} target
 * @param {{ root?: any, schedule?: (task: () => void) => void }} [options]
 */
export function restoreFocus(
  target,
  { root, schedule = (task) => requestAnimationFrame(task) } = {}
) {
  if (!target?.selector) return;
  schedule(() => {
    const scope = root ?? document;
    if (scope.querySelector?.('.modal-overlay:not(.hidden)')) return;
    const el = scope.querySelector(target.selector);
    if (!el || scope.activeElement === el) return;
    el.focus();
  });
}
