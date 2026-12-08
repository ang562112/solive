// Character room · buying. The confirm card lives inside the conversation (chat input stays usable the whole time).
//
//   review   price · per-recipient amounts · DEVNET · "server & app limit (not on-chain)" tag · Cancel / Confirm in wallet
//   → wallet.ensureSession()            no wallet → wallet picker sheet (Phantom etc. / demo wallet) → sign-in signature
//   → POST /api/orders {productId}      409 insufficient → "Get test USDC" (POST /api/faucet) → order again
//                                       (429 faucet_used: reason 'visitor' → "this network used today's claims",
//                                        else "already received today"; 429 faucet_site_cap → "all given out today")
//                                       409 open_order   → continue with that order (ruling R21: data carries the tx);
//                                                          if it was already signed and sent (`submitted`, another tab or
//                                                          before a reload) it is only looked up, never signed again (R22)
//                                       409 owned / over_limit → said on the card
//                                       429 name_voice_daily_limit (made to order, R47) → said on the card, no "Pay again"
//   → wallet.signTransaction(txB64, {title, amountUnits, payouts})   (R18; payouts kept from the first order reply, R22)
//   → POST /api/orders/:id/submit {txB64}  — "Checking on chain…"
//       paid                         → thanks pose + sentence, "See it in My Collection", Explorer link
//       submitted · timeout · network → never pay again: GET /api/orders/:id every few seconds (R22)
//       failed · expired · cancelled → "Pay again" makes a new order, "Close" puts the card away ("closed", not
//                                      "purchase cancelled": the user did not cancel anything)
//       failed is said by its code (FAIL_LINE): refused for the buyer's test USDC → the faucet step; the platform wallet
//       low on SOL → Solive's side, no "Pay again"; confirmed on chain but not matched to the order, or a code this card
//       does not know → no "Pay again" (the money may have moved; paying twice is the one thing never to do)
//
// Made-to-order goods (Task F1, product.personal — cards.js PERSONAL_PRODUCTS): before "Confirm" the card asks for a
// name, an occasion (3) and a language (the talk's by default). The name is checked here by the server's rule
// (nameProblem) and sent as POST /api/orders {productId, personal: {name, occasion, lang}}; the server's 400 name_invalid
// {reason} comes back to the same line. Paid → "you can listen in My Collection (it takes a few seconds)". They can be
// bought again: never 'owned'.
//
// Cancel stops an attempt at its next step: a wallet that is still being asked, an order that is still being made or
// test USDC still on its way never goes on to the signing window, and an order made after the cancel is cancelled on
// the server too.
//
// The controller (createCheckout) holds the state at module level, so a language switch (page unmount → mount, R18)
// does not lose a payment in progress: unmount pauses the status polling, the next mount resumes it.
// orderFrom(), previewPayouts(), checkoutStatus() and checkoutActions() are pure; createCheckout() needs no DOM
// (all Node-tested: test/room-parse.test.mjs, test/room-checkout.test.mjs).

import { splitUnits } from '../../shared/money.js';

export const POLL_MS = 3000;
export const POLL_MAX = 40; // ~2 minutes, then "still checking" with a manual check button (never a second payment)
const FUNDS_RETRY_MS = 2500;
const EXPLORER_RE = /^https:\/\/explorer\.solana\.com\/tx\/[1-9A-HJ-NP-Za-km-z]{32,100}\?cluster=devnet$/;
const FINAL = ['paid', 'failed', 'expired', 'cancelled'];
// paying again would get the same answer (platform_low_sol: the platform wallet pays the fee and new token accounts;
// name_voice_daily_limit: today's made-to-order voices are all made, R47 — until tomorrow, KST)
const NO_RETRY = ['over_limit', 'no_product', 'platform_wallet', 'platform_low_sol', 'name_voice_daily_limit'];
/**
 * A failed order's code (src/worker/orders.js · solana/pay.js acceptSignedTx · solana/verify.js) → the shared error
 * sentence it shows, or 'changed' for the room's own "the transaction changed" line. Every code here means nothing
 * moved, except platform_low_sol (also nothing moved, but in NO_RETRY). Codes not here (verify.js: confirmed on chain
 * but not matched to the order; or new ones) say error.failed and get no "Pay again".
 */
const FAIL_LINE = {
  message_changed: 'changed', // never sent: the bytes are not the transaction we built
  platform_signature_invalid: 'changed',
  buyer_signature_missing: 'buyer_signature_invalid', // never sent: not signed by the signed-in wallet
  buyer_signature_invalid: 'buyer_signature_invalid',
  preflight_failed: 'tx_error', // refused in simulation (not on chain)
  tx_error: 'tx_error', // on chain with an error: rolled back
  tx_failed: 'tx_error',
  platform_low_sol: 'platform_low_sol',
};
const failLine = (code) => (typeof code === 'string' && Object.hasOwn(FAIL_LINE, code) ? FAIL_LINE[code] : null);

export const explorerTx = (sig) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

/** Only a devnet Explorer link is ever shown; anything else is rebuilt from the signature (or dropped). */
export function safeExplorer(url, signature) {
  if (typeof url === 'string' && EXPLORER_RE.test(url)) return url;
  return typeof signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,100}$/.test(signature) ? explorerTx(signature) : null;
}

