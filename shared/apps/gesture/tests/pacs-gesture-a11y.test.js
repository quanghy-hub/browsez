// Gesture popup a11y audit: tokenized colours, real <label> elements, polite
// live regions, no fake-button headings, aria-busy while the popup loads.
const fs = require('fs');
const path = require('path');
const { createSandbox, load, flush, FakeElement } = require('./content-helpers.js');

const ROOT = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), 'utf8');

module.exports = async ({ runTest, assert }) => {
    await runTest('popup CSS: field/label colours tokenized so the light scheme stays readable', () => {
        const css = read('ui/popup/popup.css');
        // Field rule uses kit tokens (field.css: surface-raised bg, radius-sm, 32px min-height).
        const fieldRule = css.match(/select,\s*input\[type='number'\][\s\S]*?\n\}/);
        assert.ok(fieldRule, 'field rule found');
        assert.match(fieldRule[0], /background:\s*var\(--surface-raised\)/);
        assert.match(fieldRule[0], /border-radius:\s*var\(--radius-sm\)/);
        assert.match(fieldRule[0], /min-height:\s*32px/);
        assert.doesNotMatch(fieldRule[0], /#111827|#f9fafb/);
        // Heading + labels/chips use text tokens, never the old light-grey hexes.
        assert.match(css, /\.header h1\s*\{[^}]*font-size:\s*var\(--text-lg\)/s);
        assert.match(css, /\.label-main\s*\{[^}]*color:\s*var\(--text\)/s);
        assert.match(css, /\.label-sub\s*\{[^}]*color:\s*var\(--text-muted\)/s);
        assert.match(css, /\.host-chip\s*\{[^}]*color:\s*var\(--text\)/s);
        assert.doesNotMatch(css, /#e5e7eb|#9ca3af|#374151/);
        // Desktop [data-tap] reset stays; the mobile sheet owns the 44px floor.
        assert.match(css, /\[data-tap\]\s*\{\s*min-width:\s*0;\s*min-height:\s*0;/);
    });

    await runTest('popup shell: real labels, aria-live status, sync radios tappable, h2 not a fake button', () => {
        const shell = read('ui/popup/popup-shell.html');
        // Every non-empty span.label-main became a <label for> pointing at an existing id.
        const spans = [...shell.matchAll(/<span class="label-main">([^<]+)<\/span>/g)];
        assert.equal(spans.length, 0, `remaining span.label-main: ${spans.map((m) => m[1]).join(', ')}`);
        const labelFors = [...shell.matchAll(/<label class="label-main" for="([^"]+)">/g)].map((m) => m[1]);
        assert.ok(labelFors.length >= 30, `expected >=30 label-main labels, got ${labelFors.length}`);
        for (const id of labelFors) {
            assert.ok(shell.includes(`id="${id}"`), `label target #${id} exists`);
        }
        // Status regions announce politely.
        assert.match(shell, /<p id="backup-status"[^>]*aria-live="polite"/);
        assert.match(shell, /<div id="offline-translate-status"[^>]*aria-live="polite"/);
        // All sync-profile radios are tap targets.
        const radios = [...shell.matchAll(/<input[^>]*name="sync-profile"[^>]*>/g)];
        assert.ok(radios.length >= 2, 'sync radios present');
        for (const radio of radios) assert.match(radio[0], /data-tap/);
        // Panel headings stay semantic headings (no role=button / tabindex on h2 itself),
        // and every collapsible panel header contains a real <button> toggle for keyboard/SR users.
        const h2s = [...shell.matchAll(/<h2[\s\S]*?<\/h2>/g)].map((m) => m[0]);
        assert.ok(h2s.length >= 9, 'panel h2s present');
        const panelHeaders = h2s.filter((h2) => h2.includes('data-panel-header'));
        assert.equal(panelHeaders.length, 9, `expected 9 collapsible panel headers, got ${panelHeaders.length}`);
        for (const h2 of h2s) {
            assert.doesNotMatch(h2, /role="button"/);
            assert.doesNotMatch(h2, /tabindex/);
            // Drag handle and a real panel toggle button live inside each accordion header.
            if (h2.includes('data-panel-header')) {
                assert.match(h2, /data-drag-handle/);
                const buttons = [...h2.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
                const toggleBtn = buttons.find(
                    (btn) => btn.includes('data-panel-toggle') || (btn.includes('aria-expanded=') && btn.includes('aria-controls='))
                );
                assert.ok(
                    toggleBtn,
                    `panel header must contain a real <button> toggle (data-panel-toggle or aria-expanded+aria-controls): ${h2.slice(0, 120)}`
                );
                assert.match(toggleBtn, /\btype="button"/, 'panel toggle button must have type="button"');
            }
        }
    });

    await runTest('popup init: aria-busy on the popup root while loading, removed after, null-guarded', async () => {
        const setup = (popupRoot) => {
            const sandbox = createSandbox();
            sandbox.navigator = { userAgent: 'Node.js test' };
            sandbox.HTMLInputElement = FakeElement;
            sandbox.HTMLTextAreaElement = FakeElement;
            sandbox.chrome = {
                tabs: { query: (_q, cb) => cb([]) },
                storage: { onChanged: { addListener: () => {} } }
            };
            const ext = sandbox.GestureExtension;
            ext.ui = {};
            ext.shared.apiServices = { TRANSLATE_PROVIDER_OPTIONS: [], OCR_PROVIDER_OPTIONS: [] };
            ext.shared.storage = { getConfig: async () => ({}) };
            ext.shared.config = { STORAGE_KEY: 'gesture-config', normalizeConfig: (c) => c };
            ext.shared.cloudflareSync = { loadSettings: async () => ({}) };
            ext.ui.popupUtils = {
                fillProviderOptions: () => {},
                getHostFromUrl: () => '',
                safeGetElementById: () => null
            };
            ext.ui.popupFieldMap = { FIELD_MAP: [] };
            ext.ui.popupSyncPanel = {
                initSyncPanel: () => ({ renderSyncSettings: () => {}, loadBackupStatus: async () => {} })
            };
            ext.ui.popupPanelReorder = { initPanelReorder: () => ({ applyPanelOrder: () => {} }) };
            ext.ui.popupElements = { popupRoot, panelCards: [], dragHandles: [] };
            ext.ui.popupRender = { render: () => {} };
            ext.ui.popupSave = { save: async (c) => c };
            ext.ui.popupEvents = { registerAll: () => {} };
            return sandbox;
        };

        const root = new FakeElement('main');
        load(setup(root), 'ui/popup/popup.js');
        assert.equal(root.getAttribute('aria-busy'), 'true', 'busy while loading');
        await flush();
        await flush();
        assert.equal(root.getAttribute('aria-busy'), null, 'busy cleared after init');

        // A missing popup root must not break init (guarded setAttribute).
        load(setup(null), 'ui/popup/popup.js');
        await flush();
    });

    await runTest('mobile popup CSS: 44px hit areas when the mobile sheet is built', () => {
        const mobilePath = path.join(ROOT, 'ui/popup/popup-mobile.css');
        if (!fs.existsSync(mobilePath)) return; // desktop build has no mobile sheet
        const css = fs.readFileSync(mobilePath, 'utf8');
        assert.match(css, /\[data-tap\]\s*\{\s*min-width:\s*44px;\s*min-height:\s*44px;/);
        assert.match(css, /\.header[^{]*\{[^}]*min-height:\s*44px/s, 'header controls get a 44px floor');
        assert.match(css, /(\.item|\.toggle|\.checkbox-label|\.host-blacklist-row)[^{]*\{[^}]*min-height:\s*32px/s, 'checkbox rows get a 32px hit area');
        assert.match(css, /\.card \[data-tap\] \{[^}]*min-height:\s*32px/s, 'controls inside cards are capped at a 32px floor so rows stay compact');
        const tile = css.match(/\.provider-tile input\[type='checkbox'\]\s*\{[^}]*\}/s);
        assert.ok(tile, 'provider-tile checkbox rule present');
        assert.match(tile[0], /padding:\s*15px|min-width:\s*44px|min-height:\s*44px/, 'tile checkbox hit area >= 44px');
    });
};
