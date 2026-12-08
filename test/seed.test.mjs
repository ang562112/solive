// D1 schema (migrations/*.sql) + seed (seed/solumi.json → scripts/seed-sql.mjs) on the node:sqlite D1 double.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeD1, TEST_ADDRESSES } from './helpers/d1.mjs';
import { SEED_BASE_MS, buildSeedSql, readSeed } from '../scripts/seed-sql.mjs';
import { listListedCharacters, listProducts } from '../src/worker/db.js';
import { KINDS, validateSplits } from '../src/shared/catalog.js';
import { splitUnits } from '../src/shared/money.js';

const seed = readSeed();
const seeded = async () => {
  const db = makeD1();
  await db.exec(buildSeedSql(seed, TEST_ADDRESSES));
  return db;
};

test('seed SQL into makeD1() → 1 Solumi, 10 products, 10000 bps each, prices 10 / 6 / 5 / 5 / 4 / 4 / 3 / 3 / 2 / 2', async () => {
  const db = await seeded();
  const chars = (await db.prepare('SELECT * FROM characters').all()).results;
  assert.equal(chars.length, 1);
  assert.equal(chars[0].id, 'solumi');
  assert.equal(chars[0].slug, 'solumi');
  assert.equal(chars[0].renderer, 'frames');
  assert.equal(chars[0].listed, 1);
  assert.deepEqual([chars[0].name_ko, chars[0].name_en, chars[0].name_ja], ['솔루미', 'Solumi', 'ソルミ']);
  assert.equal(chars[0].owner_wallet, TEST_ADDRESSES.creatorOriginal);

  const products = (await db.prepare('SELECT id, kind, price_units, active FROM products WHERE character_id = ?1 ORDER BY price_units DESC, id').bind('solumi').all()).results;
  assert.deepEqual(products, [
    { id: 'solumi_winter_voice', kind: 'voice_pack', price_units: 10000000, active: 1 },
    { id: 'solumi_morning_voice', kind: 'voice_pack', price_units: 6000000, active: 1 },
    { id: 'solumi_collection', kind: 'collection', price_units: 5000000, active: 1 },
    { id: 'solumi_name_voice', kind: 'voice_pack', price_units: 5000000, active: 1 },
    { id: 'solumi_birthday_voice', kind: 'voice_pack', price_units: 4000000, active: 1 },
    { id: 'solumi_starlight_art', kind: 'collection', price_units: 4000000, active: 1 },
    { id: 'solumi_holiday_wallpaper', kind: 'wallpaper', price_units: 3000000, active: 1 },
    { id: 'solumi_wallpaper', kind: 'wallpaper', price_units: 3000000, active: 1 },
    { id: 'solumi_icon_set', kind: 'collection', price_units: 2000000, active: 1 },
    { id: 'solumi_sticker_pack', kind: 'collection', price_units: 2000000, active: 1 },
  ]);

  for (const p of products) {
    const total = await db.prepare('SELECT SUM(bps) AS s FROM revenue_splits WHERE product_id = ?1').bind(p.id).first('s');
    assert.equal(total, 10000, p.id);
    const rows = (await db.prepare('SELECT creator_id AS creatorId, role, bps FROM revenue_splits WHERE product_id = ?1').bind(p.id).all()).results;
    assert.equal(validateSplits(rows), null, p.id);
    assert.deepEqual(rows.map((r) => [r.creatorId, r.bps]).sort(), [['cr_original', 7000], ['cr_platform', 500], ['cr_voice', 2500]]);
  }
});

test('seed creators get real addresses from addresses.json, no ${…} left', async () => {
  const db = await seeded();
  const creators = (await db.prepare('SELECT id, role, wallet FROM creators ORDER BY id').all()).results;
  assert.deepEqual(creators, [
    { id: 'cr_original', role: 'original', wallet: TEST_ADDRESSES.creatorOriginal },
    { id: 'cr_platform', role: 'platform', wallet: TEST_ADDRESSES.platform },
    { id: 'cr_voice', role: 'voice', wallet: TEST_ADDRESSES.creatorVoice },
  ]);
  const sql = buildSeedSql(seed, TEST_ADDRESSES);
  assert.ok(!sql.includes('${'), 'placeholder left in SQL');
  assert.match(sql, /^INSERT OR REPLACE INTO /m);
});

