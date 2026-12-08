// Browser demo wallet (devnet only, key in localStorage) + the wallet hub's login + Wallet Standard filtering.
// No network and no DOM: localStorage, the confirmation sheet and fetch are stand-ins.
// R5: the buyer signature is checked with kit verifySignature here; the link to Task 3 acceptSignedTx is the Task 9 e2e.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendTransactionMessageInstructions, createNoopSigner, createTransactionMessage, generateKeyPairSigner,
  getAddressEncoder, getBase64EncodedWireTransaction, getBase64Encoder, getPublicKeyFromAddress,
  getTransactionDecoder, getUtf8Encoder, partiallySignTransactionMessageWithSigners, pipe,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, verifySignature,
} from '@solana/kit';
import {
  TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
} from '@solana-program/token';
import { getAddMemoInstruction } from '@solana-program/memo';
import { getTransferSolInstruction } from '@solana-program/system';
import { getWallets } from '@wallet-standard/app';

import { DEMO_KEY, createDemoWallet } from '../src/web/wallet/demo.js';
import { createWalletHub } from '../src/web/wallet/index.js';
import { listStandardWallets } from '../src/web/wallet/standard.js';
import { createApi } from '../src/web/api.js';

/** localStorage stand-in (the Storage methods the wallet uses + length/key for "is it empty"). */
function memoryStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => m.clear(),
  };
}

/** ui.sheet stand-in: records what the user was shown, answers yes/no. */
function fakeConfirm(answer = true) {
  const calls = [];
  const fn = async (summary) => { calls.push(summary); return answer; };
  fn.calls = calls;
  return fn;
}

const b64 = (s) => getBase64Encoder().encode(s); // base64 text → bytes
const decodeTx = (txB64) => getTransactionDecoder().decode(b64(txB64));

/**
 * A transaction shaped like the server's order tx (Task 3 buildOrderTx): platform pays the fee and signs first,
 * the buyer's signature slot is empty. create-idempotent ATA → transferChecked per payout → memo.
 * Options bend it into the shapes the demo wallet must refuse (buyer pays the fee / the rent, other decimals).
 */
async function orderTx(buyer, payouts, { extraIx = [], mintAddr, buyerPaysFee = false, buyerPaysRent = false, decimals = 6 } = {}) {
  const platform = await generateKeyPairSigner();
  const mint = mintAddr ?? (await generateKeyPairSigner()).address;
  const blockhash = (await generateKeyPairSigner()).address; // any 32-byte base58 value
  const tokenProgram = TOKEN_PROGRAM_ADDRESS;
  const [sourceAta] = await findAssociatedTokenPda({ owner: buyer, mint, tokenProgram });
  const buyerSigner = createNoopSigner(buyer);
  const ixs = [];
  for (const [i, p] of payouts.entries()) {
    const [ata] = await findAssociatedTokenPda({ owner: p.wallet, mint, tokenProgram });
    if (i === 0) ixs.push(getCreateAssociatedTokenIdempotentInstruction({ payer: buyerPaysRent ? buyerSigner : platform, owner: p.wallet, mint, ata }));
    ixs.push(getTransferCheckedInstruction({
      source: sourceAta, mint, destination: ata, authority: buyerSigner, amount: BigInt(p.units), decimals,
    }));
  }
  ixs.push(...extraIx, getAddMemoInstruction({ memo: 'solive:o1' }));
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(buyerPaysFee ? buyerSigner : platform, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash, lastValidBlockHeight: 1000n }, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  const tx = await partiallySignTransactionMessageWithSigners(msg);
  return { txB64: getBase64EncodedWireTransaction(tx), platform: platform.address, mint };
}

async function threePayouts() {
  const [o, v, p] = await Promise.all([generateKeyPairSigner(), generateKeyPairSigner(), generateKeyPairSigner()]);
  return [
    { role: 'original', name: 'Demo Original Artist', wallet: o.address, units: 7_000_000 },
    { role: 'voice', name: 'Demo Voice Creator', wallet: v.address, units: 2_500_000 },
    { role: 'platform', name: 'Solive', wallet: p.address, units: 500_000 },
  ];
}

async function verifies(address, signature, bytes) {
  return verifySignature(await getPublicKeyFromAddress(address), signature, bytes);
}

/** ComputeBudget SetComputeUnitPrice (discriminator 3, u64 LE micro-lamports) — a priority fee. */
function priorityFee(microLamports) {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, BigInt(microLamports), true);
  return { programAddress: 'ComputeBudget111111111111111111111111111111', accounts: [], data };
}

