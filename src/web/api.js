// JSON client for the Worker API (Task 4 contract). Same-origin, so the session cookie (sl_sess) rides along.
//   import { api } from './api.js';
//   const cfg = await api.get('/api/config');
//   const { order, txB64, payouts } = await api.post('/api/orders', { productId });
// Errors are thrown as ApiError {code, message, status, data}:
//   server error body {error, code}  → code = body.code, message = body.error, data = the whole body
//                                      (409 open_order carries the existing order + tx in data)
//   fetch failed (offline, blocked)  → code 'network'  (also a reply cut off while its body is read; status kept)
//   no reply within the time limit   → code 'timeout' (60 s by default — order submit waits up to ~30 s for the chain;
//                                      per call: api.post(path, body, { timeoutMs }))
//   reply is not JSON                → code 'bad_response'
// Screens translate err.code with ui.errorText(err).

export class ApiError extends Error {
  constructor(code, message, { status = 0, data = null } = {}) {
    super(message || code);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.data = data;
  }
}

export const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * @param {{fetch?: typeof fetch, base?: string, timeoutMs?: number}} [opts] fetch defaults to the global one at call
 *   time (tests swap it). timeoutMs ≤ 0 turns the time limit off.
 */
export function createApi({ fetch: fetchImpl, base = '', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  async function request(method, path, body, opts = {}) {
    const doFetch = fetchImpl || globalThis.fetch;
    const limit = opts.timeoutMs ?? timeoutMs;
    const init = { method, headers: { accept: 'application/json' }, credentials: 'same-origin' };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const signal = limit > 0 && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(limit)
      : undefined;
    if (signal) init.signal = signal;
    const timedOut = () => new ApiError('timeout', `no reply within ${limit} ms`);
    let res;
    try {
      res = await doFetch(base + path, init);
    } catch (e) {
      if (signal?.aborted) throw timedOut();
      throw new ApiError('network', e?.message || 'network error');
    }
    let text = '';
    try {
      text = await res.text();
    } catch (e) {
      if (signal?.aborted) throw timedOut();
      // the reply was cut off half way (connection dropped): not a success with no body
      throw new ApiError('network', e?.message || 'reply cut off', { status: res.status });
    }
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new ApiError('bad_response', `HTTP ${res.status}: not JSON`, { status: res.status });
      }
    }
    if (!res.ok) {
      const code = (data && typeof data.code === 'string' && data.code) || `http_${res.status}`;
      const message = (data && typeof data.error === 'string' && data.error) || `HTTP ${res.status}`;
      throw new ApiError(code, message, { status: res.status, data });
    }
    return data;
  }
  return {
    get: (path, opts) => request('GET', path, undefined, opts),
    post: (path, body = {}, opts) => request('POST', path, body, opts),
    put: (path, body = {}, opts) => request('PUT', path, body, opts),
    del: (path, opts) => request('DELETE', path, undefined, opts),
  };
}

/** The app-wide client (relative paths → same Worker). */
export const api = createApi();
