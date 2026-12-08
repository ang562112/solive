// Orders: the server prices, splits and builds the payment; the buyer's wallet only signs it.
//   POST /api/orders {productId}            → 201 {order, orderId, txB64, amountUnits, expiresAt, title, payouts}
//        errors 404 no_product · 409 owned · 409 insufficient · 409 over_limit · 409 open_order (+ the open order and tx)
//        made-to-order goods (personal.js, Task F1): {productId, personal: {name, occasion, lang}} — required for them,
//        400 for any other product (personal_required · name_invalid · personal_invalid · personal_not_allowed); they
//        can be bought again (no 409 owned), the view and the paid submit reply carry the server's `personal`, paid
//        starts the making (afterPaid); a new one past the day's cap → 429 name_voice_daily_limit (R47, before paying)
//   POST /api/orders/:id/submit {txB64}     → 200 {status:'paid', signature, explorer} | 200 {status:'failed'|'expired'|'cancelled', code}
//                                             | 202 {status:'submitted', signature}   (not confirmed yet: poll GET, never pay again)
//   GET  /api/orders/:id                    → the order (+ txB64 and signing context while it is `created`, R21)
//   POST /api/orders/:id/cancel             → cancelled (only from `created`)
// States: created → submitted → paid | failed ; created → expired | cancelled ; submitted → expired (R20, see reconcile).
// Money safety:
//   - amount and payout rows come from D1 (price, revenue_splits), never from the request.
//   - one open order per wallet + product (D1 index orders_one_open); a timed-out `created` one is expired first (R9).
//   - created → submitted is one atomic UPDATE, so a double click or two tabs send the transaction once.
//   - a send that timed out is not "not sent" (R20): the order stays `submitted` until the chain says paid / failed,
//     or the block height has passed the transaction's lastValidBlockHeight with no trace of it (then expired).
//   - an order expires at whichever comes first: expires_at (created + 75 s) or the blockhash's lastValidBlockHeight.
//   - a `created` order past its 75 s is looked up on chain once (signature, history included) before it is expired —
//     by a late submit, GET, or the next create — so bytes a wallet broadcast by itself become paid, not "pay again" (S1).
//   - preflight "not enough": `insufficient` (buyer's tUSDC) only when the refused instruction is a transferChecked;
//     a payee token-account create or the fee failing for SOL is `platform_low_sol` (the platform pays those, S1).
// Logs: the kind of a failure only (logsafe.js errorKind), never its message — an RPC error can carry the RPC URL, and
// the deployed one holds the Helius key (R36).
import {
  SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE,
  decompileTransactionMessage,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from '@solana/kit';
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  TokenInstruction,
  identifyTokenInstruction,
  parseTransferCheckedInstruction,
} from '@solana-program/token';
import { validateSplits } from '../shared/catalog.js';
import { splitUnits } from '../shared/money.js';
import { HttpError, json, pickLang, randomHex, readJson } from './http.js';
import { errorKind } from './logsafe.js';
import {
  createOrder, ensureUser, expireStaleOrders, getOpenOrder, getOrder, getProductWithCharacter, getSplits, markOrder,
  owns, recordPaid, spentSince,
} from './db.js';
import { requireWallet } from './session.js';
import { afterPaid, checkDailyCap, forgetUnpaid, getPersonal, isPersonal, readPersonal, savePersonal } from './personal.js';
import { kstDayStart } from './usage.js';
import { explorerTx, readSolanaConfig } from './solana/config.js';
import { acceptSignedTx, buildOrderTx, submitAndConfirm, tokenAccountOf } from './solana/pay.js';
import { getParsedTx, verifyConfirmedTx } from './solana/verify.js';

export const ORDER_TTL_MS = 75_000;
const LIMIT_NOTE = 'over your daily limit (server/screen limit, not enforced on-chain)';

/** Solana settings with a mint, or 503 until scripts/devnet-setup.mjs has run. */
export function solanaConfig(env) {
  const cfg = readSolanaConfig(env);
  if (!cfg.mint) throw new HttpError(503, 'not_configured', 'test USDC is not set up on this server yet');
  return cfg;
}

