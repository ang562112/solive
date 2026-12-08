// Stand-ins for the Worker tests (Task 4): no network, no real keys.
//   const w = await setupWorld();          seeded makeD1, fake KV, fake rpc, fake clock, throwaway kit keys
//   const res = await call(w, 'POST', '/api/orders', { productId }, { cookie });
//   const cookie = await login(w, w.buyer);
//   const done = await buy(w, w.buyer, 'solumi_winter_voice');   create → buyer signs → submit
// The fake rpc keeps what was sent and "lands" it: getSignatureStatuses answers confirmed and getTransaction returns
// a jsonParsed view built from the sent bytes (transferChecked / mintToChecked / ATA create / SPL Memo v2), the shape
// verifyConfirmedTx reads. Switches on rpc.state change what the chain does (see fakeRpc).
import {
  decompileTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getSolanaErrorFromJsonRpcError,
  getTransactionDecoder,
  partiallySignTransaction,
  signBytes,
} from '@solana/kit';
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  TokenInstruction,
  findAssociatedTokenPda,
  identifyTokenInstruction,
  parseMintToCheckedInstruction,
  parseTransferCheckedInstruction,
} from '@solana-program/token';
import { makeD1 } from './d1.mjs';
import { createApp } from '../../src/worker/index.js';

export const BASE = 'https://solive.test';
export const MEMO_V2 = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const SESSION_SECRET = 'test-session-secret-0123456789abcdef';
/** 2026-12-07 12:00 KST */
export const T0 = Date.UTC(2026, 11, 7, 3, 0, 0);

export const b64 = (bytes) => Buffer.from(bytes).toString('base64');
export const ataOf = async (owner, mint) => (await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];

/** kit's own conversion of a JSON-RPC -32002 preflight refusal (err e.g. 'BlockhashNotFound'). */
export function preflightError(err) {
  return getSolanaErrorFromJsonRpcError({
    code: -32002,
    message: 'Transaction simulation failed',
    data: { accounts: null, err, logs: ['Program log: test'], returnData: null, unitsConsumed: 0n },
  });
}

function decodeWire(wire) {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
  const compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  return { tx, compiled, message: decompileTransactionMessage(compiled) };
}

/** jsonParsed getTransaction result for a sent wire transaction (what the devnet RPC returns, reduced). */
export function parsedFromWire(wire, { slot = 530000000n, blockTime = 1796600000n } = {}) {
  const { tx, compiled, message } = decodeWire(wire);
  const nSigners = compiled.header.numSignerAccounts;
  const accountKeys = compiled.staticAccounts.map((pubkey, i) => ({ pubkey, signer: i < nSigners, writable: true, source: 'transaction' }));
  const instructions = message.instructions.map((ix) => {
    if (ix.programAddress === TOKEN_PROGRAM_ADDRESS) {
      const kind = identifyTokenInstruction(ix);
      if (kind === TokenInstruction.TransferChecked) {
        const p = parseTransferCheckedInstruction(ix);
        return {
          programId: TOKEN_PROGRAM_ADDRESS, program: 'spl-token', stackHeight: 1,
          parsed: { type: 'transferChecked', info: {
            source: p.accounts.source.address, mint: p.accounts.mint.address, destination: p.accounts.destination.address,
            authority: p.accounts.authority.address,
            tokenAmount: { amount: String(p.data.amount), decimals: p.data.decimals },
          } },
        };
      }
      if (kind === TokenInstruction.MintToChecked) {
        const p = parseMintToCheckedInstruction(ix);
        return {
          programId: TOKEN_PROGRAM_ADDRESS, program: 'spl-token', stackHeight: 1,
          parsed: { type: 'mintToChecked', info: {
            mint: p.accounts.mint.address, account: p.accounts.token.address, mintAuthority: p.accounts.mintAuthority.address,
            tokenAmount: { amount: String(p.data.amount), decimals: p.data.decimals },
          } },
        };
      }
      return { programId: TOKEN_PROGRAM_ADDRESS, program: 'spl-token', parsed: { type: 'unknown', info: {} }, stackHeight: 1 };
    }
    if (ix.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS) {
      return { programId: ix.programAddress, program: 'spl-associated-token-account', parsed: { type: ix.data?.[0] === 1 ? 'createIdempotent' : 'create', info: {} }, stackHeight: 1 };
    }
    if (ix.programAddress === MEMO_V2) {
      return { programId: MEMO_V2, program: 'spl-memo', parsed: new TextDecoder().decode(ix.data), stackHeight: 1 };
    }
    return { programId: ix.programAddress, accounts: [], data: '', stackHeight: 1 };
  });
  return {
    slot,
    blockTime,
    meta: { err: null, status: { Ok: null }, innerInstructions: [], logMessages: [], fee: 5000n },
    transaction: { message: { accountKeys, instructions, recentBlockhash: message.lifetimeConstraint.blockhash }, signatures: [getSignatureFromTransaction(tx)] },
    version: 0,
  };
}

