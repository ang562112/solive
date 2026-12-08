#!/usr/bin/env node
// Solive devnet setup (devnet only). Safe to run again: it reuses every key, the mint and the token accounts it finds.
//   node scripts/devnet-setup.mjs             do it
//   node scripts/devnet-setup.mjs --dry-run   read devnet and build + sign every transaction, but send nothing and
//                                             write no file (no SOL needed)
//   node scripts/devnet-setup.mjs --new-platform   only when seed/addresses.json names a platform whose key is lost:
//                                             make a new platform key (and so a new mint); without it the script stops
//
// 1. Keys: reuses PLATFORM_SECRET / DEMO_BUYER_SECRET / CREATOR_*_SECRET from .dev.vars, makes the missing ones
//    (64-byte base58). A platform named in seed/addresses.json whose PLATFORM_SECRET is gone is never replaced silently
//    (its SOL and the mint authority stay with that key): the script stops (exit 3) unless --new-platform is given.
//    SESSION_SECRET = random 32 bytes. DGRID_API_KEY (= SSNS/.env DGRID_DEEPSEEK_API_KEY),
//    ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID are copied from ../.env file to file. .dev.vars is written (0600)
//    before anything touches the network, so a new key is never lost.
// 2. SOL: if the platform has under 0.5 SOL, requestAirdrop 1 SOL, then 3 retries of 0.5 SOL 15–30 s apart
//    (a 410 "faucet closed" answer stops the retries at once). Still under 0.02 SOL → prints the
//    faucet.solana.com guide (public address only) and exits with code 2; run again after funding.
// 3. tUSDC mint (decimals 6, mint authority = platform, no freeze authority) unless seed/addresses.json already
//    names a matching one. A new mint's address is saved as `pendingMint` in seed/addresses.json before it is sent, so
//    a run that gave up waiting reuses it next time if it landed late. Then writes seed/addresses.json and
//    wrangler.toml [vars] MINT / PLATFORM_ADDR right away.
// 4. Associated token accounts for the three payees (original creator, voice creator, platform) and the demo buyer
//    (create-idempotent, paid by the platform), and tops the demo buyer up to 100 tUSDC.
// 5. Checks getTokenAccountBalance(demo buyer ATA) ≥ 100 tUSDC.
// Every transaction signature is printed as a devnet Explorer link. Secret values are never printed.
// Creator wallets are demo test wallets that only receive; they are not real people.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPair,
  generateKeyPairSigner,
  getAddressFromPublicKey,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  isAddress,
  isSome,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';
import { getCreateAccountInstruction } from '@solana-program/system';
import {
  TOKEN_PROGRAM_ADDRESS,
  fetchMaybeMint,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getInitializeMint2Instruction,
  getMintSize,
  getMintToCheckedInstruction,
} from '@solana-program/token';
import { DECIMALS, explorerAddress, explorerTx, readSolanaConfig, signerFromSecret } from '../src/worker/solana/config.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEV_VARS = resolve(ROOT, '.dev.vars');
const ADDRESSES = resolve(ROOT, 'seed/addresses.json');
const WRANGLER = resolve(ROOT, 'wrangler.toml');
const SSNS_ENV = resolve(ROOT, '../.env'); // /Users/pokki/Desktop/SSNS/.env

const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const SOL = 1_000_000_000n;
const WANT_LAMPORTS = SOL / 2n; // below this the platform asks for an airdrop
const MIN_SETUP_LAMPORTS = SOL / 50n; // 0.02 SOL covers the mint + 4 token accounts + fees
const AIRDROPS = [SOL, SOL / 2n, SOL / 2n, SOL / 2n]; // first try + 3 retries
const RETRY_WAIT_S = [15, 20, 30];
const DEMO_BUYER_UNITS = 100n * 10n ** BigInt(DECIMALS); // 100 tUSDC

