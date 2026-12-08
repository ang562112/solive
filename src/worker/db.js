// D1 reads and writes for the Worker (schema: migrations/0001_init.sql). Money in integer units, times in unix ms.
// D1 cannot bind bigint (R10): callers pass Number / string.

const ORDER_COLS = `id, wallet, product_id, amount_units, status, msg_hash, tx_b64, signature, last_valid_block_height,
  expires_at, error, created_at, updated_at`;

export const OPEN_STATUSES = ['created', 'submitted'];

// ---- catalog -------------------------------------------------------------------------------------------------------

export async function getCharacterBySlug(db, slug) {
  return db.prepare('SELECT * FROM characters WHERE slug = ?1').bind(String(slug)).first();
}

/** Characters shown on Explore (listed = 1), oldest first. */
export async function listListedCharacters(db) {
  const { results } = await db.prepare('SELECT * FROM characters WHERE listed = 1 ORDER BY created_at, id').all();
  return results;
}

/** Products of a character; active only unless { all: true }. Cheapest first is not assumed: created order. */
export async function listProducts(db, characterId, { all = false } = {}) {
  const sql = `SELECT * FROM products WHERE character_id = ?1 ${all ? '' : 'AND active = 1'} ORDER BY created_at, id`;
  const { results } = await db.prepare(sql).bind(characterId).all();
  return results;
}

export async function getProduct(db, id) {
  if (typeof id !== 'string' || !id) return null;
  return db.prepare('SELECT * FROM products WHERE id = ?1').bind(id).first();
}

/** Product + the slug and owner of its character. */
export async function getProductWithCharacter(db, id) {
  if (typeof id !== 'string' || !id) return null;
  return db
    .prepare(`SELECT p.*, c.slug AS character_slug, c.owner_wallet AS character_owner
      FROM products p LEFT JOIN characters c ON c.id = p.character_id WHERE p.id = ?1`)
    .bind(id)
    .first();
}

/**
 * Revenue split rows of a product with the payee's name and wallet, biggest share first
 * (money.splitUnits gives the rounding remainder to the first row).
 * → [{ creatorId, role, bps, name, wallet }]
 */
export async function getSplits(db, productId) {
  const { results } = await db
    .prepare(`SELECT s.creator_id, s.role, s.bps, c.name, c.wallet
      FROM revenue_splits s LEFT JOIN creators c ON c.id = s.creator_id
      WHERE s.product_id = ?1 ORDER BY s.bps DESC, s.creator_id`)
    .bind(productId)
    .all();
  return results.map((r) => ({ creatorId: r.creator_id, role: r.role, bps: r.bps, name: r.name ?? null, wallet: r.wallet ?? null }));
}

/** Split rows of many products at once → Map productId → rows (same shape as getSplits). */
export async function getSplitsFor(db, productIds) {
  const out = new Map(productIds.map((id) => [id, []]));
  if (!productIds.length) return out;
  const marks = productIds.map((_, i) => `?${i + 1}`).join(', ');
  const { results } = await db
    .prepare(`SELECT s.product_id, s.creator_id, s.role, s.bps, c.name, c.wallet
      FROM revenue_splits s LEFT JOIN creators c ON c.id = s.creator_id
      WHERE s.product_id IN (${marks}) ORDER BY s.bps DESC, s.creator_id`)
    .bind(...productIds)
    .all();
  for (const r of results) {
    out.get(r.product_id)?.push({ creatorId: r.creator_id, role: r.role, bps: r.bps, name: r.name ?? null, wallet: r.wallet ?? null });
  }
  return out;
}

/** How many wallets own each product (for "popular" on Explore). → Map productId → n */
export async function ownerCounts(db, productIds) {
  const out = new Map(productIds.map((id) => [id, 0]));
  if (!productIds.length) return out;
  const marks = productIds.map((_, i) => `?${i + 1}`).join(', ');
  const { results } = await db
    .prepare(`SELECT product_id, COUNT(*) AS n FROM collections WHERE product_id IN (${marks}) GROUP BY product_id`)
    .bind(...productIds)
    .all();
  for (const r of results) out.set(r.product_id, Number(r.n));
  return out;
}

