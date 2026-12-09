#!/usr/bin/env node
// One real devnet purchase with the demo buyer key (devnet only).
//   node scripts/e2e-pay.mjs --direct            no Worker: buildOrderTx → demo buyer signs → acceptSignedTx
//                                                → submitAndConfirm → getTransaction → verifyConfirmedTx,
//                                                then checks the three payees' balances went up by 7.00 / 2.50 / 0.50
//                                                and saves the RPC response as test/fixtures/paid-tx.json (+ .params.json).
//   node scripts/e2e-pay.mjs --direct --dry-run  same up to acceptSignedTx with real keys and a real devnet blockhash,
//                                                but sends nothing and writes nothing (no SOL or mint needed).
//   node scripts/e2e-pay.mjs                     through the Worker at BASE (default http://127.0.0.1:4400, e.g. wrangler dev):
//                                                nonce → sign-in → faucet → order → demo buyer signs → submit → paid,
//                                                then the collection, one purchased file and the payees' on-chain balances
//                                                (+7.00 / 2.50 / 0.50 for the 10 tUSDC voice pack). --product <id> picks the
//                                                product (default: the first one the demo buyer does not own yet).
//   node scripts/e2e-pay.mjs --dry-run           through the Worker, no transaction: sign-in → /api/me → order → cancel.
//   Local Worker: the public devnet RPC refuses workerd's requests (CF-Worker header → 403), so run
//     node scripts/dev-rpc-proxy.mjs   and   npx wrangler dev --port 4400 --local --persist-to .wrangler/state-4400 --var RPC_URL:<proxy URL>
//   (local D1 first: npm run db:local && npm run seed:local; then node scripts/put-files.mjs --local --persist-to <same
//   state folder>, or the file download at the end fails with file_missing after the payment has gone through).
// Direct mode needs .dev.vars (PLATFORM_SECRET, DEMO_BUYER_SECRET; scripts/devnet-setup.mjs makes them) and
// seed/addresses.json; Worker mode needs DEMO_BUYER_SECRET only (the Worker has the platform key).
// Prints public addresses, signatures and Explorer links only; secret values are never printed.
// Before sending it checks the platform has ≥ 0.05 SOL for fees (R16) and exits with code 2 if not.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  createSolanaRpc,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
  partiallySignTransaction,
  signBytes,
} from '@solana/kit';
import { readSolanaConfig, signerFromSecret } from '../src/worker/solana/config.js';
import { acceptSignedTx, buildOrderTx, submitAndConfirm, tokenAccountOf } from '../src/worker/solana/pay.js';
import { getParsedTx, verifyConfirmedTx } from '../src/worker/solana/verify.js';
import { formatUnits, splitUnits } from '../src/shared/money.js';
import { parseDotenv } from './devnet-setup.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEV_VARS = resolve(ROOT, '.dev.vars');
const ADDRESSES = resolve(ROOT, 'seed/addresses.json');
const FIXTURE = resolve(ROOT, 'test/fixtures/paid-tx.json');
const FIXTURE_PARAMS = resolve(ROOT, 'test/fixtures/paid-tx.params.json');
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const MIN_LAMPORTS = 50_000_000n; // 0.05 SOL (R16)
const PRICE_UNITS = 10_000_000; // Winter Voice Pack, 10 tUSDC
const SPLIT = [
  { key: 'creatorOriginal', role: 'original creator (demo wallet)', bps: 7000 },
  { key: 'creatorVoice', role: 'voice creator (demo wallet)', bps: 2500 },
  { key: 'platform', role: 'platform', bps: 500 },
];

const argv = process.argv.slice(2);
const args = new Set(argv);
const DIRECT = args.has('--direct');
const DRY_RUN = args.has('--dry-run');
const PRODUCT = argv.includes('--product') ? argv[argv.indexOf('--product') + 1] : null;
const BASE = (process.env.BASE || 'http://127.0.0.1:4400').replace(/\/+$/, '');

class Skip extends Error {}

function readJson(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

async function tokenUnits(rpc, ata) {
  const { value } = await rpc.getAccountInfo(ata, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 0 } }).send();
  if (!value) return 0n;
  return BigInt((await rpc.getTokenAccountBalance(ata, { commitment: 'confirmed' }).send()).value.amount);
}