/**
 * Fake Solana rpc. state:
 *   balances      Map token-account → units (bigint); jsonParsed getAccountInfo reads it (missing = no account)
 *   missingAtas   Set of token accounts that do not exist (base64 getAccountInfo answers null → buildOrderTx adds a create)
 *   sendMode      'land' (default) · 'pending' (accepted, never shows a status) · 'blockhash_not_found' · 'preflight_failed' · 'network'
 *   tamper        (parsedTx) => parsedTx, applied to getTransaction answers (e.g. change the memo)
 *   blockHeight   getBlockHeight answer; lastValidBlockHeight goes into getLatestBlockhash
 *   landed        Map signature → wire (what the chain holds); land(signature) moves a pending one there
 */
export function fakeRpc({ blockhash, lastValidBlockHeight = 1000n, blockHeight = 900n } = {}) {
  const state = {
    balances: new Map(),
    missingAtas: new Set(),
    sendMode: 'land',
    tamper: null,
    blockhash,
    lastValidBlockHeight,
    blockHeight,
    landed: new Map(),
    pending: new Map(),
    sent: [],
    calls: { sendTransaction: 0, getSignatureStatuses: 0, getTransaction: 0, getLatestBlockhash: 0, getBlockHeight: 0 },
  };
  const ok = (value) => ({ send: async () => value });
  return {
    state,
    land(signature) {
      state.landed.set(signature, state.pending.get(signature));
      state.pending.delete(signature);
    },
    getLatestBlockhash() {
      state.calls.getLatestBlockhash += 1;
      return ok({ context: { slot: 1n }, value: { blockhash: state.blockhash, lastValidBlockHeight: state.lastValidBlockHeight } });
    },
    getBlockHeight() {
      state.calls.getBlockHeight += 1;
      return ok(state.blockHeight);
    },
    getAccountInfo(address, config = {}) {
      return {
        send: async () => {
          if (config.encoding === 'jsonParsed') {
            if (!state.balances.has(address)) return { context: { slot: 1n }, value: null };
            return {
              context: { slot: 1n },
              value: {
                owner: TOKEN_PROGRAM_ADDRESS, lamports: 2039280n, executable: false, space: 165n,
                data: { program: 'spl-token', space: 165n, parsed: { type: 'account', info: { tokenAmount: { amount: String(state.balances.get(address)), decimals: 6 } } } },
              },
            };
          }
          if (state.missingAtas.has(address)) return { context: { slot: 1n }, value: null };
          return { context: { slot: 1n }, value: { data: ['', 'base64'], executable: false, lamports: 2039280n, owner: TOKEN_PROGRAM_ADDRESS, space: 165n } };
        },
      };
    },
    sendTransaction(wire) {
      return {
        send: async () => {
          state.calls.sendTransaction += 1;
          state.sent.push(wire);
          const { tx } = decodeWire(wire);
          const sig = getSignatureFromTransaction(tx);
          if (state.sendMode === 'blockhash_not_found') throw preflightError('BlockhashNotFound');
          if (state.sendMode === 'preflight_failed') throw preflightError({ InstructionError: [0, { Custom: 1 }] });
          if (state.sendMode === 'network') throw new Error('fetch failed');
          if (state.sendMode === 'pending') state.pending.set(sig, wire);
          else state.landed.set(sig, wire);
          return sig;
        },
      };
    },
    getSignatureStatuses(signatures) {
      state.calls.getSignatureStatuses += 1;
      return ok({
        context: { slot: 1n },
        value: signatures.map((s) => (state.landed.has(s) ? { slot: 530000000n, confirmations: null, err: null, confirmationStatus: 'confirmed' } : null)),
      });
    },
    getTransaction(signature) {
      state.calls.getTransaction += 1;
      return {
        send: async () => {
          if (!state.landed.has(signature)) return null;
          const parsed = parsedFromWire(state.landed.get(signature));
          return state.tamper ? state.tamper(parsed) : parsed;
        },
      };
    },
  };
}

/** KV stand-in with getWithMetadata(key, 'stream' | {type}) like Workers KV. entries: key → {body, contentType}. */
export function fakeKV(entries = {}) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    async getWithMetadata(key, opts) {
      if (!map.has(key)) return { value: null, metadata: null, cacheStatus: null };
      const { body, contentType } = map.get(key);
      const type = typeof opts === 'string' ? opts : opts?.type || 'text';
      const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
      const value = type === 'stream' ? new Blob([bytes]).stream() : type === 'arrayBuffer' ? bytes.buffer : new TextDecoder().decode(bytes);
      return { value, metadata: contentType ? { contentType } : null, cacheStatus: null };
    },
  };
}