// ---- users ---------------------------------------------------------------------------------------------------------

/** The user's row, created with the default limit (20 tUSDC) the first time. */
export async function ensureUser(db, wallet, now) {
  await db.prepare('INSERT INTO users (wallet, created_at) VALUES (?1, ?2) ON CONFLICT (wallet) DO NOTHING').bind(wallet, now).run();
  return db.prepare('SELECT wallet, daily_limit_units, created_at FROM users WHERE wallet = ?1').bind(wallet).first();
}

export async function setDailyLimit(db, wallet, units, now) {
  await ensureUser(db, wallet, now);
  await db.prepare('UPDATE users SET daily_limit_units = ?2 WHERE wallet = ?1').bind(wallet, units).run();
}

/**
 * Spend of a wallet since `since` (unix ms, the start of today): paid orders, and open orders (created / submitted)
 * that may still be paid. → { paid, open }
 */
export async function spentSince(db, wallet, since) {
  const row = await db
    .prepare(`SELECT
        COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_units END), 0) AS paid,
        COALESCE(SUM(CASE WHEN status IN ('created', 'submitted') THEN amount_units END), 0) AS open
      FROM orders WHERE wallet = ?1 AND created_at >= ?2`)
    .bind(wallet, since)
    .first();
  return { paid: Number(row?.paid ?? 0), open: Number(row?.open ?? 0) };
}

// ---- nonces --------------------------------------------------------------------------------------------------------

export async function putNonce(db, { nonce, wallet, expiresAt, now }) {
  await db.batch([
    db.prepare('DELETE FROM nonces WHERE expires_at < ?1').bind(now),
    db.prepare('INSERT INTO nonces (nonce, wallet, expires_at) VALUES (?1, ?2, ?3)').bind(nonce, wallet, expiresAt),
  ]);
}

export async function getNonce(db, nonce) {
  return db.prepare('SELECT nonce, wallet, expires_at FROM nonces WHERE nonce = ?1').bind(nonce).first();
}

/** Delete-on-use. → true when this call removed it (a second use finds nothing). */
export async function takeNonce(db, nonce, wallet) {
  const r = await db.prepare('DELETE FROM nonces WHERE nonce = ?1 AND wallet = ?2').bind(nonce, wallet).run();
  return (r.meta?.changes ?? 0) > 0;
}

export async function dropNonce(db, nonce) {
  await db.prepare('DELETE FROM nonces WHERE nonce = ?1').bind(nonce).run();
}

// ---- orders --------------------------------------------------------------------------------------------------------

export async function getOrder(db, id) {
  if (typeof id !== 'string' || !id) return null;
  return db.prepare(`SELECT ${ORDER_COLS} FROM orders WHERE id = ?1`).bind(id).first();
}

/** The open (created / submitted) order of wallet + product, if any. */
export async function getOpenOrder(db, wallet, productId) {
  return db
    .prepare(`SELECT ${ORDER_COLS} FROM orders WHERE wallet = ?1 AND product_id = ?2 AND status IN ('created', 'submitted')
      ORDER BY created_at DESC LIMIT 1`)
    .bind(wallet, productId)
    .first();
}

/**
 * R9: a `created` order whose time ran out (wallet window closed, never submitted) becomes `expired`, so the
 * one-open-order index lets the next order in. Only `created`: a `submitted` one may still land (R20).
 */
export async function expireStaleOrders(db, wallet, now) {
  const r = await db
    .prepare(`UPDATE orders SET status = 'expired', error = 'expired', updated_at = ?2
      WHERE wallet = ?1 AND status = 'created' AND expires_at IS NOT NULL AND expires_at <= ?2`)
    .bind(wallet, now)
    .run();
  return r.meta?.changes ?? 0;
}

/**
 * Insert a new `created` order. Throws the D1 error on a constraint (e.g. orders_one_open when another tab won).
 * @param {{ id, wallet, productId, amountUnits, msgHash, txB64, signature, lastValidBlockHeight: number, expiresAt, now }} o
 */
