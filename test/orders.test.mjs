// Task 4: orders. create → buyer signs → submit → paid, and every way it can go sideways (Review Focus 1–3,
// R9 stale order, R20 timeout ≠ not sent, R21 signing context on open orders). Fake rpc, fake clock, makeD1.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS, TokenInstruction, identifyTokenInstruction, parseTransferCheckedInstruction,
} from '@solana-program/token';
import { MEMO_V2, ataOf, buy, call, decodeWire, login, preflightError, signAsBuyer, setupWorld } from './helpers/worker-env.mjs';

const count = (w, sql, ...p) => w.db.sqlite.prepare(sql).get(...p).n;
const orderRow = (w, id) => w.db.sqlite.prepare('SELECT * FROM orders WHERE id = ?').get(id);

function transfersOf(txB64) {
  const { message } = decodeWire(txB64);
  return message.instructions
    .filter((ix) => ix.programAddress === TOKEN_PROGRAM_ADDRESS && identifyTokenInstruction(ix) === TokenInstruction.TransferChecked)
    .map((ix) => parseTransferCheckedInstruction(ix))
    .map((p) => ({ destination: p.accounts.destination.address, units: Number(p.data.amount) }));
}

async function create(w, cookie, body) {
  const res = await call(w, 'POST', '/api/orders', body, { cookie });
  return { res, body: await res.json() };
}

test('create → submit (buyer signed) → paid: 1 collection row, payouts 7.00 / 2.50 / 0.50, receipt, explorer link', async () => {
  const w = await setupWorld();
  const { created, result, submit } = await buy(w, w.buyer, 'solumi_winter_voice');

  assert.equal(created.order.status, 'created');
  assert.equal(created.order.amountUnits, 10_000_000);
  assert.equal(created.order.expiresAt, w.clock.t + 75_000);
  assert.match(created.order.id, /^[A-Za-z0-9_-]{1,64}$/);
  assert.deepEqual(created.payouts.map((p) => [p.role, p.units]), [['original', 7_000_000], ['voice', 2_500_000], ['platform', 500_000]]);
  assert.deepEqual(created.payouts.map((p) => p.wallet), [w.original.address, w.voice, w.platform.address]);
  assert.deepEqual(created.payouts.map((p) => p.name), ['Demo Original Artist', 'Demo Voice Creator', 'Solive']);
  assert.equal(created.title, 'Solumi Winter Voice Pack');
  assert.equal(created.amountUnits, 10_000_000);

  // the transaction pays exactly those rows, memo solive:<orderId> on SPL Memo v2
  const transfers = transfersOf(created.txB64);
  assert.deepEqual(transfers.map((t) => t.units), [7_000_000, 2_500_000, 500_000]);
  assert.equal(transfers[0].destination, await ataOf(w.original.address, w.mint));
  const { message } = decodeWire(created.txB64);
  const memo = message.instructions.find((ix) => ix.programAddress === MEMO_V2);
  assert.equal(new TextDecoder().decode(memo.data), `solive:${created.order.id}`);

  assert.equal(submit.status, 200);
  assert.equal(result.status, 'paid');
  assert.match(result.signature, /^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
  assert.equal(result.explorer, `https://explorer.solana.com/tx/${result.signature}?cluster=devnet`);
  assert.equal(w.rpc.state.calls.sendTransaction, 1);

  const row = orderRow(w, created.order.id);
  assert.equal(row.status, 'paid');
  assert.equal(row.signature, result.signature);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM collections WHERE wallet = ? AND product_id = ?', w.buyer.address, 'solumi_winter_voice'), 1);
  const payouts = w.db.sqlite.prepare('SELECT creator_id, role, wallet, ata, amount_units FROM payouts WHERE order_id = ? ORDER BY amount_units DESC').all(created.order.id);
  assert.deepEqual(payouts.map((p) => [p.creator_id, p.role, p.amount_units]), [
    ['cr_original', 'original', 7_000_000], ['cr_voice', 'voice', 2_500_000], ['cr_platform', 'platform', 500_000],
  ]);
  assert.equal(payouts[2].ata, await ataOf(w.platform.address, w.mint));
  const receipt = w.db.sqlite.prepare('SELECT * FROM payment_receipts WHERE order_id = ?').get(created.order.id);
  assert.equal(receipt.signature, result.signature);
  assert.equal(receipt.slot, 530000000);
  assert.equal(JSON.parse(receipt.verified_json).ok, true);
  assert.equal((await call(w, 'GET', `/api/orders/${created.order.id}`)).status, 401); // no cookie
});

test('paid order: GET /api/orders/:id → paid + explorer; /api/me spentTodayUnits counts it', async () => {
  const w = await setupWorld();
  const { cookie, created, result } = await buy(w, w.buyer, 'solumi_winter_voice');
  const got = await (await call(w, 'GET', `/api/orders/${created.order.id}`, undefined, { cookie })).json();
  assert.equal(got.order.status, 'paid');
  assert.equal(got.order.signature, result.signature);
  assert.equal(got.order.explorer, result.explorer);
  assert.equal(got.txB64, undefined); // nothing to sign any more
  const me = await (await call(w, 'GET', '/api/me', undefined, { cookie })).json();
  assert.equal(me.spentTodayUnits, 10_000_000);
  // another wallet cannot read it
  const otherCookie = await login(w, w.other);
  assert.equal((await call(w, 'GET', `/api/orders/${created.order.id}`, undefined, { cookie: otherCookie })).status, 404);
});

test('duplicate create returns same open order (409 open_order with the order, tx and signing context — R21)', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const first = await create(w, cookie, { productId: 'solumi_wallpaper' });
  assert.equal(first.res.status, 201);
  const second = await create(w, cookie, { productId: 'solumi_wallpaper' });
  assert.equal(second.res.status, 409);
  assert.equal(second.body.code, 'open_order');
  assert.equal(second.body.order.id, first.body.order.id);
  assert.equal(second.body.txB64, first.body.txB64);
  assert.equal(second.body.orderId, first.body.order.id);
  assert.equal(second.body.amountUnits, 3_000_000);
  assert.equal(second.body.title, first.body.title);
  assert.equal(second.body.expiresAt, first.body.order.expiresAt);
  assert.deepEqual(second.body.payouts, first.body.payouts);
  assert.equal(count(w, "SELECT COUNT(*) AS n FROM orders WHERE wallet = ? AND status = 'created'", w.buyer.address), 1);

  // GET of a created order carries the same context, so a second tab can sign it
  const got = await (await call(w, 'GET', `/api/orders/${first.body.order.id}`, undefined, { cookie })).json();
  assert.equal(got.order.status, 'created');
  assert.equal(got.txB64, first.body.txB64);
  assert.deepEqual(got.payouts, first.body.payouts);
  assert.equal(got.title, first.body.title);
  assert.equal(got.amountUnits, 3_000_000);
  assert.equal(got.expiresAt, first.body.order.expiresAt);
});

