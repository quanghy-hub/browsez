/**
 * macOS & Chromium Keyboard Shortcuts Adapter
 * Handles platform detection, modifier normalization, and Apple HIG key symbols.
 */

/**
 * Detects if the current environment is running on macOS.
 * Works in Browser context, Web Worker, and Node.js.
 *
 * @returns {boolean}
 */
export function isMacOS() {
  if (typeof navigator !== 'undefined') {
    if (navigator.userAgentData?.platform) {
      return /^macos/i.test(navigator.userAgentData.platform);
    }
    if (navigator.platform) {
      return /mac/i.test(navigator.platform);
    }
    if (navigator.userAgent) {
      return /macintosh|mac os x/i.test(navigator.userAgent);
    }
  }
  if (typeof process !== 'undefined' && process.platform) {
    return process.platform === 'darwin';
  }
  return false;
}

/**
 * Normalizes a KeyboardEvent into a canonical key string.
 * Example: Cmd+K on Mac, Ctrl+K on Windows/Linux.
 *
 * @param {KeyboardEvent} event
 * @returns {string} e.g. "Cmd+Shift+P", "Ctrl+Alt+S"
 */
export function normalizeShortcut(event) {
  if (!event || !event.key) return '';

  const isMac = isMacOS();
  const parts = [];

  // On Mac, metaKey is Command (Cmd).
  // On Windows/Linux, ctrlKey is primary modifier.
  const hasPrimary = isMac ? event.metaKey : event.ctrlKey;
  const hasSecondary = isMac ? event.ctrlKey : event.metaKey;

  if (hasPrimary) parts.push(isMac ? 'Cmd' : 'Ctrl');
  if (event.altKey) parts.push(isMac ? 'Option' : 'Alt');
  if (event.shiftKey) parts.push('Shift');
  if (hasSecondary) parts.push(isMac ? 'Ctrl' : 'Meta');

  let key = event.key;
  if (key === ' ') key = 'Space';
  else if (key.length === 1) key = key.toUpperCase();

  // Ignore bare modifier key presses
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) {
    return '';
  }

  parts.push(key);
  return parts.join('+');
}

/**
 * Formats a canonical shortcut string into an Apple HIG display string or standard display.
 * Example on Mac: "Cmd+Shift+P" -> "⌘⇧P" or "⌘ Shift P"
 *
 * @param {string} shortcut
 * @param {boolean} [macStyle] Defaults to isMacOS()
 * @returns {string}
 */
export function formatShortcutDisplay(shortcut, macStyle = isMacOS()) {
  if (!shortcut) return '';

  if (!macStyle) {
    return shortcut.replace(/\bCmd\b/g, 'Ctrl');
  }

  return shortcut
    .replace(/\bCmd\b/gi, '⌘')
    .replace(/\bOption\b|\bAlt\b/gi, '⌥')
    .replace(/\bShift\b/gi, '⇧')
    .replace(/\bCtrl\b/gi, '⌃')
    .replace(/\bEscape\b/gi, '⎋')
    .replace(/\bEnter\b/gi, '↩')
    .replace(/\bBackspace\b/gi, '⌫')
    .replace(/\+/g, ' ');
}
