function render() {
  const focusState = captureRenderFocus();
  mainView.hidden = settingsOpen;
  settingsView.hidden = !settingsOpen;
  toggleSettings.classList.toggle("active", settingsOpen);
  toggleSettings.setAttribute("aria-expanded", String(settingsOpen));
  renderMainView();
  renderSettingsView();
  restoreRenderFocus(focusState);
}

// renderMainView/renderSettingsView rebuild their DOM, which drops focus (and
// any text selection) when the focused control is recreated. Capture a stable
// key before rebuilding and restore it afterwards; fully guarded so a focus
// failure can never break rendering.
function captureRenderFocus() {
  try {
    const active = document.activeElement;
    if (!active || active === document.body) {
      return null;
    }
    const key =
      (typeof active.getAttribute === "function" &&
        active.getAttribute("data-focus-key")) ||
      active.dataset?.focusKey ||
      null;
    const id =
      active.id ||
      (typeof active.getAttribute === "function" && active.getAttribute("id")) ||
      null;
    if (!key && !id) {
      return null;
    }
    let selection = null;
    try {
      if (typeof active.selectionStart === "number") {
        selection = {
          start: active.selectionStart,
          end: active.selectionEnd,
        };
      }
    } catch {
      selection = null;
    }
    return { key, id, selection };
  } catch {
    return null;
  }
}

function restoreRenderFocus(focusState) {
  try {
    if (!focusState || typeof document.querySelector !== "function") {
      return;
    }
    let target = null;
    if (focusState.key) {
      target = document.querySelector(
        `[data-focus-key="${focusState.key.replace(/"/g, '\\"')}"]`,
      );
    }
    if (!target && focusState.id) {
      const cssEscape = globalThis.CSS?.escape;
      const idSelector =
        typeof cssEscape === "function" ? cssEscape(focusState.id) : focusState.id;
      target = document.querySelector(`#${idSelector}`);
    }
    if (!target || typeof target.focus !== "function") {
      return;
    }
    target.focus();
    if (
      focusState.selection &&
      typeof target.setSelectionRange === "function"
    ) {
      try {
        target.setSelectionRange(
          focusState.selection.start,
          focusState.selection.end,
        );
      } catch {
        // Some input types reject a selection range; focus alone still helps.
      }
    }
  } catch {
    // Restoring focus is best-effort only.
  }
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
  activeSessionLabel.textContent = "PACS Viewer Integration";

  sessionsEl.append(
    createPacsViewerToggle(activeInfo.site, "pacs-viewer-main"),
  );
}

function renderSettingsView() {
  sitesEl.textContent = "";
  emptyEl.hidden = state.sites.length > 0;
  state.sites.forEach((site) => sitesEl.append(createSiteCard(site)));
}

function createSiteCard(site) {
  const card = h(
    "article",
    { className: "site-card" },
    h(
      "div",
      {
        className: "site-header",
        style: { userSelect: "none" },
      },
      h(
        "div",
        {},
        h("div", { className: "site-host" }, site.host),
        createPacsViewerToggle(site, "pacs-viewer-settings"),
      ),
      h(
        "button",
        {
          className: "danger",
          title: "Remove this site and every session saved for it",
          "aria-label": `Remove ${site.host}`,
          "data-focus-key": `remove-site:${site.id}`,
          onclick: (e) => {
            removeSite(site.id, e.currentTarget);
          },
        },
        "Remove",
      ),
    ),
  );

  return card;
}

function createPacsViewerToggle(site, focusPrefix = "pacs-viewer") {
  return h(
    "label",
    { className: "feature-toggle", style: { marginTop: "8px", display: "flex", alignItems: "center", gap: "8px" } },
    h("input", {
      type: "checkbox",
      checked: site.pacsViewerTabsEnabled === true,
      "aria-label": `Open PACS viewer cases in new tabs for ${site.host}`,
      "data-focus-key": `${focusPrefix}:${site.id}`,
      onchange: (e) => setPacsViewerTabsEnabled(site.id, e.target.checked),
    }),
    h("span", {}, "Open PACS viewer cases in new tabs"),
  );
}
