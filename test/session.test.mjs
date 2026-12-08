// Task 4: sign-in (SIWS message + nonce), the sl_sess cookie, /api/me, same-site rule for writes, /api/config.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { signBytes } from '@solana/kit';
import { BASE, SESSION_SECRET, b64, call, login, setupWorld } from './helpers/worker-env.mjs';

const enc = (s) => new TextEncoder().encode(s);
const DAY = 86_400_000;

async function nonce(w, wallet) {
  const r = await call(w, 'POST', '/api/auth/nonce', { wallet });
  assert.equal(r.status, 200);
  return (await r.json()).message;
}

async function verify(w, signer, message, { signWith = signer } = {}) {
  const signature = b64(await signBytes(signWith.keyPair.privateKey, enc(message)));
  return call(w, 'POST', '/api/auth/verify', { wallet: signer.address, message, signature });
}

const cookieOf = (res) => res.headers.get('set-cookie')?.split(';')[0];
const hmac = (secret, payload) => createHmac('sha256', secret).update(payload).digest('base64url');

test('correct signature on the SIWS message → sl_sess cookie (HMAC, 7 days); /api/me answers for that wallet', async () => {
  const w = await setupWorld();
  const message = await nonce(w, w.buyer.address);
  const lines = message.split('\n');
  assert.equal(lines[0], 'solive.test wants you to sign in with your Solana account:');
  assert.equal(lines[1], w.buyer.address);
  assert.match(message, /\nURI: https:\/\/solive\.test\n/);
  assert.match(message, /\nVersion: 1\n/);
  assert.match(message, /\nChain ID: devnet\n/);
  assert.match(message, /\nNonce: [A-Za-z0-9]{16,}\n/);
  assert.match(message, /\nIssued At: 2026-12-07T03:00:00\.000Z\nExpiration Time: 2026-12-07T03:05:00\.000Z$/);

  const res = await verify(w, w.buyer, message);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { wallet: w.buyer.address });
  const setCookie = res.headers.get('set-cookie');
  assert.match(setCookie, /^sl_sess=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+;/);
  assert.match(setCookie, /; HttpOnly/);
  assert.match(setCookie, /; SameSite=Lax/);
  assert.match(setCookie, /; Path=\//);
  assert.match(setCookie, /; Max-Age=604800/);
  assert.match(setCookie, /; Secure/); // https origin

  const cookie = cookieOf(res);
  const [payload, mac] = cookie.slice('sl_sess='.length).split('.');
  assert.equal(Buffer.from(payload, 'base64url').toString(), `${w.buyer.address}.${w.clock.t + 7 * DAY}`);
  assert.equal(mac, hmac(SESSION_SECRET, payload));

  const me = await call(w, 'GET', '/api/me', undefined, { cookie });
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), { wallet: w.buyer.address, dailyLimitUnits: 20_000_000, spentTodayUnits: 0 });
  assert.equal(w.db.sqlite.prepare('SELECT COUNT(*) AS n FROM users WHERE wallet = ?').get(w.buyer.address).n, 1);
});

test('nonce reuse → 401 (a nonce signs in once)', async () => {
  const w = await setupWorld();
  const message = await nonce(w, w.buyer.address);
  assert.equal((await verify(w, w.buyer, message)).status, 200);
  const again = await verify(w, w.buyer, message);
  assert.equal(again.status, 401);
  assert.equal((await again.json()).code, 'nonce_invalid');
  assert.equal(again.headers.get('set-cookie'), null);
});

test('expired nonce (older than 5 minutes) → 401', async () => {
  const w = await setupWorld();
  const message = await nonce(w, w.buyer.address);
  w.clock.t += 5 * 60_000 + 1;
  const res = await verify(w, w.buyer, message);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).code, 'nonce_expired');
  assert.equal(res.headers.get('set-cookie'), null);
});

test('forged cookie → 401: other wallet in the payload, broken mac, other secret, expired', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const [payload, mac] = cookie.slice('sl_sess='.length).split('.');
  const exp = w.clock.t + 7 * DAY;
  const otherPayload = Buffer.from(`${w.other.address}.${exp}`).toString('base64url');
  const forged = [
    `sl_sess=${otherPayload}.${mac}`,                                  // same mac, other wallet
    `sl_sess=${payload}.${mac.slice(0, -2)}${mac.endsWith('AA') ? 'BB' : 'AA'}`, // mac changed
    `sl_sess=${otherPayload}.${hmac('another-secret-0123456789abcdef', otherPayload)}`, // signed with another key
    `sl_sess=${payload}`,                                              // no mac
    'sl_sess=garbage',
  ];
  for (const c of forged) {
    const res = await call(w, 'GET', '/api/me', undefined, { cookie: c });
    assert.equal(res.status, 401, c);
    assert.equal((await res.json()).code, 'login_required');
  }
  assert.equal((await call(w, 'GET', '/api/me')).status, 401); // no cookie

  // the real cookie works until it expires
  assert.equal((await call(w, 'GET', '/api/me', undefined, { cookie })).status, 200);
  w.clock.t = exp + 1;
  assert.equal((await call(w, 'GET', '/api/me', undefined, { cookie })).status, 401);
});

