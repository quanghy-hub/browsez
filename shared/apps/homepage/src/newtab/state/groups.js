import { isGroupAlive } from '../sync-api.js';

/** Group bookkeeping: selection fallback, name tombstones and pinning. */
export const groupMethods = {
  getFallbackSelected(pinned = this.groups.pinned) {
    return this.groups.list.find((g) => !pinned.includes(g)) || this.groups.list[0] || '';
  },

  setSelectedGroup(groupName) {
    this.selectedGroup = groupName;
    this.groups.selected = groupName;
  },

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
  },

  /**
   * Stamps group names as (re)created so an older tombstone for the same name
   * (e.g. rename Work → Job → Work) no longer hides the group.
   */
  recordCreatedGroups(...groupNames) {
    const now = Date.now();
    groupNames.filter(Boolean).forEach((groupName) => {
      this.groupsCreatedMap[groupName] = Math.max(now, (this.deletedGroupsMap[groupName] || 0) + 1);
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
