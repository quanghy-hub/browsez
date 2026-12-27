import { normalizeLinks, normalizeProfile } from '../storage.js';
import { buildRestoredState, mergeDeletedMaps, mergeLocalAddsIntoRemote } from '../sync-api.js';

const UNSAFE_PROFILE_IDS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(object, key) {
  return isPlainObject(object) && Object.prototype.hasOwnProperty.call(object, key);
}

/** Copies profiles per-id, skipping unsafe ids instead of assigning them. */
function safeProfileEntries(value) {
  const out = {};
  if (!isPlainObject(value)) return out;
  Object.entries(value).forEach(([id, profile]) => {
    if (!id || UNSAFE_PROFILE_IDS.has(id)) return;
    out[id] = profile;
  });
  return out;
}

/**
 * Active-profile candidate from an imported/restored snapshot, field by
 * field: `profiles[activeId]` wins, then the export-format `profile`, then
 * `groups.pinned`/`groups.selected`/`settings` carried at the top level.
 * Fields the snapshot does not carry stay undefined so the caller can fall
 * back to local values deterministically.
 */
function snapshotActiveCandidate(source, profilesById, profileId) {
  const candidate = {};
  const fromGroups = (key) => {
    if (hasOwn(source?.groups, key)) candidate[key] = source.groups[key];
  };
  fromGroups('pinned');
  fromGroups('selected');
  if (hasOwn(source, 'settings')) candidate.settings = source.settings;
  if (isPlainObject(source?.profile)) {
    if (hasOwn(source.profile, 'pinned')) candidate.pinned = source.profile.pinned;
    if (hasOwn(source.profile, 'selected')) candidate.selected = source.profile.selected;
    if (hasOwn(source.profile, 'settings')) candidate.settings = source.profile.settings;
  }
  const byId = profilesById?.[profileId];
  if (isPlainObject(byId)) {
    if (hasOwn(byId, 'pinned')) candidate.pinned = byId.pinned;
    if (hasOwn(byId, 'selected')) candidate.selected = byId.selected;
    if (hasOwn(byId, 'settings')) candidate.settings = byId.settings;
  }
  return candidate;
}

function hasCandidateValues(candidate) {
  return (
    candidate.pinned !== undefined || candidate.selected !== undefined || candidate.settings !== undefined
  );
}

export const snapshotMethods = {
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
          const ts = Object.prototype.hasOwnProperty.call(this.deletedMap, link._id)
            ? this.deletedMap[link._id]
            : undefined;
          return !ts || (link.updatedAt && link.updatedAt > ts);
        });
      }

      if (Array.isArray(imported.groups?.list)) {
        // merged.groups.list is already union-filtered (newer order first); keep it
        this.groups.list = merged.groups.list.filter((name) => !isGroupDeleted(name));
        this.groups.orderUpdatedAt = merged.groups.orderUpdatedAt || 0;
      }
    }

    const importedProfiles = safeProfileEntries(imported.profiles);
    this.profiles = { ...this.profiles, ...importedProfiles };
    // Snapshot-carried active profile fields win over stale local ones,
    // field by field; anything the snapshot omits keeps the local value.
    const candidate = snapshotActiveCandidate(imported, importedProfiles, this.profileId);
    const localActive = isPlainObject(this.profiles[this.profileId]) ? this.profiles[this.profileId] : {};
    const activeSource = hasCandidateValues(candidate) ? { ...localActive, ...candidate } : localActive;
    const activeProfile = normalizeProfile(
      activeSource,
      {
        ...this.groups,
        pinned: candidate.pinned !== undefined ? candidate.pinned : this.groups.pinned,
        selected: candidate.selected !== undefined ? candidate.selected : this.groups.selected
      },
      candidate.settings !== undefined ? candidate.settings : this.settings
    );
    this.profiles[this.profileId] = activeProfile;
    this.groups.pinned = [...activeProfile.pinned];
    this.groups.selected = activeProfile.selected;
    this.settings = activeProfile.settings;
    this.selectedGroup = this.groups.selected;
    this.normalizeSelectedGroup();
  },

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
    const restoredProfiles = safeProfileEntries(restored.profiles);
    this.profiles = { ...this.profiles, ...restoredProfiles };

    // The snapshot's pin/selected/settings win deterministically over stale
    // local values whenever the snapshot carries them (in `profiles`, in
    // the export-format `profile`, or in `groups`/`settings`).
    const candidate = snapshotActiveCandidate(snapshot, restoredProfiles, this.profileId);
    const localActive = isPlainObject(this.profiles[this.profileId]) ? this.profiles[this.profileId] : {};
    const activeSource = hasCandidateValues(candidate) ? { ...localActive, ...candidate } : localActive;
    const activeProfile = normalizeProfile(
      activeSource,
      {
        ...this.groups,
        ...(isPlainObject(snapshot.groups) ? snapshot.groups : {}),
        list: this.groups.list,
        pinned: candidate.pinned !== undefined ? candidate.pinned : this.groups.pinned,
        selected: candidate.selected !== undefined ? candidate.selected : this.groups.selected
      },
      candidate.settings !== undefined ? candidate.settings : this.settings
    );
    this.profiles[this.profileId] = activeProfile;
    this.groups.pinned = [...activeProfile.pinned];
    this.groups.selected = activeProfile.selected;
    this.settings = activeProfile.settings;
    this.selectedGroup = this.groups.selected;
  }
};
