// Browser demo wallet — devnet only, so judges can try a purchase without Phantom.
// The Ed25519 key lives only in this browser: localStorage['solive.demoWallet'] = {v, cluster:'devnet', address, seed}
// (seed = the 32-byte private key, base64). forget() deletes it.
//
// Every signature goes through a confirmation first (ui.sheet: item · amount · recipients, or the login message).
// signTransaction needs ctx (what the sheet shows); without title · amountUnits · payouts it is refused with
// code 'missing_context' before anything is decoded or shown — the sheet never runs without item and recipients.
// Before asking, the transaction is decoded and checked against what the sheet will show:
//   - the fee payer is not this wallet (the platform pays fees and rent; a priority fee would otherwise be hidden SOL);
//   - only token transferChecked (authority = this wallet, from this wallet's token account, 6 decimals),
//     associated-token-account creation (not paid by this wallet), memo and compute-budget instructions;
//   - the transfers are exactly one per payout row (recipient token account of that wallet, units),
//     and they add up to ctx.amountUnits;
//   - with ctx.mint (the hub fills it from GET /api/config): every transfer moves that token ("test USDC · devnet").
// Anything else is refused with code 'tx_mismatch' and the user is never asked to approve it.
//
//   createDemoWallet({ storage, confirm }) → { connect, signTransaction(txB64, ctx), signMessage(text), disconnect,
//                                              forget, hasKey, address }
//   ctx = { title, amountUnits, payouts:[{role, name, wallet, units}], mint? }   (POST /api/orders response + product title)

import {
  createKeyPairFromPrivateKeyBytes, getAddressEncoder, getAddressFromPublicKey, getBase64Decoder, getBase64Encoder,
  getCompiledTransactionMessageDecoder, getProgramDerivedAddress, getTransactionDecoder, getTransactionEncoder,
  getUtf8Encoder, partiallySignTransaction, signBytes,
} from '@solana/kit';
import { MEMO_PROGRAM_ADDRESS } from '@solana-program/memo';
import { el, fmt, sheet, shortAddr, t } from '../ui.js';

export const DEMO_KEY = 'solive.demoWallet';

