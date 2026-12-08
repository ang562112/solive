// Creator Studio (Task 11): register a character, sell image sets, see devnet sales and payouts.
//   GET  /api/studio/showcase/:slug             public, read-only. Reviewed (listed) characters only — today Solumi.
//                                               → {character, readOnly, products:[{…, sales, revenueUnits}], roles, totals, recent}
//   GET  /api/studio/mine                       the session wallet's characters + products + sales + payouts
//   POST /api/studio/characters                 multipart: image (png/jpeg/webp ≤ 2 MB), name_ko|en|ja (≥ 1), world,
//                                               personality, speech_style, voice_key ('default' only)
//                                               → 201 {id, slug, url:'#/room/<slug>'}  listed = 0 (link only), renderer 'static'
//                                               3 per wallet per KST day → 429 studio_daily_limit
//   POST /api/studio/characters/:id/products    multipart: kind 'image_set', title(+lang) | title_ko/en/ja, desc…,
//                                               price (0.1 … 20 tUSDC), files[] (1–4 images, ≤ 2 MB each),
//                                               coCreator? = JSON {name, wallet, bps}
//                                               split: owner = 9500 − co bps, co, platform = 500 (validateSplits).
//                                               Payee token accounts that are missing are created (create-idempotent,
//                                               paid and signed by the platform key) and confirmed before the product exists.
//   PUT  /api/studio/products/:id {price?, active?, splits?}   owner only; seeded characters (Solumi) → 403 read_only
//   GET  /api/character-image/:id               a registered character's picture: public, type chosen by the server
//   GET  /api/studio/payouts.csv?lang=&from=&to= Task F3: the session wallet's payout rows as a CSV receipt (below)
// Every number on these pages is a devnet sale the server verified on chain: orders with status 'paid' that have a
// payment_receipts row (failed · expired · cancelled · open orders are never counted, and there are no samples).
// Uploads (R28): the extension, the declared MIME type and the first bytes must all say png, jpeg or webp; the KV
// metadata type is the server's choice and stored names are the server's ('01.png' …), never the uploader's.
import {
  appendTransactionMessageInstructions,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  isAddress,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS, getCreateAssociatedTokenIdempotentInstruction } from '@solana-program/token';
import { PLATFORM_BPS, PLATFORM_CREATOR_ID, validateSplits } from '../shared/catalog.js';
import { DECIMALS, formatUnits, toUnits } from '../shared/money.js';
import { HttpError, json, randomHex, readJson } from './http.js';
import { fileNames, getSplitsFor } from './db.js';
import { requireWallet } from './session.js';
import { countDaily, kstDay, kstDayStart, readCount, undoDaily } from './usage.js';
import { solanaConfig } from './orders.js';
import { explorerTx } from './solana/config.js';
import { submitAndConfirm, tokenAccountOf } from './solana/pay.js';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // per picture (character image, each product file)
export const MAX_PRODUCT_FILES = 4;
export const CHARACTERS_PER_DAY = 3; // per wallet, KST day
export const PRODUCTS_PER_DAY = 12; // per wallet, KST day (each may cost the platform token-account rent)
export const PRODUCTS_PER_CHARACTER = 6;
// Each payee token account costs the platform ~0.002 SOL rent: transactions that create them are capped per KST day,
// per wallet and for the whole site (demo wallets are free, so the site cap is what bounds the spend).
export const ATA_TX_PER_WALLET_DAY = 12;
export const ATA_TX_SITE_DAY = 100;
export const MIN_PRICE_UNITS = 100_000; // 0.1 tUSDC
// 20 tUSDC = the purchase limit every new wallet starts with (users.daily_limit_units DEFAULT, migrations/0001) and one
// faucet claim. There is no screen to raise the limit, so a dearer product could never be bought (final review F1).
export const MAX_PRICE_UNITS = 20_000_000;
export const RECENT = 20;
const FORM_SLACK = 64 * 1024; // text fields + multipart boundaries
const DAY_MS = 86_400_000;
const LIMITS = { name: 40, world: 1200, personality: 800, speech: 800, title: 60, desc: 300, coName: 40 };

/** Server-chosen picture types: kind → content type and stored extension. */
const IMAGE = {
  png: { type: 'image/png', ext: 'png' },
  jpeg: { type: 'image/jpeg', ext: 'jpg' },
  webp: { type: 'image/webp', ext: 'webp' },
};
const BY_EXT = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp' };
const BY_MIME = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/pjpeg': 'jpeg', 'image/webp': 'webp' };
const SERVED = new Set(Object.values(IMAGE).map((x) => x.type));
const ID_RE = /^ch_[0-9a-f]{16}$/;

/** Characters made in the wizard. Seeded ones (Solumi) are the read-only showcase: nobody edits them here. */
export const isStudioCharacter = (c) => ID_RE.test(String(c?.id ?? ''));

// ---- request reading -----------------------------------------------------------------------------------------------

const tooLarge = (maxBytes) => new HttpError(413, 'too_large', `too large (max ${Math.round(maxBytes / 1024 / 1024)} MB per picture)`, { maxBytes: MAX_IMAGE_BYTES });

/** multipart body → FormData, reading at most maxBytes (413 beyond that, before the whole body is in memory). */
async function readForm(request, maxBytes) {
  const type = request.headers.get('content-type') || '';
  if (!/^multipart\/form-data/i.test(type)) throw new HttpError(400, 'bad_request', 'send the form as multipart/form-data');
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > maxBytes) throw tooLarge(maxBytes);
  const chunks = [];
  let total = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw tooLarge(maxBytes);
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  try {
    return await new Response(bytes, { headers: { 'content-type': type } }).formData();
  } catch {
    throw new HttpError(400, 'bad_request', 'the form could not be read');
  }
}

