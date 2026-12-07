import { getProfileFromState, normalizeProfile } from '../storage.js';

export const profileMethods = {
  persistCurrentProfile() {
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
  },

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
  },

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
};
