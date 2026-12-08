// Task 4: "test USDC 받기" — 20 tUSDC to the signed-in wallet, once per wallet per KST day.
// Final review F5: also 3 per visitor (salted IP hash) per KST day — demo wallets are free to make, and each new wallet
// costs the platform a token account rent — and 100 per day site-wide (was 500).
// FU 3: the per-visitor and site caps can be raised for the demo day with [vars] FAUCET_PER_VISITOR · FAUCET_SITE_PER_DAY.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, SolanaError, generateKeyPairSigner } from '@solana/kit';
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS, TokenInstruction, identifyTokenInstruction, parseMintToCheckedInstruction } from '@solana-program/token';
import { ataOf, call, decodeWire, login, setupWorld } from './helpers/worker-env.mjs';
import { readFileSync } from 'node:fs';
import { FAUCET_PER_VISITOR, FAUCET_PER_WALLET, FAUCET_SITE_PER_DAY, faucetLimits } from '../src/worker/faucet.js';
import { visitorKey } from '../src/worker/usage.js';

const usage = (w, day, k) => w.db.sqlite.prepare('SELECT n FROM usage WHERE day = ? AND k = ?').get(day, k)?.n ?? 0;
const IP = '198.51.100.40';
const faucet = (w, cookie, ip = IP) => call(w, 'POST', '/api/faucet', undefined, { cookie, headers: { 'cf-connecting-ip': ip } });