const ORDER = (payouts) => ({ title: 'Solumi Winter Voice Pack', amountUnits: 10_000_000, payouts });

/** A Wallet Standard wallet object (not registered) with standard:events, for hub tests. */
async function fakeStandardWallet(name = 'Fake Phantom', chains = ['solana:mainnet', 'solana:devnet']) {
  const mkAccount = async () => {
    const a = (await generateKeyPairSigner()).address;
    return { address: a, publicKey: getAddressEncoder().encode(a), chains: ['solana:devnet'], features: [] };
  };
  const account = await mkAccount();
  const changeListeners = new Set();
  const wallet = {
    version: '1.0.0', name, icon: 'data:image/svg+xml;base64,PHN2Zy8+', chains, accounts: [],
    features: {
      'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: [account] }) },
      'standard:disconnect': { version: '1.0.0', disconnect: async () => {} },
      'standard:events': { version: '1.0.0', on: (ev, cb) => { if (ev === 'change') changeListeners.add(cb); return () => changeListeners.delete(cb); } },
      'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: ['legacy', 0], signTransaction: async (...i) => i.map((x) => ({ signedTransaction: x.transaction })) },
      'solana:signMessage': { version: '1.0.0', signMessage: async (...i) => i.map((x) => ({ signedMessage: x.message, signature: new Uint8Array(64).fill(7) })) },
    },
  };
  return { wallet, account, mkAccount, changeListeners, switchAccount: (acct) => { for (const cb of [...changeListeners]) cb({ accounts: [acct] }); } };
}

