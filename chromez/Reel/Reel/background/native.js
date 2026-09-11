export function sendToNativeHost(message, callback) {
  if (typeof browser !== "undefined" && browser?.runtime?.sendNativeMessage) {
    browser.runtime
      .sendNativeMessage("com.best.ytdlp", message)
      .then((response) => {
        callback({ success: true, data: response });
      })
      .catch((error) => {
        const errorMsg = error?.message || String(error);
        console.error("Native Messaging Error:", errorMsg);
        callback({ success: false, error: errorMsg });
      });
    return;
  }

  chrome.runtime.sendNativeMessage("com.best.ytdlp", message, (response) => {
    if (chrome.runtime.lastError) {
      console.error(
        "Native Messaging Error:",
        chrome.runtime.lastError.message,
      );
      callback({ success: false, error: chrome.runtime.lastError.message });
    } else {
      callback({ success: true, data: response });
    }
  });
}

