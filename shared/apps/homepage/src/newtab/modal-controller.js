import { createId } from '../shared/utils/id.js';
import {
  autoTitle,
  FAVICON_SOURCES,
  getDefaultFaviconSource,
  getFaviconUrl,
  isHttpUrl,
  normalizeFaviconSource
} from '../shared/utils/link-utils.js';
import { createDialogFocus } from './dialog-focus.js';
import { createFaviconSourcePicker } from './favicon-source-picker.js';

// Typing a URL used to fetch a favicon per keystroke (and, for the Google preview, send
// every partial host name to Google). Wait until typing pauses.
const FAVICON_PREVIEW_DEBOUNCE_MS = 300;

/**
 * Keys inside the modal fields. Enter saves; Escape is deliberately not
 * stopped, so it bubbles to the document handler that closes the topmost layer
 * (the modal) instead of being swallowed by the field.
 */
export function handleFieldKeydown(event, onSave) {
  if (event.key === 'Escape' || event.key === 'Tab') return;
  event.stopPropagation();
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  onSave();
}

export function createModalController({
  dom,
  deleteGroup,
  deleteLink,
  // Optional live-collection getters (wired in index.js) so a failed group
  // save can also undo its tombstone/created/profile side effects.
  getDeletedGroupsMap,
  getGroupsCreatedMap,
  getGroups,
  getLinks,
  getProfiles,
  getLinksForGroup,
  getSelectedGroup,
  normalizeGroupOrders,
  onClose,
  recordCreatedGroups,
  recordDeletedGroups,
  renameGroupInProfiles,
  render,
  saveData,
  setSelectedGroup,
  stampGroupOrder,
  togglePinGroup
}) {
  const {
    modalOverlay,
    modalTitle,
    modalBodyLink,
    modalBodyGroup,
    inputUrl,
    inputName,
    inputGroup,
    faviconSourceOptions,
    faviconSourceInputs,
    faviconPreviewGoogle,
    faviconPreviewChrome,
    inputGroupName,
    modalPin,
    modalDelete,
    modalCancel,
    modalSave
  } = dom;

  let editingLinkId = null;
  let editingGroupName = null;
  let modalMode = null;
  let faviconPreviewTimer = null;
  // Double-submit guard: while a save attempt is in flight (async saveData
  // included), further clicks/Enter repeats are ignored so a retry cannot
  // duplicate a link/group or race a second snapshot/rollback.
  let saveInFlight = false;
  const dialogFocus = createDialogFocus(modalOverlay);

  // Deleting a group takes all of its links (and syncs to every device), so a group
  // with links needs a second click within DELETE_CONFIRM_MS.
  const DELETE_CONFIRM_MS = 4000;
  let deleteArmed = false;
  let deleteArmTimer = null;

  function disarmDelete() {
    clearTimeout(deleteArmTimer);
    deleteArmTimer = null;
    deleteArmed = false;
    modalDelete.textContent = 'Delete';
  }

  function armDelete(linkCount) {
    deleteArmed = true;
    modalDelete.textContent = `Delete ${linkCount} link${linkCount === 1 ? '' : 's'}?`;
    clearTimeout(deleteArmTimer);
    deleteArmTimer = setTimeout(disarmDelete, DELETE_CONFIRM_MS);
  }

  const faviconPicker = createFaviconSourcePicker({
    inputs: faviconSourceInputs,
    previews: [
      { element: faviconPreviewGoogle, source: FAVICON_SOURCES.google },
      { element: faviconPreviewChrome, source: FAVICON_SOURCES.chrome }
    ]
  });

  function stopFaviconPreview() {
    clearTimeout(faviconPreviewTimer);
    faviconPreviewTimer = null;
  }

  function clearFaviconPreviews() {
    [faviconPreviewGoogle, faviconPreviewChrome].forEach((el) => {
      try {
        el?.removeAttribute?.('src');
      } catch {
        /* best effort */
      }
    });
  }

  function scheduleFaviconPreview(pageUrl) {
    if (!isPreviewableHttpUrl(pageUrl)) {
      stopFaviconPreview();
      return;
    }
    // The picker refresh() loads BOTH previews, including the Google S2 one.
    // Only run it when the user actually picked the Google source; with the
    // browser (`_favicon/`) source selected, typing a URL must not send its
    // hostname to Google/icon.horse at all. Cancel any timer armed while
    // Google was picked before bailing, or it would fire refresh() anyway
    // and load icon.horse despite the chrome pick.
    if (faviconPicker.getSelected() !== FAVICON_SOURCES.google) {
      stopFaviconPreview();
      return;
    }
    stopFaviconPreview();
    faviconPreviewTimer = setTimeout(() => {
      faviconPreviewTimer = null;
      faviconPicker.refresh(pageUrl);
    }, FAVICON_PREVIEW_DEBOUNCE_MS);
  }

  /**
   * The picker only knows the two explicit sources, so "no radio checked" (a link stored
   * with the browser default, which has no radio on a platform without `_favicon/`) keeps
   * the link's own source instead of silently turning into Google.
   */
  function getPickedFaviconSource(fallback) {
    if (!faviconSourceInputs.some((input) => input.checked)) return fallback;
    return faviconPicker.getSelected();
  }

  /** Resolves a group against the live list, repairing a stale selection instead of hiding it. */
  function resolveSelectedGroup(candidate) {
    const groups = getGroups();
    const list = groups.list || [];
    const pinned = groups.pinned || [];
    const wanted = candidate || getSelectedGroup();
    if (list.includes(wanted)) return wanted;
    const fallback = list.find((g) => !pinned.includes(g)) || list[0] || '';
    if (fallback && fallback !== getSelectedGroup()) setSelectedGroup?.(fallback);
    return fallback;
  }

  function openModal(mode, link = null, defaultGroup = null) {
    const groups = getGroups();
    modalMode = mode;
    stopFaviconPreview();
    disarmDelete();
    inputUrl.setCustomValidity?.('');
    inputGroupName.setCustomValidity?.('');
    dialogFocus.activate();
    modalOverlay.classList.remove('hidden');
    modalPin.classList.add('hidden');
    modalDelete.classList.add('hidden');

    if (mode === 'add-group') {
      editingLinkId = null;
      editingGroupName = null;
      modalTitle.textContent = 'Add Group';
      modalBodyLink.classList.add('hidden');
      modalBodyGroup.classList.remove('hidden');
      inputGroupName.value = '';
      inputGroupName.focus();
    } else if (mode === 'edit-group') {
      editingLinkId = null;
      modalTitle.textContent = 'Rename Group';
      modalBodyLink.classList.add('hidden');
      modalBodyGroup.classList.remove('hidden');
      inputGroupName.value = link;
      editingGroupName = link;
      modalPin.textContent = groups.pinned.includes(link) ? 'Unpin' : 'Pin';
      modalPin.classList.remove('hidden');
      // Hide Delete when at the 2-group minimum so the user never arms a no-op delete.
      if (groups.list.length > 2) {
        modalDelete.classList.remove('hidden');
      }
      inputGroupName.focus();
    } else {
      editingGroupName = null;
      modalBodyLink.classList.remove('hidden');
      modalBodyGroup.classList.add('hidden');

      inputGroup.innerHTML = '';
      groups.list.forEach((groupName) => {
        const opt = document.createElement('option');
        opt.value = groupName;
        opt.textContent = groupName;
        inputGroup.appendChild(opt);
      });

      const pickSafeGroup = (candidate) =>
        groups.list.includes(candidate)
          ? candidate
          : groups.list.find((g) => !groups.pinned.includes(g)) || groups.list[0] || '';

      if (mode === 'edit-link' && link) {
        modalTitle.textContent = 'Edit Link';
        inputUrl.value = link.url;
        inputName.value = link.title;
        inputGroup.value = pickSafeGroup(link.parent);
        faviconPicker.setSelected(link.faviconSource);
        faviconSourceOptions.classList.remove('hidden');
        // Avoid leaking chrome-source hostnames to Google S2 just by opening
        // Edit Link: refresh previews only for an explicit Google source.
        // Clear stale preview images either way so the previous link's icon
        // is never shown for this one.
        clearFaviconPreviews();
        if (normalizeFaviconSource(link.faviconSource) === FAVICON_SOURCES.google) {
          faviconPicker.refresh(link.url);
        }
        editingLinkId = link._id;
        modalDelete.classList.remove('hidden');
      } else {
        modalTitle.textContent = 'Add Link';
        inputUrl.value = '';
        inputName.value = '';
        inputGroup.value = resolveSelectedGroup(defaultGroup || getSelectedGroup());
        faviconPicker.setSelected(getDefaultFaviconSource());
        faviconSourceOptions.classList.remove('hidden');
        editingLinkId = null;
      }
      inputUrl.focus();
    }
  }

  function isOpen() {
    return !modalOverlay.classList.contains('hidden');
  }

  function closeModal() {
    const wasOpen = isOpen();
    modalOverlay.classList.add('hidden');
    stopFaviconPreview();
    disarmDelete();
    inputUrl.setCustomValidity?.('');
    inputGroupName.setCustomValidity?.('');
    editingLinkId = null;
    editingGroupName = null;
    modalMode = null;
    if (!wasOpen) return;
    dialogFocus.release();
    onClose?.();
  }

  function fillAddLinkModal(url = '', title = '', group = getSelectedGroup()) {
    openModal('add-link', null, group);
    inputUrl.value = url;
    inputName.value = title || (url ? autoTitle(url) : '');
    inputGroup.value = resolveSelectedGroup(group);
    if (
      isPreviewableHttpUrl(url.trim()) &&
      getPickedFaviconSource(getDefaultFaviconSource()) === FAVICON_SOURCES.google
    ) {
      Promise.resolve(faviconPicker.refresh(url.trim())).catch(() => {});
    }
    inputUrl.focus();
  }

  function cloneSnapshot(value) {
    try {
      return structuredClone(value);
    } catch {
      try {
        return JSON.parse(JSON.stringify(value));
      } catch {
        return value;
      }
    }
  }

  function takeSnapshot() {
    let groupsSnap;
    let linksSnap;
    let selectedSnap;
    let profilesSnap;
    let deletedGroupsSnap;
    let groupsCreatedSnap;
    try {
      groupsSnap = cloneSnapshot(getGroups());
    } catch {
      // best-effort snapshot
    }
    try {
      linksSnap = cloneSnapshot(getLinks());
    } catch {
      // best-effort snapshot
    }
    try {
      selectedSnap = getSelectedGroup?.();
    } catch {
      // best-effort snapshot
    }
    // A group rename/add also mutates tombstone + created stamps and every
    // profile (recordDeletedGroups/recordCreatedGroups/
    // renameGroupInProfiles in saveGroup). Snapshot deep clones of those
    // collections too, or a rolled-back rename would leave the old-name
    // tombstone + renamed profiles behind and the next save would prune
    // the group. Getters are optional (older callers/tests omit them).
    try {
      profilesSnap = cloneSnapshot(getProfiles?.());
    } catch {
      // best-effort snapshot
    }
    try {
      deletedGroupsSnap = cloneSnapshot(getDeletedGroupsMap?.());
    } catch {
      // best-effort snapshot
    }
    try {
      groupsCreatedSnap = cloneSnapshot(getGroupsCreatedMap?.());
    } catch {
      // best-effort snapshot
    }
    return {
      groups: groupsSnap,
      links: linksSnap,
      selected: selectedSnap,
      profiles: profilesSnap,
      deletedGroupsMap: deletedGroupsSnap,
      groupsCreatedMap: groupsCreatedSnap
    };
  }

  function restoreClonedMap(live, snap) {
    if (!live || !snap || typeof live !== 'object' || typeof snap !== 'object') return;
    for (const key of Object.keys(live)) {
      if (!(key in snap)) delete live[key];
    }
    for (const key of Object.keys(snap)) {
      live[key] = cloneSnapshot(snap[key]);
    }
  }

  function rollbackSnapshot(snapshot) {
    if (!snapshot) return;
    try {
      const currentGroups = getGroups();
      const groupsSnap = snapshot.groups;
      if (currentGroups && groupsSnap && typeof groupsSnap === 'object') {
        for (const key of Object.keys(currentGroups)) {
          if (!(key in groupsSnap)) delete currentGroups[key];
        }
        for (const key of Object.keys(groupsSnap)) {
          currentGroups[key] = cloneSnapshot(groupsSnap[key]);
        }
      }
    } catch {
      // best-effort rollback
    }
    try {
      const currentLinks = getLinks();
      if (Array.isArray(currentLinks) && Array.isArray(snapshot.links)) {
        const restored = cloneSnapshot(snapshot.links);
        currentLinks.length = 0;
        currentLinks.push(...restored);
      }
    } catch {
      // best-effort rollback
    }
    try {
      if (
        snapshot.selected !== undefined &&
        typeof getSelectedGroup === 'function' &&
        getSelectedGroup() !== snapshot.selected
      ) {
        setSelectedGroup?.(snapshot.selected);
      }
    } catch {
      // best-effort rollback
    }
    try {
      restoreClonedMap(getDeletedGroupsMap?.(), snapshot.deletedGroupsMap);
    } catch {
      // best-effort rollback
    }
    try {
      restoreClonedMap(getGroupsCreatedMap?.(), snapshot.groupsCreatedMap);
    } catch {
      // best-effort rollback
    }
    try {
      restoreClonedMap(getProfiles?.(), snapshot.profiles);
    } catch {
      // best-effort rollback
    }
  }

  function reportSaveFailure(inputEl, err) {
    console.warn('Failed to save changes. Please try again.', err);
    try {
      inputEl?.setCustomValidity?.('Could not save. Please try again.');
      inputEl?.reportValidity?.();
    } catch {
      // best-effort feedback
    }
  }

  // saveData may be sync void or return a Promise. On success close+render;
  // on throw/rejection roll back the in-memory mutation and keep the modal
  // open so a retry cannot duplicate a link/group or report it already exists.
  // Returns boolean for the sync path, or a Promise<boolean> for async saveData.
  //
  // Residual limitation (mitigated, not fixed): the real lifecycle saveData
  // returns true synchronously once the write is DISPATCHED; a later async
  // quota/write failure surfaces via onSaveError AFTER this modal has
  // already closed as success, so that path cannot roll back here. The
  // rollback below therefore covers only a synchronous false/throw/reject
  // (e.g. storageReadFailed). Covering the async failure honestly needs a
  // lifecycle contract change (an acknowledged save), out of scope here.
  function attemptSave(snapshot, inputEl) {
    if (saveInFlight) return false;
    saveInFlight = true;
    const fail = (err) => {
      saveInFlight = false;
      rollbackSnapshot(snapshot);
      render();
      reportSaveFailure(inputEl, err);
      return false;
    };
    // saveData() === false means the save was blocked synchronously
    // (storageReadFailed). Treat it exactly like a throw: roll back and
    // keep the modal open so a retry cannot duplicate. (Async quota
    // failures are NOT signalled this way — see the residual note above.)
    const succeed = (value) => {
      saveInFlight = false;
      if (value === false) return fail(new Error('saveData reported failure'));
      closeModal();
      render();
      return true;
    };
    let result;
    try {
      result = saveData();
    } catch (err) {
      return fail(err);
    }
    if (result && typeof result.then === 'function') {
      return result.then(succeed, fail);
    }
    return succeed(result);
  }

  function isPreviewableHttpUrl(value) {
    if (!value || !isHttpUrl(value)) return false;
    try {
      const { hostname } = new URL(value);
      return hostname === 'localhost' || hostname.includes('.');
    } catch {
      return false;
    }
  }

  function saveGroup() {
    if (saveInFlight) return;
    const groups = getGroups();
    const links = getLinks();
    const name = inputGroupName.value.trim();
    if (!name) {
      inputGroupName.setCustomValidity?.('Enter a group name.');
      inputGroupName.reportValidity?.();
      return;
    }
    if (groups.list.includes(name) && name !== editingGroupName) {
      inputGroupName.setCustomValidity?.('A group with this name already exists.');
      inputGroupName.reportValidity?.();
      return;
    }
    inputGroupName.setCustomValidity?.('');
    if (modalMode === 'edit-group' && name === editingGroupName) {
      closeModal();
      return;
    }

    const snapshot = takeSnapshot();
    if (modalMode === 'edit-group' && editingGroupName) {
      const now = Date.now();
      groups.list = groups.list.map((groupName) =>
        groupName === editingGroupName ? name : groupName
      );
      groups.pinned = groups.pinned.map((groupName) =>
        groupName === editingGroupName ? name : groupName
      );
      links.forEach((link) => {
        if (link.parent === editingGroupName) {
          link.parent = name;
          // Bump updatedAt so the rename wins the last-write-wins merge and
          // the old group copy on the cloud does not resurrect the links.
          link.updatedAt = now;
        }
      });
      // Tombstone the old group name so remote devices drop it on merge, and
      // stamp the new name so an older tombstone for it cannot hide it.
      recordDeletedGroups?.(editingGroupName);
      recordCreatedGroups?.(name);
      if (getSelectedGroup() === editingGroupName) setSelectedGroup(name);
      groups.selected = getSelectedGroup();
      renameGroupInProfiles(editingGroupName, name);
    } else {
      groups.list.push(name);
      recordCreatedGroups?.(name);
      setSelectedGroup(name);
      groups.selected = name;
    }
    stampGroupOrder?.();

    return attemptSave(snapshot, inputGroupName);
  }

  function saveLink() {
    if (saveInFlight) return;
    const links = getLinks();
    const url = inputUrl.value.trim();
    if (!isHttpUrl(url)) {
      inputUrl.setCustomValidity('Enter a valid http:// or https:// URL.');
      inputUrl.reportValidity();
      return;
    }
    inputUrl.setCustomValidity('');

    const title = inputName.value.trim() || autoTitle(url);
    const group = inputGroup.value;
    const groupList = getGroups()?.list || [];
    if (!groupList.includes(group)) {
      inputGroup.setCustomValidity?.('This group no longer exists. Choose another group.');
      inputGroup.reportValidity?.();
      return;
    }
    inputGroup.setCustomValidity?.('');
    if (editingLinkId) {
      const link = links.find((item) => item._id === editingLinkId);
      if (!link) {
        inputUrl.setCustomValidity?.(
          'This link no longer exists. It may have been deleted elsewhere.'
        );
        inputUrl.reportValidity?.();
        return;
      }
      const snapshot = takeSnapshot();
      const previousGroup = link.parent;
      const faviconSource = getPickedFaviconSource(
        normalizeFaviconSource(link.faviconSource)
      );
      link.url = url;
      link.faviconSource = faviconSource;
      link.faviconUrl = getFaviconUrl(url, faviconSource);
      link.title = title;
      link.parent = group;
      link.updatedAt = Date.now();
      normalizeGroupOrders(previousGroup, group);
      return attemptSave(snapshot, inputUrl);
    }
    const snapshot = takeSnapshot();
    const groupLinks = getLinksForGroup(group) || [];
    const candidates = [...groupLinks, ...links.filter((item) => item.parent === group)];
    const order =
      candidates.reduce((max, item) => {
        const parsed = Number(item?.order);
        return Number.isFinite(parsed) ? Math.max(max, parsed) : max;
      }, -1) + 1;
    const newId = createId('links');
    // Default to Google S2 (128px) with icon.horse fallback for sharp icons,
    // while honoring an explicit choice made in the picker.
    const faviconSource = getPickedFaviconSource(getDefaultFaviconSource());
    links.push({
      _id: newId,
      order,
      parent: group,
      title,
      url,
      faviconSource,
      faviconUrl: getFaviconUrl(url, faviconSource),
      updatedAt: Date.now()
    });
    return attemptSave(snapshot, inputUrl);
  }

  modalCancel.addEventListener('click', closeModal);
  modalPin.addEventListener('click', () => {
    if (modalMode !== 'edit-group' || !editingGroupName) return;
    const groupName = editingGroupName;
    closeModal();
    togglePinGroup(groupName);
  });
  modalDelete.addEventListener('click', () => {
    if (modalMode === 'edit-link' && editingLinkId) {
      const targetId = editingLinkId;
      closeModal();
      deleteLink(targetId);
      return;
    }

    if (modalMode === 'edit-group' && editingGroupName) {
      if ((getGroups()?.list || []).length <= 2) return;
      const groupName = editingGroupName;
      const linkCount = getLinksForGroup(groupName).length;
      if (linkCount > 0 && !deleteArmed) {
        armDelete(linkCount);
        return;
      }
      disarmDelete();
      closeModal();
      deleteGroup(groupName);
    }
  });
  modalOverlay.addEventListener('click', (e) => {
    if (e.target === modalOverlay) closeModal();
  });

  modalSave.addEventListener('click', () => {
    if (modalMode === 'add-group' || modalMode === 'edit-group') {
      return saveGroup();
    }

    return saveLink();
  });

  // Enter-save only on text/url fields; the group <select> must not save on Enter.
  [inputUrl, inputName, inputGroupName].forEach((el) => {
    el.addEventListener('keydown', (e) => handleFieldKeydown(e, () => modalSave.click()));
  });

  inputUrl.addEventListener('blur', () => {
    if (inputUrl.value && !inputName.value) {
      inputName.value = autoTitle(inputUrl.value);
    }
  });
  inputUrl.addEventListener('input', () => {
    inputUrl.setCustomValidity('');
    if (
      (modalMode === 'edit-link' || modalMode === 'add-link') &&
      isPreviewableHttpUrl(inputUrl.value.trim()) &&
      faviconPicker.getSelected() === FAVICON_SOURCES.google
    ) {
      scheduleFaviconPreview(inputUrl.value.trim());
    }
  });
  inputGroupName.addEventListener('input', () => {
    inputGroupName.setCustomValidity?.('');
  });
  // Switching the favicon source away from Google cancels an armed preview
  // (and drops stale preview icons) so a pending timer cannot fire a
  // Google/icon.horse load after the user picked the browser source.
  faviconSourceInputs.forEach((input) => {
    input?.addEventListener?.('change', () => {
      if (faviconPicker.getSelected() !== FAVICON_SOURCES.google) {
        stopFaviconPreview();
        clearFaviconPreviews();
      }
    });
  });

  return {
    closeModal,
    fillAddLinkModal,
    isOpen,
    openModal
  };
}
