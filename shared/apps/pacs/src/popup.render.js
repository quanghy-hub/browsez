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
  activeSessionLabel.textContent = "PACS Viewer Integration";

  sessionsEl.append(
    createPacsViewerToggle(activeInfo.site)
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
        createPacsViewerToggle(site)
      ),
      h(
        "button",
        {
          className: "danger",
          title: "Remove this site and every session saved for it",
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

function createPacsViewerToggle(site) {
  return h(
    "label",
    { className: "feature-toggle", style: { marginTop: "8px", display: "flex", alignItems: "center", gap: "8px" } },
    h("input", {
      type: "checkbox",
      checked: site.pacsViewerTabsEnabled === true,
      onchange: (e) => setPacsViewerTabsEnabled(site.id, e.target.checked),
    }),
    h("span", {}, "Open PACS viewer cases in new tabs"),
  );
}
