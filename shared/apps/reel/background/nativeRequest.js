// Allow-list of native host actions and the fields each may carry. Anything
// else a (possibly compromised) content script sends never reaches the host.
const NATIVE_REQUEST_FIELDS = Object.freeze({
  check_tools: [],
  stop_downloads: [],
  list_jobs: [],
  stop_job: ["job_id"],
  resume_job: ["job_id", "downloader", "auto_fallback"],
  retry_job: ["job_id", "downloader", "auto_fallback"],
  remove_job: ["job_id"],
  clear_finished_jobs: [],
  open_folder: ["save_dir"],
  play: ["url", "fallback_url"],
  get_formats: ["url", "fallback_url", "page_title"],
  download: [
    "downloader",
    "auto_fallback",
    "url",
    "fallback_url",
    "format_value",
    "save_dir",
    "source_platform",
    "page_url",
    "page_title",
    "item_limit",
    "thread_count",
  ],
});

const EXTENSION_ONLY_ACTIONS = new Set([
  "list_jobs",
  "stop_job",
  "resume_job",
  "retry_job",
  "remove_job",
  "clear_finished_jobs",
  "open_folder",
]);

// Actions whose job_id must be present and well-formed.
const JOB_ID_REQUIRED_ACTIONS = new Set([
  "stop_job",
  "resume_job",
  "retry_job",
  "remove_job",
]);

const MAX_FIELD_LENGTH = 4096;
const MAX_LONG_FIELD_LENGTH = 16384;
const LONG_FIELDS = new Set(["url", "fallback_url", "page_url"]);
// Include both the task/spec names and the hyphenated engine ids the popup
// and content modal actually send ("gallery-dl" / "cyberdrop-dl").
const DOWNLOADER_ALLOWLIST = new Set([
  "auto",
  "ytdlp",
  "gopeed",
  "gallerydl",
  "gallery-dl",
  "cyberdrop",
  "cyberdrop-dl",
  "n-m3u8dl-re",
]);
const SAVE_DIR_ALLOWLIST = new Set(["Downloads", "Desktop", "Reel"]);
// Host ids look like job-<label>-<hex>; accept that family without letting
// any path separators, dots or traversal sequences through.
const JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

function sameExtensionOrigin(rawUrl, extensionBaseUrl) {
  if (typeof rawUrl !== "string" || typeof extensionBaseUrl !== "string" || !extensionBaseUrl) {
    return false;
  }
  try {
    const candidate = new URL(rawUrl);
    const base = new URL(extensionBaseUrl);
    // Non-special schemes (chrome-extension:, moz-extension:) serialize
    // origin as "null" in URL, so compare protocol + host instead: this
    // still rejects look-alikes such as chrome-extension://<id>.evil.com.
    if (!candidate.host || !base.host) return false;
    return candidate.protocol === base.protocol && candidate.host === base.host;
  } catch {
    return false;
  }
}

export function isExtensionPageSender(sender, extensionBaseUrl) {
  if (
    typeof sender?.url !== "string" ||
    typeof extensionBaseUrl !== "string" ||
    extensionBaseUrl.length === 0 ||
    !sameExtensionOrigin(sender.url, extensionBaseUrl)
  ) {
    return false;
  }
  // A non-top frame must never pose as an extension page, even when the
  // popup has no tab. Check this BEFORE the !sender.tab shortcut.
  if (sender.frameId != null && sender.frameId !== 0) return false;
  // Action popups have no sender.tab. Extension pages opened via
  // windows.create({ type: "popup" }) or tabs (e.g. downloads.html) DO have
  // sender.tab: require top-level frame and same extension origin on the tab.
  if (!sender.tab) return true;
  if (typeof sender.tab.url !== "string") return false;
  return sameExtensionOrigin(sender.tab.url, extensionBaseUrl);
}

/**
 * Content-script sender validation (existing rules used elsewhere):
 * same extension id (checked by caller), top frame only (frameId 0),
 * attached to a tab, and sender.url is the tab's own http(s) page.
 * Page scripts cannot send runtime messages at all, so this admits the
 * extension's own content scripts (e.g. the download modal) while
 * keeping web-page code out. Used ONLY for open_downloads_window.
 */
export function isContentScriptSender(sender, extensionId) {
  if (!sender || sender.id !== extensionId) return false;
  // Fail closed: a content-script sender must carry a numeric frameId
  // (top frame = 0). Missing/non-numeric frameId is never admitted.
  if (typeof sender.frameId !== "number" || !Number.isFinite(sender.frameId) || sender.frameId !== 0) return false;
  if (sender.tab?.id == null) return false;
  if (typeof sender.url !== "string" || !sender.url) return false;
  try {
    const senderUrl = new URL(sender.url);
    if (senderUrl.protocol !== "http:" && senderUrl.protocol !== "https:") return false;
    // Top-frame content script: sender.url must match its tab's URL origin.
    // Residual: when sender.tab.url is absent/empty the origin check is
    // skipped (sender.url scheme + browser-set id/tab/frameId still hold);
    // there is no tab URL to verify the origin against in that case.
    if (typeof sender.tab.url === "string" && sender.tab.url) {
      const tabUrl = new URL(sender.tab.url);
      if (tabUrl.protocol !== senderUrl.protocol || tabUrl.host !== senderUrl.host) return false;
    }
  } catch {
    return false;
  }
  return true;
}

