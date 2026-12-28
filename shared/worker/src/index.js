import {
  AUTH_FAILURE_LIMIT,
  CORS_HEADERS,
  APP_ID_PATTERN,
  BACKUP_SLOT_PATTERN,
  MAX_REQUEST_BODY_BYTES,
  READ_RATE_LIMIT_MAX_REQUESTS,
  WRITE_RATE_LIMIT_MAX_REQUESTS,
  checkRateLimit,
  errorResponse,
  getClientIp,
  isAuthorized,
  jsonResponse,
} from './utils.js';
import {
  readBackup,
  readState,
  runScheduledBackups,
  writeState,
} from './storage.js';
import { stateWriteRejection } from './models.js';
import { RateLimiter } from './rate-limiter.js';
import {
  FAVICON_RATE_LIMIT_MAX_REQUESTS,
  handleFaviconRequest,
  normalizeFaviconDomain,
} from './favicon.js';

export { RateLimiter };

const ALLOWED_STATE_METHODS = new Set(['GET', 'PUT']);

// Returns null when the segment is not valid percent-encoding.
function decodeSegment(value) {
  try {
    return decodeURIComponent(value).toLowerCase();
  } catch {
    return null;
  }
}

// Parses the request path into { appId, slot } (slot only for backup
// routes). Returns null for unknown paths and { invalid: true } for paths
// with broken percent-encoding.
function parseRoute(pathname) {
  const backup = pathname.match(/^\/sync\/([^/]+)\/backup\/([^/]+)\/?$/);
  if (backup) {
    const appId = decodeSegment(backup[1]);
    const slot = decodeSegment(backup[2]);
    return appId === null || slot === null ? { invalid: true } : { appId, slot };
  }
  const state = pathname.match(/^\/sync\/([^/]+)\/state\/?$/);
  if (state) {
    const appId = decodeSegment(state[1]);
    return appId === null ? { invalid: true } : { appId, slot: null };
  }
  return null;
}

function tooManyRequests() {
  return new Response(JSON.stringify({ ok: false, error: 'Too many requests' }), {
    status: 429,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Retry-After': '60',
    },
  });
}

// Only errors raised with httpError() reach the client, and only with their
// own message. Anything else is an internal failure whose details stay here.
function failureResponse(err, fallbackMessage) {
  const status = Number.isInteger(err?.status) ? err.status : 0;
  if (err?.expose === true && status >= 400 && status < 500) {
    return errorResponse(err.message, status);
  }
  console.error(fallbackMessage, err);
  return errorResponse('Internal error', 500);
}

async function readJsonBody(request) {
  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BODY_BYTES) {
    return { error: errorResponse('Request body too large', 413) };
  }
  let bytes;
  const reader = request.body?.getReader?.();
  if (reader) {
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        total += chunk.byteLength;
        if (total > MAX_REQUEST_BODY_BYTES) {
          await reader.cancel?.().catch(() => {});
          return { error: errorResponse('Request body too large', 413) };
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock?.();
    }
    bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > MAX_REQUEST_BODY_BYTES) {
      return { error: errorResponse('Request body too large', 413) };
    }
    bytes = new Uint8Array(buffer);
  }
  try {
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { error: errorResponse('Invalid JSON body', 400) };
    }
    return { body };
  } catch {
    return { error: errorResponse('Invalid JSON body', 400) };
  }
}

function withoutEtag(state) {
  const { _etag, ...rest } = state;
  return rest;
}

