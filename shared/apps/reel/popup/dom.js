export const dom = {
  urlInput: document.getElementById("urlInput"),
  pasteBtn: document.getElementById("pasteBtn"),
  downloadsBtn: document.getElementById("downloadsBtn"),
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
  itemLimitInput: document.getElementById("itemLimitInput"),
  threadCountInput: document.getElementById("threadCountInput"),
  fileNameInput: document.getElementById("fileNameInput"),
  info: document.getElementById("info"),
  thumb: document.getElementById("thumb"),
  title: document.getElementById("title"),
  duration: document.getElementById("duration"),
  statusText: document.getElementById("status"),
};

export function setStatus(message) {
  if (dom.statusText) dom.statusText.textContent = message || "";
}

export function setFieldVisible(label, control, visible) {
  if (label) label.style.display = visible ? "" : "none";
  if (control) {
    control.style.display = visible ? "" : "none";
    control.disabled = !visible;
  }
}

export function configureNumberInput(input, option, { resetValue = false } = {}) {
  if (!input || !option) return;
  const boundsChanged =
    input.min !== String(option.min) || input.max !== String(option.max);
  input.min = String(option.min);
  input.max = String(option.max);
  // Never wipe a value the user typed: only reset on demand, when the
  // input is empty, or when the tool/bounds actually changed.
  if (resetValue || boundsChanged || !input.value) {
    input.value = String(option.defaultValue);
  }
}

export function hideInfo() {
  if (dom.info) dom.info.hidden = true;
  if (dom.formatWrapper) dom.formatWrapper.style.display = "none";
}

function safeThumbnailUrl(value) {
  if (!value) return "";
  try {
    const parsed = new URL(String(value));
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.href
      : "";
  } catch {
    return "";
  }
}

export function renderInfo(data, showFormats) {
  const info = data || {};
  if (dom.title) {
    dom.title.textContent = info.title || "Unknown video";
    dom.title.title = info.title || "";
  }
  if (dom.duration) {
    dom.duration.textContent = info.duration ? `Duration: ${info.duration}` : "";
  }
  if (dom.thumb) {
    const thumbUrl = safeThumbnailUrl(info.thumbnail);
    dom.thumb.src = thumbUrl;
    dom.thumb.hidden = !thumbUrl;
  }
  renderResolutionOptions(info.resolutions || []);
  if (dom.info) dom.info.hidden = false;
  if (dom.formatWrapper) {
    dom.formatWrapper.style.display = showFormats ? "block" : "none";
  }
}

function renderResolutionOptions(resolutions) {
  if (!dom.formatSelect) return;
  dom.formatSelect.textContent = "";
  for (const resolution of resolutions) {
    const option = document.createElement("option");
    option.value = resolution.value;
    option.textContent = resolution.label;
    if (resolution.label.includes("1080p")) option.selected = true;
    dom.formatSelect.appendChild(option);
  }
}
