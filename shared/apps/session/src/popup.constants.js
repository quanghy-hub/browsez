// The sync credential (apiCode) is persisted to chrome.storage.local at
// save time so it survives a browser restart; chrome.storage.session is
// only a legacy fallback for older installs (readers migrate it to local).
const PACS_TOUCH_SCROLL_SPEED_KEY = "pacsTouchScrollSpeed";

const SYNC_KEYS = {
  workerUrl: "syncWorkerUrl",
  apiCode: "syncApiCode",
  profile: "syncProfile",
  ready: "syncReady",
  readyProfiles: "syncReadyProfiles",
  revision: "syncRevision",
  status: "syncStatusText",
  statusType: "syncStatusType",
  verifyStatus: "syncVerifyStatusText",
  verifyStatusType: "syncVerifyStatusType",
};
