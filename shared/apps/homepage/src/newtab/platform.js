/** Platform checks for the shared modules (see platform-flags.js for the CSS side). */
const rootHasClass = (name) =>
  typeof document !== 'undefined' && !!document.documentElement?.classList?.contains(name);

function userAgent() {
  return typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
}

export function isFirefox() {
  if (rootHasClass('is-firefox')) return true;
  if (
    typeof browser !== 'undefined' &&
    typeof browser.runtime?.getBrowserInfo === 'function'
  ) {
    return true;
  }
  return /\b(?:Firefox|FxiOS)\//.test(userAgent());
}

export function isAndroid() {
  if (rootHasClass('is-android')) return true;
  if (/Android/i.test(userAgent())) return true;
  return (
    typeof navigator !== 'undefined' && navigator.userAgentData?.platform === 'Android'
  );
}