test('resubmit same tx is idempotent (second is paid too, same signature, sendTransaction called once)', async () => {
  const w = await setupWorld();
  const { cookie, created, signed, result } = await buy(w, w.buyer, 'solumi_collection');
  assert.equal(result.status, 'paid');
  const again = await call(w, 'POST', `/api/orders/${created.order.id}/submit`, { txB64: signed }, { cookie });
  assert.equal(again.status, 200);
  const body = await again.json();
  assert.equal(body.status, 'paid');
  assert.equal(body.signature, result.signature);
  assert.equal(body.explorer, result.explorer);
  assert.equal(w.rpc.state.calls.sendTransaction, 1);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM collections'), 1);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM payouts'), 3);
});

test('submit after expiry → expired (nothing sent), new order allowed', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const first = await create(w, cookie, { productId: 'solumi_winter_voice' });
  const signed = await signAsBuyer(first.body.txB64, w.buyer);
  w.clock.t += 75_001; // wallet window left open past 75 s
  const res = await call(w, 'POST', `/api/orders/${first.body.order.id}/submit`, { txB64: signed }, { cookie });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'expired', code: 'expired' });
  assert.equal(w.rpc.state.calls.sendTransaction, 0);
  assert.equal(orderRow(w, first.body.order.id).status, 'expired');

  const again = await create(w, cookie, { productId: 'solumi_winter_voice' });
  assert.equal(again.res.status, 201);
  assert.notEqual(again.body.order.id, first.body.order.id);
});