/** Exact JSON-RPC body (numbers as numbers), so the fixture is what the node returned, not kit's bigint view. */
async function rawGetTransaction(rpcUrl, signature) {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'getTransaction',
      params: [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }],
    }),
  });
  const body = await res.json();
  if (body.error) throw new Error(`getTransaction: ${body.error.message}`);
  return body.result;
}

async function main() {
  if (!DIRECT) return viaWorker();
  if (!existsSync(DEV_VARS)) throw new Skip('.dev.vars is missing: run node scripts/devnet-setup.mjs first');
  const vars = parseDotenv(readFileSync(DEV_VARS, 'utf8'));
  for (const k of ['PLATFORM_SECRET', 'DEMO_BUYER_SECRET']) if (!vars.get(k)) throw new Skip(`${k} is not in .dev.vars: run node scripts/devnet-setup.mjs`);
  const platform = await signerFromSecret(vars.get('PLATFORM_SECRET'), 'PLATFORM_SECRET');
  const buyer = await signerFromSecret(vars.get('DEMO_BUYER_SECRET'), 'DEMO_BUYER_SECRET');

  let addresses = readJson(ADDRESSES);
  if (!addresses?.mint) {
    if (!DRY_RUN) throw new Skip('seed/addresses.json has no mint yet: run node scripts/devnet-setup.mjs (needs devnet SOL)');
    const receiver = async (name) => (vars.get(name) ? (await signerFromSecret(vars.get(name), name)).address : (await generateKeyPairSigner()).address);
    addresses = {
      mint: (await generateKeyPairSigner()).address,
      platform: platform.address,
      creatorOriginal: await receiver('CREATOR_ORIGINAL_SECRET'),
      creatorVoice: await receiver('CREATOR_VOICE_SECRET'),
      demoBuyer: buyer.address,
    };
    console.log(`dry run without a mint: placeholder mint ${addresses.mint}`);
  }
  if (addresses.platform !== platform.address) throw new Error('PLATFORM_SECRET does not match seed/addresses.json platform');
  if (addresses.demoBuyer !== buyer.address) throw new Error('DEMO_BUYER_SECRET does not match seed/addresses.json demoBuyer');

  const cfg = readSolanaConfig({ CLUSTER: 'devnet', RPC_URL: process.env.RPC_URL, MINT: addresses.mint, PLATFORM_ADDR: platform.address });
  const rpc = createSolanaRpc(cfg.rpcUrl);
  console.log(`RPC host ${new URL(cfg.rpcUrl).host}`);
  if ((await rpc.getGenesisHash().send()) !== DEVNET_GENESIS) throw new Error('RPC is not devnet (genesis hash differs); stopping');

  const lamports = (await rpc.getBalance(platform.address, { commitment: 'confirmed' }).send()).value;
  console.log(`platform ${platform.address}: ${(Number(lamports) / 1e9).toFixed(4)} SOL`);
  if (!DRY_RUN && lamports < MIN_LAMPORTS) {
    throw new Skip(`platform has under 0.05 SOL: devnet purchase skipped (SOL pending). Fund ${platform.address} at faucet.solana.com`);
  }

  const parts = splitUnits(PRICE_UNITS, SPLIT);
  const payouts = parts.map((p) => ({ wallet: addresses[p.key], units: p.units }));
  const buyerAta = await tokenAccountOf(buyer.address, cfg.mint);
  if (!DRY_RUN) {
    const have = await tokenUnits(rpc, buyerAta);
    console.log(`demo buyer ${buyer.address}: ${formatUnits(Number(have))} tUSDC`);
    if (have < BigInt(PRICE_UNITS)) throw new Skip('demo buyer has under 10 tUSDC: run node scripts/devnet-setup.mjs to top up');
  }
  const atas = await Promise.all(payouts.map((p) => tokenAccountOf(p.wallet, cfg.mint)));
  const before = DRY_RUN ? [] : await Promise.all(atas.map((a) => tokenUnits(rpc, a)));

  const orderId = `e2e_${Date.now().toString(36)}`;
  const order = await buildOrderTx({ rpc, cfg, platformSigner: platform, buyer: buyer.address, orderId, payouts });
  console.log(`order ${orderId}: ${Buffer.from(order.txB64, 'base64').length} bytes, msgHash ${order.msgHash.slice(0, 16)}…, lastValidBlockHeight ${order.lastValidBlockHeight}`);
  for (const [i, p] of parts.entries()) console.log(`  ${SPLIT[i].role.padEnd(30)} ${formatUnits(p.units).padStart(6)} tUSDC → ${payouts[i].wallet}`);

  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(order.txB64));
  const signed = getBase64EncodedWireTransaction(await partiallySignTransaction([buyer.keyPair], tx));
  const accepted = await acceptSignedTx({ txB64Signed: signed, msgHash: order.msgHash, buyer: buyer.address });
  if (!accepted.ok) throw new Error(`acceptSignedTx refused the demo buyer's signature: ${accepted.reason}`);
  console.log('acceptSignedTx: ok');

  if (DRY_RUN) {
    const unsigned = await acceptSignedTx({ txB64Signed: order.txB64, msgHash: order.msgHash, buyer: buyer.address });
    console.log(`acceptSignedTx without the buyer signature: ${unsigned.reason}`);
    console.log('dry run: nothing sent, no file written');
    return;
  }

  const sent = await submitAndConfirm({ rpc, wire: accepted.wire, timeoutMs: 60_000 });
  console.log(`submit: ${sent.status}  ${sent.signature}`);
  console.log(`  ${cfg.explorerTx(sent.signature)}`);
  if (sent.status !== 'confirmed') throw new Error(`not confirmed: ${JSON.stringify(sent.err ?? sent.status)}`);

  let parsed = null;
  for (let i = 0; i < 15 && !parsed; i++) {
    parsed = await getParsedTx({ rpc, signature: sent.signature });
    if (!parsed) await sleep(1000);
  }
  if (!parsed) throw new Error('getTransaction returned nothing after 15 s');
  const want = { orderId, mint: cfg.mint, buyer: buyer.address, buyerAta, expected: atas.map((ata, i) => ({ ata, units: payouts[i].units })) };
  const verdict = verifyConfirmedTx(parsed, want);
  console.log(`verifyConfirmedTx: ${JSON.stringify(verdict)}`);

  const after = await Promise.all(atas.map((a) => tokenUnits(rpc, a)));
  let balancesOk = true;
  for (const [i, p] of payouts.entries()) {
    const delta = after[i] - before[i];
    const ok = delta === BigInt(p.units);
    balancesOk &&= ok;
    console.log(`  ${SPLIT[i].role.padEnd(30)} +${formatUnits(Number(delta))} tUSDC ${ok ? 'ok' : `(expected +${formatUnits(p.units)})`}`);
  }

  // Saved even when verifyConfirmedTx or the balance check failed (exit code 1 below): the real response then
  // replaces the synthetic sample, and `node --test test/verify.test.mjs` shows the same failure on it.
  const raw = await rawGetTransaction(cfg.rpcUrl, sent.signature);
  writeFileSync(FIXTURE, `${JSON.stringify(raw, null, 2)}\n`);
  writeFileSync(FIXTURE_PARAMS, `${JSON.stringify({ source: `devnet ${new Date().toISOString()} (scripts/e2e-pay.mjs --direct)`, signature: sent.signature, ...want }, null, 2)}\n`);
  console.log('saved test/fixtures/paid-tx.json and paid-tx.params.json');

  if (!verdict.ok || !balancesOk) process.exitCode = 1;
}

