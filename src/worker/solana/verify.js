// On-chain check of a paid order, done on getTransaction(jsonParsed) after the transaction is confirmed.
// Paid only if every point holds:
//   - meta.err is null
//   - the buyer signed it
//   - exactly one memo on the standard SPL Memo v2 program (R17), text "solive:<orderId>"
//   - the transferChecked instructions are exactly the expected set: mint, source = buyer's token account,
//     destination, tokenAmount.amount, authority = buyer — one per expected row, nothing more, nothing missing
//   - no other token movement anywhere (outer or inner instructions): transfer, mint, burn, approve, …
//     The only other token-program instructions allowed are the ones the associated-token program runs inside
//     create / create-idempotent (getAccountDataSize, initializeImmutableOwner, initializeAccount3), and only as
//     inner instructions of such a create.
// Works on what kit returns (u64 as bigint) and on plain JSON (numbers), e.g. the saved test fixture.

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const MEMO_V2_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM, TOKEN_2022_PROGRAM]);
/** Token instructions that move tokens. Any of these beyond the expected transferChecked set → unexpected_transfer. */
const MOVES_TOKENS = new Set([
  'transfer', 'transferChecked', 'transferCheckedWithFee', 'mintTo', 'mintToChecked', 'burn', 'burnChecked',
]);
/** Token instructions the associated-token program runs when it creates an account (inner instructions only). */
const ATA_INIT = new Set(['getAccountDataSize', 'initializeImmutableOwner', 'initializeAccount3']);
const ATA_CREATE = new Set(['create', 'createIdempotent']);

/**
 * @param {any} tx getTransaction(signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }) result
 * @param {{ orderId: string, mint: string, buyer: string, buyerAta: string, expected: { ata: string, units: number|string|bigint }[] }} want
 * @returns {{ ok: true, slot: number, blockTime: number|null } | { ok: false, reason: string }}
 *   reasons: not_found · tx_failed · buyer_not_signer · memo_mismatch · unexpected_transfer · unexpected_token_instruction
 *            · mint_mismatch · source_mismatch · authority_mismatch · amount_mismatch · transfer_missing
 */
export function verifyConfirmedTx(tx, { orderId, mint, buyer, buyerAta, expected } = {}) {
  for (const [name, v] of Object.entries({ orderId, mint, buyer, buyerAta })) {
    if (typeof v !== 'string' || !v) throw new TypeError(`verifyConfirmedTx: ${name} is required`);
  }
  if (!Array.isArray(expected) || expected.length === 0) throw new TypeError('verifyConfirmedTx: expected transfers are required');

  const message = tx?.transaction?.message;
  if (!tx?.meta || !message || !Array.isArray(message.instructions)) return fail('not_found');
  if (tx.meta.err != null || tx.meta.status?.Err != null) return fail('tx_failed');

  const buyerKey = (message.accountKeys ?? []).find((k) => (typeof k === 'string' ? k : k?.pubkey) === buyer);
  if (!buyerKey || buyerKey.signer !== true) return fail('buyer_not_signer');

  const outer = message.instructions;
  const memos = outer.filter((ix) => ix?.programId === MEMO_V2_PROGRAM);
  if (memos.length !== 1 || memos[0].parsed !== `solive:${orderId}`) return fail('memo_mismatch');

  // Inner instructions keep the outer instruction they ran under (group.index), so the account set-up steps are
  // allowed only inside an associated-token create.
  const inner = (tx.meta.innerInstructions ?? []).flatMap((g) => {
    const parent = Number.isInteger(g?.index) ? outer[g.index] : undefined;
    return (g?.instructions ?? []).map((ix) => [ix, true, parent]);
  });
  const rows = expected.map((e) => ({ ata: e.ata, amount: String(e.units), used: false }));
  const steps = [...outer.map((ix) => [ix, false, undefined]), ...inner];
  for (const [ix, isInner, parent] of steps) {
    const program = ix?.programId;
    if (program === ATA_PROGRAM) {
      const type = ix.parsed?.type;
      if (ATA_CREATE.has(type)) continue;
      return fail(type === 'recoverNested' ? 'unexpected_transfer' : 'unexpected_token_instruction');
    }
    if (!TOKEN_PROGRAMS.has(program)) continue;

    const type = ix.parsed?.type;
    if (typeof type !== 'string') return fail('unexpected_token_instruction'); // not parsed by the RPC: cannot be checked
    if (isInner && ATA_INIT.has(type) && isAtaCreate(parent)) continue;
    if (type !== 'transferChecked' || program !== TOKEN_PROGRAM || isInner) {
      return fail(MOVES_TOKENS.has(type) ? 'unexpected_transfer' : 'unexpected_token_instruction');
    }

    const info = ix.parsed.info ?? {};
    if (info.mint !== mint) return fail('mint_mismatch');
    if (info.source !== buyerAta) return fail('source_mismatch');
    if (info.authority !== buyer) return fail('authority_mismatch');
    const sameDestination = rows.filter((r) => !r.used && r.ata === info.destination);
    if (sameDestination.length === 0) return fail('unexpected_transfer');
    const row = sameDestination.find((r) => r.amount === String(info.tokenAmount?.amount));
    if (!row) return fail('amount_mismatch');
    row.used = true;
  }
  if (rows.some((r) => !r.used)) return fail('transfer_missing');

  return { ok: true, slot: toNumber(tx.slot), blockTime: tx.blockTime == null ? null : toNumber(tx.blockTime) };
}

/**
 * Read a confirmed transaction in the shape verifyConfirmedTx expects. Returns null while the node does not have it yet.
 * @param {{ rpc: any, signature: string, commitment?: 'confirmed'|'finalized' }} args
 */
export async function getParsedTx({ rpc, signature, commitment = 'confirmed' }) {
  return rpc.getTransaction(signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment }).send();
}

function fail(reason) {
  return { ok: false, reason };
}

function isAtaCreate(ix) {
  return ix?.programId === ATA_PROGRAM && ATA_CREATE.has(ix.parsed?.type);
}

/** kit gives u64 as bigint; D1 cannot bind bigint (R10). Slots and unix times fit in a double. */
function toNumber(v) {
  return Number(v);
}