test('connect makes a devnet Ed25519 key in localStorage and the same wallet comes back after a reload', async () => {
  const storage = memoryStorage();
  const w = createDemoWallet({ storage, confirm: fakeConfirm() });
  const { address } = await w.connect();
  assert.match(address, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  const saved = JSON.parse(storage.getItem(DEMO_KEY));
  assert.equal(DEMO_KEY, 'solive.demoWallet');
  assert.equal(saved.cluster, 'devnet');
  assert.equal(saved.address, address);
  assert.equal(getAddressEncoder().encode(address).length, 32);

  const again = createDemoWallet({ storage, confirm: fakeConfirm() }); // page reload
  assert.equal((await again.connect()).address, address);
});

test('demo wallet signs the order tx after confirmation: buyer signature verifies, message and platform signature unchanged', async () => {
  const storage = memoryStorage();
  const confirm = fakeConfirm(true);
  const w = createDemoWallet({ storage, confirm });
  const { address } = await w.connect();
  const payouts = await threePayouts();
  const { txB64, platform } = await orderTx(address, payouts);
  const before = decodeTx(txB64);
  assert.equal(before.signatures[address], null, 'buyer slot empty before signing');

  const signedB64 = await w.signTransaction(txB64, { title: 'Solumi Winter Voice Pack', amountUnits: 10_000_000, payouts });
  const after = decodeTx(signedB64);

  assert.deepEqual(after.messageBytes, before.messageBytes, 'message bytes unchanged');
  assert.ok(after.signatures[address], 'buyer signature present');
  assert.ok(await verifies(address, after.signatures[address], after.messageBytes), 'buyer signature verifies');
  assert.deepEqual(after.signatures[platform], before.signatures[platform], 'platform signature kept');
  assert.ok(await verifies(platform, after.signatures[platform], after.messageBytes), 'platform signature still verifies');

  // the user saw product · amount · recipients before the key was used
  assert.equal(confirm.calls.length, 1);
  const shown = confirm.calls[0];
  assert.equal(shown.kind, 'transaction');
  assert.equal(shown.title, 'Solumi Winter Voice Pack');
  assert.equal(shown.totalUnits, 10_000_000);
  assert.deepEqual(shown.recipients.map((r) => [r.role, r.wallet, r.units]), payouts.map((p) => [p.role, p.wallet, p.units]));
});

test('cancel on the confirmation sheet → rejected, nothing signed', async () => {
  const storage = memoryStorage();
  const confirm = fakeConfirm(false);
  const w = createDemoWallet({ storage, confirm });
  const { address } = await w.connect();
  const payouts = await threePayouts();
  const { txB64 } = await orderTx(address, payouts);
  await assert.rejects(w.signTransaction(txB64, { title: 'x', amountUnits: 10_000_000, payouts }), { code: 'rejected' });
  await assert.rejects(w.signMessage('sign in?'), { code: 'rejected' });
  assert.equal(confirm.calls.length, 2, 'the user was asked both times');
});

test('a tx that does not match what the sheet would show is refused before asking (amount · recipient · extra instruction)', async () => {
  const storage = memoryStorage();
  const confirm = fakeConfirm(true);
  const w = createDemoWallet({ storage, confirm });
  const { address } = await w.connect();
  const payouts = await threePayouts();

  // amount changed in the tx
  const more = payouts.map((p, i) => (i === 0 ? { ...p, units: p.units + 1 } : p));
  const a = await orderTx(address, more);
  await assert.rejects(w.signTransaction(a.txB64, { title: 'x', amountUnits: 10_000_000, payouts }), { code: 'tx_mismatch', message: /payout row/ });

  // recipient swapped
  const stranger = (await generateKeyPairSigner()).address;
  const swapped = payouts.map((p, i) => (i === 1 ? { ...p, wallet: stranger } : p));
  const b = await orderTx(address, swapped);
  await assert.rejects(w.signTransaction(b.txB64, { title: 'x', amountUnits: 10_000_000, payouts }), { code: 'tx_mismatch', message: /payout row/ });

  // a SOL transfer out of the buyer hidden in the tx
  const sol = getTransferSolInstruction({ source: createNoopSigner(address), destination: stranger, amount: 1n });
  const c = await orderTx(address, payouts, { extraIx: [sol] });
  await assert.rejects(w.signTransaction(c.txB64, { title: 'x', amountUnits: 10_000_000, payouts }), { code: 'tx_mismatch', message: /unexpected instruction/ });

  // the total on the sheet must be the sum the tx moves
  const d = await orderTx(address, payouts);
  await assert.rejects(w.signTransaction(d.txB64, { title: 'x', amountUnits: 9_000_000, payouts }), { code: 'tx_mismatch', message: /total/ });

  assert.equal(confirm.calls.length, 0, 'never asked the user to approve a mismatching tx');
});

test('signMessage → base64 Ed25519 signature over the UTF-8 text, after confirmation', async () => {
  const confirm = fakeConfirm(true);
  const w = createDemoWallet({ storage: memoryStorage(), confirm });
  const { address } = await w.connect();
  const text = 'solive.example wants you to sign in with your Solana account:\n' + address + '\n\nNonce: n-1';
  const sigB64 = await w.signMessage(text);
  const sig = b64(sigB64);
  assert.equal(sig.length, 64);
  assert.ok(await verifies(address, sig, getUtf8Encoder().encode(text)));
  assert.equal(confirm.calls.length, 1);
  assert.equal(confirm.calls[0].kind, 'message');
  assert.equal(confirm.calls[0].text, text);
});

test('forget() leaves localStorage empty; the next connect is a new wallet', async () => {
  const storage = memoryStorage();
  const w = createDemoWallet({ storage, confirm: fakeConfirm() });
  const first = (await w.connect()).address;
  await w.signMessage('hello');
  assert.equal(storage.length, 1);
  w.forget();
  assert.equal(storage.length, 0, 'localStorage is empty');
  assert.equal(storage.getItem(DEMO_KEY), null);
  await assert.rejects(w.signMessage('after forget'), { code: 'not_connected' });
  const second = (await w.connect()).address;
  assert.notEqual(second, first);
});

test('login(): nonce → signMessage → verify, through api.post (fetch stand-in)', async () => {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method: init.method || 'GET', body, headers: init.headers });
    if (url === '/api/auth/nonce') return Response.json({ message: `Sign in to Solive\n${body.wallet}\nNonce: abc123` });
    if (url === '/api/auth/verify') return Response.json({ wallet: body.wallet });
    return Response.json({ error: 'not found', code: 'not_found' }, { status: 404 });
  };
  const api = createApi({ fetch });
  const demo = createDemoWallet({ storage: memoryStorage(), confirm: fakeConfirm() });
  const hub = createWalletHub({ demo, api, standard: { list: () => [] } });

  assert.deepEqual(hub.wallets().map((x) => [x.id, x.kind]), [['demo', 'demo']]);
  const { address } = await hub.connect('demo');
  const out = await hub.login();
  assert.deepEqual(out, { wallet: address });
  assert.equal(hub.state().session, address);

  // connect first asks whose cookie the server holds (S1: none here → 404 stand-in), then login: nonce → verify
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [['GET', '/api/me'], ['POST', '/api/auth/nonce'], ['POST', '/api/auth/verify']]);
  assert.deepEqual(calls[1].body, { wallet: address });
  const v = calls[2].body;
  assert.equal(v.wallet, address);
  assert.equal(v.message, `Sign in to Solive\n${address}\nNonce: abc123`);
  assert.ok(await verifies(address, b64(v.signature), getUtf8Encoder().encode(v.message)), 'verify gets a valid signature');
  assert.match(String(calls[2].headers?.['content-type']), /application\/json/);
});

