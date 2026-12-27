import { assignGroupOrder } from './ordering.js';

// The UI relies on at least one pinned + one unpinned group to stay navigable.
const MIN_GROUP_COUNT = 2;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeKey(key) {
  return typeof key === 'string' && !!key && !UNSAFE_KEYS.has(key);
}

function tombstoneOf(map, key) {
  return map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] || 0 : 0;
}

/** Deleting links/groups and the undo (restore) that reverses each. */
export const deleteRestoreMethods = {
  /** Deletes a group with its links; returns a snapshot for restoreGroup (undo). */
  deleteGroup(groupName) {
    if (!isSafeKey(groupName) || !Array.isArray(this.groups.list) || this.groups.list.length <= MIN_GROUP_COUNT) return null;

    const pinnedByProfile = Object.create(null);
    if (isSafeKey(this.profileId)) pinnedByProfile[this.profileId] = [...this.groups.pinned];
    const snapshot = {
      name: groupName,
      listIndex: this.groups.list.indexOf(groupName),
      wasSelected: this.selectedGroup === groupName,
      // Whole pin lists: deleting can also reshuffle another profile's pins (normalizeProfile).
      pinnedByProfile,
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
    this.stampGroupOrder();

    const remaining = [];
    this.links.forEach((link) => {
      if (link.parent === groupName) {
        if (isSafeKey(link._id)) this.deletedMap[link._id] = deletedAt;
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
    if (!isSafeKey(name) || this.groups.list.includes(name)) return false;
    const now = Date.now();

    this.recordCreatedGroups(name);
    const listIndex = Math.min(Math.max(snapshot.listIndex, 0), this.groups.list.length);
    this.groups.list.splice(listIndex, 0, name);
    this.stampGroupOrder();

    const restorePins = (pinned) => pinned.filter((group) => this.groups.list.includes(group));
    Object.entries(snapshot.pinnedByProfile || {}).forEach(([id, pinned]) => {
      if (!isSafeKey(id) || !Array.isArray(pinned)) return;
      if (id === this.profileId) {
        this.groups.pinned = restorePins(pinned);
      } else if (Object.prototype.hasOwnProperty.call(this.profiles, id) && this.profiles[id]) {
        this.profiles[id] = { ...this.profiles[id], pinned: restorePins(pinned) };
      }
    });

    const existingIds = new Set(this.links.map((link) => link._id));
    (snapshot.links || []).forEach((link) => {
      if (!link?._id || existingIds.has(link._id)) return;
      const deletedAt = tombstoneOf(this.deletedMap, link._id);
      const restoredAt = Math.max(now, deletedAt + 1);
      if (Object.prototype.hasOwnProperty.call(this.deletedMap, link._id)) {
        delete this.deletedMap[link._id];
      }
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
    if (isSafeKey(linkId)) this.deletedMap[linkId] = Date.now();
    this.links = this.links.filter((l) => l._id !== linkId);
    assignGroupOrder(this.getLinksForGroup(target.parent));
    this.saveData();
    this.onRender();
    return snapshot;
  },

  /** Undo for deleteLink: re-adds the link newer than its tombstone. */
  restoreLink(snapshot) {
    if (!snapshot?._id || this.links.some((link) => link._id === snapshot._id)) return false;
    // The restored link must land in a group that actually exists and is
    // alive; a stale selection (or a deleted original group) would leave
    // an invisible orphan. Fall back to the first live group, else bail
    // out without touching the tombstone.
    const liveList = (Array.isArray(this.groups.list) ? this.groups.list : []).filter(
      (name) =>
        isSafeKey(name) &&
        (typeof this.isGroupAlive !== 'function' || this.isGroupAlive(name))
    );
    const parent =
      liveList.find((name) => name === snapshot.parent) ||
      liveList.find((name) => name === this.selectedGroup) ||
      liveList[0];
    if (!parent) return false;
    const deletedAt = tombstoneOf(this.deletedMap, snapshot._id);
    const restoredAt = Math.max(Date.now(), deletedAt + 1);
    if (Object.prototype.hasOwnProperty.call(this.deletedMap, snapshot._id)) {
      delete this.deletedMap[snapshot._id];
    }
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