export default {
  async scheduled(event, env, _ctx) {
    if (env?.EXTENSION_BUCKET) {
      // The cron event carries the scheduled time; tests pin it that way.
      const rawTime = event?.scheduledTime;
      const scheduledTime = typeof rawTime === 'number' && Number.isFinite(rawTime) && rawTime > 0 ? rawTime : NaN;
      const now = Number.isFinite(scheduledTime) ? new Date(scheduledTime) : new Date();
      await runScheduledBackups(env.EXTENSION_BUCKET, now);
    }
  },

  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    if (/^\/favicon\/?$/.test(url.pathname)) {
      const clientIp = getClientIp(request);
      const authFailureKey = `auth-fail:${clientIp}`;
      if (await checkRateLimit(authFailureKey, env, { max: AUTH_FAILURE_LIMIT, peek: true })) {
        return tooManyRequests();
      }
      if (!(await isAuthorized(request, env))) {
        await checkRateLimit(authFailureKey, env, { max: AUTH_FAILURE_LIMIT });
        return errorResponse('Unauthorized', 401);
      }
      // Validate before spending the favicon budget; auth ordering above is
      // unchanged. handleFaviconRequest re-validates as defense in depth.
      if (request.method !== 'GET') {
        return errorResponse('Method not allowed', 405);
      }
      if (!normalizeFaviconDomain(url.searchParams.get('domain'))) {
        return errorResponse('Invalid domain', 400);
      }
      if (await checkRateLimit(`favicon:${clientIp}`, env, { max: FAVICON_RATE_LIMIT_MAX_REQUESTS })) {
        return tooManyRequests();
      }
      try {
        return await handleFaviconRequest(request, env, url);
      } catch (err) {
        return failureResponse(err, 'Favicon request failed');
      }
    }

    const route = parseRoute(url.pathname);
    if (route?.invalid) {
      return errorResponse('Bad request', 400);
    }
    const appId = route?.appId || '';
    if (!appId || !APP_ID_PATTERN.test(appId)) {
      return errorResponse('Not found', 404);
    }
    if (route.slot !== null && !BACKUP_SLOT_PATTERN.test(route.slot)) {
      return errorResponse('Not found', 404);
    }

    // Failed logins are limited per client IP across all app ids, and
    // checked before authenticating so rotating the app id buys nothing.
    const clientIp = getClientIp(request);
    const authFailureKey = `auth-fail:${clientIp}`;
    if (await checkRateLimit(authFailureKey, env, { max: AUTH_FAILURE_LIMIT, peek: true })) {
      return tooManyRequests();
    }
    if (!(await isAuthorized(request, env))) {
      await checkRateLimit(authFailureKey, env, { max: AUTH_FAILURE_LIMIT });
      return errorResponse('Unauthorized', 401);
    }
    // Validate allowed HTTP method before spending per-app/per-IP budgets.
    if (route.slot !== null && request.method !== 'GET') {
      return errorResponse('Method not allowed', 405);
    }
    if (route.slot === null && !ALLOWED_STATE_METHODS.has(request.method)) {
      return errorResponse('Method not allowed', 405);
    }
    if (await checkRateLimit(`${clientIp}:${appId}`, env)) {
      return tooManyRequests();
    }
    // Reads and writes also spend cross-appId per-IP budgets so rotating
    // appId segments cannot bypass limits.
    if (
      request.method === 'GET' &&
      (await checkRateLimit(`read:${clientIp}`, env, { max: READ_RATE_LIMIT_MAX_REQUESTS }))
    ) {
      return tooManyRequests();
    }
    if (
      request.method === 'PUT' &&
      (await checkRateLimit(`write:${clientIp}`, env, { max: WRITE_RATE_LIMIT_MAX_REQUESTS }))
    ) {
      return tooManyRequests();
    }

    try {
      // Backup route handling. Backups are written by the hourly cron and by
      // state writes only: there is no client-writable backup route, so a
      // client cannot overwrite the daily snapshot or mark it as done.
      if (route.slot !== null) {
        if (request.method === 'GET') {
          const backup = await readBackup(env.EXTENSION_BUCKET, appId, route.slot);
          if (!backup) {
            return errorResponse('Backup not found', 404);
          }
          return jsonResponse(backup);
        }
        return errorResponse('Method not allowed', 405);
      }

      // State route handling
      if (request.method === 'GET') {
        return jsonResponse(withoutEtag(await readState(env.EXTENSION_BUCKET, appId)));
      }

      if (request.method === 'PUT') {
        const { body, error } = await readJsonBody(request);
        if (error) return error;
        const rejection = stateWriteRejection(body);
        if (rejection) return errorResponse(rejection, 413);
        return jsonResponse(withoutEtag(await writeState(env.EXTENSION_BUCKET, appId, body)));
      }

      return errorResponse('Method not allowed', 405);
    } catch (err) {
      return failureResponse(err, 'Sync request failed');
    }
  },
};