test('Task G goods (R39): only existing kinds, priced under the 20 tUSDC buy limit, same three seed creators', async () => {
  const db = await seeded();
  const added = ['solumi_morning_voice', 'solumi_birthday_voice', 'solumi_sticker_pack', 'solumi_icon_set', 'solumi_holiday_wallpaper', 'solumi_starlight_art'];
  const rows = (await db.prepare(`SELECT id, kind, price_units FROM products WHERE id IN (${added.map(() => '?').join(', ')})`).bind(...added).all()).results;
  assert.equal(rows.length, added.length);
  for (const r of rows) {
    assert.ok(['voice_pack', 'wallpaper', 'collection'].includes(r.kind), `${r.id} uses a Solumi kind (no new kind for My Collection)`);
    assert.ok(r.price_units >= 1000000 && r.price_units <= 20000000, `${r.id} price ${r.price_units}`);
  }
  // every seed product splits 7000 / 2500 / 500 between the same three creators
  const owners = (await db.prepare('SELECT DISTINCT creator_id FROM revenue_splits ORDER BY creator_id').all()).results.map((r) => r.creator_id);
  assert.deepEqual(owners, ['cr_original', 'cr_platform', 'cr_voice']);
  // a 2 tUSDC sticker pack still splits into whole units: 1.40 / 0.50 / 0.10
  const sticker = (await db.prepare("SELECT creator_id, bps FROM revenue_splits WHERE product_id = 'solumi_sticker_pack' ORDER BY bps DESC").all()).results;
  assert.deepEqual(splitUnits(2000000, sticker.map((r) => ({ key: r.creator_id, bps: r.bps }))).map((x) => x.units), [1400000, 500000, 100000]);
});

test('Task G goods on screen: the landing pile counts all 10 but draws 8 covers, Explore says "+9 more"', async () => {
  const { goodsShelf, GOODS_PILE_MAX } = await import('../src/web/pages/landing.js');
  const { cardModel } = await import('../src/web/pages/explore.js');
  const db = await seeded();
  const character = await db.prepare("SELECT * FROM characters WHERE slug = 'solumi'").first();
  const products = (await db.prepare("SELECT * FROM products WHERE character_id = 'solumi' AND active = 1").all()).results;

  // GET /api/characters/solumi rows → the pile: priciest first, ties by id; the 9th and 10th covers (2 tUSDC sticker pack
  // and icon set) are left out because 9 covers are exactly as wide as a 320 px phone, but the count and the range still
  // cover all ten (Task F1 added the 5 tUSDC name voice: after the collection, the same price, by id)
  const shelf = goodsShelf({ character, products }, 'ko');
  assert.equal(GOODS_PILE_MAX, 8);
  assert.equal(shelf.count, 10);
  assert.deepEqual([shelf.minUnits, shelf.maxUnits], [2000000, 10000000]);
  assert.deepEqual(shelf.items.map((i) => i.image), [
    '/img/products/solumi_winter_voice.jpg',
    '/img/products/solumi_morning_voice.jpg',
    '/img/products/solumi_collection.jpg',
    '/img/products/solumi_name_voice.jpg',
    '/img/products/solumi_birthday_voice.jpg',
    '/img/products/solumi_starlight_art.jpg',
    '/img/products/solumi_holiday_wallpaper.jpg',
    '/img/products/solumi_wallpaper.jpg',
  ]);
  assert.equal(shelf.items[0].title, products.find((p) => p.id === 'solumi_winter_voice').title_ko);

  // an 11th product does not widen the pile; inactive and 0-priced rows are not goods
  const more = [...products, { ...products[0], id: 'solumi_zz_extra', price_units: 5000000 }, { ...products[0], id: 'solumi_off', active: 0 }];
  const shelf10 = goodsShelf({ character, products: more }, 'en');
  assert.equal(shelf10.count, 11);
  assert.equal(shelf10.items.length, GOODS_PILE_MAX);
  assert.equal(goodsShelf({ character, products: [] }, 'ko'), null);
  assert.equal(goodsShelf({ character, products: [{ ...products[0], price_units: 0 }] }, 'ko'), null);

  // GET /api/characters?listed=1 item → Explore card: "+N more" next to the featured product's price
  const winter = products.find((p) => p.id === 'solumi_winter_voice');
  const item = {
    id: 'solumi', slug: 'solumi', imageKey: character.image_key, productCount: products.length,
    featured: { id: winter.id, kind: winter.kind, title: { ko: winter.title_ko, en: winter.title_en, ja: winter.title_ja }, priceUnits: winter.price_units, previewUrl: winter.preview_url },
  };
  assert.equal(cardModel(item, 'ko').more, 9);
  assert.equal(cardModel({ ...item, productCount: 1 }, 'ko').more, 0);
  assert.equal(cardModel({ ...item, productCount: undefined }, 'ko').more, 0);
  assert.equal(cardModel({ ...item, featured: null }, 'ko').more, 0, 'no featured product → no "+N more" either');
});

