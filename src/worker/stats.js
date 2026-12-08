// Public on-chain numbers (Task F3): GET /api/stats — no sign-in, read by the landing band.
//   → {cluster:'devnet', paidOrders, volumeUnits, creatorPayoutUnits, creators, products, latest:[{signature, explorer, paidAt}]}
// Counted like Creator Studio: orders with status 'paid' that have a payment_receipts row (the server re-read the
// transaction on chain and verified it). Test purchases are real devnet transactions and are counted as they are.
//   paidOrders          those orders               volumeUnits  what their buyers paid (tUSDC units)
//   creatorPayoutUnits  what their payees received, the platform row (cr_platform, 500 bps) left out
//   creators            distinct wallets among those payees (platform left out)
//   products            products on sale (active = 1), every character
//   latest              the newest LATEST paid transactions: signature, Explorer link, time — nothing else
// No wallet, order id or buyer leaves here (the signature leads to the public chain record, nothing more).
// Cache: browsers may keep the answer 60 s (Cache-Control public, max-age=60); the Worker keeps it STATS_TTL_MS per
// app instance (createApp: one per isolate deployed, one per test world), so a burst of landing visits is one set of
// D1 reads. Failed reads are not kept.
import { PLATFORM_CREATOR_ID } from '../shared/catalog.js';
import { json } from './http.js';
import { CLUSTER, explorerTx } from './solana/config.js';

export const LATEST = 3;
export const STATS_TTL_MS = 10_000;
const PAID = "FROM orders o JOIN payment_receipts r ON r.order_id = o.id WHERE o.status = 'paid'";
const kept = new WeakMap(); // the app's deps → {at, body}

async function readStats(db) {
  const [orders, payees, products, latest] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(o.amount_units), 0) AS units ${PAID}`),
    db.prepare(`SELECT COALESCE(SUM(p.amount_units), 0) AS units, COUNT(DISTINCT p.wallet) AS wallets
      FROM payouts p JOIN orders o ON o.id = p.order_id JOIN payment_receipts r ON r.order_id = o.id
      WHERE o.status = 'paid' AND p.creator_id != ?1 AND p.role != 'platform' AND p.amount_units > 0`).bind(PLATFORM_CREATOR_ID),
    db.prepare('SELECT COUNT(*) AS n FROM products WHERE active = 1'),
    db.prepare(`SELECT r.signature, r.block_time, o.updated_at ${PAID}
      ORDER BY COALESCE(r.block_time * 1000, o.updated_at) DESC, o.updated_at DESC, o.id DESC LIMIT ${LATEST}`),
  ]);
  const one = (res) => res.results[0] ?? {};
  return {
    cluster: CLUSTER,
    paidOrders: Number(one(orders).n ?? 0),
    volumeUnits: Number(one(orders).units ?? 0),
    creatorPayoutUnits: Number(one(payees).units ?? 0),
    creators: Number(one(payees).wallets ?? 0),
    products: Number(one(products).n ?? 0),
    latest: latest.results.map((r) => ({
      signature: r.signature,
      explorer: explorerTx(r.signature),
      paidAt: r.block_time != null ? Number(r.block_time) * 1000 : Number(r.updated_at),
    })),
  };
}

/** GET /api/stats — public. */
export async function statsRoute({ env, deps }) {
  const now = deps.now();
  let entry = kept.get(deps);
  if (!entry || now - entry.at >= STATS_TTL_MS || now < entry.at) {
    entry = { at: now, body: await readStats(env.DB) };
    kept.set(deps, entry);
  }
  return json(entry.body, 200, { 'cache-control': 'public, max-age=60' });
}
