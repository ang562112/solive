// Sign-in with a Solana wallet (SIWS-format message + one-time nonce) and the sl_sess session cookie.
//   POST /api/auth/nonce  {wallet}                         → {message}   nonce valid 5 minutes, one use
//   POST /api/auth/verify {wallet, message, signature}     → {wallet} + Set-Cookie sl_sess (7 days)
//   POST /api/auth/logout                                  → clears the cookie
//   GET  /api/me                                           → {wallet, dailyLimitUnits, spentTodayUnits}
//   PUT  /api/me/limit {dailyLimitUnits}                   → 0 < x ≤ 1000000000 (server/screen limit, not on-chain)
// Cookie: sl_sess = base64url("<wallet>.<exp unix ms>") + "." + base64url(HMAC-SHA256(SESSION_SECRET, that first part)).
// The message is rebuilt on the server from the stored nonce, so a wallet can only sign in with the exact text we issued.
import { getPublicKeyFromAddress, isAddress, verifySignature } from '@solana/kit';
import { HttpError, base64Decode, base64urlDecode, base64urlEncode, cookieHeader, json, parseCookies, randomHex, readJson } from './http.js';
import { dropNonce, ensureUser, getNonce, putNonce, setDailyLimit, spentSince, takeNonce } from './db.js';
import { kstDayStart } from './usage.js';

export const COOKIE = 'sl_sess';
export const SESSION_MS = 7 * 86_400_000;
export const NONCE_MS = 5 * 60_000;
export const MAX_LIMIT_UNITS = 1_000_000_000;
const STATEMENT = 'Sign in to Solive (devnet). This only proves you own this wallet; it moves no funds.';

const utf8 = (s) => new TextEncoder().encode(s);

function sessionSecret(env) {
  const s = typeof env.SESSION_SECRET === 'string' ? env.SESSION_SECRET : '';
  if (s.length < 16) throw new HttpError(503, 'not_configured', 'sign-in is not set up on this server yet');
  return s;
}

const keys = new Map(); // secret → Promise<CryptoKey>, one import per isolate
function hmacKey(secret) {
  if (!keys.has(secret)) {
    if (keys.size > 4) keys.clear();
    keys.set(secret, crypto.subtle.importKey('raw', utf8(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));
  }
  return keys.get(secret);
}

/** The SIWS (Sign In With Solana) text, the same format wallets show for solana:signIn. */
export function siwsMessage({ domain, uri, wallet, nonce, issuedAt, expiresAt }) {
  return [
    `${domain} wants you to sign in with your Solana account:`,
    wallet,
    '',
    STATEMENT,
    '',
    `URI: ${uri}`,
    'Version: 1',
    'Chain ID: devnet',
    `Nonce: ${nonce}`,
    `Issued At: ${new Date(issuedAt).toISOString()}`,
    `Expiration Time: ${new Date(expiresAt).toISOString()}`,
  ].join('\n');
}

/** "<payload>.<mac>" for wallet until exp (unix ms). */
export async function makeSessionValue(secret, wallet, exp) {
  const payload = base64urlEncode(utf8(`${wallet}.${exp}`));
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), utf8(payload)));
  return `${payload}.${base64urlEncode(mac)}`;
}

/** → wallet when the value carries a valid mac and has not expired, else null. */
export async function readSessionValue(secret, value, now) {
  if (typeof value !== 'string' || value.length > 512) return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const mac = base64urlDecode(value.slice(dot + 1));
  if (!mac || mac.length !== 32) return null;
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), mac, utf8(payload)); // constant time
  if (!ok) return null;
  const raw = base64urlDecode(payload);
  if (!raw) return null;
  const text = new TextDecoder().decode(raw);
  const i = text.lastIndexOf('.');
  const wallet = text.slice(0, i);
  const exp = Number(text.slice(i + 1));
  if (i <= 0 || !isAddress(wallet) || !Number.isSafeInteger(exp) || exp <= now) return null;
  return wallet;
}

/** Wallet of the request's session cookie, or null. */
export async function sessionWallet(ctx) {
  const secret = sessionSecret(ctx.env);
  const value = parseCookies(ctx.request)[COOKIE];
  if (!value) return null;
  return readSessionValue(secret, value, ctx.deps.now());
}

/** Wallet of the session, or a 401 login_required. */
export async function requireWallet(ctx) {
  const wallet = await sessionWallet(ctx);
  if (!wallet) throw new HttpError(401, 'login_required', 'sign in with your wallet first');
  return wallet;
}