test('products carry 3-language titles, a preview and a file list (a made-to-order one: none — made per order)', async () => {
  const db = await seeded();
  const products = (await db.prepare('SELECT * FROM products').all()).results;
  for (const p of products) {
    for (const k of ['title_ko', 'title_en', 'title_ja', 'desc_ko', 'desc_en', 'desc_ja', 'preview_url']) {
      assert.ok(typeof p[k] === 'string' && p[k].length > 0, `${p.id}.${k}`);
    }
    const files = JSON.parse(p.files_json);
    if (p.id === 'solumi_name_voice') {
      assert.deepEqual(files, [], 'its file is made per order (files/solumi_name_voice/<orderId>.mp3)');
      continue;
    }
    assert.ok(Array.isArray(files) && files.length > 0, `${p.id} files_json`);
    for (const f of files) assert.match(f, /^[a-z0-9][a-z0-9._-]*$/, `${p.id} file name ${f}`);
  }
});

test('seeding twice is idempotent (INSERT OR REPLACE)', async () => {
  const db = await seeded();
  await db.exec(buildSeedSql(seed, TEST_ADDRESSES));
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM products').first('n'), 10);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM revenue_splits').first('n'), 30);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM creators').first('n'), 3);
});

test('re-seeding after a split row is removed or renamed leaves no stale split rows', async () => {
  const db = await seeded();
  const s = structuredClone(seed);
  // solumi_wallpaper: drop the voice row and give its share to the original creator
  s.splits = s.splits.filter((r) => !(r.product_id === 'solumi_wallpaper' && r.creator_id === 'cr_voice'));
  s.splits.find((r) => r.product_id === 'solumi_wallpaper' && r.creator_id === 'cr_original').bps = 9500;
  await db.exec(buildSeedSql(s, TEST_ADDRESSES));
  const rows = (await db.prepare("SELECT creator_id, bps FROM revenue_splits WHERE product_id = 'solumi_wallpaper' ORDER BY creator_id").all()).results;
  assert.deepEqual(rows, [{ creator_id: 'cr_original', bps: 9500 }, { creator_id: 'cr_platform', bps: 500 }]);
  // other products untouched, and every product still sums to 10000
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM revenue_splits').first('n'), 29);
  const sums = (await db.prepare('SELECT product_id, SUM(bps) AS s FROM revenue_splits GROUP BY product_id').all()).results;
  for (const r of sums) assert.equal(r.s, 10000, r.product_id);
});

// R44: the seed's order is the room's order — products get created_at = SEED_BASE_MS + i * 1000, the same on every run
const SHELF = ['solumi_winter_voice', 'solumi_name_voice', 'solumi_morning_voice', 'solumi_birthday_voice', 'solumi_collection',
  'solumi_wallpaper', 'solumi_holiday_wallpaper', 'solumi_starlight_art', 'solumi_sticker_pack', 'solumi_icon_set'];

test('R44: seed products are in shelf order, and the SQL gives them created_at rising in that order — the same on every build', async () => {
  assert.deepEqual(seed.products.map((p) => p.id), SHELF);
  assert.equal(SEED_BASE_MS, Date.parse('2026-12-01T00:00:00+09:00'), 'a fixed time, never "now"');
  const sql = buildSeedSql(seed, TEST_ADDRESSES);
  assert.equal(buildSeedSql(seed, TEST_ADDRESSES), sql, 'two builds are the same SQL');
  const db = await seeded();
  const rows = (await db.prepare('SELECT id, created_at FROM products ORDER BY created_at').all()).results;
  assert.deepEqual(rows.map((r) => r.id), SHELF);
  assert.deepEqual(rows.map((r) => r.created_at), SHELF.map((_, i) => SEED_BASE_MS + i * 1000));
  // seeding again (a day later, say) moves nothing
  await db.exec(buildSeedSql(seed, TEST_ADDRESSES));
  assert.deepEqual((await db.prepare('SELECT id, created_at FROM products ORDER BY created_at').all()).results, rows);
});

