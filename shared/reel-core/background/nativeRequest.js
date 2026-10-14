// Allow-list of native host actions and the fields each may carry. Anything
// else a (possibly compromised) content script sends never reaches the host.
export const NATIVE_REQUEST_FIELDS = Object.freeze({
  check_tools: [],
  stop_downloads: [],
  play: ["url", "fallback_url"],
  get_formats: ["url", "fallback_url", "page_title"],
  download: [
    "downloader",
    "url",
    "fallback_url",
    "format_value",
    "save_dir",
    "source_platform",
    "page_url",
    "page_title",
    "item_limit",
    "thread_count",
    "subtitle_languages",
  ],
});

const MAX_FIELD_LENGTH = 4096;
const WEB_URL_RE = /^https?:\/\//i;

export function isExtensionPageSender(sender, extensionBaseUrl) {
  return (
    !sender?.tab &&
    typeof sender?.url === "string" &&
    typeof extensionBaseUrl === "string" &&
    extensionBaseUrl.length > 0 &&
    sender.url.startsWith(extensionBaseUrl)
  );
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
      request[key] = value.slice(0, MAX_FIELD_LENGTH);
    } else if (typeof value === "number" && Number.isFinite(value)) {
      request[key] = value;
    }
  }

  // Content scripts share the page with untrusted code: they may only hand
  // web URLs to the host. Local paths / free-form sources need the popup.
  if (!isExtensionPageSender(sender, self.extensionBaseUrl)) {
    for (const key of ["url", "fallback_url"]) {
      if (request[key] && !WEB_URL_RE.test(request[key])) {
        return { error: "Only http(s) URLs can be sent from a web page" };
      }
    }
  }
  return { request };
}