/** A text field: trimmed, control characters (but line breaks) removed, '' when missing (R11). 400 too_long. */
function textField(fd, name, max) {
  const v = typeof fd.get === 'function' ? fd.get(name) : fd[name];
  if (v == null || typeof v !== 'string') return '';
  const s = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (s.length > max) throw new HttpError(400, 'too_long', `${name} is longer than ${max} characters`, { field: name, max });
  return s;
}

/** 100000 → "0.1", 20000000 → "20" (for messages). */
const tusdc = (units) => String(units / 1_000_000);

/**
 * What a log line may say about a caught error: its name and code, never its message — an upstream message can carry
 * the RPC URL with its key (R36). → 'TypeError' · 'SolanaError 8100002' · 'Error ECONNRESET'.
 */
function errorKind(e) {
  const safe = (v) => (typeof v === 'number' || (typeof v === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(v)) ? String(v) : '');
  const name = safe(e?.name) || (e instanceof Error ? 'Error' : typeof e);
  const code = safe(e?.context?.__code) || safe(e?.code);
  return code ? `${name} ${code}` : name;
}

const isFile = (v) => v && typeof v === 'object' && typeof v.arrayBuffer === 'function' && typeof v.name === 'string';

/** First bytes → 'png' | 'jpeg' | 'webp' | null. */
export function sniffImage(b) {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
    && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
  return null;
}

/**
 * An uploaded picture → {bytes, kind, type, ext}. The name's extension, the declared type (when the browser sent one)
 * and the content must all be the same png / jpeg / webp, else 415 bad_type. > 2 MB → 413.
 */
async function readImage(file) {
  if (file.size > MAX_IMAGE_BYTES) throw tooLarge(MAX_IMAGE_BYTES);
  const byExt = BY_EXT[String(file.name).split('.').pop().toLowerCase()] ?? null;
  // a browser that does not know the type sends none or application/octet-stream: then name + content decide
  let declared = String(file.type || '').toLowerCase().split(';')[0].trim();
  if (declared === 'application/octet-stream') declared = '';
  const byMime = declared ? BY_MIME[declared] ?? null : null;
  const refuse = () => new HttpError(415, 'bad_type', 'pictures must be PNG, JPEG or WebP');
  if (!byExt || (declared && !byMime)) throw refuse();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw tooLarge(MAX_IMAGE_BYTES);
  const kind = sniffImage(bytes);
  if (!kind || kind !== byExt || (byMime && byMime !== kind)) throw refuse();
  return { bytes, kind, type: IMAGE[kind].type, ext: IMAGE[kind].ext };
}

/** "0.1" … "20" tUSDC (string or number) → units, else 400 bad_price. */
function priceUnits(v) {
  let units;
  try {
    units = toUnits(typeof v === 'number' ? v : String(v ?? '').trim());
  } catch {
    units = null;
  }
  if (units == null || units < MIN_PRICE_UNITS || units > MAX_PRICE_UNITS) {
    const range = `${tusdc(MIN_PRICE_UNITS)} and ${tusdc(MAX_PRICE_UNITS)} tUSDC`;
    throw new HttpError(400, 'bad_price', `price must be between ${range} (the top is a new buyer's daily purchase limit)`,
      { min: MIN_PRICE_UNITS, max: MAX_PRICE_UNITS });
  }
  return units;
}


// ---- D1 (studio-only SQL lives here; db.js is shared) ---------------------------------------------------------------

async function getCharacterById(db, id) {
  if (typeof id !== 'string' || !id || id.length > 64) return null;
  return db.prepare('SELECT * FROM characters WHERE id = ?1').bind(id).first();
}

async function getProductAndCharacter(db, id) {
  if (typeof id !== 'string' || !id || id.length > 64) return null;
  return db
    .prepare(`SELECT p.*, c.owner_wallet AS character_owner, c.id AS character_row_id
      FROM products p LEFT JOIN characters c ON c.id = p.character_id WHERE p.id = ?1`)
    .bind(id)
    .first();
}

/** The platform payee row (seed). 503 until the seed has run. */
async function platformPayee(db) {
  const row = await db.prepare('SELECT id, wallet FROM creators WHERE id = ?1').bind(PLATFORM_CREATOR_ID).first();
  if (!row?.wallet || !isAddress(row.wallet)) throw new HttpError(503, 'not_configured', 'the platform payee is not set up on this server yet');
  return row;
}

const marks = (list, from = 1) => list.map((_, i) => `?${i + from}`).join(', ');

/** Paid + verified sales per product → Map productId → {sales, revenueUnits}. */
async function salesByProduct(db, productIds) {
  const out = new Map(productIds.map((id) => [id, { sales: 0, revenueUnits: 0 }]));
  if (!productIds.length) return out;
  const { results } = await db
    .prepare(`SELECT o.product_id, COUNT(*) AS n, COALESCE(SUM(o.amount_units), 0) AS units
      FROM orders o JOIN payment_receipts r ON r.order_id = o.id
      WHERE o.status = 'paid' AND o.product_id IN (${marks(productIds)}) GROUP BY o.product_id`)
    .bind(...productIds)
    .all();
  for (const r of results) out.set(r.product_id, { sales: Number(r.n), revenueUnits: Number(r.units) });
  return out;
}

