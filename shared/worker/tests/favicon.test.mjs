import assert from 'node:assert/strict';
import test from 'node:test';

import worker from '../src/index.js';
import {
  FAVICON_CACHE_TTL_MS,
  FAVICON_MISS_TTL_MS,
  extractIconLinksFromHtml,
  extractIconLinksFromManifest,
  getFaviconKey,
  handleFaviconRequest,
  isSafePublicUrl,
  normalizeFaviconDomain,
  parseImageDimensions,
  resolveBestFavicon,
  scoreFaviconCandidate,
} from '../src/favicon.js';

function crc32Png(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePng(width, height) {
  // Full signature + IHDR chunk (13 data bytes) + CRC32 — truncated headers must be rejected.
  const data = new Uint8Array(13);
  data[0] = (width >>> 24) & 0xff;
  data[1] = (width >>> 16) & 0xff;
  data[2] = (width >>> 8) & 0xff;
  data[3] = width & 0xff;
  data[4] = (height >>> 24) & 0xff;
  data[5] = (height >>> 16) & 0xff;
  data[6] = (height >>> 8) & 0xff;
  data[7] = height & 0xff;
  data[8] = 8;
  data[9] = 2;
  const type = new Uint8Array([0x49, 0x48, 0x44, 0x52]);
  const chunk = new Uint8Array(17);
  chunk.set(type, 0);
  chunk.set(data, 4);
  const crc = crc32Png(chunk);
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13], 8);
  bytes.set(chunk, 12);
  bytes[29] = (crc >>> 24) & 0xff;
  bytes[30] = (crc >>> 16) & 0xff;
  bytes[31] = (crc >>> 8) & 0xff;
  bytes[32] = crc & 0xff;
  return bytes;
}

function makeGif(width, height) {
  const bytes = new Uint8Array(10);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
  bytes[6] = width & 0xff;
  bytes[7] = (width >>> 8) & 0xff;
  bytes[8] = height & 0xff;
  bytes[9] = (height >>> 8) & 0xff;
  return bytes;
}

function makeIco(sizes) {
  // Sized entries only (size-0 entries must not score): every entry points at one shared PNG payload.
  const payload = makePng(16, 16);
  const payloadOffset = 6 + sizes.length * 16;
  const bytes = new Uint8Array(payloadOffset + payload.length);
  bytes.set([0, 0, 1, 0, sizes.length & 0xff, 0], 0);
  sizes.forEach(([w, h], idx) => {
    const at = 6 + idx * 16;
    bytes[at] = w === 256 ? 0 : w;
    bytes[at + 1] = h === 256 ? 0 : h;
    bytes[at + 4] = 1;
    bytes[at + 6] = 32;
    bytes[at + 8] = payload.length & 0xff;
    bytes[at + 9] = (payload.length >>> 8) & 0xff;
    bytes[at + 10] = (payload.length >>> 16) & 0xff;
    bytes[at + 11] = (payload.length >>> 24) & 0xff;
    bytes[at + 12] = payloadOffset & 0xff;
    bytes[at + 13] = (payloadOffset >>> 8) & 0xff;
    bytes[at + 14] = (payloadOffset >>> 16) & 0xff;
    bytes[at + 15] = (payloadOffset >>> 24) & 0xff;
  });
  bytes.set(payload, payloadOffset);
  return bytes;
}

function makeWebpVp8x(width, height) {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0);
  bytes.set([0x56, 0x50, 0x38, 0x58], 12);
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >>> 8) & 0xff;
  bytes[26] = (w >>> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >>> 8) & 0xff;
  bytes[29] = (h >>> 16) & 0xff;
  return bytes;
}

function makeWebpVp8l(width, height) {
  const bytes = new Uint8Array(25);
  bytes.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0);
  bytes.set([0x56, 0x50, 0x38, 0x4c], 12);
  bytes[20] = 0x2f;
  const w = width - 1;
  const h = height - 1;
  bytes[21] = w & 0xff;
  bytes[22] = ((w >>> 8) & 0x3f) | ((h & 0x03) << 6);
  bytes[23] = (h >>> 2) & 0xff;
  bytes[24] = (h >>> 10) & 0x0f;
  return bytes;
}

function makeWebpVp8(width, height) {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0);
  bytes.set([0x56, 0x50, 0x38, 0x20], 12);
  bytes[26] = width & 0xff;
  bytes[27] = (width >>> 8) & 0x3f;
  bytes[28] = height & 0xff;
  bytes[29] = (height >>> 8) & 0x3f;
  return bytes;
}

function makeJpeg(width, height) {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xd9,
  ]);
}

function makeAvif() {
  const bytes = new Uint8Array(12);
  bytes.set([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66], 0);
  return bytes;
}

