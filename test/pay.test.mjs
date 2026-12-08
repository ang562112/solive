// Task 3: order transaction (src/worker/solana/pay.js). No network: the rpc is a stand-in for
// getAccountInfo / getLatestBlockhash / sendTransaction / getSignatureStatuses. Keys are throwaway test keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
  SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND,
  SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE,
  decompileTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getPublicKeyFromAddress,
  getSignatureFromTransaction,
  getSolanaErrorFromJsonRpcError,
  getTransactionDecoder,
  partiallySignTransaction,
  signBytes,
  verifySignature,
} from '@solana/kit';
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  AssociatedTokenInstruction,
  TOKEN_PROGRAM_ADDRESS,
  TokenInstruction,
  findAssociatedTokenPda,
  identifyAssociatedTokenInstruction,
  identifyTokenInstruction,
  parseCreateAssociatedTokenIdempotentInstruction,
  parseTransferCheckedInstruction,
} from '@solana-program/token';
import { LEGACY_MEMO_PROGRAM_ADDRESS_V3, parseAddMemoInstruction } from '@solana-program/memo';

import { MEMO_PROGRAM, acceptSignedTx, buildOrderTx, submitAndConfirm } from '../src/worker/solana/pay.js';
import { MEMO_V2_PROGRAM } from '../src/worker/solana/verify.js';
import { readSolanaConfig } from '../src/worker/solana/config.js';

const addr = async () => (await generateKeyPairSigner()).address;
const ataOf = async (owner, mint) => (await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
const sha256hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
const SYSTEM_PROGRAM = '11111111111111111111111111111111';

/**
 * rpc stand-in. `missing` = token account addresses that do not exist yet; `lamportsOnly` = addresses someone sent
 * SOL to before the token account was made (a system-owned account with no data, not a token account).
 */
function fakeRpc({ blockhash, lastValidBlockHeight = 1234n, missing = new Set(), lamportsOnly = new Set() }) {
  const calls = { getAccountInfo: [], getLatestBlockhash: 0 };
  const account = (address) => {
    if (missing.has(address)) return null;
    if (lamportsOnly.has(address)) return { data: ['', 'base64'], executable: false, lamports: 1_000_000n, owner: SYSTEM_PROGRAM, space: 0n };
    return { data: ['', 'base64'], executable: false, lamports: 2039280n, owner: TOKEN_PROGRAM_ADDRESS, space: 165n };
  };
  return {
    calls,
    getAccountInfo(address) {
      calls.getAccountInfo.push(address);
      return { send: async () => ({ context: { slot: 1n }, value: account(address) }) };
    },
    getLatestBlockhash() {
      calls.getLatestBlockhash += 1;
      return { send: async () => ({ context: { slot: 1n }, value: { blockhash, lastValidBlockHeight } }) };
    },
  };
}

/** Platform, buyer, two demo creators, a mint and the three payout rows of a 10 tUSDC product (70 / 25 / 5). */
async function setup() {
  const platform = await generateKeyPairSigner();
  const buyer = await generateKeyPairSigner();
  const original = await addr();
  const voice = await addr();
  const mint = await addr();
  const blockhash = await addr(); // any 32-byte base58 value
  const cfg = readSolanaConfig({ CLUSTER: 'devnet', MINT: mint, PLATFORM_ADDR: platform.address });
  const payouts = [
    { wallet: original, units: 7_000_000 },
    { wallet: voice, units: 2_500_000 },
    { wallet: platform.address, units: 500_000 },
  ];
  return { platform, buyer, original, voice, mint, blockhash, cfg, payouts };
}

function decode(txB64) {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(txB64));
  const message = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(tx.messageBytes));
  return { tx, message };
}

async function signAsBuyer(txB64, buyer) {
  const { tx } = decode(txB64);
  return getBase64EncodedWireTransaction(await partiallySignTransaction([buyer.keyPair], tx));
}

