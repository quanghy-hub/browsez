export function sendToNativeHost(message, callback) {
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
