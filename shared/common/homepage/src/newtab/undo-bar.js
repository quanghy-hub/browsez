/**
 * Minimal "Deleted · Undo" bar so one-click destructive actions (the X badge,
 * the Delete key) can be taken back.
 */
export function createUndoBar({ doc = document, timeoutMs = 6000 } = {}) {
  let bar = null;
  let timer = null;
  let pendingUndo = null;

  function hide() {
    clearTimeout(timer);
    timer = null;
    pendingUndo = null;
    bar?.remove();
    bar = null;
  }

  function undo() {
    const action = pendingUndo;
    hide();
    if (!action) return false;
    action();
    return true;
  }

  function show(message, onUndo) {
    hide();
    pendingUndo = onUndo;
    bar = doc.createElement('div');
    bar.className = 'undo-bar';
    bar.setAttribute('role', 'status');
    bar.setAttribute('aria-live', 'polite');

    const text = doc.createElement('span');
    text.textContent = message;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'undo-bar-btn';
    button.textContent = 'Undo';
    button.addEventListener('click', undo);

    bar.append(text, button);
    doc.body.appendChild(bar);
    timer = setTimeout(hide, timeoutMs);
  }

  return {
    hasPending: () => Boolean(pendingUndo),
    hide,
    show,
    undo
  };
}
