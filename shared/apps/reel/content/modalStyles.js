window.Reel = window.Reel || {};

// Styles for the download modal. The modal lives in a closed shadow root (so
// the page cannot read or drive its controls), which page/content CSS cannot
// reach; the rules are therefore injected into the shadow root from here.
//
// shortcut: the shadow root is isolated from the popup's <link>ed ui-kit and
// this app has no bundler, so the kit's tokens/base/dialog layers are restated
// once below instead of loaded. Only kit token names are used; the shell is the
// native <dialog> primitive (::backdrop, dvh max-height, Esc/focus trap/inert
// page from showModal()), not a hand-rolled overlay div.
Reel.MODAL_CSS = `
:host {
  all: initial;

  /* ui-kit tokens.css, bridged into the shadow root so page-defined custom
     properties cannot leak into the modal. */
  --surface: var(--app-surface, #1c1c1e);
  --surface-raised: var(--app-surface-raised, #2c2c2e);
  --surface-hover: var(--app-surface-hover, rgba(255, 255, 255, 0.08));
  --border: var(--app-border, rgba(255, 255, 255, 0.12));
  --border-strong: var(--app-border-strong, rgba(255, 255, 255, 0.22));
  --text: var(--app-text, #ffffff);
  --text-muted: var(--app-text-muted, rgba(235, 235, 245, 0.65));
  --text-faint: var(--app-text-faint, rgba(235, 235, 245, 0.35));
  --accent: var(--app-accent, #f87171);
  --accent-strong: var(--app-accent-strong, #ef4444);
  --success: var(--app-success, #30d158);
  --warning: var(--app-warning, #ff9f0a);
  --danger: var(--app-danger, #ff453a);
  --shadow-1: var(--app-shadow-1, 0 4px 16px rgba(0, 0, 0, 0.35));

  --space-1: 4px;
  --space-2: 6px;
  --space-3: 8px;
  --space-4: 10px;
  --space-5: 12px;
  --space-6: 16px;

  --radius-sm: 6px;
  --radius-md: 10px;
  --radius-lg: 14px;
  --radius-full: 999px;

  --font-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, "Helvetica Neue", Helvetica, Arial, sans-serif;
  --text-xs: 10px;
  --text-sm: 11px;
  --text-md: 12px;
  --text-lg: 13px;
  --leading: 1.45;

  --duration-fast: 0.15s;
  --ease: cubic-bezier(0.4, 0, 0.2, 1);
}

/* ui-kit dialog.css: native <dialog>, one flat scrim, never wider/taller than
   the viewport, and the dialog itself scrolls. */
dialog#tenzaa-download-modal {
  box-sizing: border-box;
  width: min(440px, calc(100vw - 32px));
  max-width: 100%;
  max-height: calc(100dvh - 32px);
  margin: auto;
  padding: var(--space-6);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-raised);
  color: var(--text);
  color-scheme: dark;
  font-family: var(--font-ui);
  font-size: var(--text-lg);
  line-height: var(--leading);
  box-shadow: var(--shadow-1);
  overflow-y: auto;
  overscroll-behavior: contain;
}

dialog#tenzaa-download-modal[open] {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
  animation: tenzaa-slide-up 0.25s cubic-bezier(0.16, 1, 0.3, 1);
}

dialog#tenzaa-download-modal[open]::backdrop {
  animation: tenzaa-fade-in 0.2s ease-out;
}

dialog#tenzaa-download-modal::backdrop {
  background: rgba(0, 0, 0, 0.65);
}

@keyframes tenzaa-fade-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes tenzaa-slide-up {
  from {
    opacity: 0;
    transform: translateY(15px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  dialog#tenzaa-download-modal[open],
  dialog#tenzaa-download-modal[open]::backdrop {
    animation: none;
  }
}

/* ui-kit base.css: the one focus ring. */
:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

:focus:not(:focus-visible) {
  outline: none;
}

.tenzaa-header {
  align-items: center;
  display: flex;
  gap: var(--space-5);
}

.tenzaa-thumb {
  background: #000;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  height: 75px;
  object-fit: cover;
  width: 120px;
}

.tenzaa-meta-info,
.tenzaa-field {
  display: flex;
  flex-direction: column;
}

.tenzaa-meta-info {
  flex: 1;
  gap: var(--space-1);
  min-width: 0;
}

.tenzaa-field {
  gap: var(--space-2);
}

.tenzaa-title {
  color: var(--text);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.4;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tenzaa-duration {
  color: var(--text-muted);
  font-size: var(--text-md);
}

.tenzaa-platform-tag {
  align-self: flex-start;
  background: color-mix(in srgb, var(--accent) 20%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  border-radius: var(--radius-sm);
  color: var(--accent);
  font-size: var(--text-xs);
  font-weight: 700;
  padding: 2px var(--space-2);
  text-transform: uppercase;
}

/* 11px uppercase labels need 4.5:1: --text-muted (0.65 alpha), not 0.45. */
.tenzaa-field label,
.tenzaa-settings-grid label {
  color: var(--text-muted);
  font-size: var(--text-sm);
  font-weight: 600;
  letter-spacing: 0.5px;
  text-transform: uppercase;
}

/* ui-kit field.css: native controls, native select arrow, focus from base. */
.tenzaa-select,
.tenzaa-input {
  width: 100%;
  min-height: 40px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: var(--text-md);
}

.tenzaa-select {
  padding: var(--space-2) var(--space-3);
  cursor: pointer;
}

.tenzaa-input {
  padding: 0 var(--space-3);
}

.tenzaa-select:hover,
.tenzaa-input:hover {
  border-color: var(--border-strong);
}

.tenzaa-select:focus-visible,
.tenzaa-input:focus-visible {
  border-color: var(--accent);
}

.tenzaa-media-hint {
  background: var(--surface-hover);
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  font-size: var(--text-md);
  line-height: 1.4;
  padding: var(--space-3) var(--space-4);
  word-break: break-all;
}

.tenzaa-settings-grid {
  align-items: center;
  display: grid;
  gap: var(--space-4);
  grid-template-columns: 1fr 96px;
}

.tenzaa-buttons {
  display: flex;
  gap: var(--space-5);
  margin-top: var(--space-3);
}

.tenzaa-btn-cancel,
.tenzaa-btn-stop,
.tenzaa-btn-download {
  flex: 1;
  min-height: 40px;
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-hover);
  color: var(--text);
  cursor: pointer;
  font: inherit;
  font-size: var(--text-lg);
  font-weight: 600;
  transition:
    background-color var(--duration-fast) var(--ease),
    border-color var(--duration-fast) var(--ease);
}

.tenzaa-btn-cancel:hover,
.tenzaa-btn-stop:hover {
  background: var(--surface-raised);
  border-color: var(--border-strong);
}

.tenzaa-btn-download {
  flex: 2;
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}

.tenzaa-btn-download:hover {
  background: var(--accent-strong);
  border-color: var(--accent-strong);
}
`;