/** What each role actually received in paid + verified orders of these products → [{role, units}] biggest first. */
async function payoutsByRole(db, productIds) {
  if (!productIds.length) return [];
  const { results } = await db
    .prepare(`SELECT p.role, COALESCE(SUM(p.amount_units), 0) AS units
      FROM payouts p JOIN orders o ON o.id = p.order_id JOIN payment_receipts r ON r.order_id = o.id
      WHERE o.status = 'paid' AND o.product_id IN (${marks(productIds)}) GROUP BY p.role ORDER BY units DESC, p.role`)
    .bind(...productIds)
    .all();
  return results.map((r) => ({ role: r.role, units: Number(r.units) }));
}

/** The newest paid + verified orders of these products, with their payout rows. No buyer, no order id. */
async function recentSales(db, productIds, limit = RECENT) {
  if (!productIds.length) return [];
  const { results } = await db
    .prepare(`SELECT o.id, o.product_id, o.amount_units, o.updated_at, r.signature, r.block_time,
        p.title_ko, p.title_en, p.title_ja
      FROM orders o JOIN payment_receipts r ON r.order_id = o.id LEFT JOIN products p ON p.id = o.product_id
      WHERE o.status = 'paid' AND o.product_id IN (${marks(productIds)})
      ORDER BY COALESCE(r.block_time * 1000, o.updated_at) DESC, o.id LIMIT ${Number(limit)}`)
    .bind(...productIds)
    .all();
  if (!results.length) return [];
  const ids = results.map((r) => r.id);
  const { results: rows } = await db
    .prepare(`SELECT p.order_id, p.role, p.wallet, p.amount_units, c.name FROM payouts p LEFT JOIN creators c ON c.id = p.creator_id
      WHERE p.order_id IN (${marks(ids)}) ORDER BY p.amount_units DESC, p.role`)
    .bind(...ids)
    .all();
  const byOrder = new Map(ids.map((id) => [id, []]));
  for (const r of rows) byOrder.get(r.order_id)?.push({ role: r.role, name: r.name ?? null, wallet: r.wallet, units: Number(r.amount_units) });
  return results.map((r) => ({
    signature: r.signature,
    explorer: explorerTx(r.signature),
    productId: r.product_id,
    title: { ko: r.title_ko ?? null, en: r.title_en ?? null, ja: r.title_ja ?? null },
    amountUnits: Number(r.amount_units),
    paidAt: r.block_time != null ? Number(r.block_time) * 1000 : Number(r.updated_at),
    payouts: byOrder.get(r.id) ?? [],
  }));
}

// ---- views ---------------------------------------------------------------------------------------------------------

const names3 = (row, prefix) => ({ ko: row[`${prefix}_ko`] ?? null, en: row[`${prefix}_en`] ?? null, ja: row[`${prefix}_ja`] ?? null });

function characterSummary(c) {
  return {
    id: c.id,
    slug: c.slug,
    url: `#/room/${c.slug}`,
    name: names3(c, 'name'),
    imageUrl: c.renderer === 'frames' && String(c.image_key || '').endsWith('/') ? `${c.image_key}idle.jpg` : c.image_key,
    renderer: c.renderer,
    listed: c.listed === 1,
    readOnly: !isStudioCharacter(c),
    createdAt: c.created_at,
  };
}

function productSummary(p, splits = [], sales = { sales: 0, revenueUnits: 0 }, { owner = false } = {}) {
  return {
    id: p.id,
    kind: p.kind,
    title: names3(p, 'title'),
    desc: names3(p, 'desc'),
    priceUnits: Number(p.price_units),
    active: Number(p.active) === 1,
    previewUrl: p.preview_url,
    fileCount: fileNames(p).length,
    splits: splits.map((s) => (owner ? { role: s.role, name: s.name, wallet: s.wallet, bps: s.bps } : { role: s.role, name: s.name, bps: s.bps })),
    sales: sales.sales,
    revenueUnits: sales.revenueUnits,
  };
}

/** Products of characters (all, inactive included) with their splits and sales. */
async function productsWithSales(db, characterIds, { owner = false } = {}) {
  if (!characterIds.length) return { byCharacter: new Map(), ids: [] };
  const { results } = await db
    .prepare(`SELECT * FROM products WHERE character_id IN (${marks(characterIds)}) ORDER BY created_at, id`)
    .bind(...characterIds)
    .all();
  const ids = results.map((p) => p.id);
  const [splits, sales] = await Promise.all([getSplitsFor(db, ids), salesByProduct(db, ids)]);
  const byCharacter = new Map(characterIds.map((id) => [id, []]));
  for (const p of results) byCharacter.get(p.character_id)?.push(productSummary(p, splits.get(p.id), sales.get(p.id), { owner }));
  return { byCharacter, ids };
}

const totalsOf = (products) => products.reduce((t, p) => ({ sales: t.sales + p.sales, revenueUnits: t.revenueUnits + p.revenueUnits }), { sales: 0, revenueUnits: 0 });

// ---- payee token accounts ------------------------------------------------------------------------------------------

/**
 * Make sure every payee wallet has its tUSDC token account. Missing ones are created in one transaction
 * (create-idempotent, the platform pays fee and rent and is the only signer) and confirmed before returning.
 * Only a transaction that creates something is counted (ATA_TX_PER_WALLET_DAY for `payer`, ATA_TX_SITE_DAY for the site).
 * → {status:'exists', created:0} | {status:'confirmed', created, signature, explorer}; 429 over a cap; 502 ata_failed.
 */
