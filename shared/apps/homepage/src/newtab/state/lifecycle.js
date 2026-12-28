import { STORAGE_KEYS } from '../../shared/constants/storage-keys.js';
import {
  droppedInvalidLinkIds,
  loadAppData,
  mergeLinkLists,
  normalizeGroups,
  normalizeLinks,
  normalizeProfile,
  normalizeSettings,
  saveAppData
} from '../storage.js';
import { isRemoteFaviconEntry } from './favicon-cache.js';
import { isGroupAlive, mergeDeletedMaps } from '../sync-api.js';
import { saveSyncPending } from '../cloudflare-sync.js';

const UNSAFE_EXTERNAL_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Loading, saving and reacting to app-data written by other tabs. */
export const lifecycleMethods = {
  loadData() {
    const state = {
      links: this.links,
      groups: this.groups,
      settings: this.settings,
      profiles: this.profiles,
      profileId: this.profileId,
      selectedGroup: this.selectedGroup,
      storageReadFailed: this.storageReadFailed,
      storageError: this.storageError
    };
    return loadAppData(state)
      .then(() => {
        this.links = state.links;
        this.groups = state.groups;
        this.settings = state.settings;
        this.profiles = state.profiles;
        this.profileId = state.profileId;
        this.selectedGroup = state.selectedGroup;
        this.deletedMap = state.deletedMap || {};
        this.deletedGroupsMap = state.deletedGroupsMap || {};
        this.groupsCreatedMap = state.groupsCreatedMap || {};
        // Propagate a failed initial read: saveData checks this flag and
        // refuses to overwrite storage with placeholder data.
        this.storageReadFailed = !!state.storageReadFailed;
        this.storageError = state.storageError || '';
        if (this.storageReadFailed) this.onSaveError(this.storageError || 'storage read failed');
      })
      .catch((error) => {
        this.storageReadFailed = true;
        this.storageError = error?.message || String(error || 'storage read failed');
        this.onSaveError(this.storageError);
      });
  },

  // Returns false when the save is blocked (failed initial read) and true
  // when the write was dispatched; async quota/write failures still surface
  // via onSaveError. Callers gate cloud pushes on this instead of pushing
  // placeholder state derived from a failed read.
  saveData(options = {}) {
    if (this.storageReadFailed) {
      // Read-only until a reload succeeds: neither local storage nor the
      // cloud sync may be overwritten with placeholder state.
      this.onSaveError(this.storageError || 'storage read failed');
      return false;
    }
    // Cheap write-start snapshot for the applyMerged guard below: shallow
    // copies of the collections this write is about to merge/prune.
    const snapshotForGuard = () => ({
      links: Array.isArray(this.links) ? [...this.links] : this.links,
      groupsList: Array.isArray(this.groups?.list) ? [...this.groups.list] : this.groups?.list,
      groupsPinned: Array.isArray(this.groups?.pinned)
        ? [...this.groups.pinned]
        : this.groups?.pinned,
      groupsSelected: this.groups?.selected,
      profiles: this.profiles && typeof this.profiles === 'object' ? { ...this.profiles } : this.profiles
    });
    const shallowArrayEqual = (a, b) => {
      if (!Array.isArray(a) || !Array.isArray(b)) return a === b;
      return a.length === b.length && a.every((value, index) => value === b[index]);
    };
    const shallowObjectEqual = (a, b) => {
      if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return a === b;
      const keysA = Object.keys(a);
      return (
        keysA.length === Object.keys(b).length && keysA.every((key) => a[key] === b[key])
      );
    };
    // True when nothing changed in memory while this write was in flight.
    // Edits mutate the same arrays/objects in place or replace them via an
    // external-change merge, so any difference means applying the
    // write-start merged snapshot would silently drop those edits.
    const unchangedSince = (snap) =>
      snap &&
      shallowArrayEqual(this.links, snap.links) &&
      shallowArrayEqual(this.groups?.list, snap.groupsList) &&
      shallowArrayEqual(this.groups?.pinned, snap.groupsPinned) &&
      this.groups?.selected === snap.groupsSelected &&
      shallowObjectEqual(this.profiles, snap.profiles);
    let writeSnapshot = null;
    const write = () => {
      writeSnapshot = snapshotForGuard();
      return saveAppData(
        {
          links: this.links,
          groups: this.groups,
          settings: this.settings,
          profiles: this.profiles,
          profileId: this.profileId,
          selectedGroup: this.selectedGroup,
          storageReadFailed: this.storageReadFailed,
          storageError: this.storageError,
          deletedMap: this.deletedMap,
          deletedGroupsMap: this.deletedGroupsMap,
          groupsCreatedMap: this.groupsCreatedMap
        },
        this.writerId
      );
    };
    // A failed write (storage full) is retried once after dropping icons of
    // deleted links; if it still fails the UI is told instead of losing edits silently.
    const applyMerged = (result, snap) => {
      if (!result?.merged) return;
      this.deletedMap = mergeDeletedMaps(this.deletedMap, result.merged.deletedMap);
      this.deletedGroupsMap = mergeDeletedMaps(
        this.deletedGroupsMap,
        result.merged.deletedGroupsMap
      );
      this.groupsCreatedMap = mergeDeletedMaps(
        this.groupsCreatedMap,
        result.merged.groupsCreatedMap
      );
      // Tombstone maps merge above unconditionally (union is safe). The
      // collections below come from this write's start snapshot, though:
      // overwriting them when edits landed during the async flight would
      // revert those edits in memory. Skip the overwrite in that case —
      // the edits' own queued save carries the newer state.
      if (!unchangedSince(snap)) return;
      // Apply the pruned collections the write merged with stored state
      // (tombstoned groups/links/profiles/selection) now, not on reload.
      if (Array.isArray(result.merged.links)) this.links = result.merged.links;
      if (result.merged.groups && typeof result.merged.groups === 'object') {
        this.groups = result.merged.groups;
        if (typeof result.merged.groups.selected === 'string') {
          this.selectedGroup = result.merged.groups.selected;
        }
      }
      if (result.merged.profiles && typeof result.merged.profiles === 'object') {
        this.profiles = result.merged.profiles;
      }
    };
    const firstSnapshotPromise = write();
    const firstSnapshot = writeSnapshot;
    firstSnapshotPromise.then((result) => {
      if (result?.ok !== false) {
        applyMerged(result, firstSnapshot);
        return;
      }
      this.collectFaviconGarbage({ force: true }, () => {
        const retryPromise = write();
        const retrySnapshot = writeSnapshot;
        retryPromise.then((retry) => {
          if (retry?.ok === false) this.onSaveError(retry.error);
          else applyMerged(retry, retrySnapshot);
        });
      });
    });
    if (!options.skipAutoSync) {
      // Remember that the cloud may be stale until a push confirms otherwise,
      // so a reload/kill before the debounce fires cannot silently lose edits.
      saveSyncPending(true);
      this.onScheduleSync();
    }
    return true;
  },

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
      if (UNSAFE_EXTERNAL_KEYS.has(cacheKey) || !cacheKey) return;
      const entry = valueOf(key);
      // Validate with the same rules as the local cache load: never accept
      // arbitrary oversized, svg, or non-image entries from another tab.
      if (isRemoteFaviconEntry(entry)) this.faviconCache[cacheKey] = entry;
      else delete this.faviconCache[cacheKey];
    });

    if (changes[STORAGE_KEYS.links]) {
      // Merge instead of replacing: a new window that saves before this tab sees the
      // change must not drop the links this tab just added (and vice versa).
      const deletedMap = mergeDeletedMaps(this.deletedMap, valueOf(STORAGE_KEYS.deletedMap));
      // Tombstone links dropped for unusable URLs so the drop propagates
      // instead of resurrecting from this tab on its next save.
      const withDrops = mergeDeletedMaps(
        deletedMap,
        droppedInvalidLinkIds(valueOf(STORAGE_KEYS.links) || []),
        droppedInvalidLinkIds(this.links)
      );
      Object.assign(deletedMap, withDrops);
      this.deletedMap = deletedMap;
      this.links = mergeLinkLists(
        this.links,
        normalizeLinks(valueOf(STORAGE_KEYS.links) || []),
        deletedMap
      );
      changed = true;
    }
    if (changes[STORAGE_KEYS.groups]) {
      // Union with local groups like saveAppData: another tab may have added a
      // group this tab has not pushed yet.
      const incomingGroups = valueOf(STORAGE_KEYS.groups) || {};
      const deletedGroupsMap = mergeDeletedMaps(
        this.deletedGroupsMap,
        valueOf(STORAGE_KEYS.deletedGroupsMap)
      );
      const groupsCreatedMap = mergeDeletedMaps(
        this.groupsCreatedMap,
        valueOf(STORAGE_KEYS.groupsCreatedMap)
      );
      const localOrderAt = this.groups.orderUpdatedAt || 0;
      const incomingOrderAt = incomingGroups.orderUpdatedAt || 0;
      const [primaryList, secondaryList] =
        localOrderAt > incomingOrderAt
          ? [this.groups.list || [], incomingGroups.list || []]
          : [incomingGroups.list || [], this.groups.list || []];
      const groupList = [];
      [...primaryList, ...secondaryList].forEach((name) => {
        if (typeof name !== 'string' || groupList.includes(name)) return;
        if (!isGroupAlive(name, deletedGroupsMap, groupsCreatedMap)) return;
        groupList.push(name);
      });
      this.deletedGroupsMap = deletedGroupsMap;
      this.groupsCreatedMap = groupsCreatedMap;
      this.groups = normalizeGroups(
        {
          ...this.groups,
          ...incomingGroups,
          list: groupList,
          orderUpdatedAt: Math.max(localOrderAt, incomingOrderAt)
        },
        this.groups
      );
      shouldApplyActiveProfile = true;
    }
    if (changes[STORAGE_KEYS.settings]) {
      this.settings = normalizeSettings(valueOf(STORAGE_KEYS.settings));
      changed = true;
    }
    if (changes[STORAGE_KEYS.profiles]) {
      const incomingProfiles = valueOf(STORAGE_KEYS.profiles);
      const mergedProfiles = { ...(this.profiles || {}) };
      if (
        incomingProfiles &&
        typeof incomingProfiles === 'object' &&
        !Array.isArray(incomingProfiles)
      ) {
        Object.entries(incomingProfiles).forEach(([id, profile]) => {
          if (UNSAFE_EXTERNAL_KEYS.has(id) || !id) return;
          mergedProfiles[id] = normalizeProfile(profile, this.groups, this.settings);
        });
      }
      this.profiles = mergedProfiles;
      shouldApplyActiveProfile = true;
    }
    if (changes[STORAGE_KEYS.syncProfile]) {
      const nextProfileId = valueOf(STORAGE_KEYS.syncProfile);
      if (
        typeof nextProfileId === 'string' &&
        nextProfileId &&
        !UNSAFE_EXTERNAL_KEYS.has(nextProfileId)
      ) {
        this.profileId = nextProfileId;
      }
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
    if (
      changes[STORAGE_KEYS.syncRevision] &&
      Number.isSafeInteger(revision) &&
      revision >= (Number.isSafeInteger(this.syncRevision) ? this.syncRevision : 0)
    ) {
      this.syncRevision = revision;
    }

    if (shouldApplyActiveProfile) {
      this.applyActiveProfileToGroups();
      this.normalizeSelectedGroup();
      changed = true;
    }
    return changed;
  }
};