test('api errors throw {code, message}; login surfaces them', async () => {
  const fetch = async (url) => (url === '/api/auth/nonce'
    ? Response.json({ error: 'nonce expired', code: 'nonce_invalid' }, { status: 401 })
    : new Response('<html>oops</html>', { status: 502 }));
  const api = createApi({ fetch });
  await assert.rejects(api.get('/api/me'), (e) => e.code === 'bad_response' && e.status === 502 && typeof e.message === 'string');
  await assert.rejects(api.post('/api/auth/nonce', { wallet: 'x' }), { code: 'nonce_invalid', message: 'nonce expired', status: 401 });
  const offline = createApi({ fetch: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(offline.put('/api/me/limit', { dailyLimitUnits: 1 }), { code: 'network' });

  const hub = createWalletHub({ demo: createDemoWallet({ storage: memoryStorage(), confirm: fakeConfirm() }), api, standard: { list: () => [] } });
  await assert.rejects(hub.login(), { code: 'not_connected' });
  await hub.connect('demo');
  await assert.rejects(hub.login(), { code: 'nonce_invalid' });
  assert.equal(hub.state().session, null);
});

test('Wallet Standard: only devnet wallets with solana:signTransaction + solana:signMessage are offered; signing asks for solana:devnet', async () => {
  const acct = (await generateKeyPairSigner()).address;
  const seen = [];
  const account = { address: acct, publicKey: getAddressEncoder().encode(acct), chains: ['solana:devnet'], features: [] };
  const full = {
    version: '1.0.0', name: 'Fake Phantom', icon: 'data:image/svg+xml;base64,PHN2Zy8+', chains: ['solana:mainnet', 'solana:devnet'], accounts: [],
    features: {
      'standard:connect': { version: '1.0.0', connect: async (input) => { seen.push(['connect', input]); return { accounts: [account] }; } },
      'standard:disconnect': { version: '1.0.0', disconnect: async () => { seen.push(['disconnect']); } },
      'solana:signTransaction': {
        version: '1.0.0', supportedTransactionVersions: ['legacy', 0],
        signTransaction: async (...inputs) => { seen.push(['signTransaction', inputs]); return inputs.map((i) => ({ signedTransaction: i.transaction })); },
      },
      'solana:signMessage': {
        version: '1.0.0',
        signMessage: async (...inputs) => { seen.push(['signMessage', inputs]); return inputs.map((i) => ({ signedMessage: i.message, signature: new Uint8Array(64).fill(7) })); },
      },
    },
  };
  const noMessage = { ...full, name: 'Sign-only Wallet', features: { ...full.features } };
  delete noMessage.features['solana:signMessage'];
  const mainnetOnly = { ...full, name: 'Mainnet-only Wallet', chains: ['solana:mainnet'] };
  const unregister = getWallets().register(full, noMessage, mainnetOnly);
  try {
    const listed = listStandardWallets();
    assert.deepEqual(listed.map((w) => w.name), ['Fake Phantom']);

    const hub = createWalletHub({ demo: createDemoWallet({ storage: memoryStorage(), confirm: fakeConfirm() }), api: createApi({ fetch: async () => Response.json({}) }) });
    const offered = hub.wallets();
    assert.deepEqual(offered.map((w) => [w.name, w.kind]), [['Fake Phantom', 'standard'], [offered[1].name, 'demo']]);
    assert.ok(offered.every((w) => typeof w.icon === 'string' && w.icon.length > 0));

    const std = offered[0];
    assert.equal((await hub.connect(std.id)).address, acct);
    const tx = (await orderTx(acct, await threePayouts())).txB64;
    assert.equal(await hub.signTransaction(tx), tx);
    const sigB64 = await hub.signMessage('hi');
    assert.equal(b64(sigB64).length, 64);
    const st = seen.find((s) => s[0] === 'signTransaction')[1][0];
    assert.equal(st.chain, 'solana:devnet');
    assert.equal(st.account.address, acct);
    await hub.disconnect();
    assert.equal(hub.state().wallet, null);
    assert.ok(seen.some((s) => s[0] === 'disconnect'));
  } finally {
    unregister();
  }
});

test('signTransaction without the order details is refused before anything is shown (missing_context)', async () => {
  const confirm = fakeConfirm(true);
  const w = createDemoWallet({ storage: memoryStorage(), confirm });
  const { address } = await w.connect();
  const payouts = await threePayouts();
  const { txB64 } = await orderTx(address, payouts);
  const full = ORDER(payouts);
  const partial = [undefined, null, {}, { ...full, title: '' }, { ...full, title: undefined }, { ...full, payouts: undefined },
    { ...full, payouts: [] }, { ...full, amountUnits: undefined }];
  for (const ctx of partial) {
    await assert.rejects(w.signTransaction(txB64, ctx), { code: 'missing_context' }, JSON.stringify(ctx ?? null));
  }
  assert.equal(confirm.calls.length, 0, 'the sheet never opened without item and recipients');
  await w.signTransaction(txB64, full); // the same tx with the details goes to the sheet
  assert.equal(confirm.calls.length, 1);
  assert.equal(confirm.calls[0].title, full.title);
});

test('refused before asking: this wallet pays the fee (hidden priority fee) · pays token-account rent · other decimals · not tUSDC', async () => {
  const confirm = fakeConfirm(true);
  const w = createDemoWallet({ storage: memoryStorage(), confirm });
  const { address } = await w.connect();
  const payouts = await threePayouts();
  const ctx = ORDER(payouts);

  const a = await orderTx(address, payouts, { buyerPaysFee: true, extraIx: [priorityFee(1_000_000_000_000n)] });
  await assert.rejects(w.signTransaction(a.txB64, ctx), { code: 'tx_mismatch', message: /fee payer/ });
  const b = await orderTx(address, payouts, { buyerPaysRent: true });
  await assert.rejects(w.signTransaction(b.txB64, ctx), { code: 'tx_mismatch', message: /rent/ });
  const c = await orderTx(address, payouts, { decimals: 9 });
  await assert.rejects(w.signTransaction(c.txB64, ctx), { code: 'tx_mismatch', message: /decimals/ });

  const tusdc = (await generateKeyPairSigner()).address;
  const other = await orderTx(address, payouts); // some other token with the same amounts
  await assert.rejects(w.signTransaction(other.txB64, { ...ctx, mint: tusdc }), { code: 'tx_mismatch', message: /mint/ });
  assert.equal(confirm.calls.length, 0, 'never asked');

  // the planned shape (platform pays fee and rent, tUSDC, 6 decimals) with a platform-paid priority fee still signs
  const ok = await orderTx(address, payouts, { mintAddr: tusdc, extraIx: [priorityFee(5_000n)] });
  const signed = decodeTx(await w.signTransaction(ok.txB64, { ...ctx, mint: tusdc }));
  assert.ok(await verifies(address, signed.signatures[address], signed.messageBytes));
  assert.equal(confirm.calls.length, 1);
});

test('two connect() calls at once on a fresh browser make one key', async () => {
  const storage = memoryStorage();
  const written = [];
  const setItem = storage.setItem;
  storage.setItem = (k, v) => { if (k === DEMO_KEY) written.push(JSON.parse(v).address); setItem(k, v); };
  const w = createDemoWallet({ storage, confirm: fakeConfirm() });
  const [a, b] = await Promise.all([w.connect(), w.connect()]);
  assert.equal(written.length, 1, 'one key made and saved');
  assert.equal(a.address, b.address);
  assert.equal(JSON.parse(storage.getItem(DEMO_KEY)).address, a.address, 'the stored key is the one both callers got');
});

test('hub: the demo wallet checks the tUSDC mint from /api/config (read once); no order details → missing_context', async () => {
  const tusdc = (await generateKeyPairSigner()).address;
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push([init.method || 'GET', url]);
    if (url === '/api/config') return Response.json({ cluster: 'devnet', mint: tusdc, symbol: 'tUSDC', decimals: 6 });
    return Response.json({});
  };
  const confirm = fakeConfirm(true);
  const hub = createWalletHub({ demo: createDemoWallet({ storage: memoryStorage(), confirm }), api: createApi({ fetch }), standard: { list: () => [] } });
  const { address } = await hub.connect('demo');
  const payouts = await threePayouts();

  await assert.rejects(hub.signTransaction((await orderTx(address, payouts, { mintAddr: tusdc })).txB64), { code: 'missing_context' });
  const good = await orderTx(address, payouts, { mintAddr: tusdc });
  const signed = decodeTx(await hub.signTransaction(good.txB64, ORDER(payouts)));
  assert.ok(await verifies(address, signed.signatures[address], signed.messageBytes));
  const other = await orderTx(address, payouts);
  await assert.rejects(hub.signTransaction(other.txB64, ORDER(payouts)), { code: 'tx_mismatch', message: /mint/ });
  assert.equal(calls.filter(([, u]) => u === '/api/config').length, 1, 'config read once');
  assert.equal(confirm.calls.length, 1);

  // a server that is not on devnet is never signed for
  const mainnet = createWalletHub({
    demo: createDemoWallet({ storage: memoryStorage(), confirm }),
    api: createApi({ fetch: async () => Response.json({ cluster: 'mainnet-beta', mint: tusdc }) }),
    standard: { list: () => [] },
  });
  const m = await mainnet.connect('demo');
  const mtx = await orderTx(m.address, payouts, { mintAddr: tusdc });
  await assert.rejects(mainnet.signTransaction(mtx.txB64, ORDER(payouts)), { code: 'tx_mismatch', message: /devnet/ });
  assert.equal(confirm.calls.length, 1);
});

test('hub: the server cookie follows the wallet on screen (switch wallet · switch account · stale cookie · disconnect → logout)', async () => {
  let cookie = null; // the wallet the sl_sess cookie is for
  const calls = [];
  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push([init.method || 'GET', url]);
    if (url === '/api/auth/nonce') return Response.json({ message: `Sign in to Solive\n${body.wallet}\nNonce: n1` });
    if (url === '/api/auth/verify') { cookie = body.wallet; return Response.json({ wallet: body.wallet }); }
    if (url === '/api/auth/logout') { cookie = null; return Response.json({ ok: true }); }
    if (url === '/api/me') return cookie ? Response.json({ wallet: cookie }) : Response.json({ error: 'sign in', code: 'unauthorized' }, { status: 401 });
    return Response.json({});
  };
  const logouts = () => calls.filter(([, u]) => u === '/api/auth/logout').length;
  const std = await fakeStandardWallet();
  const hub = createWalletHub({
    demo: createDemoWallet({ storage: memoryStorage(), confirm: fakeConfirm() }),
    api: createApi({ fetch }),
    standard: { list: () => [std.wallet] },
    storage: memoryStorage(),
  });
  const nextState = () => new Promise((resolve) => { const off = hub.onChange((s) => { off(); resolve(s); }); });

  // 1. demo wallet signed in → switch to the extension wallet: the demo cookie is cleared before the switch is shown
  const { address: demoAddr } = await hub.connect('demo');
  await hub.login();
  assert.equal(cookie, demoAddr);
  const shown = [];
  const off = hub.onChange((s) => shown.push({ wallet: s.wallet?.address, cookie }));
  await hub.connect('std:Fake Phantom');
  off();
  assert.equal(logouts(), 1);
  assert.equal(cookie, null);
  assert.equal(hub.state().session, null);
  assert.deepEqual(shown, [{ wallet: std.account.address, cookie: null }], 'the new wallet appears only after the old cookie is gone');

  // 2. connecting the same extension wallet again keeps one account-change subscription
  await hub.connect('std:Fake Phantom');
  assert.equal(std.changeListeners.size, 1);

  // 3. signed in on the extension → the user picks another account inside the extension → logout
  await hub.login();
  assert.equal(cookie, std.account.address);
  const other = await std.mkAccount();
  const after = nextState();
  std.switchAccount(other);
  const s3 = await after;
  assert.equal(s3.wallet.address, other.address);
  assert.equal(s3.session, null);
  assert.equal(cookie, null, 'old account cookie cleared');
  assert.equal(logouts(), 2);

  // 4. a cookie that /api/me reports for another wallet is cleared by refreshSession
  cookie = 'SomeOtherWallet11111111111111111111111111111';
  const s4 = await hub.refreshSession();
  assert.equal(s4.session, null);
  assert.equal(cookie, null);
  assert.equal(logouts(), 3);

  // 5. disconnect always logs out, even when the screen had no session
  await hub.disconnect();
  assert.equal(logouts(), 4);
  assert.equal(hub.state().wallet, null);
});