async function ensurePayeeAccounts(ctx, wallets, payer) {
  const { env, deps } = ctx;
  const cfg = solanaConfig(env);
  const rpc = deps.rpc(env);
  const list = [...new Set(wallets)];
  const atas = await Promise.all(list.map((w) => tokenAccountOf(w, cfg.mint)));
  let found;
  try {
    found = await Promise.all(atas.map(async (ata) => {
      const { value } = await rpc
        .getAccountInfo(ata, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 0 } })
        .send();
      return value != null && value.owner === TOKEN_PROGRAM_ADDRESS;
    }));
  } catch (e) {
    console.error(`studio: token account lookup failed (${errorKind(e)})`);
    throw new HttpError(502, 'rpc_unavailable', 'devnet did not answer; try again in a moment');
  }
  const missing = list.map((wallet, i) => ({ wallet, ata: atas[i] })).filter((_, i) => !found[i]);
  if (!missing.length) return { status: 'exists', created: 0 };

  const now = deps.now();
  const counted = await countDaily(env.DB, {
    day: kstDay(now), key: `studio-ata:${payer}`, limit: ATA_TX_PER_WALLET_DAY, siteKey: 'studio-ata:all', siteLimit: ATA_TX_SITE_DAY,
  });
  if (!counted.ok) {
    const site = counted.reason === 'site';
    throw new HttpError(429, site ? 'studio_site_limit' : 'studio_daily_limit',
      site ? 'new payee accounts are used up for today on this site; try again tomorrow (KST)' : `up to ${ATA_TX_PER_WALLET_DAY} payee-account setups per wallet per day`,
      { nextAt: kstDayStart(now) + DAY_MS });
  }
  let sent;
  try {
    const platformSigner = await deps.platformSigner(env);
    const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(platformSigner, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
      (m) => appendTransactionMessageInstructions(
        missing.map(({ wallet, ata }) => getCreateAssociatedTokenIdempotentInstruction({ payer: platformSigner, ata, owner: wallet, mint: cfg.mint })),
        m,
      ),
    );
    const wire = getBase64EncodedWireTransaction(await signTransactionMessageWithSigners(message));
    sent = await submitAndConfirm({ rpc, wire, timeoutMs: deps.submitTimeoutMs, pollMs: deps.pollMs });
  } catch (e) {
    console.error(`studio: token account transaction failed (${errorKind(e)})`);
    await undoDaily(env.DB, counted).catch(() => {});
    throw new HttpError(502, 'ata_failed', 'could not prepare the payees’ token accounts; try again');
  }
  if (sent.status !== 'confirmed') {
    console.error(`studio: token account transaction ${sent.status} ${sent.err?.code || ''}`);
    // 'failed' / 'timeout' do not promise the bytes can never land (pay.js), so the spend stays counted
    throw new HttpError(502, 'ata_failed', 'could not prepare the payees’ token accounts; try again', { signature: sent.signature });
  }
  return { status: 'confirmed', created: missing.length, signature: sent.signature, explorer: explorerTx(sent.signature) };
}

// ---- splits --------------------------------------------------------------------------------------------------------

/** coCreator input ({name, wallet, bps}) → checked co row or null. */
function readCoCreator(raw, { owner, platform }) {
  if (raw == null || raw === '' || raw === 'null') return null;
  let co = raw;
  if (typeof raw === 'string') {
    try {
      co = JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'bad_co', 'coCreator must be JSON {name, wallet, bps}');
    }
  }
  if (co == null) return null;
  if (typeof co !== 'object' || Array.isArray(co)) throw new HttpError(400, 'bad_co', 'coCreator must be {name, wallet, bps}');
  const wallet = typeof co.wallet === 'string' ? co.wallet.trim() : '';
  if (!isAddress(wallet) || wallet === owner || wallet === platform) {
    throw new HttpError(400, 'bad_co_wallet', 'the co-creator wallet must be a Solana address (not yours, not the platform’s)');
  }
  const name = typeof co.name === 'string' ? co.name.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
  if (!name || name.length > LIMITS.coName) throw new HttpError(400, 'bad_co_name', `the co-creator needs a name (up to ${LIMITS.coName} characters)`);
  const bps = typeof co.bps === 'string' && co.bps.trim() ? Number(co.bps) : co.bps;
  if (!Number.isInteger(bps) || bps < 1 || bps > 10000 - PLATFORM_BPS - 1) {
    throw new HttpError(400, 'bad_co_bps', `the co-creator share must be 1 … ${10000 - PLATFORM_BPS - 1} bps`);
  }
  return { name, wallet, bps };
}

/**
 * The product's payees: owner = 9500 − co, co (optional), platform 500. → rows (validateSplits shape).
 * The owner has no display name (the payee line shows the wallet itself); the co-creator keeps the name given.
 */
function splitPlan(productId, owner, co, platform) {
  const rows = [
    { creatorId: `${productId}_owner`, role: 'owner', bps: 10000 - PLATFORM_BPS - (co?.bps ?? 0), name: '', wallet: owner },
    ...(co ? [{ creatorId: `${productId}_co`, role: 'co', bps: co.bps, name: co.name, wallet: co.wallet }] : []),
    { creatorId: PLATFORM_CREATOR_ID, role: 'platform', bps: PLATFORM_BPS, name: 'Solive', wallet: platform.wallet },
  ];
  const problem = validateSplits(rows);
  if (problem) throw new HttpError(400, problem, `revenue split is invalid (${problem})`);
  return rows;
}

