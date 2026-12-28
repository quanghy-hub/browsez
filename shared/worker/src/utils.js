export const STATE_VERSION = 1;
export const APP_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const BACKUP_SLOT_PATTERN = /^[ab]$/;

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Expose-Headers': 'X-Favicon-Source, X-Favicon-Score, X-Favicon-Cache, X-Favicon-Version',
  'Access-Control-Max-Age': '86400',
};

const RATE_LIMIT_WINDOW_MS = 60000;
export const RATE_LIMIT_MAX_REQUESTS = 60;
// Failed logins allowed per client IP and window, across every app id.
export const AUTH_FAILURE_LIMIT = 10;
// Writes allowed per client IP and window, across every app id. The general
// limit above is keyed by ip + app id, so a rotating app id would buy an
// unlimited write budget without this one.
export const WRITE_RATE_LIMIT_MAX_REQUESTS = 30;
// A whole sync request (body echoed back on every GET) stays small.
export const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024;
// The encrypted session profile is the biggest field of a state push; 1.5 MB
// of base64 leaves room inside the 2 MB body for the link list.
export const MAX_ENCRYPTED_PROFILE_BYTES = 1536 * 1024;
// One person has a few thousand bookmarks at most; 20k leaves plenty of room.
export const MAX_STATE_LINKS = 20000;
export const MAX_STATE_PROFILES = 32;
export const MAX_STATE_GROUPS = 500;
export const MAX_GROUP_NAME_CHARS = 200;
export const MAX_TOMBSTONE_ENTRIES = 25000;
export const MAX_STATE_BYTES = 8 * 1024 * 1024;
export const READ_RATE_LIMIT_MAX_REQUESTS = 120;
const RATE_LIMIT_MAX_TRACKED_IPS = 10000;
const rateBuckets = new Map();

/**
 * Sliding-window limiter. `peek` checks the budget without spending it:
 * limited once `max` requests are in the window. Otherwise the request is
 * recorded (capped at `max` entries to avoid unbounded memory growth) and
 * limited when already at `max`.
 */
export function isRateLimited(key, { max = RATE_LIMIT_MAX_REQUESTS, peek = false } = {}) {
  const now = Date.now();
  const recent = (rateBuckets.get(key) || []).filter(
    (timestamp) => now - timestamp < RATE_LIMIT_WINDOW_MS
  );
  if (peek) {
    if (recent.length) rateBuckets.set(key, recent);
    else rateBuckets.delete(key);
    return recent.length >= max;
  }
  const limited = recent.length >= max;
  if (!limited) {
    recent.push(now);
  }
  // Refresh insertion order so FIFO eviction below drops the stalest key.
  rateBuckets.delete(key);
  rateBuckets.set(key, recent);

  if (rateBuckets.size > RATE_LIMIT_MAX_TRACKED_IPS) {
    for (const [trackedKey, timestamps] of rateBuckets) {
      if (
        trackedKey !== key &&
        (timestamps.length === 0 || now - timestamps[timestamps.length - 1] >= RATE_LIMIT_WINDOW_MS)
      ) {
        rateBuckets.delete(trackedKey);
      }
    }
    while (rateBuckets.size > RATE_LIMIT_MAX_TRACKED_IPS) {
      const oldestKey = rateBuckets.keys().next().value;
      if (oldestKey === key) break;
      rateBuckets.delete(oldestKey);
    }
  }

  return limited;
}

export async function checkRateLimit(key, env, { max = RATE_LIMIT_MAX_REQUESTS, peek = false } = {}) {
  if (env?.RATE_LIMITER && typeof env.RATE_LIMITER.idFromName === 'function') {
    try {
      const id = env.RATE_LIMITER.idFromName(key);
      const stub = env.RATE_LIMITER.get(id);
      const params = new URLSearchParams({ key, max: String(max), mode: peek ? 'peek' : 'hit' });
      const res = await stub.fetch(`https://rate-limiter/check?${params}`);
      if (res.ok) {
        const data = await res.json();
        return Boolean(data?.limited);
      }
      // A broken limiter must not be silent: every isolate would then count
      // on its own and the real limit would be much higher.
      console.error(`Rate limiter returned HTTP ${res.status}, falling back to per-isolate memory`);
    } catch (err) {
      // Fallback to memory tracking if Durable Object call fails
      console.error('Rate limiter unavailable, falling back to per-isolate memory', err);
    }
  }
  return isRateLimited(key, { max, peek });
}

// Cloudflare sets CF-Connecting-IP itself; X-Forwarded-For and CF-Ray are
// client-/proxy-controlled. Never derive rate-limit identity from them: a
// per-request-unique fallback (e.g. the ray id) would give every request a
// fresh budget and the limits would never trip off-CF. When the trusted
// header is absent, all such callers share the constant 'unknown' bucket.
export function getClientIp(request) {
  const ip = request?.headers?.get?.('CF-Connecting-IP');
  if (ip) return ip;
  return 'unknown';
}

export function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export function errorResponse(message, status) {
  return jsonResponse({ ok: false, error: message }, status);
}

// Errors raised on purpose carry an HTTP status and a message that is safe to
// return to the client. Anything else is an internal failure.
export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}

export function getBearerToken(request) {
  const header = request.headers.get('Authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

export function encodeText(value) {
  return new TextEncoder().encode(value);
}

export async function isAuthorized(request, env) {
  const expected = env?.SYNC_API_KEY || '';
  const actual = getBearerToken(request);
  if (!expected || !actual) return false;

  const expectedBytes = encodeText(expected);
  const actualBytes = encodeText(actual);

  if (typeof crypto?.subtle?.digest === 'function' && typeof crypto?.subtle?.timingSafeEqual === 'function') {
    const [expectedHash, actualHash] = await Promise.all([
      crypto.subtle.digest('SHA-256', expectedBytes),
      crypto.subtle.digest('SHA-256', actualBytes),
    ]);
    return crypto.subtle.timingSafeEqual(new Uint8Array(expectedHash), new Uint8Array(actualHash));
  }

  if (expectedBytes.length !== actualBytes.length) return false;
  if (typeof crypto?.subtle?.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(expectedBytes, actualBytes);
  }

  let diff = 0;
  for (let i = 0; i < expectedBytes.length; i += 1) {
    diff |= expectedBytes[i] ^ actualBytes[i];
  }
  return diff === 0;
}

export function asArray(value) {
  return Array.isArray(value) ? value : [];
}

export function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function getLocalDateParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const value = (name) => parts.find((part) => part.type === name)?.value || '';
  const hour = Number(value('hour')) % 24;

  return {
    dateKey: `${value('year')}-${value('month')}-${value('day')}`,
    hour,
  };
}
