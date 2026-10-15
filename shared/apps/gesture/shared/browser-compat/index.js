/**
 * Universal WebExtension API wrapper
 * Supports Chrome (chrome.*) and Firefox (browser.* / chrome.*)
 */

export const isFirefox = typeof navigator !== 'undefined' && /firefox/i.test(navigator.userAgent);
export const isChromium = !isFirefox;

/**
 * Normalizes the WebExtension API root.
 * In Firefox: returns globalThis.browser (Promise-based)
 * In Chrome: returns globalThis.chrome (MV3 supports Promises)
 */
export const extApi = typeof globalThis.browser !== 'undefined'
  ? globalThis.browser
  : typeof globalThis.chrome !== 'undefined'
    ? globalThis.chrome
    : null;

/**
 * Gets a URL to a resource packaged with the extension.
 *
 * @param {string} path
 * @returns {string}
 */
export function getExtensionUrl(path) {
  if (extApi?.runtime?.getURL) {
    return extApi.runtime.getURL(path);
  }
  return path;
}