/** Split rows → payout rows {creatorId, role, name, wallet, units}; rows that round to 0 units are left out (R20 ②). */
export function planPayouts(splits, amountUnits) {
  const parts = splitUnits(amountUnits, splits.map((s) => ({ key: s.creatorId, bps: s.bps })));
  return splits
    .map((s, i) => ({ creatorId: s.creatorId, role: s.role, name: s.name, wallet: s.wallet, units: parts[i].units }))
    .filter((p) => p.units > 0);
}

/** The instructions of a wire transaction, in order. */
function instructionsOf(txB64) {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(txB64));
  return decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(tx.messageBytes)).instructions;
}

const isTransferChecked = (ix) => ix?.programAddress === TOKEN_PROGRAM_ADDRESS && identifyTokenInstruction(ix) === TokenInstruction.TransferChecked;

/** transferChecked rows of a wire transaction → [{ata, units, mint, source}] (what the buyer signed). */
export function transfersInTx(txB64) {
  return instructionsOf(txB64)
    .filter(isTransferChecked)
    .map((ix) => {
      const p = parseTransferCheckedInstruction(ix);
      return { ata: p.accounts.destination.address, units: Number(p.data.amount), mint: p.accounts.mint.address, source: p.accounts.source.address };
    });
}

/**
 * Payout rows of an order, read from the transaction it was built with (the truth: its message hash is locked), labelled
 * with the product's split rows (creator, role, name, wallet). → { rows: [{creatorId, role, name, wallet, ata, units}], mint, buyerAta }
 */
async function orderPayouts(db, order) {
  const transfers = transfersInTx(order.tx_b64);
  const mint = transfers[0]?.mint ?? null;
  const splits = await getSplits(db, order.product_id);
  let plan = [];
  try {
    plan = planPayouts(splits, order.amount_units);
  } catch {
    plan = [];
  }
  for (const p of plan) p.ata = p.wallet && mint ? await tokenAccountOf(p.wallet, mint) : null;
  const used = new Set();
  const rows = transfers.map((t) => {
    let i = plan.findIndex((p, j) => !used.has(j) && p.ata === t.ata && p.units === t.units);
    if (i < 0) i = plan.findIndex((p, j) => !used.has(j) && p.ata === t.ata);
    if (i < 0) return { creatorId: `ata:${t.ata}`, role: 'unknown', name: null, wallet: '', ata: t.ata, units: t.units };
    used.add(i);
    const p = plan[i];
    return { creatorId: p.creatorId, role: p.role, name: p.name, wallet: p.wallet, ata: t.ata, units: t.units };
  });
  return { rows, mint, buyerAta: mint ? await tokenAccountOf(order.wallet, mint) : null };
}

function titleOf(product, lang) {
  return product?.[`title_${lang}`] || product?.title_en || product?.title_ko || product?.title_ja || product?.id || '';
}

/** The order as the screens see it. Signing context (txB64, payouts, title, amountUnits, expiresAt) while `created`. */
async function orderView(ctx, order, product) {
  const lang = pickLang(ctx.request, new URL(ctx.request.url).searchParams.get('lang'));
  const summary = {
    id: order.id,
    status: order.status,
    productId: order.product_id,
    amountUnits: order.amount_units,
    expiresAt: order.expires_at,
    createdAt: order.created_at,
  };
  if (order.status === 'paid') Object.assign(summary, { signature: order.signature, explorer: explorerTx(order.signature) });
  if (['failed', 'expired', 'cancelled'].includes(order.status)) summary.code = order.error || order.status;
  const { rows } = await orderPayouts(ctx.env.DB, order);
  const view = {
    order: summary,
    orderId: order.id,
    amountUnits: order.amount_units,
    expiresAt: order.expires_at,
    title: titleOf(product, lang),
    titles: { ko: product?.title_ko ?? null, en: product?.title_en ?? null, ja: product?.title_ja ?? null },
    payouts: rows.map((p) => ({ role: p.role, name: p.name, wallet: p.wallet, units: p.units })),
  };
  if (order.status === 'created') view.txB64 = order.tx_b64;
  const personal = await personalOf(ctx, order);
  if (personal) view.personal = personal;
  return view;
}

async function ownOrder(ctx, wallet) {
  const order = await getOrder(ctx.env.DB, ctx.params.id);
  if (!order || order.wallet !== wallet) throw new HttpError(404, 'no_order', 'no such order');
  return order;
}

