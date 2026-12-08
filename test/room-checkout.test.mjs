// Task 9 — the room's payment state machine (src/web/room/checkout.js createCheckout) with a fake API and wallet.
// No DOM: the controller is plain JS. What it must never do is pay twice or sign after the user said stop.
//   I1  cancel while the wallet / the order is still on its way → no signing window, a late order is cancelled
//   I2  409 open_order that was already sent (submitted) → only looked up (R22), never signed again
//   R21 409 open_order still `created` → its own tx and payouts are signed, no second order
//   R22 submit timeout / 202 submitted → GET polling only, one submit
//   I3  test USDC failures are said (failed · used today · site cap), success orders again
//   M1  slow / 401 / 404 / cancelled elsewhere do not poll for ever; "close" on a slow card
//   M2  over_limit has no "pay again"
//   R18 pause → no polling, resume → carries on
//   F2  a failed order says why by its code (final review): platform low on SOL = Solive's side, no "pay again";
//       refused for the buyer's test USDC → the faucet guidance; "pay again" only when nothing can have moved
//   FU  test USDC used up from this network today (429 faucet_used reason visitor) has its own line; after the faucet,
//       a retry order refused at submit for the balance says "not enough", not "still on its way"
import test from 'node:test';
import assert from 'node:assert/strict';

import { ApiError } from '../src/web/api.js';
import { LANGS, STRINGS as SHARED } from '../src/shared/i18n.js';
import { checkoutActions, checkoutStatus, createCheckout } from '../src/web/room/checkout.js';

const SIG = '2R7NqY4bWkq3fV9mXo8tPzS1cH5dJ6eKuLrA7wBgCxDyEz3FhGiJjKkLmMnNpPqQrRsStTuUvVwWxXyYzZ12345';
const EXPLORER = `https://explorer.solana.com/tx/${SIG}?cluster=devnet`;
const PRODUCT = {
  id: 'solumi_winter_voice',
  priceUnits: 10_000_000,
  splits: [{ role: 'original', name: 'A', bps: 7000 }, { role: 'voice', name: 'B', bps: 2500 }, { role: 'platform', name: 'Solive', bps: 500 }],
};
const PAYOUTS = [
  { role: 'original', name: 'A', wallet: 'W1', units: 7_000_000 },
  { role: 'voice', name: 'B', wallet: 'W2', units: 2_500_000 },
  { role: 'platform', name: 'Solive', wallet: 'W3', units: 500_000 },
];
const FAST = { pollMs: 4, pollMax: 4, fundsRetryMs: 4 };

// the Worker's orderView shapes (src/worker/orders.js)
const view = (id, status, extra = {}) => ({
  order: { id, status, productId: PRODUCT.id, amountUnits: 10_000_000, ...extra }, orderId: id, amountUnits: 10_000_000,
  expiresAt: Date.now() + 75_000, title: 'Winter Voice Pack', payouts: PAYOUTS,
});
const created = (id = 'ord_1', tx = 'TX1') => ({ ...view(id, 'created'), txB64: tx });
const paidView = (id) => view(id, 'paid', { signature: SIG, explorer: EXPLORER });
const openOrder = (body) => new ApiError('open_order', 'an order for this is already open', { status: 409, data: { error: 'open', code: 'open_order', ...body } });
const apiErr = (code, status) => new ApiError(code, code, { status, data: { error: code, code } });

function fakeApi(handler) {
  const calls = [];
  const call = async (method, path, body) => {
    calls.push({ method, path, body });
    return handler(method, path, body, calls);
  };
  return {
    calls,
    count: (method, path) => calls.filter((c) => c.method === method && (path instanceof RegExp ? path.test(c.path) : c.path === path)).length,
    post: (path, body) => call('POST', path, body),
    get: (path) => call('GET', path),
  };
}

function fakeWallet({ sign } = {}) {
  const w = {
    signed: [],
    ensureCalls: 0,
    session: { wallet: { address: 'BUYER' }, session: 'BUYER' },
    async ensureSession() { w.ensureCalls += 1; return w.session; },
    async signTransaction(tx, ctx) {
      w.signed.push({ tx, ctx });
      return sign ? sign(tx, ctx) : `signed:${tx}`;
    },
    async refreshSession() { return null; },
  };
  return w;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

async function until(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('condition not reached in time');
    await new Promise((r) => setTimeout(r, 2));
  }
}

const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));

function phasesOf(co) {
  const seen = [co.state.phase];
  co.subscribe(() => { if (seen.at(-1) !== co.state.phase) seen.push(co.state.phase); });
  return seen;
}

const ids = (s) => checkoutActions(s).map((a) => a.id);

test('happy path: one order, signed once with the server context (title on screen), submitted once → paid', async () => {
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') return created();
    if (m === 'POST' && p === '/api/orders/ord_1/submit') return { status: 'paid', signature: SIG, explorer: EXPLORER };
    throw new Error(`unexpected ${m} ${p}`);
  });
  const wallet = fakeWallet();
  const co = createCheckout({ product: PRODUCT, title: '冬のボイスパック', api, wallet, timing: FAST });
  let paid = 0;
  co.setHooks({ onPaid: () => { paid += 1; } });
  const seen = phasesOf(co);
  co.title = 'ソルミ 冬のボイスパック'; // the page sets the name in the language on screen (language switch)
  await co.confirm();
  assert.deepEqual(seen, ['review', 'connecting', 'ordering', 'signing', 'checking', 'paid']);
  assert.equal(wallet.signed.length, 1);
  assert.deepEqual(wallet.signed[0], { tx: 'TX1', ctx: { title: 'ソルミ 冬のボイスパック', amountUnits: 10_000_000, payouts: PAYOUTS } });
  assert.equal(api.count('POST', '/api/orders/ord_1/submit'), 1);
  assert.equal(paid, 1);
  assert.equal(co.state.order.explorer, EXPLORER);
  assert.deepEqual(ids(co.state), ['collection']);
  assert.equal(co.active, false);
});

