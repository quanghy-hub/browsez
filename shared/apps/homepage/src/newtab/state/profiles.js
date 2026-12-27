import { getProfileFromState, normalizeProfile } from '../storage.js';

const UNSAFE_PROFILE_IDS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeProfileId(id) {
  return typeof id === 'string' && !!id && !UNSAFE_PROFILE_IDS.has(id);
}

function mappedGroupNames(names, mapFn) {
  return (Array.isArray(names) ? names : []).map(mapFn);
}

export const profileMethods = {
  persistCurrentProfile() {
    if (!isSafeProfileId(this.profileId)) return;
    if (!this.profiles || typeof this.profiles !== 'object') this.profiles = {};
    this.profiles[this.profileId] = getProfileFromState({
      groups: this.groups,
      settings: this.settings
    });
  },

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
  },

  switchProfile(nextProfileId) {
    if (!isSafeProfileId(nextProfileId) || nextProfileId === this.profileId) return;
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
  },

  renameGroupInProfiles(oldName, newName) {
    if (!oldName || !newName) return;
    // Fallback groups with the rename already applied, so a profile without
    // its own pinned list maps the active pinned list oldName -> newName
    // instead of resurrecting the old name (or losing the pin).
    const renamedGroups = {
      ...this.groups,
      list: Array.isArray(this.groups.list)
        ? mappedGroupNames(this.groups.list, (groupName) => (groupName === oldName ? newName : groupName))
        : this.groups.list,
      pinned: Array.isArray(this.groups.pinned)
        ? mappedGroupNames(this.groups.pinned, (groupName) => (groupName === oldName ? newName : groupName))
        : this.groups.pinned
    };
    Object.keys(this.profiles || {}).forEach((id) => {
      if (!isSafeProfileId(id)) return;
      const profile = this.profiles[id] || {};
      const pinned = Array.isArray(profile.pinned)
        ? profile.pinned.map((groupName) => (groupName === oldName ? newName : groupName))
        : renamedGroups.pinned;
      const selected = profile.selected === oldName ? newName : profile.selected;
      this.profiles[id] = normalizeProfile(
        { ...profile, pinned, selected },
        renamedGroups,
        profile.settings || this.settings
      );
    });
  },

  removeGroupFromProfiles(groupName) {
    const remainingGroups = {
      ...this.groups,
      list: Array.isArray(this.groups.list)
        ? this.groups.list.filter((name) => name !== groupName)
        : this.groups.list,
      pinned: Array.isArray(this.groups.pinned)
        ? this.groups.pinned.filter((name) => name !== groupName)
        : this.groups.pinned
    };
    Object.keys(this.profiles || {}).forEach((id) => {
      if (!isSafeProfileId(id)) return;
      const profile = this.profiles[id] || {};
      const pinned = Array.isArray(profile.pinned)
        ? profile.pinned.filter((name) => name !== groupName)
        : remainingGroups.pinned;
      const selected = profile.selected === groupName ? '' : profile.selected;
      this.profiles[id] = normalizeProfile(
        { ...profile, pinned, selected },
        remainingGroups,
        profile.settings || this.settings
      );
    });
  }
};
