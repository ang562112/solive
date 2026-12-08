// Order payment transaction (devnet tUSDC). The server builds it, the buyer's wallet only adds its signature.
//   buildOrderTx     → create-idempotent token accounts the payees lack (paid by the platform)
//                      → one transferChecked per payout row (buyer → payee, decimals 6) → memo "solive:<orderId>".
//                      Fee payer = platform; only the platform signs here. msgHash = sha256 hex of the message bytes.
//   acceptSignedTx   → the wallet's bytes must carry exactly that message, a valid buyer signature and our signature.
//   submitAndConfirm → send once and poll the signature status until confirmed / failed / timeout
//                      (a preflight refusal is only "failed" once no copy of the same transaction is found on chain;
//                      "failed" never means "can no longer land" — see submitAndConfirm).
// Uses only WebCrypto and kit (no Node built-ins), so the same code runs in the Worker and in Node scripts.
import {
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
  SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED,
  SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND,
  appendTransactionMessageInstructions,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getPublicKeyFromAddress,
  getSignatureFromTransaction,
  getTransactionDecoder,
  isAddress,
  isSolanaError,
  partiallySignTransactionMessageWithSigners,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  verifySignature,
} from '@solana/kit';
import {
  TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
} from '@solana-program/token';
import { LEGACY_MEMO_PROGRAM_ADDRESS_V3, getAddMemoInstruction } from '@solana-program/memo';

/** Standard SPL Memo v2 (R17): RPC jsonParsed and Explorer show its text. The memo package's default is a newer program. */
export const MEMO_PROGRAM = LEGACY_MEMO_PROGRAM_ADDRESS_V3;
export const MEMO_PREFIX = 'solive:';
const ORDER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Memo text of an order. */
export function orderMemo(orderId) {
  return `${MEMO_PREFIX}${orderId}`;
}

/** Associated token account of `owner` for `mint` (classic token program). */
export async function tokenAccountOf(owner, mint) {
  const [ata] = await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  return ata;
}

/**
 * The token accounts an order pays from and to — what buildOrderTx puts in the transaction and what
 * verifyConfirmedTx expects later: `{ buyerAta, expected: [{ wallet, ata, units }] }` in payout order.
 */
export async function orderAccounts({ mint, buyer, payouts }) {
  const buyerAta = await tokenAccountOf(buyer, mint);
  const expected = [];
  for (const p of payouts) expected.push({ wallet: p.wallet, ata: await tokenAccountOf(p.wallet, mint), units: p.units });
  return { buyerAta, expected };
}

function checkOrderInput({ cfg, platformSigner, buyer, orderId, payouts }) {
  if (!cfg?.mint) throw new Error('MINT is not set (run scripts/devnet-setup.mjs first)');
  if (!platformSigner?.address) throw new Error('platformSigner is missing');
  if (typeof orderId !== 'string' || !ORDER_ID_RE.test(orderId)) throw new Error('orderId must be 1-64 characters of A-Z a-z 0-9 _ -');
  if (typeof buyer !== 'string' || !isAddress(buyer)) throw new Error('buyer is not a Solana address');
  if (buyer === platformSigner.address) throw new Error('buyer cannot be the platform (fee payer)');
  if (!Array.isArray(payouts) || payouts.length === 0) throw new Error('at least one payout row is needed');
  for (const p of payouts) {
    if (typeof p?.wallet !== 'string' || !isAddress(p.wallet)) throw new Error('payout wallet is not a Solana address');
    if (!Number.isSafeInteger(p.units) || p.units <= 0) throw new Error('payout units must be a positive integer');
  }
}

/**
 * Build the order transaction, signed by the platform only.
 * @param {{ rpc: any, cfg: { mint: string, decimals: number }, platformSigner: import('@solana/kit').TransactionSigner,
 *   buyer: string, orderId: string, payouts: { wallet: string, units: number }[],
 *   blockhash?: { blockhash: string, lastValidBlockHeight: bigint|number } }} args
 * @returns {Promise<{ txB64: string, msgHash: string, lastValidBlockHeight: bigint, signature: string,
 *   buyerAta: string, expected: { wallet: string, ata: string, units: number }[] }>}
 *   `signature` is the transaction id (the platform's fee-payer signature), known before the buyer signs.
 */