/** PUT splits: [{role:'owner'|'co'|'platform', bps, wallet?, name?}] → {co} after the rules (owner = session wallet). */
function readSplitRows(list, { owner, platform }) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 3) throw new HttpError(400, 'bad_splits', 'splits must be 1–3 rows');
  const by = { owner: [], co: [], platform: [] };
  for (const r of list) {
    if (!r || typeof r !== 'object' || !(r.role in by)) throw new HttpError(400, 'bad_splits', 'each row needs role owner, co or platform');
    if (!Number.isInteger(r.bps) || r.bps < 1 || r.bps > 10000) throw new HttpError(400, 'bps_invalid', 'bps must be an integer 1 … 10000');
    by[r.role].push(r);
  }
  if (by.platform.length !== 1) throw new HttpError(400, by.platform.length ? 'platform_duplicate' : 'platform_missing', 'exactly one platform row');
  if (by.platform[0].bps !== PLATFORM_BPS) throw new HttpError(400, 'platform_bps', 'the platform share is fixed at 500 bps (5%)');
  if (by.owner.length !== 1) throw new HttpError(400, 'owner_missing', 'exactly one owner row');
  if (by.co.length > 1) throw new HttpError(400, 'bad_co', 'at most one co-creator');
  const co = by.co.length ? readCoCreator(by.co[0], { owner, platform: platform.wallet }) : null;
  const sum = by.owner[0].bps + (co?.bps ?? 0) + PLATFORM_BPS;
  if (sum !== 10000) throw new HttpError(400, 'bps_sum', 'the shares must add up to 100%');
  return co;
}

function splitStatements(db, productId, rows) {
  return [
    db.prepare('DELETE FROM revenue_splits WHERE product_id = ?1').bind(productId),
    ...rows.filter((r) => r.role !== 'platform').map((r) => db
      .prepare('INSERT OR REPLACE INTO creators (id, name, wallet, role) VALUES (?1, ?2, ?3, ?4)')
      .bind(r.creatorId, r.name, r.wallet, r.role)),
    ...rows.map((r) => db
      .prepare('INSERT INTO revenue_splits (product_id, creator_id, role, bps) VALUES (?1, ?2, ?3, ?4)')
      .bind(productId, r.creatorId, r.role, r.bps)),
  ];
}

/** 404 / 403 for a character the session wallet may not change. */
function assertEditable(character, wallet) {
  if (!isStudioCharacter(character)) throw new HttpError(403, 'read_only', 'this demo character is read-only');
  if (character.owner_wallet !== wallet) throw new HttpError(403, 'not_owner', 'only the creator of this character can change it');
}

// ---- routes --------------------------------------------------------------------------------------------------------

/** GET /api/studio/showcase/:slug — public numbers of a reviewed character (Solumi). */
export async function showcaseRoute(ctx) {
  const db = ctx.env.DB;
  const c = await db.prepare('SELECT * FROM characters WHERE slug = ?1 AND listed = 1').bind(String(ctx.params.slug)).first();
  if (!c) throw new HttpError(404, 'no_character', 'no such showcase');
  const { byCharacter, ids } = await productsWithSales(db, [c.id]);
  const products = byCharacter.get(c.id) ?? [];
  const [roles, recent] = await Promise.all([payoutsByRole(db, ids), recentSales(db, ids)]);
  for (const r of recent) for (const p of r.payouts) delete p.name; // names stay in the role labels
  return json({ character: characterSummary(c), readOnly: true, products, roles, totals: totalsOf(products), recent });
}

/** GET /api/studio/mine — the session wallet's characters, products, sales, payouts. */
export async function mineRoute(ctx) {
  const wallet = await requireWallet(ctx);
  const db = ctx.env.DB;
  const { results: chars } = await db
    .prepare('SELECT * FROM characters WHERE owner_wallet = ?1 ORDER BY created_at DESC, id').bind(wallet).all();
  const { byCharacter, ids } = await productsWithSales(db, chars.map((c) => c.id), { owner: true });
  const [roles, recent] = await Promise.all([payoutsByRole(db, ids), recentSales(db, ids)]);
  const characters = chars.map((c) => {
    const products = byCharacter.get(c.id) ?? [];
    return { ...characterSummary(c), products, totals: totalsOf(products) };
  });
  const now = ctx.deps.now();
  const usedToday = await readCount(db, kstDay(now), `studio-char:${wallet}`);
  return json({
    wallet,
    characters,
    roles,
    totals: totalsOf(characters.flatMap((c) => c.products)),
    recent,
    limits: { perDay: CHARACTERS_PER_DAY, usedToday, productsPerCharacter: PRODUCTS_PER_CHARACTER },
  });
}

function makeSlug(names) {
  const base = String(names.en || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 24).replace(/-+$/, '');
  return `${base || 'char'}-${randomHex(4)}`;
}