/** Token units in a token account (0 when it does not exist yet: the wallet never received tUSDC). */
async function tokenBalance(rpc, ata) {
  let value;
  try {
    ({ value } = await rpc.getAccountInfo(ata, { encoding: 'jsonParsed', commitment: 'confirmed' }).send());
  } catch (e) {
    console.error(`balance lookup failed: ${errorKind(e)}`); // kind only: the message can hold the RPC URL (R36)
    throw new HttpError(502, 'rpc_unavailable', 'devnet did not answer; try again in a moment');
  }
  const amount = value?.data?.parsed?.info?.tokenAmount?.amount;
  return amount == null ? 0 : Number(amount);
}

// ---- after the send / later lookups --------------------------------------------------------------------------------

/** Confirmed on chain: read it back, verify, then paid (receipt + payouts + collection in one batch) or failed. */
async function finalizeConfirmed(ctx, order) {
  const { env, deps } = ctx;
  const db = env.DB;
  const rpc = deps.rpc(env);
  let parsed = null;
  for (let i = 0; i < 6 && !parsed; i += 1) {
    try {
      parsed = await getParsedTx({ rpc, signature: order.signature });
    } catch {
      parsed = null;
    }
    if (!parsed) await deps.sleep(400 * (i + 1));
  }
  if (!parsed) return getOrder(db, order.id); // the node has not indexed it yet: stays submitted, the next GET retries

  const { rows, mint, buyerAta } = await orderPayouts(db, order);
  const want = { orderId: order.id, mint, buyer: order.wallet, buyerAta, expected: rows.map((r) => ({ ata: r.ata, units: r.units })) };
  const verdict = verifyConfirmedTx(parsed, want);
  const now = deps.now();
  if (!verdict.ok) {
    console.error(`order ${order.id}: confirmed but verify failed (${verdict.reason})`);
    await markOrder(db, order.id, ['submitted'], 'failed', { error: verdict.reason, now });
    return getOrder(db, order.id);
  }
  await recordPaid(db, {
    order, signature: order.signature, slot: verdict.slot, blockTime: verdict.blockTime,
    verified: { ...verdict, ...want }, payouts: rows, now,
  });
  await afterPaid(ctx, order); // a made-to-order product: its making starts now, in the background (personal.js)
  return getOrder(db, order.id);
}

/**
 * Why the node refused the order transaction in simulation, as the order's error code. `detail` is the transaction
 * error's kit context from submitAndConfirm ({__code} + {code, index} for a custom program error).
 *   custom error 1 in a transferChecked        → 'insufficient' (token InsufficientFunds: the buyer's tUSDC moved)
 *   custom error 1 in a payee token-account create (System ResultWithNegativeLamports under the create: its rent),
 *   or not enough SOL for the fee              → 'platform_low_sol' (the platform pays both; not the buyer's doing)
 *   anything else                              → 'preflight_failed'
 */
export function preflightReason(txB64, detail) {
  if (detail?.__code === SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE) return 'platform_low_sol';
  if (detail?.code !== 1 || !Number.isInteger(detail?.index)) return 'preflight_failed';
  let ix;
  try {
    ix = instructionsOf(txB64)[detail.index];
  } catch {
    return 'preflight_failed';
  }
  if (isTransferChecked(ix)) return 'insufficient';
  if (ix?.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS) return 'platform_low_sol';
  return 'preflight_failed';
}

/** Result of submitAndConfirm → the order's next state. */
async function afterSend(ctx, order, sent) {
  const db = ctx.env.DB;
  const now = ctx.deps.now();
  if (sent.status === 'confirmed') return finalizeConfirmed(ctx, order);
  if (sent.status === 'failed') {
    const code = sent.err?.code;
    if (code === 'blockhash_not_found') {
      await markOrder(db, order.id, ['submitted'], 'expired', { error: 'expired', now });
    } else {
      const reason = code === 'preflight_failed' ? preflightReason(order.tx_b64, sent.err?.detail) : code || 'failed';
      if (reason === 'platform_low_sol') console.error(`order ${order.id}: refused, the platform wallet is low on SOL`);
      await markOrder(db, order.id, ['submitted'], 'failed', { error: reason, now });
    }
    return getOrder(db, order.id);
  }
  return getOrder(db, order.id); // timeout: stays submitted (R20)
}

