// Follow-up FU 1 (R36): what a failure leaves in the Worker log. A Solana RPC / fetch error can carry the RPC URL, and
// the deployed RPC_URL holds the Helius key — so a log line keeps the error's name, code and HTTP status only, never
// its message, its cause's message or a response body. Paths: orders balance lookup (orders.js tokenBalance), order
// build, late order lookup, and the catch-all 500 in index.js. All keys and URLs here are fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, SolanaError } from '@solana/kit';
import { createApp } from '../src/worker/index.js';
import { call, login, setupWorld } from './helpers/worker-env.mjs';

const LEAK = 'https://devnet.helius-rpc.com/?api-key=SECRET';
/** An error the way a failed fetch can look: the URL in the message and in its cause's message. */
const leaky = (Kind = TypeError) => new Kind(`fetch failed: ${LEAK}`, { cause: new Error(`connect ECONNREFUSED ${LEAK}`) });

function captureErrors(t) {
  const errors = t.mock.method(console, 'error', () => {});
  return () => errors.mock.calls.map((c) => c.arguments.map(String).join(' '));
}

function assertClean(lines) {
  assert.ok(lines.length > 0, 'the failure was logged');
  for (const l of lines) {
    assert.ok(!l.includes('api-key'), `no api-key in: ${l}`);
    assert.ok(!l.includes('SECRET'), `no key in: ${l}`);
    assert.ok(!l.includes('helius'), `no RPC host in: ${l}`);
    assert.ok(!l.includes('ECONNREFUSED') && !l.includes('fetch failed'), `no message text in: ${l}`);
  }
}

const orderRow = (w, id) => w.db.sqlite.prepare('SELECT * FROM orders WHERE id = ?').get(id);

test('orders balance lookup: an RPC error with the URL in its message and cause → 502 rpc_unavailable, log has the kind only', async (t) => {
  const logged = captureErrors(t);
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const real = w.rpc.getAccountInfo;
  w.rpc.getAccountInfo = (address, config = {}) => (config.encoding === 'jsonParsed' ? { send: async () => { throw leaky(); } } : real(address, config));
  const res = await call(w, 'POST', '/api/orders', { productId: 'solumi_wallpaper' }, { cookie });
  assert.equal(res.status, 502);
  assert.equal((await res.json()).code, 'rpc_unavailable');
  const lines = logged();
  assertClean(lines);
  assert.deepEqual(lines, ['balance lookup failed: TypeError']);

  // a Solana HTTP transport error: its code and HTTP status are kept (both numbers), its message is not
  w.rpc.getAccountInfo = (address, config = {}) => (config.encoding === 'jsonParsed'
    ? { send: async () => { throw new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { headers: new Headers(), message: `Too Many Requests ${LEAK}`, statusCode: 429 }); } }
    : real(address, config));
  assert.equal((await call(w, 'POST', '/api/orders', { productId: 'solumi_wallpaper' }, { cookie })).status, 502);
  const all = logged();
  assertClean(all);
  assert.equal(all[1], `balance lookup failed: SolanaError #${SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR} HTTP 429`);
});

test('order build: getLatestBlockhash failing with the URL → 502 rpc_unavailable, log has the kind only', async (t) => {
  const logged = captureErrors(t);
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  w.rpc.getLatestBlockhash = () => ({ send: async () => { throw leaky(Error); } });
  const res = await call(w, 'POST', '/api/orders', { productId: 'solumi_wallpaper' }, { cookie });
  assert.equal(res.status, 502);
  assert.equal((await res.json()).code, 'rpc_unavailable');
  const lines = logged();
  assertClean(lines);
  assert.deepEqual(lines, ['order build failed: Error']);
});

test('late order lookup: getSignatureStatuses failing with the URL → the stale order still expires, log has the kind only', async (t) => {
  const logged = captureErrors(t);
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const first = await call(w, 'POST', '/api/orders', { productId: 'solumi_collection' }, { cookie });
  const { order } = await first.json();
  w.clock.t += 80_000; // past 75 s, never submitted: the next create looks it up once before expiring it
  w.rpc.getSignatureStatuses = () => ({ send: async () => { throw leaky(); } });
  const again = await call(w, 'POST', '/api/orders', { productId: 'solumi_collection' }, { cookie });
  assert.equal(again.status, 201);
  assert.equal(orderRow(w, order.id).status, 'expired');
  const lines = logged();
  assertClean(lines);
  assert.deepEqual(lines, ['late order lookup failed: TypeError']);
});

test('index 500: an unexpected error (URL in message and cause, or a bare string) → 500 server_error, log has method, path and kind only', async (t) => {
  const logged = captureErrors(t);
  const w = await setupWorld();
  // a route of the real Worker whose dependency throws something that is not an HttpError
  const app = createApp({ rpc: () => w.rpc, now: () => w.clock.t, platformSigner: async () => { throw leaky(Error); } });
  const ww = { ...w, app };
  const cookie = await login(ww, w.buyer);
  const res = await call(ww, 'POST', '/api/faucet', undefined, { cookie });
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(body.code, 'server_error');
  assert.ok(!JSON.stringify(body).includes('api-key'));

  // any route: a thrown string (it could be anything) and an error whose name is not a plain word
  const odd = Object.assign(new Error(`boom ${LEAK}`), { name: `Weird ${LEAK}`, code: `E ${LEAK}` });
  const boom = createApp({}, [
    ['GET', '/api/boom', () => { throw `bare ${LEAK}`; }], // eslint-disable-line no-throw-literal
    ['GET', '/api/odd', () => { throw odd; }],
  ]);
  const wb = { ...w, app: boom };
  assert.equal((await call(wb, 'GET', '/api/boom')).status, 500);
  assert.equal((await call(wb, 'GET', '/api/odd')).status, 500);

  const lines = logged();
  assertClean(lines);
  assert.deepEqual(lines, ['api POST /api/faucet: Error', 'api GET /api/boom: error', 'api GET /api/odd: error']);
});

test('errorKind: name + Solana code / safe string code + HTTP status; never a message, a cause, or a value outside [A-Za-z0-9_.-]', async () => {
  const { errorKind } = await import('../src/worker/logsafe.js');
  assert.equal(errorKind(leaky()), 'TypeError');
  assert.equal(errorKind(new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { headers: new Headers(), message: LEAK, statusCode: 503 })),
    `SolanaError #${SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR} HTTP 503`);
  assert.equal(errorKind(Object.assign(new Error(LEAK), { code: 'ECONNRESET' })), 'Error ECONNRESET');
  assert.equal(errorKind(Object.assign(new Error(LEAK), { status: 401 })), 'Error HTTP 401');
  assert.equal(errorKind(Object.assign(new Error(LEAK), { type: 'overloaded_error' })), 'Error overloaded_error');
  assert.equal(errorKind(new DOMException(LEAK, 'TimeoutError')), 'TimeoutError'); // DOMException's numeric legacy code is left out
  assert.equal(errorKind(new Error('D1_ERROR: UNIQUE constraint failed: orders.wallet')), 'Error');
  for (const v of [`a string ${LEAK}`, 42, null, undefined, { name: LEAK }, { name: 'X', code: LEAK, status: '500', type: `${LEAK}` }]) {
    const k = errorKind(v);
    assert.ok(/^[A-Za-z0-9_.# -]{1,80}$/.test(k) && !k.includes('api-key') && !k.includes('SECRET'), `${String(v)} → ${k}`);
  }
  assert.equal(errorKind({ name: 'X', status: 99999 }), 'X'); // not an HTTP status
});