/**
 * A seeded world: platform key, buyer (100 tUSDC by default), a second buyer, the original creator (a signer, so the
 * character owner can sign in), voice creator, mint. Seed addresses come from these keys.
 */
export async function setupWorld({ buyerUnits = 100_000_000n } = {}) {
  const platform = await generateKeyPairSigner();
  const buyer = await generateKeyPairSigner();
  const other = await generateKeyPairSigner();
  const original = await generateKeyPairSigner();
  const voice = (await generateKeyPairSigner()).address;
  const mint = (await generateKeyPairSigner()).address;
  const blockhash = (await generateKeyPairSigner()).address;
  const addresses = { mint, platform: platform.address, creatorOriginal: original.address, creatorVoice: voice, demoBuyer: buyer.address };
  const db = makeD1({ seed: true, addresses });
  const files = fakeKV({
    'files/solumi_winter_voice/ko-1.mp3': { body: 'ID3-fake-ko-1', contentType: 'audio/mpeg' },
    'files/solumi_wallpaper/desktop-2560x1440.jpg': { body: 'jpeg-desktop', contentType: 'image/jpeg' },
  });
  const rpc = fakeRpc({ blockhash });
  if (buyerUnits != null) rpc.state.balances.set(await ataOf(buyer.address, mint), buyerUnits);
  rpc.state.balances.set(await ataOf(other.address, mint), 100_000_000n);
  const clock = { t: T0 };
  const app = createApp({
    rpc: () => rpc,
    platformSigner: async () => platform,
    now: () => clock.t,
    sleep: async () => {},
    submitTimeoutMs: 40,
    pollMs: 1,
  });
  const env = {
    DB: db, FILES: files, SESSION_SECRET, CLUSTER: 'devnet', RPC_URL: 'https://api.devnet.solana.com',
    MINT: mint, PLATFORM_ADDR: platform.address,
  };
  return { app, env, db, rpc, clock, files, platform, buyer, other, original, voice, mint, addresses };
}

/** One request to the Worker. Same-site Origin on writes unless opts.origin is given (null = no Origin header). */
export async function call(w, method, path, body, { cookie, origin, headers = {} } = {}) {
  const h = { accept: 'application/json', ...headers };
  if (method !== 'GET' && method !== 'HEAD') {
    const o = origin === undefined ? BASE : origin;
    if (o !== null) h.origin = o;
  }
  if (cookie) h.cookie = cookie;
  const init = { method, headers: h };
  if (body !== undefined) {
    h['content-type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const waits = [];
  const res = await w.app.fetch(new Request(BASE + path, init), w.env, { waitUntil: (p) => waits.push(p), passThroughOnException() {} });
  await Promise.all(waits);
  return res;
}

/** Sign in as `signer` (nonce → signMessage → verify). → "sl_sess=…" for the cookie header. */
export async function login(w, signer) {
  const r1 = await call(w, 'POST', '/api/auth/nonce', { wallet: signer.address });
  if (r1.status !== 200) throw new Error(`nonce: HTTP ${r1.status}`);
  const { message } = await r1.json();
  const signature = b64(await signBytes(signer.keyPair.privateKey, new TextEncoder().encode(message)));
  const r2 = await call(w, 'POST', '/api/auth/verify', { wallet: signer.address, message, signature });
  if (r2.status !== 200) throw new Error(`verify: HTTP ${r2.status} ${await r2.text()}`);
  return r2.headers.get('set-cookie').split(';')[0];
}

/** The buyer's wallet adds its signature to the server-built transaction. */
export async function signAsBuyer(txB64, signer) {
  const { tx } = decodeWire(txB64);
  return getBase64EncodedWireTransaction(await partiallySignTransaction([signer.keyPair], tx));
}

/** create → sign → submit. → { cookie, created (json), submit (Response), result (json) } */
export async function buy(w, signer, productId, { cookie } = {}) {
  cookie ??= await login(w, signer);
  const r = await call(w, 'POST', '/api/orders', { productId }, { cookie });
  const created = await r.json();
  if (r.status !== 201) throw new Error(`create: HTTP ${r.status} ${JSON.stringify(created)}`);
  const signed = await signAsBuyer(created.txB64, signer);
  const submit = await call(w, 'POST', `/api/orders/${created.order.id}/submit`, { txB64: signed }, { cookie });
  return { cookie, created, signed, submit, result: await submit.json() };
}

export { decodeWire };