// .dev.vars order. CREATOR_*_SECRET are the demo receiving wallets: local only, never uploaded.
export const DEV_VAR_KEYS = [
  'PLATFORM_SECRET', 'SESSION_SECRET', 'DGRID_API_KEY', 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID',
  'DEMO_BUYER_SECRET', 'CREATOR_ORIGINAL_SECRET', 'CREATOR_VOICE_SECRET',
];
// .dev.vars name ← SSNS/.env name
const COPY_FROM_SSNS = [
  ['DGRID_API_KEY', 'DGRID_DEEPSEEK_API_KEY'],
  ['ELEVENLABS_API_KEY', 'ELEVENLABS_API_KEY'],
  ['ELEVENLABS_VOICE_ID', 'ELEVENLABS_VOICE_ID'],
];
const DEV_VARS_HEADER = [
  '# Solive local secrets (devnet only), written by scripts/devnet-setup.mjs. Never commit, never print.',
  '# Deployed Worker: PLATFORM_SECRET, SESSION_SECRET, DGRID_API_KEY, ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID',
  '# go in with `npx wrangler secret put <NAME>`. DEMO_BUYER_SECRET (e2e) and CREATOR_*_SECRET (demo receiving',
  '# test wallets) stay on this machine only.',
];

// ── pure helpers (tested in test/solana-config.test.mjs) ──

/**
 * Which tUSDC mint to use. `usable(addr)` → is it an initialized 6-decimal mint whose authority is this platform.
 * → {mint, how:'reused'} (seed/addresses.json or wrangler.toml) · {mint, how:'pending'} (an earlier run sent it, gave up
 * waiting, and it landed) · {mint:null, how:'new'} (make one; `previous` = the unusable one that was named, if any)
 */
export async function chooseMint({ prev = {}, tomlMint = '', usable }) {
  const named = prev.mint || tomlMint || '';
  if (named && (await usable(named))) return { mint: named, how: 'reused' };
  if (prev.pendingMint && prev.pendingMint !== named && (await usable(prev.pendingMint))) return { mint: prev.pendingMint, how: 'pending' };
  return { mint: null, how: 'new', previous: named || null };
}

/**
 * What to do about the platform key. → {action:'reuse'} · {action:'new', replacing?} · {action:'stop', message}
 * A platform address recorded in seed/addresses.json without its PLATFORM_SECRET is a lost key, not a first run: making a
 * new one silently would strand the SOL funded to the old address and the mint it controls.
 */
export function platformKeyPlan({ hasSecret, prev = {}, newPlatform = false }) {
  if (hasSecret) return { action: 'reuse' };
  if (!prev.platform) return { action: 'new' };
  if (newPlatform) return { action: 'new', replacing: prev.platform };
  return {
    action: 'stop',
    message: `seed/addresses.json names the platform ${prev.platform}, but .dev.vars has no PLATFORM_SECRET for it.\n`
      + '  Put the key back in .dev.vars (PLATFORM_SECRET=…) and run again. To give up that address and its SOL and start\n'
      + '  over with a new platform key and a new mint, run again with --new-platform.',
  };
}

/** A new extractable ed25519 key pair → { secret: 64-byte (seed + public key) base58, address }. */
export async function newSecret() {
  const kp = await generateKeyPair(true);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey)); // 16-byte header + 32-byte seed
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  if (pkcs8.length !== 48 || pub.length !== 32) throw new Error('unexpected ed25519 key export size');
  const bytes = new Uint8Array(64);
  bytes.set(pkcs8.subarray(16), 0);
  bytes.set(pub, 32);
  const secret = getBase58Decoder().decode(bytes);
  bytes.fill(0);
  pkcs8.fill(0);
  return { secret, address: await getAddressFromPublicKey(kp.publicKey) };
}

/** dotenv text → Map (KEY=value, `export`, '…' literal, "…" with \n, unquoted with trailing # comment). */
export function parseDotenv(text) {
  const map = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
    else if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\\n/g, '\n');
    else v = v.replace(/\s+#.*$/, '');
    map.set(m[1], v);
  }
  return map;
}

function dotenvValue(key, v) {
  if (/^[A-Za-z0-9_\-.:/+=@]*$/.test(v)) return v;
  if (!v.includes("'") && !/[\r\n]/.test(v)) return `'${v}'`; // single quotes are literal in dotenv
  throw new Error(`${key}: value has characters .dev.vars cannot hold`);
}

/** Map → .dev.vars text: header, `order` keys first, then any other keys that were already there. */
export function renderDevVars(map, order = DEV_VAR_KEYS) {
  const lines = [...DEV_VARS_HEADER];
  const keys = [...order.filter((k) => map.has(k)), ...[...map.keys()].filter((k) => !order.includes(k))];
  for (const k of keys) lines.push(`${k}=${dotenvValue(k, map.get(k) ?? '')}`);
  return `${lines.join('\n')}\n`;
}