test('blockhash expired before 75 s (preflight BlockhashNotFound, no copy on chain) → expired, new order allowed', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const first = await create(w, cookie, { productId: 'solumi_winter_voice' });
  w.rpc.state.sendMode = 'blockhash_not_found';
  const res = await call(w, 'POST', `/api/orders/${first.body.order.id}/submit`, { txB64: await signAsBuyer(first.body.txB64, w.buyer) }, { cookie });
  assert.deepEqual(await res.json(), { status: 'expired', code: 'expired' });
  assert.equal(orderRow(w, first.body.order.id).status, 'expired');
  assert.equal((await create(w, cookie, { productId: 'solumi_winter_voice' })).res.status, 201);
});

test('stale created order expires on next create (R9: the one-open-order index never answers 500)', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const first = await create(w, cookie, { productId: 'solumi_collection' });
  w.clock.t += 80_000; // wallet window closed, never submitted
  const second = await create(w, cookie, { productId: 'solumi_collection' });
  assert.equal(second.res.status, 201);
  assert.equal(orderRow(w, first.body.order.id).status, 'expired');
  assert.equal(orderRow(w, second.body.order.id).status, 'created');
});

test('insufficient balance → 409 insufficient with the faucet hint, before any transaction is built', async () => {
  const w = await setupWorld({ buyerUnits: 2_000_000n });
  const cookie = await login(w, w.buyer);
  const { res, body } = await create(w, cookie, { productId: 'solumi_wallpaper' });
  assert.equal(res.status, 409);
  assert.equal(body.code, 'insufficient');
  assert.equal(body.balanceUnits, 2_000_000);
  assert.equal(body.amountUnits, 3_000_000);
  assert.equal(body.faucet, '/api/faucet');
  assert.equal(w.rpc.state.calls.getLatestBlockhash, 0);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM orders'), 0);

  // never received any tUSDC (no token account) → also insufficient
  const w2 = await setupWorld({ buyerUnits: null });
  const c2 = await login(w2, w2.buyer);
  const r2 = await create(w2, c2, { productId: 'solumi_wallpaper' });
  assert.equal(r2.res.status, 409);
  assert.equal(r2.body.code, 'insufficient');
  assert.equal(r2.body.balanceUnits, 0);
});

test('owned → 409 owned', async () => {
  const w = await setupWorld();
  const { cookie, result } = await buy(w, w.buyer, 'solumi_wallpaper');
  assert.equal(result.status, 'paid');
  const { res, body } = await create(w, cookie, { productId: 'solumi_wallpaper' });
  assert.equal(res.status, 409);
  assert.equal(body.code, 'owned');
});

test('over_limit: limit 5 tUSDC, 10 tUSDC product → 409 with limitKind "server" (not enforced on-chain)', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  assert.equal((await call(w, 'PUT', '/api/me/limit', { dailyLimitUnits: 5_000_000 }, { cookie })).status, 200);
  const { res, body } = await create(w, cookie, { productId: 'solumi_winter_voice' });
  assert.equal(res.status, 409);
  assert.equal(body.code, 'over_limit');
  assert.equal(body.limitKind, 'server');
  assert.equal(body.limitUnits, 5_000_000);
  assert.equal(body.spentTodayUnits, 0);
  assert.equal(body.amountUnits, 10_000_000);
  assert.match(body.error, /not enforced on-chain/);
  // 3 tUSDC still fits; then 3 + 3 > 5
  assert.equal((await create(w, cookie, { productId: 'solumi_wallpaper' })).res.status, 201);
  const more = await create(w, cookie, { productId: 'solumi_collection' });
  assert.equal(more.body.code, 'over_limit');
  assert.equal(more.body.spentTodayUnits, 3_000_000); // the open order counts
});

test('client-sent amount ignored: amountUnits:1 in the body → order and transfers use the D1 price', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const { res, body } = await create(w, cookie, { productId: 'solumi_winter_voice', amountUnits: 1, payouts: [{ wallet: w.buyer.address, units: 1 }] });
  assert.equal(res.status, 201);
  assert.equal(body.order.amountUnits, 10_000_000);
  assert.equal(transfersOf(body.txB64).reduce((s, t) => s + t.units, 0), 10_000_000);
  assert.equal(orderRow(w, body.order.id).amount_units, 10_000_000);
});

