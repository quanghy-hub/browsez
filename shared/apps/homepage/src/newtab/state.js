import { DEFAULT_PROFILE_ID } from '../shared/constants/home-defaults.js';
import { STORAGE_KEYS } from '../shared/constants/storage-keys.js';
import { getFaviconCacheKey, supportsChromeFavicon } from '../shared/utils/link-utils.js';
import {
  getProfileFromState,
  loadAppData,
  mergeLinkLists,
  normalizeLinks,
  normalizeProfile,
  normalizeSettings,
  saveAppData
} from './storage.js';
import {
  buildRestoredState,
  isGroupAlive,
  mergeDeletedMaps,
  mergeLocalAddsIntoRemote
} from './sync-api.js';
import { saveSyncPending } from './cloudflare-sync.js';

// Favicon entries are stored one key per icon and written in small batches so
// a new icon never rewrites (or broadcasts to every open tab) the whole cache.
const FAVICON_WRITE_DELAY_MS = 400;
const FAVICON_GC_INTERVAL_MS = 1000 * 60 * 60 * 24;
// The UI relies on at least one pinned + one unpinned group to stay navigable.
const MIN_GROUP_COUNT = 2;

function createWriterId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function faviconStorageKey(key) {
  return STORAGE_KEYS.faviconEntryPrefix + key;
}

// Firefox (no `_favicon/` endpoint, host permissions optional) may have cached a remote Google URL
// it could not read, or Google's placeholder globe; drop those so they are fetched again.
function isStaleFirefoxFavicon(entry) {
  if (supportsChromeFavicon()) return false;
  return (
    typeof entry?.dataUrl === 'string' &&
    (entry.dataUrl.includes('google.com/s2/favicons') ||
      entry.dataUrl.includes('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9h'))
  );
}

/**
 * Renumbers a group's links 0..n-1. When the order changed, every link of the
 * group gets the same order clock, so a sync merge takes the whole group's order
 * from one side instead of interleaving two reorders.
 */
function assignGroupOrder(groupLinks, now = Date.now()) {
  const changed = groupLinks.some((link, index) => link.order !== index);
  groupLinks.forEach((link, index) => {
    link.order = index;
    if (changed) link.orderUpdatedAt = now;
  });
}

export class StateStore {
  constructor() {
    this.links = [];
    this.groups = {};
    this.settings = {};
    this.profiles = {};
    this.profileId = DEFAULT_PROFILE_ID;
    this.selectedGroup = '';
    this.faviconCache = {};
    this.deletedMap = {};
    this.deletedGroupsMap = {};
    this.groupsCreatedMap = {};
    // Identifies this tab's own app-data writes in chrome.storage.onChanged.
    this.writerId = createWriterId();
    this.isEditMode = false;
    this.syncRevision = null;
    this.dirtyFaviconKeys = new Set();
    this.faviconWriteTimer = null;

    // Callbacks to notify UI coordinator
    this.onRender = () => {};
    this.onRefreshSettings = () => {};
    this.onScheduleSync = () => {};
    this.onSaveError = (message) => console.error('Homepage could not save', message);
  }

  loadData() {
    const state = {
      links: this.links,
      groups: this.groups,
      settings: this.settings,
      profiles: this.profiles,
      profileId: this.profileId,
      selectedGroup: this.selectedGroup
    };
    return loadAppData(state).then(() => {
      this.links = state.links;
      this.groups = state.groups;
      this.settings = state.settings;
      this.profiles = state.profiles;
      this.profileId = state.profileId;
      this.selectedGroup = state.selectedGroup;
      this.deletedMap = state.deletedMap || {};
      this.deletedGroupsMap = state.deletedGroupsMap || {};
      this.groupsCreatedMap = state.groupsCreatedMap || {};
    });
  }

  getFaviconKeysForLinks() {
    return [...new Set(this.links.map((link) => getFaviconCacheKey(link.url)).filter(Boolean))];
  }