// ---- routes --------------------------------------------------------------------------------------------------------

export async function nonceRoute(ctx) {
  sessionSecret(ctx.env);
  const { wallet } = await readJson(ctx.request);
  if (typeof wallet !== 'string' || !isAddress(wallet)) throw new HttpError(400, 'bad_request', 'wallet must be a Solana address');
  const url = new URL(ctx.request.url);
  const now = ctx.deps.now();
  const nonce = randomHex(16);
  const expiresAt = now + NONCE_MS;
  await putNonce(ctx.env.DB, { nonce, wallet, expiresAt, now });
  return json({ message: siwsMessage({ domain: url.host, uri: url.origin, wallet, nonce, issuedAt: now, expiresAt }) });
}

export async function verifyRoute(ctx) {
  const secret = sessionSecret(ctx.env);
  const db = ctx.env.DB;
  const { wallet, message, signature } = await readJson(ctx.request);
  if (typeof wallet !== 'string' || !isAddress(wallet)) throw new HttpError(400, 'bad_request', 'wallet must be a Solana address');
  if (typeof message !== 'string' || message.length > 2000) throw new HttpError(400, 'bad_request', 'message is missing');
  const sig = base64Decode(typeof signature === 'string' ? signature : '');
  if (!sig || sig.length !== 64) throw new HttpError(400, 'bad_request', 'signature must be a 64-byte ed25519 signature in base64');

  const nonce = /^Nonce: ([A-Za-z0-9]{8,64})$/m.exec(message)?.[1];
  if (!nonce) throw new HttpError(401, 'message_mismatch', 'this is not the sign-in message we sent');
  const row = await getNonce(db, nonce);
  if (!row || row.wallet !== wallet) throw new HttpError(401, 'nonce_invalid', 'this sign-in request was already used or never issued; start again');
  const now = ctx.deps.now();
  if (now > row.expires_at) {
    await dropNonce(db, nonce);
    throw new HttpError(401, 'nonce_expired', 'the sign-in request expired; start again');
  }
  const url = new URL(ctx.request.url);
  const expected = siwsMessage({
    domain: url.host, uri: url.origin, wallet, nonce, issuedAt: row.expires_at - NONCE_MS, expiresAt: row.expires_at,
  });
  if (message !== expected) throw new HttpError(401, 'message_mismatch', 'this is not the sign-in message we sent');

  let valid = false;
  try {
    valid = await verifySignature(await getPublicKeyFromAddress(wallet), sig, utf8(message));
  } catch {
    valid = false;
  }
  if (!valid) throw new HttpError(401, 'signature_invalid', 'the signature does not match this wallet');
  // one use: a wrong signature above leaves the nonce for the real one; a replay of the right one finds it gone
  if (!(await takeNonce(db, nonce, wallet))) throw new HttpError(401, 'nonce_invalid', 'this sign-in request was already used; start again');

  await ensureUser(db, wallet, now);
  const value = await makeSessionValue(secret, wallet, now + SESSION_MS);
  return json({ wallet }, 200, { 'set-cookie': cookieHeader(ctx.request, COOKIE, value, SESSION_MS / 1000) });
}

export async function logoutRoute(ctx) {
  return json({ ok: true }, 200, { 'set-cookie': cookieHeader(ctx.request, COOKIE, '', 0) });
}

async function meBody(db, wallet, now) {
  const user = await ensureUser(db, wallet, now);
  const { paid } = await spentSince(db, wallet, kstDayStart(now));
  return { wallet, dailyLimitUnits: Number(user.daily_limit_units), spentTodayUnits: paid };
}

export async function meRoute(ctx) {
  const wallet = await requireWallet(ctx);
  return json(await meBody(ctx.env.DB, wallet, ctx.deps.now()));
}

export async function limitRoute(ctx) {
  const wallet = await requireWallet(ctx);
  const { dailyLimitUnits: v } = await readJson(ctx.request);
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0 || v > MAX_LIMIT_UNITS) {
    throw new HttpError(400, 'bad_limit', `dailyLimitUnits must be an integer, 0 < x ≤ ${MAX_LIMIT_UNITS}`);
  }
  const now = ctx.deps.now();
  await setDailyLimit(ctx.env.DB, wallet, v, now);
  return json({ ...(await meBody(ctx.env.DB, wallet, now)), limitKind: 'server' });
}
