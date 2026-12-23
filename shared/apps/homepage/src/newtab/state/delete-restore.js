import { assignGroupOrder } from './ordering.js';

// The UI relies on at least one pinned + one unpinned group to stay navigable.
const MIN_GROUP_COUNT = 2;

/** Deleting links/groups and the undo (restore) that reverses each. */
export const deleteRestoreMethods = {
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
  },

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
      const deletedAt = this.deletedMap[link._id] || 0;
      const restoredAt = Math.max(now, deletedAt + 1);
      delete this.deletedMap[link._id];
      this.links.push({ ...link, parent: name, updatedAt: restoredAt });
    });
    if (snapshot.wasSelected) this.setSelectedGroup(name);
    this.groups.selected = this.selectedGroup;

    this.saveData();
    this.onRender();
    return true;
  },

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
  },

  /** Undo for deleteLink: re-adds the link newer than its tombstone. */
  restoreLink(snapshot) {
    if (!snapshot?._id || this.links.some((link) => link._id === snapshot._id)) return false;
    const deletedAt = this.deletedMap[snapshot._id] || 0;
    const restoredAt = Math.max(Date.now(), deletedAt + 1);
    delete this.deletedMap[snapshot._id];

    const parent = this.groups.list.includes(snapshot.parent)
      ? snapshot.parent
      : this.selectedGroup || this.groups.list[0];
    const link = { ...snapshot, parent, updatedAt: restoredAt };
    const siblings = this.getLinksForGroup(parent);
    const position = Math.max(
      0,
      Math.min(
        Number.isInteger(snapshot.order) ? snapshot.order : siblings.length,
        siblings.length
      )
    );
    siblings.splice(position, 0, link);
    assignGroupOrder(siblings);
    this.links.push(link);
    this.saveData();
    this.onRender();
    return true;
  }
};