const int = (v) => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return Number.isSafeInteger(n) ? n : null;
};

/**
 * Any order-shaped reply → one shape. Accepts POST /api/orders {order:{id,status,amountUnits,expiresAt}, txB64, payouts},
 * the 409 open_order body {orderId, txB64, amountUnits, payouts, title, expiresAt}, GET /api/orders/:id and the submit
 * reply {status, signature, explorer, code}.
 */
export function orderFrom(data) {
  const d = data && typeof data === 'object' ? data : {};
  const o = d.order && typeof d.order === 'object' ? d.order : {};
  const txB64 = typeof d.txB64 === 'string' ? d.txB64 : typeof o.txB64 === 'string' ? o.txB64 : null;
  const signature = d.signature ?? o.signature ?? null;
  // made to order: the name, occasion and language the server holds for this order (only when it sent them)
  const personal = d.personal && typeof d.personal === 'object' && typeof d.personal.name === 'string' ? d.personal : null;
  return {
    orderId: d.orderId ?? o.id ?? o.orderId ?? d.id ?? null,
    status: d.status ?? o.status ?? (txB64 ? 'created' : null),
    amountUnits: int(d.amountUnits ?? o.amountUnits ?? o.amount_units),
    expiresAt: d.expiresAt ?? o.expiresAt ?? o.expires_at ?? null,
    txB64,
    payouts: Array.isArray(d.payouts) ? d.payouts : Array.isArray(o.payouts) ? o.payouts : null,
    signature,
    explorer: safeExplorer(d.explorer ?? o.explorer, signature),
    title: d.title ?? o.title ?? null,
    code: d.code ?? o.code ?? null,
    ...(personal ? { personal } : {}),
  };
}

/** Price split before an order exists (same rounding as the server: shared splitUnits). Invalid split → []. */
export function previewPayouts(priceUnits, splits) {
  if (!Array.isArray(splits) || !splits.length || !Number.isSafeInteger(priceUnits)) return [];
  try {
    const parts = splitUnits(priceUnits, splits.map((s, i) => ({ key: i, bps: s.bps })));
    return parts.map((p) => ({ role: splits[p.key].role, name: splits[p.key].name || '', units: p.units }));
  } catch {
    return [];
  }
}

const isLogin = (e) => e?.status === 401 || e?.code === 'unauthorized' || e?.code === 'login_required';

// ---------------------------------------------------------------------------------------------------------------------
// Made to order: the name rule. A copy of the server's (src/worker/personal.js checkName — the web bundle cannot import
// the Worker's module); test/personal.test.mjs runs the same names through both and keeps them equal.

export const NAME_MAX = 12;
export const OCCASIONS = Object.freeze(['birthday', 'cheer', 'goodnight']);
export const PERSONAL_LANGS = Object.freeze(['ko', 'en', 'ja']);
// Hangul syllables, Latin letters (upper / lower / title case of Basic Latin, Latin-1, Extended-A and -B), hiragana,
// katakana (+ the long-vowel mark ー), kanji; at most one space between
const LETTER = '(?:(?=\\p{L})(?:(?=[\\p{Ll}\\p{Lu}\\p{Lt}])[A-Za-z\\u00C0-\\u024F]|\\p{Script=Han}|[\\uAC00-\\uD7A3\\u3041-\\u3096\\u30A1-\\u30FA])|\\u30FC)';
const NAME_RE = new RegExp(`^${LETTER}+(?: ${LETTER}+)?$`, 'u');
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const BLOCK_INSIDE = [
  '씨발', '시발', '씨팔', '병신', '븅신', '개새끼', '개새기', '좆', '지랄', '니애미', '느금마', '창녀', '꺼져', '뒤져',
  '짱깨', '쪽바리', '깜둥이', '한남충', '김치녀', '틀딱',
  'fuck', 'bitch', 'cunt', 'whore', 'nigger', 'nigga', 'faggot', 'retard', 'rapist',
  '死ね', 'ころす', '殺す', 'きちがい', 'キチガイ', 'ガイジ', 'まんこ', 'マンコ', 'ちんこ', 'チンコ',
];
const BLOCK_WORD = ['shit', 'slut', 'ass', 'kys', 'kill', 'nazi', 'hitler', 'idiot', 'しね', 'シネ', 'くそ', 'クソ'];

/** The name as it is sent (NFKC, trimmed), whether or not it passes. */
export const cleanName = (raw) => (typeof raw === 'string' ? raw.normalize('NFKC').trim() : '');

/** What is wrong with a name, as the server would say it: null · empty · too_long · chars · spaces · blocked. */
export function nameProblem(raw) {
  if (typeof raw !== 'string') return 'empty';
  if (raw.length > 200) return 'too_long';
  const n = raw.normalize('NFKC');
  if (HIDDEN.test(n)) return 'chars';
  const name = n.trim();
  if (!name) return 'empty';
  if ([...name].length > NAME_MAX) return 'too_long';
  if (!NAME_RE.test(name)) return / .* | {2}/.test(name) ? 'spaces' : 'chars';
  const low = name.toLowerCase();
  const flat = low.replace(/ /g, '');
  if (BLOCK_INSIDE.some((w) => flat.includes(w))) return 'blocked';
  if (low.split(' ').some((part) => BLOCK_WORD.includes(part)) || BLOCK_WORD.includes(flat)) return 'blocked';
  return null;
}