/** POST /api/studio/characters (multipart). */
export async function createCharacterRoute(ctx) {
  const wallet = await requireWallet(ctx);
  const { env, deps } = ctx;
  const db = env.DB;
  if (!env.FILES) throw new HttpError(503, 'not_configured', 'file storage is not set up on this server');
  const fd = await readForm(ctx.request, MAX_IMAGE_BYTES + FORM_SLACK);

  const names = { ko: textField(fd, 'name_ko', LIMITS.name), en: textField(fd, 'name_en', LIMITS.name), ja: textField(fd, 'name_ja', LIMITS.name) };
  if (!names.ko && !names.en && !names.ja) throw new HttpError(400, 'name_missing', 'give the character a name in at least one language');
  const world = textField(fd, 'world', LIMITS.world);
  const personality = textField(fd, 'personality', LIMITS.personality);
  const speech = textField(fd, 'speech_style', LIMITS.speech);
  const voiceKey = textField(fd, 'voice_key', 32) || 'default';
  if (voiceKey !== 'default') throw new HttpError(400, 'bad_voice', 'only the platform’s licensed default voice can be used');
  const file = fd.get('image');
  if (!isFile(file)) throw new HttpError(400, 'image_missing', 'add a picture of the character');
  const img = await readImage(file);

  const now = deps.now();
  const counted = await countDaily(db, { day: kstDay(now), key: `studio-char:${wallet}`, limit: CHARACTERS_PER_DAY });
  if (!counted.ok) {
    throw new HttpError(429, 'studio_daily_limit', `up to ${CHARACTERS_PER_DAY} new characters per wallet per day`, {
      nextAt: kstDayStart(now) + DAY_MS, perDay: CHARACTERS_PER_DAY,
    });
  }
  const id = `ch_${randomHex(8)}`;
  const key = `chars/${id}/image`;
  let slug = makeSlug(names);
  try {
    await env.FILES.put(key, img.bytes, { metadata: { contentType: img.type } });
    const insert = (s) => db
      .prepare(`INSERT INTO characters (id, slug, owner_wallet, name_ko, name_en, name_ja, tagline, world, personality,
          speech_style, voice_key, renderer, image_key, listed, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7, ?8, ?9, ?10, 'static', ?11, 0, ?12)`)
      .bind(id, s, wallet, names.ko || null, names.en || null, names.ja || null, world, personality, speech, voiceKey,
        `/api/character-image/${id}`, now)
      .run();
    try {
      await insert(slug);
    } catch (e) {
      if (!/UNIQUE constraint failed: characters\.slug/i.test(String(e?.message))) throw e;
      slug = makeSlug(names); // 8 random hex characters collided: once more
      await insert(slug);
    }
  } catch (e) {
    await undoDaily(db, counted).catch(() => {});
    await env.FILES.delete?.(key)?.catch?.(() => {});
    throw e;
  }
  return json({ id, slug, url: `#/room/${slug}` }, 201);
}

/** POST /api/studio/characters/:id/products (multipart). */
export async function createProductRoute(ctx) {
  const wallet = await requireWallet(ctx);
  const { env, deps } = ctx;
  const db = env.DB;
  const character = await getCharacterById(db, ctx.params.id);
  if (!character) throw new HttpError(404, 'no_character', 'no such character');
  assertEditable(character, wallet);
  if (!env.FILES) throw new HttpError(503, 'not_configured', 'file storage is not set up on this server');
  const platform = await platformPayee(db);
  const fd = await readForm(ctx.request, MAX_IMAGE_BYTES * MAX_PRODUCT_FILES + FORM_SLACK);

  const kind = textField(fd, 'kind', 32) || 'image_set';
  if (kind !== 'image_set') throw new HttpError(400, 'bad_kind', 'the studio sells image sets (kind image_set)');
  const lang = ['ko', 'en', 'ja'].includes(textField(fd, 'lang', 4)) ? textField(fd, 'lang', 4) : 'en';
  const titles = { ko: textField(fd, 'title_ko', LIMITS.title), en: textField(fd, 'title_en', LIMITS.title), ja: textField(fd, 'title_ja', LIMITS.title) };
  const descs = { ko: textField(fd, 'desc_ko', LIMITS.desc), en: textField(fd, 'desc_en', LIMITS.desc), ja: textField(fd, 'desc_ja', LIMITS.desc) };
  const title = textField(fd, 'title', LIMITS.title);
  const desc = textField(fd, 'desc', LIMITS.desc);
  if (title && !titles[lang]) titles[lang] = title;
  if (desc && !descs[lang]) descs[lang] = desc;
  if (!titles.ko && !titles.en && !titles.ja) throw new HttpError(400, 'title_missing', 'give the product a title');
  const price = priceUnits(fd.get('price'));
  const co = readCoCreator(fd.get('coCreator'), { owner: wallet, platform: platform.wallet });
  const uploads = [...fd.getAll('files[]'), ...fd.getAll('files')].filter(isFile);
  if (!uploads.length) throw new HttpError(400, 'files_missing', 'add at least one picture to sell');
  if (uploads.length > MAX_PRODUCT_FILES) throw new HttpError(400, 'too_many_files', `up to ${MAX_PRODUCT_FILES} pictures per product`);
  const images = [];
  for (const f of uploads) images.push(await readImage(f));

  const { n } = await db.prepare('SELECT COUNT(*) AS n FROM products WHERE character_id = ?1').bind(character.id).first();
  if (Number(n) >= PRODUCTS_PER_CHARACTER) throw new HttpError(409, 'too_many_products', `up to ${PRODUCTS_PER_CHARACTER} products per character`);

  const productId = `pr_${randomHex(8)}`;
  const rows = splitPlan(productId, wallet, co, platform);
  const now = deps.now();
  const counted = await countDaily(db, { day: kstDay(now), key: `studio-product:${wallet}`, limit: PRODUCTS_PER_DAY });
  if (!counted.ok) {
    throw new HttpError(429, 'studio_daily_limit', `up to ${PRODUCTS_PER_DAY} new products per wallet per day`, { nextAt: kstDayStart(now) + DAY_MS });
  }
  const names = images.map((img, i) => `${String(i + 1).padStart(2, '0')}.${img.ext}`);
  const keys = names.map((name) => `files/${productId}/${name}`);
  let ata;
  try {
    ata = await ensurePayeeAccounts(ctx, rows.map((r) => r.wallet), wallet); // on chain first: a failure leaves nothing behind
    for (let i = 0; i < images.length; i += 1) await env.FILES.put(keys[i], images[i].bytes, { metadata: { contentType: images[i].type } });
    await db.batch([
      db.prepare(`INSERT INTO products (id, character_id, kind, title_ko, title_en, title_ja, desc_ko, desc_en, desc_ja,
          price_units, preview_url, files_json, active, created_at)
        VALUES (?1, ?2, 'image_set', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1, ?12)`)
        .bind(productId, character.id, titles.ko || null, titles.en || null, titles.ja || null,
          descs.ko || null, descs.en || null, descs.ja || null, price, `/api/character-image/${character.id}`, JSON.stringify(names), now),
      ...splitStatements(db, productId, rows),
    ]);
  } catch (e) {
    await undoDaily(db, counted).catch(() => {});
    for (const k of keys) await env.FILES.delete?.(k)?.catch?.(() => {});
    throw e;
  }
  const product = await db.prepare('SELECT * FROM products WHERE id = ?1').bind(productId).first();
  const splits = (await getSplitsFor(db, [productId])).get(productId);
  return json({ id: productId, url: `#/room/${character.slug}`, ata, product: productSummary(product, splits, undefined, { owner: true }) }, 201);
}