test('faucet: create-idempotent + mintToChecked 20 tUSDC to the session wallet, platform pays and signs', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const res = await call(w, 'POST', '/api/faucet', undefined, { cookie });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.match(body.signature, /^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
  assert.equal(body.explorer, `https://explorer.solana.com/tx/${body.signature}?cluster=devnet`);
  assert.equal(body.amountUnits, 20_000_000);

  assert.equal(w.rpc.state.calls.sendTransaction, 1);
  const { tx, message } = decodeWire(w.rpc.state.sent[0]);
  assert.equal(message.feePayer.address, w.platform.address);
  assert.deepEqual(Object.keys(tx.signatures), [w.platform.address]); // nobody else signs
  const [create, mint] = message.instructions;
  assert.equal(create.programAddress, ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
  assert.equal(create.data[0], 1); // create-idempotent: fine when the account already exists
  assert.equal(create.accounts[0].address, w.platform.address); // rent payer
  assert.equal(create.accounts[2].address, w.buyer.address); // owner
  assert.equal(identifyTokenInstruction(mint), TokenInstruction.MintToChecked);
  assert.equal(mint.programAddress, TOKEN_PROGRAM_ADDRESS);
  const p = parseMintToCheckedInstruction(mint);
  assert.equal(p.data.amount, 20_000_000n);
  assert.equal(p.data.decimals, 6);
  assert.equal(p.accounts.mint.address, w.mint);
  assert.equal(p.accounts.token.address, await ataOf(w.buyer.address, w.mint));
  assert.equal(p.accounts.mintAuthority.address, w.platform.address);
  assert.equal(message.instructions.length, 2);
});

test('faucet: same wallet second time the same KST day → 429; after KST midnight → ok', async () => {
  const w = await setupWorld();
  w.clock.t = Date.UTC(2026, 11, 7, 14, 59, 0); // 23:59 KST
  const cookie = await login(w, w.buyer);
  assert.equal((await call(w, 'POST', '/api/faucet', undefined, { cookie })).status, 200);
  w.clock.t += 30_000; // 23:59:30 KST
  const second = await call(w, 'POST', '/api/faucet', undefined, { cookie });
  assert.equal(second.status, 429);
  const body = await second.json();
  assert.equal(body.code, 'faucet_used');
  assert.equal(w.rpc.state.calls.sendTransaction, 1);
  assert.equal(usage(w, '2026-12-07', `faucet:${w.buyer.address}`), 1);

  w.clock.t = Date.UTC(2026, 11, 7, 15, 1, 0); // 00:01 KST on the 8th
  assert.equal((await call(w, 'POST', '/api/faucet', undefined, { cookie })).status, 200);
  assert.equal(usage(w, '2026-12-08', `faucet:${w.buyer.address}`), 1);

  // another wallet is not affected
  const other = await login(w, w.other);
  assert.equal((await call(w, 'POST', '/api/faucet', undefined, { cookie: other })).status, 200);
});

test('faucet: 100 per day site-wide → 429 faucet_site_cap, and the wallet and the visitor keep their turns', async () => {
  const w = await setupWorld();
  w.db.sqlite.prepare("INSERT INTO usage (day, k, n) VALUES ('2026-12-07', 'faucet:all', 99)").run();
  const cookie = await login(w, w.buyer);
  assert.equal((await faucet(w, cookie)).status, 200); // the 100th of the day
  const other = await login(w, w.other);
  const res = await faucet(w, other);
  assert.equal(res.status, 429);
  assert.equal((await res.json()).code, 'faucet_site_cap');
  assert.equal(w.rpc.state.calls.sendTransaction, 1);
  assert.equal(usage(w, '2026-12-07', `faucet:${w.other.address}`), 0);
  assert.equal(usage(w, '2026-12-07', `faucet:${await visitorKey(IP, { day: '2026-12-07' })}`), 1);
  assert.equal(usage(w, '2026-12-07', 'faucet:all'), 100);
});

test('faucet caps: 1 per wallet, 3 per visitor, 100 for the site (per KST day)', () => {
  assert.equal(FAUCET_PER_WALLET, 1);
  assert.equal(FAUCET_PER_VISITOR, 3);
  assert.equal(FAUCET_SITE_PER_DAY, 100);
});

test('faucet: one visitor (IP) making new wallets gets 3 a KST day → the 4th wallet 429 faucet_used and keeps its turn; another IP or the next day is fine', async () => {
  const w = await setupWorld();
  const wallets = [w.buyer, w.other, await generateKeyPairSigner(), await generateKeyPairSigner()];
  const cookies = [];
  for (const signer of wallets) cookies.push(await login(w, signer));
  for (const cookie of cookies.slice(0, 3)) assert.equal((await faucet(w, cookie)).status, 200);
  const fourth = await faucet(w, cookies[3]);
  assert.equal(fourth.status, 429);
  const body = await fourth.json();
  assert.equal(body.code, 'faucet_used'); // the room's existing "already received today" line
  assert.equal(body.reason, 'visitor');
  assert.equal(body.nextAt, Date.UTC(2026, 11, 7, 15, 0, 0)); // 00:00 KST on the 8th
  assert.equal(w.rpc.state.calls.sendTransaction, 3);
  const day = '2026-12-07';
  const vk = await visitorKey(IP, { day });
  assert.match(vk, /^v:[0-9a-f]{24}$/); // a salted hash, never the IP
  assert.equal(usage(w, day, `faucet:${vk}`), 3);
  assert.equal(usage(w, day, `faucet:${wallets[3].address}`), 0); // the wallet keeps its turn
  assert.equal(usage(w, day, 'faucet:all'), 3); // a refused visitor never raises the site counter
  assert.equal(w.db.sqlite.prepare("SELECT count(*) AS n FROM usage WHERE k LIKE '%' || ? || '%'").get(IP).n, 0);

  // the same wallet from another network: fine
  assert.equal((await faucet(w, cookies[3], '203.0.113.99')).status, 200);
  // the next KST day the first network has 3 again
  w.clock.t = Date.UTC(2026, 11, 7, 15, 1, 0);
  for (const cookie of cookies.slice(0, 3)) assert.equal((await faucet(w, cookie)).status, 200);
  assert.equal((await faucet(w, cookies[3])).status, 429);
});

test('FU 3: env FAUCET_PER_VISITOR · FAUCET_SITE_PER_DAY ([vars], integer strings) set the caps for the demo day', async () => {
  // one network (event Wi-Fi) shared by many: the per-visitor cap raised to 5
  const w = await setupWorld();
  w.env.FAUCET_PER_VISITOR = '5';
  const signers = [w.buyer, w.other];
  for (let i = 0; i < 4; i += 1) signers.push(await generateKeyPairSigner());
  const cookies = [];
  for (const signer of signers) cookies.push(await login(w, signer));
  for (const cookie of cookies.slice(0, 5)) assert.equal((await faucet(w, cookie)).status, 200);
  const sixth = await faucet(w, cookies[5]);
  assert.equal(sixth.status, 429);
  const body = await sixth.json();
  assert.equal(body.code, 'faucet_used');
  assert.equal(body.reason, 'visitor');
  assert.match(body.error, /5 times/);
  assert.equal(w.rpc.state.calls.sendTransaction, 5);

  // the site cap from env: 4 a day → the 5th claim (another network) is faucet_site_cap
  const w2 = await setupWorld();
  w2.env.FAUCET_SITE_PER_DAY = '4';
  w2.env.FAUCET_PER_VISITOR = '1000';
  const more = [w2.buyer, w2.other];
  for (let i = 0; i < 3; i += 1) more.push(await generateKeyPairSigner());
  const c2 = [];
  for (const signer of more) c2.push(await login(w2, signer));
  for (const cookie of c2.slice(0, 4)) assert.equal((await faucet(w2, cookie)).status, 200);
  const fifth = await faucet(w2, c2[4], '203.0.113.50');
  assert.equal(fifth.status, 429);
  assert.equal((await fifth.json()).code, 'faucet_site_cap');
  assert.equal(usage(w2, '2026-12-07', 'faucet:all'), 4);

  // numbers (an unquoted [vars] value) work too
  const w3 = await setupWorld();
  w3.env.FAUCET_PER_VISITOR = 1;
  assert.equal((await faucet(w3, await login(w3, w3.buyer))).status, 200);
  const r3 = await faucet(w3, await login(w3, w3.other));
  assert.equal(r3.status, 429);
  assert.equal((await r3.json()).reason, 'visitor');
});

test('FU 3: faucetLimits(env): missing or odd values → 3 · 100; integers are kept within 1–1000', () => {
  const lim = (v, s) => faucetLimits({ FAUCET_PER_VISITOR: v, FAUCET_SITE_PER_DAY: s });
  assert.deepEqual(faucetLimits({}), { perVisitor: 3, sitePerDay: 100 });
  assert.deepEqual(faucetLimits(undefined), { perVisitor: 3, sitePerDay: 100 });
  assert.deepEqual(lim('3', '100'), { perVisitor: 3, sitePerDay: 100 });
  assert.deepEqual(lim('20', '300'), { perVisitor: 20, sitePerDay: 300 });
  assert.deepEqual(lim(' 7 ', 250), { perVisitor: 7, sitePerDay: 250 });
  for (const odd of ['', ' ', 'abc', '3.5', '1e3', '0x10', '5 wallets', 'NaN', 'Infinity', null, true, 2.5, {}, []]) {
    assert.deepEqual(lim(odd, odd), { perVisitor: 3, sitePerDay: 100 }, JSON.stringify(odd));
  }
  assert.deepEqual(lim('0', '0'), { perVisitor: 1, sitePerDay: 1 });
  assert.deepEqual(lim('-4', '-1'), { perVisitor: 1, sitePerDay: 1 });
  assert.deepEqual(lim('5000', '99999999999999999999'), { perVisitor: 1000, sitePerDay: 1000 });
  assert.deepEqual(lim('1000', '1'), { perVisitor: 1000, sitePerDay: 1 });
});

test('FU 3: wrangler.toml [vars] carries the two caps at their defaults (3 · 100) with the demo-day note', () => {
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const vars = toml.split(/^\[vars\]\s*$/m)[1]?.split(/^\[/m)[0] ?? '';
  assert.match(vars, /^FAUCET_PER_VISITOR\s*=\s*"3"\s*$/m);
  assert.match(vars, /^FAUCET_SITE_PER_DAY\s*=\s*"100"\s*$/m);
  assert.match(vars, /데모 날/);
  assert.deepEqual(faucetLimits({ FAUCET_PER_VISITOR: '3', FAUCET_SITE_PER_DAY: '100' }), { perVisitor: FAUCET_PER_VISITOR, sitePerDay: FAUCET_SITE_PER_DAY });
});

test('faucet: refused by the chain (preflight) → 502, the counters are given back', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  w.rpc.state.sendMode = 'preflight_failed';
  const res = await call(w, 'POST', '/api/faucet', undefined, { cookie });
  assert.equal(res.status, 502);
  assert.equal((await res.json()).code, 'faucet_failed');
  assert.equal(usage(w, '2026-12-07', `faucet:${w.buyer.address}`), 0);
  assert.equal(usage(w, '2026-12-07', `faucet:${await visitorKey('', { day: '2026-12-07' })}`), 0);
  assert.equal(usage(w, '2026-12-07', 'faucet:all'), 0);
  w.rpc.state.sendMode = 'land';
  assert.equal((await call(w, 'POST', '/api/faucet', undefined, { cookie })).status, 200);
});

test('faucet: not signed in → 401; other site → 403', async () => {
  const w = await setupWorld();
  assert.equal((await call(w, 'POST', '/api/faucet')).status, 401);
  const cookie = await login(w, w.buyer);
  assert.equal((await call(w, 'POST', '/api/faucet', undefined, { cookie, origin: 'https://evil.test' })).status, 403);
  assert.equal(w.rpc.state.calls.sendTransaction, 0);
});

test('faucet logs: a failure leaves its kind (and a Solana error code) only — never a message, which can carry the RPC URL and its key', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const rpcUrl = 'https://rpc.example.test/?api-key=fake-key-not-real-0000';
  w.rpc.getLatestBlockhash = () => ({ send: async () => { throw new TypeError(`fetch failed: ${rpcUrl}`); } });
  assert.equal((await faucet(w, cookie)).status, 502);
  w.rpc.getLatestBlockhash = () => ({
    send: async () => { throw new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { headers: new Headers(), message: `Too Many Requests ${rpcUrl}`, statusCode: 429 }); },
  });
  assert.equal((await faucet(w, cookie)).status, 502);
  w.rpc.getLatestBlockhash = () => ({ send: async () => { throw `a bare string ${rpcUrl}`; } }); // eslint-disable-line no-throw-literal
  assert.equal((await faucet(w, cookie)).status, 502);
  const lines = errors.mock.calls.map((c) => c.arguments.map(String).join(' '));
  assert.ok(lines.every((l) => !l.includes('api-key') && !l.includes('example.test')), lines.join('\n'));
  assert.deepEqual(lines, ['faucet: TypeError', `faucet: SolanaError #${SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR} HTTP 429`, 'faucet: error']);
  assert.equal(usage(w, '2026-12-07', `faucet:${w.buyer.address}`), 0); // every failure gave the turn back
});
