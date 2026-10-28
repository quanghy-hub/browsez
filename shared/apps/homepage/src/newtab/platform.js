/** Platform checks for the shared modules (see platform-flags.js for the CSS side). */
const rootHasClass = (name) =>
  typeof document !== 'undefined' && !!document.documentElement?.classList?.contains(name);

export function isFirefox() {
  return rootHasClass('is-firefox');
}

export function isAndroid() {
  return rootHasClass('is-android');
}