test('I1: cancel while the order is being made → the wallet is never asked to sign, the late order is cancelled', async () => {
  const post = deferred();
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') return post.promise;
    if (m === 'POST' && p === '/api/orders/ord_1/cancel') return view('ord_1', 'cancelled');
    throw new Error(`unexpected ${m} ${p}`);
  });
  const wallet = fakeWallet();
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
  const run = co.confirm();
  await until(() => co.state.phase === 'ordering');
  assert.deepEqual(checkoutActions(co.state)[0], { id: 'cancel', disabled: false }, 'cancel is offered while ordering');
  co.cancel();
  assert.equal(co.state.phase, 'cancelled');
  post.resolve(created()); // the server made the order after all
  await run;
  await settle();
  assert.equal(wallet.signed.length, 0, 'no signing window after cancel');
  assert.equal(co.state.phase, 'cancelled', 'the card stays cancelled');
  assert.equal(api.count('POST', '/api/orders/ord_1/cancel'), 1, 'the order made after the cancel is cancelled on the server');
  assert.equal(co.active, false);
  // a cancelled card does nothing any more
  await co.confirm();
  await co.payAgain();
  await co.getFunds();
  assert.equal(api.count('POST', '/api/orders'), 1);
  assert.equal(co.state.phase, 'cancelled');
});

test('I1: cancel while the wallet is still being asked → no order at all', async () => {
  const session = deferred();
  const api = fakeApi((m, p) => { throw new Error(`unexpected ${m} ${p}`); });
  const wallet = fakeWallet();
  wallet.ensureSession = () => session.promise;
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
  const run = co.confirm();
  assert.equal(co.state.phase, 'connecting');
  co.cancel();
  session.resolve(wallet.session);
  await run;
  assert.equal(api.calls.length, 0);
  assert.equal(wallet.signed.length, 0);
  assert.equal(co.state.phase, 'cancelled');
});

test('I1: cancel while ordering again after test USDC → no signing window', async () => {
  let orders = 0;
  const second = deferred();
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') {
      orders += 1;
      if (orders === 1) throw apiErr('insufficient', 409);
      return second.promise;
    }
    if (m === 'POST' && p === '/api/faucet') return { status: 'confirmed', signature: SIG, explorer: EXPLORER };
    if (m === 'POST' && p === '/api/orders/ord_1/cancel') return view('ord_1', 'cancelled');
    throw new Error(`unexpected ${m} ${p}`);
  });
  const wallet = fakeWallet();
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
  await co.confirm();
  assert.equal(co.state.phase, 'funds');
  const run = co.getFunds();
  await until(() => co.state.phase === 'ordering');
  co.cancel();
  second.resolve(created());
  await run;
  await settle();
  assert.equal(wallet.signed.length, 0);
  assert.equal(co.state.phase, 'cancelled');
  assert.equal(api.count('POST', '/api/orders/ord_1/cancel'), 1);
});

test('I2: 409 open_order already sent (submitted, e.g. after a reload) → never signed again, only looked up → paid', async () => {
  let gets = 0;
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') throw openOrder(view('ord_7', 'submitted')); // no txB64 once sent
    if (m === 'GET' && p === '/api/orders/ord_7') { gets += 1; return gets < 3 ? view('ord_7', 'submitted') : paidView('ord_7'); }
    throw new Error(`unexpected ${m} ${p}`);
  });
  const wallet = fakeWallet();
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
  let paid = 0;
  co.setHooks({ onPaid: () => { paid += 1; } });
  await co.confirm();
  assert.equal(co.state.phase, 'checking', '"Checking on chain…", not an error');
  assert.equal(co.state.errorCode, null);
  assert.ok(!ids(co.state).includes('payAgain'), 'no "pay again" while it is on its way');
  await until(() => co.state.phase === 'paid');
  assert.equal(wallet.signed.length, 0, 'the wallet was not asked again');
  assert.equal(api.count('POST', /\/submit$/), 0, 'nothing submitted again');
  assert.equal(paid, 1);
  assert.equal(co.state.order.explorer, EXPLORER);
});

test('R21: 409 open_order still created → that order\'s own tx and payouts are signed (no second order)', async () => {
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') throw openOrder(created('ord_2', 'TX2'));
    if (m === 'POST' && p === '/api/orders/ord_2/submit') return { status: 'paid', signature: SIG, explorer: EXPLORER };
    throw new Error(`unexpected ${m} ${p}`);
  });
  const wallet = fakeWallet();
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
  await co.confirm();
  assert.equal(co.state.phase, 'paid');
  assert.equal(wallet.signed[0].tx, 'TX2');
  assert.deepEqual(wallet.signed[0].ctx.payouts, PAYOUTS);
});

