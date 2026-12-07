# browsez UI kit

CSS only. No JS, no framework, no build step. One source for the look every app
in this monorepo keeps re-implementing.

Directive: **native components first, layered and modular; only design/draw what
cannot be shared.**

## Layer map

Layers only depend downwards: tokens ← base ← primitives ← patterns.

| Layer | File | What it holds |
| --- | --- | --- |
| 1. tokens | `tokens.css` | The single semantic token source: colour, spacing, radius, typography, motion. Dark is the default, light is `@media (prefers-color-scheme: light)`. |
| 2. base | `base.css` | Minimal reset (`box-sizing`, `margin: 0`), font stack, `:focus-visible` ring, `prefers-reduced-motion` opt-out, `::placeholder`, `[data-tap]` 44px floor, `[data-visually-hidden]`. |
| 3. primitives | `button.css` | Native `<button>` + `[data-variant="primary\|secondary\|danger\|icon"]`, disabled state. |
| 3. primitives | `field.css` | Native `<input>`, `<select>`, `<textarea>`, `<input type="range">`, `<label>`, invalid state, `accent-color`. |
| 3. primitives | `surface.css` | Card/panel (`[data-surface]`), settings row (`[data-row]` + `[data-hint]`), list row (`[data-list-row]`). One elevation level. |
| 3. primitives | `dialog.css` | Native `<dialog>` + `::backdrop`, sizes `popup` / `sheet` / `modal`, `dvh` max-height. |
| 3. primitives | `feedback.css` | Status line (`[role="status"]`), badge (`[data-badge]`), segmented control (`<fieldset data-segmented>` + radios). |

Load order: `tokens.css` first, `base.css` second, then any primitives you use.
No file `@import`s another one; the app's `<link>` order (or bundler order) is the
contract.

## Native-first rule

Every primitive is a real HTML element. The kit styles the element, not a
replacement for it:

| Need | Native backing | Kit hook |
| --- | --- | --- |
| Action | `<button>` | `data-variant` |
| Text/number input | `<input>`, `<textarea>` | `[data-field]` wrapper |
| Choice from a list | `<select>` (native arrow, native popup list) | nothing — `appearance: auto` |
| Toggle / multi-select | `<input type="checkbox">` | `accent-color` |
| Slider | `<input type="range">` | `accent-color` |
| Exclusive choice | `<input type="radio">` in `<fieldset>` | `data-segmented` |
| Group label | `<legend>` | `data-visually-hidden` for icon/segment groups |
| Modal | `<dialog>` + `showModal()` | `data-size` |
| Disclosure | `<details>` / `<summary>` | none yet — no JS accordion in the kit |
| Progress / meter | `<progress>`, `<meter>` | `accent-color` |

Consequences of the rule:

- No custom widget JS in this layer. Focus trap, Esc, inert background and arrow
  navigation inside a radio group come from the browser.
- No `appearance: none` on `<select>`: the arrow and the popup list stay native.
- No `role="switch"` slider with `::before`/`::after` thumbs: a checkbox tinted
  with `accent-color` is the switch.
- `outline: none` is only allowed in a file that also ships the `:focus-visible`
  rule (base.css), and only for `:focus:not(:focus-visible)`.

## What is shared, what is not

| Shared (this kit) | Not shared (stays in the app) |
| --- | --- |
| Colour, spacing, radius, type and motion tokens | Brand/accent overrides: one line per app, see the hook below |
| Control skin (button, field, surface, dialog, feedback) | Layout of a specific popup, newtab grid or overlay (grid/flex placement, fixed widths, drag handles) |
| Focus, disabled, invalid, reduced-motion behaviour | Product logic, data, copy and every string |
| One elevation level and one flat backdrop | Drawings that cannot be expressed by a native element (waveforms, gesture previews, drag/resize affordances) |
| Native segmented control, status line and badge | Toast timing (that is `shared/toast-kit/`), popup shell (that is `shared/popup-kit/`) |

`shared/popup-kit/` and `shared/toast-kit/` stay as they are: popup-kit builds
the popup shell/markup, the UI kit only owns the tokens and primitives they could
later consume.

## Per-app colour hook

`tokens.css` reads `--app-<token>` for every colour, so an app re-points a colour
without forking the kit and without breaking light/dark:

```css
:root {
  --app-accent: #1769e0;
  --app-accent-strong: #0f55ba;
}
```

