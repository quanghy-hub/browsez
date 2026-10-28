// Loaded first by the popup so the Android touch layout applies before the
// first paint (html.is-android in popup.css and popup.audio.css).
if (/Android/i.test(navigator.userAgent)) {
  document.documentElement.classList.add("is-android");
}