test('api: a server that never answers → timeout (default limit, and a longer limit per call)', { timeout: 5000 }, async () => {
  const after = (ms, init, value) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(value()), ms);
    timer.unref?.(); // a client without a time limit must fail this test, not keep the test process alive
    init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal.reason); });
  });
  const never = (url, init) => after(1e9, init, () => Response.json({}));
  await assert.rejects(createApi({ fetch: never, timeoutMs: 30 }).get('/api/me'), { code: 'timeout' });
  const slow = (url, init) => after(80, init, () => Response.json({ status: 'paid' }));
  const api = createApi({ fetch: slow, timeoutMs: 30 });
  await assert.rejects(api.post('/api/orders/o1/submit', { txB64: 'x' }), { code: 'timeout' });
  assert.deepEqual(await api.post('/api/orders/o1/submit', { txB64: 'x' }, { timeoutMs: 2000 }), { status: 'paid' });
  const offline = createApi({ fetch: async () => { throw new TypeError('Failed to fetch'); }, timeoutMs: 30 });
  await assert.rejects(offline.get('/api/me'), { code: 'network' }, 'a failed fetch is still network, not timeout');
});

// ---- Task S1 (review r2 Minor 1·3·4) ---------------------------------------------------------------------------------

/** fetch stand-in that keeps the sl_sess cookie as "the wallet it is for" (like the Worker), and logs every call. */
function cookieServer(startCookie = null) {
  const srv = { cookie: startCookie, calls: [] };
  srv.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    srv.calls.push(`${init.method || 'GET'} ${url}`);
    if (url === '/api/auth/nonce') return Response.json({ message: `Sign in to Solive\n${body.wallet}\nNonce: n1` });
    if (url === '/api/auth/verify') { srv.cookie = body.wallet; return Response.json({ wallet: body.wallet }); }
    if (url === '/api/auth/logout') { srv.cookie = null; return Response.json({ ok: true }); }
    if (url === '/api/me' || url === '/api/collection') {
      return srv.cookie ? Response.json({ wallet: srv.cookie }) : Response.json({ error: 'sign in', code: 'login_required' }, { status: 401 });
    }
    return Response.json({});
  };
  srv.logouts = () => srv.calls.filter((c) => c === 'POST /api/auth/logout').length;
  return srv;
}
const OTHER_WALLET = 'OtherWa11et1111111111111111111111111111111';

