export function bindEditModeActivation({ enterEditMode, exitEditMode, isEditMode, isTouchDevice }) {
  let longPressTimer = null;
  let clearConsumedTimer = null;
  let longPressStartX = 0;
  let longPressStartY = 0;
  let longPressTarget = null;
  let longPressConsumed = false;

  function canStartLongPress(target) {
    return (
      !!target &&
      !target.closest('.modal') &&
      !target.closest('.settings-modal') &&
      !target.closest('#settings-btn') &&
      !target.closest('#edit-mode-btn')
    );
  }

  function isInteractiveControl(target) {
    return !!target?.closest?.('.link-item, a[href], #group-tabs .tab, button, .undo-bar');
  }

  function scheduleClearConsumed(delay = 450) {
    clearTimeout(clearConsumedTimer);
    clearConsumedTimer = setTimeout(() => {
      clearConsumedTimer = null;
      longPressConsumed = false;
    }, delay);
  }

  function triggerLongPressTarget() {
    const linkEl = longPressTarget?.closest('.link-item');
    const groupEl = longPressTarget?.closest('.group-context-target');
    const mainEl = longPressTarget?.closest('#main-container');
    if (!linkEl && !groupEl && !mainEl) return;

    clearTimeout(clearConsumedTimer);
    clearConsumedTimer = null;
    longPressConsumed = true;
    if (!isEditMode()) enterEditMode();
  }

  function startLongPress(target, clientX, clientY, delay) {
    if (!canStartLongPress(target)) return;
    if (isEditMode()) return;
    longPressStartX = clientX;
    longPressStartY = clientY;
    longPressTarget = target;
    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(triggerLongPressTarget, delay);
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

  document.addEventListener(
    'click',
    (e) => {
      if (!longPressConsumed) return;
      e.preventDefault();
      e.stopPropagation();
      clearTimeout(clearConsumedTimer);
      clearConsumedTimer = null;
      longPressConsumed = false;
    },
    true
  );

  // Double-click to toggle edit mode
  document.addEventListener(
    'dblclick',
    (e) => {
      if (e.button !== 0 && e.button !== undefined) return; // Only left click
      if (
        !canStartLongPress(e.target) ||
        isInteractiveControl(e.target) ||
        /** @type {any} */ (e.target).closest('.modal-overlay')
      )
        return;

      e.preventDefault();
      e.stopPropagation();
      if (isEditMode()) {
        exitEditMode();
      } else {
        enterEditMode();
      }
    },
    true
  );

  let lastTouchTime = 0;
  let lastTouchX = 0;
  let lastTouchY = 0;

  document.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) {
        cancelLongPress();
        return;
      }
      const touch = e.touches[0];

      if (isEditMode()) {
        const now = Date.now();
        const dt = now - lastTouchTime;
        const dx = Math.abs(touch.clientX - lastTouchX);
        const dy = Math.abs(touch.clientY - lastTouchY);

        if (dt < 300 && dx < 15 && dy < 15) {
          if (
            canStartLongPress(e.target) &&
            !isInteractiveControl(e.target) &&
            !/** @type {any} */ (e.target).closest('.modal-overlay')
          ) {
            exitEditMode();
            lastTouchTime = 0;
            return;
          }
        }

        lastTouchTime = now;
        lastTouchX = touch.clientX;
        lastTouchY = touch.clientY;
        return;
      }

      startLongPress(e.target, touch.clientX, touch.clientY, isTouchDevice ? 380 : 480);
    },
    { passive: true }
  );

  document.addEventListener(
    'touchmove',
    (e) => {
      if (!longPressTimer || e.touches.length !== 1) return;
      const touch = e.touches[0];
      cancelLongPressOnMove(touch.clientX, touch.clientY);
    },
    { passive: true }
  );

  const clearLongPress = () => {
    cancelLongPress();
    if (longPressConsumed) scheduleClearConsumed(450);
  };
  document.addEventListener('touchend', clearLongPress, { passive: true });
  document.addEventListener('touchcancel', clearLongPress, { passive: true });

  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    // Holding the mouse on a link or tab is how a drag (e.g. to the bookmarks bar) starts, so
    // only a press on the page background enters edit mode; touch long-press is unchanged.
    if (isInteractiveControl(e.target)) return;
    startLongPress(e.target, e.clientX, e.clientY, 480);
  });

  document.addEventListener('mousemove', (e) => {
    cancelLongPressOnMove(e.clientX, e.clientY);
  });

  document.addEventListener('mouseup', (e) => {
    if (e.button !== 0) return;
    cancelLongPress();
    if (longPressConsumed) scheduleClearConsumed(450);
  });
}
