export const STATE_VERSION = 1;
export const APP_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const BACKUP_SLOT_PATTERN = /^[ab]$/;

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
};

const RATE_LIMIT_WINDOW_MS = 60000;
const RATE_LIMIT_MAX_REQUESTS = 60;
const RATE_LIMIT_MAX_TRACKED_IPS = 10000;
const rateBuckets = new Map();

export function isRateLimited(key) {
  const now = Date.now();
  const recent = (rateBuckets.get(key) || []).filter(
    (timestamp) => now - timestamp < RATE_LIMIT_WINDOW_MS
  );
  recent.push(now);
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
  }

  return recent.length > RATE_LIMIT_MAX_REQUESTS;
}

export async function checkRateLimit(key, env) {
  if (env?.RATE_LIMITER && typeof env.RATE_LIMITER.idFromName === 'function') {
    try {
      const id = env.RATE_LIMITER.idFromName(key);
      const stub = env.RATE_LIMITER.get(id);
      const res = await stub.fetch(`https://rate-limiter/check?key=${encodeURIComponent(key)}`);
      if (res.ok) {
        const data = await res.json();
        return Boolean(data?.limited);
      }
    } catch {
      // Fallback to memory tracking if Durable Object call fails
    }
  }
  return isRateLimited(key);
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

export function getBearerToken(request) {
  const header = request.headers.get('Authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

export function encodeText(value) {
  return new TextEncoder().encode(value);
}

export async function isAuthorized(request, env) {
  const expected = env.SYNC_API_KEY || '';
  const actual = getBearerToken(request);
  if (!expected || !actual) return false;

  const expectedBytes = encodeText(expected);
  const actualBytes = encodeText(actual);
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