test('a different open order never reuses the tx of an older one (its own tx is fetched)', async () => {
  let posts = 0;
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') {
      posts += 1;
      if (posts === 1) return created('ord_1', 'TX1');
      const { txB64, ...noTx } = created('ord_9', 'TX9'); // an open order whose 409 body has no tx
      throw openOrder(noTx);
    }
    if (m === 'GET' && p === '/api/orders/ord_9') return created('ord_9', 'TX9');
    if (m === 'POST' && p === '/api/orders/ord_9/submit') return { status: 'paid', signature: SIG };
    throw new Error(`unexpected ${m} ${p}`);
  });
  let first = true;
  const wallet = fakeWallet({ sign: (tx) => { if (first) { first = false; throw Object.assign(new Error('no'), { code: 'rejected' }); } return `signed:${tx}`; } });
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
  await co.confirm();
  assert.equal(co.state.phase, 'review');
  assert.deepEqual(checkoutStatus(co.state), { key: 'checkout.rejected' });
  await co.confirm();
  assert.equal(co.state.phase, 'paid');
  assert.deepEqual(wallet.signed.map((x) => x.tx), ['TX1', 'TX9']);
  assert.equal(api.count('POST', '/api/orders/ord_9/submit'), 1);
});

test('signature rejected → review; confirm again continues the same open order (R21), submitted once', async () => {
  let posts = 0;
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') { posts += 1; if (posts === 1) return created('ord_3', 'TX3'); throw openOrder(created('ord_3', 'TX3')); }
    if (m === 'POST' && p === '/api/orders/ord_3/submit') return { status: 'paid', signature: SIG };
    throw new Error(`unexpected ${m} ${p}`);
  });
  let n = 0;
  const wallet = fakeWallet({ sign: (tx) => { n += 1; if (n === 1) throw Object.assign(new Error('no'), { code: 'rejected' }); return `signed:${tx}`; } });
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
  await co.confirm();
  assert.equal(co.state.phase, 'review');
  assert.equal(co.state.note, 'rejected');
  await co.confirm();
  assert.equal(co.state.phase, 'paid');
  assert.deepEqual(wallet.signed.map((x) => x.tx), ['TX3', 'TX3']);
  assert.equal(api.count('POST', '/api/orders/ord_3/submit'), 1);
});

for (const [label, submitReply] of [
  ['submit timed out (no reply in 60 s)', () => { throw new ApiError('timeout', 'no reply'); }],
  ['submit answered 202 submitted', () => ({ status: 'submitted', signature: SIG })],
  ['submit hit a network error', () => { throw new ApiError('network', 'offline'); }],
]) {
  test(`R22: ${label} → GET polling only, one submit, then paid`, async () => {
    let gets = 0;
    const api = fakeApi((m, p) => {
      if (m === 'POST' && p === '/api/orders') return created();
      if (m === 'POST' && p === '/api/orders/ord_1/submit') return submitReply();
      if (m === 'GET' && p === '/api/orders/ord_1') { gets += 1; return gets < 3 ? view('ord_1', 'submitted') : paidView('ord_1'); }
      throw new Error(`unexpected ${m} ${p}`);
    });
    const wallet = fakeWallet();
    const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
    await co.confirm();
    assert.equal(co.state.phase, 'checking');
    assert.deepEqual(ids(co.state), [], 'no button that could pay again while checking');
    await until(() => co.state.phase === 'paid');
    assert.equal(api.count('POST', '/api/orders/ord_1/submit'), 1);
    assert.equal(wallet.signed.length, 1);
    assert.ok(gets >= 3);
  });
}

test('I3: test USDC failures are said (not the "not enough" line again); used today and site cap are told apart', async () => {
  const cases = [
    { err: apiErr('faucet_failed', 502), note: 'faucet_failed', key: 'checkout.faucetFailed', canRetry: true },
    { err: new ApiError('network', 'offline'), note: 'faucet_failed', key: 'checkout.faucetFailed', canRetry: true },
    { err: new ApiError('timeout', 'slow'), note: 'faucet_failed', key: 'checkout.faucetFailed', canRetry: true },
    { err: apiErr('faucet_site_cap', 429), note: 'faucet_site_cap', key: 'checkout.faucetSiteCap', canRetry: false },
    { err: apiErr('faucet_used', 429), note: 'faucet_used', key: 'checkout.faucetUsed', canRetry: false },
  ];
  for (const c of cases) {
    const api = fakeApi((m, p) => {
      if (m === 'POST' && p === '/api/orders') throw apiErr('insufficient', 409);
      if (m === 'POST' && p === '/api/faucet') throw c.err;
      throw new Error(`unexpected ${m} ${p}`);
    });
    const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet: fakeWallet(), timing: FAST });
    await co.confirm();
    assert.equal(co.state.phase, 'funds');
    assert.deepEqual(checkoutStatus(co.state), { error: 'insufficient', warn: true });
    await co.getFunds();
    assert.equal(co.state.phase, 'funds', c.err.code);
    assert.equal(co.state.note, c.note, c.err.code);
    assert.deepEqual(checkoutStatus(co.state), { key: c.key, warn: true }, c.err.code);
    const faucet = checkoutActions(co.state).find((a) => a.id === 'faucet');
    assert.equal(!faucet.disabled, c.canRetry, `${c.err.code}: faucet button ${c.canRetry ? 'enabled' : 'disabled'}`);
  }
});