// ---- through the Worker (Task 4) -----------------------------------------------------------------------------------

/** Minimal cookie-keeping JSON client for the Worker (writes carry the site's own Origin, like the browser). */
function workerClient(base) {
  let cookie = '';
  async function request(method, path, body, { timeoutMs = 90_000, raw = false } = {}) {
    const headers = { accept: 'application/json' };
    if (method !== 'GET') headers.origin = base;
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new Skip(`${base} did not answer (${e?.cause?.code || e?.message}). Start it: node scripts/dev-rpc-proxy.mjs, then npx wrangler dev --port 4400 --local --persist-to .wrangler/state-4400 --var RPC_URL:<proxy URL>`);
    }
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    if (raw) return res;
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new Error(`${method} ${path}: HTTP ${res.status}, not JSON`);
    }
    return { status: res.status, data };
  }
  return {
    get: (p, o) => request('GET', p, undefined, o),
    post: (p, b, o) => request('POST', p, b ?? {}, o),
    put: (p, b, o) => request('PUT', p, b ?? {}, o),
    raw: (p) => request('GET', p, undefined, { raw: true }),
  };
}

function expect(res, status, what) {
  if (res.status !== status) throw new Error(`${what}: HTTP ${res.status} ${JSON.stringify(res.data)}`);
  return res.data;
}