export async function buildOrderTx({ rpc, cfg, platformSigner, buyer, orderId, payouts, blockhash }) {
  checkOrderInput({ cfg, platformSigner, buyer, orderId, payouts });
  const { mint, decimals } = cfg;
  const { buyerAta, expected } = await orderAccounts({ mint, buyer, payouts });

  // Payee token accounts that do not exist yet get a create-idempotent paid by the platform (once per account).
  // "Exists" means owned by the token program: an address someone only sent SOL to is a system account with no
  // data, and the transfer into it would fail; create-idempotent turns such a pre-funded address into the account.
  const payees = new Map(expected.map((e) => [e.ata, e.wallet]));
  const [lifetime, ...exists] = await Promise.all([
    blockhash ?? rpc.getLatestBlockhash({ commitment: 'confirmed' }).send().then((r) => r.value),
    ...[...payees.keys()].map(async (ata) => {
      const { value } = await rpc
        .getAccountInfo(ata, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 0 } })
        .send();
      return [ata, value != null && value.owner === TOKEN_PROGRAM_ADDRESS];
    }),
  ]);
  const creates = exists
    .filter(([, found]) => !found)
    .map(([ata]) =>
      getCreateAssociatedTokenIdempotentInstruction({ payer: platformSigner, ata, owner: payees.get(ata), mint }),
    );

  const authority = createNoopSigner(buyer); // the buyer's wallet signs later
  const transfers = expected.map((e) =>
    getTransferCheckedInstruction({ source: buyerAta, mint, destination: e.ata, authority, amount: BigInt(e.units), decimals }),
  );
  const memo = getAddMemoInstruction({ memo: orderMemo(orderId) }, { programAddress: MEMO_PROGRAM });

  const { blockhash: hash, lastValidBlockHeight } = lifetime;
  const life = { blockhash: hash, lastValidBlockHeight: BigInt(lastValidBlockHeight) };
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(platformSigner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(life, m),
    (m) => appendTransactionMessageInstructions([...creates, ...transfers, memo], m),
  );
  const tx = await partiallySignTransactionMessageWithSigners(message);
  return {
    txB64: getBase64EncodedWireTransaction(tx),
    msgHash: await sha256Hex(tx.messageBytes),
    lastValidBlockHeight: life.lastValidBlockHeight,
    signature: getSignatureFromTransaction(tx),
    buyerAta,
    expected,
  };
}

/**
 * Check the transaction the buyer's wallet sent back.
 * @returns {Promise<{ ok: true, wire: string, signature: string }
 *   | { ok: false, reason: 'message_changed'|'buyer_signature_missing'|'buyer_signature_invalid'|'platform_signature_invalid' }>}
 *   message_changed also covers bytes that are not a transaction at all.
 *   platform_signature_invalid: our own fee-payer signature was removed or altered (the network would refuse it).
 */
export async function acceptSignedTx({ txB64Signed, msgHash, buyer }) {
  let tx;
  try {
    tx = getTransactionDecoder().decode(getBase64Encoder().encode(String(txB64Signed ?? '')));
  } catch {
    return refuse('message_changed');
  }
  if (typeof msgHash !== 'string' || (await sha256Hex(tx.messageBytes)) !== msgHash.toLowerCase()) return refuse('message_changed');

  if (typeof buyer !== 'string' || !isAddress(buyer) || !Object.hasOwn(tx.signatures, buyer) || !tx.signatures[buyer]) {
    return refuse('buyer_signature_missing');
  }
  if (!(await signatureValid(buyer, tx.signatures[buyer], tx.messageBytes))) return refuse('buyer_signature_invalid');
  for (const [signer, sig] of Object.entries(tx.signatures)) {
    if (signer === buyer) continue;
    if (!sig || !(await signatureValid(signer, sig, tx.messageBytes))) return refuse('platform_signature_invalid');
  }
  return { ok: true, wire: getBase64EncodedWireTransaction(tx), signature: getSignatureFromTransaction(tx) };
}

/**
 * Send the signed transaction once and wait for `confirmed`.
 * - A preflight refusal (simulation failed, e.g. expired blockhash or not enough tUSDC) means *this* send did not
 *   reach the chain. The same signed bytes (same signature) may have been sent before, though — a retry after a lost
 *   response, or the wallet broadcasting too — and a resend after expiry is answered BlockhashNotFound even when the
 *   first copy landed (the node checks the blockhash age before the status cache). So it looks the signature up,
 *   transaction history included, before answering: found → it follows that copy like a normal send;
 *   not found → failed with the refusal.
 * - "Already processed" (same transaction sent before) is not a failure: it keeps polling.
 * - Any other send error (network, HTTP 429/5xx, node trouble) may still have delivered it → keeps polling.
 * - An error status is final only at `confirmed` or above (a `processed` result can sit on a minority fork).
 * @returns {Promise<{ signature: string, status: 'confirmed'|'failed'|'timeout',
 *   err?: { code: 'tx_error'|'preflight_failed'|'blockhash_not_found'|'send_error', message: string, detail?: any, logs?: string[] } }>}
 *   `err` is JSON-safe (no bigint). On timeout it is only set when the send itself threw (refusal or send error).
 *   What `failed` guarantees: no *successful* copy of this transaction was seen when it answered (`tx_error`: a copy
 *   landed and failed on chain; a refusal: no copy was found at all). It does not say the bytes can never land:
 *   - `blockhash_not_found` only means the node that answered does not know the blockhash. Usually it has expired, but
 *     a node lagging behind the one that handed it out answers the same while the blockhash is still valid.
 *   - after `preflight_failed` the blockhash may also still be valid.
 *   Either way the same signed bytes could still land if someone sends them again before lastValidBlockHeight. Callers
 *   that must be sure check `getBlockHeight() > lastValidBlockHeight` with no status for the signature first (R20 ④).
 *   `timeout` never means "not sent" (30 s is shorter than a blockhash's life): look the signature up later.
 */