test('I3: test USDC received → orders again and signs; still not in the balance → "confirm again", not the faucet again', async () => {
  // received and visible
  let posts = 0;
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') { posts += 1; if (posts === 1) throw apiErr('insufficient', 409); return created(); }
    if (m === 'POST' && p === '/api/faucet') return { status: 'confirmed', signature: SIG, explorer: EXPLORER, amountUnits: 20_000_000 };
    if (m === 'POST' && p === '/api/orders/ord_1/submit') return { status: 'paid', signature: SIG };
    throw new Error(`unexpected ${m} ${p}`);
  });
  const wallet = fakeWallet();
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
  await co.confirm();
  await co.getFunds();
  assert.equal(co.state.phase, 'paid');
  assert.equal(co.state.faucetExplorer, EXPLORER);
  assert.equal(wallet.signed.length, 1);

  // received, balance check still behind
  const api2 = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') throw apiErr('insufficient', 409);
    if (m === 'POST' && p === '/api/faucet') return { status: 'pending', signature: SIG, explorer: EXPLORER };
    throw new Error(`unexpected ${m} ${p}`);
  });
  const co2 = createCheckout({ product: PRODUCT, title: 'Voice', api: api2, wallet: fakeWallet(), timing: FAST });
  await co2.confirm();
  await co2.getFunds();
  assert.equal(co2.state.phase, 'funds');
  assert.equal(api2.count('POST', '/api/orders'), 3, 'ordered again twice after the faucet');
  assert.deepEqual(checkoutStatus(co2.state), { key: 'checkout.faucetWait', warn: true });
  assert.deepEqual(ids(co2.state), ['cancel', 'confirm']);
});

test('FU 2: faucet_used says why — reason visitor → "this network used today\'s claims"; reason wallet or none → the wallet line', async () => {
  // the Worker's 429 faucet_used body: {error, code, nextAt, reason: 'wallet' | 'visitor'} (src/worker/faucet.js);
  // api.js hands the whole body over as err.data
  const used = (reason) => new ApiError('faucet_used', 'already', {
    status: 429, data: { error: 'already', code: 'faucet_used', nextAt: Date.now() + 3_600_000, ...(reason ? { reason } : {}) },
  });
  const cases = [
    { err: used('visitor'), note: 'faucet_used_here', key: 'checkout.faucetUsedHere' },
    { err: used('wallet'), note: 'faucet_used', key: 'checkout.faucetUsed' },
    { err: used(null), note: 'faucet_used', key: 'checkout.faucetUsed' }, // an older Worker: no reason
    { err: new ApiError('faucet_used', 'x', { status: 429, data: null }), note: 'faucet_used', key: 'checkout.faucetUsed' },
    { err: new ApiError('http_429', 'x', { status: 429, data: { reason: 'visitor' } }), note: 'faucet_used_here', key: 'checkout.faucetUsedHere' },
  ];
  for (const c of cases) {
    const what = `${c.err.code} ${c.err.data?.reason ?? '-'}`;
    const api = fakeApi((m, p) => {
      if (m === 'POST' && p === '/api/orders') throw apiErr('insufficient', 409);
      if (m === 'POST' && p === '/api/faucet') throw c.err;
      throw new Error(`unexpected ${m} ${p}`);
    });
    const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet: fakeWallet(), timing: FAST });
    await co.confirm();
    await co.getFunds();
    assert.equal(co.state.phase, 'funds', what);
    assert.equal(co.state.note, c.note, what);
    assert.deepEqual(checkoutStatus(co.state), { key: c.key, warn: true }, what);
    // no more today either way: the faucet button is off, cancel stays
    assert.deepEqual(checkoutActions(co.state).map((a) => [a.id, !!a.disabled]), [['cancel', false], ['faucet', true]], what);
    assert.equal(api.count('POST', '/api/faucet'), 1, what);
  }
  const { STRINGS } = await import('../src/web/pages/room.js');
  for (const l of LANGS) {
    assert.ok(STRINGS[l]['checkout.faucetUsedHere'], `${l} checkout.faucetUsedHere`);
    assert.notEqual(STRINGS[l]['checkout.faucetUsedHere'], STRINGS[l]['checkout.faucetUsed'], l);
  }
  assert.match(STRINGS.en['checkout.faucetUsedHere'], /network/i);
  assert.match(STRINGS.ko['checkout.faucetUsedHere'], /네트워크/);
  assert.match(STRINGS.ja['checkout.faucetUsedHere'], /ネットワーク/);
});

test('M1: slow after pollMax, "check again" looks once more (never pays again); "close" stops asking', async () => {
  let paidNow = false;
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') return created();
    if (m === 'POST' && p === '/api/orders/ord_1/submit') return { status: 'submitted', signature: SIG };
    if (m === 'GET' && p === '/api/orders/ord_1') return paidNow ? paidView('ord_1') : view('ord_1', 'submitted');
    throw new Error(`unexpected ${m} ${p}`);
  });
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet: fakeWallet(), timing: FAST });
  await co.confirm();
  await until(() => co.state.phase === 'slow');
  assert.equal(api.count('GET', '/api/orders/ord_1'), FAST.pollMax);
  assert.deepEqual(checkoutStatus(co.state), { key: 'checkout.slow' });
  assert.deepEqual(ids(co.state), ['close', 'checkAgain']);
  paidNow = true;
  await co.checkNow();
  await until(() => co.state.phase === 'paid');
  assert.equal(api.count('POST', '/api/orders/ord_1/submit'), 1);

  // close a slow card: no more lookups
  const api2 = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') return created();
    if (m === 'POST' && p === '/api/orders/ord_1/submit') return { status: 'submitted', signature: SIG };
    if (m === 'GET') return view('ord_1', 'submitted');
    throw new Error(`unexpected ${m} ${p}`);
  });
  const co2 = createCheckout({ product: PRODUCT, title: 'Voice', api: api2, wallet: fakeWallet(), timing: FAST });
  await co2.confirm();
  await until(() => co2.state.phase === 'slow');
  co2.dismiss();
  assert.equal(co2.state.phase, 'closed');
  assert.equal(co2.active, false);
  const before = api2.calls.length;
  await settle();
  assert.equal(api2.calls.length, before);
  assert.equal(api2.count('POST', /\/cancel$/), 0, 'a sent order is not "cancelled"');
});

