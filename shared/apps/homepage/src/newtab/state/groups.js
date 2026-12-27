import { isGroupAlive } from '../sync-api.js';

const UNSAFE_GROUP_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeGroupName(groupName) {
  return typeof groupName === 'string' && !!groupName && !UNSAFE_GROUP_NAMES.has(groupName);
}

function mapValue(map, key) {
  return map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : 0;
}

/** Group bookkeeping: selection fallback, name tombstones and pinning. */
export const groupMethods = {
  getFallbackSelected(pinned = this.groups.pinned) {
    const safePinned = Array.isArray(pinned) ? pinned : [];
    const list = Array.isArray(this.groups.list) ? this.groups.list : [];
    return list.find((g) => !safePinned.includes(g)) || list[0] || '';
  },

  setSelectedGroup(groupName) {
    this.selectedGroup = groupName;
    this.groups.selected = groupName;
  },

  /** Bumps the group-order clock whenever groups.list changes (create/rename/delete/reorder). */
  stampGroupOrder() {
    this.groups.orderUpdatedAt = Math.max(Date.now(), (this.groups.orderUpdatedAt || 0) + 1);
  },

  /** Keeps selectedGroup and the active profile valid after groups.list is pruned/merged. */
  normalizeSelectedGroup() {
    const list = Array.isArray(this.groups.list) ? this.groups.list : [];
    const pinned = Array.isArray(this.groups.pinned)
      ? this.groups.pinned.filter((g) => list.includes(g))
      : [];
    this.groups.pinned = pinned;
    if (!list.includes(this.selectedGroup)) {
      this.selectedGroup = this.getFallbackSelected(pinned);
    }
    this.groups.selected = this.selectedGroup;
    if (this.profiles && this.profiles[this.profileId]) {
      this.profiles[this.profileId] = {
        ...this.profiles[this.profileId],
        pinned: [...pinned],
        selected: this.selectedGroup
      };
    }
    return this.selectedGroup;
  },

  /**
   * Records group-name tombstones so two-way sync drops the names instead of
   * resurrecting them (deletion and rename both funnel through here).
   */
  recordDeletedGroups(...groupNames) {
    const now = Date.now();
    groupNames.filter(isSafeGroupName).forEach((groupName) => {
      if (!this.deletedGroupsMap || typeof this.deletedGroupsMap !== 'object') {
        this.deletedGroupsMap = {};
      }
      // Always newer than the name's last creation, even with clock skew.
      this.deletedGroupsMap[groupName] = Math.max(now, mapValue(this.groupsCreatedMap, groupName) + 1);
    });
  },

  /**
   * Stamps group names as (re)created so an older tombstone for the same name
   * (e.g. rename Work → Job → Work) no longer hides the group.
   */
  recordCreatedGroups(...groupNames) {
    const now = Date.now();
    groupNames.filter(isSafeGroupName).forEach((groupName) => {
      if (!this.groupsCreatedMap || typeof this.groupsCreatedMap !== 'object') {
        this.groupsCreatedMap = {};
      }
      this.groupsCreatedMap[groupName] = Math.max(now, mapValue(this.deletedGroupsMap, groupName) + 1);
    });
  },

  isGroupAlive(groupName) {
    return isGroupAlive(groupName, this.deletedGroupsMap, this.groupsCreatedMap);
  },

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
};