test('verify fails (chain shows another memo) → failed, no collection, no payouts', async () => {
  const w = await setupWorld();
  w.rpc.state.tamper = (tx) => {
    for (const ix of tx.transaction.message.instructions) if (ix.programId === MEMO_V2) ix.parsed = 'solive:someone-else';
    return tx;
  };
  const { created, result, cookie } = await buy(w, w.buyer, 'solumi_winter_voice');
  assert.deepEqual(result, { status: 'failed', code: 'memo_mismatch' });
  assert.equal(orderRow(w, created.order.id).status, 'failed');
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM collections'), 0);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM payouts'), 0);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM payment_receipts'), 0);
  // the open-order slot is free again
  assert.equal((await create(w, cookie, { productId: 'solumi_winter_voice' })).res.status, 201);
});

test('a transaction the server did not build, or without the buyer signature → failed with the reason, nothing sent', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const a = await create(w, cookie, { productId: 'solumi_winter_voice' });
  const unsigned = await call(w, 'POST', `/api/orders/${a.body.order.id}/submit`, { txB64: a.body.txB64 }, { cookie });
  assert.deepEqual(await unsigned.json(), { status: 'failed', code: 'buyer_signature_missing' });

  const b = await create(w, cookie, { productId: 'solumi_winter_voice' });
  const other = await create(w, cookie, { productId: 'solumi_wallpaper' });
  const wrongTx = await call(w, 'POST', `/api/orders/${b.body.order.id}/submit`, { txB64: await signAsBuyer(other.body.txB64, w.buyer) }, { cookie });
  assert.deepEqual(await wrongTx.json(), { status: 'failed', code: 'message_changed' });
  assert.equal(w.rpc.state.calls.sendTransaction, 0);

  const missing = await call(w, 'POST', `/api/orders/${other.body.order.id}/submit`, {}, { cookie });
  assert.equal(missing.status, 400);
  assert.equal(orderRow(w, other.body.order.id).status, 'created');
});

test('no product / inactive product → 404 no_product; not signed in → 401', async () => {
  const w = await setupWorld();
  assert.equal((await call(w, 'POST', '/api/orders', { productId: 'solumi_wallpaper' })).status, 401);
  const cookie = await login(w, w.buyer);
  const none = await create(w, cookie, { productId: 'nope' });
  assert.equal(none.res.status, 404);
  assert.equal(none.body.code, 'no_product');
  w.db.sqlite.exec("UPDATE products SET active = 0 WHERE id = 'solumi_wallpaper'");
  assert.equal((await create(w, cookie, { productId: 'solumi_wallpaper' })).body.code, 'no_product');
});

test('cancel a created order → cancelled, then a new order is allowed; a paid order cannot be cancelled', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const a = await create(w, cookie, { productId: 'solumi_collection' });
  const res = await call(w, 'POST', `/api/orders/${a.body.order.id}/cancel`, undefined, { cookie });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).order.status, 'cancelled');
  const b = await create(w, cookie, { productId: 'solumi_collection' });
  assert.equal(b.res.status, 201);
  const signed = await signAsBuyer(a.body.txB64, w.buyer);
  assert.equal((await (await call(w, 'POST', `/api/orders/${a.body.order.id}/submit`, { txB64: signed }, { cookie })).json()).status, 'cancelled');

  const paid = await buy(w, w.buyer, 'solumi_wallpaper', { cookie });
  const c = await call(w, 'POST', `/api/orders/${paid.created.order.id}/cancel`, undefined, { cookie });
  assert.equal(c.status, 409);
  assert.equal((await c.json()).code, 'not_cancellable');
});

test('submit timeout ≠ not sent (R20): stays submitted, not resent; GET finds it on chain → paid', async () => {
  const w = await setupWorld();
  w.rpc.state.sendMode = 'pending';
  const { cookie, created, signed, submit, result } = await buy(w, w.buyer, 'solumi_winter_voice');
  assert.equal(submit.status, 202);
  assert.equal(result.status, 'submitted');
  assert.equal(orderRow(w, created.order.id).status, 'submitted');

  // the second tab / a retry does not send again
  const retry = await call(w, 'POST', `/api/orders/${created.order.id}/submit`, { txB64: signed }, { cookie });
  assert.equal((await retry.json()).status, 'submitted');
  assert.equal(w.rpc.state.calls.sendTransaction, 1);
  // nor can the same product be ordered again meanwhile
  assert.equal((await create(w, cookie, { productId: 'solumi_winter_voice' })).body.code, 'open_order');

  w.rpc.land(result.signature);
  const got = await (await call(w, 'GET', `/api/orders/${created.order.id}`, undefined, { cookie })).json();
  assert.equal(got.order.status, 'paid');
  assert.equal(got.order.signature, result.signature);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM collections'), 1);
  assert.equal(w.rpc.state.calls.sendTransaction, 1);
});