  /**
   * Loads only the favicon entries of the current links (one storage key per
   * icon) and migrates the legacy single-blob cache once.
   */
  loadFaviconCache() {
    const keys = this.getFaviconKeysForLinks();
    return new Promise((resolve) => {
      chrome.storage.local.get(
        [STORAGE_KEYS.faviconCache, ...keys.map(faviconStorageKey)],
        (result) => {
          const cache = {};
          const stale = [];
          keys.forEach((key) => {
            const entry = result?.[faviconStorageKey(key)];
            if (!entry || typeof entry !== 'object') return;
            if (isStaleFirefoxFavicon(entry)) stale.push(faviconStorageKey(key));
            else cache[key] = entry;
          });
          if (stale.length) chrome.storage.local.remove(stale);
          const legacy = result?.[STORAGE_KEYS.faviconCache];
          if (legacy && typeof legacy === 'object') {
            this.migrateLegacyFaviconCache(legacy, cache, new Set(keys));
          }
          this.faviconCache = cache;
          resolve();
        }
      );
    });
  }

  migrateLegacyFaviconCache(legacy, cache, liveKeys) {
    const entries = {};
    Object.entries(legacy).forEach(([key, entry]) => {
      if (!liveKeys.has(key) || !entry || typeof entry !== 'object') return;
      if (isStaleFirefoxFavicon(entry)) return;
      entries[faviconStorageKey(key)] = entry;
      if (!cache[key]) cache[key] = entry;
    });
    // Drop the blob first so the copy never needs twice the quota; entries that
    // fail to land are simply fetched again.
    chrome.storage.local.remove(STORAGE_KEYS.faviconCache, () => {
      if (Object.keys(entries).length) chrome.storage.local.set(entries);
    });
  }

  saveData(options = {}) {
    const write = () =>
      saveAppData(
        {
          links: this.links,
          groups: this.groups,
          settings: this.settings,
          profiles: this.profiles,
          profileId: this.profileId,
          deletedMap: this.deletedMap,
          deletedGroupsMap: this.deletedGroupsMap,
          groupsCreatedMap: this.groupsCreatedMap
        },
        this.writerId
      );
    // A failed write (storage full) is retried once after dropping icons of
    // deleted links; if it still fails the UI is told instead of losing edits silently.
    write().then((result) => {
      if (result?.ok !== false) return;
      this.collectFaviconGarbage({ force: true }, () => {
        write().then((retry) => {
          if (retry?.ok === false) this.onSaveError(retry.error);
        });
      });
    });
    if (!options.skipAutoSync) {
      // Remember that the cloud may be stale until a push confirms otherwise,
      // so a reload/kill before the debounce fires cannot silently lose edits.
      saveSyncPending(true);
      this.onScheduleSync();
    }
  }

  /** Queues a batched write of one favicon entry (or of every entry if no key). */
  persistFaviconCache(key) {
    if (key) this.dirtyFaviconKeys.add(key);
    else Object.keys(this.faviconCache).forEach((cacheKey) => this.dirtyFaviconKeys.add(cacheKey));
    if (this.faviconWriteTimer) return;
    this.faviconWriteTimer = setTimeout(() => this.flushFaviconWrites(), FAVICON_WRITE_DELAY_MS);
  }

  flushFaviconWrites() {
    clearTimeout(this.faviconWriteTimer);
    this.faviconWriteTimer = null;
    if (!this.dirtyFaviconKeys.size) return;

    const updates = {};
    const removals = [];
    this.dirtyFaviconKeys.forEach((key) => {
      const entry = this.faviconCache[key];
      if (entry) updates[faviconStorageKey(key)] = entry;
      else removals.push(faviconStorageKey(key));
    });
    this.dirtyFaviconKeys.clear();

    if (removals.length) chrome.storage.local.remove(removals);
    if (Object.keys(updates).length) {
      chrome.storage.local.set(updates, () => {
        // Quota exceeded: drop icons of links that no longer exist.
        if (chrome.runtime?.lastError) this.collectFaviconGarbage({ force: true });
      });
    }
  }

  clearFaviconCache() {
    this.faviconCache = {};
    this.dirtyFaviconKeys.clear();
    clearTimeout(this.faviconWriteTimer);
    this.faviconWriteTimer = null;
    chrome.storage.local.get(null, (all) => {
      const keys = Object.keys(all || {}).filter((key) =>
        key.startsWith(STORAGE_KEYS.faviconEntryPrefix)
      );
      chrome.storage.local.remove([...keys, STORAGE_KEYS.faviconCache]);
    });
  }