/** A status the chain reported for a `submitted` order → paid (verified) / failed, or unchanged while only processed. */
async function settleStatus(ctx, order, st) {
  if (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized') {
    if (st.err) {
      await markOrder(ctx.env.DB, order.id, ['submitted'], 'failed', { error: 'tx_error', now: ctx.deps.now() });
      return getOrder(ctx.env.DB, order.id);
    }
    return finalizeConfirmed(ctx, order);
  }
  return order; // processed: not final yet; the next GET looks again (reconcile)
}

/**
 * `created` orders past their 75 s. We never sent them, but the signed bytes may have reached the chain another way
 * (a wallet that broadcasts while it signs). One status lookup for all of them (history included) before they expire:
 *   found      → created→submitted (atomic) and the normal path: confirmed → verify → paid / failed
 *   not found  → expired (nothing can be "paid again" twice: a found one is never expired)
 * If the lookup itself fails they expire as before (R9: a stale order must never block a new one).
 */
async function settleLate(ctx, orders) {
  if (!orders.length) return;
  const { env, deps } = ctx;
  const db = env.DB;
  const look = orders.filter((o) => o.signature);
  let found = [];
  if (look.length) {
    try {
      ({ value: found } = await deps.rpc(env).getSignatureStatuses(look.map((o) => o.signature), { searchTransactionHistory: true }).send());
    } catch (e) {
      console.error(`late order lookup failed: ${errorKind(e)}`);
      found = [];
    }
  }
  for (const o of orders) {
    const i = look.indexOf(o);
    const st = i >= 0 ? found?.[i] ?? null : null;
    const now = deps.now();
    if (!st) await markOrder(db, o.id, ['created'], 'expired', { error: 'expired', now });
    else if (await markOrder(db, o.id, ['created'], 'submitted', { now })) await settleStatus(ctx, await getOrder(db, o.id), st);
  }
}

/** This wallet's `created` orders whose 75 s are over (the rows expireStaleOrders would expire). */
async function lateCreatedOrders(db, wallet, now) {
  const { results } = await db
    .prepare(`SELECT id, signature FROM orders
      WHERE wallet = ?1 AND status = 'created' AND expires_at IS NOT NULL AND expires_at <= ?2`)
    .bind(wallet, now)
    .all();
  return results ?? [];
}

/**
 * A `submitted` order whose outcome we did not see (timeout, lost reply). The block height is read before the status,
 * so "no status and height past lastValidBlockHeight" really means it can never land.
 */
async function reconcile(ctx, order) {
  const { env, deps } = ctx;
  const db = env.DB;
  const rpc = deps.rpc(env);
  let height = null;
  try {
    height = await rpc.getBlockHeight({ commitment: 'confirmed' }).send();
  } catch {
    height = null;
  }
  let st;
  try {
    ({ value: [st] } = await rpc.getSignatureStatuses([order.signature], { searchTransactionHistory: true }).send());
  } catch {
    return order; // cannot tell now; ask again later
  }
  if (st) return settleStatus(ctx, order, st);
  const now = deps.now();
  if (height != null && order.last_valid_block_height != null && BigInt(height) > BigInt(order.last_valid_block_height)) {
    await markOrder(db, order.id, ['submitted'], 'expired', { error: 'expired', now });
    return getOrder(db, order.id);
  }
  return order;
}

/**
 * `created` past its 75 s → expired, unless the chain already has it (settleLate). → the order as it is now: the same
 * object when it was not late.
 */
async function expireIfLate(ctx, order) {
  if (order.status === 'created' && order.expires_at != null && ctx.deps.now() > order.expires_at) {
    await settleLate(ctx, [order]);
    return getOrder(ctx.env.DB, order.id);
  }
  return order;
}

/** The server's name, occasion and language of a made-to-order order (what its voice says), or null. */
async function personalOf(ctx, order) {
  if (!isPersonal(order.product_id)) return null;
  const p = await getPersonal(ctx.env.DB, order.id);
  return p ? { name: p.name, occasion: p.occasion, lang: p.lang } : null;
}

async function submitResult(ctx, order) {
  if (order.status === 'paid') {
    // made to order: the paid card shows what the server holds (another tab may have typed a newer name, F1 review m8)
    const personal = await personalOf(ctx, order);
    return json({ status: 'paid', signature: order.signature, explorer: explorerTx(order.signature), ...(personal ? { personal } : {}) });
  }
  if (order.status === 'submitted') return json({ status: 'submitted', signature: order.signature }, 202);
  if (order.status === 'created') return json({ status: 'created', code: 'not_submitted' }, 409);
  return json({ status: order.status, code: order.error || order.status });
}