test('3 payouts → transferChecked ×3 (7000000 / 2500000 / 500000), memo solive:o1, fee payer = platform', async () => {
  const s = await setup();
  const rpc = fakeRpc({ blockhash: s.blockhash });
  const out = await buildOrderTx({ rpc, cfg: s.cfg, platformSigner: s.platform, buyer: s.buyer.address, orderId: 'o1', payouts: s.payouts });

  assert.equal(typeof out.txB64, 'string');
  assert.equal(out.lastValidBlockHeight, 1234n);
  const { tx, message } = decode(out.txB64);
  assert.equal(out.msgHash, sha256hex(tx.messageBytes));
  assert.equal(message.feePayer.address, s.platform.address);
  assert.equal(message.lifetimeConstraint.blockhash, s.blockhash);

  const buyerAta = await ataOf(s.buyer.address, s.mint);
  const transfers = message.instructions.filter(
    (ix) => ix.programAddress === TOKEN_PROGRAM_ADDRESS && identifyTokenInstruction(ix) === TokenInstruction.TransferChecked,
  );
  assert.equal(transfers.length, 3);
  const parsed = transfers.map(parseTransferCheckedInstruction);
  assert.deepEqual(parsed.map((p) => p.data.amount), [7_000_000n, 2_500_000n, 500_000n]);
  for (const [i, p] of parsed.entries()) {
    assert.equal(p.data.decimals, 6);
    assert.equal(p.accounts.source.address, buyerAta);
    assert.equal(p.accounts.mint.address, s.mint);
    assert.equal(p.accounts.destination.address, await ataOf(s.payouts[i].wallet, s.mint));
    assert.equal(p.accounts.authority.address, s.buyer.address);
  }

  const memos = message.instructions.filter((ix) => ix.programAddress === LEGACY_MEMO_PROGRAM_ADDRESS_V3);
  assert.equal(memos.length, 1, 'memo goes to the standard SPL Memo program (R17)');
  assert.equal(parseAddMemoInstruction(memos[0]).data.memo, 'solive:o1');
  assert.equal(message.instructions.at(-1), memos[0], 'memo comes last');
  assert.equal(message.instructions.length, 4, 'every recipient account exists → no create instruction');

  // Only the platform has signed: its signature is valid, the buyer slot is empty.
  assert.equal(tx.signatures[s.buyer.address], null);
  const platformSig = tx.signatures[s.platform.address];
  assert.ok(platformSig);
  assert.equal(await verifySignature(await getPublicKeyFromAddress(s.platform.address), platformSig, tx.messageBytes), true);
  assert.equal(out.signature, getSignatureFromTransaction(tx), 'the transaction id is known before sending');
});

test('one recipient token account missing → exactly one create-idempotent, paid by the platform, before the transfers', async () => {
  const s = await setup();
  const voiceAta = await ataOf(s.voice, s.mint);
  const rpc = fakeRpc({ blockhash: s.blockhash, missing: new Set([voiceAta]) });
  const out = await buildOrderTx({ rpc, cfg: s.cfg, platformSigner: s.platform, buyer: s.buyer.address, orderId: 'o1', payouts: s.payouts });
  const { message } = decode(out.txB64);

  const creates = message.instructions.filter(
    (ix) => ix.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS
      && identifyAssociatedTokenInstruction(ix) === AssociatedTokenInstruction.CreateAssociatedTokenIdempotent,
  );
  assert.equal(creates.length, 1);
  const c = parseCreateAssociatedTokenIdempotentInstruction(creates[0]);
  assert.equal(c.accounts.payer.address, s.platform.address);
  assert.equal(c.accounts.ata.address, voiceAta);
  assert.equal(c.accounts.owner.address, s.voice);
  assert.equal(c.accounts.mint.address, s.mint);
  assert.equal(message.instructions[0], creates[0]);
  assert.equal(message.instructions.length, 5);
  // the existence check looked at every recipient token account (not the buyer's)
  assert.equal(new Set(rpc.calls.getAccountInfo).size, 3);
});