Available hooks: `--app-surface`, `--app-surface-raised`, `--app-surface-hover`,
`--app-border`, `--app-border-strong`, `--app-text`, `--app-text-muted`,
`--app-text-faint`, `--app-accent`, `--app-accent-strong`, `--app-success`,
`--app-warning`, `--app-danger`, `--app-shadow-1`.

## How an app includes the kit

`ui-kit` is a shared kit: it lives only in `shared/ui-kit/` and
`shared/scripts/build-platform.mjs` copies it into `dist/<platform>/<app>/` at the
path that app expects (`KIT_TARGETS` in
`shared/scripts/platform-apps.mjs`):

| App | Copied to (inside `dist/<platform>/<app>/`) |
| --- | --- |
| gesture | `shared/ui-kit/` |
| homepage | `src/shared/ui-kit/` |
| session | `src/shared/ui-kit/` |
| pacs | `src/shared/ui-kit/` |
| reel | `popup/ui-kit/` |

Edit `shared/ui-kit/`; never a copy under `shared/apps/` or `dist/`
(`shared/tests/kit-vendor.test.mjs` fails on a vendored `*-kit` directory).

Include from the built app, tokens first:

```html
<link rel="stylesheet" href="src/shared/ui-kit/tokens.css" />
<link rel="stylesheet" href="src/shared/ui-kit/base.css" />
<link rel="stylesheet" href="src/shared/ui-kit/button.css" />
<link rel="stylesheet" href="src/shared/ui-kit/field.css" />
<link rel="stylesheet" href="src/shared/ui-kit/surface.css" />
<link rel="stylesheet" href="src/shared/ui-kit/dialog.css" />
<link rel="stylesheet" href="src/shared/ui-kit/feedback.css" />
```

App CSS loads **after** the kit and only sets layout plus the `--app-*` hooks.
Wave 1 ships the foundation only: no app consumes it yet.

## Mapping from today's class names

The class names each app grew on its own, and the primitive that replaces them.
Nothing is renamed in Wave 1 — this is the target for the adoption wave.

| Today | Becomes |
| --- | --- |
| `.btn`, `.btn-primary`, `.btn-secondary`, `.btn-sm`, `.fvp-btn`, `.quick-action-btn`, `.undo-bar-btn`, `.tenzaa-action-btn`, `.secondary-btn`, `.danger-btn`, `button.primary`, `button.danger` | `<button data-variant="primary\|secondary\|danger">`; `.btn-sm` → `data-tap` / compact size from the surrounding layout |
| `.icon-btn`, `.icon-action-btn`, `.audio-icon-button` | `<button data-variant="icon">` with an `aria-label` (or `[data-visually-hidden]` text) |
| `.popup-card`, `.card`, `.site-card`, `.audio-volume-panel`, `.settings-section` | `[data-surface]` (nested → `[data-surface="plain"]`) |
| `.settings-inline-row`, `.token-row`, `.sync-input-row`, `.sync-input-rowlabel`, `label + input` pairs | `[data-row]` + `[data-row-label]` + `[data-hint]` |
| `.muted` | `[data-hint]` (or `--text-muted`) |
| `.input-text`, `.input-select`, `.mac-slider` | bare `<input>` / `<select>` / `<input type="range">`, or `[data-field]` wrapper when a label/hint is needed |
| `.segmented-control`, `.segment-option`, `.segment-option span` (hidden radio + span, in homepage/pacs/session) | `<fieldset data-segmented>` + `<label><input type="radio"><span>` |
| `.settings-modal` (div-based modal) | `<dialog data-size="modal">` + `showModal()` |
| `.status-badge`, `.status-idle/-syncing/-success/-error`, `.sync-status`, `.status`, `.audio-volume-status`, `.backup-status`, `.quick-action-status` | `[role="status"]` + `data-tone` for a line, `[data-badge]` + `data-tone` for a pill |
| `.mac-kbd-badge` (deleted with `shared/platform-mac/tokens.css`) | nothing — use `[data-badge]` if an app really needs a key hint |

## Non-goals

- No gradients, no glow, no glassmorphism: `backdrop-filter`/`blur` and gradient
  backgrounds are a regression (see `shared/tests/ui-kit.test.mjs`).
- No second elevation level: one `--shadow-1` for cards and dialogs.
- No JS widget: if a native element cannot express the interaction, it stays in
  the app as a documented exception.
