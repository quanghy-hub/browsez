const LONG_TIMEOUT_ACTIONS = new Set(["check_tools", "play"]);
const DEFAULT_TIMEOUT_MS = 30000;
const LONG_TIMEOUT_MS = 60000;
// get_formats on big extractions (large playlists/pages) routinely runs
// for minutes; a 60s cap caused spurious timeouts. Give it a generous
// separate budget instead of the generic long-call cap. Must match
// YTDLP_INFO_TIMEOUT_SECONDS in native-host-reel/video_info.py (300s):
// a larger JS budget is dead if the host kills yt-dlp sooner.
const GET_FORMATS_TIMEOUT_MS = 300000;

export function sendToNativeHost(message, callback) {
  let finished = false;
  let timer = null;
  const finish = (response) => {
    if (finished) return;
    finished = true;
    if (timer != null) {
      clearTimeout(timer);
      timer = null;
    }
    if (typeof callback === "function") {
      try {
        callback(response);
      } catch (error) {
        console.error("Native Messaging Error: callback failed:", error?.message || error);
      }
    }
  };

  const action = message?.action;
  const timeoutMs =
    action === "get_formats"
      ? GET_FORMATS_TIMEOUT_MS
      : LONG_TIMEOUT_ACTIONS.has(action)
        ? LONG_TIMEOUT_MS
        : DEFAULT_TIMEOUT_MS;
  timer = setTimeout(() => {
    finish({
      success: false,
      error: `Native host timed out after ${timeoutMs}ms waiting for ${String(action || "request")}`,
    });
  }, timeoutMs);
  // Do not keep a Node/test process alive solely for this timer.
  if (timer && typeof timer.unref === "function") timer.unref();

  const browserApi = typeof globalThis.browser !== "undefined" ? globalThis.browser : null;
  const chromeApi = typeof globalThis.chrome !== "undefined" ? globalThis.chrome : null;

  const fail = (error) => {
    const errorMsg = error?.message || String(error);
    console.error("Native Messaging Error:", errorMsg);
    finish({ success: false, error: errorMsg });
  };

  try {
    if (browserApi?.runtime?.sendNativeMessage) {
      const maybePromise = browserApi.runtime.sendNativeMessage("com.best.ytdlp", message);
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise
          .then((response) => {
            finish({ success: true, data: response });
          })
          .catch(fail);
      } else {
        finish({ success: true, data: maybePromise });
      }
      return;
    }

    if (chromeApi?.runtime?.sendNativeMessage) {
      chromeApi.runtime.sendNativeMessage("com.best.ytdlp", message, (response) => {
        let lastError = null;
        try {
          lastError = chromeApi.runtime.lastError;
        } catch (error) {
          fail(error);
          return;
        }
        if (lastError) {
          console.error("Native Messaging Error:", lastError.message);
          finish({ success: false, error: lastError.message });
        } else {
          finish({ success: true, data: response });
        }
      });
      return;
    }
  } catch (error) {
    fail(error);
    return;
  }

  finish({ success: false, error: "Native messaging unavailable" });
}
