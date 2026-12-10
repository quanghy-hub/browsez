// Loaded first by the popup so the Android touch layout applies before the
// first paint (html.is-android in popup.css and popup.audio.css).
const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
let coarsePointer = false;
try {
  coarsePointer =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(pointer: coarse)").matches
      : false;
} catch {
  coarsePointer = false;
}
if (/Android/i.test(ua) || coarsePointer) {
  document.documentElement.classList.add("is-android");
  // Mobile popup viewports are sized by content, so 100vh/100dvh resolve to
  // the small rendered height and the sheet never expands. Pin an explicit
  // pixel height from the screen so popup.css can fill the display.
  try {
    const s = window.screen || {};
        const h = (typeof s.height === 'number' && s.height > 0) ? s.height : s.availHeight;
    if (typeof h === "number" && h > 0) {
      document.documentElement.style.setProperty("--popup-h", h + "px");
    }
  } catch {
    // Screen height is a progressive enhancement; CSS fallback still applies.
  }
}