test('M1: signed out (401) or another wallet (404) while checking → stop asking at once and say why; cancelled elsewhere → pay again', async () => {
  for (const [err, note, key] of [[apiErr('login_required', 401), 'login', 'checkout.slowLogin'], [apiErr('no_order', 404), 'other_wallet', 'checkout.slowOtherWallet']]) {
    let fixed = false;
    const api = fakeApi((m, p) => {
      if (m === 'POST' && p === '/api/orders') return created();
      if (m === 'POST' && p === '/api/orders/ord_1/submit') return { status: 'submitted', signature: SIG };
      if (m === 'GET' && p === '/api/orders/ord_1') { if (!fixed) throw err; return paidView('ord_1'); }
      throw new Error(`unexpected ${m} ${p}`);
    });
    const wallet = fakeWallet();
    const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
    await co.confirm();
    await until(() => co.state.phase === 'slow');
    assert.equal(api.count('GET', '/api/orders/ord_1'), 1, `${note}: no polling for ever`);
    assert.equal(co.state.note, note);
    assert.deepEqual(checkoutStatus(co.state), { key, warn: true });
    fixed = true;
    const ensureBefore = wallet.ensureCalls;
    await co.checkNow();
    assert.equal(wallet.ensureCalls, ensureBefore + 1, `${note}: "check again" signs in first`);
    await until(() => co.state.phase === 'paid');
    assert.equal(api.count('POST', '/api/orders/ord_1/submit'), 1);
  }

  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') return created();
    if (m === 'POST' && p === '/api/orders/ord_1/submit') return { status: 'cancelled', code: 'cancelled' }; // another tab cancelled first
    throw new Error(`unexpected ${m} ${p}`);
  });
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet: fakeWallet(), timing: FAST });
  await co.confirm();
  assert.equal(co.state.phase, 'error');
  assert.equal(co.state.errorCode, 'order_cancelled');
  assert.deepEqual(ids(co.state), ['dismiss', 'payAgain']);
  assert.equal(api.count('GET', /^\/api\/orders\/ord_1$/), 0, 'not polled');
});

test('M2: over the daily limit → said, no "pay again"; expired → "pay again" makes a new order', async () => {
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') throw new ApiError('over_limit', 'over', { status: 409, data: { code: 'over_limit', limitUnits: 20_000_000 } });
    throw new Error(`unexpected ${m} ${p}`);
  });
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet: fakeWallet(), timing: FAST });
  await co.confirm();
  assert.equal(co.state.phase, 'error');
  assert.deepEqual(checkoutStatus(co.state), { error: 'over_limit', warn: true });
  assert.deepEqual(ids(co.state), ['dismiss']);

  let posts = 0;
  const api2 = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') { posts += 1; return posts === 1 ? created('ord_1', 'TX1') : created('ord_2', 'TX2'); }
    if (m === 'POST' && p === '/api/orders/ord_1/submit') return { status: 'expired', code: 'expired' };
    if (m === 'POST' && p === '/api/orders/ord_2/submit') return { status: 'paid', signature: SIG };
    throw new Error(`unexpected ${m} ${p}`);
  });
  const wallet = fakeWallet();
  const co2 = createCheckout({ product: PRODUCT, title: 'Voice', api: api2, wallet, timing: FAST });
  await co2.confirm();
  assert.equal(co2.state.phase, 'expired');
  assert.deepEqual(ids(co2.state), ['dismiss', 'payAgain']);
  await co2.payAgain();
  assert.equal(co2.state.phase, 'paid');
  assert.deepEqual(wallet.signed.map((x) => x.tx), ['TX1', 'TX2']);
});

test('F2: refused because the platform wallet is low on SOL → said as Solive’s side, no "pay again" (submit and poll)', async () => {
  for (const path of ['submit', 'poll']) {
    const api = fakeApi((m, p) => {
      if (m === 'POST' && p === '/api/orders') return created();
      if (m === 'POST' && p === '/api/orders/ord_1/submit') {
        return path === 'submit' ? { status: 'failed', code: 'platform_low_sol' } : { status: 'submitted', signature: SIG };
      }
      if (m === 'GET' && p === '/api/orders/ord_1') return view('ord_1', 'failed', { code: 'platform_low_sol' });
      throw new Error(`unexpected ${m} ${p}`);
    });
    const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet: fakeWallet(), timing: FAST });
    await co.confirm();
    await until(() => co.state.phase === 'failed');
    assert.equal(co.state.errorCode, 'platform_low_sol', path);
    assert.deepEqual(checkoutStatus(co.state), { error: 'platform_low_sol', warn: true }, `${path}: its own line, not "could not confirm"`);
    assert.deepEqual(ids(co.state), ['dismiss'], `${path}: paying again would fail the same way`);
    for (const l of LANGS) assert.ok(SHARED[l]['error.platform_low_sol'], `${l} error.platform_low_sol`);
    co.dismiss();
    assert.equal(co.state.phase, 'dismissed');
    assert.equal(api.count('POST', /\/cancel$/), 0, `${path}: a failed order is not cancelled`);
    assert.equal(api.count('POST', '/api/orders/ord_1/submit'), 1);
  }
});