test('R44: listProducts (the room shelf, GET /api/characters/:slug) lists the seed in shelf order — the winter voice first', async () => {
  const db = await seeded();
  assert.deepEqual((await listProducts(db, 'solumi')).map((p) => p.id), SHELF);
  // a product made in the studio later comes after the seed ones
  await db.prepare(`INSERT INTO products (id, character_id, kind, title_en, price_units, files_json, active, created_at)
    VALUES ('p_new', 'solumi', 'wallpaper', 'New', 1000000, '[]', 1, ?1)`).bind(Date.parse('2026-12-08T00:00:00Z')).run();
  assert.deepEqual((await listProducts(db, 'solumi')).map((p) => p.id), [...SHELF, 'p_new']);
});

// R51 ④: characters get the same fixed created_at as products (SEED_BASE_MS + i * 1000), never "now"
test('R51 ④: seed characters get created_at = SEED_BASE_MS + i * 1000 — two builds are the same SQL, seeding again moves nothing', async () => {
  const sql = buildSeedSql(seed, TEST_ADDRESSES);
  assert.equal(buildSeedSql(seed, TEST_ADDRESSES), sql, 'two builds are the same SQL');
  assert.match(sql, /^INSERT OR REPLACE INTO characters \([^)]*, created_at\) VALUES \(.*, 1796050800000\);$/m, 'the fixed time is in the SQL');
  const db = await seeded();
  const rows = (await db.prepare('SELECT id, created_at FROM characters ORDER BY created_at, id').all()).results;
  assert.deepEqual(rows, seed.characters.map((c, i) => ({ id: c.id, created_at: SEED_BASE_MS + i * 1000 })));
  assert.equal(rows[0].created_at, Date.parse('2026-12-01T00:00:00+09:00'), 'Solumi: 2026-12-01 00:00 KST, not the time of the run');
  await db.exec(buildSeedSql(seed, TEST_ADDRESSES)); // seeding again (a day later, say)
  assert.deepEqual((await db.prepare('SELECT id, created_at FROM characters ORDER BY created_at, id').all()).results, rows);
});

test('R51 ④: characters keep the seed order on Explore (listListedCharacters), and a studio character comes after them', async () => {
  const s = structuredClone(seed);
  // a second seed character whose id sorts before "solumi": only created_at keeps the seed order
  s.characters.push({ ...structuredClone(seed.characters[0]), id: 'aaa_second', slug: 'aaa-second', name_en: 'Second' });
  const db = makeD1();
  await db.exec(buildSeedSql(s, TEST_ADDRESSES));
  assert.deepEqual((await listListedCharacters(db)).map((c) => [c.id, c.created_at]), [['solumi', SEED_BASE_MS], ['aaa_second', SEED_BASE_MS + 1000]]);
  await db.exec(buildSeedSql(s, TEST_ADDRESSES)); // twice: the same order and times
  assert.deepEqual((await listListedCharacters(db)).map((c) => c.id), ['solumi', 'aaa_second']);
  await db.prepare(`INSERT INTO characters (id, slug, owner_wallet, name_en, renderer, listed, created_at)
    VALUES ('ch_new', 'new-one', ?1, 'New', 'static', 1, ?2)`).bind(TEST_ADDRESSES.creatorVoice, Date.parse('2026-12-08T00:00:00Z')).run();
  assert.deepEqual((await listListedCharacters(db)).map((c) => c.id), ['solumi', 'aaa_second', 'ch_new']);
});

// R51 ②: the name voice's description names the three messages the way the order card's choices do
test('R51 ②: the name voice description names the same three messages as the order card and My Collection (ko · en · ja)', async () => {
  const { STRINGS } = await import('../src/web/pages/room.js');
  const { STR } = await import('../src/web/pages/collection.js');
  const p = seed.products.find((x) => x.id === 'solumi_name_voice');
  for (const l of ['ko', 'en', 'ja']) {
    for (const o of ['birthday', 'cheer', 'goodnight']) {
      const label = STRINGS[l][`personal.occ.${o}`];
      assert.equal(STR[l][`occ.${o}`], label, `${l} ${o}: the room and My Collection call it the same`);
      assert.ok(p[`desc_${l}`].includes(label), `${l} description names "${label}"`);
    }
  }
  assert.ok(!p.desc_ko.includes('잘 자요') && !/good-night/i.test(p.desc_en), 'the old wording is gone');
});

