import { DEFAULT_PROFILE_ID } from '../shared/constants/home-defaults.js';
import { deleteRestoreMethods } from './state/delete-restore.js';
import { faviconCacheMethods } from './state/favicon-cache.js';
import { groupMethods } from './state/groups.js';
import { lifecycleMethods } from './state/lifecycle.js';
import { orderingMethods } from './state/ordering.js';
import { profileMethods } from './state/profiles.js';
import { snapshotMethods } from './state/snapshot.js';

function createWriterId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class StateStore {
  constructor() {
    this.links = [];
    this.groups = {};
    this.settings = {};
    this.profiles = {};
    this.profileId = DEFAULT_PROFILE_ID;
    this.selectedGroup = '';
    this.faviconCache = {};
    this.deletedMap = {};
    this.deletedGroupsMap = {};
    this.groupsCreatedMap = {};
    // Identifies this tab's own app-data writes in chrome.storage.onChanged.
    this.writerId = createWriterId();
    // Set when the initial storage read fails: saves stay read-only so
    // placeholder/starter data can never overwrite the real stored data.
    this.storageReadFailed = false;
    this.storageError = '';
    this.isEditMode = false;
    this.syncRevision = null;
    this.dirtyFaviconKeys = new Set();
    this.faviconWriteTimer = null;

    // Callbacks to notify UI coordinator
    this.onRender = () => {};
    this.onRefreshSettings = () => {};
    this.onScheduleSync = () => {};
    this.onSaveError = (message) => console.error('Homepage could not save', message);
  }

  setEditMode(nextValue) {
    this.isEditMode = !!nextValue;
    document.body.classList.toggle('edit-mode', this.isEditMode);
  }
}

// The rest of the API is grouped by job in ./state/*; every module exports plain
// methods that run with `this` bound to a StateStore instance.
Object.assign(
  StateStore.prototype,
  lifecycleMethods,
  faviconCacheMethods,
  profileMethods,
  groupMethods,
  orderingMethods,
  deleteRestoreMethods,
  snapshotMethods
);
