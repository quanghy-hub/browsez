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
  // pixel height before first paint so popup.css can fill the display, then
  // keep it in sync with visualViewport/orientation: rotating to landscape
  // must shrink the sheet instead of overflowing the small height.
  const computePopupHeight = () => {
    const s = window.screen || {};
    const vv = window.visualViewport;
    const landscape =
      (typeof s.orientation?.type === "string" && s.orientation.type.startsWith("landscape")) ||
      window.innerWidth > window.innerHeight;
    if (landscape && typeof vv?.height === "number" && vv.height > 0) return vv.height;
    if (typeof s.height === "number" && s.height > 0) return s.height;
    if (typeof s.availHeight === "number" && s.availHeight > 0) return s.availHeight;
    return typeof vv?.height === "number" && vv.height > 0 ? vv.height : 0;
  };
  const applyPopupHeight = () => {
    const h = computePopupHeight();
    if (h > 0) {
      document.documentElement.style.setProperty("--popup-h", h + "px");
    }
  };
  try {
    applyPopupHeight();
  } catch {
    // Screen height is a progressive enhancement; CSS fallback still applies.
  }
  try {
    window.visualViewport?.addEventListener("resize", applyPopupHeight);
    window.addEventListener?.("orientationchange", applyPopupHeight);
  } catch {
    // Static pin from first paint still applies.
  }
}
