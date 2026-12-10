// Loaded first by the popup so the Android touch layout applies before the
// first paint (html.is-android in popup.css and popup.audio.css).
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
}
