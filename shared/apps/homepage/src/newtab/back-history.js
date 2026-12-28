/**
 * Tracks Android system Back history entries for open overlays (modal,
 * settings, edit mode) so Back closes the topmost overlay instead of exiting
 * the new tab page. Desktop browsers keep their normal Back behaviour.
 */
const SEQ_STORAGE_KEY = 'browsezBackSeq';

function loadPersistedSeq() {
  try {
    if (typeof sessionStorage === 'undefined') return 0;
    const value = Number(sessionStorage.getItem(SEQ_STORAGE_KEY));
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function persistSeq(value) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(SEQ_STORAGE_KEY, String(value));
  } catch {
    /* session-only best effort */
  }
}

export function createBackHistory({ enabled, onCloseModal, onCloseSettings, onExitEditMode }) {
  const stack = [];
  let skippedPopstates = 0;
  // Monotonic per-entry sequence so popstate direction is observable:
  // landing on a higher-seq entry is Forward, lower is Back. Persisted in
  // sessionStorage so a reload does not restart at 0 and collide with the
  // pre-reload history entries it must still classify (Back vs Forward).
  let seqCounter = loadPersistedSeq();
  let lastSeq = seqCounter;

  function push(kind) {
    if (!enabled || stack.includes(kind)) return;
    try {
      seqCounter += 1;
      persistSeq(seqCounter);
      history.pushState({ browsezView: kind, browsezSeq: seqCounter }, '');
      lastSeq = seqCounter;
      stack.push(kind);
    } catch (_) {
      // Not fatal: the overlay still works, Back just will not close it.
    }
  }

  function pop(kind) {
    const idx = stack.lastIndexOf(kind);
    if (idx < 0) return;
    const isTop = idx === stack.length - 1;
    stack.splice(idx, 1);
    // Only the top entry owns the current history entry: consuming history
    // for a buried entry would pop the overlay above it instead. A buried
    // entry is just forgotten here; its stale history entry is skipped when
    // the popstate for it lands (see the handler below).
    if (!isTop) return;
    skippedPopstates += 1;
    history.back();
  }

  function closeKind(kind) {
    if (kind === 'modal') onCloseModal();
    else if (kind === 'settings') onCloseSettings();
    else if (kind === 'editMode') onExitEditMode();
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('popstate', (event) => {
      const landedSeq = Number(event?.state?.browsezSeq);
      const hasSeq = Number.isSafeInteger(landedSeq);
      if (skippedPopstates > 0) {
        skippedPopstates -= 1;
        if (hasSeq) lastSeq = landedSeq;
        else if (!event?.state?.browsezView) lastSeq = 0;
        return;
      }
      // Forward landing on a stale (already-closed) browsezView entry must
      // not pop/close the current top overlay: going Forward revisits entries
      // Back already consumed. Only Back (seq decreasing) closes overlays.
      if (hasSeq && landedSeq > lastSeq) {
        lastSeq = landedSeq;
        return;
      }
      if (hasSeq) lastSeq = landedSeq;
      else if (!event?.state?.browsezView) lastSeq = 0;
      // event.state is the entry we landed ON. When it names a view that is
      // still on the stack, everything above it was closed by this Back;
      // truncate those stale entries so the stack matches the browser.
      const view = event?.state?.browsezView;
      if (typeof view === 'string') {
        const idx = stack.lastIndexOf(view);
        if (idx >= 0) {
          if (idx === stack.length - 1) return; // landed on the top entry itself
          const closed = stack.splice(idx + 1);
          closeKind(closed[closed.length - 1]);
          return;
        }
        // view is not on the stack: a stale entry left behind by a non-top
        // pop(). The Back still meant to close the top overlay — fall through.
      }
      const kind = stack.pop();
      if (kind) closeKind(kind);
    });
  }

  return { pop, push };
}