/** PUT /api/studio/products/:id {price?, active?, splits?} */
export async function updateProductRoute(ctx) {
  const wallet = await requireWallet(ctx);
  const db = ctx.env.DB;
  const product = await getProductAndCharacter(db, ctx.params.id);
  if (!product) throw new HttpError(404, 'no_product', 'no such product');
  assertEditable({ id: product.character_row_id ?? product.character_id, owner_wallet: product.character_owner }, wallet);
  const body = await readJson(ctx.request);

  const sets = [];
  const binds = [];
  if (body.price !== undefined) {
    sets.push(`price_units = ?${binds.length + 2}`);
    binds.push(priceUnits(body.price));
  }
  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') throw new HttpError(400, 'bad_request', 'active must be true or false');
    sets.push(`active = ?${binds.length + 2}`);
    binds.push(body.active ? 1 : 0);
  }
  let rows = null;
  let ata = null;
  if (body.splits !== undefined) {
    const platform = await platformPayee(db);
    const co = readSplitRows(body.splits, { owner: wallet, platform });
    rows = splitPlan(product.id, wallet, co, platform);
    ata = await ensurePayeeAccounts(ctx, rows.map((r) => r.wallet), wallet);
  }
  if (!sets.length && !rows) throw new HttpError(400, 'bad_request', 'nothing to change (price, active or splits)');
  await db.batch([
    ...(sets.length ? [db.prepare(`UPDATE products SET ${sets.join(', ')} WHERE id = ?1`).bind(product.id, ...binds)] : []),
    ...(rows ? splitStatements(db, product.id, rows) : []),
  ]);
  const fresh = await db.prepare('SELECT * FROM products WHERE id = ?1').bind(product.id).first();
  const splits = (await getSplitsFor(db, [product.id])).get(product.id);
  const sales = (await salesByProduct(db, [product.id])).get(product.id);
  return json({ product: productSummary(fresh, splits, sales, { owner: true }), ata });
}

/** GET /api/character-image/:id — public; content type from the server's own upload check, sandboxed. */
export async function characterImageRoute(ctx) {
  const id = String(ctx.params.id || '');
  if (!ID_RE.test(id)) throw new HttpError(404, 'no_image', 'no such picture');
  if (!ctx.env.FILES) throw new HttpError(503, 'not_configured', 'file storage is not set up on this server');
  const { value, metadata } = await ctx.env.FILES.getWithMetadata(`chars/${id}/image`, { type: 'stream' });
  if (value == null) throw new HttpError(404, 'no_image', 'no such picture');
  const type = SERVED.has(metadata?.contentType) ? metadata.contentType : 'application/octet-stream';
  return new Response(value, {
    status: 200,
    headers: {
      'content-type': type,
      'content-disposition': type === 'application/octet-stream' ? 'attachment; filename="image.bin"' : 'inline',
      'cache-control': 'public, max-age=3600',
      'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
    },
  });
}

// ---- settlement export (Task F3) -----------------------------------------------------------------------------------
// GET /api/studio/payouts.csv — one line per payout row of a paid + verified order (same rule as the numbers above)
// that the session wallet itself received: its owner / original rows for its own characters, and its co / voice rows
// on anyone's character. Never another payee's row of the same order, never the platform's 500 bps row (even for the
// platform wallet: that is not a creator). amount_tusdc (the whole order) + share_bps still show the creator's cut is
// right, and tx_signature lets anyone check the row on chain.
// Columns: CSV_COLUMNS. Oldest first. Times from the chain's block time (else the order's last update): UTC and KST.
// share_bps comes from the amounts actually paid: splitUnits rounds a row by under 1 unit (the first row takes up to
// 2 units of remainder), so for any order of 0.1 tUSDC or more (MIN_PRICE_UNITS) round(payout × 10000 / amount) is
// exactly the agreed bps — and it is what the chain shows, even if the split was edited after the sale.
// ?lang=ko|en|ja picks the title and character name (else Korean, then any language there is).
// ?from=&to= (optional, YYYY-MM-DD, KST days, both included) → 400 bad_date / bad_range.
// Excel: UTF-8 BOM, CRLF, RFC 4180 quoting, and a field starting with = + - @ (or tab / CR) gets a leading ' so a
// spreadsheet shows a creator's title as text, never runs it as a formula.