/** Sets KEY = "value" lines inside the [vars] table of wrangler.toml text; other tables and comments are untouched. */
export function setTomlVars(text, vars) {
  const lines = String(text).split('\n');
  const start = lines.findIndex((l) => /^\s*\[vars\]\s*(#.*)?$/.test(l));
  if (start < 0) throw new Error('wrangler.toml has no [vars] section');
  let end = lines.findIndex((l, i) => i > start && /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  for (const [key, value] of Object.entries(vars)) {
    const re = new RegExp(`^\\s*${key}\\s*=`);
    const line = `${key} = ${JSON.stringify(String(value))}`;
    const i = lines.findIndex((l, j) => j > start && j < end && re.test(l));
    if (i >= 0) {
      lines[i] = line;
    } else {
      let at = end;
      while (at - 1 > start && lines[at - 1].trim() === '') at -= 1;
      lines.splice(at, 0, line);
      end += 1;
    }
  }
  return lines.join('\n');
}

// ── files ──

function writeAtomic(path, text, mode) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text, mode ? { mode } : undefined);
  if (mode) chmodSync(tmp, mode);
  renameSync(tmp, path);
}

function readJsonIfAny(path) {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    console.warn(`  ! ${path} is not valid JSON; ignoring it`);
    return {};
  }
}

function tomlVar(text, key) {
  const m = String(text).match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, 'm'));
  return m ? m[1] : '';
}

// ── chain ──

const json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));
const sol = (l) => `${(Number(l) / 1e9).toFixed(4)} SOL`;
const signatures = []; // { label, sig }
const DRY_RUN = process.argv.includes('--dry-run');
const NEW_PLATFORM = process.argv.includes('--new-platform');
const RERUN_HINT = 'it may still land: check the link and wait a minute before running again';

function describe(err) {
  const logs = err?.context?.logs;
  const cause = err?.cause?.message ? ` (${err.cause.message})` : '';
  return `${err?.message || err}${cause}${Array.isArray(logs) ? `\n      logs: ${logs.slice(-6).join(' | ')}` : ''}`;
}

async function confirm(rpc, sig, { timeoutMs = 90_000, hint = RERUN_HINT } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const { value } = await rpc.getSignatureStatuses([sig]).send();
    const st = value[0];
    if (st?.err) throw new Error(`transaction failed on chain: ${json(st.err)} — ${explorerTx(sig)}`);
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return;
    await sleep(1500);
  }
  throw new Error(`not confirmed within ${timeoutMs / 1000}s — ${explorerTx(sig)} (${hint})`);
}

async function sendTx(rpc, feePayer, instructions, label, hint = RERUN_HINT) {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const tx = await signTransactionMessageWithSigners(message);
  const sig = getSignatureFromTransaction(tx);
  const wire = getBase64EncodedWireTransaction(tx);
  if (DRY_RUN) {
    const bytes = Buffer.from(wire, 'base64').length;
    console.log(`  ${label}: dry run, built and signed ${instructions.length} instructions (${bytes} bytes), not sent`);
    return null;
  }
  await rpc.sendTransaction(wire, { encoding: 'base64', preflightCommitment: 'confirmed' }).send();
  console.log(`  ${label}: sent ${explorerTx(sig)}`);
  await confirm(rpc, sig, { hint });
  console.log(`  ${label}: confirmed`);
  signatures.push({ label, sig });
  return sig;
}

class Blocked extends Error {}
class Stopped extends Error {} // needs the user's decision (lost platform key): exit 3, nothing sent or written

/**
 * requestAirdrop as a plain JSON-RPC call, so a refusal comes back with the node's own message
 * (kit's HTTP transport drops the body). Throws Error with .status (HTTP) and .rpcCode on refusal.
 */
async function requestAirdrop(rpcUrl, address, amount) {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'requestAirdrop', params: [address, Number(amount), { commitment: 'confirmed' }] }),
    signal: AbortSignal.timeout(30_000),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    // non-JSON body (proxy page, empty 429): fall through with the HTTP status
  }
  if (res.ok && typeof body?.result === 'string') return body.result;
  const err = new Error(`HTTP ${res.status}${body?.error?.message ? `: ${String(body.error.message).slice(0, 200)}` : ''}`);
  err.status = res.status;
  err.rpcCode = body?.error?.code;
  throw err;
}

