function setBusy(isBusy) {
  try {
    document.querySelector?.(".popup")?.setAttribute("aria-busy", String(Boolean(isBusy)));
  } catch {
    // aria-busy is advisory; disabling the controls below is the contract.
  }
  document.querySelectorAll("button, input").forEach((element) => {
    if (isBusy) {
      element.dataset.busyDisabled = element.disabled ? "true" : "false";
      element.disabled = true;
      return;
    }
    if (!("busyDisabled" in element.dataset)) {
      return;
    }
    element.disabled = element.dataset.busyDisabled === "true";
    delete element.dataset.busyDisabled;
  });
}

function setStatus(message, type = "", action = null) {
  statusEl.textContent = "";
  statusEl.className = type ? `status ${type}` : "status";
  if (message) {
    const text = document.createElement("span");
    text.textContent = message;
    statusEl.append(text);
  }
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = action.label;
    button.addEventListener("click", action.handler);
    statusEl.append(button);
  }
}

function setSyncStatus(msg, type = "") {
  syncStatus.textContent = msg;
  syncStatus.className = "sync-status" + (type ? " " + type : "");
  chrome.storage.local.set({
    [SYNC_KEYS.status]: msg,
    [SYNC_KEYS.statusType]: type,
  });
}

function setSyncVerifyStatus(msg, type = "") {
  syncVerifyStatus.textContent = msg;
  syncVerifyStatus.className = "sync-status" + (type ? " " + type : "");
  chrome.storage.local.set({
    [SYNC_KEYS.verifyStatus]: msg,
    [SYNC_KEYS.verifyStatusType]: type,
  });
}

function restoreSyncStatuses(savedSync) {
  if (savedSync[SYNC_KEYS.status]) {
    syncStatus.textContent = savedSync[SYNC_KEYS.status];
    syncStatus.className =
      "sync-status" +
      (savedSync[SYNC_KEYS.statusType]
        ? " " + savedSync[SYNC_KEYS.statusType]
        : "");
  }
  if (savedSync[SYNC_KEYS.verifyStatus]) {
    syncVerifyStatus.textContent = savedSync[SYNC_KEYS.verifyStatus];
    syncVerifyStatus.className =
      "sync-status" +
      (savedSync[SYNC_KEYS.verifyStatusType]
        ? " " + savedSync[SYNC_KEYS.verifyStatusType]
        : "");
  }
}
