import {
  normalizeDownloadSource,
  normalizePlayableUrl,
  isMagnetUrl,
  clampNumber,
  sendToBackground,
} from "./utils.js";
import {
  dom,
  setStatus,
  setFieldVisible,
  configureNumberInput,
  hideInfo,
  renderInfo,
} from "./dom.js";
import { getToolConfig, TOOL_LABELS } from "./toolConfig.js";
import {
  availableToolLabels,
  getToolStatusMap,
  refreshToolStatus,
  verifyTool,
} from "./toolStatus.js";
import { isAmbiguousSocialUrl, recommendEngine } from "./engineRouter.js";
import {
  getCurrentTabPlayableUrl,
  getPopupPageContext,
} from "./pageContext.js";
import { createDownloadController } from "./downloadController.js";

let loadedInfo = null;
let loadedSourceUrl = "";
let loadedFallbackUrl = "";
let loadedPageUrl = "";
let loadedPageTitle = "";
let lastRoute = { engine: "ytdlp", reason: "", confidence: "low" };
const headerProbeCache = new Map();
const HEADER_PROBE_CACHE_LIMIT = 50;
let loadRequestId = 0;
let lastAppliedTool = "";

function cacheHeaderProbe(source, headers) {
  headerProbeCache.delete(source);
  headerProbeCache.set(source, headers);
  while (headerProbeCache.size > HEADER_PROBE_CACHE_LIMIT) {
    headerProbeCache.delete(headerProbeCache.keys().next().value);
  }
}

function selectedTool() {
  return dom.toolSelect.value;
}

function getSourceInput() {
  return (dom.urlInput.value || "").trim();
}

function getDownloadSource(tool = resolveEffectiveToolSync()) {
  return normalizeDownloadSource(getSourceInput(), tool);
}

function computeAutoRoute(hasVideoStream = null, headers = null) {
  const source = getSourceInput();
  return recommendEngine({
    url: source,
    hasVideoStream,
    contentType: headers?.contentType || "",
    contentDisposition: headers?.contentDisposition || "",
    availableTools: getToolStatusMap(),
  });
}

function resolveEffectiveToolSync() {
  if (selectedTool() !== "auto") return selectedTool();
  const source = getSourceInput();
  lastRoute = computeAutoRoute(null, headerProbeCache.get(source) || null);
  return lastRoute.engine;
}