test('every recipient account missing → 3 creates + 3 transfers + memo still fit in one transaction', async () => {
  const s = await setup();
  const missing = new Set(await Promise.all(s.payouts.map((p) => ataOf(p.wallet, s.mint))));
  const out = await buildOrderTx({
    rpc: fakeRpc({ blockhash: s.blockhash, missing }), cfg: s.cfg, platformSigner: s.platform, buyer: s.buyer.address, orderId: 'o_0123456789abcdef0123456789abcdef', payouts: s.payouts,
  });
  const { message } = decode(out.txB64);
  assert.equal(message.instructions.length, 7);
  assert.ok(Buffer.from(out.txB64, 'base64').length <= 1232, 'within the 1232-byte packet limit');
});

test('a recipient address that only holds SOL (system-owned, not a token account) still gets a create-idempotent', async () => {
  const s = await setup();
  const voiceAta = await ataOf(s.voice, s.mint);
  const rpc = fakeRpc({ blockhash: s.blockhash, lamportsOnly: new Set([voiceAta]) });
  const out = await buildOrderTx({ rpc, cfg: s.cfg, platformSigner: s.platform, buyer: s.buyer.address, orderId: 'o1', payouts: s.payouts });
  const { message } = decode(out.txB64);
  const creates = message.instructions.filter((ix) => ix.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
  assert.equal(creates.length, 1);
  assert.equal(parseCreateAssociatedTokenIdempotentInstruction(creates[0]).accounts.ata.address, voiceAta);
});

test('the same wallet on two payout rows (original = voice creator) → one create at most, two transfers to it', async () => {
  const s = await setup();
  const payouts = [
    { wallet: s.original, units: 7_000_000 },
    { wallet: s.original, units: 2_500_000 },
    { wallet: s.platform.address, units: 500_000 },
  ];
  const originalAta = await ataOf(s.original, s.mint);
  const rpc = fakeRpc({ blockhash: s.blockhash, missing: new Set([originalAta]) });
  const out = await buildOrderTx({ rpc, cfg: s.cfg, platformSigner: s.platform, buyer: s.buyer.address, orderId: 'o1', payouts });
  const { message } = decode(out.txB64);

  const creates = message.instructions.filter((ix) => ix.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
  assert.equal(creates.length, 1);
  assert.equal(parseCreateAssociatedTokenIdempotentInstruction(creates[0]).accounts.ata.address, originalAta);
  const transfers = message.instructions
    .filter((ix) => ix.programAddress === TOKEN_PROGRAM_ADDRESS && identifyTokenInstruction(ix) === TokenInstruction.TransferChecked)
    .map(parseTransferCheckedInstruction);
  assert.deepEqual(
    transfers.map((p) => [p.accounts.destination.address, p.data.amount]),
    [[originalAta, 7_000_000n], [originalAta, 2_500_000n], [await ataOf(s.platform.address, s.mint), 500_000n]],
  );
  assert.equal(rpc.calls.getAccountInfo.length, 2, 'each recipient account is looked up once');
  assert.deepEqual(out.expected.map((e) => e.ata), [originalAta, originalAta, await ataOf(s.platform.address, s.mint)]);
});

test('the memo program used to build is the one verify accepts (R17)', () => {
  assert.equal(MEMO_PROGRAM, MEMO_V2_PROGRAM);
  assert.equal(MEMO_PROGRAM, 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
});

test('a given blockhash is used as is (no getLatestBlockhash call)', async () => {
  const s = await setup();
  const rpc = fakeRpc({ blockhash: await addr() });
  const out = await buildOrderTx({
    rpc, cfg: s.cfg, platformSigner: s.platform, buyer: s.buyer.address, orderId: 'o1', payouts: s.payouts,
    blockhash: { blockhash: s.blockhash, lastValidBlockHeight: 99n },
  });
  assert.equal(rpc.calls.getLatestBlockhash, 0);
  assert.equal(out.lastValidBlockHeight, 99n);
  assert.equal(decode(out.txB64).message.lifetimeConstraint.blockhash, s.blockhash);
});

test('bad input is refused before anything is signed', async () => {
  const s = await setup();
  const rpc = fakeRpc({ blockhash: s.blockhash });
  const base = { rpc, cfg: s.cfg, platformSigner: s.platform, buyer: s.buyer.address, orderId: 'o1', payouts: s.payouts };
  await assert.rejects(buildOrderTx({ ...base, payouts: [] }), /payout/);
  await assert.rejects(buildOrderTx({ ...base, payouts: [{ wallet: s.original, units: 0 }] }), /units/);
  await assert.rejects(buildOrderTx({ ...base, payouts: [{ wallet: s.original, units: 1.5 }] }), /units/);
  await assert.rejects(buildOrderTx({ ...base, payouts: [{ wallet: 'not-an-address', units: 1 }] }), /wallet/);
  await assert.rejects(buildOrderTx({ ...base, orderId: '' }), /orderId/);
  await assert.rejects(buildOrderTx({ ...base, orderId: 'a b' }), /orderId/);
  await assert.rejects(buildOrderTx({ ...base, buyer: s.platform.address }), /buyer/);
  await assert.rejects(buildOrderTx({ ...base, cfg: readSolanaConfig({ CLUSTER: 'devnet' }) }), /MINT/);
});

test('acceptSignedTx: the buyer-signed transaction → ok with the wire to send', async () => {
  const s = await setup();
  const out = await buildOrderTx({
    rpc: fakeRpc({ blockhash: s.blockhash }), cfg: s.cfg, platformSigner: s.platform, buyer: s.buyer.address, orderId: 'o1', payouts: s.payouts,
  });
  const signed = await signAsBuyer(out.txB64, s.buyer);
  const res = await acceptSignedTx({ txB64Signed: signed, msgHash: out.msgHash, buyer: s.buyer.address });
  assert.equal(res.ok, true);
  assert.equal(res.wire, signed);
  assert.equal(res.signature, out.signature);
});

test('acceptSignedTx: one message byte changed → message_changed (even with a valid buyer signature over it)', async () => {
  const s = await setup();
  const out = await buildOrderTx({
    rpc: fakeRpc({ blockhash: s.blockhash }), cfg: s.cfg, platformSigner: s.platform, buyer: s.buyer.address, orderId: 'o1', payouts: s.payouts,
  });
  const { tx } = decode(out.txB64);
  const bytes = new Uint8Array(tx.messageBytes);
  const memoAt = Buffer.from(bytes).indexOf(Buffer.from('solive:o1'));
  assert.ok(memoAt > 0);
  bytes[memoAt + 'solive:o'.length] = '2'.charCodeAt(0); // solive:o1 → solive:o2
  const changed = { messageBytes: bytes, signatures: { ...tx.signatures } };
  const signed = getBase64EncodedWireTransaction(await partiallySignTransaction([s.buyer.keyPair], changed));
  const res = await acceptSignedTx({ txB64Signed: signed, msgHash: out.msgHash, buyer: s.buyer.address });
  assert.deepEqual(res, { ok: false, reason: 'message_changed' });

  // not a transaction at all
  assert.deepEqual(await acceptSignedTx({ txB64Signed: 'AAAA', msgHash: out.msgHash, buyer: s.buyer.address }), { ok: false, reason: 'message_changed' });
  assert.deepEqual(await acceptSignedTx({ txB64Signed: '%%%', msgHash: out.msgHash, buyer: s.buyer.address }), { ok: false, reason: 'message_changed' });
});

test('acceptSignedTx: no buyer signature → buyer_signature_missing; someone else’s signature → buyer_signature_invalid', async () => {
  const s = await setup();
  const out = await buildOrderTx({
    rpc: fakeRpc({ blockhash: s.blockhash }), cfg: s.cfg, platformSigner: s.platform, buyer: s.buyer.address, orderId: 'o1', payouts: s.payouts,
  });
  assert.deepEqual(
    await acceptSignedTx({ txB64Signed: out.txB64, msgHash: out.msgHash, buyer: s.buyer.address }),
    { ok: false, reason: 'buyer_signature_missing' },
  );
  // asked about a wallet that is not a signer of this transaction
  assert.deepEqual(
    await acceptSignedTx({ txB64Signed: await signAsBuyer(out.txB64, s.buyer), msgHash: out.msgHash, buyer: s.original }),
    { ok: false, reason: 'buyer_signature_missing' },
  );

  const { tx } = decode(out.txB64);
  const other = await generateKeyPairSigner();
  const forged = { ...tx, signatures: { ...tx.signatures, [s.buyer.address]: await signBytes(other.keyPair.privateKey, tx.messageBytes) } };
  assert.deepEqual(
    await acceptSignedTx({ txB64Signed: getBase64EncodedWireTransaction(forged), msgHash: out.msgHash, buyer: s.buyer.address }),
    { ok: false, reason: 'buyer_signature_invalid' },
  );
});

test('acceptSignedTx: the wallet dropped or altered the platform signature → platform_signature_invalid', async () => {
  const s = await setup();
  const out = await buildOrderTx({
    rpc: fakeRpc({ blockhash: s.blockhash }), cfg: s.cfg, platformSigner: s.platform, buyer: s.buyer.address, orderId: 'o1', payouts: s.payouts,
  });
  const { tx } = decode(await signAsBuyer(out.txB64, s.buyer));
  const dropped = { ...tx, signatures: { ...tx.signatures, [s.platform.address]: null } };
  assert.deepEqual(
    await acceptSignedTx({ txB64Signed: getBase64EncodedWireTransaction(dropped), msgHash: out.msgHash, buyer: s.buyer.address }),
    { ok: false, reason: 'platform_signature_invalid' },
  );
  const other = await generateKeyPairSigner();
  const altered = { ...tx, signatures: { ...tx.signatures, [s.platform.address]: await signBytes(other.keyPair.privateKey, tx.messageBytes) } };
  assert.deepEqual(
    await acceptSignedTx({ txB64Signed: getBase64EncodedWireTransaction(altered), msgHash: out.msgHash, buyer: s.buyer.address }),
    { ok: false, reason: 'platform_signature_invalid' },
  );
});

// ---- submitAndConfirm ------------------------------------------------------------------------------------------

async function signedWire() {
  const s = await setup();
  const out = await buildOrderTx({
    rpc: fakeRpc({ blockhash: s.blockhash }), cfg: s.cfg, platformSigner: s.platform, buyer: s.buyer.address, orderId: 'o1', payouts: s.payouts,
  });
  return { wire: await signAsBuyer(out.txB64, s.buyer), signature: out.signature };
}

/**
 * rpc stand-in for sending: `statuses` are returned one per poll (the last one repeats).
 * `calls.statusConfigs` keeps the config of each getSignatureStatuses call (undefined when none was given).
 */
function sendRpc({ sendError, statuses = [] } = {}) {
  const calls = { sendTransaction: [], getSignatureStatuses: 0, statusConfigs: [] };
  return {
    calls,
    sendTransaction(wire, config) {
      calls.sendTransaction.push({ wire, config });
      return {
        send: async () => {
          if (sendError) throw sendError;
          return 'ignored-by-submitAndConfirm';
        },
      };
    },
    getSignatureStatuses(signatures, config) {
      const st = statuses[Math.min(calls.getSignatureStatuses, statuses.length - 1)] ?? null;
      calls.getSignatureStatuses += 1;
      calls.statusConfigs.push(config);
      return {
        send: async () => {
          if (st instanceof Error) throw st;
          return { context: { slot: 5n }, value: [st] };
        },
      };
    },
  };
}

/**
 * What kit throws when the RPC refuses a send in preflight: the real kit converter on a JSON-RPC -32002 response.
 * It moves data.err out of the context into `cause` (a SolanaError for that transaction error).
 */
function preflightError(err) {
  return getSolanaErrorFromJsonRpcError({
    code: -32002,
    message: 'Transaction simulation failed',
    data: { accounts: null, err, logs: ['Program log: test'], returnData: null, unitsConsumed: 0n },
  });
}

test('submitAndConfirm: sent once, confirmed after a poll → confirmed with the transaction signature', async () => {
  const { wire, signature } = await signedWire();
  const rpc = sendRpc({ statuses: [null, { confirmationStatus: 'processed', err: null }, { confirmationStatus: 'confirmed', err: null, slot: 7n }] });
  const res = await submitAndConfirm({ rpc, wire, pollMs: 1 });
  assert.deepEqual(res, { signature, status: 'confirmed' });
  assert.equal(rpc.calls.sendTransaction.length, 1);
  assert.equal(rpc.calls.sendTransaction[0].wire, wire);
  assert.equal(rpc.calls.sendTransaction[0].config.encoding, 'base64');
});

test('submitAndConfirm: failed on chain → failed with a JSON-safe err', async () => {
  const { wire, signature } = await signedWire();
  const rpc = sendRpc({ statuses: [{ confirmationStatus: 'confirmed', err: { InstructionError: [1n, { Custom: 1n }] } }] });
  const res = await submitAndConfirm({ rpc, wire, pollMs: 1 });
  assert.equal(res.signature, signature);
  assert.equal(res.status, 'failed');
  assert.equal(res.err.code, 'tx_error');
  assert.doesNotThrow(() => JSON.stringify(res));
  assert.deepEqual(res.err.detail, { InstructionError: [1, { Custom: 1 }] });
});

test('submitAndConfirm: refused by preflight and no copy on chain (history searched) → failed; expired blockhash is named', async () => {
  const { wire, signature } = await signedWire();
  const sendErr = preflightError('InsufficientFundsForFee');
  assert.equal(sendErr.context.__code, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE);
  assert.equal(sendErr.context.err, undefined, 'kit keeps the transaction error only as the cause');
  const insufficient = sendRpc({ sendError: sendErr, statuses: [null] });
  const a = await submitAndConfirm({ rpc: insufficient, wire, pollMs: 1 });
  assert.equal(a.signature, signature);
  assert.equal(a.status, 'failed');
  assert.equal(a.err.code, 'preflight_failed');
  assert.equal(a.err.detail?.__code, SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE, 'detail comes from the cause');
  assert.deepEqual(a.err.logs, ['Program log: test']);
  assert.equal(insufficient.calls.getSignatureStatuses, 1, 'one status lookup before calling it failed');
  assert.deepEqual(insufficient.calls.statusConfigs, [{ searchTransactionHistory: true }]);
  assert.doesNotThrow(() => JSON.stringify(a));

  const expired = sendRpc({ sendError: preflightError('BlockhashNotFound'), statuses: [null] });
  const b = await submitAndConfirm({ rpc: expired, wire, pollMs: 1 });
  assert.equal(b.status, 'failed');
  assert.equal(b.err.code, 'blockhash_not_found');
  assert.equal(b.err.detail?.__code, SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND);

  const instruction = sendRpc({ sendError: preflightError({ InstructionError: [1, { Custom: 1 }] }), statuses: [null] });
  const c = await submitAndConfirm({ rpc: instruction, wire, pollMs: 1 });
  assert.equal(c.err.code, 'preflight_failed');
  assert.equal(c.err.detail?.code, 1);
  assert.equal(c.err.detail?.index, 1);
});

test('submitAndConfirm: preflight says BlockhashNotFound but an earlier send of the same tx landed → confirmed, not failed', async () => {
  // Re-sending an already processed transaction after its blockhash expired fails the age check before the
  // status-cache check, so the node answers BlockhashNotFound. The money has moved: this must not read as failed.
  const { wire, signature } = await signedWire();
  const landed = sendRpc({ sendError: preflightError('BlockhashNotFound'), statuses: [{ confirmationStatus: 'finalized', err: null, slot: 9n }] });
  assert.deepEqual(await submitAndConfirm({ rpc: landed, wire, pollMs: 1 }), { signature, status: 'confirmed' });
  assert.deepEqual(landed.calls.statusConfigs[0], { searchTransactionHistory: true });

  // the earlier copy is still on its way (processed) → keep polling until confirmed
  const pending = sendRpc({
    sendError: preflightError('BlockhashNotFound'),
    statuses: [{ confirmationStatus: 'processed', err: null }, null, { confirmationStatus: 'confirmed', err: null }],
  });
  assert.deepEqual(await submitAndConfirm({ rpc: pending, wire, pollMs: 1 }), { signature, status: 'confirmed' });

  // the earlier copy failed on chain → failed with the on-chain error (no money moved)
  const failedEarlier = sendRpc({
    sendError: preflightError('BlockhashNotFound'),
    statuses: [{ confirmationStatus: 'finalized', err: { InstructionError: [1, { Custom: 1 }] } }],
  });
  const f = await submitAndConfirm({ rpc: failedEarlier, wire, pollMs: 1 });
  assert.equal(f.status, 'failed');
  assert.equal(f.err.code, 'tx_error');

  // the status lookup itself keeps failing → it cannot tell: timeout carrying the refusal, never failed
  const blind = sendRpc({ sendError: preflightError('BlockhashNotFound'), statuses: [new Error('fetch failed')] });
  const t = await submitAndConfirm({ rpc: blind, wire, timeoutMs: 30, pollMs: 5 });
  assert.equal(t.status, 'timeout');
  assert.equal(t.err.code, 'blockhash_not_found');
});

test('submitAndConfirm: an error seen only at processed is not final → waits for confirmed', async () => {
  const { wire, signature } = await signedWire();
  const forked = sendRpc({ statuses: [{ confirmationStatus: 'processed', err: { InstructionError: [0, 'InvalidAccountData'] } }, { confirmationStatus: 'confirmed', err: null }] });
  assert.deepEqual(await submitAndConfirm({ rpc: forked, wire, pollMs: 1 }), { signature, status: 'confirmed' });
  const stuck = sendRpc({ statuses: [{ confirmationStatus: 'processed', err: { InstructionError: [0, 'InvalidAccountData'] } }] });
  assert.deepEqual(await submitAndConfirm({ rpc: stuck, wire, timeoutMs: 30, pollMs: 5 }), { signature, status: 'timeout' });
});

test('submitAndConfirm: "already processed" on send is not a failure → keeps polling', async () => {
  const { wire, signature } = await signedWire();
  const rpc = sendRpc({ sendError: preflightError('AlreadyProcessed'), statuses: [{ confirmationStatus: 'finalized', err: null }] });
  assert.deepEqual(await submitAndConfirm({ rpc, wire, pollMs: 1 }), { signature, status: 'confirmed' });
});

test('submitAndConfirm: never confirmed (or the status call keeps failing) → timeout, signature kept', async () => {
  const { wire, signature } = await signedWire();
  const silent = sendRpc({ statuses: [null] });
  assert.deepEqual(await submitAndConfirm({ rpc: silent, wire, timeoutMs: 40, pollMs: 5 }), { signature, status: 'timeout' });
  const flaky = sendRpc({ statuses: [new Error('fetch failed')] });
  assert.deepEqual(await submitAndConfirm({ rpc: flaky, wire, timeoutMs: 40, pollMs: 5 }), { signature, status: 'timeout' });
  // a network error while sending: the tx may have arrived, so it polls instead of calling it failed
  const lost = sendRpc({ sendError: new TypeError('fetch failed'), statuses: [{ confirmationStatus: 'confirmed', err: null }] });
  assert.deepEqual(await submitAndConfirm({ rpc: lost, wire, timeoutMs: 1000, pollMs: 1 }), { signature, status: 'confirmed' });
  const gone = sendRpc({ sendError: new TypeError('fetch failed'), statuses: [null] });
  const res = await submitAndConfirm({ rpc: gone, wire, timeoutMs: 30, pollMs: 5 });
  assert.equal(res.status, 'timeout');
  assert.equal(res.err.code, 'send_error');
});
