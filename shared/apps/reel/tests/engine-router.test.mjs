import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = fs.existsSync(path.join(ROOT, 'Reel', 'manifest.json'))
  ? path.join(ROOT, 'Reel')
  : ROOT;
const { isAmbiguousSocialUrl, isMagnetUrl, recommendEngine } = await import(
  pathToFileURL(path.join(EXT_DIR, 'popup/engineRouter.js')).href
);

test('engineRouter: magnet links route to gopeed and reject control chars', () => {
  const magnet = 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=test';
  assert.equal(isMagnetUrl(magnet), true);
  assert.equal(isMagnetUrl(magnet + '\n'), false);
  assert.equal(recommendEngine({ url: magnet }).engine, 'gopeed');
});

test('engineRouter: raw HLS/DASH streams prefer N_m3u8DL-RE only when installed', () => {
  const hls = 'https://cdn.example.com/hls/master.m3u8?token=abc';
  const dash = 'https://cdn.example.com/live/stream.mpd';
  assert.equal(
    recommendEngine({ url: hls, availableTools: { 'n-m3u8dl-re': { available: true } } }).engine,
    'n-m3u8dl-re',
  );
  assert.equal(
    recommendEngine({ url: dash, availableTools: { 'n-m3u8dl-re': { available: false } } }).engine,
    'ytdlp',
  );
  // /dashboard must not match .mpd
  assert.equal(recommendEngine({ url: 'https://example.com/dashboard/stats' }).engine, 'ytdlp');
});

test('engineRouter: direct files and HTTP headers route to gopeed', () => {
  for (const url of [
    'https://releases.ubuntu.com/ubuntu-24.04.iso',
    'https://cdn.example.com/archive.zip?dl=1',
    'https://cdn.example.com/clip.mp4',
    'https://pixeldrain.com/api/file/abc123',
  ]) {
    assert.equal(recommendEngine({ url }).engine, 'gopeed', url);
  }
  assert.equal(
    recommendEngine({
      url: 'https://example.com/download?id=42',
      contentType: 'application/octet-stream',
    }).engine,
    'gopeed',
  );
  assert.equal(
    recommendEngine({
      url: 'https://example.com/download?id=42',
      contentDisposition: 'attachment; filename="report.pdf"',
    }).engine,
    'gopeed',
  );
});

test('engineRouter: bulk/file hosts route to cyberdrop-dl', () => {
  for (const url of [
    'https://bunkr.cr/a/abc123',
    'https://bunkrr.su/f/xyz',
    'https://gofile.io/d/abc123',
    'https://www.mediafire.com/file/xyz/archive.bin/file',
    'https://mega.nz/folder/abc#key',
    'https://1fichier.com/?abc123',
    'https://buzzheavier.com/abc123',
    'https://pixeldrain.com/l/list123',
    'https://coomer.su/onlyfans/user/test',
    'https://kemono.cr/patreon/user/123',
    'https://erome.com/a/abc',
  ]) {
    assert.equal(recommendEngine({ url }).engine, 'cyberdrop-dl', url);
  }
});

test('engineRouter: galleries, manga, and booru route to gallery-dl', () => {
  for (const url of [
    'https://www.pixiv.net/en/artworks/123456',
    'https://www.deviantart.com/artist/art/work-1',
    'https://danbooru.donmai.us/posts/123',
    'https://mangadex.org/title/abc',
    'https://www.artstation.com/artwork/xyz',
    'https://www.flickr.com/photos/user/123',
  ]) {
    assert.equal(recommendEngine({ url }).engine, 'gallery-dl', url);
  }
});

test('engineRouter: video sites route to ytdlp and avoid substring traps', () => {
  for (const url of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ',
    'https://www.tiktok.com/@user/video/123456',
    'https://www.instagram.com/reel/abc123/',
    'https://www.facebook.com/reel/123456',
    'https://overdrive.com/media/123',
    'https://megaphone.fm/episode/123',
    'https://datatransfer.org/page',
    'https://notgofile.io/watch',
  ]) {
    assert.equal(recommendEngine({ url }).engine, 'ytdlp', url);
  }
});

test('engineRouter: ambiguous social posts use hasVideoStream signal', () => {
  const xPost = 'https://x.com/user/status/123456';
  const igPost = 'https://www.instagram.com/p/abc123/';
  const redditPost = 'https://www.reddit.com/r/pics/comments/abc/title/';

  assert.equal(isAmbiguousSocialUrl(xPost), true);
  assert.equal(isAmbiguousSocialUrl(igPost), true);
  assert.equal(isAmbiguousSocialUrl(redditPost), true);
  assert.equal(isAmbiguousSocialUrl('https://www.instagram.com/reel/abc123/'), false);

  assert.equal(recommendEngine({ url: xPost, hasVideoStream: true }).engine, 'ytdlp');
  assert.equal(recommendEngine({ url: xPost, hasVideoStream: false }).engine, 'gallery-dl');
  assert.equal(recommendEngine({ url: igPost, hasVideoStream: false }).engine, 'gallery-dl');
});
