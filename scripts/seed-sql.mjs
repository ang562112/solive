#!/usr/bin/env node
// seed/solumi.json + seed/addresses.json → SQL for D1 (INSERT OR REPLACE, safe to run again).
// The seed owns the split rows of its own products: they are deleted and rewritten on every run, so a split row
// removed from the seed does not linger (and push the product past 10000 bps). Other products are not touched.
//   node scripts/seed-sql.mjs                          print SQL to stdout
//   node scripts/seed-sql.mjs --out .wrangler/seed.sql write it to a file (npm run seed:local / seed:remote)
//   options: --addresses <file> (default seed/addresses.json), --seed <file> (default seed/solumi.json)
// "${key}" in the seed is replaced by addresses.json[key] (public base58 addresses written by scripts/devnet-setup.mjs).
// Product rows get created_at = SEED_BASE_MS + i * 1000 (i = their place in the seed, R44): the room lists products by
// created_at (src/worker/db.js listProducts), so the seed's order is the shelf's order, the same on every run.
// Character rows get the same (R51 ④): INSERT OR REPLACE would otherwise give them "now" on every run, and Explore
// (db.js listListedCharacters) and the studio list characters by created_at.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { KINDS, PLATFORM_CREATOR_ID, validateSplits } from '../src/shared/catalog.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const SEED_PATH = resolve(ROOT, 'seed/solumi.json');
export const ADDRESSES_PATH = resolve(ROOT, 'seed/addresses.json');

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** 2026-12-01 00:00 KST. Fixed, never "now": running the seed again must not move the products or the characters. */
export const SEED_BASE_MS = Date.UTC(2026, 10, 30, 15, 0, 0);

// seed key → [D1 table, allowed columns]
const TABLES = [
  ['creators', 'creators', ['id', 'name', 'wallet', 'role']],
  ['characters', 'characters', ['id', 'slug', 'owner_wallet', 'name_ko', 'name_en', 'name_ja', 'tagline', 'world',
    'personality', 'speech_style', 'voice_key', 'renderer', 'image_key', 'listed', 'created_at']],
  ['products', 'products', ['id', 'character_id', 'kind', 'title_ko', 'title_en', 'title_ja', 'desc_ko', 'desc_en',
    'desc_ja', 'price_units', 'preview_url', 'files_json', 'active', 'created_at']],
  ['splits', 'revenue_splits', ['product_id', 'creator_id', 'role', 'bps']],
];
/** Seed keys whose rows get created_at = SEED_BASE_MS + i * 1000 (their place in the seed), never "now". */
const FIXED_TIME = new Set(['characters', 'products']);

export function readSeed(path = SEED_PATH) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function readAddresses(path = ADDRESSES_PATH) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function fill(value, addresses) {
  if (typeof value === 'string') {
    return value.replace(/\$\{(\w+)\}/g, (_, key) => {
      const addr = addresses?.[key];
      if (addr === undefined) throw new Error(`seed placeholder \${${key}}: "${key}" missing in addresses.json`);
      if (typeof addr !== 'string' || !BASE58_ADDRESS.test(addr)) {
        throw new Error(`seed placeholder \${${key}}: addresses.json "${key}" is not a base58 address`);
      }
      return addr;
    });
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, addresses));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, addresses)]));
  }
  return value;
}

function literal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`seed: non-finite number ${v}`);
    return String(v);
  }
  if (typeof v === 'object') v = JSON.stringify(v); // files_json may be written as an array in the seed
  if (typeof v !== 'string') throw new Error(`seed: unsupported value type ${typeof v}`);
  return `'${v.replaceAll("'", "''")}'`;
}

function checkSeed(seed, addresses) {
  const creatorIds = new Set((seed.creators || []).map((c) => c.id));
  const productIds = new Set((seed.products || []).map((p) => p.id));
  for (const s of seed.splits || []) {
    if (!productIds.has(s.product_id)) throw new Error(`seed split: product ${s.product_id} is not in the seed`);
    if (!creatorIds.has(s.creator_id)) throw new Error(`seed split ${s.product_id}: creator ${s.creator_id} is not in the seed`);
  }
  const platform = (seed.creators || []).find((c) => c.id === PLATFORM_CREATOR_ID);
  if (platform && platform.wallet !== addresses?.platform) {
    throw new Error(`seed creator ${PLATFORM_CREATOR_ID}: wallet must be \${platform} (the platform address)`);
  }
  for (const p of seed.products || []) {
    if (!KINDS.includes(p.kind)) throw new Error(`seed product ${p.id}: unknown kind ${p.kind}`);
    if (!Number.isSafeInteger(p.price_units) || p.price_units <= 0) throw new Error(`seed product ${p.id}: bad price_units`);
    const rows = (seed.splits || []).filter((s) => s.product_id === p.id)
      .map((s) => ({ creatorId: s.creator_id, role: s.role, bps: s.bps }));
    const err = validateSplits(rows);
    if (err) throw new Error(`seed product ${p.id}: revenue split invalid (${err})`);
  }
}

/** Build the seed SQL. Throws on a missing/invalid address, an unknown column or an invalid split. */
export function buildSeedSql(seed, addresses) {
  const data = fill(seed, addresses);
  checkSeed(data, addresses);
  const lines = ['-- Generated by scripts/seed-sql.mjs from seed/solumi.json. Do not edit; re-run the script.'];
  for (const [key, table, allowed] of TABLES) {
    if (key === 'splits' && data.products?.length) {
      lines.push(`DELETE FROM revenue_splits WHERE product_id IN (${data.products.map((p) => literal(p.id)).join(', ')});`);
    }
    for (const [i, seedRow] of (data[key] || []).entries()) {
      // characters · products: their order in the seed is their order on screen, at a fixed time (R44 · R51 ④)
      const row = FIXED_TIME.has(key) ? { ...seedRow, created_at: SEED_BASE_MS + i * 1000 } : seedRow;
      const cols = Object.keys(row);
      const bad = cols.filter((c) => !allowed.includes(c));
      if (bad.length) throw new Error(`seed ${key}: unknown column(s) ${bad.join(', ')}`);
      lines.push(`INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => literal(row[c])).join(', ')});`);
    }
  }
  return lines.join('\n') + '\n';
}

function main() {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, addresses: { type: 'string' }, seed: { type: 'string' } },
  });
  const addrPath = values.addresses ? resolve(values.addresses) : ADDRESSES_PATH;
  if (!existsSync(addrPath)) {
    console.error(`seed-sql: ${addrPath} not found. Run "node scripts/devnet-setup.mjs" first (it writes the public addresses).`);
    process.exit(1);
  }
  const sql = buildSeedSql(readSeed(values.seed ? resolve(values.seed) : SEED_PATH), readAddresses(addrPath));
  if (values.out) {
    const out = resolve(values.out);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, sql);
    console.error(`seed-sql: ${sql.split('\n').filter((l) => l.startsWith('INSERT')).length} statements → ${values.out}`);
  } else {
    process.stdout.write(sql);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (e) {
    console.error(`seed-sql: ${e.message}`);
    process.exit(1);
  }
}
