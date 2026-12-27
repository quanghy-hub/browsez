/**
 * Minimal "Deleted · Undo" bar so one-click destructive actions (the X badge,
 * the Delete key) can be taken back.
 *
 * Consecutive deletes stack (LIFO): deleting a second link while the bar is
 * up does not discard the first undo — Undo restores the most recent delete
 * first and keeps the bar (with the earlier message) for the ones before it.
 * The auto-hide timer pauses while the pointer hovers the bar or focus is
 * inside it, so reading/reaching for Undo never loses it mid-action.
 */
export function createUndoBar({ doc = document, timeoutMs = 6000 } = {}) {
  let bar = null;
  let textEl = null;
  let timer = null;
  let paused = false;
  const pending = []; // LIFO stack of onUndo callbacks, parallel to messages

  function clearTimer() {
    clearTimeout(timer);
    timer = null;
  }

  function scheduleHide() {
    clearTimer();
    if (paused || pending.length === 0) return;
    timer = setTimeout(hide, timeoutMs);
  }

  function pause() {
    paused = true;
    clearTimer();
  }

  function resume(event) {
    // Focus moving between elements inside the bar should stay paused.
    const next = event?.relatedTarget;
    if (next && bar && typeof bar.contains === 'function' && bar.contains(next)) return;
    paused = false;
    scheduleHide();
  }

  function hide() {
    clearTimer();
    paused = false;
    pending.length = 0;
    textEl = null;
    bar?.remove();
    bar = null;
  }

  function undo() {
    const action = pending.pop()?.onUndo;
    if (!action) {
      hide();
      return false;
    }
    if (pending.length === 0) {
      hide();
    } else {
      // Earlier deletes are still undoable: show the previous message and
      // restart the auto-hide window for it.
      if (textEl) textEl.textContent = pending.at(-1).message;
      scheduleHide();
    }
    action();
    return true;
  }

  function show(message, onUndo) {
    pending.push({ message, onUndo });
    if (!bar) {
      bar = doc.createElement('div');
      bar.className = 'undo-bar';
      bar.setAttribute('role', 'status');
      bar.setAttribute('aria-live', 'polite');

      textEl = doc.createElement('span');
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'undo-bar-btn';
      button.textContent = 'Undo';
      button.addEventListener('click', undo);

      bar.append(textEl, button);
      doc.body.appendChild(bar);
      if (typeof bar.addEventListener === 'function') {
        bar.addEventListener('mouseenter', pause);
        bar.addEventListener('pointerenter', pause);
        bar.addEventListener('mouseleave', resume);
        bar.addEventListener('pointerleave', resume);
        bar.addEventListener('focusin', pause);
        bar.addEventListener('focusout', resume);
      }
    }
    if (textEl) textEl.textContent = message;
    scheduleHide();
  }

  return {
    hasPending: () => pending.length > 0,
    hide,
    show,
    undo
  };
}
