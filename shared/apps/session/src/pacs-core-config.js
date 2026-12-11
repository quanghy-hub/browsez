// Android browsers default to the mobile profile; desktop keeps macos.
globalThis.BrowsezPacsCoreConfig = {
  DEFAULT_PROFILE_ID: /Android/i.test(globalThis.navigator?.userAgent || "")
    ? "mobile"
    : "macos",
};