test('re-seeding never touches splits of products that are not in the seed (studio products)', async () => {
  const db = await seeded();
  await db.prepare("INSERT INTO revenue_splits (product_id, creator_id, role, bps) VALUES ('p_user', 'cr_user', 'original', 9500), ('p_user', 'cr_platform', 'platform', 500)").run();
  await db.exec(buildSeedSql(seed, TEST_ADDRESSES));
  assert.equal(await db.prepare("SELECT SUM(bps) AS s FROM revenue_splits WHERE product_id = 'p_user'").first('s'), 10000);
});

test('buildSeedSql refuses a split whose creator or product is not in the seed', () => {
  const s1 = structuredClone(seed);
  s1.splits.find((r) => r.product_id === 'solumi_wallpaper' && r.creator_id === 'cr_voice').creator_id = 'cr_ghost';
  assert.throws(() => buildSeedSql(s1, TEST_ADDRESSES), /cr_ghost/);
  const s2 = structuredClone(seed);
  s2.splits.push({ product_id: 'p_ghost', creator_id: 'cr_original', role: 'original', bps: 10000 });
  assert.throws(() => buildSeedSql(s2, TEST_ADDRESSES), /p_ghost/);
});

test('buildSeedSql refuses a cr_platform creator whose wallet is not the platform address', () => {
  const s = structuredClone(seed);
  s.creators.find((c) => c.id === 'cr_platform').wallet = '${creatorOriginal}';
  assert.throws(() => buildSeedSql(s, TEST_ADDRESSES), /cr_platform/);
});

test('buildSeedSql refuses a missing or malformed address', () => {
  const { creatorVoice, ...missing } = TEST_ADDRESSES;
  assert.throws(() => buildSeedSql(seed, missing), /creatorVoice/);
  assert.throws(() => buildSeedSql(seed, { ...TEST_ADDRESSES, platform: 'not a wallet' }), /platform/);
});

test('buildSeedSql escapes quotes in text', () => {
  const s = structuredClone(seed);
  s.characters[0].tagline = "it's \"quoted\"; DROP TABLE users; --";
  const db = makeD1();
  return db.exec(buildSeedSql(s, TEST_ADDRESSES)).then(async () => {
    assert.equal(await db.prepare('SELECT tagline FROM characters').first('tagline'), s.characters[0].tagline);
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'users'").first('n'), 1);
  });
});