async function viaWorker() {
  if (!existsSync(DEV_VARS)) throw new Skip('.dev.vars is missing: run node scripts/devnet-setup.mjs first');
  const vars = parseDotenv(readFileSync(DEV_VARS, 'utf8'));
  if (!vars.get('DEMO_BUYER_SECRET')) throw new Skip('DEMO_BUYER_SECRET is not in .dev.vars: run node scripts/devnet-setup.mjs');
  const buyer = await signerFromSecret(vars.get('DEMO_BUYER_SECRET'), 'DEMO_BUYER_SECRET');
  const api = workerClient(BASE);
  console.log(`Worker ${BASE}${DRY_RUN ? ' (dry run: no transaction)' : ''}`);

  const config = expect(await api.get('/api/config'), 200, 'GET /api/config');
  if (config.cluster !== 'devnet') throw new Error(`server cluster is ${config.cluster}, not devnet; stopping`);
  if (!config.mint || !config.platform) throw new Skip('the server has no MINT / PLATFORM_ADDR yet (wrangler.toml [vars])');
  console.log(`config: ${config.label}, mint ${config.mint}, platform ${config.platform}`);

  const cfg = readSolanaConfig({ CLUSTER: 'devnet', RPC_URL: process.env.RPC_URL, MINT: config.mint, PLATFORM_ADDR: config.platform });
  const rpc = createSolanaRpc(cfg.rpcUrl);
  if ((await rpc.getGenesisHash().send()) !== DEVNET_GENESIS) throw new Error('RPC is not devnet (genesis hash differs); stopping');
  if (!DRY_RUN) {
    const lamports = (await rpc.getBalance(config.platform, { commitment: 'confirmed' }).send()).value;
    console.log(`platform SOL: ${(Number(lamports) / 1e9).toFixed(4)}`);
    if (lamports < MIN_LAMPORTS) throw new Skip(`platform has under 0.05 SOL: devnet purchase skipped (SOL pending). Fund ${config.platform}`);
  }

  // 1. sign in: nonce → the demo buyer signs the SIWS message → session cookie
  const { message } = expect(await api.post('/api/auth/nonce', { wallet: buyer.address }), 200, 'POST /api/auth/nonce');
  const signature = Buffer.from(await signBytes(buyer.keyPair.privateKey, new TextEncoder().encode(message))).toString('base64');
  const who = expect(await api.post('/api/auth/verify', { wallet: buyer.address, message, signature }), 200, 'POST /api/auth/verify');
  console.log(`signed in: ${who.wallet}`);
  const me = expect(await api.get('/api/me'), 200, 'GET /api/me');
  console.log(`  limit ${formatUnits(me.dailyLimitUnits)} tUSDC/day (server/screen limit, not on-chain), spent today ${formatUnits(me.spentTodayUnits)}`);

  // 2. faucet (once per KST day; a second run the same day answers faucet_used)
  if (!DRY_RUN) {
    const f = await api.post('/api/faucet');
    if (f.status === 200 || f.status === 202) {
      console.log(`faucet: ${f.data.status} +${formatUnits(f.data.amountUnits)} tUSDC  ${f.data.signature}`);
      console.log(`  ${f.data.explorer}`);
    } else if (f.status === 429) {
      console.log(`faucet: ${f.data.code} (already used today), going on with the current balance`);
    } else {
      throw new Error(`POST /api/faucet: HTTP ${f.status} ${JSON.stringify(f.data)}`);
    }
  }

  // 3. product: --product, else the first Solumi product the demo buyer does not own yet
  const { products } = expect(await api.get('/api/characters/solumi'), 200, 'GET /api/characters/solumi');
  const owned = new Set(expect(await api.get('/api/collection'), 200, 'GET /api/collection').map((c) => c.product.id));
  const ordered = [...products].sort((a, b) => b.priceUnits - a.priceUnits);
  const product = PRODUCT ? products.find((p) => p.id === PRODUCT) : ordered.find((p) => !owned.has(p.id));
  if (!product) throw new Skip(PRODUCT ? `product ${PRODUCT} not found` : 'the demo buyer already owns every Solumi product: nothing left to buy');
  if (owned.has(product.id)) throw new Skip(`the demo buyer already owns ${product.id}`);

  // 4. order: the server prices, splits and builds the transaction
  let created = await api.post('/api/orders', { productId: product.id });
  if (created.status === 409 && created.data?.code === 'open_order') console.log('order: an open order exists, reusing it');
  else expect(created, 201, 'POST /api/orders');
  const order = created.data;
  const total = order.payouts.reduce((s, p) => s + p.units, 0);
  console.log(`order ${order.orderId}: ${order.title} ${formatUnits(order.amountUnits)} tUSDC (payouts add up to ${formatUnits(total)})`);
  for (const p of order.payouts) console.log(`  ${`${p.role} · ${p.name}`.padEnd(30)} ${formatUnits(p.units).padStart(6)} tUSDC → ${p.wallet}`);
  if (total !== order.amountUnits) throw new Error('payouts do not add up to the order amount');

  if (DRY_RUN) {
    const c = expect(await api.post(`/api/orders/${order.orderId}/cancel`), 200, 'POST /api/orders/:id/cancel');
    console.log(`dry run: order ${c.order.status}, nothing signed or sent`);
    await api.post('/api/auth/logout');
    return;
  }

  // 5. the demo buyer signs (only adds its signature) → submit → paid
  const atas = await Promise.all(order.payouts.map((p) => tokenAccountOf(p.wallet, config.mint)));
  const before = await Promise.all(atas.map((a) => tokenUnits(rpc, a)));
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(order.txB64));
  const signed = getBase64EncodedWireTransaction(await partiallySignTransaction([buyer.keyPair], tx));
  const t0 = Date.now();
  const sub = await api.post(`/api/orders/${order.orderId}/submit`, { txB64: signed }, { timeoutMs: 120_000 });
  if (sub.status !== 200 && sub.status !== 202) throw new Error(`submit: HTTP ${sub.status} ${JSON.stringify(sub.data)}`);
  let result = sub.data;
  console.log(`submit: ${result.status} after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  for (let i = 0; result.status === 'submitted' && i < 30; i++) { // R22: never pay again, ask how it went
    await sleep(3000);
    const g = expect(await api.get(`/api/orders/${order.orderId}`), 200, 'GET /api/orders/:id');
    result = { status: g.order.status, signature: g.order.signature, explorer: g.order.explorer, code: g.order.code };
    console.log(`  poll: ${result.status}`);
  }
  if (result.status !== 'paid') throw new Error(`order ended ${result.status} (${result.code || 'no code'})`);
  console.log(`paid: ${result.signature}`);
  console.log(`  ${result.explorer}`);

  // 6. what the buyer and the payees see
  const col = expect(await api.get('/api/collection'), 200, 'GET /api/collection');
  const item = col.find((c) => c.product.id === product.id);
  if (!item || item.signature !== result.signature) throw new Error('the purchase is not in the collection with that signature');
  console.log(`collection: ${item.product.title.en}, ${item.files.length} files, receipt ${item.explorer === result.explorer ? 'ok' : 'differs'}`);
  const file = await api.raw(item.files[0].url);
  const bytes = (await file.arrayBuffer()).byteLength;
  console.log(`file ${item.files[0].name}: HTTP ${file.status} ${file.headers.get('content-type')} ${bytes} bytes`);
  let ok = file.status === 200 && bytes > 0;
  const after = await Promise.all(atas.map((a) => tokenUnits(rpc, a)));
  for (const [i, p] of order.payouts.entries()) {
    const delta = after[i] - before[i];
    const good = delta === BigInt(p.units);
    ok &&= good;
    console.log(`  ${p.role.padEnd(10)} +${formatUnits(Number(delta))} tUSDC ${good ? 'ok' : `(expected +${formatUnits(p.units)})`}`);
  }
  await api.post('/api/auth/logout');
  if (!ok) process.exitCode = 1;
}

main().catch((err) => {
  if (err instanceof Skip) {
    console.log(`skipped: ${err.message}`);
    process.exitCode = 2;
    return;
  }
  console.error(`e2e-pay failed: ${err?.message || err}${err?.cause?.message ? ` (${err.cause.message})` : ''}`);
  process.exitCode = 1;
});