test('F2: refused at submit for the buyer’s own test USDC → the faucet guidance, then a new order (submit and poll)', async () => {
  for (const path of ['submit', 'poll']) {
    let posts = 0;
    const api = fakeApi((m, p) => {
      if (m === 'POST' && p === '/api/orders') { posts += 1; return posts === 1 ? created('ord_1', 'TX1') : created('ord_2', 'TX2'); }
      if (m === 'POST' && p === '/api/orders/ord_1/submit') {
        return path === 'submit' ? { status: 'failed', code: 'insufficient' } : { status: 'submitted', signature: SIG };
      }
      if (m === 'GET' && p === '/api/orders/ord_1') return view('ord_1', 'failed', { code: 'insufficient' });
      if (m === 'POST' && p === '/api/faucet') return { status: 'confirmed', signature: SIG, explorer: EXPLORER };
      if (m === 'POST' && p === '/api/orders/ord_2/submit') return { status: 'paid', signature: SIG };
      throw new Error(`unexpected ${m} ${p}`);
    });
    const wallet = fakeWallet();
    const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
    let needFunds = 0;
    co.setHooks({ onNeedFunds: () => { needFunds += 1; } });
    await co.confirm();
    await until(() => co.state.phase !== 'checking');
    assert.equal(co.state.phase, 'funds', `${path}: "not enough test USDC", not "could not confirm"`);
    assert.deepEqual(checkoutStatus(co.state), { error: 'insufficient', warn: true }, path);
    assert.deepEqual(ids(co.state), ['cancel', 'faucet'], `${path}: the next step is the faucet`);
    assert.equal(needFunds, 1, path);
    await co.getFunds();
    assert.equal(co.state.phase, 'paid', path);
    assert.deepEqual(wallet.signed.map((x) => x.tx), ['TX1', 'TX2'], `${path}: the refused order is never signed again`);
    assert.equal(api.count('POST', '/api/orders/ord_1/submit'), 1, path);
    assert.equal(api.count('POST', /\/cancel$/), 0, path);
  }
});

test('F2: test USDC received, then refused at submit for the balance → faucet guidance, no second signing window by itself', async () => {
  let posts = 0;
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') { posts += 1; if (posts === 1) throw apiErr('insufficient', 409); return created(`ord_${posts}`, `TX${posts}`); }
    if (m === 'POST' && p === '/api/faucet') return { status: 'confirmed', signature: SIG, explorer: EXPLORER };
    if (m === 'POST' && /^\/api\/orders\/ord_\d+\/submit$/.test(p)) return { status: 'failed', code: 'insufficient' };
    throw new Error(`unexpected ${m} ${p}`);
  });
  const wallet = fakeWallet();
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
  await co.confirm();
  assert.equal(co.state.phase, 'funds');
  await co.getFunds(); // faucet → ord_2 → signed → refused for the balance (spent elsewhere in between)
  assert.equal(co.state.phase, 'funds');
  assert.equal(wallet.signed.length, 1, 'the wallet is not asked again without a press');
  assert.equal(api.count('POST', '/api/orders'), 2);
  assert.deepEqual(checkoutStatus(co.state), { error: 'insufficient', warn: true }, 'not "the test USDC is still on its way"');
  assert.deepEqual(ids(co.state), ['cancel', 'faucet']);
  assert.equal(co.state.busy, false);
});

test('FU 6: after the faucet, the retry order (2.5 s later) refused at submit for the balance → the "not enough" line, not "still on its way"', async () => {
  // g2 review r1 Minor 1 (scratch g2-r1 edge.test.mjs EDGE_A): the first re-order after the faucet is 409 insufficient,
  // the retry order is made and signed, then refused at submit for the balance. Nothing is on its way any more.
  let posts = 0;
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') { posts += 1; if (posts <= 2) throw apiErr('insufficient', 409); return created(`ord_${posts}`, `TX${posts}`); }
    if (m === 'POST' && p === '/api/faucet') return { status: 'confirmed', signature: SIG, explorer: EXPLORER };
    if (m === 'POST' && /^\/api\/orders\/ord_\d+\/submit$/.test(p)) return { status: 'failed', code: 'insufficient' };
    throw new Error(`unexpected ${m} ${p}`);
  });
  const wallet = fakeWallet();
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet, timing: FAST });
  await co.confirm();
  await co.getFunds();
  assert.equal(api.count('POST', '/api/orders'), 3, 'insufficient · insufficient (2.5 s retry) · then made');
  assert.equal(wallet.signed.length, 1, 'signed once; no second window by itself');
  assert.equal(co.state.phase, 'funds');
  assert.equal(co.state.errorCode, 'insufficient');
  assert.notEqual(co.state.note, 'faucet_wait');
  assert.deepEqual(checkoutStatus(co.state), { error: 'insufficient', warn: true }, 'not checkout.faucetWait');
  assert.deepEqual(ids(co.state), ['cancel', 'faucet']);
  assert.equal(co.state.busy, false);
});

