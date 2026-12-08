// Task 3: on-chain check of a paid order (src/worker/solana/verify.js). No network.
// test/fixtures/paid-tx.json is a getTransaction(jsonParsed) response; paid-tx.params.json holds what the order
// expected (order id, mint, buyer, buyer token account, payout token accounts and units) and where the sample came from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateKeyPairSigner } from '@solana/kit';
import { verifyConfirmedTx } from '../src/worker/solana/verify.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const PARAMS = fixture('paid-tx.params.json');
const params = () => structuredClone(PARAMS);
const paidTx = () => fixture('paid-tx.json');
const outer = (tx) => tx.transaction.message.instructions;
const transfers = (tx) => outer(tx).filter((ix) => ix.parsed?.type === 'transferChecked');

test('fixture is a paid order: 3 transfers, memo, signed by the buyer', () => {
  const tx = paidTx();
  assert.equal(transfers(tx).length, 3);
  assert.deepEqual(transfers(tx).map((ix) => ix.parsed.info.tokenAmount.amount), ['7000000', '2500000', '500000']);
  assert.equal(outer(tx).filter((ix) => ix.program === 'spl-memo').length, 1);
  assert.equal(PARAMS.expected.length, 3);
});

test('a correct paid transaction → ok with slot and blockTime as numbers', () => {
  const tx = paidTx();
  const res = verifyConfirmedTx(tx, params());
  assert.deepEqual(res, { ok: true, slot: Number(tx.slot), blockTime: Number(tx.blockTime) });
});

test('kit returns bigint numbers → still ok, slot/blockTime come back as numbers (D1 cannot bind bigint)', () => {
  const tx = paidTx();
  tx.slot = BigInt(tx.slot);
  tx.blockTime = BigInt(tx.blockTime);
  tx.meta.fee = BigInt(tx.meta.fee);
  const res = verifyConfirmedTx(tx, params());
  assert.equal(res.ok, true);
  assert.equal(typeof res.slot, 'number');
  assert.equal(typeof res.blockTime, 'number');
});

test('one amount differs → amount_mismatch', () => {
  const tx = paidTx();
  transfers(tx)[1].parsed.info.tokenAmount.amount = '2400000';
  assert.deepEqual(verifyConfirmedTx(tx, params()), { ok: false, reason: 'amount_mismatch' });
});

test('different memo → memo_mismatch (also when missing, doubled, or on another memo program)', () => {
  const other = paidTx();
  outer(other).find((ix) => ix.program === 'spl-memo').parsed = 'solive:o_someone_else';
  assert.deepEqual(verifyConfirmedTx(other, params()), { ok: false, reason: 'memo_mismatch' });

  const none = paidTx();
  none.transaction.message.instructions = outer(none).filter((ix) => ix.program !== 'spl-memo');
  assert.deepEqual(verifyConfirmedTx(none, params()), { ok: false, reason: 'memo_mismatch' });

  const twice = paidTx();
  outer(twice).push(structuredClone(outer(twice).find((ix) => ix.program === 'spl-memo')));
  assert.deepEqual(verifyConfirmedTx(twice, params()), { ok: false, reason: 'memo_mismatch' });

  const newProgram = paidTx(); // R17: only the standard SPL Memo v2 program counts
  outer(newProgram).find((ix) => ix.program === 'spl-memo').programId = 'Memo4c2pN8afCj432Lb7RMVKi9PbQnnW7ewFFaV3oAH';
  assert.deepEqual(verifyConfirmedTx(newProgram, params()), { ok: false, reason: 'memo_mismatch' });
});

test('one extra transfer → unexpected_transfer (to a new account or a second one to a payee)', async () => {
  const stranger = paidTx();
  const extra = structuredClone(transfers(stranger)[0]);
  extra.parsed.info.destination = (await generateKeyPairSigner()).address;
  outer(stranger).splice(3, 0, extra);
  assert.deepEqual(verifyConfirmedTx(stranger, params()), { ok: false, reason: 'unexpected_transfer' });

  const doubled = paidTx();
  outer(doubled).splice(3, 0, structuredClone(transfers(doubled)[2]));
  assert.deepEqual(verifyConfirmedTx(doubled, params()), { ok: false, reason: 'unexpected_transfer' });
});

test('a token transfer made inside another program (inner instruction) → unexpected_transfer', () => {
  const tx = paidTx();
  const p = params();
  tx.meta.innerInstructions = [{
    index: 0,
    instructions: [{
      parsed: { info: { amount: '1', authority: p.buyer, destination: p.expected[0].ata, source: p.buyerAta }, type: 'transfer' },
      program: 'spl-token', programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', stackHeight: 2,
    }],
  }];
  assert.deepEqual(verifyConfirmedTx(tx, p), { ok: false, reason: 'unexpected_transfer' });
});