test('submitted, no status and block height past lastValidBlockHeight → expired (only then)', async () => {
  const w = await setupWorld();
  w.rpc.state.sendMode = 'pending';
  const { cookie, created } = await buy(w, w.buyer, 'solumi_winter_voice');
  w.clock.t += 120_000;
  // still inside the blockhash life: stays submitted even though 75 s passed
  let got = await (await call(w, 'GET', `/api/orders/${created.order.id}`, undefined, { cookie })).json();
  assert.equal(got.order.status, 'submitted');
  w.rpc.state.blockHeight = w.rpc.state.lastValidBlockHeight + 1n;
  got = await (await call(w, 'GET', `/api/orders/${created.order.id}`, undefined, { cookie })).json();
  assert.equal(got.order.status, 'expired');
  assert.equal(orderRow(w, created.order.id).last_valid_block_height, 1000);
  assert.equal((await create(w, cookie, { productId: 'solumi_winter_voice' })).res.status, 201);
});

test('two tabs at once: parallel creates → one order (201) and the same order back (409 open_order)', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const [a, b] = await Promise.all([
    create(w, cookie, { productId: 'solumi_wallpaper' }),
    create(w, cookie, { productId: 'solumi_wallpaper' }),
  ]);
  assert.deepEqual([a.res.status, b.res.status].sort(), [201, 409]);
  const made = a.res.status === 201 ? a.body : b.body;
  const again = a.res.status === 201 ? b.body : a.body;
  assert.equal(again.code, 'open_order');
  assert.equal(again.order.id, made.order.id);
  assert.equal(again.txB64, made.txB64);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM orders'), 1);
  // both requests built a transaction: the second really lost the one-open-order index race (UNIQUE path, M5)
  assert.equal(w.rpc.state.calls.getLatestBlockhash, 2);
});

test('double click on confirm: parallel submits of the same signed tx → sent once, one paid result', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const { body } = await create(w, cookie, { productId: 'solumi_collection' });
  const signed = await signAsBuyer(body.txB64, w.buyer);
  const path = `/api/orders/${body.order.id}/submit`;
  const results = await Promise.all([call(w, 'POST', path, { txB64: signed }, { cookie }), call(w, 'POST', path, { txB64: signed }, { cookie })]);
  const bodies = await Promise.all(results.map((r) => r.json()));
  assert.equal(w.rpc.state.calls.sendTransaction, 1);
  for (const b of bodies) assert.ok(['paid', 'submitted'].includes(b.status), JSON.stringify(b));
  assert.ok(bodies.some((b) => b.status === 'paid'));
  const after = await (await call(w, 'POST', path, { txB64: signed }, { cookie })).json();
  assert.equal(after.status, 'paid');
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM collections'), 1);
  assert.equal(w.rpc.state.calls.sendTransaction, 1);
});

// ---- Task S1 (Task 4 review M2 · M4) ----------------------------------------------------------------------------------

/** The node refuses every send in simulation with this transaction error (kit's own -32002 conversion). */
function refuseSends(w, err) {
  w.rpc.sendTransaction = () => ({
    send: async () => {
      w.rpc.state.calls.sendTransaction += 1;
      throw preflightError(err);
    },
  });
}