  /** Removes cached icons of deleted links; runs at most once a day unless forced. */
  collectFaviconGarbage({ force = false } = {}, done = () => {}) {
    chrome.storage.local.get([STORAGE_KEYS.faviconGcAt], (meta) => {
      const lastRun = Number(meta?.[STORAGE_KEYS.faviconGcAt]) || 0;
      if (!force && Date.now() - lastRun < FAVICON_GC_INTERVAL_MS) {
        done();
        return;
      }

      chrome.storage.local.get(null, (all) => {
        const live = new Set(this.getFaviconKeysForLinks().map(faviconStorageKey));
        const stale = Object.keys(all || {}).filter(
          (key) => key.startsWith(STORAGE_KEYS.faviconEntryPrefix) && !live.has(key)
        );
        const finish = () =>
          chrome.storage.local.set({ [STORAGE_KEYS.faviconGcAt]: Date.now() }, done);
        if (stale.length) chrome.storage.local.remove(stale, finish);
        else finish();
      });
    });
  }

  /**
   * Applies app-data written by another tab. Tombstone maps are merged (never
   * replaced) so a stale tab cannot drop another tab's deletions on its next
   * save. Returns true when the visible state changed.
   */
  applyExternalChanges(changes) {
    if (!changes || typeof changes !== 'object') return false;
    if (changes[STORAGE_KEYS.lastWriter]?.newValue?.id === this.writerId) return false;

    const valueOf = (key) => changes[key]?.newValue;
    let changed = false;
    let shouldApplyActiveProfile = false;

    Object.keys(changes).forEach((key) => {
      if (!key.startsWith(STORAGE_KEYS.faviconEntryPrefix)) return;
      const cacheKey = key.slice(STORAGE_KEYS.faviconEntryPrefix.length);
      const entry = valueOf(key);
      if (entry) this.faviconCache[cacheKey] = entry;
      else delete this.faviconCache[cacheKey];
    });

    if (changes[STORAGE_KEYS.links]) {
      // Merge instead of replacing: a new window that saves before this tab sees the
      // change must not drop the links this tab just added (and vice versa).
      const deletedMap = mergeDeletedMaps(this.deletedMap, valueOf(STORAGE_KEYS.deletedMap));
      this.links = mergeLinkLists(
        this.links,
        normalizeLinks(valueOf(STORAGE_KEYS.links) || []),
        deletedMap
      );
      changed = true;
    }
    if (changes[STORAGE_KEYS.groups]) {
      this.groups = Object.assign({}, this.groups, valueOf(STORAGE_KEYS.groups) || {});
      shouldApplyActiveProfile = true;
    }
    if (changes[STORAGE_KEYS.settings]) {
      this.settings = normalizeSettings(valueOf(STORAGE_KEYS.settings));
      changed = true;
    }
    if (changes[STORAGE_KEYS.profiles]) {
      this.profiles = valueOf(STORAGE_KEYS.profiles) || this.profiles;
      shouldApplyActiveProfile = true;
    }
    if (changes[STORAGE_KEYS.syncProfile]) {
      this.profileId = valueOf(STORAGE_KEYS.syncProfile) || this.profileId;
      shouldApplyActiveProfile = true;
    }
    if (changes[STORAGE_KEYS.deletedMap]) {
      this.deletedMap = mergeDeletedMaps(this.deletedMap, valueOf(STORAGE_KEYS.deletedMap));
    }
    if (changes[STORAGE_KEYS.deletedGroupsMap]) {
      this.deletedGroupsMap = mergeDeletedMaps(
        this.deletedGroupsMap,
        valueOf(STORAGE_KEYS.deletedGroupsMap)
      );
    }
    if (changes[STORAGE_KEYS.groupsCreatedMap]) {
      this.groupsCreatedMap = mergeDeletedMaps(
        this.groupsCreatedMap,
        valueOf(STORAGE_KEYS.groupsCreatedMap)
      );
    }
    const revision = valueOf(STORAGE_KEYS.syncRevision);
    if (changes[STORAGE_KEYS.syncRevision] && Number.isSafeInteger(revision)) {
      this.syncRevision = revision;
    }

    if (shouldApplyActiveProfile) {
      this.applyActiveProfileToGroups();
      changed = true;
    }
    return changed;
  }

