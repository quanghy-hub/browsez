const LINK_ID_TYPE = 'application/x-browsez-link-id';
const GROUP_TYPE = 'text/group-name';
const PINNED_GROUP_TYPE = 'text/pinned-group-name';
const INTERNAL_TYPES = [LINK_ID_TYPE, GROUP_TYPE, PINNED_GROUP_TYPE];

export function bindDragDrop({
  getLinks,
  getLinksForGroup,
  isEditMode,
  normalizeGroupOrders,
  render,
  reorderLink,
  reorderGroup,
  reorderPinnedGroup,
  saveData,
  signal
}) {
  let touchDrag = null;
  const registrations = [];

  function on(target, type, handler, options) {
    let opts = options;
    if (signal) {
      opts =
        options && typeof options === 'object' ? { ...options, signal } : { ...(opts ? { passive: opts.passive } : null), signal };
      // Preserve boolean/object options when merging the signal.
      if (typeof options === 'boolean') opts = { signal };
    }
    target.addEventListener(type, handler, opts);
    registrations.push({ target, type, handler, options: opts });
    return handler;
  }

  function teardown() {
    detachTouchMoveEnd();
    for (const { target, type, handler, options } of registrations.splice(0)) {
      try {
        target.removeEventListener(type, handler, options);
      } catch {
        // Already gone (mock targets may not implement removal).
      }
    }
    try {
      clearDragOver();
    } catch {
      // Document may be a partial mock.
    }
    if (touchDrag?.el?.classList) {
      try {
        touchDrag.el.classList.remove(touchDrag.startClass);
      } catch {
        // ignore
      }
    }
    touchDrag = null;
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
    if (signal.aborted) {
      // Still register nothing: callers get an inert binding.
      return teardown;
    }
    signal.addEventListener('abort', teardown, { once: true });
  }

  // `e.target` is typed as EventTarget, which has no `closest` (text nodes,
  // document, window, mocks); never call it unguarded.
  /**
   * @param {any} target
   * @param {string} selector
   * @returns {any}
   */
  function closest(target, selector) {
    try {
      return target?.closest?.(selector) ?? null;
    } catch {
      return null;
    }
  }

  function clearDragOver() {
    try {
      document.querySelectorAll('.drag-over').forEach((node) => node.classList.remove('drag-over'));
    } catch {
      // Partial document mocks have no querySelectorAll.
    }
  }

  function dataTransferTypes(event) {
    try {
      const types = event?.dataTransfer?.types;
      if (!types) return null;
      return Array.from(types).map((t) => String(t).toLowerCase());
    } catch {
      return null;
    }
  }

  function hasInternalDragType(event) {
    const types = dataTransferTypes(event);
    // No `types` list (older engines / test doubles): cannot prove the drag
    // is external, so keep the previous permissive dragover behaviour. The
    // drop handler is stricter and only accepts the custom type.
    if (!types || !types.length) return true;
    return types.some((t) => INTERNAL_TYPES.includes(t));
  }

  function getTouchDropTarget(touch) {
    if (!touch) return null;
    try {
      return document.elementFromPoint(touch.clientX, touch.clientY);
    } catch {
      return null;
    }
  }

  function getTouchDragCandidate(target) {
    const header = closest(target, '.pinned-group-header');
    if (header) {
      return {
        el: header,
        id: header.dataset.groupName,
        startClass: 'dragging-group-header',
        type: 'pinned-group'
      };
    }

    const tab = closest(target, '#group-tabs .tab');
    if (tab && !tab.classList.contains('tab-add-group')) {
      return {
        el: tab,
        id: tab.dataset.groupName,
        startClass: 'dragging-group',
        type: 'group'
      };
    }

    const item = closest(target, '.link-item');
    if (!item) return null;

    return {
      el: item,
      id: item.dataset.id,
      parent: item.dataset.parent,
      startClass: 'dragging',
      type: 'link'
    };
  }

  function markTouchDragOver(target) {
    clearDragOver();
    if (!touchDrag || !target) return;

    if (touchDrag.type === 'pinned-group') {
      const header = closest(target, '.pinned-group-header');
      if (header && header.dataset.groupName !== touchDrag.id) {
        header.classList.add('drag-over');
      }
      return;
    }

    if (touchDrag.type === 'group') {
      const tab = closest(target, '#group-tabs .tab');
      if (
        tab &&
        !tab.classList.contains('tab-add-group') &&
        tab.dataset.groupName !== touchDrag.id
      ) {
        tab.classList.add('drag-over');
      }
      return;
    }

    const item = closest(target, '.link-item');
    if (item && item.dataset.id !== touchDrag.id) {
      item.classList.add('drag-over');
    }
  }

  function finishTouchDrag(target) {
    if (!touchDrag || !touchDrag.active || !target) return;

    if (touchDrag.type === 'pinned-group') {
      const header = closest(target, '.pinned-group-header');
      if (header && header.dataset.groupName !== touchDrag.id) {
        reorderPinnedGroup(touchDrag.id, header.dataset.groupName);
      }
      return;
    }

    if (touchDrag.type === 'group') {
      const tab = closest(target, '#group-tabs .tab');
      if (
        tab &&
        !tab.classList.contains('tab-add-group') &&
        tab.dataset.groupName !== touchDrag.id
      ) {
        reorderGroup(touchDrag.id, tab.dataset.groupName);
      }
      return;
    }

    const item = closest(target, '.link-item');
    if (item) {
      if (item.dataset.id !== touchDrag.id) {
        reorderLink(touchDrag.id, item.dataset.id, item.dataset.parent);
      }
      return;
    }

    const grid = closest(target, '.links-grid[data-group]');
    if (!grid) return;
    moveLinkToGroup(touchDrag.id, grid.dataset.group);
  }

  function moveLinkToGroup(draggedId, targetGroup) {
    if (!draggedId || !targetGroup) return false;
    const dragged = getLinks().find((link) => link._id === draggedId);
    if (!dragged) return false;
    const sourceGroup = dragged.parent;
    const targetLinks = getLinksForGroup(targetGroup).filter((link) => link._id !== draggedId);
    // Always bump updatedAt/orderUpdatedAt, including a reorder to the end
    // of the same group via a grid drop: without a newer clock the
    // last-write-wins merge would resurrect the old position from the cloud.
    const now = Date.now();
    dragged.updatedAt = now;
    dragged.orderUpdatedAt = now;
    dragged.parent = targetGroup;
    dragged.order = targetLinks.length;
    normalizeGroupOrders(sourceGroup, targetGroup);
    saveData();
    render();
    return true;
  }

  // touchmove/touchend with passive:false block the compositor's scroll
  // handling, so attach them only while an edit-mode touch drag is in
  // flight (after a valid touchstart) and detach on end/cancel/teardown.
  let touchMoveEndAttached = false;
  let touchMoveEndRegistrations = [];

  function attachTouchMoveEnd() {
    if (touchMoveEndAttached) return;
    touchMoveEndAttached = true;
    const options = { passive: false };
    touchMoveEndRegistrations = [
      { type: 'touchmove', handler: onTouchMove },
      { type: 'touchend', handler: onTouchEnd }
    ];
    for (const { type, handler } of touchMoveEndRegistrations) on(document, type, handler, options);
  }

  function detachTouchMoveEnd() {
    if (!touchMoveEndAttached) return;
    touchMoveEndAttached = false;
    for (const { type, handler } of touchMoveEndRegistrations) {
      document.removeEventListener(type, handler, { passive: false });
      const index = registrations.findIndex(
        (reg) => reg.target === document && reg.type === type && reg.handler === handler
      );
      if (index >= 0) registrations.splice(index, 1);
    }
    touchMoveEndRegistrations = [];
  }

  function onTouchStart(e) {
    if (!isEditMode() || e.touches.length !== 1) return;
    if (closest(e.target, '.link-edit-badge')) return;

    const candidate = getTouchDragCandidate(e.target);
    if (!candidate) return;

    const touch = e.touches[0];
    touchDrag = {
      ...candidate,
      active: false,
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      lastY: touch.clientY
    };
    attachTouchMoveEnd();
  }

  function onTouchMove(e) {
    if (!touchDrag) return;
    if (e.touches.length !== 1) {
      touchDrag.el.classList.remove(touchDrag.startClass);
      clearDragOver();
      touchDrag = null;
      detachTouchMoveEnd();
      return;
    }

    const touch = e.touches[0];
    touchDrag.lastX = touch.clientX;
    touchDrag.lastY = touch.clientY;

    const dx = Math.abs(touch.clientX - touchDrag.startX);
    const dy = Math.abs(touch.clientY - touchDrag.startY);
    if (!touchDrag.active && dx < 8 && dy < 8) return;

    if (!touchDrag.active) {
      touchDrag.active = true;
      touchDrag.el.classList.add(touchDrag.startClass);
    }

    e.preventDefault();
    markTouchDragOver(getTouchDropTarget(touch));
  }

  function onTouchEnd(e) {
    if (!touchDrag) {
      detachTouchMoveEnd();
      return;
    }

    const dropTouch = e.changedTouches?.[0] || {
      clientX: touchDrag.lastX,
      clientY: touchDrag.lastY
    };
    const dropTarget = getTouchDropTarget(dropTouch);
    const wasActive = touchDrag.active;

    if (wasActive) {
      e.preventDefault();
      finishTouchDrag(dropTarget);
    }

    touchDrag.el.classList.remove(touchDrag.startClass);
    clearDragOver();
    touchDrag = null;
    detachTouchMoveEnd();
  }

  function onTouchCancel() {
    if (!touchDrag) {
      detachTouchMoveEnd();
      return;
    }
    touchDrag.el.classList.remove(touchDrag.startClass);
    clearDragOver();
    touchDrag = null;
    detachTouchMoveEnd();
  }

  function onDragStart(e) {
    if (!isEditMode()) {
      e.preventDefault();
      return;
    }
    if (!e.dataTransfer) return;

    // Pinned group headers
    const header = closest(e.target, '.pinned-group-header');
    if (header) {
      header.classList.add('dragging-group-header');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(PINNED_GROUP_TYPE, header.dataset.groupName);
      return;
    }

    // Group tabs
    const tab = closest(e.target, '#group-tabs .tab');
    if (tab && !tab.classList.contains('tab-add-group')) {
      tab.classList.add('dragging-group');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(GROUP_TYPE, tab.dataset.groupName);
      return;
    }

    // Link items: custom internal type only. Deliberately no text/plain,
    // so an external text/URL drag can never be mistaken for one of ours
    // (and dropping a link item does not leak its id as plain text).
    const item = closest(e.target, '.link-item');
    if (!item) return;
    item.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(LINK_ID_TYPE, item.dataset.id);
    e.dataTransfer.setData('application/group', item.dataset.parent);
  }

  function onDragEnd(e) {
    const header = closest(e.target, '.pinned-group-header');
    if (header) {
      header.classList.remove('dragging-group-header');
    }
    const tab = closest(e.target, '#group-tabs .tab');
    if (tab) {
      tab.classList.remove('dragging-group');
    }
    const item = closest(e.target, '.link-item');
    item?.classList.remove('dragging');
    clearDragOver();
  }

  function onDragOver(e) {
    if (!isEditMode()) return;
    if (!hasInternalDragType(e) && !!e.dataTransfer) {
      // External drag (text, URL, files): do not advertise a drop onto our
      // link items / grids.
      const item = closest(e.target, '.link-item');
      const grid = closest(e.target, '.links-grid');
      if (item || grid) return;
      const header0 = closest(e.target, '.pinned-group-header');
      const tab0 = closest(e.target, '#group-tabs .tab');
      if (header0 || tab0) return;
    }

    // Check if dragging pinned group header
    const header = closest(e.target, '.pinned-group-header');
    if (header) {
      const draggingPinned = /** @type {any} */ (
        document.querySelector?.('.pinned-group-header.dragging-group-header')
      );
      if (draggingPinned) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        clearDragOver();
        if (draggingPinned.dataset.groupName !== header.dataset.groupName) {
          header.classList.add('drag-over');
        }
        return;
      }
    }

    // Check if dragging group tab
    const tab = closest(e.target, '#group-tabs .tab');
    if (tab && !tab.classList.contains('tab-add-group')) {
      const draggingGroup = /** @type {any} */ (
        document.querySelector?.('#group-tabs .tab.dragging-group')
      );
      if (draggingGroup) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        clearDragOver();
        if (draggingGroup.dataset.groupName !== tab.dataset.groupName) {
          tab.classList.add('drag-over');
        }
        return;
      }
    }

    // Check if dragging links
    const item = closest(e.target, '.link-item');
    const grid = closest(e.target, '.links-grid');
    if (!item && !grid) return;

    const draggingGroup = document.querySelector?.('#group-tabs .tab.dragging-group');
    const draggingPinned = document.querySelector?.('.pinned-group-header.dragging-group-header');
    if (draggingGroup || draggingPinned) return; // Prevent group dragging on links

    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    clearDragOver();
    if (item) {
      const dragging = /** @type {any} */ (document.querySelector?.('.link-item.dragging'));
      if (dragging && dragging.dataset.id !== item.dataset.id) {
        item.classList.add('drag-over');
      }
    }
  }

  function onDragLeave(e) {
    const related = e.relatedTarget;
    const header = closest(e.target, '.pinned-group-header');
    if (header) {
      if (!related || !header.contains?.(related)) header.classList.remove('drag-over');
      return;
    }
    const tab = closest(e.target, '#group-tabs .tab');
    if (tab) {
      if (!related || !tab.contains?.(related)) tab.classList.remove('drag-over');
      return;
    }
    const item = closest(e.target, '.link-item');
    if (item && (!related || !item.contains?.(related))) item.classList.remove('drag-over');
  }

  function getTransferData(event, type) {
    try {
      return event.dataTransfer.getData(type) || '';
    } catch {
      return '';
    }
  }

  function onDrop(e) {
    if (!isEditMode() || !e.dataTransfer) return;
    const types = dataTransferTypes(e);
    // Real browsers always populate dataTransfer.types on drop; without it
    // a drop cannot be trusted (getData alone may answer any type), so ignore.
    if (!types || !types.length) return;
    const hasLinkType = types.includes(LINK_ID_TYPE);
    const hasGroupType = types.includes(GROUP_TYPE);
    const hasPinnedType = types.includes(PINNED_GROUP_TYPE);

    // Handle dropped pinned group header
    const header = closest(e.target, '.pinned-group-header');
    if (header && hasPinnedType) {
      const draggedPinnedName = getTransferData(e, PINNED_GROUP_TYPE);
      if (draggedPinnedName && draggedPinnedName !== header.dataset.groupName) {
        e.preventDefault();
        clearDragOver();
        reorderPinnedGroup(draggedPinnedName, header.dataset.groupName);
        return;
      }
    }

    // Handle dropped group tab
    const tab = closest(e.target, '#group-tabs .tab');
    if (tab && !tab.classList.contains('tab-add-group') && hasGroupType) {
      const draggedGroupName = getTransferData(e, GROUP_TYPE);
      if (draggedGroupName && draggedGroupName !== tab.dataset.groupName) {
        e.preventDefault();
        clearDragOver();
        reorderGroup(draggedGroupName, tab.dataset.groupName);
        return;
      }
    }

    // Internal group/pinned drags are not link drops. Only consult the
    // group/pinned payloads when the transfer actually advertises those
    // types; with no `types` list a lazy getData double would otherwise
    // answer every type with the link id.
    if (!hasLinkType) return;
    if (hasGroupType && getTransferData(e, GROUP_TYPE)) return;
    if (hasPinnedType && getTransferData(e, PINNED_GROUP_TYPE)) return;

    // Handle dropped links (internal drags only)
    const item = closest(e.target, '.link-item');
    const grid = closest(e.target, '.links-grid');
    if (!item && !grid) return;

    const draggedId = getTransferData(e, LINK_ID_TYPE);
    if (!draggedId) return;
    e.preventDefault();
    clearDragOver();

    if (item) {
      if (draggedId !== item.dataset.id) {
        reorderLink(draggedId, item.dataset.id, item.dataset.parent);
      }
      return;
    }

    if (grid && grid.dataset.group) {
      moveLinkToGroup(draggedId, grid.dataset.group);
    }
  }

  on(document, 'touchstart', onTouchStart, { passive: true });
  // touchmove/touchend (passive:false) attach dynamically in onTouchStart.
  on(document, 'touchcancel', onTouchCancel, { passive: true });
  on(document, 'dragstart', onDragStart);
  on(document, 'dragend', onDragEnd);
  on(document, 'dragover', onDragOver);
  on(document, 'dragleave', onDragLeave);
  on(document, 'drop', onDrop);

  return teardown;
}

export { LINK_ID_TYPE };