async function probeHeadersIfNeeded(source) {
  if (!/^https?:\/\//i.test(source)) return null;
  if (headerProbeCache.has(source)) {
    const cached = headerProbeCache.get(source);
    if (cached) return cached;
  }
  const initial = recommendEngine({
    url: source,
    availableTools: getToolStatusMap(),
  });
  if (initial.confidence !== "low") return null;
  const response = await sendToBackground({
    action: "probe_url_headers",
    url: source,
  });
  if (!response?.success) {
    // Never cache failures: a transient probe error must not pin this URL
    // to a header-less route for the life of the popup.
    return null;
  }
  const headers = {
    contentType: response.contentType || "",
    contentDisposition: response.contentDisposition || "",
  };
  cacheHeaderProbe(source, headers);
  return headers;
}

async function resolveEffectiveToolAsync() {
  if (selectedTool() !== "auto") return selectedTool();
  const source = getSourceInput();
  let hasVideoStream = null;
  if (isAmbiguousSocialUrl(source)) {
    const context = await getPopupPageContext(normalizePlayableUrl(source));
    // Only a same-tab page gives a trustworthy stream verdict. A pasted
    // social URL from another tab has fallbackUrl "" merely because the
    // tab context does not apply — that is unknown (null), not "no video",
    // and must not misroute a video post to gallery-dl.
    hasVideoStream =
      context.samePage === false ? null : Boolean(context.fallbackUrl);
  }
  const headers =
    hasVideoStream === null ? await probeHeadersIfNeeded(source) : null;
  lastRoute = computeAutoRoute(hasVideoStream, headers);
  applyToolControls(lastRoute.engine);
  return lastRoute.engine;
}

function activeToolNote(tool) {
  if (selectedTool() === "auto" && getSourceInput() && lastRoute.reason) {
    return `Auto → ${TOOL_LABELS[tool] || tool} (${lastRoute.reason}).`;
  }
  return getToolConfig(tool).note;
}

function resetLoadedInfo() {
  loadedInfo = null;
  loadedSourceUrl = "";
  loadedFallbackUrl = "";
  loadedPageUrl = "";
  loadedPageTitle = "";
  hideInfo();
}

function applyToolControls(effectiveTool = resolveEffectiveToolSync(), { resetValue = false } = {}) {
  const toolChanged = effectiveTool !== lastAppliedTool;
  const shouldReset = resetValue || toolChanged;
  lastAppliedTool = effectiveTool;
  const config = getToolConfig(effectiveTool);
  const isYtdlp = effectiveTool === "ytdlp";

  dom.sourceLabel.textContent =
    selectedTool() === "auto" ? "URL / magnet link" : config.sourceLabel;
  dom.urlInput.placeholder =
    selectedTool() === "auto"
      ? "https://... or magnet:?xt=urn:btih:..."
      : config.sourcePlaceholder;
  dom.loadBtn.textContent = config.loadLabel;

  setFieldVisible(dom.fileNameLabel, dom.fileNameInput, config.fileName);
  setFieldVisible(dom.itemLimitLabel, dom.itemLimitInput, !!config.itemLimit);
  setFieldVisible(dom.threadCountLabel, dom.threadCountInput, !!config.threads);

  if (config.itemLimit) {
    dom.itemLimitLabel.textContent = config.itemLimit.label;
    configureNumberInput(dom.itemLimitInput, config.itemLimit, { resetValue: shouldReset });
  }
  if (config.threads) {
    dom.threadCountLabel.textContent = config.threads.label;
    configureNumberInput(dom.threadCountInput, config.threads, { resetValue: shouldReset });
  }

  dom.formatWrapper.style.display = isYtdlp && loadedInfo ? "block" : "none";
}

function getItemLimit(tool = resolveEffectiveToolSync()) {
  const config = getToolConfig(tool);
  if (!config.itemLimit) return 0;
  return clampNumber(
    dom.itemLimitInput.value,
    config.itemLimit.defaultValue,
    config.itemLimit.min,
    config.itemLimit.max,
  );
}

function getThreadCount(tool = resolveEffectiveToolSync()) {
  const config = getToolConfig(tool);
  if (!config.threads) return 1;
  return clampNumber(
    dom.threadCountInput.value,
    config.threads.defaultValue,
    config.threads.min,
    config.threads.max,
  );
}

function getLoadedContext(url) {
  return {
    fallbackUrl: loadedFallbackUrl,
    pageUrl: loadedPageUrl || url,
    pageTitle: loadedPageTitle,
  };
}

async function refreshActiveToolStatus(force = false) {
  const tool = await resolveEffectiveToolAsync();
  const ready = await refreshToolStatus(
    tool,
    activeToolNote(tool),
    setStatus,
    force,
  );
  renderActiveHosts();
  return ready;
}

async function verifyActiveTool(tool, force = true) {
  const ready = await verifyTool(tool, activeToolNote(tool), setStatus, force);
  renderActiveHosts();
  return ready;
}

function renderActiveHosts() {
  const labels = availableToolLabels();
  dom.activeHostDisplay.textContent = labels.length
    ? `${labels.length} engines ready`
    : "No CLI tools detected";
  dom.activeHostDisplay.title = labels.join(" · ");
}

async function fillCurrentTabUrl() {
  const tabUrl = await getCurrentTabPlayableUrl();
  if (!tabUrl) {
    setStatus("");
    return;
  }
  // The user may have typed/pasted while we awaited the tab lookup.
  if ((dom.urlInput.value || "").trim()) return;
  dom.urlInput.value = tabUrl;
  resetLoadedInfo();
  applyToolControls();
  setStatus("");
}

async function pasteFromClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      loadRequestId += 1;
      dom.urlInput.value = text.trim();
      resetLoadedInfo();
      applyToolControls();
      await refreshActiveToolStatus(false);
    } else {
      setStatus("");
    }
  } catch (error) {
    setStatus(`Could not read clipboard: ${error.message}`);
  }
}