// ---- routes --------------------------------------------------------------------------------------------------------

export async function createOrderRoute(ctx) {
  const wallet = await requireWallet(ctx);
  const { env, deps } = ctx;
  const db = env.DB;
  const body = await readJson(ctx.request);
  const productId = typeof body.productId === 'string' ? body.productId : '';
  const cfg = solanaConfig(env);

  const product = await getProductWithCharacter(db, productId);
  if (!product || !product.active) throw new HttpError(404, 'no_product', 'no such product');
  // made to order (Task F1): a name, an occasion and a language, checked here; no other product takes them
  const madeToOrder = isPersonal(productId);
  const personal = madeToOrder ? readPersonal(body.personal) : null;
  if (!madeToOrder && body.personal != null) throw new HttpError(400, 'personal_not_allowed', 'only a made-to-order item takes personal');

  let now = deps.now();
  // R9: this wallet's `created` orders past 75 s are expired first — after one look at the chain (S1): one of them may
  // have landed (then it is paid here and this product may now be owned)
  await settleLate(ctx, await lateCreatedOrders(db, wallet, now));
  await expireStaleOrders(db, wallet, now);
  if (madeToOrder) await forgetUnpaid(db, now); // names of orders that were never paid are not kept (docs/PRIVACY.md)
  // a made-to-order item is made anew for every order: buying it again is fine
  if (!madeToOrder && (await owns(db, wallet, productId))) throw new HttpError(409, 'owned', 'you already own this');
  let open = await getOpenOrder(db, wallet, productId);
  if (open?.status === 'submitted') {
    open = await reconcile(ctx, open);
    if (open.status === 'paid' && !madeToOrder) throw new HttpError(409, 'owned', 'you already own this');
    if (open.status !== 'submitted') open = null;
  }
  if (open) {
    // still unsigned: the open order takes the name just typed (the buyer signs it next); once sent it stays as paid for
    if (personal && open.status === 'created') await savePersonal(db, open.id, personal, deps.now());
    return json({ error: 'an order for this is already open', code: 'open_order', ...(await orderView(ctx, open, product)) }, 409);
  }

  // R47: a new name-voice order only while today's paid ones are under the cap (an open order above was already made)
  if (madeToOrder) await checkDailyCap(env, now);

  const splits = await getSplits(db, productId);
  const splitError = validateSplits(splits);
  if (splitError || splits.some((s) => !s.wallet)) throw new HttpError(500, 'split_invalid', `revenue split of this product is invalid (${splitError || 'payee'})`);
  const amountUnits = Number(product.price_units); // never from the request
  const plan = planPayouts(splits, amountUnits);

  const user = await ensureUser(db, wallet, now);
  const limitUnits = Number(user.daily_limit_units);
  const spent = await spentSince(db, wallet, kstDayStart(now));
  const used = spent.paid + spent.open;
  if (used + amountUnits > limitUnits) {
    throw new HttpError(409, 'over_limit', LIMIT_NOTE, { limitKind: 'server', limitUnits, spentTodayUnits: used, amountUnits });
  }

  const rpc = deps.rpc(env);
  const balanceUnits = await tokenBalance(rpc, await tokenAccountOf(wallet, cfg.mint));
  if (balanceUnits < amountUnits) {
    throw new HttpError(409, 'insufficient', 'not enough test USDC; get some from the faucet first', {
      balanceUnits, amountUnits, faucet: '/api/faucet',
    });
  }

  const platformSigner = await deps.platformSigner(env);
  if (platformSigner.address === wallet) throw new HttpError(409, 'platform_wallet', 'the platform wallet cannot buy');
  const orderId = `ord_${randomHex(12)}`;
  let built;
  try {
    built = await buildOrderTx({ rpc, cfg, platformSigner, buyer: wallet, orderId, payouts: plan.map((p) => ({ wallet: p.wallet, units: p.units })) });
  } catch (e) {
    console.error(`order build failed: ${errorKind(e)}`);
    throw new HttpError(502, 'rpc_unavailable', 'could not prepare the payment; try again in a moment');
  }
  now = deps.now();
  const row = {
    id: orderId, wallet, productId, amountUnits, msgHash: built.msgHash, txB64: built.txB64, signature: built.signature,
    lastValidBlockHeight: Number(built.lastValidBlockHeight), expiresAt: now + ORDER_TTL_MS, now,
  };
  try {
    await createOrder(db, row);
  } catch (e) {
    // two tabs at once: the other request's order won the one-open-order index → answer with that one
    if (/UNIQUE constraint failed/i.test(String(e?.message))) {
      const other = await getOpenOrder(db, wallet, productId);
      if (other) {
        if (personal && other.status === 'created') await savePersonal(db, other.id, personal, deps.now());
        return json({ error: 'an order for this is already open', code: 'open_order', ...(await orderView(ctx, other, product)) }, 409);
      }
    }
    throw e;
  }
  if (personal) {
    try {
      await savePersonal(db, orderId, personal, now);
    } catch (e) {
      // an order without its name could be paid for and never made: it is cancelled before anyone can sign it
      console.error(`order ${orderId}: name not saved (${errorKind(e)})`);
      await markOrder(db, orderId, ['created'], 'cancelled', { error: 'cancelled', now: deps.now() });
      throw new HttpError(500, 'server_error', 'something went wrong; try again');
    }
  }
  return json(await orderView(ctx, await getOrder(db, orderId), product), 201);
}