test('F2: a failed order says why by its code; "pay again" only when nothing can have moved', () => {
  const cases = [
    // never sent (the bytes or a signature are not what we built): nothing moved
    ['message_changed', { key: 'checkout.changed', warn: true }, true],
    ['platform_signature_invalid', { key: 'checkout.changed', warn: true }, true],
    ['buyer_signature_missing', { error: 'buyer_signature_invalid', warn: true }, true],
    ['buyer_signature_invalid', { error: 'buyer_signature_invalid', warn: true }, true],
    // refused in simulation or rolled back on chain: nothing moved
    ['preflight_failed', { error: 'tx_error', warn: true }, true],
    ['tx_error', { error: 'tx_error', warn: true }, true],
    ['tx_failed', { error: 'tx_error', warn: true }, true],
    // Solive's side: the same answer again
    ['platform_low_sol', { error: 'platform_low_sol', warn: true }, false],
    // confirmed on chain but not matched to the order (verify.js), or a code this card does not know: money may have moved
    ['amount_mismatch', { error: 'failed', warn: true }, false],
    ['memo_mismatch', { error: 'failed', warn: true }, false],
    ['failed', { error: 'failed', warn: true }, false],
    ['something_new', { error: 'failed', warn: true }, false],
  ];
  for (const [code, line, again] of cases) {
    const s = { phase: 'failed', errorCode: code, note: null, funded: false, busy: false };
    assert.deepEqual(checkoutStatus(s), line, code);
    assert.deepEqual(ids(s), again ? ['dismiss', 'payAgain'] : ['dismiss'], code);
    if (line.error) for (const l of LANGS) assert.ok(SHARED[l][`error.${line.error}`], `${l} error.${line.error}`);
  }
  // the generic line is only used where "pay again" is not offered: it must not ask to pay again
  for (const l of LANGS) assert.notEqual(SHARED[l]['error.failed'], undefined);
  assert.match(SHARED.en['error.failed'], /on chain/i, 'says why there is no "pay again"');
  // every code with no "pay again" has its own sentence (never "something went wrong, try again" next to a lone Close)
  for (const phase of ['error', 'failed']) {
    for (const code of ['over_limit', 'no_product', 'platform_wallet', 'platform_low_sol']) {
      const s = { phase, errorCode: code, note: null, funded: false, busy: false };
      assert.deepEqual(ids(s), ['dismiss'], `${phase} ${code}`);
    }
  }
  for (const code of ['over_limit', 'no_product', 'platform_wallet', 'platform_low_sol']) {
    for (const l of LANGS) assert.ok(SHARED[l][`error.${code}`], `${l} error.${code}`);
  }
});

test('F2 · F3: the card shows these lines in ko · en · ja through the room’s own table (real ui.errorText), with the right buttons', async () => {
  const ui = await import('../src/web/ui.js');
  const { STRINGS: ROOM } = await import('../src/web/pages/room.js');
  const { renderCheckoutCard } = await import('../src/web/room/checkout.js');
  // just enough of ui.el for Node: plain objects with children, class, text and onclick
  const node = (tag, props = {}, ...kids) => ({
    tag, className: props.class || '', text: props.text ?? '', attrs: { ...props.attrs },
    children: kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false),
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
    replaceChildren(...c) { this.children = c.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false); },
  });
  const find = (n, pred, out = []) => {
    if (typeof n === 'string') return out;
    if (pred(n)) out.push(n);
    for (const c of n.children) find(c, pred, out);
    return out;
  };
  const textOf = (n) => (typeof n === 'string' ? n : `${n.text || ''}${n.children.map(textOf).join('')}`);
  const fakeUi = { ...ui, el: node, fmt: (u) => String(u), fmtAmount: (u) => String(u), shortAddr: (a) => a };
  const tt = ui.makeT(ROOM);
  const cases = [
    { phase: 'failed', errorCode: 'platform_low_sol', key: 'error.platform_low_sol', buttons: ['common.close'] },
    { phase: 'failed', errorCode: 'preflight_failed', key: 'error.tx_error', buttons: ['common.close', 'checkout.payAgain'] },
    { phase: 'failed', errorCode: 'buyer_signature_missing', key: 'error.buyer_signature_invalid', buttons: ['common.close', 'checkout.payAgain'] },
    { phase: 'failed', errorCode: 'amount_mismatch', key: 'error.failed', buttons: ['common.close'] },
    { phase: 'error', errorCode: 'wallet_timeout', key: 'error.wallet_timeout', buttons: ['common.close', 'checkout.payAgain'] },
    { phase: 'error', errorCode: 'wallet_error', key: 'error.wallet_error', buttons: ['common.close', 'checkout.payAgain'] },
  ];
  try {
    for (const lang of LANGS) {
      ui.setLang(lang);
      for (const c of cases) {
        const co = { product: { ...PRODUCT, image: '' }, title: 'Voice', state: { ...c, note: null, busy: false, funded: false, payouts: [], order: null }, subscribe: () => () => {} };
        const card = renderCheckoutCard(co, { ui: fakeUi, tt, me: null, onCollection: () => {} });
        const status = find(card.el, (n) => n.className.startsWith('checkout__status'));
        assert.equal(status.length, 1, `${lang} ${c.errorCode}: one status line`);
        assert.equal(textOf(status[0]), SHARED[lang][c.key], `${lang} ${c.errorCode}: ${c.key}`);
        assert.equal(status[0].attrs.role, 'alert', `${lang} ${c.errorCode}: said as a warning`);
        const labels = find(card.el, (n) => n.tag === 'button').map((b) => b.text);
        assert.deepEqual(labels, c.buttons.map((k) => (k.startsWith('common.') ? ui.t(k) : tt(k))), `${lang} ${c.errorCode}: buttons`);
        card.dispose();
      }
    }
  } finally {
    ui.setLang('en');
  }
});