test('token-account creation inside create-idempotent is allowed (devnet inner instruction shape)', () => {
  const tx = paidTx();
  const p = params();
  const ata = p.expected[1].ata;
  outer(tx).unshift({
    parsed: { info: { account: ata, mint: p.mint, source: tx.transaction.message.accountKeys[0].pubkey, systemProgram: '11111111111111111111111111111111', tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', wallet: p.buyer }, type: 'createIdempotent' },
    program: 'spl-associated-token-account', programId: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', stackHeight: 1,
  });
  const tok = (type, info) => ({ parsed: { info, type }, program: 'spl-token', programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', stackHeight: 2 });
  tx.meta.innerInstructions = [{
    index: 0,
    instructions: [
      tok('getAccountDataSize', { extensionTypes: ['immutableOwner'], mint: p.mint }),
      { parsed: { info: { lamports: 2039280, newAccount: ata, owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', source: tx.transaction.message.accountKeys[0].pubkey, space: 165 }, type: 'createAccount' }, program: 'system', programId: '11111111111111111111111111111111', stackHeight: 2 },
      tok('initializeImmutableOwner', { account: ata }),
      tok('initializeAccount3', { account: ata, mint: p.mint, owner: p.buyer }),
    ],
  }];
  assert.equal(verifyConfirmedTx(tx, p).ok, true);
});

test('token-account set-up instructions outside an associated-token create → unexpected_token_instruction', () => {
  const tx = paidTx();
  const p = params();
  // same inner instructions as a create would run, but hanging off the first transferChecked (found, not assumed to be
  // outer index 0: a real paid tx that had to create a payee's token account starts with that create)
  const firstTransfer = outer(tx).findIndex((ix) => ix.parsed?.type === 'transferChecked');
  assert.ok(firstTransfer >= 0);
  tx.meta.innerInstructions = [{
    index: firstTransfer,
    instructions: [{
      parsed: { info: { account: p.expected[0].ata, mint: p.mint, owner: p.buyer }, type: 'initializeAccount3' },
      program: 'spl-token', programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', stackHeight: 2,
    }],
  }];
  assert.deepEqual(verifyConfirmedTx(tx, p), { ok: false, reason: 'unexpected_token_instruction' });

  const orphan = paidTx(); // a group that points at no outer instruction
  orphan.meta.innerInstructions = [{ index: 99, instructions: structuredClone(tx.meta.innerInstructions[0].instructions) }];
  assert.deepEqual(verifyConfirmedTx(orphan, p), { ok: false, reason: 'unexpected_token_instruction' });
});

test('the same payee on two rows (original = voice creator) → both transfers to one account, matched by amount', () => {
  const sameAccount = () => {
    const tx = paidTx();
    const p = params();
    transfers(tx)[1].parsed.info.destination = p.expected[0].ata;
    p.expected[1].ata = p.expected[0].ata;
    return { tx, p };
  };
  const plain = sameAccount();
  assert.equal(verifyConfirmedTx(plain.tx, plain.p).ok, true);

  const swapped = sameAccount(); // the two amounts in the other order still pay each row once
  transfers(swapped.tx)[0].parsed.info.tokenAmount.amount = '2500000';
  transfers(swapped.tx)[1].parsed.info.tokenAmount.amount = '7000000';
  assert.equal(verifyConfirmedTx(swapped.tx, swapped.p).ok, true);

  const twiceSame = sameAccount(); // 7.00 twice to that account: the 2.50 row is not paid
  transfers(twiceSame.tx)[1].parsed.info.tokenAmount.amount = '7000000';
  assert.deepEqual(verifyConfirmedTx(twiceSame.tx, twiceSame.p), { ok: false, reason: 'amount_mismatch' });

  const third = sameAccount(); // a third transfer to that account
  outer(third.tx).splice(3, 0, structuredClone(transfers(third.tx)[0]));
  assert.deepEqual(verifyConfirmedTx(third.tx, third.p), { ok: false, reason: 'unexpected_transfer' });
});

test('meta.err set → tx_failed', () => {
  const tx = paidTx();
  tx.meta.err = { InstructionError: [1, { Custom: 1 }] };
  tx.meta.status = { Err: tx.meta.err };
  assert.deepEqual(verifyConfirmedTx(tx, params()), { ok: false, reason: 'tx_failed' });
});

test('wrong mint, source, authority, missing transfer, buyer not a signer, no transaction', () => {
  const mint = paidTx();
  transfers(mint)[0].parsed.info.mint = PARAMS.expected[0].ata;
  assert.deepEqual(verifyConfirmedTx(mint, params()), { ok: false, reason: 'mint_mismatch' });

  const source = paidTx();
  transfers(source)[0].parsed.info.source = PARAMS.expected[2].ata;
  assert.deepEqual(verifyConfirmedTx(source, params()), { ok: false, reason: 'source_mismatch' });

  const authority = paidTx();
  delete transfers(authority)[0].parsed.info.authority;
  transfers(authority)[0].parsed.info.multisigAuthority = PARAMS.buyer;
  assert.deepEqual(verifyConfirmedTx(authority, params()), { ok: false, reason: 'authority_mismatch' });

  const missing = paidTx();
  missing.transaction.message.instructions = outer(missing).filter((ix) => ix !== transfers(missing)[2]);
  assert.deepEqual(verifyConfirmedTx(missing, params()), { ok: false, reason: 'transfer_missing' });

  const unsigned = paidTx();
  unsigned.transaction.message.accountKeys.find((k) => k.pubkey === PARAMS.buyer).signer = false;
  assert.deepEqual(verifyConfirmedTx(unsigned, params()), { ok: false, reason: 'buyer_not_signer' });

  assert.deepEqual(verifyConfirmedTx(null, params()), { ok: false, reason: 'not_found' });
});

test('other token instructions (approve, unparsed) → unexpected_token_instruction', () => {
  const approve = paidTx();
  outer(approve).splice(0, 0, {
    parsed: { info: { amount: '1', delegate: PARAMS.expected[0].ata, owner: PARAMS.buyer, source: PARAMS.buyerAta }, type: 'approve' },
    program: 'spl-token', programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', stackHeight: 1,
  });
  assert.deepEqual(verifyConfirmedTx(approve, params()), { ok: false, reason: 'unexpected_token_instruction' });

  const raw = paidTx();
  outer(raw).splice(0, 0, { accounts: [PARAMS.buyerAta], data: '3Bxs4h24hBtQy9rw', programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', stackHeight: 1 });
  assert.deepEqual(verifyConfirmedTx(raw, params()), { ok: false, reason: 'unexpected_token_instruction' });
});