test('preflight custom error 1 → insufficient only in a transferChecked; in a payee token-account create or for the fee → platform_low_sol; elsewhere preflight_failed (M2)', async () => {
  const cases = [];
  for (const where of ['transfer', 'create', 'memo', 'fee']) {
    const w = await setupWorld();
    w.rpc.state.missingAtas.add(await ataOf(w.voice, w.mint)); // the voice creator's token account is made in this tx
    const cookie = await login(w, w.buyer);
    const { body } = await create(w, cookie, { productId: 'solumi_winter_voice' });
    const ixs = decodeWire(body.txB64).message.instructions;
    const at = {
      create: ixs.findIndex((ix) => ix.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS),
      transfer: ixs.findIndex((ix) => ix.programAddress === TOKEN_PROGRAM_ADDRESS && identifyTokenInstruction(ix) === TokenInstruction.TransferChecked),
      memo: ixs.findIndex((ix) => ix.programAddress === MEMO_V2),
    };
    assert.ok(at.create >= 0 && at.transfer > at.create && at.memo > at.transfer, JSON.stringify(at));
    refuseSends(w, where === 'fee' ? 'InsufficientFundsForFee' : { InstructionError: [at[where], { Custom: 1 }] });
    const res = await call(w, 'POST', `/api/orders/${body.order.id}/submit`, { txB64: await signAsBuyer(body.txB64, w.buyer) }, { cookie });
    const out = await res.json();
    cases.push([where, out.status, out.code, orderRow(w, body.order.id).error]);
    assert.equal(w.rpc.state.calls.sendTransaction, 1);
  }
  assert.deepEqual(cases, [
    ['transfer', 'failed', 'insufficient', 'insufficient'], // the buyer's tUSDC moved since the order was made
    ['create', 'failed', 'platform_low_sol', 'platform_low_sol'], // System "negative lamports" under the ATA create: platform SOL
    ['memo', 'failed', 'preflight_failed', 'preflight_failed'],
    ['fee', 'failed', 'platform_low_sol', 'platform_low_sol'],
  ]);
});

/** Wrap getSignatureStatuses to record each call's signatures and config. */
function recordStatusLookups(w) {
  const seen = [];
  const real = w.rpc.getSignatureStatuses.bind(w.rpc);
  w.rpc.getSignatureStatuses = (sigs, config) => { seen.push({ sigs: [...sigs], config }); return real(sigs, config); };
  return seen;
}

test('late submit (> 75 s) whose transaction is already on chain (a wallet sent it itself) → one history lookup → paid, never expired (M4)', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.buyer);
  const { body } = await create(w, cookie, { productId: 'solumi_winter_voice' });
  const signed = await signAsBuyer(body.txB64, w.buyer);
  w.rpc.state.landed.set(orderRow(w, body.order.id).signature, signed); // broadcast by the wallet, not by us
  w.clock.t += 75_001;
  const seen = recordStatusLookups(w);
  const res = await call(w, 'POST', `/api/orders/${body.order.id}/submit`, { txB64: signed }, { cookie });
  const out = await res.json();
  assert.equal(out.status, 'paid', JSON.stringify(out));
  assert.equal(out.signature, orderRow(w, body.order.id).signature);
  assert.equal(w.rpc.state.calls.sendTransaction, 0, 'nothing sent by the server');
  assert.deepEqual(seen, [{ sigs: [out.signature], config: { searchTransactionHistory: true } }], 'looked up once, history included');
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM collections'), 1);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM payouts'), 3);
  // and buying it again is refused: it is owned
  assert.equal((await create(w, cookie, { productId: 'solumi_winter_voice' })).body.code, 'owned');
});

test('a late created order found on chain is settled by GET and by the next create too, not expired (M4)', async () => {
  // GET /api/orders/:id
  {
    const w = await setupWorld();
    const cookie = await login(w, w.buyer);
    const { body } = await create(w, cookie, { productId: 'solumi_wallpaper' });
    w.rpc.state.landed.set(orderRow(w, body.order.id).signature, await signAsBuyer(body.txB64, w.buyer));
    w.clock.t += 80_000;
    const got = await (await call(w, 'GET', `/api/orders/${body.order.id}`, undefined, { cookie })).json();
    assert.equal(got.order.status, 'paid');
  }
  // POST /api/orders (the user presses buy again after the wallet window: the first one landed → owned, no second order)
  {
    const w = await setupWorld();
    const cookie = await login(w, w.buyer);
    const { body } = await create(w, cookie, { productId: 'solumi_wallpaper' });
    w.rpc.state.landed.set(orderRow(w, body.order.id).signature, await signAsBuyer(body.txB64, w.buyer));
    w.clock.t += 80_000;
    const again = await create(w, cookie, { productId: 'solumi_wallpaper' });
    assert.equal(again.res.status, 409);
    assert.equal(again.body.code, 'owned');
    assert.equal(orderRow(w, body.order.id).status, 'paid');
    assert.equal(count(w, 'SELECT COUNT(*) AS n FROM orders'), 1, 'no second order: no second payment');
  }
});