async function ensureSol(rpc, rpcUrl, platform) {
  const balance = (await rpc.getBalance(platform, { commitment: 'confirmed' }).send()).value;
  console.log(`  platform balance: ${sol(balance)}`);
  if (balance >= WANT_LAMPORTS) {
    console.log('  enough SOL, no airdrop needed');
    return balance;
  }
  if (DRY_RUN) {
    console.log('  dry run: no airdrop requested');
    return balance;
  }
  for (let i = 0; i < AIRDROPS.length; i += 1) {
    if (i > 0) {
      const wait = RETRY_WAIT_S[i - 1] ?? 30;
      console.log(`  retry ${i}/3 in ${wait}s`);
      await sleep(wait * 1000);
    }
    try {
      const sig = await requestAirdrop(rpcUrl, platform, AIRDROPS[i]);
      console.log(`  airdrop ${sol(AIRDROPS[i])}: sent ${explorerTx(sig)}`);
      await confirm(rpc, sig, { timeoutMs: 60_000 });
      signatures.push({ label: `airdrop ${sol(AIRDROPS[i])}`, sig });
      const after = (await rpc.getBalance(platform, { commitment: 'confirmed' }).send()).value;
      console.log(`  airdrop confirmed, platform balance: ${sol(after)}`);
      return after;
    } catch (err) {
      console.log(`  airdrop ${sol(AIRDROPS[i])} failed: ${describe(err).split('\n')[0].slice(0, 240)}`);
      // 410 = this RPC's faucet is switched off for good; waiting and retrying cannot help
      if (err.status === 410 || err.rpcCode === 410) {
        console.log('  (410: the RPC faucet is closed on this cluster, no more retries)');
        break;
      }
    }
  }
  if (balance >= MIN_SETUP_LAMPORTS) {
    console.log(`  ! airdrop refused, continuing with ${sol(balance)} (enough for setup; top up later for fees)`);
    return balance;
  }
  console.log('\n  devnet airdrop is blocked. Get devnet SOL for the platform address, then run this script again:');
  console.log('    https://faucet.solana.com  (GitHub sign-in)');
  console.log(`    address: ${platform}`);
  throw new Blocked('airdrop blocked');
}

async function usableMint(rpc, mint, platform) {
  if (!mint || !isAddress(mint)) return false;
  try {
    const acc = await fetchMaybeMint(rpc, mint, { commitment: 'confirmed' });
    if (!acc.exists || acc.programAddress !== TOKEN_PROGRAM_ADDRESS) return false;
    const m = acc.data;
    return m.isInitialized && m.decimals === DECIMALS && isSome(m.mintAuthority) && m.mintAuthority.value === platform;
  } catch {
    return false; // not a mint account
  }
}

// ── main ──

async function wallet(vars, envName, label, prevAddress) {
  const existing = vars.get(envName);
  if (existing) {
    const signer = await signerFromSecret(existing, envName);
    console.log(`  ${label}: ${signer.address} (reused)`);
    return { address: signer.address, signer };
  }
  if (prevAddress && !envName.startsWith('PLATFORM') && !envName.startsWith('DEMO')) {
    // receive-only demo wallet whose key is not on this machine: keep its public address
    console.log(`  ${label}: ${prevAddress} (reused address from seed/addresses.json)`);
    return { address: prevAddress, signer: null };
  }
  const { secret } = await newSecret();
  vars.set(envName, secret);
  const signer = await signerFromSecret(secret, envName);
  console.log(`  ${label}: ${signer.address} (new)`);
  return { address: signer.address, signer };
}

