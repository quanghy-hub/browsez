const statusEl = document.getElementById("status");
const mainView = document.getElementById("mainView");
const settingsView = document.getElementById("settingsView");
const sitePanel = document.getElementById("sitePanel");
const addPanel = document.getElementById("addPanel");
const unsupportedPanel = document.getElementById("unsupportedPanel");
const siteHost = document.getElementById("siteHost");
const activeSessionLabel = document.getElementById("activeSessionLabel");
const sessionsEl = document.getElementById("sessions");
const switchBackupRow = document.getElementById("switchBackupRow");
const switchBackupLabel = document.getElementById("switchBackupLabel");
const restoreSwitchBackupBtn = document.getElementById("restoreSwitchBackup");
const activeUrl = document.getElementById("activeUrl");
const addCurrent = document.getElementById("addCurrent");
const toggleSettings = document.getElementById("toggleSettings");
const siteInput = document.getElementById("siteInput");
const addInput = document.getElementById("addInput");
const addActive = document.getElementById("addActive");
const syncWorkerUrl = document.getElementById("syncWorkerUrl");
const syncApiCode = document.getElementById("syncApiCode");
const syncPassphraseInput = document.getElementById("syncPassphrase");
const savePassphraseBtn = document.getElementById("savePassphrase");
const rotatePassphraseBtn = document.getElementById("rotatePassphrase");
const syncPassphraseStatus = document.getElementById("syncPassphraseStatus");
const verifySyncBtn = document.getElementById("verifySync");
const syncPushBtn = document.getElementById("syncPush");
const syncPullBtn = document.getElementById("syncPull");
const syncRestoreA = document.getElementById("syncRestoreA");
const syncRestoreB = document.getElementById("syncRestoreB");
const syncVerifyStatus = document.getElementById("syncVerifyStatus");
const syncStatus = document.getElementById("syncStatus");
const sitesEl = document.getElementById("sites");
const emptyEl = document.getElementById("empty");

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on") && typeof value === "function") {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === "className") {
      el.className = value;
    } else if (key === "style" && typeof value === "object") {
      Object.assign(el.style, value);
    } else if (key === "textContent" || key === "innerText") {
      el.textContent = value;
    } else if (key === "hidden" || key === "disabled" || key === "checked") {
      el[key] = value;
    } else {
      el.setAttribute(key, value);
    }
  }
  for (const child of children) {
    if (typeof child === "string" || typeof child === "number") {
      el.appendChild(document.createTextNode(String(child)));
    } else if (child instanceof Node) {
      el.appendChild(child);
    } else if (Array.isArray(child)) {
      child.forEach((c) => c && el.appendChild(c));
    }
  }
  return el;
}
