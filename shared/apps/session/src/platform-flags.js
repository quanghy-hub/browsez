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
  // keep it in sync with visualViewport/orientation/resize. Take the MAXIMUM
  // of every reported height instead of preferring visualViewport/innerHeight:
  // at first paint those two can be tiny in a content-sized viewport (and
  // innerWidth > innerHeight can misread as landscape), which would pin the
  // sheet short forever because the sheet height itself feeds back into them.
  // Screen dimensions are physical and constant, so the max is stable and
  // maximal; in landscape screen.height is the short side, which still covers
  // the visual viewport, and the keyboard no longer shrinks the sheet (the
  // popup scrolls internally instead).
  const computePopupHeight = () => {
    const s = window.screen || {};
    const vv = window.visualViewport;
    const candidates = [
      s.height,
      s.availHeight,
      vv?.height,
      window.innerHeight,
      document.documentElement?.clientHeight,
    ];
    let max = 0;
    for (const v of candidates) {
      if (typeof v === "number" && Number.isFinite(v) && v > max) max = v;
    }
    return max;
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
    window.addEventListener?.("resize", applyPopupHeight);
  } catch {
    // Static pin from first paint still applies.
  }
}