export async function getOrderRoute(ctx) {
  const wallet = await requireWallet(ctx);
  const first = await ownOrder(ctx, wallet);
  let order = await expireIfLate(ctx, first);
  if (order === first && order.status === 'submitted') order = await reconcile(ctx, order); // (a late one was just looked up)
  const product = await getProductWithCharacter(ctx.env.DB, order.product_id);
  return json(await orderView(ctx, order, product));
}

export async function submitOrderRoute(ctx) {
  const wallet = await requireWallet(ctx);
  const { env, deps } = ctx;
  const db = env.DB;
  const body = await readJson(ctx.request);
  let order = await ownOrder(ctx, wallet);

  if (order.status === 'created') {
    if (typeof body.txB64 !== 'string' || !body.txB64) throw new HttpError(400, 'bad_request', 'txB64 (the signed transaction) is missing');
    const late = await expireIfLate(ctx, order);
    if (late !== order) return submitResult(ctx, late); // past 75 s: never sent by us — expired, or found on chain (paid …)
  }
  if (order.status === 'created') {
    const accepted = await acceptSignedTx({ txB64Signed: body.txB64, msgHash: order.msg_hash, buyer: wallet });
    const now = deps.now();
    if (!accepted.ok) {
      // not the transaction we built, or not signed by this wallet: it can never be sent as is
      await markOrder(db, order.id, ['created'], 'failed', { error: accepted.reason, now });
      return submitResult(ctx, await getOrder(db, order.id));
    }
    if (await markOrder(db, order.id, ['created'], 'submitted', { now })) {
      const sent = await submitAndConfirm({ rpc: deps.rpc(env), wire: accepted.wire, timeoutMs: deps.submitTimeoutMs, pollMs: deps.pollMs });
      if (sent.err) console.error(`order ${order.id}: send ${sent.status} ${sent.err.code}`);
      return submitResult(ctx, await afterSend(ctx, await getOrder(db, order.id), sent));
    }
    order = await getOrder(db, order.id); // another request took it first
  }
  if (order.status === 'submitted') order = await reconcile(ctx, order); // never sent twice
  return submitResult(ctx, order);
}

export async function cancelOrderRoute(ctx) {
  const wallet = await requireWallet(ctx);
  const db = ctx.env.DB;
  let order = await ownOrder(ctx, wallet);
  if (order.status === 'created') {
    await markOrder(db, order.id, ['created'], 'cancelled', { error: 'cancelled', now: ctx.deps.now() });
    order = await getOrder(db, order.id);
  }
  if (order.status !== 'cancelled') {
    throw new HttpError(409, 'not_cancellable', `the order is ${order.status} and cannot be cancelled`, { status: order.status });
  }
  if (isPersonal(order.product_id)) await forgetUnpaid(db, ctx.deps.now()); // the name of a cancelled order is not kept
  const product = await getProductWithCharacter(db, order.product_id);
  return json(await orderView(ctx, order, product));
}
