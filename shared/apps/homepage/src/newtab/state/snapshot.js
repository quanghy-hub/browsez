import { normalizeLinks, normalizeProfile } from '../storage.js';
import { buildRestoredState, mergeDeletedMaps, mergeLocalAddsIntoRemote } from '../sync-api.js';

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
};