test('FU 2: the funds card draws the network line (visitor) and the wallet line in ko · en · ja, faucet button off', async () => {
  const ui = await import('../src/web/ui.js');
  const { STRINGS: ROOM } = await import('../src/web/pages/room.js');
  const { renderCheckoutCard } = await import('../src/web/room/checkout.js');
  const node = (tag, props = {}, ...kids) => ({
    tag, className: props.class || '', text: props.text ?? '', attrs: { ...props.attrs }, disabled: !!props.disabled,
    children: kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false),
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
    replaceChildren(...c) { this.children = c.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false); },
  });
  const find = (n, pred, out = []) => {
    if (typeof n === 'string') return out;
    if (pred(n)) out.push(n);
    for (const c of n.children) find(c, pred, out);
    return out;
  };
  const textOf = (n) => (typeof n === 'string' ? n : `${n.text || ''}${n.children.map(textOf).join('')}`);
  const fakeUi = { ...ui, el: node, fmt: (u) => String(u), fmtAmount: (u) => String(u), shortAddr: (a) => a };
  const tt = ui.makeT(ROOM);
  try {
    for (const lang of LANGS) {
      ui.setLang(lang);
      for (const [note, key] of [['faucet_used_here', 'checkout.faucetUsedHere'], ['faucet_used', 'checkout.faucetUsed']]) {
        const co = { product: { ...PRODUCT, image: '' }, title: 'Voice', state: { phase: 'funds', note, errorCode: null, busy: false, funded: false, payouts: [], order: null }, subscribe: () => () => {} };
        const card = renderCheckoutCard(co, { ui: fakeUi, tt, me: null, onCollection: () => {} });
        const status = find(card.el, (n) => n.className.startsWith('checkout__status'));
        assert.equal(status.length, 1, `${lang} ${note}`);
        assert.equal(textOf(status[0]), ROOM[lang][key], `${lang} ${note}`);
        assert.equal(status[0].attrs.role, 'alert', `${lang} ${note}: said as a warning`);
        const faucet = find(card.el, (n) => n.tag === 'button' && n.className.includes('checkout__faucet'));
        assert.equal(faucet.length, 1, `${lang} ${note}: the faucet button is there`);
        assert.equal(faucet[0].disabled, true, `${lang} ${note}: and off (no more today)`);
        card.dispose();
      }
    }
  } finally {
    ui.setLang('en');
  }
});

test('R18: pause stops the status polling (page unmounted), resume carries on in the same controller', async () => {
  let gets = 0;
  const api = fakeApi((m, p) => {
    if (m === 'POST' && p === '/api/orders') return created();
    if (m === 'POST' && p === '/api/orders/ord_1/submit') return { status: 'submitted', signature: SIG };
    if (m === 'GET' && p === '/api/orders/ord_1') { gets += 1; return gets < 2 ? view('ord_1', 'submitted') : paidView('ord_1'); }
    throw new Error(`unexpected ${m} ${p}`);
  });
  const co = createCheckout({ product: PRODUCT, title: 'Voice', api, wallet: fakeWallet(), timing: FAST });
  let paid = 0;
  await co.confirm();
  co.pause();
  co.setHooks(null);
  await settle(40);
  assert.equal(gets, 0, 'no lookups while unmounted');
  assert.equal(co.state.phase, 'checking');
  co.setHooks({ onPaid: () => { paid += 1; } }); // the next mount wires itself
  co.resume();
  await until(() => co.state.phase === 'paid');
  assert.equal(paid, 1, 'the new page hears about paid');
  assert.equal(api.count('POST', '/api/orders/ord_1/submit'), 1);
});

test('every status line and button is a string the room has in ko · en · ja (or a shared error)', async () => {
  const { STRINGS } = await import('../src/web/pages/room.js');
  const phases = ['review', 'connecting', 'ordering', 'funds', 'faucet', 'signing', 'checking', 'slow', 'paid', 'failed', 'expired', 'owned', 'error'];
  const notes = [null, 'rejected', 'login', 'faucet_used', 'faucet_used_here', 'faucet_site_cap', 'faucet_failed', 'faucet_wait', 'other_wallet'];
  // codes that reach the card. error: the controller's own (order_cancelled, bad_response), the order request's and the
  // wallet's (F3); failed: the order's own failure code (orders.js · solana/pay.js acceptSignedTx · solana/verify.js, F2)
  const errorCodes = [null, 'over_limit', 'no_product', 'platform_wallet', 'order_cancelled', 'rpc_unavailable', 'bad_response',
    'network', 'timeout', 'wallet_timeout', 'wallet_error', 'tx_mismatch', 'missing_context', 'not_connected', 'wallet_unavailable'];
  const failCodes = ['platform_low_sol', 'insufficient', 'preflight_failed', 'tx_error', 'tx_failed', 'message_changed',
    'platform_signature_invalid', 'buyer_signature_missing', 'buyer_signature_invalid', 'amount_mismatch', 'failed'];
  for (const phase of phases) {
    for (const note of notes) {
      for (const errorCode of phase === 'failed' ? [...errorCodes, ...failCodes] : errorCodes) {
        for (const funded of [false, true]) {
          const st = checkoutStatus({ phase, note, errorCode, funded, busy: false });
          if (st?.key) for (const l of ['ko', 'en', 'ja']) assert.ok(STRINGS[l][st.key], `${l} ${st.key}`);
          if (st?.error && st.error !== 'unknown') {
            const k = `error.${st.error}`;
            for (const l of ['ko', 'en', 'ja']) assert.ok(STRINGS[l][k] || SHARED[l][k], `${l} text for ${k}`);
          }
          for (const a of checkoutActions({ phase, note, errorCode, funded, busy: false })) {
            assert.ok(['cancel', 'confirm', 'faucet', 'checkAgain', 'close', 'dismiss', 'payAgain', 'collection'].includes(a.id));
          }
        }
      }
    }
  }
  assert.deepEqual(checkoutStatus({ phase: 'failed', errorCode: 'platform_signature_invalid' }), { key: 'checkout.changed', warn: true });
  for (const k of ['checkout.faucetFailed', 'checkout.faucetSiteCap', 'checkout.faucetUsedHere', 'checkout.slowLogin', 'checkout.slowOtherWallet', 'checkout.closed', 'checkout.recipient', 'error.order_cancelled']) {
    for (const l of ['ko', 'en', 'ja']) assert.ok(STRINGS[l][k], `${l} ${k}`);
  }
});