export const CSV_COLUMNS = ['paid_at_utc', 'paid_at_kst', 'order_id', 'character', 'product_id', 'product_title', 'amount_tusdc',
  'role', 'share_bps', 'payout_tusdc', 'recipient_wallet', 'tx_signature', 'explorer_url'];
const KST_MS = 9 * 3_600_000;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PAID_AT = 'COALESCE(r.block_time * 1000, o.updated_at)';
const CSV_LANGS = ['ko', 'en', 'ja'];

/** units → always 6 decimals: 4000000 → "4.000000", 1 → "0.000001" (money.js formatUnits, padded). */
export function units6(units) {
  const [whole, frac = ''] = formatUnits(units).split('.');
  return `${whole}.${frac.padEnd(DECIMALS, '0')}`;
}

/** One CSV field: formula guard first, then RFC 4180 quotes when it holds , " CR or LF. */
export function csvField(value) {
  let s = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

const csvLine = (values) => values.map(csvField).join(',');
const isoUtc = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const isoKst = (ms) => new Date(ms + KST_MS).toISOString().replace(/\.\d{3}Z$/, '+09:00');
/** The asked language, else Korean, else whichever there is. */
const inLang = (row, prefix, lang) => [lang, 'ko', 'en', 'ja'].map((l) => row[`${prefix}_${l}`]).find((v) => v) || '';

/** ?from / ?to → the KST midnight that starts that day (unix ms), null when not given. 400 bad_date. */
function kstDayParam(url, name) {
  const raw = url.searchParams.get(name);
  if (raw == null || raw === '') return null;
  const m = DAY_RE.exec(raw);
  const [y, mo, d] = m ? m.slice(1).map(Number) : [];
  const utc = m ? new Date(Date.UTC(y, mo - 1, d)) : null;
  if (!utc || utc.getUTCFullYear() !== y || utc.getUTCMonth() !== mo - 1 || utc.getUTCDate() !== d) {
    throw new HttpError(400, 'bad_date', `${name} must be a date YYYY-MM-DD (a KST day)`, { field: name });
  }
  return utc.getTime() - KST_MS;
}

/** GET /api/studio/payouts.csv — the session wallet's settlement receipt. */
export async function payoutsCsvRoute(ctx) {
  const wallet = await requireWallet(ctx);
  const { url } = ctx;
  const lang = CSV_LANGS.includes(url.searchParams.get('lang')) ? url.searchParams.get('lang') : 'ko';
  const from = kstDayParam(url, 'from');
  const toDay = kstDayParam(url, 'to');
  if (from != null && toDay != null && from > toDay) throw new HttpError(400, 'bad_range', 'from must not be after to');
  const binds = [wallet, PLATFORM_CREATOR_ID];
  const where = ["o.status = 'paid'", 'p.wallet = ?1', 'p.creator_id != ?2', "p.role != 'platform'"]; // own rows only
  if (from != null) {
    binds.push(from);
    where.push(`${PAID_AT} >= ?${binds.length}`);
  }
  if (toDay != null) {
    binds.push(toDay + DAY_MS); // the whole `to` day
    where.push(`${PAID_AT} < ?${binds.length}`);
  }
  const { results } = await ctx.env.DB
    .prepare(`SELECT o.id AS order_id, o.product_id, o.amount_units AS order_units, ${PAID_AT} AS paid_at,
        r.signature, p.role, p.wallet, p.amount_units,
        pr.title_ko, pr.title_en, pr.title_ja, c.slug, c.name_ko, c.name_en, c.name_ja
      FROM payouts p
      JOIN orders o ON o.id = p.order_id
      JOIN payment_receipts r ON r.order_id = o.id
      LEFT JOIN products pr ON pr.id = o.product_id
      LEFT JOIN characters c ON c.id = pr.character_id
      WHERE ${where.join(' AND ')}
      ORDER BY paid_at, o.id, p.amount_units DESC, p.role`)
    .bind(...binds)
    .all();

  const lines = [CSV_COLUMNS.join(',')];
  for (const r of results) {
    const paidAt = Number(r.paid_at);
    const amount = Number(r.order_units);
    const units = Number(r.amount_units);
    lines.push(csvLine([
      isoUtc(paidAt), isoKst(paidAt), r.order_id,
      inLang(r, 'name', lang) || r.slug || '', r.product_id, inLang(r, 'title', lang) || r.product_id,
      units6(amount), r.role, Math.round((units * 10000) / amount), units6(units), r.wallet,
      r.signature, explorerTx(r.signature),
    ]));
  }
  const day = kstDay(ctx.deps.now()).replaceAll('-', '');
  return new Response(`\uFEFF${lines.join('\r\n')}\r\n`, {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="solive-payouts-${day}.csv"`,
      'cache-control': 'no-store',
      'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
    },
  });
}