  persistCurrentProfile() {
    this.profiles[this.profileId] = getProfileFromState({
      groups: this.groups,
      settings: this.settings
    });
  }

  applyActiveProfileToGroups() {
    const activeProfile = normalizeProfile(
      this.profiles[this.profileId],
      this.groups,
      this.settings
    );
    this.profiles[this.profileId] = activeProfile;
    this.groups.pinned = [...activeProfile.pinned];
    this.groups.selected = activeProfile.selected;
    this.settings = activeProfile.settings;
    this.selectedGroup = this.groups.selected;
  }

  switchProfile(nextProfileId) {
    if (!nextProfileId || nextProfileId === this.profileId) return;
    this.persistCurrentProfile();
    this.profileId = nextProfileId;

    const nextProfile = normalizeProfile(this.profiles[this.profileId], this.groups, this.settings);
    this.profiles[this.profileId] = nextProfile;
    this.groups.pinned = [...nextProfile.pinned];
    this.groups.selected = nextProfile.selected;
    this.settings = nextProfile.settings;
    this.selectedGroup = this.groups.selected;

    this.saveData({ skipAutoSync: true });
    this.onRefreshSettings();
    this.onRender();
  }

  getLinksForGroup(groupName) {
    return this.links.filter((l) => l.parent === groupName).sort((a, b) => a.order - b.order);
  }

  normalizeGroupOrders(...groupNames) {
    const now = Date.now();
    [...new Set(groupNames.filter(Boolean))].forEach((groupName) => {
      assignGroupOrder(this.getLinksForGroup(groupName), now);
    });
  }

  getFallbackSelected(pinned = this.groups.pinned) {
    return this.groups.list.find((g) => !pinned.includes(g)) || this.groups.list[0] || '';
  }

  setSelectedGroup(groupName) {
    this.selectedGroup = groupName;
    this.groups.selected = groupName;
  }

  renameGroupInProfiles(oldName, newName) {
    Object.keys(this.profiles).forEach((id) => {
      const profile = this.profiles[id] || {};
      const pinned = Array.isArray(profile.pinned)
        ? profile.pinned.map((groupName) => (groupName === oldName ? newName : groupName))
        : this.groups.pinned;
      const selected = profile.selected === oldName ? newName : profile.selected;
      this.profiles[id] = normalizeProfile(
        { ...profile, pinned, selected },
        this.groups,
        profile.settings || this.settings
      );
    });
  }

  removeGroupFromProfiles(groupName) {
    Object.keys(this.profiles).forEach((id) => {
      const profile = this.profiles[id] || {};
      const pinned = Array.isArray(profile.pinned)
        ? profile.pinned.filter((name) => name !== groupName)
        : this.groups.pinned;
      const selected = profile.selected === groupName ? '' : profile.selected;
      this.profiles[id] = normalizeProfile(
        { ...profile, pinned, selected },
        this.groups,
        profile.settings || this.settings
      );
    });
  }

  /**
   * Records group-name tombstones so two-way sync drops the names instead of
   * resurrecting them (deletion and rename both funnel through here).
   */
  recordDeletedGroups(...groupNames) {
    const now = Date.now();
    groupNames.filter(Boolean).forEach((groupName) => {
      // Always newer than the name's last creation, even with clock skew.
      this.deletedGroupsMap[groupName] = Math.max(now, (this.groupsCreatedMap[groupName] || 0) + 1);
    });
  }

  /**
   * Stamps group names as (re)created so an older tombstone for the same name
   * (e.g. rename Work → Job → Work) no longer hides the group.
   */
  recordCreatedGroups(...groupNames) {
    const now = Date.now();
    groupNames.filter(Boolean).forEach((groupName) => {
      this.groupsCreatedMap[groupName] = Math.max(now, (this.deletedGroupsMap[groupName] || 0) + 1);
    });
  }