export async function submitAndConfirm({ rpc, wire, timeoutMs = 30_000, pollMs = 1_000 }) {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
  const signature = getSignatureFromTransaction(tx);
  const deadline = Date.now() + timeoutMs;
  let sendErr; // the send threw and it is unknown whether the transaction went out
  let refused = null; // preflight refused this send; an earlier copy of the same transaction may still be on chain
  try {
    await rpc.sendTransaction(wire, { encoding: 'base64', preflightCommitment: 'confirmed' }).send();
  } catch (e) {
    refused = preflightRefusal(e);
    if (!refused && !alreadyProcessed(e)) sendErr = { code: 'send_error', message: describe(e) };
  }
  let seen = false; // some copy of the transaction has shown up in a status lookup
  for (;;) {
    try {
      // After a refusal, an earlier copy may be older than the node's recent-status cache: search the history too.
      const lookup = refused
        ? rpc.getSignatureStatuses([signature], { searchTransactionHistory: true })
        : rpc.getSignatureStatuses([signature]);
      const { value } = await lookup.send();
      const st = value?.[0] ?? null;
      if (st) seen = true;
      if (refused && !seen) return { signature, status: 'failed', err: refused };
      if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) {
        if (st.err) {
          return { signature, status: 'failed', err: { code: 'tx_error', message: 'transaction failed on chain', detail: jsonSafe(st.err) } };
        }
        return { signature, status: 'confirmed' };
      }
    } catch {
      // status lookup failed (network): try again until the deadline
    }
    const left = deadline - Date.now();
    if (left <= 0) {
      const err = refused ?? sendErr;
      return err ? { signature, status: 'timeout', err } : { signature, status: 'timeout' };
    }
    await sleep(Math.min(pollMs, left));
  }
}

// ---- helpers -----------------------------------------------------------------------------------------------------

function refuse(reason) {
  return { ok: false, reason };
}

async function signatureValid(signer, signature, messageBytes) {
  try {
    return await verifySignature(await getPublicKeyFromAddress(signer), signature, messageBytes);
  } catch {
    return false;
  }
}

/** sha256 of bytes as lowercase hex (WebCrypto: works in the Worker and in Node). */
export async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let hex = '';
  for (const b of digest) hex += b.toString(16).padStart(2, '0');
  return hex;
}

function errorChain(e) {
  const out = [];
  for (let cur = e; cur && out.length < 5; cur = cur.cause) out.push(cur);
  return out;
}

// kit turns a JSON-RPC -32002 (preflight failure) into a SolanaError whose context holds logs / accounts /
// unitsConsumed and whose `cause` is the transaction error (data.err is moved out of the context): read the cause.
function alreadyProcessed(e) {
  return errorChain(e).some((c) => isSolanaError(c, SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED));
}

/** Preflight (simulation) refusal → err object; anything else → null. */
function preflightRefusal(e) {
  if (!isSolanaError(e, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE) || alreadyProcessed(e)) return null;
  const expired = errorChain(e).some((c) => isSolanaError(c, SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND));
  const logs = Array.isArray(e.context?.logs) ? e.context.logs.filter((l) => typeof l === 'string').slice(-8) : [];
  return {
    code: expired ? 'blockhash_not_found' : 'preflight_failed',
    message: describe(e),
    // the transaction error's kit context: { __code } plus e.g. { code, index } for a custom program error
    detail: isSolanaError(e.cause) ? jsonSafe(e.cause.context) : null,
    logs,
  };
}

function describe(e) {
  const msg = e?.message || String(e);
  const cause = e?.cause?.message;
  return cause && cause !== msg ? `${msg} (${cause})` : msg;
}

/** Drop bigint (kit returns u64 as bigint) so the value can go into JSON / D1. */
function jsonSafe(v) {
  if (v === undefined) return null;
  return JSON.parse(
    JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? (x <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(x) : x.toString()) : x)),
  );
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