// ── schema rules the later tasks rely on ──
test('schema: orders.status / characters.renderer CHECKs, signature UNIQUE, users default limit 20 tUSDC', async () => {
  const db = await seeded();
  const ins = (id, status, sig = null) => db.prepare('INSERT INTO orders (id, wallet, product_id, amount_units, status, signature) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(id, 'W1', 'solumi_wallpaper', 3000000, status, sig).run();
  await assert.rejects(ins('o_bad', 'refunded'), /CHECK constraint failed/);
  await ins('o1', 'paid', 'SIG1');
  await assert.rejects(ins('o2', 'failed', 'SIG1'), /UNIQUE constraint failed/);
  await assert.rejects(
    db.prepare("INSERT INTO characters (id, slug, owner_wallet, renderer) VALUES ('c2', 'c2', 'W', 'live2d')").run(),
    /CHECK constraint failed/,
  );
  await db.prepare('INSERT INTO users (wallet) VALUES (?1)').bind('W1').run();
  const u = await db.prepare('SELECT * FROM users WHERE wallet = ?1').bind('W1').first();
  assert.equal(u.daily_limit_units, 20000000);
  assert.ok(Math.abs(u.created_at - Date.now()) < 5000, 'created_at is unix ms');
});

test('schema: one open order (created|submitted) per wallet+product', async () => {
  const db = await seeded();
  const ins = (id, status, product = 'solumi_wallpaper', wallet = 'W1') => db.prepare('INSERT INTO orders (id, wallet, product_id, amount_units, status) VALUES (?1, ?2, ?3, 3000000, ?4)')
    .bind(id, wallet, product, status).run();
  await ins('o1', 'created');
  await assert.rejects(ins('o2', 'created'), /UNIQUE constraint failed/);
  await assert.rejects(ins('o2', 'submitted'), /UNIQUE constraint failed/);
  await ins('o3', 'created', 'solumi_collection');
  await ins('o4', 'created', 'solumi_wallpaper', 'W2');
  await db.prepare("UPDATE orders SET status = 'expired' WHERE id = 'o1'").run();
  await ins('o5', 'created');
  await ins('o6', 'expired');
  await ins('o7', 'failed');
});

test('schema: products.kind CHECK accepts exactly catalog KINDS', async () => {
  const db = makeD1();
  const ins = (id, kind) => db.prepare('INSERT INTO products (id, character_id, kind, price_units) VALUES (?1, ?2, ?3, 1000000)')
    .bind(id, 'c1', kind).run();
  for (const k of KINDS) await ins(`p_${k}`, k);
  await assert.rejects(ins('p_bad', 'audio_drama'), /CHECK constraint failed/);
});

test('schema: orders.last_valid_block_height holds a Number (bigint must be converted first)', async () => {
  const db = await seeded();
  const lvbh = 345678901234n; // what @solana/kit returns
  const ins = (v) => db.prepare('INSERT INTO orders (id, wallet, product_id, amount_units, last_valid_block_height, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind('o1', 'W1', 'solumi_wallpaper', 3000000, v, Date.now() + 75000);
  assert.throws(() => ins(lvbh), /D1_TYPE_ERROR/);
  await ins(Number(lvbh)).run();
  assert.equal(await db.prepare("SELECT last_valid_block_height AS h FROM orders WHERE id = 'o1'").first('h'), 345678901234);
  // optional: an order without it is still valid
  await db.prepare("INSERT INTO orders (id, wallet, product_id, amount_units) VALUES ('o2', 'W2', 'solumi_wallpaper', 3000000)").run();
});

test('schema: collections and payouts primary keys block double rows', async () => {
  const db = await seeded();
  await db.prepare("INSERT INTO collections (wallet, product_id, order_id) VALUES ('W1', 'solumi_wallpaper', 'o1')").run();
  await assert.rejects(db.prepare("INSERT INTO collections (wallet, product_id, order_id) VALUES ('W1', 'solumi_wallpaper', 'o2')").run(), /UNIQUE constraint failed|PRIMARY KEY/);
  const p = "INSERT INTO payouts (order_id, creator_id, role, wallet, ata, amount_units) VALUES ('o1', 'cr_voice', 'voice', 'W', 'A', 750000)";
  await db.prepare(p).run();
  await assert.rejects(db.prepare(p).run(), /UNIQUE constraint failed|PRIMARY KEY/);
});

test('schema: usage table is the HSK demo one (day, k, n)', async () => {
  const db = makeD1();
  const up = 'INSERT INTO usage (day, k, n) VALUES (?1, ?2, 1) ON CONFLICT (day, k) DO UPDATE SET n = n + 1 RETURNING n';
  assert.equal(await db.prepare(up).bind('2026-12-07', 'all').first('n'), 1);
  assert.equal(await db.prepare(up).bind('2026-12-07', 'all').first('n'), 2);
});

// ── the D1 double itself ──
test('makeD1: prepare/bind/first/all/run/batch behave like D1', async () => {
  const db = makeD1();
  const r = await db.prepare('INSERT INTO messages (conversation_id, role, text, lang) VALUES (?1, ?2, ?3, ?4)').bind('c1', 'user', 'hi', 'en').run();
  assert.equal(r.success, true);
  assert.equal(r.meta.changes, 1);
  assert.equal(r.meta.last_row_id, 1);
  const all = await db.prepare('SELECT id, text FROM messages').all();
  assert.deepEqual(all.results, [{ id: 1, text: 'hi' }]);
  assert.equal(Object.getPrototypeOf(all.results[0]), Object.prototype, 'plain objects like D1');
  assert.equal(await db.prepare('SELECT text FROM messages WHERE id = ?1').bind(99).first(), null);
  assert.equal(await db.prepare('SELECT text FROM messages WHERE id = ?1').bind(1).first('text'), 'hi');
  assert.deepEqual(await db.prepare('SELECT id, text FROM messages').raw(), [[1, 'hi']]);
  // bind() returns a new statement; the prepared one stays reusable
  const st = db.prepare('SELECT ?1 AS v');
  assert.equal(await st.bind(1).first('v'), 1);
  assert.equal(await st.bind(2).first('v'), 2);
  // booleans become 0/1, undefined and bigint are refused like D1
  assert.equal(await db.prepare('SELECT ?1 AS v').bind(true).first('v'), 1);
  assert.throws(() => db.prepare('SELECT ?1').bind(undefined), /D1_TYPE_ERROR/);
  assert.throws(() => db.prepare('SELECT ?1').bind(5n), /D1_TYPE_ERROR/);
  // UPDATE … RETURNING reports changes
  const up = await db.prepare("UPDATE messages SET text = 'yo' WHERE id = 1 RETURNING id").all();
  assert.deepEqual(up.results, [{ id: 1 }]);
  assert.equal(up.meta.changes, 1);
  const none = await db.prepare("UPDATE messages SET text = 'x' WHERE id = 42").run();
  assert.equal(none.meta.changes, 0);
});

test('makeD1: meta.changes is right for writes that do not start with the verb, and 0 for reads', async () => {
  const db = makeD1();
  await db.prepare("INSERT INTO messages (conversation_id, role, text) VALUES ('c1', 'user', 'a')").run();
  const commented = await db.prepare("/* atomic flip */ UPDATE messages SET text = 'b' WHERE id = 1").run();
  assert.equal(commented.meta.changes, 1);
  const cte = await db.prepare("WITH t(v) AS (SELECT 'c') UPDATE messages SET text = (SELECT v FROM t) WHERE id = 1").run();
  assert.equal(cte.meta.changes, 1);
  const cteNone = await db.prepare("WITH t(v) AS (SELECT 'd') UPDATE messages SET text = (SELECT v FROM t) WHERE id = 99").run();
  assert.equal(cteNone.meta.changes, 0);
  const lineComment = await db.prepare("-- note\nDELETE FROM messages WHERE id = 1").run();
  assert.equal(lineComment.meta.changes, 1);
  // a read right after a write reports 0 changes (not the previous write's count)
  await db.prepare("INSERT INTO messages (conversation_id, role, text) VALUES ('c1', 'user', 'e')").run();
  const read = await db.prepare('SELECT * FROM messages').all();
  assert.equal(read.meta.changes, 0);
  assert.equal(read.meta.changed_db, false);
});

test('makeD1: batch is all-or-nothing', async () => {
  const db = makeD1();
  const ins = (wallet, product) => db.prepare('INSERT INTO collections (wallet, product_id, order_id) VALUES (?1, ?2, ?3)').bind(wallet, product, 'o');
  const out = await db.batch([ins('W1', 'p1'), ins('W1', 'p2')]);
  assert.equal(out.length, 2);
  assert.equal(out[1].meta.changes, 1);
  await assert.rejects(db.batch([ins('W2', 'p1'), ins('W1', 'p1')]), /UNIQUE constraint failed/);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM collections WHERE wallet = 'W2'").first('n'), 0, 'first statement rolled back');
});

test('makeD1({seed:true}) comes seeded with TEST_ADDRESSES', async () => {
  const db = makeD1({ seed: true });
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM products').first('n'), 10);
  assert.equal(await db.prepare("SELECT wallet FROM creators WHERE id = 'cr_platform'").first('wallet'), TEST_ADDRESSES.platform);
});

test('TEST_ADDRESSES are distinct base58 addresses', () => {
  const vals = Object.values(TEST_ADDRESSES);
  assert.deepEqual(Object.keys(TEST_ADDRESSES).sort(), ['creatorOriginal', 'creatorVoice', 'demoBuyer', 'mint', 'platform']);
  assert.equal(new Set(vals).size, vals.length);
  for (const v of vals) assert.match(v, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
});

test('migrations exist and seed JSON is valid JSON with ${…} placeholders only for wallets', () => {
  const raw = readFileSync(new URL('../seed/solumi.json', import.meta.url), 'utf8');
  const keys = [...raw.matchAll(/\$\{(\w+)\}/g)].map((m) => m[1]);
  assert.ok(keys.length > 0);
  for (const k of keys) assert.ok(k in TEST_ADDRESSES, `placeholder ${k} must be an addresses.json key`);
});
