export const RATE_LIMIT_WINDOW_MS = 60000;
export const RATE_LIMIT_MAX_REQUESTS = 60;

/**
 * Durable Object for distributed, persistent rate limiting.
 * Maintains sliding-window timestamps in Durable Object storage across isolate recycles.
 */
export class RateLimiter {
  constructor(state, _env) {
    this.state = state;
    this.storage = state?.storage;
    this.timestamps = null;
  }

  async fetch(request) {
    const now = Date.now();
    const params = new URL(request?.url || 'https://rate-limiter/check').searchParams;
    const requestedMax = Number(params.get('max'));
    const max = Number.isSafeInteger(requestedMax) && requestedMax > 0 ? requestedMax : RATE_LIMIT_MAX_REQUESTS;
    // `peek` checks the budget without recording a request.
    const peek = params.get('mode') === 'peek';

    if (this.timestamps === null) {
      this.timestamps = (this.storage ? await this.storage.get('timestamps') : null) || [];
    }
    this.timestamps = this.timestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    if (!peek) {
      this.timestamps.push(now);
      if (this.storage) {
        await this.storage.put('timestamps', this.timestamps);
      }
    }

    const limited = peek ? this.timestamps.length >= max : this.timestamps.length > max;
    return new Response(JSON.stringify({ ok: true, limited }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