test('a signature by another key or a changed message → 401, and the nonce is still usable', async () => {
  const w = await setupWorld();
  const message = await nonce(w, w.buyer.address);
  const wrongKey = await verify(w, w.buyer, message, { signWith: w.other });
  assert.equal(wrongKey.status, 401);
  assert.equal((await wrongKey.json()).code, 'signature_invalid');

  const changed = message.replace('Sign in to Solive', 'Sign in to Sol1ve');
  const res = await verify(w, w.buyer, changed);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).code, 'message_mismatch');

  const otherWallet = await call(w, 'POST', '/api/auth/verify', {
    wallet: w.other.address, message, signature: b64(await signBytes(w.other.keyPair.privateKey, enc(message))),
  });
  assert.equal(otherWallet.status, 401); // the nonce was issued to the buyer

  assert.equal((await verify(w, w.buyer, message)).status, 200);
});

test('writes need a same-site Origin (HSK demo rule): other site or none → 403', async () => {
  const w = await setupWorld();
  for (const origin of ['https://evil.test', 'http://solive.test', null]) {
    const res = await call(w, 'POST', '/api/auth/nonce', { wallet: w.buyer.address }, { origin });
    assert.equal(res.status, 403, String(origin));
    assert.equal((await res.json()).code, 'bad_origin');
  }
  const cookie = await login(w, w.buyer);
  const put = await call(w, 'PUT', '/api/me/limit', { dailyLimitUnits: 5_000_000 }, { cookie, origin: 'https://evil.test' });
  assert.equal(put.status, 403);
  assert.equal(w.db.sqlite.prepare('SELECT daily_limit_units AS u FROM users WHERE wallet = ?').get(w.buyer.address).u, 20_000_000);
});

test('bad nonce requests: not an address → 400, bad JSON → 400', async () => {
  const w = await setupWorld();
  const bad = await call(w, 'POST', '/api/auth/nonce', { wallet: 'not-a-wallet' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'bad_request');
  const junk = await call(w, 'POST', '/api/auth/nonce', '{nope');
  assert.equal(junk.status, 400);
});

test('logout clears the cookie', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const res = await call(w, 'POST', '/api/auth/logout', undefined, { cookie });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /^sl_sess=; .*Max-Age=0/);
});

test('PUT /api/me/limit: 0 < x ≤ 1000000000 integer units; the limit is server-side only', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  for (const v of [0, -1, 1_000_000_001, 1.5, '5000000', null]) {
    const res = await call(w, 'PUT', '/api/me/limit', { dailyLimitUnits: v }, { cookie });
    assert.equal(res.status, 400, String(v));
    assert.equal((await res.json()).code, 'bad_limit');
  }
  const ok = await call(w, 'PUT', '/api/me/limit', { dailyLimitUnits: 5_000_000 }, { cookie });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { wallet: w.buyer.address, dailyLimitUnits: 5_000_000, spentTodayUnits: 0, limitKind: 'server' });
  assert.equal((await call(w, 'PUT', '/api/me/limit', { dailyLimitUnits: 1_000_000_000 }, { cookie })).status, 200);
  assert.equal((await call(w, 'PUT', '/api/me/limit', { dailyLimitUnits: 5 })).status, 401);
});

test('GET /api/config → cluster, mint, tUSDC, 6 decimals, platform', async () => {
  const w = await setupWorld();
  const res = await call(w, 'GET', '/api/config');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    cluster: 'devnet', mint: w.mint, symbol: 'tUSDC', decimals: 6, platform: w.platform.address, label: 'test USDC · devnet',
  });
  assert.match(res.headers.get('content-type'), /^application\/json/);
});

test('unknown API path → 404 JSON; session secret missing → 503', async () => {
  const w = await setupWorld();
  const res = await call(w, 'GET', '/api/nope');
  assert.equal(res.status, 404);
  assert.equal((await res.json()).code, 'not_found');
  w.env.SESSION_SECRET = '';
  const r = await call(w, 'POST', '/api/auth/nonce', { wallet: w.buyer.address });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, 'not_configured');
  assert.ok(BASE.startsWith('https://'));
});