test('hub: connect while another wallet\'s cookie is on the server (hub never knew it) → logout before the wallet is shown; a cancelled login leaves no cookie', async () => {
  const srv = cookieServer(OTHER_WALLET); // left from an earlier visit; restore() did not bring that wallet back
  const hub = createWalletHub({
    demo: createDemoWallet({ storage: memoryStorage(), confirm: fakeConfirm(false) }), // the login signature is cancelled
    api: createApi({ fetch: srv.fetch }),
    standard: { list: () => [] },
    storage: memoryStorage(),
  });
  const shown = [];
  hub.onChange((s) => shown.push({ wallet: s.wallet?.address ?? null, cookie: srv.cookie }));
  const { address } = await hub.connect('demo');
  assert.equal(srv.logouts(), 1, 'the other wallet\'s cookie is cleared');
  assert.equal(srv.cookie, null);
  assert.deepEqual(shown, [{ wallet: address, cookie: null }], 'the demo wallet appears only after the old cookie is gone');
  await assert.rejects(hub.login(), { code: 'rejected' });
  assert.equal(hub.state().session, null);
  await assert.rejects(createApi({ fetch: srv.fetch }).get('/api/collection'), { status: 401 }, 'the collection never answers for the other wallet');
});

test('hub: connect finds a cookie for the same wallet → signed in again without a signature, nothing logged out', async () => {
  const storage = memoryStorage();
  const confirm = fakeConfirm(true);
  const first = createDemoWallet({ storage, confirm });
  const { address } = await first.connect(); // the same demo key as before the reload
  const srv = cookieServer(address);
  const hub = createWalletHub({ demo: createDemoWallet({ storage, confirm }), api: createApi({ fetch: srv.fetch }), standard: { list: () => [] }, storage: memoryStorage() });
  await hub.connect('demo');
  assert.equal(hub.state().session, address);
  assert.equal(srv.logouts(), 0);
  assert.equal(confirm.calls.length, 0, 'no login signature asked');
});