const TOKEN_PROGRAMS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const MEMO_PROGRAMS = new Set([MEMO_PROGRAM_ADDRESS, 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo']);
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const TRANSFER_CHECKED = 12;
const DECIMALS = 6;

const fail = (code, message) => Object.assign(new Error(message || code), { name: 'WalletError', code });
const b64ToBytes = (s) => getBase64Encoder().encode(s);
const bytesToB64 = (b) => getBase64Decoder().decode(b);

async function ataOf(owner, tokenProgram, mint) {
  const enc = getAddressEncoder();
  const [pda] = await getProgramDerivedAddress({
    programAddress: ATA_PROGRAM,
    seeds: [enc.encode(owner), enc.encode(tokenProgram), enc.encode(mint)],
  });
  return pda;
}

function readU64(bytes, offset) {
  let v = 0n;
  for (let i = 7; i >= 0; i -= 1) v = (v << 8n) | BigInt(bytes[offset + i]);
  return v;
}

/** Decode the wire tx and list what it moves out of `me`. Throws tx_mismatch on anything unexpected. */
async function readTransfers(tx, me) {
  if (!(me in tx.signatures)) throw fail('tx_mismatch', 'this wallet is not a signer of the transaction');
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  const keys = msg.staticAccounts || [];
  if (keys[0] === me) throw fail('tx_mismatch', 'fee payer is this wallet');
  const at = (i) => keys[i]; // accounts from lookup tables stay undefined → refused below
  const transfers = [];
  for (const ix of msg.instructions || []) {
    const program = at(ix.programAddressIndex);
    const data = ix.data || new Uint8Array(0);
    const accts = (ix.accountIndices || []).map(at);
    if (TOKEN_PROGRAMS.has(program)) {
      if (data[0] !== TRANSFER_CHECKED || data.length !== 10) throw fail('tx_mismatch', 'token instruction other than transferChecked');
      const [source, mint, destination, authority] = accts;
      if (authority !== me) throw fail('tx_mismatch', 'transfer authority is not this wallet');
      if (!source || !mint || !destination) throw fail('tx_mismatch', 'transfer accounts unreadable');
      const decimals = data[9];
      if (decimals !== DECIMALS) throw fail('tx_mismatch', 'unexpected token decimals');
      const units = readU64(data, 1);
      if (units > BigInt(Number.MAX_SAFE_INTEGER)) throw fail('tx_mismatch', 'amount too large');
      transfers.push({ program, source, mint, destination, units: Number(units) });
    } else if (program === ATA_PROGRAM) {
      if (!(data.length === 0 || data[0] === 0 || data[0] === 1)) throw fail('tx_mismatch', 'unexpected token-account instruction');
      if (accts[0] === me) throw fail('tx_mismatch', 'token account rent would be paid by this wallet');
    } else if (MEMO_PROGRAMS.has(program) || program === COMPUTE_BUDGET) {
      // memo / priority fee: moves nothing out of this wallet
    } else {
      throw fail('tx_mismatch', 'unexpected instruction');
    }
  }
  if (transfers.length) {
    const { program, mint } = transfers[0];
    const myAta = await ataOf(me, program, mint);
    for (const tr of transfers) {
      if (tr.program !== program || tr.mint !== mint) throw fail('tx_mismatch', 'more than one token in the transaction');
      if (tr.source !== myAta) throw fail('tx_mismatch', 'transfer source is not this wallet’s token account');
    }
  }
  return transfers;
}

/** ctx must carry what the sheet shows: product title, total and the payout rows. */
function requireContext(ctx) {
  const ok = ctx && typeof ctx.title === 'string' && ctx.title.trim()
    && ctx.amountUnits !== undefined && ctx.amountUnits !== null && Number.isSafeInteger(Number(ctx.amountUnits))
    && Array.isArray(ctx.payouts) && ctx.payouts.length > 0;
  if (!ok) throw fail('missing_context', 'signTransaction(txB64, {title, amountUnits, payouts}) — order details are required');
}

/** Match the decoded transfers to ctx (what the sheet shows). → recipients for the sheet. */
async function matchContext(transfers, ctx) {
  const total = transfers.reduce((s, tr) => s + tr.units, 0);
  const rows = ctx.payouts.filter((p) => Number(p?.units) > 0);
  if (rows.length !== transfers.length || rows.length === 0) throw fail('tx_mismatch', 'number of transfers differs from the payouts');
  const { program, mint } = transfers[0];
  if (ctx.mint && mint !== String(ctx.mint)) throw fail('tx_mismatch', 'token mint is not test USDC');
  const left = transfers.map((tr) => `${tr.destination}:${tr.units}`);
  for (const p of rows) {
    const ata = await ataOf(String(p.wallet), program, mint).catch(() => null);
    const i = ata ? left.indexOf(`${ata}:${Number(p.units)}`) : -1;
    if (i < 0) throw fail('tx_mismatch', 'a payout row is not in the transaction');
    left.splice(i, 1);
  }
  if (Number(ctx.amountUnits) !== total) throw fail('tx_mismatch', 'total differs from the transfers');
  return {
    totalUnits: total,
    recipients: rows.map((p) => ({ role: p.role ?? null, name: p.name ?? null, wallet: String(p.wallet), units: Number(p.units) })),
  };
}

/** Default confirmation: ui.sheet with item · amount · recipients (or the message text). → true when approved. */
export async function confirmWithSheet(summary) {
  const row = (label, ...value) => el('div', { class: 'sign__row' }, el('dt', { text: label }), el('dd', {}, ...value));
  let body;
  if (summary.kind === 'message') {
    body = el('div', { class: 'sign' },
      el('p', { class: 'sign__label', text: t('sign.message') }),
      el('pre', { class: 'sign__message', text: summary.text }),
      el('p', { class: 'sign__note', text: t('sign.demoNote') }));
  } else {
    const who = (r) => (r.role && t(`role.${r.role}`) !== `role.${r.role}` ? t(`role.${r.role}`) : r.name || '');
    body = el('div', { class: 'sign' },
      el('dl', { class: 'sign__list' },
        row(t('sign.product'), summary.title),
        row(t('sign.total'), el('strong', { class: 'sign__total', text: fmt(summary.totalUnits) })),
        row(t('sign.to'), el('ul', { class: 'sign__recipients' }, summary.recipients.map((r) => el('li', {},
          el('span', { class: 'sign__who' }, who(r), el('small', { text: shortAddr(r.wallet), attrs: { title: r.wallet } })),
          el('span', { class: 'sign__amount', text: fmt(r.units) }))))),
        row(t('sign.network'), t('token.name'))),
      el('p', { class: 'sign__note', text: t('sign.demoNote') }));
  }
  const answer = await sheet({
    title: t('sign.title'),
    body,
    className: 'sheet--sign',
    actions: [
      { label: t('common.cancel'), value: false },
      { label: t('sign.approve'), value: true, primary: true },
    ],
  });
  return answer === true;
}

/**
 * @param {{storage?: Storage, confirm?: (summary) => Promise<boolean>}} [deps]
 *   storage defaults to window.localStorage (looked up when used), confirm to the ui.sheet confirmation.
 */
export function createDemoWallet({ storage, confirm = confirmWithSheet } = {}) {
  const store = () => storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  let keyPair = null;
  let address = null;
  let connected = false;
  let loading = null; // the key being made or read — two connect() calls at once share it
  let generation = 0; // bumped by forget(): a key still being made for the old wallet is dropped

  function readSaved() {
    let raw = null;
    try {
      raw = store()?.getItem(DEMO_KEY);
    } catch { /* storage blocked */ }
    if (!raw) return null;
    try {
      const saved = JSON.parse(raw);
      const seed = b64ToBytes(saved.seed);
      return saved.cluster === 'devnet' && seed.length === 32 ? seed : null;
    } catch {
      return null;
    }
  }

  function load() {
    if (keyPair) return Promise.resolve();
    loading ??= makeKey().finally(() => { loading = null; });
    return loading;
  }

  async function makeKey() {
    const gen = generation;
    let seed = readSaved();
    const fresh = !seed;
    if (fresh) seed = globalThis.crypto.getRandomValues(new Uint8Array(32));
    const kp = await createKeyPairFromPrivateKeyBytes(seed);
    const addr = await getAddressFromPublicKey(kp.publicKey);
    if (gen !== generation) {
      seed.fill(0);
      throw fail('not_connected', 'demo wallet was deleted while connecting');
    }
    if (fresh) {
      try {
        store()?.setItem(DEMO_KEY, JSON.stringify({ v: 1, cluster: 'devnet', address: addr, seed: bytesToB64(seed), createdAt: new Date().toISOString() }));
      } catch { /* storage blocked: the wallet still works until the page is closed */ }
    }
    seed.fill(0);
    keyPair = kp;
    address = addr;
  }

  function requireConnected() {
    if (!connected || !keyPair) throw fail('not_connected', 'demo wallet is not connected');
  }

  return {
    kind: 'demo',
    get address() { return connected ? address : null; },
    hasKey: () => readSaved() !== null,

    async connect() {
      await load();
      connected = true;
      return { address };
    },

    async signTransaction(txB64, ctx) {
      requireConnected();
      requireContext(ctx);
      let tx;
      try {
        tx = getTransactionDecoder().decode(b64ToBytes(txB64));
      } catch {
        throw fail('tx_mismatch', 'not a transaction');
      }
      const transfers = await readTransfers(tx, address);
      const shown = await matchContext(transfers, ctx);
      const ok = await confirm({ kind: 'transaction', title: ctx.title, network: 'devnet', ...shown });
      if (!ok) throw fail('rejected', 'user cancelled');
      requireConnected(); // forgotten while the sheet was open
      const signed = await partiallySignTransaction([keyPair], tx);
      return bytesToB64(getTransactionEncoder().encode(signed));
    },

    async signMessage(text) {
      requireConnected();
      const ok = await confirm({ kind: 'message', text: String(text) });
      if (!ok) throw fail('rejected', 'user cancelled');
      requireConnected();
      const sig = await signBytes(keyPair.privateKey, getUtf8Encoder().encode(String(text)));
      return bytesToB64(sig);
    },

    async disconnect() {
      connected = false;
    },

    /** Delete the key from this browser. The wallet's devnet tokens and purchases cannot be recovered afterwards. */
    forget() {
      try {
        store()?.removeItem(DEMO_KEY);
      } catch { /* ignore */ }
      generation += 1;
      loading = null;
      keyPair = null;
      address = null;
      connected = false;
    },
  };
}

/** The app's demo wallet (window.localStorage + ui.sheet). */
export const demoWallet = createDemoWallet();