  isGroupAlive(groupName) {
    return isGroupAlive(groupName, this.deletedGroupsMap, this.groupsCreatedMap);
  }

  setEditMode(nextValue) {
    this.isEditMode = !!nextValue;
    document.body.classList.toggle('edit-mode', this.isEditMode);
  }

  reorderLink(draggedId, targetId, targetGroup) {
    const dragged = this.links.find((l) => l._id === draggedId);
    const target = this.links.find((l) => l._id === targetId);
    if (!dragged || !target) return;
    const sourceGroup = dragged.parent;

    if (targetGroup && dragged.parent !== targetGroup) {
      // Moving across groups must bump updatedAt so LWW sync keeps the move.
      dragged.updatedAt = Date.now();
    }
    dragged.parent = targetGroup || target.parent;

    const groupLinks = this.getLinksForGroup(dragged.parent);
    const filtered = groupLinks.filter((l) => l._id !== draggedId);
    const targetIdx = filtered.findIndex((l) => l._id === targetId);

    if (targetIdx !== -1) {
      filtered.splice(targetIdx, 0, dragged);
    } else {
      filtered.push(dragged);
    }

    assignGroupOrder(filtered);
    this.normalizeGroupOrders(sourceGroup, dragged.parent);

    this.saveData();
    this.onRender();
  }

  /** Keyboard reordering: moves a link one slot within its group. */
  moveLink(linkId, delta) {
    const link = this.links.find((item) => item._id === linkId);
    if (!link) return false;
    const siblings = this.getLinksForGroup(link.parent);
    const index = siblings.indexOf(link);
    const next = index + delta;
    if (index === -1 || next < 0 || next >= siblings.length) return false;

    siblings.splice(index, 1);
    siblings.splice(next, 0, link);
    assignGroupOrder(siblings);
    this.saveData();
    this.onRender();
    return true;
  }

  /** Keyboard reordering: moves a group tab (or pinned group) one slot. */
  moveGroup(groupName, delta) {
    const pinned = this.groups.pinned || [];
    if (pinned.includes(groupName)) {
      const index = pinned.indexOf(groupName);
      const next = index + delta;
      if (next < 0 || next >= pinned.length) return false;
      [pinned[index], pinned[next]] = [pinned[next], pinned[index]];
    } else {
      const visible = this.groups.list.filter((name) => !pinned.includes(name));
      const index = visible.indexOf(groupName);
      const next = index + delta;
      if (index === -1 || next < 0 || next >= visible.length) return false;
      const from = this.groups.list.indexOf(groupName);
      const to = this.groups.list.indexOf(visible[next]);
      [this.groups.list[from], this.groups.list[to]] = [
        this.groups.list[to],
        this.groups.list[from]
      ];
      this.groups.orderUpdatedAt = Date.now();
    }
    this.saveData();
    this.onRender();
    return true;
  }

  reorderGroup(draggedName, targetName) {
    const draggedIdx = this.groups.list.indexOf(draggedName);
    const targetIdx = this.groups.list.indexOf(targetName);
    if (draggedIdx === -1 || targetIdx === -1) return;

    this.groups.list.splice(draggedIdx, 1);
    this.groups.list.splice(targetIdx, 0, draggedName);
    this.groups.orderUpdatedAt = Date.now();

    this.saveData();
    this.onRender();
  }

  reorderPinnedGroup(draggedName, targetName) {
    const draggedIdx = this.groups.pinned.indexOf(draggedName);
    const targetIdx = this.groups.pinned.indexOf(targetName);
    if (draggedIdx === -1 || targetIdx === -1) return;

    this.groups.pinned.splice(draggedIdx, 1);
    this.groups.pinned.splice(targetIdx, 0, draggedName);

    this.saveData();
    this.onRender();
  }

  togglePinGroup(groupName) {
    if (!groupName) return;

    if (this.groups.pinned.includes(groupName)) {
      this.groups.pinned = this.groups.pinned.filter((p) => p !== groupName);
      if (this.selectedGroup === groupName || !this.selectedGroup) {
        this.selectedGroup = this.getFallbackSelected();
      }
    } else {
      this.groups.pinned.push(groupName);
      if (this.selectedGroup === groupName) {
        this.selectedGroup = this.getFallbackSelected();
      }
    }

    this.groups.selected = this.selectedGroup;
    this.saveData();
    this.onRender();
  }

