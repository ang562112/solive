// Small HTTP helpers for the Worker API. Every API answer is JSON (except file downloads and Task 5 streams).
// Errors are {error, code} (+ extra fields); screens translate `code` (src/web/api.js → ApiError).

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY, ...headers },
  });
}

/** {error, code, ...extra} with the given status. */
export function fail(status, code, error, extra = {}, headers = {}) {
  return json({ error: error || code, code, ...extra }, status, headers);
}

/** Thrown inside a handler to answer with an error; the router turns it into fail(...). */
export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const MAX_JSON_BYTES = 32 * 1024;

/** JSON body → object ({} when empty). 400 bad_request on junk, 413 when larger than maxBytes. */
export async function readJson(request, maxBytes = MAX_JSON_BYTES) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > maxBytes) throw new HttpError(413, 'too_large', 'request body is too large');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'too_large', 'request body is too large');
  if (!text.trim()) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'bad_request', 'body is not JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad_request', 'body must be a JSON object');
  return body;
}

/**
 * HSK demo rule: a write (anything but GET/HEAD/OPTIONS) is taken only from this site's own pages.
 * Browsers always send Origin on such a fetch, so a missing or different Origin is not our page.
 */
export function sameOrigin(request) {
  const m = request.method;
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return true;
  return request.headers.get('origin') === new URL(request.url).origin;
}

export function parseCookies(request) {
  const out = {};
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k && !(k in out)) out[k] = part.slice(i + 1).trim();
  }
  return out;
}

/** Set-Cookie value. Secure only on https (plain http://127.0.0.1 dev keeps working). */
export function cookieHeader(request, name, value, maxAgeSeconds) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

/** Preferred UI language of the request: ?lang= / body lang, else Accept-Language, else 'en'. */
export function pickLang(request, explicit) {
  const ok = (l) => (l === 'ko' || l === 'en' || l === 'ja' ? l : null);
  const direct = ok(String(explicit || '').slice(0, 2).toLowerCase());
  if (direct) return direct;
  for (const part of (request.headers.get('accept-language') || '').split(',')) {
    const l = ok(part.trim().slice(0, 2).toLowerCase());
    if (l) return l;
  }
  return 'en';
}

// ---- bytes ---------------------------------------------------------------------------------------------------------

export function base64urlEncode(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** → Uint8Array, or null when not base64url. */
export function base64urlDecode(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const s = atob(text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Standard base64 → Uint8Array, or null. */
export function base64Decode(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text.trim())) return null;
  try {
    const s = atob(text.trim());
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export function randomHex(nBytes) {
  const b = crypto.getRandomValues(new Uint8Array(nBytes));
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
}