function makeMemoryBucket() {
  const store = new Map();
  return {
    store,
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        httpMetadata: entry.httpMetadata,
        customMetadata: entry.customMetadata,
        async arrayBuffer() {
          return entry.bytes.buffer.slice(
            entry.bytes.byteOffset,
            entry.bytes.byteOffset + entry.bytes.byteLength
          );
        },
      };
    },
    async put(key, value, options = {}) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      store.set(key, {
        bytes,
        httpMetadata: options.httpMetadata || {},
        customMetadata: options.customMetadata || {},
      });
    },
  };
}

function mockResponse(body, { status = 200, contentType = 'image/png', headers = {} } = {}) {
  const bytes =
    typeof body === 'string'
      ? new TextEncoder().encode(body)
      : body instanceof Uint8Array
        ? body
        : new Uint8Array(0);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({
      'content-type': contentType,
      ...headers,
    }),
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}

test('normalizeFaviconDomain and isSafePublicUrl block SSRF targets', () => {
  assert.equal(normalizeFaviconDomain('Example.COM.'), 'example.com');
  assert.equal(normalizeFaviconDomain('93.184.216.34'), '93.184.216.34');

  for (const bad of [
    '',
    'localhost',
    'printer.local',
    'db.internal',
    'singlelabel',
    '127.0.0.1',
    '10.0.0.1',
    '172.16.5.4',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '198.18.0.1',
    '203.0.113.1',
    '999.1.1.1',
    '[::1]',
    'example.com:8080',
    'user@example.com',
  ]) {
    assert.equal(normalizeFaviconDomain(bad), null, `should reject ${bad}`);
  }

  assert.equal(isSafePublicUrl('https://example.com/icon.png'), true);
  assert.equal(isSafePublicUrl('https://user:pass@example.com/icon.png'), false);
  assert.equal(isSafePublicUrl('https://example.com:8443/icon.png'), false);
  assert.equal(isSafePublicUrl('http://127.0.0.1/icon.png'), false);
  assert.equal(isSafePublicUrl('javascript:alert(1)'), false);
  assert.equal(isSafePublicUrl('https://example.com/a\\b'), false);
});

test('parseImageDimensions reads binary headers and rejects unsafe SVG/HTML', () => {
  assert.deepEqual(parseImageDimensions(makePng(180, 180), 'image/png'), {
    width: 180,
    height: 180,
    contentType: 'image/png',
    isSvg: false,
  });
  assert.deepEqual(parseImageDimensions(makeGif(64, 64), 'image/gif'), {
    width: 64,
    height: 64,
    contentType: 'image/gif',
    isSvg: false,
  });
  assert.deepEqual(parseImageDimensions(makeIco([[16, 16], [256, 256]]), 'image/x-icon'), {
    width: 256,
    height: 256,
    contentType: 'image/x-icon',
    isSvg: false,
  });
  assert.deepEqual(parseImageDimensions(makeWebpVp8x(192, 192), 'image/webp'), {
    width: 192,
    height: 192,
    contentType: 'image/webp',
    isSvg: false,
  });
  assert.deepEqual(parseImageDimensions(makeWebpVp8l(128, 128), 'image/webp'), {
    width: 128,
    height: 128,
    contentType: 'image/webp',
    isSvg: false,
  });
  assert.deepEqual(parseImageDimensions(makeWebpVp8(96, 96), 'image/webp'), {
    width: 96,
    height: 96,
    contentType: 'image/webp',
    isSvg: false,
  });
  assert.deepEqual(parseImageDimensions(makeJpeg(120, 120), 'image/jpeg'), {
    width: 120,
    height: 120,
    contentType: 'image/jpeg',
    isSvg: false,
  });
  // A bare AVIF ftyp box carries no dimensions; the parser must not fabricate 128x128.
  assert.equal(parseImageDimensions(makeAvif(), 'image/avif'), null);

  const cleanSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  assert.deepEqual(parseImageDimensions(cleanSvg, 'image/svg+xml'), {
    width: 0,
    height: 0,
    contentType: 'image/svg+xml',
    isSvg: true,
  });
  const badSvg = new TextEncoder().encode('<svg onload="alert(1)"><script>x</script></svg>');
  assert.equal(parseImageDimensions(badSvg, 'image/svg+xml'), null);
  assert.equal(parseImageDimensions(new TextEncoder().encode('<html>404</html>'), 'image/png'), null);
});

