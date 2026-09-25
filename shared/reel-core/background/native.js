export function sendToNativeHost(message, callback) {
  const browserApi = typeof globalThis.browser !== "undefined" ? globalThis.browser : null;
  const chromeApi = typeof globalThis.chrome !== "undefined" ? globalThis.chrome : null;

  if (browserApi?.runtime?.sendNativeMessage) {
    browserApi.runtime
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

  if (chromeApi?.runtime?.sendNativeMessage) {
    chromeApi.runtime.sendNativeMessage("com.best.ytdlp", message, (response) => {
      if (chromeApi.runtime.lastError) {
        console.error(
          "Native Messaging Error:",
          chromeApi.runtime.lastError.message,
        );
        callback({ success: false, error: chromeApi.runtime.lastError.message });
      } else {
        callback({ success: true, data: response });
      }
    });
  }
}