  /** Deletes a group with its links; returns a snapshot for restoreGroup (undo). */
  deleteGroup(groupName) {
    if (!groupName || this.groups.list.length <= MIN_GROUP_COUNT) return null;

    const snapshot = {
      name: groupName,
      listIndex: this.groups.list.indexOf(groupName),
      wasSelected: this.selectedGroup === groupName,
      // Whole pin lists: deleting can also reshuffle another profile's pins (normalizeProfile).
      pinnedByProfile: { [this.profileId]: [...this.groups.pinned] },
      links: this.getLinksForGroup(groupName).map((link) => ({ ...link }))
    };
    Object.entries(this.profiles).forEach(([id, profile]) => {
      if (id !== this.profileId && Array.isArray(profile?.pinned)) {
        snapshot.pinnedByProfile[id] = [...profile.pinned];
      }
    });

    const deletedAt = Date.now();
    this.recordDeletedGroups(groupName);
    this.groups.list = this.groups.list.filter((x) => x !== groupName);
    this.groups.pinned = this.groups.pinned.filter((x) => x !== groupName);

    const remaining = [];
    this.links.forEach((link) => {
      if (link.parent === groupName) {
        this.deletedMap[link._id] = deletedAt;
      } else {
        remaining.push(link);
      }
    });
    this.links = remaining;

    if (this.selectedGroup === groupName) {
      this.selectedGroup = this.getFallbackSelected();
    }

    this.groups.selected = this.selectedGroup;
    this.removeGroupFromProfiles(groupName);
    this.saveData();
    this.onRender();
    return snapshot;
  }

  /** Undo for deleteGroup: the group and its links come back newer than their tombstones. */
  restoreGroup(snapshot) {
    const name = snapshot?.name;
    if (!name || this.groups.list.includes(name)) return false;
    const now = Date.now();

    this.recordCreatedGroups(name);
    const listIndex = Math.min(Math.max(snapshot.listIndex, 0), this.groups.list.length);
    this.groups.list.splice(listIndex, 0, name);

    const restorePins = (pinned) => pinned.filter((group) => this.groups.list.includes(group));
    Object.entries(snapshot.pinnedByProfile || {}).forEach(([id, pinned]) => {
      if (!Array.isArray(pinned)) return;
      if (id === this.profileId) {
        this.groups.pinned = restorePins(pinned);
      } else if (this.profiles[id]) {
        this.profiles[id] = { ...this.profiles[id], pinned: restorePins(pinned) };
      }
    });

    const existingIds = new Set(this.links.map((link) => link._id));
    (snapshot.links || []).forEach((link) => {
      if (!link?._id || existingIds.has(link._id)) return;
      delete this.deletedMap[link._id];
      this.links.push({ ...link, parent: name, updatedAt: now });
    });
    if (snapshot.wasSelected) this.setSelectedGroup(name);
    this.groups.selected = this.selectedGroup;

    this.saveData();
    this.onRender();
    return true;
  }

  deleteLink(linkId) {
    if (!linkId) return;
    const target = this.links.find((l) => l._id === linkId);
    if (!target) return;

    const snapshot = { ...target };
    this.deletedMap[linkId] = Date.now();
    this.links = this.links.filter((l) => l._id !== linkId);
    assignGroupOrder(this.getLinksForGroup(target.parent));
    this.saveData();
    this.onRender();
    return snapshot;
  }

  /** Undo for deleteLink: re-adds the link newer than its tombstone. */
  restoreLink(snapshot) {
    if (!snapshot?._id || this.links.some((link) => link._id === snapshot._id)) return false;
    delete this.deletedMap[snapshot._id];

    const parent = this.groups.list.includes(snapshot.parent)
      ? snapshot.parent
      : this.selectedGroup || this.groups.list[0];
    const link = { ...snapshot, parent, updatedAt: Date.now() };
    const siblings = this.getLinksForGroup(parent);
    const position = Math.min(
      Number.isInteger(snapshot.order) ? snapshot.order : siblings.length,
      siblings.length
    );
    siblings.splice(position, 0, link);
    assignGroupOrder(siblings);
    this.links.push(link);
    this.saveData();
    this.onRender();
    return true;
  }

