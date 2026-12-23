function render() {
  mainView.hidden = settingsOpen;
  settingsView.hidden = !settingsOpen;
  toggleSettings.classList.toggle("active", settingsOpen);
  toggleSettings.setAttribute("aria-expanded", String(settingsOpen));
  renderMainView();
  renderSettingsView();
}

function renderMainView() {
  sitePanel.hidden = true;
  addPanel.hidden = true;
  unsupportedPanel.hidden = true;
  sessionsEl.textContent = "";

  if (!activeInfo.normalized) {
    unsupportedPanel.hidden = false;
    return;
  }

  if (!activeInfo.site) {
    activeUrl.textContent = activeInfo.normalized.host;
    addPanel.hidden = false;
    return;
  }

  sitePanel.hidden = false;
  siteHost.textContent = activeInfo.site.host;
  activeSessionLabel.textContent =
    activeInfo.site.activeSlot === null
      ? "No active session marker. Save or switch a slot to mark it active."
      : `Current marker: ${activeInfo.site.sessions[activeInfo.site.activeSlot]?.name || "Unknown session"}`;

  const backup = activeInfo.switchBackup;
  switchBackupRow.hidden = !backup;
  if (backup) {
    switchBackupLabel.textContent = `Login before the last switch (${backup.cookies} cookies, ${formatDate(backup.savedAt)})`;
  }

  sessionsEl.append(
    createPacsViewerControls(activeInfo.site),
    ...activeInfo.site.sessions.map((session, index) =>
      createSessionRow(session, index),
    ),
    createAddSessionButton(activeInfo.site.id),
  );
}

function renderSettingsView() {
  sitesEl.textContent = "";
  emptyEl.hidden = state.sites.length > 0;
  state.sites.forEach((site) => sitesEl.append(createSiteCard(site)));
}

function createSessionRow(session, index) {
  const isActive = activeInfo.site.activeSlot === index;
  const hasData = sessionHasData(session);

  return h(
    "div",
    { className: isActive ? "session active-session" : "session" },
    h(
      "div",
      { className: "session-top" },
      h(
        "div",
        {},
        renamingSlot === index
          ? createSessionNameEditor(activeInfo.site.id, index, session.name)
          : h("div", { className: "session-name" }, session.name),
        h(
          "div",
          { className: "muted" },
          hasData
            ? `${formatSessionCounts(session)}, saved ${formatDate(session.updatedAt)}`
            : "Empty slot",
        ),
      ),
      isActive ? h("span", { className: "active-badge" }, "Active") : null,
    ),
    h(
      "div",
      { className: "session-actions" },
      h(
        "button",
        {
          className: "primary",
          "aria-label": `Switch to session ${session.name}`,
          title: "Switch to this session in the current tab",
          disabled: !hasData,
          onclick: () => runSessionAction("applySession", index, "current"),
        },
        "Switch",
      ),
      h(
        "button",
        {
          "aria-label": `Open session ${session.name} in a new tab`,
          title:
            "Open this session in a new tab. Normal tabs share cookies, so other tabs of this site switch too.",
          disabled: !hasData,
          onclick: () => runSessionAction("applySession", index, "normal"),
        },
        "Open",
      ),
      h(
        "button",
        {
          "aria-label": `Open session ${session.name} in a private window`,
          title: "Open this session in an incognito window",
          disabled: !hasData,
          onclick: () => runSessionAction("applySession", index, "incognito"),
        },
        "Private",
      ),
      h(
        "button",
        {
          title: "Save the current tab into this session",
          onclick: () => runSessionAction("saveSession", index),
        },
        "Save",
      ),
      h(
        "button",
        {
          onclick: () => startRenamingSession(index),
        },
        renamingSlot === index ? "Editing" : "Rename",
      ),
      h(
        "button",
        {
          className: "danger",
          title: "Delete this session slot",
          disabled: activeInfo.site.sessions.length <= 1,
          onclick: () => removeSession(activeInfo.site.id, index),
        },
        "Delete",
      ),
    ),
  );
}