test('scoring favors SVG and real high-res icons over upscaled Google S2 and tiny ICOs', () => {
  assert.ok(
    scoreFaviconCandidate({ isSvg: true, width: 0, height: 0, originKind: 'direct' }) >
      scoreFaviconCandidate({ isSvg: true, width: 0, height: 0, originKind: 'provider' })
  );
  assert.ok(
    scoreFaviconCandidate({ isSvg: false, width: 180, height: 180, originKind: 'direct' }) >
      scoreFaviconCandidate({ isSvg: false, width: 128, height: 128, originKind: 'google' })
  );
  assert.ok(
    scoreFaviconCandidate({ isSvg: false, width: 128, height: 128, originKind: 'google' }) >
      scoreFaviconCandidate({ isSvg: false, width: 16, height: 16, originKind: 'direct' })
  );
});

test('HTML and manifest extractors rank SVG and large icons and skip unsafe/monochrome entries', () => {
  const html = `
    <link rel="icon" sizes="16x16" href="/tiny.png">
    <link rel="apple-touch-icon" href="/apple-180.png">
    <link rel="icon" type="image/svg+xml" href="/logo.svg">
    <link rel="icon" href="http://127.0.0.1/evil.png">
    <link rel="manifest" href="/site.webmanifest">
  `;
  const { iconCandidates, manifestUrl } = extractIconLinksFromHtml(html, 'https://example.com/');
  assert.deepEqual(iconCandidates, [
    'https://example.com/logo.svg',
    'https://example.com/apple-180.png',
    'https://example.com/tiny.png',
  ]);
  assert.equal(manifestUrl, 'https://example.com/site.webmanifest');

  const manifestIcons = extractIconLinksFromManifest(
    {
      icons: [
        { src: '/mono.svg', sizes: 'any', purpose: 'monochrome' },
        { src: '/icon-192.png', sizes: '192x192' },
        { src: '/icon-512.png', sizes: '512x512' },
      ],
    },
    manifestUrl
  );
  assert.deepEqual(manifestIcons, [
    'https://example.com/icon-512.png',
    'https://example.com/icon-192.png',
  ]);
});

test('resolveBestFavicon short-circuits on direct SVG and races providers when direct icon is tiny', async () => {
  let providerCalled = false;
  const svgBest = await resolveBestFavicon('svg.example', {
    fetchImpl: async (url) => {
      if (url === 'https://svg.example/') {
        return mockResponse('<link rel="icon" type="image/svg+xml" href="/icon.svg">', {
          contentType: 'text/html',
        });
      }
      if (url === 'https://svg.example/icon.svg') {
        return mockResponse('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
          contentType: 'image/svg+xml',
        });
      }
      if (/icon\.horse|favicon\.im|google\.com\/s2/.test(url)) {
        providerCalled = true;
      }
      return mockResponse('', { status: 404 });
    },
  });
  assert.equal(svgBest?.source, 'direct');
  assert.equal(svgBest?.contentType, 'image/svg+xml');
  assert.equal(providerCalled, false);

  const racedBest = await resolveBestFavicon('tiny.example', {
    fetchImpl: async (url) => {
      if (url === 'https://tiny.example/') {
        return mockResponse('<link rel="manifest" href="/manifest.json">', {
          contentType: 'text/html',
        });
      }
      if (url === 'https://tiny.example/manifest.json') {
        return mockResponse(JSON.stringify({ icons: [] }), { contentType: 'application/json' });
      }
      if (url === 'https://tiny.example/favicon.ico') {
        return mockResponse(makeIco([[16, 16]]), { contentType: 'image/x-icon' });
      }
      if (url.startsWith('https://icon.horse/')) {
        return mockResponse(makePng(128, 128), {
          contentType: 'image/png',
          headers: { 'x-icon-fallback': 'true' },
        });
      }
      if (url.startsWith('https://a.favicon.im/')) {
        return mockResponse(makePng(192, 192), { contentType: 'image/png' });
      }
      if (url.startsWith('https://www.google.com/s2/favicons')) {
        return mockResponse(makePng(128, 128), { contentType: 'image/png' });
      }
      return mockResponse('', { status: 404 });
    },
  });
  assert.equal(racedBest?.source, 'favicon.im');
  assert.equal(racedBest?.width, 192);
});

test('resolveBestFavicon blocks redirects to private IPs', async () => {
  let hitPrivate = false;
  const result = await resolveBestFavicon('redir.example', {
    fetchImpl: async (url) => {
      if (url === 'https://redir.example/') {
        return mockResponse('', {
          status: 302,
          headers: { location: 'http://127.0.0.1/secret' },
        });
      }
      if (url.includes('127.0.0.1')) hitPrivate = true;
      return mockResponse('', { status: 404 });
    },
  });
  assert.equal(hitPrivate, false);
  assert.equal(result, null);
});