  applyImportedState(imported) {
    if (!imported || typeof imported !== 'object') return;

    this.deletedMap = mergeDeletedMaps(this.deletedMap, imported.deletedMap);
    this.deletedGroupsMap = mergeDeletedMaps(this.deletedGroupsMap, imported.deletedGroupsMap);
    this.groupsCreatedMap = mergeDeletedMaps(this.groupsCreatedMap, imported.groupsCreatedMap);

    const isGroupDeleted = (groupName) => !this.isGroupAlive(groupName);

    // Use additive merge for links/groups so a pull never clobbers local
    // edits that have not yet been pushed (e.g. offline group creation on
    // Quetta). mergeLocalAddsIntoRemote handles LWW for links and union
    // for groups while respecting tombstones.
    if (Array.isArray(imported.links) || Array.isArray(imported.groups?.list)) {
      const merged = mergeLocalAddsIntoRemote(
        {
          links: Array.isArray(imported.links) ? imported.links : this.links,
          groups: imported.groups || this.groups,
          deletedMap: this.deletedMap,
          deletedGroupsMap: this.deletedGroupsMap,
          groupsCreatedMap: this.groupsCreatedMap
        },
        {
          links: this.links,
          groups: this.groups,
          deletedMap: this.deletedMap,
          deletedGroupsMap: this.deletedGroupsMap,
          groupsCreatedMap: this.groupsCreatedMap
        }
      );

      if (Array.isArray(imported.links)) {
        this.links = normalizeLinks(merged.links).filter((link) => {
          const ts = this.deletedMap[link._id];
          return !ts || (link.updatedAt && link.updatedAt > ts);
        });
      }

      if (Array.isArray(imported.groups?.list)) {
        // merged.groups.list is already union-filtered (newer order first); keep it
        this.groups.list = merged.groups.list.filter((name) => !isGroupDeleted(name));
        this.groups.orderUpdatedAt = merged.groups.orderUpdatedAt || 0;
      }
    }

    this.profiles = Object.assign({}, this.profiles, imported.profiles || {});
    const activeProfile = normalizeProfile(
      this.profiles[this.profileId],
      imported.groups || this.groups,
      this.settings
    );
    this.profiles[this.profileId] = activeProfile;
    this.groups.pinned = [...activeProfile.pinned];
    this.groups.selected = activeProfile.selected;
    this.settings = activeProfile.settings;
    this.selectedGroup = this.groups.selected;
  }

  /**
   * Restore A/B: the backup snapshot replaces local state (no merge), and
   * tombstones/stamps are set so the restored data also wins on the cloud and
   * on every other device.
   */
  replaceWithSnapshot(snapshot, cloud = {}) {
    if (!snapshot || typeof snapshot !== 'object') return;
    const restored = buildRestoredState(snapshot, {
      local: {
        links: this.links,
        groups: this.groups,
        deletedMap: this.deletedMap,
        deletedGroupsMap: this.deletedGroupsMap,
        groupsCreatedMap: this.groupsCreatedMap
      },
      cloud
    });

    this.links = normalizeLinks(restored.links);
    this.groups = {
      ...this.groups,
      list: restored.groups.list,
      orderUpdatedAt: restored.groups.orderUpdatedAt
    };
    this.deletedMap = restored.deletedMap;
    this.deletedGroupsMap = restored.deletedGroupsMap;
    this.groupsCreatedMap = restored.groupsCreatedMap;
    this.profiles = Object.assign({}, this.profiles, restored.profiles);

    const activeProfile = normalizeProfile(
      this.profiles[this.profileId],
      { ...this.groups, ...(snapshot.groups || {}), list: this.groups.list },
      this.settings
    );
    this.profiles[this.profileId] = activeProfile;
    this.groups.pinned = [...activeProfile.pinned];
    this.groups.selected = activeProfile.selected;
    this.settings = activeProfile.settings;
    this.selectedGroup = this.groups.selected;
  }
}
