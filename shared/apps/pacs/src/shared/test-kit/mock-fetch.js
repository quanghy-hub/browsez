/**
 * Mock Cloudflare Sync Worker Fetch Harness
 * Simulates real Cloudflare Worker endpoints for sync testing.
 */

export function createMockWorkerFetch({ appId, apiCode = 'secret-token', initialData = null }) {
  let state = initialData
    ? structuredClone(initialData)
    : { revision: 1, payload: {}, updated_at: Date.now() };

  const backups = new Map();
  const requestHistory = [];
  let shouldFailStatus = null;

  async function mockFetch(url, options = {}) {
    const parsedUrl = new URL(url, 'https://worker.dev');
    const method = (options.method || 'GET').toUpperCase();
    const headers = options.headers || {};
    const authHeader = headers.Authorization || headers.authorization || '';

    requestHistory.push({ url: parsedUrl.pathname, method, headers, body: options.body });

    if (shouldFailStatus) {
      const status = shouldFailStatus;
      return {
        ok: status >= 200 && status < 300,
        status,
        statusText: `Simulated Error ${status}`,
        json: async () => ({ error: `Simulated Error ${status}` }),
        text: async () => `Simulated Error ${status}`
      };
    }

    // Check Bearer Auth
    const expectedAuth = `Bearer ${apiCode}`;
    if (!authHeader || authHeader !== expectedAuth) {
      return {
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        json: async () => ({ error: 'Unauthorized: Invalid token' }),
        text: async () => 'Unauthorized'
      };
    }

    // State Endpoint: /sync/:appId/state
    if (parsedUrl.pathname === `/sync/${appId}/state`) {
      if (method === 'GET') {
        if (!state) {
          return {
            ok: false,
            status: 404,
            statusText: 'Not Found',
            json: async () => ({ error: 'State not found' }),
            text: async () => 'Not Found'
          };
        }
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => structuredClone(state),
          text: async () => JSON.stringify(state)
        };
      }

      if (method === 'PUT') {
        const body = JSON.parse(options.body || '{}');
        const reqRevision = body.revision !== undefined ? body.revision : (body.baseRevision ?? null);

        // Conflict check: if client sent older revision than current state
        if (state && Number.isSafeInteger(reqRevision) && reqRevision < state.revision) {
          return {
            ok: false,
            status: 409,
            statusText: 'Conflict',
            json: async () => ({ error: 'Revision conflict', currentRevision: state.revision }),
            text: async () => 'Conflict'
          };
        }

        const newRevision = state ? (state.revision + 1) : 1;
        state = {
          revision: newRevision,
          payload: body.payload !== undefined ? body.payload : body,
          updated_at: Date.now()
        };

        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => structuredClone(state),
          text: async () => JSON.stringify(state)
        };
      }
    }

    // Backup Endpoint: /sync/:appId/backup/:slot
    const backupMatch = parsedUrl.pathname.match(new RegExp(`^/sync/${appId}/backup/([a-z0-9_-]+)$`));
    if (backupMatch) {
      const slot = backupMatch[1];
      if (method === 'GET') {
        const item = backups.get(slot);
        if (!item) {
          return {
            ok: false,
            status: 404,
            statusText: 'Not Found',
            json: async () => ({ error: 'Backup not found' })
          };
        }
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => structuredClone(item)
        };
      }
      if (method === 'PUT') {
        const body = JSON.parse(options.body || '{}');
        backups.set(slot, body);
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => ({ success: true, slot })
        };
      }
    }

    return {
      ok: false,
      status: 404,
      statusText: 'Endpoint Not Found',
      json: async () => ({ error: 'Endpoint Not Found' })
    };
  }

  return {
    fetch: mockFetch,
    getState: () => structuredClone(state),
    setState: (newState) => { state = structuredClone(newState); },
    getRequests: () => [...requestHistory],
    clearHistory: () => { requestHistory.length = 0; },
    setFailureStatus: (status) => { shouldFailStatus = status; }
  };
}
