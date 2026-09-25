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

  async fetch(_request) {
    const now = Date.now();
    if (this.timestamps === null) {
      this.timestamps = (this.storage ? await this.storage.get('timestamps') : null) || [];
    }
    this.timestamps = this.timestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    this.timestamps.push(now);

    if (this.storage) {
      await this.storage.put('timestamps', this.timestamps);
    }

    const limited = this.timestamps.length > RATE_LIMIT_MAX_REQUESTS;
    return new Response(JSON.stringify({ ok: true, limited }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