async function main() {
  const wranglerText = readFileSync(WRANGLER, 'utf8');
  const cfg = readSolanaConfig({ CLUSTER: 'devnet', RPC_URL: process.env.RPC_URL || tomlVar(wranglerText, 'RPC_URL') });
  const prev = readJsonIfAny(ADDRESSES);
  // host only: a custom RPC_URL may carry an API key in its path or query
  console.log(`Solive devnet setup — RPC ${new URL(cfg.rpcUrl).host}${DRY_RUN ? ' (dry run: nothing is sent or written)' : ''}`);

  // 1. keys and .dev.vars
  console.log('\n[1/5] keys (.dev.vars)');
  const vars = existsSync(DEV_VARS) ? parseDotenv(readFileSync(DEV_VARS, 'utf8')) : new Map();
  const plan = platformKeyPlan({ hasSecret: !!vars.get('PLATFORM_SECRET'), prev, newPlatform: NEW_PLATFORM });
  if (plan.action === 'stop') {
    console.log(`\n  STOP: ${plan.message}`);
    throw new Stopped('platform key missing');
  }
  if (plan.replacing) console.log(`  ! --new-platform: replacing platform ${plan.replacing} (its SOL and mint stay with the lost key)`);
  const platform = await wallet(vars, 'PLATFORM_SECRET', 'platform', prev.platform);
  const creatorOriginal = await wallet(vars, 'CREATOR_ORIGINAL_SECRET', 'creator (original, demo)', prev.creatorOriginal);
  const creatorVoice = await wallet(vars, 'CREATOR_VOICE_SECRET', 'creator (voice, demo)', prev.creatorVoice);
  const demoBuyer = await wallet(vars, 'DEMO_BUYER_SECRET', 'demo buyer', prev.demoBuyer);
  if (vars.get('SESSION_SECRET')) {
    console.log('  SESSION_SECRET: reused');
  } else {
    vars.set('SESSION_SECRET', randomBytes(32).toString('hex'));
    console.log('  SESSION_SECRET: new (32 random bytes)');
  }
  const ssns = existsSync(SSNS_ENV) ? parseDotenv(readFileSync(SSNS_ENV, 'utf8')) : new Map();
  for (const [to, from] of COPY_FROM_SSNS) {
    const v = ssns.get(from);
    if (v) {
      vars.set(to, v);
      console.log(`  ${to}: copied from SSNS/.env ${from}`);
    } else if (vars.get(to)) {
      console.log(`  ${to}: kept (SSNS/.env has no ${from})`);
    } else {
      vars.set(to, '');
      console.log(`  ${to}: MISSING — add ${from} to SSNS/.env and run again`);
    }
  }
  if (DRY_RUN) {
    renderDevVars(vars); // still checks every value can be stored
    console.log('  dry run: .dev.vars not written');
  } else {
    writeAtomic(DEV_VARS, renderDevVars(vars), 0o600);
    console.log('  wrote .dev.vars (0600, values not shown)');
  }

  const rpc = createSolanaRpc(cfg.rpcUrl);
  const genesis = await rpc.getGenesisHash().send();
  if (genesis !== DEVNET_GENESIS) throw new Error(`RPC is not devnet (genesis ${genesis}); refusing to continue`);

  // 2. SOL
  console.log('\n[2/5] platform SOL');
  await ensureSol(rpc, cfg.rpcUrl, platform.address);

  // 3. mint
  console.log('\n[3/5] tUSDC mint (decimals 6, authority = platform)');
  const picked = await chooseMint({ prev, tomlMint: tomlVar(wranglerText, 'MINT'), usable: (m) => usableMint(rpc, m, platform.address) });
  let mint = picked.mint;
  if (picked.how === 'reused') {
    console.log(`  mint: ${mint} (reused) ${explorerAddress(mint)}`);
  } else if (picked.how === 'pending') {
    console.log(`  mint: ${mint} (reused: the earlier run's pending mint landed) ${explorerAddress(mint)}`);
  } else {
    if (picked.previous) console.log(`  previous mint ${picked.previous} is missing or not owned by this platform key; making a new one`);
    const mintSigner = await generateKeyPairSigner();
    const space = getMintSize();
    const rent = await rpc.getMinimumBalanceForRentExemption(BigInt(space)).send();
    if (!DRY_RUN) {
      // recorded before sending: if the confirmation wait gives up, the next run finds this mint instead of a new one
      writeAtomic(ADDRESSES, `${JSON.stringify({ ...prev, platform: platform.address, pendingMint: mintSigner.address }, null, 2)}\n`);
    }
    await sendTx(rpc, platform.signer, [
      getCreateAccountInstruction({
        payer: platform.signer, newAccount: mintSigner, lamports: rent, space, programAddress: TOKEN_PROGRAM_ADDRESS,
      }),
      getInitializeMint2Instruction({ mint: mintSigner.address, decimals: DECIMALS, mintAuthority: platform.address }),
    ], 'create mint', `it may still land; its address ${mintSigner.address} is saved as pendingMint in seed/addresses.json and the next run reuses it if it did`);
    mint = mintSigner.address;
    console.log(`  mint: ${mint} (new) ${explorerAddress(mint)}`);
  }
  const addresses = {
    mint,
    platform: platform.address,
    creatorOriginal: creatorOriginal.address,
    creatorVoice: creatorVoice.address,
    demoBuyer: demoBuyer.address,
  };
  if (DRY_RUN) {
    setTomlVars(readFileSync(WRANGLER, 'utf8'), { MINT: mint, PLATFORM_ADDR: platform.address }); // checks [vars] exists
    console.log('  dry run: seed/addresses.json and wrangler.toml not written');
  } else {
    writeAtomic(ADDRESSES, `${JSON.stringify(addresses, null, 2)}\n`);
    writeAtomic(WRANGLER, setTomlVars(readFileSync(WRANGLER, 'utf8'), { MINT: mint, PLATFORM_ADDR: platform.address }));
    console.log('  wrote seed/addresses.json and wrangler.toml [vars] MINT, PLATFORM_ADDR');
  }

  // 4. token accounts + demo buyer top-up
  console.log('\n[4/5] token accounts (3 payees + demo buyer) and 100 tUSDC for the demo buyer');
  const owners = [
    ['creatorOriginal', creatorOriginal.address],
    ['creatorVoice', creatorVoice.address],
    ['platform', platform.address],
    ['demoBuyer', demoBuyer.address],
  ];
  const atas = {};
  for (const [name, owner] of owners) {
    [atas[name]] = await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  }
  const { value: infos } = await rpc
    .getMultipleAccounts(owners.map(([name]) => atas[name]), { encoding: 'base64', commitment: 'confirmed' })
    .send();
  const instructions = [];
  owners.forEach(([name, owner], i) => {
    if (infos[i]) {
      console.log(`  ${name} ATA ${atas[name]} (exists)`);
    } else {
      console.log(`  ${name} ATA ${atas[name]} (create)`);
      instructions.push(getCreateAssociatedTokenIdempotentInstruction({ payer: platform.signer, ata: atas[name], owner, mint }));
    }
  });
  let buyerUnits = 0n;
  if (infos[3]) {
    buyerUnits = BigInt((await rpc.getTokenAccountBalance(atas.demoBuyer, { commitment: 'confirmed' }).send()).value.amount);
  }
  if (buyerUnits < DEMO_BUYER_UNITS) {
    const amount = DEMO_BUYER_UNITS - buyerUnits;
    console.log(`  demo buyer has ${buyerUnits} units → mint ${amount} units`);
    instructions.push(getMintToCheckedInstruction({
      mint, token: atas.demoBuyer, mintAuthority: platform.signer, amount, decimals: DECIMALS,
    }));
  } else {
    console.log(`  demo buyer already has ${buyerUnits} units (≥ 100 tUSDC), no mint`);
  }
  if (instructions.length) await sendTx(rpc, platform.signer, instructions, 'token accounts + mint');

  // 5. check
  if (DRY_RUN) {
    console.log('\nDry run done: every transaction above was built and signed locally; nothing was sent or written.');
    return;
  }
  console.log('\n[5/5] check');
  const bal = (await rpc.getTokenAccountBalance(atas.demoBuyer, { commitment: 'confirmed' }).send()).value;
  console.log(`  getTokenAccountBalance(demo buyer ATA) = ${bal.uiAmountString} tUSDC (${bal.amount} units, decimals ${bal.decimals})`);
  if (bal.decimals !== DECIMALS || BigInt(bal.amount) < DEMO_BUYER_UNITS) throw new Error('demo buyer balance is below 100 tUSDC');
  const solLeft = (await rpc.getBalance(platform.address, { commitment: 'confirmed' }).send()).value;
  console.log(`  platform SOL left: ${sol(solLeft)}`);

  console.log('\nDone (public values only):');
  console.log(`  mint             ${mint}  ${explorerAddress(mint)}`);
  for (const [name, owner] of owners) console.log(`  ${name.padEnd(16)} ${owner}  ATA ${atas[name]}`);
  for (const { label, sig } of signatures) console.log(`  ${label}: ${explorerTx(sig)}`);
  if (!signatures.length) console.log('  (no new transactions: everything already existed)');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  main().catch((err) => {
    if (err instanceof Blocked) {
      process.exitCode = 2;
      return;
    }
    if (err instanceof Stopped) {
      process.exitCode = 3;
      return;
    }
    console.error(`\ndevnet-setup failed: ${describe(err)}`);
    process.exitCode = 1;
  });
}