test('handleFaviconRequest caches hits/misses in R2 and enforces refresh=1, auth, and method', async () => {
  const bucket = makeMemoryBucket();
  let fetchCount = 0;
  const fetchImpl = async (url) => {
    fetchCount += 1;
    if (url === 'https://app.example/') {
      return mockResponse('<link rel="apple-touch-icon" href="/icon.png">', {
        contentType: 'text/html',
      });
    }
    if (url === 'https://app.example/icon.png') {
      return mockResponse(makePng(180, 180), { contentType: 'image/png' });
    }
    return mockResponse('', { status: 404 });
  };

  const now = 1_700_000_000_000;
  const badMethod = await handleFaviconRequest(
    new Request('https://worker.dev/favicon?domain=app.example', { method: 'PUT' }),
    { EXTENSION_BUCKET: bucket },
    new URL('https://worker.dev/favicon?domain=app.example'),
    { fetchImpl, now }
  );
  assert.equal(badMethod.status, 405);

  const badDomain = await handleFaviconRequest(
    new Request('https://worker.dev/favicon?domain=127.0.0.1'),
    { EXTENSION_BUCKET: bucket },
    new URL('https://worker.dev/favicon?domain=127.0.0.1'),
    { fetchImpl, now }
  );
  assert.equal(badDomain.status, 400);

  const first = await handleFaviconRequest(
    new Request('https://worker.dev/favicon?domain=app.example'),
    { EXTENSION_BUCKET: bucket },
    new URL('https://worker.dev/favicon?domain=app.example'),
    { fetchImpl, now }
  );
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('X-Favicon-Cache'), 'MISS');
  assert.equal(first.headers.get('X-Favicon-Source'), 'direct');
  assert.ok(bucket.store.has(getFaviconKey('app.example')));

  const countAfterFirst = fetchCount;
  const second = await handleFaviconRequest(
    new Request('https://worker.dev/favicon?domain=app.example'),
    { EXTENSION_BUCKET: bucket },
    new URL('https://worker.dev/favicon?domain=app.example'),
    { fetchImpl, now: now + FAVICON_CACHE_TTL_MS - 1000 }
  );
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('X-Favicon-Cache'), 'HIT');
  assert.equal(fetchCount, countAfterFirst);

  const refreshed = await handleFaviconRequest(
    new Request('https://worker.dev/favicon?domain=app.example&refresh=1'),
    { EXTENSION_BUCKET: bucket },
    new URL('https://worker.dev/favicon?domain=app.example&refresh=1'),
    { fetchImpl, now: now + 1000 }
  );
  assert.equal(refreshed.headers.get('X-Favicon-Cache'), 'MISS');
  assert.ok(fetchCount > countAfterFirst);

  // Negative cache returns 404 HIT inside the 6h TTL.
  const missFetch = async () => mockResponse('', { status: 404 });
  const miss1 = await handleFaviconRequest(
    new Request('https://worker.dev/favicon?domain=missing.example'),
    { EXTENSION_BUCKET: bucket },
    new URL('https://worker.dev/favicon?domain=missing.example'),
    { fetchImpl: missFetch, now }
  );
  assert.equal(miss1.status, 404);
  assert.equal(miss1.headers.get('X-Favicon-Cache'), 'MISS');

  const miss2 = await handleFaviconRequest(
    new Request('https://worker.dev/favicon?domain=missing.example'),
    { EXTENSION_BUCKET: bucket },
    new URL('https://worker.dev/favicon?domain=missing.example'),
    { fetchImpl: async () => { throw new Error('must hit miss cache'); }, now: now + FAVICON_MISS_TTL_MS - 1000 }
  );
  assert.equal(miss2.status, 404);
  assert.equal(miss2.headers.get('X-Favicon-Cache'), 'HIT');
});

test('worker /favicon route enforces bearer authentication', async () => {
  const env = { SYNC_API_KEY: 'top-secret', EXTENSION_BUCKET: makeMemoryBucket() };
  const res = await worker.fetch(
    new Request('https://worker.dev/favicon?domain=example.com', {
      headers: { 'CF-Connecting-IP': '203.0.113.99' },
    }),
    env
  );
  assert.equal(res.status, 401);
});

test('resolveBestFavicon uses curated 2026 Google Workspace SVGs and GitHub light SVG', async () => {
  let seenUrl = '';
  const best = await resolveBestFavicon('drive.google.com', {
    fetchImpl: async (url) => {
      seenUrl = url;
      return mockResponse('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
        contentType: 'image/svg+xml',
      });
    },
  });
  assert.match(seenUrl, /@thesvg\/static@latest\/dist\/svg\/google-drive-2026\/default\.svg$/);
  assert.equal(best?.source, 'curated');
  assert.equal(best?.score, 1200);
  assert.ok(getFaviconKey('drive.google.com').startsWith('favicons/v5/'));
});