function isValidWebUrl(value) {
  if (typeof value !== "string" || !value || CONTROL_CHARS_RE.test(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isValidMagnetUrl(value) {
  if (typeof value !== "string" || CONTROL_CHARS_RE.test(value)) return false;
  try {
    return new URL(value).protocol === "magnet:";
  } catch {
    return false;
  }
}

function clampInteger(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

function isSafeSaveDir(value) {
  if (typeof value !== "string" || value.length === 0) return false;
  if (CONTROL_CHARS_RE.test(value)) return false;
  if (value.includes("/") || value.includes("\\")) return false;
  if (value.includes("..") || value === "." || value.startsWith("~")) return false;
  return true;
}

/**
 * @param {object} message
 * @param {object} sender runtime.MessageSender
 * @param {{ extensionId: string, extensionBaseUrl: string }} self
 * @returns {{ request?: object, error?: string }}
 */
export function buildNativeRequest(message, sender, self) {
  if (!sender || sender.id !== self.extensionId) {
    return { error: "Untrusted sender" };
  }
  const action = message?.action;
  const fields = Object.prototype.hasOwnProperty.call(
    NATIVE_REQUEST_FIELDS,
    action,
  )
    ? NATIVE_REQUEST_FIELDS[action]
    : null;
  if (!fields) return { error: `Unsupported action: ${String(action)}` };

  const request = { action };
  for (const key of fields) {
    const value = message[key];
    if (typeof value === "string") {
      const limit = LONG_FIELDS.has(key) ? MAX_LONG_FIELD_LENGTH : MAX_FIELD_LENGTH;
      if (value.length > limit) {
        // Truncating a URL/page_url would silently corrupt it, so long
        // fields still reject; other oversized fields (e.g. a >4096-char
        // page_title from the host/page) truncates to budget instead of
        // rejecting the whole request.
        if (LONG_FIELDS.has(key)) {
          return { error: `Field ${key} is too large` };
        }
        request[key] = value.slice(0, limit);
      } else {
        request[key] = value;
      }
    } else if (typeof value === "number" && Number.isFinite(value)) {
      request[key] = value;
    } else if (typeof value === "boolean" && key === "auto_fallback") {
      request[key] = value;
    }
  }

  // Content scripts share the page with untrusted code: they may only hand
  // web URLs to the host and may never read/manage background jobs or folders.
  const fromExtensionPage = isExtensionPageSender(sender, self.extensionBaseUrl);
  if (!fromExtensionPage && EXTENSION_ONLY_ACTIONS.has(action)) {
    return { error: `Action ${action} is only available from extension pages` };
  }

  if ("downloader" in request) {
    if (
      typeof request.downloader !== "string" ||
      !DOWNLOADER_ALLOWLIST.has(request.downloader)
    ) {
      return { error: `Unsupported downloader: ${String(request.downloader)}` };
    }
  }

  if ("auto_fallback" in request) {
    const value = request.auto_fallback;
    if (value === 0 || value === 1 || value === true || value === false) {
      // keep as-is (host accepts 0/1/boolean)
    } else if (value === "0" || value === "false") {
      request.auto_fallback = 0;
    } else if (value === "1" || value === "true") {
      request.auto_fallback = 1;
    } else {
      return { error: "Invalid auto_fallback value" };
    }
  }

  if ("save_dir" in request && request.save_dir !== "") {
    if (!isSafeSaveDir(request.save_dir)) {
      return { error: "Invalid save_dir" };
    }
    // Web pages (content scripts) may only pick a known save folder label;
    // extension pages may pass any single-segment label (host maps unknown
    // labels to its default anyway).
    if (!fromExtensionPage && !SAVE_DIR_ALLOWLIST.has(request.save_dir)) {
      return { error: "Invalid save_dir" };
    }
  }

  if ("item_limit" in request) {
    const clamped = clampInteger(request.item_limit, 0, 9999);
    if (clamped == null) return { error: "Invalid item_limit" };
    request.item_limit = clamped;
  }
  if ("thread_count" in request) {
    const clamped = clampInteger(request.thread_count, 1, 64);
    if (clamped == null) return { error: "Invalid thread_count" };
    request.thread_count = clamped;
  }

  if ("job_id" in request && request.job_id !== "") {
    if (typeof request.job_id !== "string" || !JOB_ID_RE.test(request.job_id)) {
      return { error: "Invalid job_id" };
    }
  }
  if (JOB_ID_REQUIRED_ACTIONS.has(action)) {
    if (
      typeof request.job_id !== "string" ||
      !request.job_id ||
      !JOB_ID_RE.test(request.job_id)
    ) {
      return { error: `Missing or invalid job_id for ${action}` };
    }
  }

  // download / get_formats / play always carry a URL; validate it for every
  // sender (extension pages included) instead of trusting the caller.
  if (action === "download" || action === "get_formats" || action === "play") {
    if (typeof request.url !== "string" || !request.url) {
      return { error: `Missing url for ${action}` };
    }
    const magnetAllowed = action === "download" && fromExtensionPage;
    if (magnetAllowed) {
      if (!isValidWebUrl(request.url) && !isValidMagnetUrl(request.url)) {
        return { error: "Invalid url" };
      }
    } else if (!isValidWebUrl(request.url)) {
      return {
        error: fromExtensionPage
          ? "Only http(s) URLs are supported"
          : "Only http(s) URLs can be sent from a web page",
      };
    }
    if ("fallback_url" in request && request.fallback_url) {
      if (!isValidWebUrl(request.fallback_url)) {
        return {
          error: fromExtensionPage
            ? "Invalid fallback_url"
            : "Only http(s) URLs can be sent from a web page",
        };
      }
    }
  } else if (!fromExtensionPage) {
    for (const key of ["url", "fallback_url"]) {
      if (request[key] && !isValidWebUrl(request[key])) {
        return { error: "Only http(s) URLs can be sent from a web page" };
      }
    }
  }

  return { request };
}
