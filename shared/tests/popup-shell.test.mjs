import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseShellMarker, renderShell } from '../scripts/html-shell.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('shell marker: base path and attributes are parsed, keys are case-insensitive', () => {
    const marker = '<!--@shell src/shared/popup-kit/sync-popup.html switchBackup=1 viewport="width=device-width, initial-scale=1"\n-->';
    const parsed = parseShellMarker(marker);
    assert.equal(parsed.base, 'src/shared/popup-kit/sync-popup.html');
    assert.equal(parsed.attrs.switchbackup, '1');
    assert.equal(parsed.attrs.viewport, 'width=device-width, initial-scale=1');
});

test('shell marker: marking keys with no value still counts as set', () => {
    const parsed = parseShellMarker('<!--@shell x.html restoreAB-->');
    assert.deepEqual(parsed.attrs, { restoreab: '' });
});

test('renderShell keeps a block only when its key is set', () => {
    const shell = 'a<!--@if one-->ONE<!--/@if-->b<!--@if two-->TWO<!--/@if-->c';
    assert.equal(renderShell(shell, { one: '1' }), 'aONEbc');
    assert.equal(renderShell(shell, {}), 'abc');
});

test('renderShell replaces vars from the marker and leaves unknown ones empty', () => {
    assert.equal(renderShell('<meta content="{{VIEWPORT}}" data-x="{{MISSING}}">', { viewport: 'w=1' }), '<meta content="w=1" data-x="">');
});

test('the popup shell has exactly one of each region the app pages rely on', () => {
    const shell = readFileSync(path.join(ROOT, 'shared', 'popup-kit', 'sync-popup.html'), 'utf8');
    for (const key of ['platformFlags', 'switchBackup', 'restoreAB']) {
        assert.equal(shell.split(`<!--@if ${key}-->`).length - 1, 1, `${key} block is defined once`);
    }
    assert.equal(shell.split('{{VIEWPORT}}').length - 1, 1);
    assert.equal(shell.split('{{MACOS_CHECKED}}').length - 1, 1);
});

test('session and pacs pages are markers into that one shell', () => {
    for (const app of ['session', 'pacs']) {
        const page = readFileSync(path.join(ROOT, 'shared', 'apps', app, 'src', 'popup.html'), 'utf8');
        const marker = parseShellMarker(page);
        assert.ok(marker, `${app} popup.html is a shell marker`);
        assert.equal(marker.base, 'src/shared/popup-kit/sync-popup.html');
    }
});

test('gesture popup: desktop and mobile pages are markers into one shell', () => {
    const shell = readFileSync(path.join(ROOT, 'shared', 'apps', 'gesture', 'ui', 'popup', 'popup-shell.html'), 'utf8');
    for (const key of ['tts', 'forum', 'mobile_css']) {
        assert.equal(shell.split(`<!--@if ${key}-->`).length - 1, 1, `${key} block is defined once`);
    }

    const readMarker = (page) => parseShellMarker(readFileSync(page, 'utf8'));
    const desktop = readMarker(path.join(ROOT, 'shared', 'apps', 'gesture', 'ui', 'popup', 'popup.html'));
    const mobile = readMarker(path.join(ROOT, 'platforms', 'mobile', 'gesture', 'files', 'ui', 'popup', 'popup.html'));
    assert.ok(desktop, 'desktop popup.html is a shell marker');
    assert.ok(mobile, 'mobile popup.html is a shell marker');
    assert.equal(desktop.base, 'ui/popup/popup-shell.html');
    assert.equal(mobile.base, 'ui/popup/popup-shell.html');

    const desktopHtml = renderShell(shell, desktop.attrs);
    assert.match(desktopHtml, /youtube-subtitles-tts/);
    assert.match(desktopHtml, /panel-forum/);
    assert.ok(!desktopHtml.includes('popup-mobile.css'));
    assert.match(desktopHtml, /id="profile-macbook" value="macbook" checked/);
    assert.ok(!desktopHtml.includes('value="mobile" selected'));

    const mobileHtml = renderShell(shell, mobile.attrs);
    assert.ok(!mobileHtml.includes('youtube-subtitles-tts'), 'mobile has no dead TTS controls');
    assert.ok(!mobileHtml.includes('panel-forum'), 'mobile drops the forum layout');
    assert.match(mobileHtml, /popup-mobile\.css/);
    assert.match(mobileHtml, /value="mobile" selected/);
    assert.match(mobileHtml, /id="profile-mobile" value="mobile" checked/);
    assert.match(mobileHtml, /viewport-fit=cover/);
});

test('no gesture platform ships a forked popup page, stylesheet or renderer', () => {
    const overlayDir = (platform) => path.join(ROOT, 'platforms', platform, 'gesture', 'files', 'ui', 'popup');
    for (const platform of ['chromez', 'firefoxz', 'mobile']) {
        const dir = overlayDir(platform);
        if (!existsSync(dir)) continue;
        const files = readdirSync(dir);
        for (const fork of ['popup.css', 'popup-render.js', 'popup-sync-panel.js', 'popup-events.js', 'popup.js']) {
            assert.ok(!files.includes(fork), `${platform} must not fork ${fork} (use shell parameters or shared code)`);
        }
        if (files.includes('popup.html')) {
            assert.ok(parseShellMarker(readFileSync(path.join(dir, 'popup.html'), 'utf8')), `${platform} popup.html is a marker`);
        }
    }
});
