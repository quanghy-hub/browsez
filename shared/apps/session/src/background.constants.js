const STORAGE_KEY = "sessionSwitcherState";
const DEFAULT_SESSION_COUNT = 2;

const SYNC_WORKER_URL_KEY = "syncWorkerUrl";
const SYNC_API_CODE_KEY = "syncApiCode";
const SYNC_PROFILE_KEY = "syncProfile";
const SYNC_READY_KEY = "syncReady";
const SYNC_READY_PROFILES_KEY = "syncReadyProfiles";
const SYNC_REVISION_KEY = "syncRevision";
const SYNC_STATUS_KEY = "syncStatusText";
const SYNC_STATUS_TYPE_KEY = "syncStatusType";
const SYNC_SITE_VOLUMES_KEY = "siteVolumes";
const PROFILES_KEY = "sessionSwitcherProfiles";
const SYNC_APP_ID = "session-switcher";

// Android browsers default to the mobile profile; desktop keeps macos.
const DEFAULT_PROFILE_ID = /Android/i.test(globalThis.navigator?.userAgent || "")
  ? "mobile"
  : "macos";
const PROFILE_IDS = ["window", "macos", "mobile"];

const AUTO_SYNC_DELAY_MS = 2000;
const AUTO_SYNC_BACKOFF_BASE_MS = 15000;
const AUTO_SYNC_BACKOFF_MAX_MS = 600000;
const SYNC_BACKOFF_KEY = "syncBackoff";