export async function createOrder(db, o) {
  await db
    .prepare(`INSERT INTO orders (id, wallet, product_id, amount_units, status, msg_hash, tx_b64, signature,
        last_valid_block_height, expires_at, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, 'created', ?5, ?6, ?7, ?8, ?9, ?10, ?10)`)
    .bind(o.id, o.wallet, o.productId, o.amountUnits, o.msgHash, o.txB64, o.signature, Number(o.lastValidBlockHeight), o.expiresAt, o.now)
    .run();
}

/**
 * Atomic status change: only when the order is still in one of `from`. → true when this call changed it
 * (false = someone else moved it first; read it again).
 */
export async function markOrder(db, id, from, to, { error = null, now }) {
  const list = Array.isArray(from) ? from : [from];
  const marks = list.map((_, i) => `?${i + 5}`).join(', ');
  const r = await db
    .prepare(`UPDATE orders SET status = ?2, error = ?3, updated_at = ?4 WHERE id = ?1 AND status IN (${marks})`)
    .bind(id, to, error, now, ...list)
    .run();
  return (r.meta?.changes ?? 0) > 0;
}

/**
 * Paid, in one batch (all or nothing): order → paid, receipt, payouts, collection.
 * The chain is the truth here: a confirmed + verified transaction makes the order paid from any status.
 * Re-running for the same order changes nothing (INSERT OR IGNORE); a wallet that somehow already owns the product
 * keeps its first collection row.
 * @param {{ order: {id, wallet, product_id}, signature, slot, blockTime, verified: object,
 *   payouts: {creatorId, role, wallet, ata, units}[], now }} p
 */
export async function recordPaid(db, { order, signature, slot, blockTime, verified, payouts, now }) {
  const stmts = [
    db.prepare("UPDATE orders SET status = 'paid', signature = ?2, error = NULL, updated_at = ?3 WHERE id = ?1 AND status != 'paid'")
      .bind(order.id, signature, now),
    db.prepare(`INSERT OR IGNORE INTO payment_receipts (order_id, signature, slot, block_time, verified_json)
        VALUES (?1, ?2, ?3, ?4, ?5)`)
      .bind(order.id, signature, slot == null ? null : Number(slot), blockTime == null ? null : Number(blockTime), JSON.stringify(verified)),
    ...payouts.map((p) =>
      db.prepare(`INSERT OR IGNORE INTO payouts (order_id, creator_id, role, wallet, ata, amount_units)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6)`)
        .bind(order.id, p.creatorId, p.role, p.wallet, p.ata, p.units)),
    db.prepare('INSERT OR IGNORE INTO collections (wallet, product_id, order_id, created_at) VALUES (?1, ?2, ?3, ?4)')
      .bind(order.wallet, order.product_id, order.id, now),
  ];
  await db.batch(stmts);
}

export async function owns(db, wallet, productId) {
  const row = await db.prepare('SELECT 1 AS y FROM collections WHERE wallet = ?1 AND product_id = ?2').bind(wallet, productId).first();
  return !!row;
}

// ---- collection ----------------------------------------------------------------------------------------------------

/** What a wallet owns, newest first, with the order and receipt. */
export async function listCollection(db, wallet) {
  const { results } = await db
    .prepare(`SELECT col.product_id, col.order_id, col.created_at AS paid_at,
        o.amount_units, o.signature AS order_signature, r.signature AS receipt_signature, r.block_time,
        p.kind, p.character_id, p.title_ko, p.title_en, p.title_ja, p.desc_ko, p.desc_en, p.desc_ja,
        p.price_units, p.preview_url, p.files_json, c.slug AS character_slug, c.name_ko, c.name_en, c.name_ja
      FROM collections col
      LEFT JOIN orders o ON o.id = col.order_id
      LEFT JOIN payment_receipts r ON r.order_id = col.order_id
      LEFT JOIN products p ON p.id = col.product_id
      LEFT JOIN characters c ON c.id = p.character_id
      WHERE col.wallet = ?1 ORDER BY col.created_at DESC, col.product_id`)
    .bind(wallet)
    .all();
  return results;
}

/** files_json → array of names ([] when broken). */
export function fileNames(product) {
  try {
    const v = JSON.parse(product?.files_json || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : [];
  } catch {
    return [];
  }
}