test('hub: restore() that ends with no wallet on screen clears another wallet\'s cookie (demo key gone · extension refuses · extension never registers)', async () => {
  // 1. last wallet = demo, but its key was deleted from this browser
  {
    const srv = cookieServer(OTHER_WALLET);
    const storage = memoryStorage();
    storage.setItem('solive.wallet', 'demo');
    const hub = createWalletHub({ demo: createDemoWallet({ storage: memoryStorage(), confirm: fakeConfirm() }), api: createApi({ fetch: srv.fetch }), standard: { list: () => [] }, storage });
    const s = await hub.restore();
    assert.equal(s.wallet, null);
    assert.equal(srv.cookie, null, 'demo key gone → cookie cleared');
    assert.equal(srv.logouts(), 1);
  }
  // 2. last wallet = an extension that refuses the silent reconnect (locked)
  {
    const srv = cookieServer(OTHER_WALLET);
    const std = await fakeStandardWallet('Locked Wallet');
    std.wallet.features['standard:connect'].connect = async () => { throw new Error('wallet locked'); };
    const storage = memoryStorage();
    storage.setItem('solive.wallet', 'std:Locked Wallet');
    const hub = createWalletHub({ demo: createDemoWallet({ storage: memoryStorage(), confirm: fakeConfirm() }), api: createApi({ fetch: srv.fetch }), standard: { list: () => [std.wallet] }, storage });
    const s = await hub.restore();
    assert.equal(s.wallet, null);
    assert.equal(srv.cookie, null, 'silent reconnect refused → cookie cleared');
  }
  // 3. last wallet = an extension that never registers: after the wait, nothing is shown → cookie cleared
  {
    const srv = cookieServer(OTHER_WALLET);
    const storage = memoryStorage();
    storage.setItem('solive.wallet', 'std:Gone Wallet');
    const hub = createWalletHub({
      demo: createDemoWallet({ storage: memoryStorage(), confirm: fakeConfirm() }),
      api: createApi({ fetch: srv.fetch }),
      standard: { list: () => [], onChange: () => () => {} },
      storage,
      restoreWaitMs: 20,
    });
    await hub.restore();
    assert.equal(srv.cookie, OTHER_WALLET, 'still waiting for the extension: the cookie may be its own');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(srv.cookie, null, 'no wallet after the wait → cookie cleared');
  }
  // 4. nothing remembered: no lookup at all (a first visit asks nothing)
  {
    const srv = cookieServer(null);
    const hub = createWalletHub({ demo: createDemoWallet({ storage: memoryStorage(), confirm: fakeConfirm() }), api: createApi({ fetch: srv.fetch }), standard: { list: () => [] }, storage: memoryStorage() });
    await hub.restore();
    assert.deepEqual(srv.calls, []);
  }
});