function createSiteCard(site) {
  const arrow = h(
    "span",
    {
      className: "arrow-indicator",
      style: { marginRight: "6px", color: "var(--accent)" },
    },
    "▸ ",
  );
  const sessionsContainer = h(
    "div",
    { className: "site-sessions-editor hidden" },
    createPacsViewerToggle(site),
    ...site.sessions.map((session, index) =>
      createSessionEditor(site, session, index),
    ),
    createAddSessionButton(site.id),
  );

  const card = h(
    "article",
    { className: "site-card collapsed" },
    h(
      "div",
      { className: "site-header-row" },
      h(
        "button",
        {
          type: "button",
          className: "site-header",
          "aria-expanded": "false",
          style: { cursor: "pointer", userSelect: "none" },
          onclick: (e) => {
            const isHidden = sessionsContainer.classList.toggle("hidden");
            arrow.textContent = isHidden ? "▸ " : "▾ ";
            card.classList.toggle("collapsed", isHidden);
            e.currentTarget.setAttribute("aria-expanded", String(!isHidden));
          },
        },
        h(
          "div",
          {},
          h("div", { className: "site-host" }, arrow, site.host),
          h(
            "div",
            { className: "muted" },
            site.activeSlot === null
              ? "No active session marker."
              : `Active: ${site.sessions[site.activeSlot]?.name || `Session ${site.activeSlot + 1}`}`,
          ),
        ),
      ),
      h(
        "button",
        {
          className: "danger",
          title: "Remove this site and every session saved for it",
          onclick: (e) => {
            e.stopPropagation();
            removeSite(site.id, e.currentTarget);
          },
        },
        "Remove",
      ),
    ),
    sessionsContainer,
  );

  return card;
}

function createAddSessionButton(siteId) {
  return h(
    "button",
    {
      className: "add-session",
      title: "Add another session slot",
      onclick: () => addSession(siteId),
    },
    "+",
  );
}

function createSessionEditor(site, session, index) {
  const isActive = site.activeSlot === index;
  const hasData = sessionHasData(session);
  const nameInput = h("input", {
    value: session.name,
    "aria-label": `Name for session ${index + 1}`,
  });

  return h(
    "div",
    {
      className: isActive
        ? "settings-session active-session"
        : "settings-session",
    },
    nameInput,
    h(
      "div",
      { className: "muted" },
      hasData
        ? `${formatSessionCounts(session)}, saved ${formatDate(session.updatedAt)}${isActive ? " - Active" : ""}`
        : "Empty slot",
    ),
    h(
      "div",
      { className: "settings-session-actions" },
      h(
        "button",
        {
          title: "Save session name",
          onclick: () => renameSession(site.id, index, nameInput.value),
        },
        "Save",
      ),
      h(
        "button",
        {
          className: "danger",
          title: "Delete this session slot",
          disabled: site.sessions.length <= 1,
          onclick: () => removeSession(site.id, index),
        },
        "Delete",
      ),
    ),
  );
}

// Inline rename editor shown in place of the session name while renaming.
function createSessionNameEditor(siteId, index, currentName) {
  const input = h("input", {
    className: "session-name-input",
    value: currentName,
    "aria-label": `New name for session ${index + 1}`,
  });
  const save = () => saveRenamedSession(siteId, index, input.value);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      save();
    } else if (event.key === "Escape") {
      cancelRenamingSession();
    }
  });
  return h(
    "div",
    { className: "session-name-editor" },
    input,
    h("button", { className: "primary", title: "Save name", onclick: save }, "✓"),
    h(
      "button",
      { title: "Cancel renaming", onclick: cancelRenamingSession },
      "✕",
    ),
  );
}

function createPacsViewerControls(site) {
  return h(
    "div",
    { className: "pacs-viewer-controls" },
    createPacsViewerToggle(site),
    createTouchScrollSpeedControl(),
  );
}

function createTouchScrollSpeedControl() {
  const select = h(
    "select",
    {
      "aria-label": "PACS touch scroll speed",
      onchange: (event) => setPacsTouchScrollSpeed(event.target.value),
    },
    ...[1, 2, 3, 4, 5, 6].map((speed) =>
      h("option", { value: String(speed) }, `${speed}x`),
    ),
  );
  select.value = String(pacsTouchScrollSpeed);
  return h(
    "label",
    { className: "feature-toggle" },
    h("span", {}, "Touch scroll speed"),
    select,
  );
}

function createPacsViewerToggle(site) {
  return h(
    "label",
    { className: "feature-toggle" },
    h("input", {
      type: "checkbox",
      checked: site.pacsViewerTabsEnabled === true,
      onchange: (e) => setPacsViewerTabsEnabled(site.id, e.target.checked),
    }),
    h("span", {}, "Open PACS viewer cases in new tabs"),
  );
}
