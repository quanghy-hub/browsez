export function bindEditModeActivation({
  enterEditMode,
  exitEditMode,
  isEditMode,
  isTouchDevice,
  signal
}) {
  let longPressTimer = null;
  let clearConsumedTimer = null;
  let longPressStartX = 0;
  let longPressStartY = 0;
  let longPressTarget = null;
  let longPressConsumed = false;
  let consumedTarget = null;
  let consumedAt = 0;
  let consumedX = 0;
  let consumedY = 0;
  const registrations = [];

  let lastTouchTime = 0;
  let lastTouchX = 0;
  let lastTouchY = 0;
  let wasEditMode = false;
  try {
    wasEditMode = !!isEditMode();
  } catch {
    wasEditMode = false;
  }

  function resetLastTouch() {
    lastTouchTime = 0;
    lastTouchX = 0;
    lastTouchY = 0;
  }

  // Detect edit-mode exits that happened outside this module (Escape via the
  // layer stack, the edit-mode button, programmatic calls): the next event
  // this module sees resets the double-tap tracker, so a stale touch from
  // before the exit can never pair with a touch after re-entering.
  function syncEditModeTransition() {
    let current;
    try {
      current = !!isEditMode();
    } catch {
      current = false;
    }
    if (current !== wasEditMode) {
      resetLastTouch();
      wasEditMode = current;
    }
    return current;
  }

  function exitEditModeAndReset() {
    exitEditMode();
    resetLastTouch();
    try {
      wasEditMode = !!isEditMode();
    } catch {
      wasEditMode = false;
    }
  }

  function on(target, type, handler, options) {
    let opts = options;
    if (signal) {
      opts = options && typeof options === 'object' ? { ...options, signal } : { signal };
    }
    try {
      target.addEventListener(type, handler, opts);
    } catch {
      return handler;
    }
    registrations.push({ target, type, handler, options: opts });
    return handler;
  }

  function teardown() {
    cancelLongPress();
    clearTimeout(clearConsumedTimer);
    clearConsumedTimer = null;
    longPressConsumed = false;
    consumedTarget = null;
    consumedAt = 0;
    resetLastTouch();
    for (const { target, type, handler, options } of registrations.splice(0)) {
      try {
        target.removeEventListener(type, handler, options);
      } catch {
        // Partial mocks may not implement removal.
      }
    }
    if (signal && typeof signal.removeEventListener === 'function') {
      try {
        signal.removeEventListener('abort', teardown);
      } catch {
        // ignore
      }
    }
  }
  teardown.unbind = teardown;
  teardown.destroy = teardown;
  teardown.teardown = teardown;
  teardown.dispose = teardown;

  if (signal && typeof signal.addEventListener === 'function') {
    if (signal.aborted) return teardown;
    signal.addEventListener('abort', teardown, { once: true });
  }

  function closest(target, selector) {
    try {
      return target?.closest?.(selector) ?? null;
    } catch {
      return null;
    }
  }

  function canStartLongPress(target) {
    if (!target) return false;
    return (
      !closest(target, '.modal') &&
      !closest(target, '.settings-modal') &&
      !closest(target, '#settings-btn') &&
      !closest(target, '#edit-mode-btn')
    );
  }

  function isInteractiveControl(target) {
    return !!closest(target, '.link-item, a[href], #group-tabs .tab, button, .undo-bar');
  }

  // Form/button controls that must never start a long-press into edit mode
  // (touch included, matching the mouse path's intent). A plain link-item
  // surface is intentionally not excluded here: on touch, long-pressing a
  // link is how edit mode (and then dragging) starts.
  function isButtonOrFormControl(target) {
    if (!target) return false;
    if (closest(target, 'button, input, select, textarea, [role="button"]')) return true;
    // A plain link tile (.link-item a[href]) is the touch long-press surface
    // into edit mode, so it must not bail here; any other anchor still does.
    const anchor = closest(target, 'a[href]');
    if (!anchor) return false;
    return !closest(anchor, '.link-item');
  }

  function clearConsumed() {
    clearTimeout(clearConsumedTimer);
    clearConsumedTimer = null;
    longPressConsumed = false;
    consumedTarget = null;
    consumedAt = 0;
  }

  function scheduleClearConsumed(delay = 450) {
    clearTimeout(clearConsumedTimer);
    clearConsumedTimer = setTimeout(() => {
      clearConsumedTimer = null;
      longPressConsumed = false;
      consumedTarget = null;
      consumedAt = 0;
    }, delay);
  }

  function isSameConsumedTarget(clickTarget) {
    if (!longPressConsumed || !consumedTarget || !clickTarget) return false;
    if (clickTarget === consumedTarget) return true;
    try {
      if (typeof consumedTarget.contains === 'function' && consumedTarget.contains(clickTarget))
        return true;
    } catch {
      // ignore
    }
    try {
      if (typeof clickTarget.contains === 'function' && clickTarget.contains(consumedTarget))
        return true;
    } catch {
      // ignore
    }
    // Click landed on a descendant/ancestor surface of the same widget
    // (e.g. the press started on a link's icon, the click target is the
    // link item itself, or vice versa).
    const clickedLink = closest(clickTarget, '.link-item');
    const consumedLink = closest(consumedTarget, '.link-item');
    if (clickedLink && consumedLink && clickedLink === consumedLink) return true;
    const clickedGroup = closest(clickTarget, '.group-context-target');
    const consumedGroup = closest(consumedTarget, '.group-context-target');
    if (clickedGroup && consumedGroup && clickedGroup === consumedGroup) return true;
    return false;
  }

  function triggerLongPressTarget() {
    longPressTimer = null;
    const source = longPressTarget;
    const linkEl = closest(source, '.link-item');
    const groupEl = closest(source, '.group-context-target');
    const mainEl = closest(source, '#main-container');
    if (!linkEl && !groupEl && !mainEl) return;

    clearTimeout(clearConsumedTimer);
    clearConsumedTimer = null;
    longPressConsumed = true;
    // Snapshot the target now: touchend/mouseup cancel the long-press and
    // null longPressTarget before the synthetic click arrives. Also record
    // time/coordinates: enterEditMode() re-renders via innerHTML, detaching
    // the snapshot, so identity alone cannot recognise the synthetic click.
    consumedTarget = source;
    consumedAt = Date.now();
    consumedX = longPressStartX;
    consumedY = longPressStartY;
    if (!isEditMode()) enterEditMode();
  }

  function startLongPress(target, clientX, clientY, delay) {
    if (!canStartLongPress(target)) return;
    if (isButtonOrFormControl(target)) return;
    if (isEditMode()) return;
    longPressStartX = clientX;
    longPressStartY = clientY;
    longPressTarget = target;
    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      triggerLongPressTarget();
    }, delay);
  }

  function cancelLongPress() {
    clearTimeout(longPressTimer);
    longPressTimer = null;
    longPressTarget = null;
  }

  function cancelLongPressOnMove(clientX, clientY) {
    if (!longPressTimer) return;
    const dx = Math.abs(clientX - longPressStartX);
    const dy = Math.abs(clientY - longPressStartY);
    if (dx > 10 || dy > 10) {
      cancelLongPress();
    }
  }

  function onClickCapture(e) {
    syncEditModeTransition();
    if (closest(e.target, '#edit-mode-btn')) resetLastTouch();
    if (!longPressConsumed) return;
    // Only the click that belongs to the long-press target is swallowed;
    // unrelated clicks in the suppression window pass through untouched.
    // Identity fails after the edit-mode re-render detaches the node, so
    // also match by time/coordinate window against the long-press point.
    const withinWindow = consumedAt > 0 && Date.now() - consumedAt <= 700;
    const nearPoint =
      withinWindow &&
      (typeof e.clientX !== 'number' ||
        (Math.abs(e.clientX - consumedX) <= 40 && Math.abs(e.clientY - consumedY) <= 40));
    if (!nearPoint && !isSameConsumedTarget(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    clearConsumed();
  }

  function onDblclick(e) {
    syncEditModeTransition();
    if (e.button !== 0 && e.button !== undefined) return; // Only left click
    if (
      !canStartLongPress(e.target) ||
      isInteractiveControl(e.target) ||
      isButtonOrFormControl(e.target) ||
      closest(e.target, '.modal-overlay')
    )
      return;

    e.preventDefault();
    e.stopPropagation();
    cancelLongPress();
    if (isEditMode()) {
      exitEditModeAndReset();
    } else {
      enterEditMode();
      try {
        wasEditMode = !!isEditMode();
      } catch {
        wasEditMode = true;
      }
      resetLastTouch();
    }
  }

  function onTouchStart(e) {
    const editing = syncEditModeTransition();
    if (e.touches.length !== 1) {
      cancelLongPress();
      return;
    }
    const touch = e.touches[0];

    if (editing) {
      const now = Date.now();
      const dt = now - lastTouchTime;
      const dx = Math.abs(touch.clientX - lastTouchX);
      const dy = Math.abs(touch.clientY - lastTouchY);

      if (dt < 300 && dx < 15 && dy < 15) {
        if (
          canStartLongPress(e.target) &&
          !isInteractiveControl(e.target) &&
          !isButtonOrFormControl(e.target) &&
          !closest(e.target, '.modal-overlay')
        ) {
          exitEditModeAndReset();
          return;
        }
      }

      lastTouchTime = now;
      lastTouchX = touch.clientX;
      lastTouchY = touch.clientY;
      return;
    }

    // Touch long-press: never from a button/link/form control.
    if (isButtonOrFormControl(e.target)) return;
    startLongPress(e.target, touch.clientX, touch.clientY, isTouchDevice ? 380 : 480);
  }

  function onTouchMove(e) {
    if (!longPressTimer || e.touches.length !== 1) return;
    const touch = e.touches[0];
    cancelLongPressOnMove(touch.clientX, touch.clientY);
  }

  function clearLongPress() {
    cancelLongPress();
    if (longPressConsumed) scheduleClearConsumed(450);
  }

  function onMouseDown(e) {
    syncEditModeTransition();
    if (e.button !== 0) return;
    // Holding the mouse on a link or tab is how a drag (e.g. to the bookmarks bar) starts, so
    // only a press on the page background enters edit mode; touch long-press is unchanged.
    if (isInteractiveControl(e.target)) return;
    startLongPress(e.target, e.clientX, e.clientY, 480);
  }

  function onMouseMove(e) {
    cancelLongPressOnMove(e.clientX, e.clientY);
  }

  function onMouseUp(e) {
    if (e.button !== 0) return;
    cancelLongPress();
    if (longPressConsumed) scheduleClearConsumed(450);
  }

  function onKeydown(e) {
    if (e.key === 'Escape') {
      resetLastTouch();
      cancelLongPress();
      wasEditMode = false;
    }
  }

  function onBlurOrHidden() {
    cancelLongPress();
  }

  function onVisibilityChange() {
    let hidden;
    try {
      hidden = document.visibilityState ? document.visibilityState === 'hidden' : !!document.hidden;
      // Doubles that fire the event without setting either property mean
      // "the page went away"; cancelling a pending press is safe regardless.
      if (!document.visibilityState && document.hidden === undefined) hidden = true;
    } catch {
      hidden = true;
    }
    if (hidden) cancelLongPress();
  }

  on(document, 'click', onClickCapture, true);
  on(document, 'dblclick', onDblclick, true);
  on(document, 'touchstart', onTouchStart, { passive: true });
  on(document, 'touchmove', onTouchMove, { passive: true });
  on(document, 'touchend', clearLongPress, { passive: true });
  on(document, 'touchcancel', clearLongPress, { passive: true });
  on(document, 'mousedown', onMouseDown);
  on(document, 'mousemove', onMouseMove);
  on(document, 'mouseup', onMouseUp);
  on(document, 'keydown', onKeydown, true);
  on(document, 'blur', onBlurOrHidden, true);
  on(document, 'visibilitychange', onVisibilityChange, true);

  const win = typeof window !== 'undefined' ? window : null;
  if (win && win !== document) {
    on(win, 'blur', onBlurOrHidden);
    on(win, 'visibilitychange', onVisibilityChange);
  }

  return teardown;
}
