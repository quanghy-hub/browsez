export const dom = {
  urlInput: document.getElementById("urlInput"),
  pasteBtn: document.getElementById("pasteBtn"),
  loadBtn: document.getElementById("loadBtn"),
  downloadBtn: document.getElementById("downloadBtn"),
  stopBtn: document.getElementById("stopBtn"),
  toolSelect: document.getElementById("toolSelect"),
  activeHostDisplay: document.getElementById("activeHostDisplay"),
  formatWrapper: document.getElementById("formatWrapper"),
  formatSelect: document.getElementById("formatSelect"),
  saveSelect: document.getElementById("saveSelect"),
  sourceLabel: document.getElementById("sourceLabel"),
  fileNameLabel: document.getElementById("fileNameLabel"),
  itemLimitLabel: document.getElementById("itemLimitLabel"),
  threadCountLabel: document.getElementById("threadCountLabel"),
  subtitleLanguageLabel: document.getElementById("subtitleLanguageLabel"),
  itemLimitInput: document.getElementById("itemLimitInput"),
  threadCountInput: document.getElementById("threadCountInput"),
  fileNameInput: document.getElementById("fileNameInput"),
  subtitleLanguageInput: document.getElementById("subtitleLanguageInput"),
  info: document.getElementById("info"),
  thumb: document.getElementById("thumb"),
  title: document.getElementById("title"),
  duration: document.getElementById("duration"),
  statusText: document.getElementById("status"),
};

export function setStatus(message) {
  dom.statusText.textContent = message || "";
}

export function setFieldVisible(label, control, visible) {
  label.style.display = visible ? "" : "none";
  control.style.display = visible ? "" : "none";
  control.disabled = !visible;
}

export function configureNumberInput(input, option) {
  if (!option) return;
  input.min = String(option.min);
  input.max = String(option.max);
  input.value = String(option.defaultValue);
}

export function hideInfo() {
  dom.info.hidden = true;
  dom.formatWrapper.style.display = "none";
}

export function renderInfo(data, showFormats) {
  dom.title.textContent = data.title || "Unknown video";
  dom.title.title = data.title || "";
  dom.duration.textContent = data.duration ? `Duration: ${data.duration}` : "";
  dom.thumb.src = data.thumbnail || "";
  dom.thumb.hidden = !data.thumbnail;
  renderResolutionOptions(data.resolutions || []);
  dom.info.hidden = false;
  dom.formatWrapper.style.display = showFormats ? "block" : "none";
}

function renderResolutionOptions(resolutions) {
  dom.formatSelect.textContent = "";
  for (const resolution of resolutions) {
    const option = document.createElement("option");
    option.value = resolution.value;
    option.textContent = resolution.label;
    if (resolution.label.includes("1080p")) option.selected = true;
    dom.formatSelect.appendChild(option);
  }
}
