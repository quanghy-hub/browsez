import { STORAGE_KEYS } from '../../shared/constants/storage-keys.js';
import {
  loadAppData,
  mergeLinkLists,
  normalizeLinks,
  normalizeSettings,
  saveAppData
} from '../storage.js';
import { mergeDeletedMaps } from '../sync-api.js';
import { saveSyncPending } from '../cloudflare-sync.js';

/** Loading, saving and reacting to app-data written by other tabs. */
export const lifecycleMethods = {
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
  },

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
    const applyMerged = (result) => {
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
    };
    write().then((result) => {
      if (result?.ok !== false) {
        applyMerged(result);
        return;
      }
      this.collectFaviconGarbage({ force: true }, () => {
        write().then((retry) => {
          if (retry?.ok === false) this.onSaveError(retry.error);
          else applyMerged(retry);
        });
      });
    });
    if (!options.skipAutoSync) {
      // Remember that the cloud may be stale until a push confirms otherwise,
      // so a reload/kill before the debounce fires cannot silently lose edits.
      saveSyncPending(true);
      this.onScheduleSync();
    }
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
    if (
      changes[STORAGE_KEYS.syncRevision] &&
      Number.isSafeInteger(revision) &&
      revision >= (Number.isSafeInteger(this.syncRevision) ? this.syncRevision : 0)
    ) {
      this.syncRevision = revision;
    }

    if (shouldApplyActiveProfile) {
      this.applyActiveProfileToGroups();
      changed = true;
    }
    return changed;
  }
};