test('Standard wallet that never answers → wallet_timeout (connect · signMessage · signTransaction · disconnect), so the wallet button is never stuck', { timeout: 5000 }, async () => {
  const std = await fakeStandardWallet('Frozen Wallet');
  const hub = createWalletHub({
    demo: createDemoWallet({ storage: memoryStorage(), confirm: fakeConfirm() }),
    api: createApi({ fetch: async () => Response.json({}) }),
    standard: { list: () => [std.wallet] },
    storage: memoryStorage(),
    walletTimeoutMs: 40,
  });
  const never = () => new Promise(() => {});
  const realConnect = std.wallet.features['standard:connect'].connect;
  std.wallet.features['standard:connect'].connect = never; // popup closed without an answer
  await assert.rejects(hub.connect('std:Frozen Wallet'), { code: 'wallet_timeout' });
  assert.equal(hub.state().wallet, null);

  std.wallet.features['standard:connect'].connect = realConnect;
  await hub.connect('std:Frozen Wallet');
  std.wallet.features['solana:signMessage'].signMessage = never;
  std.wallet.features['solana:signTransaction'].signTransaction = never;
  await assert.rejects(hub.signMessage('hi'), { code: 'wallet_timeout' });
  await assert.rejects(hub.login(), { code: 'wallet_timeout' });
  const tx = (await orderTx(std.account.address, await threePayouts())).txB64;
  await assert.rejects(hub.signTransaction(tx), { code: 'wallet_timeout' });
  std.wallet.features['standard:disconnect'].disconnect = never;
  await hub.disconnect(); // does not hang on the extension
  assert.equal(hub.state().wallet, null);
});

test('api: a reply cut off while its body is read → network error with the status (never a null "success")', async () => {
  const cut = async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('{"status":"pa')); c.error(new TypeError('terminated')); },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(createApi({ fetch: cut }).get('/api/orders/o1'), { code: 'network', status: 200 });
  // an empty body is still fine (204-style replies)
  assert.equal(await createApi({ fetch: async () => new Response(null, { status: 200 }) }).post('/api/auth/logout'), null);
});
