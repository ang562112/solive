// "test USDC 받기": POST /api/faucet → 20 tUSDC (devnet test token) to the signed-in wallet.
// Per KST day (usage table): one per wallet, 3 per visitor (salted daily hash of the IP, as chat/voice — the IP is never
// stored), 100 site-wide. The visitor cap is there because demo wallets are free to make and every new wallet costs the
// platform its token account rent (~0.002 SOL) — 100 a day keeps the platform's devnet SOL alive (final review F5).
// The visitor and site caps come from wrangler.toml [vars] FAUCET_PER_VISITOR · FAUCET_SITE_PER_DAY (integer strings,
// 1–1000; missing or odd → 3 · 100): raise them for the demo day when many people share one IP, then deploy.
// The wallet is counted first, then the visitor, then the site; a refused step gives back what was counted before it.
// The platform key pays the fee, creates the wallet's token account if it is missing (create-idempotent) and mints
// (it is the mint authority). Nobody else signs.
//   200 {status:'confirmed', signature, explorer, amountUnits}
//   202 {status:'pending', signature, explorer, amountUnits}  sent, not confirmed within the wait (it may still land)
//   429 faucet_used {nextAt, reason:'wallet'|'visitor'} | faucet_site_cap {nextAt}
//   502 faucet_failed (counts given back, try again)
// Logs: the kind of a failure only (logsafe.js errorKind: error name + Solana error code + HTTP status), never a message —
// an RPC error can carry the RPC URL, and the deployed one holds the Helius key (R36).
import {
  appendTransactionMessageInstructions,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';
import { getCreateAssociatedTokenIdempotentInstruction, getMintToCheckedInstruction } from '@solana-program/token';
import { HttpError, json } from './http.js';
import { errorKind } from './logsafe.js';
import { requireWallet } from './session.js';
import { countDaily, kstDay, kstDayStart, undoDaily, visitorKey } from './usage.js';
import { solanaConfig } from './orders.js';
import { explorerTx } from './solana/config.js';
import { submitAndConfirm, tokenAccountOf } from './solana/pay.js';

export const FAUCET_UNITS = 20_000_000; // 20 tUSDC
export const FAUCET_PER_WALLET = 1;
export const FAUCET_PER_VISITOR = 3; // default; wrangler.toml [vars] FAUCET_PER_VISITOR
export const FAUCET_SITE_PER_DAY = 100; // default; wrangler.toml [vars] FAUCET_SITE_PER_DAY
const CAP_MIN = 1;
const CAP_MAX = 1000;

/** An integer [vars] value (string, or a number if left unquoted) kept within 1–1000; missing or odd → the default. */
function capFrom(v, fallback) {
  let n = null;
  if (typeof v === 'number') n = Number.isInteger(v) ? v : null;
  else if (typeof v === 'string' && /^\s*-?\d{1,30}\s*$/.test(v)) n = Number.parseInt(v, 10);
  if (n === null || !Number.isFinite(n)) return fallback;
  return Math.min(CAP_MAX, Math.max(CAP_MIN, n));
}

/**
 * The day's caps. One IP shared by many (an event's Wi-Fi) gets FAUCET_PER_VISITOR a day in all: on the demo day
 * raise [vars] FAUCET_PER_VISITOR (and FAUCET_SITE_PER_DAY if needed) and deploy.
 */
export function faucetLimits(env) {
  return {
    perVisitor: capFrom(env?.FAUCET_PER_VISITOR, FAUCET_PER_VISITOR),
    sitePerDay: capFrom(env?.FAUCET_SITE_PER_DAY, FAUCET_SITE_PER_DAY),
  };
}

/** Signed (platform only) wire transaction: create-idempotent token account + mintToChecked to it. */
export async function buildFaucetTx({ rpc, cfg, platformSigner, wallet, units = FAUCET_UNITS }) {
  const ata = await tokenAccountOf(wallet, cfg.mint);
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(platformSigner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions([
      getCreateAssociatedTokenIdempotentInstruction({ payer: platformSigner, ata, owner: wallet, mint: cfg.mint }),
      getMintToCheckedInstruction({ mint: cfg.mint, token: ata, mintAuthority: platformSigner, amount: BigInt(units), decimals: cfg.decimals }),
    ], m),
  );
  return getBase64EncodedWireTransaction(await signTransactionMessageWithSigners(message));
}

export async function faucetRoute(ctx) {
  const wallet = await requireWallet(ctx);
  const { env, deps } = ctx;
  const db = env.DB;
  const cfg = solanaConfig(env);
  const platformSigner = await deps.platformSigner(env);
  if (wallet === platformSigner.address) throw new HttpError(409, 'platform_wallet', 'the platform wallet does not use the faucet');

  const now = deps.now();
  const day = kstDay(now);
  const nextAt = kstDayStart(now) + 86_400_000;
  const byWallet = await countDaily(db, { day, key: `faucet:${wallet}`, limit: FAUCET_PER_WALLET });
  if (!byWallet.ok) throw new HttpError(429, 'faucet_used', 'this wallet already got test USDC today; try again tomorrow (KST)', { nextAt, reason: 'wallet' });
  const caps = faucetLimits(env);
  const visitor = await visitorKey(ctx.request.headers.get('cf-connecting-ip') || '', { day, salt: env.IP_SALT || '' });
  const byVisitor = await countDaily(db, {
    day, key: `faucet:${visitor}`, limit: caps.perVisitor, siteKey: 'faucet:all', siteLimit: caps.sitePerDay,
  });
  if (!byVisitor.ok) {
    await undoDaily(db, byWallet); // the wallet keeps its turn
    if (byVisitor.reason === 'site') throw new HttpError(429, 'faucet_site_cap', 'the faucet is out for today; try again tomorrow (KST)', { nextAt });
    // reason 'visitor': the room says "this network used today's claims" (a new wallet from the same network, FU 2)
    throw new HttpError(429, 'faucet_used', `test USDC already went out ${caps.perVisitor} times from here today; try again tomorrow (KST)`, { nextAt, reason: 'visitor' });
  }
  const giveBack = async () => {
    await undoDaily(db, byVisitor);
    await undoDaily(db, byWallet);
  };

  let sent;
  try {
    const rpc = deps.rpc(env);
    const wire = await buildFaucetTx({ rpc, cfg, platformSigner, wallet });
    sent = await submitAndConfirm({ rpc, wire, timeoutMs: deps.submitTimeoutMs, pollMs: deps.pollMs });
  } catch (e) {
    console.error(`faucet: ${errorKind(e)}`); // "TypeError", "SolanaError #8100002 HTTP 429" … never the message
    await giveBack();
    throw new HttpError(502, 'faucet_failed', 'could not send test USDC; try again in a moment');
  }
  if (sent.status === 'failed') {
    console.error(`faucet: ${sent.err?.code || 'failed'}`);
    await giveBack(); // nothing landed: the wallet and the visitor keep their turns
    throw new HttpError(502, 'faucet_failed', 'could not send test USDC; try again in a moment');
  }
  const body = { status: sent.status === 'confirmed' ? 'confirmed' : 'pending', signature: sent.signature, explorer: explorerTx(sent.signature), amountUnits: FAUCET_UNITS };
  return json(body, sent.status === 'confirmed' ? 200 : 202);
}