async function loadFormats() {
  // Guard synchronously, before any await: a second click/Enter while the
  // route resolution below is in flight must not start a parallel load.
  if (dom.loadBtn?.disabled) return;
  if (dom.loadBtn) dom.loadBtn.disabled = true;
  const requestId = ++loadRequestId;
  try {
    const tool = await resolveEffectiveToolAsync();
    const isYtdlp = tool === "ytdlp";
    const source = getSourceInput();
    if (!isYtdlp) {
      await checkNonYtdlpSource(source, tool);
      return;
    }
    const url = normalizePlayableUrl(source);
    if (!url) {
      setStatus("Enter or paste a valid video URL.");
      return;
    }

    setStatus("Loading formats...");
    resetLoadedInfo();
    loadedPageUrl = url;

    if (!(await verifyActiveTool(tool))) {
      return;
    }

    await loadYtdlpFormats(url, requestId);
  } finally {
    if (dom.loadBtn) dom.loadBtn.disabled = false;
  }
}

async function checkNonYtdlpSource(source, tool) {
  if (!source) {
    setStatus("Enter a source first.");
    return;
  }
  if (tool === "gopeed") {
    if (!isMagnetUrl(source) && !normalizePlayableUrl(source)) {
      setStatus("Enter or paste a valid URL or magnet link.");
      return;
    }
  } else if (!normalizePlayableUrl(source)) {
    // gallery-dl / cyberdrop-dl / n-m3u8dl-re need a real http(s) URL;
    // a magnet or free-text source would only fail inside the CLI.
    setStatus("Enter or paste a valid URL.");
    return;
  }
  resetLoadedInfo();
  await verifyActiveTool(tool, true);
}

async function loadYtdlpFormats(url, requestId = loadRequestId) {
  const isStale = () => requestId !== loadRequestId;
  setStatus("Loading formats...");
  const context = await getPopupPageContext(url);
  if (isStale()) return;
  loadedFallbackUrl = context.fallbackUrl;
  loadedPageUrl = context.pageUrl;
  loadedPageTitle = context.pageTitle;

  const response = await sendToBackground({
    action: "get_formats",
    url,
    fallback_url: loadedFallbackUrl,
    page_url: loadedPageUrl,
    page_title: loadedPageTitle,
  });
  if (isStale()) return;

  if (!response || !response.success) {
    setStatus(`Native Host error: ${response?.error || "No response"}`);
    return;
  }
  if (response.data?.status === "error") {
    setStatus(`yt-dlp error: ${response.data.message || "Unknown error"}`);
    return;
  }

  loadedInfo = response.data;
  renderInfo(response.data, true);
  loadedSourceUrl = url;
  setStatus(response.data.cookies_refreshed ? "Cookies updated." : "");
}

const downloads = createDownloadController({
  dom,
  setStatus,
  selectedTool,
  resolveEffectiveToolAsync,
  getDownloadSource,
  getItemLimit,
  getThreadCount,
  verifyTool: verifyActiveTool,
  getPopupPageContext,
  getLoadedInfo: () => loadedInfo,
  getLoadedSourceUrl: () => loadedSourceUrl,
  getLoadedContext,
});

dom.pasteBtn.addEventListener("click", pasteFromClipboard);
dom.downloadsBtn?.addEventListener("click", () => {
  sendToBackground({ action: "open_downloads_window" }).catch((error) => {
    console.warn("open_downloads_window failed", error);
  });
});
dom.loadBtn.addEventListener("click", loadFormats);
dom.downloadBtn.addEventListener("click", downloads.startDownload);
dom.stopBtn.addEventListener("click", downloads.stopDownloads);
dom.urlInput.addEventListener("input", () => {
  loadRequestId += 1;
  resetLoadedInfo();
  const tool = resolveEffectiveToolSync();
  applyToolControls(tool);
  setStatus(selectedTool() === "auto" && getSourceInput() ? activeToolNote(tool) : "");
});
dom.urlInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") loadFormats();
});
dom.toolSelect.addEventListener("change", () => {
  loadRequestId += 1;
  applyToolControls(resolveEffectiveToolSync(), { resetValue: true });
  refreshActiveToolStatus();
});

applyToolControls();
fillCurrentTabUrl().finally(() => {
  refreshActiveToolStatus();
});