/**
 * One purchase attempt for one product.
 * @param {{product: object, title: string, api: object, wallet: object, lang?: string,
 *   timing?: {pollMs?: number, pollMax?: number, fundsRetryMs?: number}}} deps
 *   product = normalized product (cards.js), title = its name in the language on screen (the page updates ctl.title
 *   when the language changes); lang = the talk's language (a made-to-order item's default); timing is for tests.
 */
export function createCheckout({ product, title, api, wallet, lang, timing = {} }) {
  const T = { pollMs: POLL_MS, pollMax: POLL_MAX, fundsRetryMs: FUNDS_RETRY_MS, ...timing };
  const listeners = new Set();
  let hooks = {}; // set by the mounted page: onPaid(checkout), onNeedFunds …
  let pollTimer = null;
  let polls = 0;
  let paused = false;
  let dead = false; // cancelled or closed: an attempt still on its way stops at its next step
  const s = {
    phase: 'review', // review · connecting · ordering · funds · faucet · signing · checking · slow · paid · failed · expired · owned · error · cancelled · closed · dismissed
    note: null, // extra line: rejected · login · faucet_used · faucet_used_here · faucet_site_cap · faucet_failed · faucet_wait · other_wallet
    errorCode: null,
    order: null, // orderFrom() of the current order
    payouts: previewPayouts(product.priceUnits, product.splits), // preview until the server's rows arrive
    serverPayouts: false,
    faucetExplorer: null,
    funded: false, // test USDC was sent to this wallet in this attempt
    busy: false,
    // made to order: what the buyer picked (sent with every order of this attempt) and what is wrong with the name
    personal: product.personal
      ? { name: '', occasion: OCCASIONS[0], lang: PERSONAL_LANGS.includes(lang) ? lang : 'en' }
      : null,
    nameError: null, // null · empty · too_long · chars · spaces · blocked
  };
  const ctl = {
    product,
    title,
    state: s,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    setHooks(h) { hooks = h || {}; },
    get active() { return !['cancelled', 'closed', 'dismissed', 'paid', 'owned'].includes(s.phase); },
    confirm, cancel, dismiss, getFunds, payAgain, checkNow, pause, resume, setPersonal,
    /** May the buyer still change the name, occasion or language? (Not once an order is being signed or sent.) */
    get editable() { return !!s.personal && !s.busy && !dead && ['review', 'funds', 'failed', 'expired', 'error'].includes(s.phase); },
  };
  const emit = () => { for (const fn of listeners) fn(ctl); };
  // after cancel / close nothing changes any more (late replies of the stopped attempt are dropped)
  const set = (patch) => { if (dead) return; Object.assign(s, patch); emit(); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function take(order) {
    // a different order (an older one expired, a new one was made): start from it alone, never keep the old tx
    const same = !order.orderId || !s.order || order.orderId === s.order.orderId;
    const base = same ? s.order || {} : {};
    if (!same) s.serverPayouts = false;
    s.order = { ...base, ...Object.fromEntries(Object.entries(order).filter(([, v]) => v !== null && v !== undefined)) };
    if (Array.isArray(order.payouts) && order.payouts.length) {
      s.payouts = order.payouts.map((p) => ({ role: p.role, name: p.name || '', wallet: p.wallet, units: int(p.units) ?? 0 }));
      s.serverPayouts = true;
    }
  }

  /** An order that exists on the server but will not be paid here: give it back (only `created` can be cancelled). */
  function dropOrder(order) {
    const id = order?.orderId;
    if (id && (order.status === 'created' || (!order.status && order.txB64))) {
      api.post(`/api/orders/${encodeURIComponent(id)}/cancel`).catch(() => {});
    }
  }

  /**
   * The buyer changed the name, occasion or language. A name problem shows while typing, except "empty" (that one
   * waits for "Confirm").
   */
  function setPersonal(patch) {
    if (!ctl.editable || !patch) return;
    const next = { ...s.personal };
    if (typeof patch.name === 'string') next.name = patch.name.slice(0, 200);
    if (OCCASIONS.includes(patch.occasion)) next.occasion = patch.occasion;
    if (PERSONAL_LANGS.includes(patch.lang)) next.lang = patch.lang;
    const why = nameProblem(next.name);
    set({ personal: next, nameError: why === 'empty' ? null : why });
  }

  /** The made-to-order part of POST /api/orders (none for other products). */
  function orderBody() {
    if (!s.personal) return { productId: product.id };
    const { name, occasion, lang: l } = s.personal;
    return { productId: product.id, personal: { name: cleanName(name), occasion, lang: l } };
  }

  async function confirm() {
    if (s.busy || dead) return;
    if (s.personal) {
      const why = nameProblem(s.personal.name);
      if (why) { set({ nameError: why, note: null }); return; }
    }
    set({ busy: true, note: null, errorCode: null, phase: 'connecting' });
    try {
      const session = await wallet.ensureSession();
      if (dead) return;
      if (!session) { set({ phase: 'review', note: 'login' }); return; }
      await placeOrder();
    } finally {
      set({ busy: false });
    }
  }

  async function placeOrder() {
    if (dead) return;
    set({ phase: 'ordering', errorCode: null });
    let order;
    try {
      order = orderFrom(await api.post('/api/orders', orderBody()));
    } catch (e) {
      if (dead) { if (e?.code === 'open_order' && e.data) dropOrder(orderFrom(e.data)); return; }
      if (e?.code === 'open_order' && e.data) order = orderFrom(e.data);
      else if (e?.code === 'name_invalid' && s.personal) {
        // the server's own check said no (its list can be newer than this page): back to the name
        set({ phase: 'review', nameError: typeof e.data?.reason === 'string' ? e.data.reason : 'chars' });
        return;
      }
      else if (e?.code === 'insufficient') { set({ phase: 'funds' }); hooks.onNeedFunds?.(ctl); return; }
      else if (e?.code === 'owned') { set({ phase: 'owned' }); hooks.onOwned?.(ctl); return; }
      else if (isLogin(e)) {
        await wallet.refreshSession?.().catch(() => {});
        set({ phase: 'review', note: 'login' });
        return;
      } else { set({ phase: 'error', errorCode: e?.code || 'unknown' }); return; }
    }
    if (dead) { dropOrder(order); return; } // cancelled while the order was being made
    take(order);
    if (!s.order.txB64 && s.order.orderId && (!s.order.status || s.order.status === 'created')) {
      // an older open order without its tx in the 409 body: ask for it (R21 puts it in GET /api/orders/:id)
      try { take(orderFrom(await api.get(`/api/orders/${encodeURIComponent(s.order.orderId)}`))); } catch { /* handled below */ }
      if (dead) { dropOrder(s.order); return; }
    }
    const st = s.order.status;
    // R22: an order that was already signed and sent (another tab, or before a reload) is only looked up from here on
    if (st === 'submitted') { startPolling(); return; }
    if (FINAL.includes(st)) { settle(s.order); return; }
    if (!s.order.orderId || !s.order.txB64 || !s.serverPayouts) { set({ phase: 'error', errorCode: 'bad_response' }); return; }
    await sign();
  }

  async function sign() {
    if (dead) return;
    set({ phase: 'signing' });
    let signed;
    try {
      signed = await wallet.signTransaction(s.order.txB64, {
        title: ctl.title || s.order.title, // the name in the language on screen (the server picks by Accept-Language)
        amountUnits: s.order.amountUnits ?? product.priceUnits,
        payouts: s.payouts,
      });
    } catch (e) {
      // cancelled in the wallet: back to review; the order stays open and "Confirm" picks it up again (409 open_order)
      if (e?.code === 'rejected') set({ phase: 'review', note: 'rejected' });
      else set({ phase: 'error', errorCode: e?.code || 'unknown' });
      return;
    }
    if (dead) return; // cancel is refused while signing; kept as a guard
    await submit(signed);
  }

  async function submit(signedB64) {
    set({ phase: 'checking', note: null });
    let reply;
    try {
      reply = orderFrom(await api.post(`/api/orders/${encodeURIComponent(s.order.orderId)}/submit`, { txB64: signedB64 }, { timeoutMs: 60_000 }));
    } catch (e) {
      if (e?.code === 'expired' || e?.code === 'failed') { settle({ status: e.code, code: e.code }); return; }
      // timeout · network · 5xx · anything unclear: the tx may be on its way — only look the order up (R22)
      startPolling();
      return;
    }
    settle(reply);
  }

  function settle(r) {
    // the order's own status follows the answer (a closed expired / failed card must not try to cancel it as `created`)
    if (s.order && FINAL.includes(r.status)) s.order = { ...s.order, status: r.status };
    if (r.status === 'paid') {
      take(r);
      stopPolling();
      set({ phase: 'paid', note: null });
      hooks.onPaid?.(ctl);
    } else if (r.status === 'failed' && r.code === 'insufficient') {
      // refused in simulation for the buyer's own test USDC (spent elsewhere after the order was made): nothing moved.
      // The faucet step, not "could not confirm"; the next order is a new one. errorCode marks "refused at submit"
      // (getFunds does not order again by itself after it); funded is cleared: the tokens are not "still on their way".
      stopPolling();
      set({ phase: 'funds', errorCode: 'insufficient', note: null, funded: false });
      hooks.onNeedFunds?.(ctl);
    } else if (r.status === 'failed') {
      stopPolling();
      set({ phase: 'failed', errorCode: r.code || 'failed' });
    } else if (r.status === 'expired') {
      stopPolling();
      set({ phase: 'expired', errorCode: 'expired' });
    } else if (r.status === 'cancelled') {
      stopPolling(); // cancelled elsewhere (another tab) before it was sent
      set({ phase: 'error', errorCode: 'order_cancelled' });
    } else {
      startPolling(); // submitted (or still created): keep asking
    }
  }

  function startPolling() {
    if (s.phase !== 'checking' || s.note) set({ phase: 'checking', note: null });
    polls = 0;
    schedulePoll();
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    pollTimer = null;
    if (paused || dead || s.phase !== 'checking') return;
    pollTimer = setTimeout(pollOnce, T.pollMs);
  }

  async function pollOnce() {
    pollTimer = null;
    if (paused || dead || s.phase !== 'checking') return;
    polls += 1;
    try {
      const r = orderFrom(await api.get(`/api/orders/${encodeURIComponent(s.order.orderId)}`));
      if (paused || dead || s.phase !== 'checking') return;
      if (FINAL.includes(r.status)) { settle(r); return; }
    } catch (e) {
      if (paused || dead || s.phase !== 'checking') return;
      // signed out (401) or another wallet now (404): asking again cannot help until the user acts
      if (isLogin(e)) { set({ phase: 'slow', note: 'login' }); return; }
      if (e?.status === 404) { set({ phase: 'slow', note: 'other_wallet' }); return; }
      /* anything else: keep trying */
    }
    if (polls >= T.pollMax) { set({ phase: 'slow' }); return; }
    schedulePoll();
  }

  function stopPolling() {
    clearTimeout(pollTimer);
    pollTimer = null;
  }

  /** "Check again" after the slow state: one lookup (signing in first if needed), then polling again. Never a new payment. */
  async function checkNow() {
    if (s.busy || dead || !s.order?.orderId) return;
    const wasNote = s.note;
    set({ busy: true, phase: 'checking', note: null });
    try {
      if (wasNote === 'login' || wasNote === 'other_wallet') {
        const session = await wallet.ensureSession();
        if (dead) return;
        if (!session) { set({ phase: 'slow', note: wasNote }); return; }
      }
      const r = orderFrom(await api.get(`/api/orders/${encodeURIComponent(s.order.orderId)}`));
      if (dead) return;
      if (FINAL.includes(r.status)) settle(r);
      else startPolling();
    } catch (e) {
      if (dead) return;
      if (isLogin(e)) set({ phase: 'slow', note: 'login' });
      else if (e?.status === 404) set({ phase: 'slow', note: 'other_wallet' });
      else startPolling();
    } finally {
      set({ busy: false });
    }
  }

  async function getFunds() {
    if (s.busy || dead) return;
    set({ busy: true, phase: 'faucet', note: null, errorCode: null });
    let out;
    try {
      out = await api.post('/api/faucet', {}, { timeoutMs: 60_000 });
    } catch (e) {
      if (dead) return;
      if (e?.code === 'faucet_site_cap') set({ phase: 'funds', note: 'faucet_site_cap', busy: false });
      else if (e?.status === 429 || ['faucet_used', 'rate_limited', 'http_429'].includes(e?.code)) {
        // reason (429 faucet_used body, kept whole in err.data by api.js): 'visitor' = this network (IP) used today's
        // claims, even with a new wallet; 'wallet' or none (an older Worker) = this wallet already got its one
        set({ phase: 'funds', note: e?.data?.reason === 'visitor' ? 'faucet_used_here' : 'faucet_used', busy: false });
      }
      else if (isLogin(e)) {
        await wallet.refreshSession?.().catch(() => {});
        set({ phase: 'review', note: 'login', busy: false });
      } else set({ phase: 'funds', note: 'faucet_failed', errorCode: e?.code || 'unknown', busy: false });
      return;
    }
    if (dead) return;
    set({ faucetExplorer: safeExplorer(out?.explorer, out?.signature), funded: true });
    hooks.onFunds?.(ctl);
    // fresh tokens: order again (the server checks the balance before it builds the tx)
    try {
      await placeOrder();
      // the mint may not be visible to the balance check yet: wait a moment once more. Not after an order that was
      // signed and then refused for the balance (errorCode 'insufficient'): that would open a second signing window
      // the user did not ask for
      if (!dead && s.phase === 'funds' && s.errorCode !== 'insufficient') {
        await sleep(T.fundsRetryMs);
        if (dead) return;
        await placeOrder();
        // "not in your balance yet" only while it can still be on its way: an order refused at submit for the balance
        // (errorCode 'insufficient', funded cleared by settle) keeps the "not enough" line (g2 review r1 Minor 1)
        if (s.phase === 'funds' && s.errorCode !== 'insufficient') set({ note: 'faucet_wait' });
      }
    } finally {
      set({ busy: false });
    }
  }

  async function payAgain() {
    if (s.busy || dead) return;
    if (s.personal) {
      const why = nameProblem(s.personal.name);
      if (why) { set({ nameError: why }); return; }
    }
    set({ busy: true, order: null, serverPayouts: false, payouts: previewPayouts(product.priceUnits, product.splits), note: null, errorCode: null });
    try {
      const session = await wallet.ensureSession();
      if (dead) return;
      if (!session) { set({ phase: 'review', note: 'login' }); return; }
      await placeOrder();
    } finally {
      set({ busy: false });
    }
  }

  function stopForGood(phase) {
    dead = true;
    stopPolling();
    Object.assign(s, { phase, busy: false });
    emit();
  }

  /** Cancel button. Refused once a signed transaction may be on its way (signing · checking · slow) or after paid. */
  function cancel() {
    if (dead || ['checking', 'slow', 'signing', 'paid'].includes(s.phase)) return;
    dropOrder(s.order);
    stopForGood('cancelled');
  }

  /**
   * "Close". On a card still waiting for the chain (slow): stop asking here; a payment that lands is in the collection.
   * On a failed · expired · error card: put it away (an order still `created` is given back to the server).
   */
  function dismiss() {
    if (dead) return;
    if (s.phase === 'slow') { stopForGood('closed'); return; }
    if (!['failed', 'expired', 'error'].includes(s.phase)) return;
    dropOrder(s.order);
    stopForGood('dismissed');
  }

  function pause() {
    paused = true;
    stopPolling();
  }

  function resume() {
    paused = false;
    if (s.phase === 'checking' && !s.busy) schedulePoll();
  }

  return ctl;
}

// ---------------------------------------------------------------------------------------------------------------------
// What the card says and offers (pure, Node-tested)

/**
 * The status line of a checkout state → {key} (a page string), {error} (an error code for ui.errorText) or null.
 * warn = shown in the warning colour with role=alert.
 */
export function checkoutStatus(s) {
  switch (s.phase) {
    case 'connecting': return { key: 'checkout.connecting' };
    case 'ordering': return { key: 'checkout.ordering' };
    case 'faucet': return { key: 'checkout.faucetGetting' };
    case 'signing': return { key: 'checkout.signing' };
    case 'checking': return { key: 'checkout.checking' };
    case 'slow':
      if (s.note === 'login') return { key: 'checkout.slowLogin', warn: true };
      if (s.note === 'other_wallet') return { key: 'checkout.slowOtherWallet', warn: true };
      return { key: 'checkout.slow' };
    case 'funds':
      if (s.note === 'faucet_used') return { key: 'checkout.faucetUsed', warn: true };
      if (s.note === 'faucet_used_here') return { key: 'checkout.faucetUsedHere', warn: true };
      if (s.note === 'faucet_site_cap') return { key: 'checkout.faucetSiteCap', warn: true };
      if (s.note === 'faucet_failed') return { key: 'checkout.faucetFailed', warn: true };
      // test USDC arrived and the room is about to order again by itself: nothing for the user to press yet
      if (s.funded && s.busy && !s.note) return { key: 'checkout.fundedOrdering' };
      if (s.note === 'faucet_wait' || s.funded) return { key: 'checkout.faucetWait', warn: true };
      return { error: 'insufficient', warn: true };
    case 'failed': {
      const line = failLine(s.errorCode);
      if (line === 'changed') return { key: 'checkout.changed', warn: true };
      return { error: line || 'failed', warn: true };
    }
    case 'expired': return { error: 'expired', warn: true };
    case 'paid': return s.personal ? { key: 'checkout.personalPaid' } : null; // made to order: it is being made now
    case 'owned': return { error: 'owned' };
    case 'error': return { error: s.errorCode || 'unknown', warn: true };
    case 'review':
      if (s.note === 'rejected') return { key: 'checkout.rejected' };
      if (s.note === 'login') return { key: 'checkout.loginNeeded' };
      return null;
    default: return null;
  }
}

/**
 * The buttons of a checkout state, in order: [{id, primary?, disabled?}].
 * ids: cancel · confirm · faucet · checkAgain · close (slow: stop asking) · dismiss (failed · expired · error: close) ·
 *      payAgain · collection
 */
export function checkoutActions(s) {
  const busy = s.busy || ['connecting', 'ordering', 'faucet', 'signing', 'checking'].includes(s.phase);
  switch (s.phase) {
    case 'review':
    case 'connecting':
    case 'ordering':
    case 'signing':
      return [{ id: 'cancel', disabled: s.phase === 'signing' }, { id: 'confirm', primary: true, disabled: busy }];
    case 'funds':
    case 'faucet':
      // cancel stays on while test USDC is on its way or the room orders again by itself (no money of the user moves;
      // a late answer is dropped by the cancelled controller)
      // test USDC already sent in this attempt (or no more today): the next step is ordering again, not the faucet
      if (s.funded || s.note === 'faucet_wait') return [{ id: 'cancel', disabled: false }, { id: 'confirm', primary: true, disabled: busy }];
      return [{ id: 'cancel', disabled: false }, { id: 'faucet', primary: true, disabled: busy || ['faucet_used', 'faucet_used_here', 'faucet_site_cap'].includes(s.note) }];
    case 'slow':
      return [{ id: 'close', disabled: busy }, { id: 'checkAgain', disabled: busy }];
    case 'paid':
      return [{ id: 'collection', primary: true }];
    case 'owned':
      return [{ id: 'collection' }];
    case 'failed':
    case 'expired':
    case 'error': {
      // a failed order: only when its code says nothing can have moved (FAIL_LINE); never for a code it does not know
      const again = !NO_RETRY.includes(s.errorCode) && (s.phase !== 'failed' || failLine(s.errorCode) !== null);
      return again
        ? [{ id: 'dismiss', disabled: busy }, { id: 'payAgain', primary: true, disabled: busy }]
        : [{ id: 'dismiss', disabled: busy }];
    }
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The card (browser)

// a card that is put away: one line saying why (cancel = the user's choice; close = just closed, nothing was cancelled)
const GONE = { cancelled: 'checkout.cancelled', closed: 'checkout.closed', dismissed: 'checkout.dismissed' };

const DOT = '<svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true"><circle cx="5" cy="5" r="4" fill="currentColor"/></svg>';
// a language is named in itself (the buyer looks for their own)
const LANG_NAMES = { ko: '한국어', en: 'English', ja: '日本語' };

/**
 * The made-to-order fields (name · occasion · language). Made once per card and never redrawn — the card's other parts
 * are — so typing, an input method's composition and the focus survive every state change.
 */
function personalForm(co, { ui, tt }) {
  const { el } = ui;
  const id = `pz-${Math.random().toString(36).slice(2, 8)}`;
  const input = el('input', {
    class: 'checkout__name-input',
    id: `${id}-name`,
    type: 'text',
    maxLength: 40, // a little over NAME_MAX: the card says "12 at most" instead of cutting the name off
    autocomplete: 'off',
    placeholder: tt('personal.namePh'),
    value: co.state.personal.name,
    attrs: { spellcheck: 'false', autocapitalize: 'words', enterkeyhint: 'done', 'aria-describedby': `${id}-note` },
    oninput: () => co.setPersonal({ name: input.value }),
    onkeydown: (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      co.confirm();
    },
  });
  const note = el('p', { class: 'checkout__name-note', id: `${id}-note` });
  const radios = [];
  const group = (field, values, label) => el('div', { class: 'checkout__choices', attrs: { role: 'radiogroup', 'aria-label': label } },
    values.map((v) => {
      const r = el('input', { class: 'checkout__choice-input', type: 'radio', name: `${id}-${field}`, value: v, onchange: () => co.setPersonal({ [field]: v }) });
      radios.push({ r, field, v });
      return el('label', { class: 'checkout__choice' }, r, el('span', { text: field === 'lang' ? LANG_NAMES[v] : tt(`personal.occ.${v}`) }));
    }));
  // a heading <p>, not a <legend>: a legend sits in the border, outside the fieldset's grid
  const fieldset = el('fieldset', { class: 'checkout__personal', attrs: { 'aria-labelledby': `${id}-title` } },
    el('p', { class: 'checkout__personal-title', id: `${id}-title`, text: tt('personal.title') }),
    el('label', { class: 'checkout__label', attrs: { for: input.id }, text: tt('personal.name') }),
    input,
    note,
    el('span', { class: 'checkout__label', text: tt('personal.occasion') }),
    group('occasion', OCCASIONS, tt('personal.occasion')),
    el('span', { class: 'checkout__label', text: tt('personal.lang') }),
    group('lang', PERSONAL_LANGS, tt('personal.lang')),
    el('p', { class: 'checkout__fixed', text: tt('personal.fixed') }));
  return {
    el: fieldset,
    input,
    sync(s) {
      const p = s.personal;
      fieldset.disabled = !co.editable;
      if (input.value !== p.name) input.value = p.name;
      for (const { r, field, v } of radios) r.checked = p[field] === v;
      const err = s.nameError;
      note.textContent = tt(err ? `personal.err.${err}` : 'personal.nameHint', { max: NAME_MAX });
      note.classList.toggle('is-warn', !!err);
      note.setAttribute('role', err ? 'alert' : 'note');
      if (err) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    },
  };
}

/**
 * Draw the confirm card for a checkout and keep it in step with it.
 * @param {ReturnType<typeof createCheckout>} co
 * @param {{ui: object, tt: Function, me: () => Promise<object|null>, onCollection: () => void}} o
 * @returns {{el: HTMLElement, dispose: () => void}}
 */
export function renderCheckoutCard(co, { ui, tt, me, onCollection }) {
  const { el } = ui;
  const card = el('article', { class: 'checkout glass', dataset: { product: co.product.id }, attrs: { 'aria-label': tt('checkout.title') } });
  let limitText = null;
  let disposed = false;
  me?.().then((m) => {
    if (disposed || !m || !Number.isSafeInteger(m.dailyLimitUnits)) return;
    limitText = tt('checkout.limitLine', { limit: ui.fmt(m.dailyLimitUnits), spent: ui.fmt(m.spentTodayUnits ?? 0) });
    draw();
  }).catch(() => {});

  // made to order: its fields sit between the parts that are redrawn (display: contents), and are never redrawn
  const form = co.state.personal ? personalForm(co, { ui, tt }) : null;
  const top = el('div', { class: 'checkout__part' });
  const bottom = el('div', { class: 'checkout__part' });

  const ACTION = {
    cancel: { label: () => ui.t('common.cancel'), cls: 'btn--ghost', run: () => co.cancel() },
    dismiss: { label: () => ui.t('common.close'), cls: 'btn--ghost checkout__dismiss', run: () => co.dismiss() },
    close: { label: () => ui.t('common.close'), cls: 'btn--ghost checkout__close', run: () => co.dismiss() },
    confirm: {
      label: () => tt('checkout.confirm'),
      cls: 'checkout__go',
      run: () => {
        co.confirm();
        if (co.state.nameError && co.state.phase === 'review') form?.input.focus(); // the name needs a look first
      },
    },
    faucet: { label: () => tt('checkout.faucet'), cls: 'checkout__faucet', run: () => co.getFunds() },
    checkAgain: { label: () => tt('checkout.checkAgain'), cls: 'btn--ghost checkout__check', run: () => co.checkNow() },
    payAgain: { label: () => tt('checkout.payAgain'), cls: 'checkout__again', run: () => co.payAgain() },
    collection: { label: () => tt('checkout.toCollection'), cls: 'checkout__collection', run: () => onCollection() },
  };

  function draw() {
    const s = co.state;
    if (GONE[s.phase]) {
      card.className = `checkout checkout--${s.phase}`;
      card.removeAttribute('aria-busy');
      card.replaceChildren(el('p', { class: 'checkout__gone', text: tt(GONE[s.phase]) }));
      return;
    }
    const busy = s.busy || ['connecting', 'ordering', 'faucet', 'signing', 'checking'].includes(s.phase);
    card.className = `checkout glass checkout--${s.phase}${busy ? ' is-busy' : ''}`;
    card.setAttribute('aria-busy', String(busy));
    const total = s.order?.amountUnits ?? co.product.priceUnits;
    const rows = s.payouts.length
      ? el('ul', { class: 'checkout__split' }, s.payouts.map((p) => el('li', { class: 'checkout__row' },
        el('span', { class: 'checkout__who' },
          el('span', { class: 'checkout__role', text: roleName(ui, tt, p.role) }),
          p.name ? el('small', { class: 'checkout__name', text: p.name }) : null,
          p.wallet ? el('code', { class: 'checkout__addr', text: ui.shortAddr(p.wallet), attrs: { title: p.wallet } }) : null),
        el('span', { class: 'checkout__amount amount', text: ui.fmt(p.units) }))))
      : el('p', { class: 'checkout__hint', text: tt('checkout.splitLater') });
    const st = checkoutStatus(s);
    const status = st ? (st.key ? tt(st.key) : ui.errorText({ code: st.error }, tt)) : null;
    const tone = st?.warn ? ' is-warn' : '';
    const actions = checkoutActions(s).map((a) => {
      const def = ACTION[a.id];
      const cls = a.primary ? `btn--primary ${def.cls}` : def.cls.includes('btn--') ? def.cls : `btn--ghost ${def.cls}`;
      return el('button', { class: `btn ${cls}`, type: 'button', text: def.label(), disabled: a.disabled || undefined, onclick: def.run });
    });
    const explorer = s.phase === 'paid' ? s.order?.explorer : null;
    const paidFor = s.order?.personal || s.personal; // the server's copy when it sent one (another tab may have typed it)
    const made = s.personal && s.phase === 'paid'
      ? el('p', { class: 'checkout__made', text: tt('personal.summary', { name: cleanName(paidFor.name), occasion: tt(`personal.occ.${paidFor.occasion}`) }) })
      : null;
    if (form) {
      form.el.hidden = s.phase === 'paid';
      form.sync(s);
    }
    if (top.parentNode !== card) card.replaceChildren(...[top, form?.el, bottom].filter(Boolean));
    top.replaceChildren(
      el('header', { class: 'checkout__head' },
        el('span', { class: 'checkout__kicker', text: s.phase === 'paid' ? tt('checkout.done') : tt('checkout.title') }),
        el('span', { class: 'checkout__net' }, el('span', { class: 'checkout__dot', innerHTML: DOT }), 'DEVNET')),
      el('div', { class: 'checkout__product' },
        el('img', { class: 'checkout__thumb', src: co.product.image, alt: '', width: 56, height: 56 }),
        el('div', { class: 'checkout__what' },
          co.title ? el('strong', { class: 'checkout__title', text: co.title }) : null,
          el('span', { class: 'checkout__digital', text: ui.t('tag.digital') }))),
    );
    bottom.replaceChildren(...[
      made,
      el('div', { class: 'checkout__total' },
        el('span', { class: 'checkout__label', text: tt('checkout.total') }),
        el('span', { class: 'checkout__price amount', text: ui.fmtAmount(total) }), // the unit is the label next to it
        el('span', { class: 'checkout__token', text: ui.t('token.name') })),
      el('div', { class: 'checkout__to' }, el('span', { class: 'checkout__label', text: tt('checkout.recipients') }), rows),
      el('div', { class: 'checkout__limit' },
        el('span', { class: `tag tag--gold checkout__limit-tag${s.errorCode === 'over_limit' ? ' is-hit' : ''}`, text: ui.t('tag.limit') }),
        limitText ? el('span', { class: 'checkout__limit-line', text: limitText }) : null),
      status ? el('p', { class: `checkout__status${tone}`, attrs: { role: tone ? 'alert' : 'status' } },
        busy ? el('span', { class: 'checkout__spin', attrs: { 'aria-hidden': 'true' } }) : null, status) : null,
      s.faucetExplorer && s.phase !== 'paid'
        ? el('a', { class: 'checkout__link', href: s.faucetExplorer, target: '_blank', rel: 'noopener noreferrer', text: tt('checkout.faucetTx') })
        : null,
      explorer ? el('a', { class: 'checkout__link checkout__explorer', href: explorer, target: '_blank', rel: 'noopener noreferrer', text: ui.t('common.explorer') }) : null,
      s.phase === 'review' && !s.note ? el('p', { class: 'checkout__approve', text: tt('checkout.approveNote') }) : null,
      actions.length ? el('div', { class: 'checkout__actions' }, actions) : null,
    ].filter(Boolean)); // replaceChildren would print a null as the text "null"
  }

  const off = co.subscribe(draw);
  draw();
  return {
    el: card,
    /** Redraw now (e.g. after the page changed co.title for a new language). */
    draw,
    dispose() {
      disposed = true;
      off();
    },
  };
}

/** Role label; a row the server could not match to a split ('unknown') is just "recipient" (no internal names shown). */
function roleName(ui, tt, role) {
  const key = `role.${role}`;
  const text = ui.t(key);
  return text === key ? tt('checkout.recipient') : text;
}
