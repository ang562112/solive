// Task 11: Creator Studio API — register a character (multipart), add a product, edit it, the Solumi showcase and
// "my characters". No network: fake rpc / KV / clock from test/helpers/worker-env.mjs, D1 = makeD1 (node:sqlite).
//   POST /api/studio/characters               image + name_ko|en|ja + world + personality + speech_style + voice_key
//   POST /api/studio/characters/:id/products  kind image_set + title + desc + price + files[] + coCreator?
//   PUT  /api/studio/products/:id             {price?, active?, splits?}   owner only, Solumi read-only
//   GET  /api/studio/showcase/solumi          public: paid devnet sales only
//   GET  /api/studio/mine                     the session wallet's characters, products, sales and payouts
//   GET  /api/character-image/:id             the registered character's picture (public, server-chosen type)
//   GET  /api/studio/payouts.csv              Task F3: the session wallet's payout rows as a CSV receipt (BOM, RFC 4180)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateKeyPairSigner } from '@solana/kit';
import { createApp } from '../src/worker/index.js';
import { validateSplits } from '../src/shared/catalog.js';
import { BASE, T0, ataOf, buy, call, decodeWire, login, setupWorld } from './helpers/worker-env.mjs';
import { STR as STUDIO_STR, pctOf, payoutsCsvUrl } from '../src/web/pages/studio.js';
import { kstDay } from '../src/worker/usage.js';
import { CSV_COLUMNS, MAX_PRICE_UNITS, MIN_PRICE_UNITS, csvField, units6 } from '../src/worker/studio.js';
import * as wizardPage from '../src/web/pages/wizard.js';

const { STR: WIZARD_STR, checkImage, priceOf } = wizardPage;

const MB = 1024 * 1024;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff, 0xe0];
const WEBP_MAGIC = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];

/** `size` bytes that start with the given magic (enough for the server's sniffing). */
function bytesWith(magic, size = 2048, fill = 7) {
  const b = new Uint8Array(size).fill(fill);
  b.set(magic, 0);
  return b;
}
const png = (size) => bytesWith(PNG_MAGIC, size);
const jpeg = (size) => bytesWith(JPEG_MAGIC, size);
const webp = (size) => bytesWith(WEBP_MAGIC, size);

/** Workers-KV stand-in with put / get / getWithMetadata / delete (stream or arrayBuffer). */
function memKV() {
  const map = new Map();
  return {
    map,
    async put(key, value, opts = {}) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value instanceof ArrayBuffer ? value : await new Response(value).arrayBuffer());
      map.set(key, { bytes: new Uint8Array(bytes), metadata: opts.metadata ?? null });
    },
    async delete(key) { map.delete(key); },
    async get(key, opts) {
      const e = map.get(key);
      if (!e) return null;
      const type = typeof opts === 'string' ? opts : opts?.type || 'text';
      if (type === 'stream') return new Blob([e.bytes]).stream();
      if (type === 'arrayBuffer') return e.bytes.buffer.slice(0);
      return new TextDecoder().decode(e.bytes);
    },
    async getWithMetadata(key, opts) {
      const e = map.get(key);
      if (!e) return { value: null, metadata: null, cacheStatus: null };
      return { value: await this.get(key, opts), metadata: e.metadata, cacheStatus: null };
    },
  };
}

/** A seeded world whose Worker also has a fake chat model and a KV that takes uploads. */
async function studioWorld() {
  const w = await setupWorld();
  w.env.FILES = memKV();
  w.env.DGRID_API_KEY = 'test-dgrid-key';
  w.modelCalls = [];
  w.modelReply = ['Hello!'];
  w.app = createApp({
    rpc: () => w.rpc,
    platformSigner: async () => w.platform,
    now: () => w.clock.t,
    sleep: async () => {},
    submitTimeoutMs: 40,
    pollMs: 1,
    fetch: async (url, init) => {
      w.modelCalls.push(JSON.parse(init.body));
      return sse(w.modelReply);
    },
  });
  return w;
}

function sse(pieces) {
  const events = [
    { type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [] } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...pieces.map((text) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
    { type: 'content_block_stop', index: 0 },
    { type: 'message_stop' },
  ];
  const raw = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  return new Response(raw, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** multipart POST to the Worker (same-site Origin). fields: {name: string | {bytes, filename, type} | Array<…>} */
async function form(w, path, fields, { cookie, origin = BASE } = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    for (const item of Array.isArray(v) ? v : [v]) {
      if (item && typeof item === 'object' && item.bytes) fd.append(k, new File([item.bytes], item.filename, { type: item.type ?? '' }));
      else if (item !== undefined && item !== null) fd.append(k, String(item));
    }
  }
  const headers = {};
  if (origin) headers.origin = origin;
  if (cookie) headers.cookie = cookie;
  return w.app.fetch(new Request(BASE + path, { method: 'POST', headers, body: fd }), w.env, { waitUntil() {}, passThroughOnException() {} });
}

const CHARACTER = {
  name_en: 'Lumen',
  name_ko: '루멘',
  world: 'A lighthouse keeper on a floating island of glass, who collects lost starlight in jars.',
  personality: 'Curious, a little shy, warms up fast. Loves tea and old maps.',
  speech_style: 'Soft and short. Korean 해요체, gentle English, Japanese です・ます.',
  voice_key: 'default',
};
const image = (bytes = png(4096), filename = 'lumen.png', type = 'image/png') => ({ bytes, filename, type });

async function register(w, cookie, extra = {}) {
  const res = await form(w, '/api/studio/characters', { ...CHARACTER, image: image(), ...extra }, { cookie });
  return { res, body: await res.json() };
}

async function addProduct(w, cookie, characterId, extra = {}) {
  const res = await form(w, `/api/studio/characters/${characterId}/products`, {
    kind: 'image_set',
    title: 'Starlight Jar Set',
    desc: 'Four illustrations of Lumen’s jars.',
    lang: 'en',
    price: '5',
    'files[]': [image(png(3000), 'a.png'), image(jpeg(3000), 'b.jpg', 'image/jpeg')],
    ...extra,
  }, { cookie });
  return { res, body: await res.json() };
}

const splitRows = (w, productId) => w.db.sqlite
  .prepare(`SELECT s.creator_id AS creatorId, s.role, s.bps, c.wallet, c.name FROM revenue_splits s
    LEFT JOIN creators c ON c.id = s.creator_id WHERE s.product_id = ? ORDER BY s.bps DESC`)
  .all(productId)
  .map((r) => ({ ...r }));

// ---- Step 1: the brief's cases ---------------------------------------------------------------------------------------

test('register → add product → splits: 3 rows (owner 7000 · co 2500 · platform 500) or 2 rows (owner 9500 · platform 500)', async () => {
  const w = await studioWorld();
  const cookie = await login(w, w.buyer);

  const { res, body } = await register(w, cookie);
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.match(body.id, /^ch_[0-9a-f]{16}$/);
  assert.match(body.slug, /^lumen-[0-9a-f]{8}$/);
  assert.equal(body.url, `#/room/${body.slug}`);
  const row = w.db.sqlite.prepare('SELECT * FROM characters WHERE id = ?').get(body.id);
  assert.equal(row.listed, 0, 'link only: never on Explore');
  assert.equal(row.renderer, 'static');
  assert.equal(row.owner_wallet, w.buyer.address);
  assert.equal(row.image_key, `/api/character-image/${body.id}`);
  assert.equal(row.name_ja, null);
  assert.equal(row.tagline, '', 'text columns get "" not null (R11)');
  assert.equal(row.world, CHARACTER.world);

  // the picture is public, with the type the server decided and a sandbox CSP
  const img = await call(w, 'GET', `/api/character-image/${body.id}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.match(img.headers.get('content-security-policy'), /sandbox/);
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await img.arrayBuffer()).byteLength, 4096);

  // the room route answers for the link-only character
  const room = await call(w, 'GET', `/api/characters/${body.slug}`);
  assert.equal(room.status, 200);
  const roomBody = await room.json();
  assert.equal(roomBody.character.renderer, 'static');
  assert.equal(roomBody.character.imageKey, `/api/character-image/${body.id}`);
  const listed = await (await call(w, 'GET', '/api/characters?listed=1')).json();
  assert.ok(!listed.some((c) => c.id === body.id), 'not in the public list');

  // product 1 with a co-creator; both payee token accounts are missing → created by the platform, confirmed
  const owner = w.buyer.address;
  const co = w.other.address;
  w.rpc.state.missingAtas.add(await ataOf(owner, w.mint));
  w.rpc.state.missingAtas.add(await ataOf(co, w.mint));
  const sentBefore = w.rpc.state.sent.length;
  const p1 = await addProduct(w, cookie, body.id, { coCreator: JSON.stringify({ name: 'Mira (voice)', wallet: co, bps: 2500 }) });
  assert.equal(p1.res.status, 201, JSON.stringify(p1.body));
  assert.match(p1.body.id, /^pr_[0-9a-f]{16}$/);
  assert.equal(p1.body.ata.status, 'confirmed');
  assert.equal(p1.body.ata.created, 2);
  assert.equal(w.rpc.state.sent.length, sentBefore + 1, 'one create-idempotent transaction');
  const { tx, message } = decodeWire(w.rpc.state.sent.at(-1));
  assert.deepEqual(Object.keys(tx.signatures), [w.platform.address], 'signed by the platform only (fee + rent)');
  assert.equal(message.instructions.length, 2);
  assert.ok(message.instructions.every((ix) => ix.programAddress === 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL' && ix.data[0] === 1), 'create-idempotent');

  const rows1 = splitRows(w, p1.body.id);
  assert.deepEqual(rows1.map((r) => [r.role, r.bps, r.wallet]), [['owner', 7000, owner], ['co', 2500, co], ['platform', 500, w.platform.address]]);
  assert.equal(rows1[1].name, 'Mira (voice)');
  assert.equal(rows1[0].name, '', 'no name for the owner: the payee line already shows the wallet (no "9Ak7…ur5S 9Ak7…ur5S")');
  assert.equal(validateSplits(rows1), null);
  const prod = w.db.sqlite.prepare('SELECT * FROM products WHERE id = ?').get(p1.body.id);
  assert.equal(prod.kind, 'image_set');
  assert.equal(prod.price_units, 5_000_000);
  assert.equal(prod.title_en, 'Starlight Jar Set');
  assert.equal(prod.active, 1);
  assert.deepEqual(JSON.parse(prod.files_json), ['01.png', '02.jpg'], 'names chosen by the server');
  assert.equal(prod.preview_url, `/api/character-image/${body.id}`);
  assert.deepEqual(w.env.FILES.map.get(`files/${p1.body.id}/01.png`).metadata, { contentType: 'image/png' });
  assert.deepEqual(w.env.FILES.map.get(`files/${p1.body.id}/02.jpg`).metadata, { contentType: 'image/jpeg' });

  // product 2 without a co-creator; the token accounts exist now → no transaction
  w.rpc.state.missingAtas.clear();
  const sent2 = w.rpc.state.sent.length;
  const p2 = await addProduct(w, cookie, body.id, { title: 'Second set', price: '0.1' });
  assert.equal(p2.res.status, 201, JSON.stringify(p2.body));
  assert.equal(p2.body.ata.status, 'exists');
  assert.equal(w.rpc.state.sent.length, sent2, 'nothing sent when every payee account exists');
  const rows2 = splitRows(w, p2.body.id);
  assert.deepEqual(rows2.map((r) => [r.role, r.bps]), [['owner', 9500], ['platform', 500]]);
  assert.equal(validateSplits(rows2), null);
});

test('another wallet editing a product → 403; the owner can change price · active · co-creator split', async () => {
  const w = await studioWorld();
  const cookie = await login(w, w.buyer);
  const { body: c } = await register(w, cookie);
  const { body: p } = await addProduct(w, cookie, c.id);

  const otherCookie = await login(w, w.other);
  const r1 = await call(w, 'PUT', `/api/studio/products/${p.id}`, { price: '1' }, { cookie: otherCookie });
  assert.equal(r1.status, 403);
  assert.equal((await r1.json()).code, 'not_owner');
  const r1b = await form(w, `/api/studio/characters/${c.id}/products`, { title: 'x', price: '1', 'files[]': image() }, { cookie: otherCookie });
  assert.equal(r1b.status, 403, 'adding a product to someone else’s character');
  assert.equal((await call(w, 'PUT', `/api/studio/products/${p.id}`, { price: '1' })).status, 401, 'signed out');

  const r2 = await call(w, 'PUT', `/api/studio/products/${p.id}`, { price: '7.5', active: false }, { cookie });
  assert.equal(r2.status, 200, await r2.clone().text());
  const prod = w.db.sqlite.prepare('SELECT price_units, active FROM products WHERE id = ?').get(p.id);
  assert.deepEqual({ ...prod }, { price_units: 7_500_000, active: 0 });

  const co = (await generateKeyPairSigner()).address;
  w.rpc.state.missingAtas.add(await ataOf(co, w.mint));
  const r3 = await call(w, 'PUT', `/api/studio/products/${p.id}`, {
    splits: [{ role: 'owner', bps: 8000 }, { role: 'co', bps: 1500, wallet: co, name: 'Voice friend' }, { role: 'platform', bps: 500 }],
  }, { cookie });
  assert.equal(r3.status, 200, await r3.clone().text());
  assert.deepEqual(splitRows(w, p.id).map((r) => [r.role, r.bps, r.wallet]), [['owner', 8000, w.buyer.address], ['co', 1500, co], ['platform', 500, w.platform.address]]);
  assert.equal((await r3.json()).ata.status, 'confirmed', 'the new co-creator’s token account was created');

  // the platform row stays 500, the rows must add up, an owner row cannot be pointed at another wallet
  const bad = await call(w, 'PUT', `/api/studio/products/${p.id}`, { splits: [{ role: 'owner', bps: 9600 }, { role: 'platform', bps: 400 }] }, { cookie });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'platform_bps');
  const sum = await call(w, 'PUT', `/api/studio/products/${p.id}`, { splits: [{ role: 'owner', bps: 9000 }, { role: 'platform', bps: 500 }] }, { cookie });
  assert.equal(sum.status, 400);
  assert.equal((await sum.json()).code, 'bps_sum');
  const steal = await call(w, 'PUT', `/api/studio/products/${p.id}`, { splits: [{ role: 'owner', bps: 9500, wallet: w.other.address }, { role: 'platform', bps: 500 }] }, { cookie });
  assert.equal(steal.status, 200);
  assert.deepEqual(splitRows(w, p.id).map((r) => [r.role, r.wallet]), [['owner', w.buyer.address], ['platform', w.platform.address]], 'owner row is always the session wallet');
  // removing the co-creator leaves 2 rows; nothing else changed
  const prod2 = w.db.sqlite.prepare('SELECT price_units, active FROM products WHERE id = ?').get(p.id);
  assert.deepEqual({ ...prod2 }, { price_units: 7_500_000, active: 0 });
});

test('Solumi is read-only: editing its products → 403 even for its own (seed) owner', async () => {
  const w = await studioWorld();
  const cookie = await login(w, w.original); // the seed owner of Solumi
  const r = await call(w, 'PUT', '/api/studio/products/solumi_wallpaper', { price: '1' }, { cookie });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).code, 'read_only');
  const r2 = await form(w, '/api/studio/characters/solumi/products', { title: 'x', price: '1', 'files[]': image() }, { cookie });
  assert.equal(r2.status, 403);
  assert.equal((await r2.json()).code, 'read_only');
  assert.equal(w.db.sqlite.prepare("SELECT price_units FROM products WHERE id = 'solumi_wallpaper'").get().price_units, 3_000_000);
  const other = await login(w, w.buyer);
  assert.equal((await call(w, 'PUT', '/api/studio/products/solumi_wallpaper', { active: false }, { cookie: other })).status, 403);
  assert.equal((await call(w, 'PUT', '/api/studio/products/nope', { active: false }, { cookie: other })).status, 404);
});

test('a 3 MB picture → 413 (character image and product file); nothing is stored', async () => {
  const w = await studioWorld();
  const cookie = await login(w, w.buyer);
  const big = await form(w, '/api/studio/characters', { ...CHARACTER, image: image(png(3 * MB)) }, { cookie });
  assert.equal(big.status, 413);
  assert.equal((await big.json()).code, 'too_large');
  assert.equal(w.db.sqlite.prepare("SELECT COUNT(*) AS n FROM characters WHERE id LIKE 'ch_%'").get().n, 0);
  assert.equal(w.env.FILES.map.size, 0);

  const { body: c } = await register(w, cookie);
  const bigFile = await addProduct(w, cookie, c.id, { 'files[]': [image(png(1000)), image(png(3 * MB), 'huge.png')] });
  assert.equal(bigFile.res.status, 413);
  assert.equal(bigFile.body.code, 'too_large');
  assert.equal(w.db.sqlite.prepare('SELECT COUNT(*) AS n FROM products WHERE character_id = ?').get(c.id).n, 0);
  assert.deepEqual([...w.env.FILES.map.keys()].filter((k) => k.startsWith('files/')), []);
  // exactly 2 MB is fine
  const edge = await form(w, '/api/studio/characters', { ...CHARACTER, image: image(png(2 * MB)) }, { cookie });
  assert.equal(edge.status, 201);
});

test('the 4th registration of a wallet in one day → 429; the next day works again', async () => {
  const w = await studioWorld();
  const cookie = await login(w, w.buyer);
  for (let i = 0; i < 3; i += 1) assert.equal((await register(w, cookie)).res.status, 201);
  const fourth = await register(w, cookie);
  assert.equal(fourth.res.status, 429);
  assert.equal(fourth.body.code, 'studio_daily_limit');
  assert.ok(fourth.body.nextAt > T0);
  // another wallet still has its 3
  const other = await login(w, w.other);
  assert.equal((await register(w, other)).res.status, 201);
  // a refused upload (bad type) does not use up a turn
  w.clock.t = T0 + 86_400_000;
  const cookie2 = await login(w, w.buyer);
  assert.equal((await register(w, cookie2, { image: image(new TextEncoder().encode('<svg onload=alert(1)>'), 'x.png') })).res.status, 415);
  for (let i = 0; i < 3; i += 1) assert.equal((await register(w, cookie2)).res.status, 201);
});

test('showcase counts only paid devnet orders (failed · expired left out)', async () => {
  const w = await studioWorld();
  // empty first: no sample numbers
  const empty = await (await call(w, 'GET', '/api/studio/showcase/solumi')).json();
  assert.equal(empty.totals.sales, 0);
  assert.equal(empty.totals.revenueUnits, 0);
  assert.deepEqual(empty.recent, []);
  // every Solumi product of the seed (3 + Task G's 6 goods, R39; Task F1 adds its own) — counted from the seed so a
  // new seed product does not need this file changed
  const seeded = JSON.parse(readFileSync(new URL('../seed/solumi.json', import.meta.url), 'utf8')).products.filter((x) => x.character_id === 'solumi');
  assert.ok(seeded.length >= 9);
  assert.deepEqual(empty.products.map((x) => x.id).sort(), seeded.map((x) => x.id).sort());

  const { result } = await buy(w, w.buyer, 'solumi_wallpaper');
  assert.equal(result.status, 'paid');
  // a failed and an expired order (the failed one even has payout rows) must not count
  const ins = w.db.sqlite.prepare(`INSERT INTO orders (id, wallet, product_id, amount_units, status, signature, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  ins.run('ord_failed1', w.other.address, 'solumi_winter_voice', 10_000_000, 'failed', 'sigFailed1', T0, T0);
  ins.run('ord_expired1', w.other.address, 'solumi_collection', 5_000_000, 'expired', 'sigExpired1', T0, T0);
  w.db.sqlite.prepare("INSERT INTO payouts (order_id, creator_id, role, wallet, ata, amount_units) VALUES ('ord_failed1', 'cr_original', 'original', 'x', 'y', 7000000)").run();

  const res = await call(w, 'GET', '/api/studio/showcase/solumi'); // public: no cookie
  assert.equal(res.status, 200);
  const s = await res.json();
  assert.equal(s.character.slug, 'solumi');
  assert.equal(s.readOnly, true);
  const byId = Object.fromEntries(s.products.map((p) => [p.id, p]));
  assert.deepEqual([byId.solumi_wallpaper.sales, byId.solumi_wallpaper.revenueUnits], [1, 3_000_000]);
  assert.deepEqual([byId.solumi_winter_voice.sales, byId.solumi_winter_voice.revenueUnits], [0, 0]);
  assert.deepEqual([byId.solumi_collection.sales, byId.solumi_collection.revenueUnits], [0, 0]);
  assert.deepEqual(s.totals, { sales: 1, revenueUnits: 3_000_000 });
  assert.deepEqual(Object.fromEntries(s.roles.map((r) => [r.role, r.units])), { original: 2_100_000, voice: 750_000, platform: 150_000 });
  assert.equal(s.recent.length, 1);
  const tx = s.recent[0];
  assert.equal(tx.signature, result.signature);
  assert.equal(tx.explorer, `https://explorer.solana.com/tx/${result.signature}?cluster=devnet`);
  assert.equal(tx.productId, 'solumi_wallpaper');
  assert.equal(tx.amountUnits, 3_000_000);
  assert.deepEqual(tx.payouts.map((p) => [p.role, p.units]), [['original', 2_100_000], ['voice', 750_000], ['platform', 150_000]]);
  assert.ok(!('wallet' in tx) && !('buyer' in tx), 'the buyer is not listed on the public page');
  assert.equal((await call(w, 'GET', '/api/studio/showcase/nobody')).status, 404);
});

// ---- around the brief ----------------------------------------------------------------------------------------------

test('a registered character sells like Solumi: room route · chat with its own world and products · order pays owner / co / platform · mine', async () => {
  const w = await studioWorld();
  const ownerCookie = await login(w, w.buyer);
  const { body: c } = await register(w, ownerCookie);
  const co = (await generateKeyPairSigner()).address;
  const { body: p } = await addProduct(w, ownerCookie, c.id, { coCreator: JSON.stringify({ name: 'Mira', wallet: co, bps: 2500 }), price: '4' });

  // chat: the system prompt is built from this character's settings and lists only its products
  w.modelReply = ['Here you go ', `[[card:${p.id}]]`, ' [[card:solumi_wallpaper]]'];
  const chat = await call(w, 'POST', '/api/chat', { characterSlug: c.slug, messages: [{ role: 'user', text: 'What do you sell?' }], lang: 'en' }, { headers: { 'cf-connecting-ip': '203.0.113.9' } });
  assert.equal(chat.status, 200);
  const text = await chat.text();
  assert.ok(text.includes(`[[card:${p.id}]]`), 'its own product becomes a card');
  assert.ok(!text.includes('solumi_wallpaper'), 'another character’s product id is removed');
  const system = w.modelCalls.at(-1).system;
  assert.match(system, /You are Lumen \(루멘\)/);
  assert.ok(system.includes(CHARACTER.world) && system.includes(CHARACTER.personality) && system.includes(CHARACTER.speech_style));
  assert.ok(system.includes(`id ${p.id}`) && !system.includes('solumi_wallpaper'));

  // a buyer pays: 4 tUSDC → owner 2.80 · co 1.00 · platform 0.20 in one transaction
  const { result, created } = await buy(w, w.other, p.id);
  assert.equal(result.status, 'paid');
  assert.deepEqual(created.payouts.map((x) => [x.role, x.wallet, x.units]), [['owner', w.buyer.address, 2_800_000], ['co', co, 1_000_000], ['platform', w.platform.address, 200_000]]);

  // the buyer can download the file with the server-chosen type
  const buyerCookie = await login(w, w.other);
  const file = await call(w, 'GET', `/api/files/${p.id}/01.png`, undefined, { cookie: buyerCookie });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'image/png');

  // mine: the owner sees the character, the product, the sale and the payouts
  const mine = await call(w, 'GET', '/api/studio/mine', undefined, { cookie: ownerCookie });
  assert.equal(mine.status, 200);
  const m = await mine.json();
  assert.equal(m.wallet, w.buyer.address);
  assert.equal(m.characters.length, 1);
  const mc = m.characters[0];
  assert.equal(mc.slug, c.slug);
  assert.equal(mc.url, `#/room/${c.slug}`);
  assert.equal(mc.readOnly, false);
  assert.equal(mc.products[0].id, p.id);
  assert.deepEqual([mc.products[0].sales, mc.products[0].revenueUnits], [1, 4_000_000]);
  assert.deepEqual(mc.products[0].splits.map((s) => [s.role, s.bps]), [['owner', 7000], ['co', 2500], ['platform', 500]]);
  assert.deepEqual(Object.fromEntries(m.roles.map((r) => [r.role, r.units])), { owner: 2_800_000, co: 1_000_000, platform: 200_000 });
  assert.equal(m.recent[0].signature, result.signature);
  assert.match(m.recent[0].explorer, /cluster=devnet$/);
  assert.equal(m.limits.perDay, 3);
  assert.equal(m.limits.usedToday, 1);
  assert.equal((await call(w, 'GET', '/api/studio/mine')).status, 401);
  // another wallet's mine is empty
  const theirs = await (await call(w, 'GET', '/api/studio/mine', undefined, { cookie: buyerCookie })).json();
  assert.deepEqual(theirs.characters, []);
});

test('uploads: only png / jpeg / webp by extension, declared type and content; a bad co-creator address → 400', async () => {
  const w = await studioWorld();
  const cookie = await login(w, w.buyer);
  // the declared type is never trusted: an svg/html body named .png, a gif, a png called .gif, a jpeg declared as png
  const cases = [
    image(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 'x.png', 'image/png'),
    image(bytesWith([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), 'x.gif', 'image/gif'),
    image(png(), 'x.gif', 'image/gif'),
    image(jpeg(), 'x.png', 'image/png'),
    image(png(), 'x.html', 'text/html'),
  ];
  for (const bad of cases) {
    const r = await form(w, '/api/studio/characters', { ...CHARACTER, image: bad }, { cookie });
    assert.equal(r.status, 415, `${bad.filename} ${bad.type}`);
    assert.equal((await r.json()).code, 'bad_type');
  }
  // webp and jpeg are fine; an empty declared type falls back to name + content
  const ok1 = await form(w, '/api/studio/characters', { ...CHARACTER, image: image(webp(), 'x.webp', 'image/webp') }, { cookie });
  assert.equal(ok1.status, 201);
  const cid = (await ok1.json()).id;
  assert.deepEqual(w.env.FILES.map.get(`chars/${cid}/image`).metadata, { contentType: 'image/webp' });
  const ok2 = await form(w, '/api/studio/characters', { ...CHARACTER, image: image(jpeg(), 'x.jpeg', '') }, { cookie });
  assert.equal(ok2.status, 201);

  // character fields
  const noName = await form(w, '/api/studio/characters', { ...CHARACTER, name_en: '', name_ko: '  ', image: image() }, { cookie });
  assert.equal(noName.status, 400);
  assert.equal((await noName.json()).code, 'name_missing');

  // product fields
  const fields = { title: 'Set', price: '5', 'files[]': image() };
  const p = (extra) => form(w, `/api/studio/characters/${cid}/products`, { ...fields, ...extra }, { cookie });
  for (const wallet of ['not-an-address', '0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl', w.buyer.address, w.platform.address]) {
    const r = await p({ coCreator: JSON.stringify({ name: 'Co', wallet, bps: 2500 }) });
    assert.equal(r.status, 400, wallet);
    assert.equal((await r.json()).code, 'bad_co_wallet');
  }
  const cases2 = [
    [{ coCreator: JSON.stringify({ name: 'Co', wallet: w.other.address, bps: 9500 }) }, 'bad_co_bps'],
    [{ coCreator: '{oops' }, 'bad_co'],
    [{ price: '0.09' }, 'bad_price'],
    [{ price: '20.01' }, 'bad_price'], // just over the top (g1 review r1 Minor 1: was the old 100.01)
    [{ price: '1e3' }, 'bad_price'],
    [{ kind: 'voice_pack' }, 'bad_kind'],
    [{ title: '' }, 'title_missing'],
    [{ 'files[]': [] }, 'files_missing'],
    [{ 'files[]': [image(), image(), image(), image(), image()] }, 'too_many_files'],
  ];
  for (const [extra, code] of cases2) {
    const r = await p(extra);
    assert.equal(r.status, 400, `${code} ${JSON.stringify(extra).slice(0, 60)}`);
    assert.equal((await r.json()).code, code);
  }
  const gif = await p({ 'files[]': image(bytesWith([0x47, 0x49, 0x46, 0x38]), 'x.gif', 'image/gif') });
  assert.equal(gif.status, 415);
  // signed out, other site, unknown character
  assert.equal((await form(w, '/api/studio/characters', { ...CHARACTER, image: image() })).status, 401);
  assert.equal((await form(w, '/api/studio/characters', { ...CHARACTER, image: image() }, { cookie, origin: 'https://evil.test' })).status, 403);
  assert.equal((await form(w, '/api/studio/characters/ch_0000000000000000/products', fields, { cookie })).status, 404);
  assert.equal((await call(w, 'GET', '/api/character-image/ch_0000000000000000')).status, 404);
  assert.equal((await call(w, 'GET', '/api/character-image/..%2Ffiles')).status, 404);
});

test('the payee token accounts could not be created → 502, no product, no files, the turn is given back', async () => {
  const w = await studioWorld();
  const cookie = await login(w, w.buyer);
  const { body: c } = await register(w, cookie);
  w.rpc.state.missingAtas.add(await ataOf(w.buyer.address, w.mint));
  w.rpc.state.sendMode = 'preflight_failed';
  const r = await addProduct(w, cookie, c.id);
  assert.equal(r.res.status, 502);
  assert.equal(r.body.code, 'ata_failed');
  assert.equal(w.db.sqlite.prepare('SELECT COUNT(*) AS n FROM products WHERE character_id = ?').get(c.id).n, 0);
  assert.deepEqual([...w.env.FILES.map.keys()].filter((k) => k.startsWith('files/')), []);
  w.rpc.state.sendMode = 'land';
  const again = await addProduct(w, cookie, c.id);
  assert.equal(again.res.status, 201, 'trying again works');
  assert.equal(again.body.ata.status, 'confirmed');
});

test('page helpers: share labels (70% not 7%), the wizard\'s picture and price checks match the server', () => {
  assert.deepEqual([7000, 2500, 500, 9500, 1000, 2550, 1, 0].map(pctOf), ['70%', '25%', '5%', '95%', '10%', '25.5%', '0.01%', '0%']);
  const f = (name, type, size = 1000) => ({ name, type, size });
  assert.equal(checkImage(f('a.png', 'image/png')), null);
  assert.equal(checkImage(f('a.JPG', 'image/jpeg')), null);
  assert.equal(checkImage(f('a.webp', '')), null, 'no declared type: the name decides (the server sniffs the bytes)');
  assert.equal(checkImage(f('a.jpeg', 'application/octet-stream')), null);
  assert.equal(checkImage(f('a.jpg', 'image/pjpeg')), null, 'same JPEG aliases as the server');
  assert.equal(checkImage(f('a.jpg', 'image/jpg')), null);
  assert.equal(checkImage(f('a.gif', 'image/gif')), 'bad_type');
  assert.equal(checkImage(f('a.png', 'image/gif')), 'bad_type');
  assert.equal(checkImage(f('a.png', 'image/jpeg')), 'bad_type', 'name and declared type disagree (the server refuses it too)');
  assert.equal(checkImage(f('a.svg', '')), 'bad_type');
  assert.equal(checkImage(f('a.png', 'image/png', 2 * MB)), null, 'exactly 2 MB is fine');
  assert.equal(checkImage(f('a.png', 'image/png', 2 * MB + 1)), 'too_large');
  assert.equal(checkImage(null), 'files_missing');
  assert.deepEqual(['0.1', '5', '20', '2.50', ' 7 ', '19.999999'].map(priceOf), [100_000, 5_000_000, 20_000_000, 2_500_000, 7_000_000, 19_999_999]);
  assert.deepEqual(['0.09', '20.000001', '20.01', '50', '100', '', 'abc', '-1', '1e3'].map(priceOf), [null, null, null, null, null, null, null, null, null]);
});

// ---- final review F1: a registered product must be buyable by a wallet that never changed its limit ----------------

/** users.daily_limit_units DEFAULT in the migration = the purchase limit every new wallet starts with. */
function defaultDailyLimitUnits() {
  const sql = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');
  const m = sql.match(/daily_limit_units\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+(\d+)/i);
  assert.ok(m, 'the migration still sets a default daily limit');
  return Number(m[1]);
}

test('F1 price cap = a new buyer\'s daily limit (20 tUSDC): 20 sells to a fresh wallet; 20.01 · 50 · 100 → 400 bad_price on create and on edit', async () => {
  assert.equal(MAX_PRICE_UNITS, 20_000_000);
  assert.equal(MAX_PRICE_UNITS, defaultDailyLimitUnits(), 'the most a product may cost = the limit a new wallet starts with');
  assert.equal(MIN_PRICE_UNITS, 100_000);

  const w = await studioWorld();
  const cookie = await login(w, w.buyer);
  const { body: c } = await register(w, cookie);
  const products = () => w.db.sqlite.prepare('SELECT COUNT(*) AS n FROM products WHERE character_id = ?').get(c.id).n;

  for (const price of ['20.01', '20.000001', '50', '100']) {
    const r = await addProduct(w, cookie, c.id, { price });
    assert.equal(r.res.status, 400, `${price}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.code, 'bad_price');
    assert.equal(r.body.max, 20_000_000);
    assert.match(r.body.error, /0\.1 and 20 tUSDC/);
  }
  assert.equal(products(), 0, 'nothing registered over the cap');

  const top = await addProduct(w, cookie, c.id, { price: '20' });
  assert.equal(top.res.status, 201, JSON.stringify(top.body));
  assert.equal(top.body.product.priceUnits, 20_000_000);

  // another wallet that never changed its limit (default 20) can open an order for it: no over_limit
  const buyerCookie = await login(w, w.other);
  const order = await call(w, 'POST', '/api/orders', { productId: top.body.id }, { cookie: buyerCookie });
  const orderBody = await order.json();
  assert.equal(order.status, 201, JSON.stringify(orderBody));
  assert.equal(orderBody.amountUnits, 20_000_000);

  // editing the price: over the cap → 400, the price stays; up to the cap is fine
  for (const price of ['20.01', '50', 100]) {
    const r = await call(w, 'PUT', `/api/studio/products/${top.body.id}`, { price }, { cookie });
    assert.equal(r.status, 400, String(price));
    assert.equal((await r.json()).code, 'bad_price');
  }
  const priceNow = () => w.db.sqlite.prepare('SELECT price_units FROM products WHERE id = ?').get(top.body.id).price_units;
  assert.equal(priceNow(), 20_000_000);
  const down = await call(w, 'PUT', `/api/studio/products/${top.body.id}`, { price: '12.5' }, { cookie });
  assert.equal(down.status, 200, await down.clone().text());
  assert.equal(priceNow(), 12_500_000);
});

test('F1 pages: the wizard and the studio use the server\'s price range, and every price text says 0.1 to 20 in ko · en · ja', () => {
  assert.equal(wizardPage.PRICE_MIN_UNITS, MIN_PRICE_UNITS);
  assert.equal(wizardPage.PRICE_MAX_UNITS, MAX_PRICE_UNITS);
  const texts = [];
  for (const lang of ['ko', 'en', 'ja']) {
    for (const key of ['product.priceHint', 'check.price', 'error.bad_price']) texts.push([`wizard ${lang} ${key}`, WIZARD_STR[lang][key]]);
    texts.push([`studio ${lang} error.bad_price`, STUDIO_STR[lang]['error.bad_price']]);
  }
  for (const [where, text] of texts) {
    assert.equal(typeof text, 'string', where);
    assert.match(text, /0\.1\s*(~|–|〜| to )\s*20(?!\d)/, `${where}: ${text}`);
    assert.ok(!/100/.test(text), `${where} still says 100: ${text}`);
  }
});

test('FU 7: a price under 0.1 says the floor, not the buyer\'s daily limit; over 20 or not a number keeps the range + reason', () => {
  const { priceProblem } = wizardPage;
  assert.equal(typeof priceProblem, 'function');
  for (const low of ['0', '0.0', '0.05', '0.09', '0.099999', '0.000001']) assert.equal(priceProblem(low), 'check.priceLow', low);
  for (const bad of ['20.000001', '20.01', '50', '100', '', '  ', 'abc', '-1', '1e3', '0.1234567']) assert.equal(priceProblem(bad), 'check.price', JSON.stringify(bad));
  for (const ok of ['0.1', '5', '20', ' 7 ', '19.999999']) assert.equal(priceProblem(ok), null, ok);
  for (const l of ['ko', 'en', 'ja']) {
    const low = WIZARD_STR[l]['check.priceLow'];
    assert.equal(typeof low, 'string', `${l} check.priceLow`);
    assert.match(low, /0\.1/, `${l}: says the floor`);
    assert.notEqual(low, WIZARD_STR[l]['check.price'], l);
  }
  // the daily-limit reason belongs to the top only
  assert.doesNotMatch(WIZARD_STR.ko['check.priceLow'], /한도/);
  assert.doesNotMatch(WIZARD_STR.en['check.priceLow'], /a day|limit/);
  assert.doesNotMatch(WIZARD_STR.ja['check.priceLow'], /上限/);
});

test('payee token-account failures log the error kind only — never the upstream message (it can carry the RPC URL and its key, R36)', async () => {
  const w = await studioWorld();
  const cookie = await login(w, w.buyer);
  const { body: c } = await register(w, cookie);
  const leak = 'https://devnet.helius-rpc.com/?api-key=not-a-real-key-0000';
  const logged = [];
  const consoleError = console.error;
  console.error = (...args) => { logged.push(args.map(String).join(' ')); };
  try {
    // 1 looking up the payees' token accounts fails
    const getAccountInfo = w.rpc.getAccountInfo;
    w.rpc.getAccountInfo = () => ({ send: async () => { throw new TypeError(`fetch to ${leak} failed`); } });
    const r1 = await addProduct(w, cookie, c.id);
    assert.equal(r1.res.status, 502);
    assert.equal(r1.body.code, 'rpc_unavailable');
    w.rpc.getAccountInfo = getAccountInfo;

    // 2 the transaction that creates a missing one fails before it is sent (kit-style error with a context code)
    w.rpc.state.missingAtas.add(await ataOf(w.buyer.address, w.mint));
    const getLatestBlockhash = w.rpc.getLatestBlockhash;
    w.rpc.getLatestBlockhash = () => ({
      send: async () => {
        const e = new Error(`HTTP error (429): ${leak}`);
        e.name = 'SolanaError';
        e.context = { __code: 8100002, url: leak };
        throw e;
      },
    });
    const r2 = await addProduct(w, cookie, c.id);
    assert.equal(r2.res.status, 502);
    assert.equal(r2.body.code, 'ata_failed');
    w.rpc.getLatestBlockhash = getLatestBlockhash;
  } finally {
    console.error = consoleError;
  }
  assert.equal(logged.length, 2, logged.join('\n'));
  for (const line of logged) {
    assert.ok(!/helius|api-key|not-a-real-key|fetch to|HTTP error/i.test(line), `log line carries the upstream message: ${line}`);
  }
  assert.match(logged[0], /lookup failed \(TypeError\)/);
  assert.match(logged[1], /transaction failed \(SolanaError 8100002\)/);
});

test('payee token-account transactions cost the platform rent: capped per wallet (12) and site-wide (100) per KST day → 429, nothing sent, the product turn given back', async () => {
  const w = await studioWorld();
  const cookie = await login(w, w.buyer);
  const { body: c } = await register(w, cookie);
  const day = kstDay(w.clock.t);
  const setCount = (k, n) => w.db.sqlite.prepare('INSERT INTO usage (day, k, n) VALUES (?, ?, ?) ON CONFLICT (day, k) DO UPDATE SET n = excluded.n').run(day, k, n);
  const count = (k) => Number(w.db.sqlite.prepare('SELECT n FROM usage WHERE day = ? AND k = ?').get(day, k)?.n ?? 0);
  const products = () => w.db.sqlite.prepare('SELECT COUNT(*) AS n FROM products WHERE character_id = ?').get(c.id).n;
  const ownerAta = await ataOf(w.buyer.address, w.mint);

  // site-wide: 100 token-account transactions already today
  setCount('studio-ata:all', 100);
  w.rpc.state.missingAtas.add(ownerAta);
  const sent = w.rpc.state.sent.length;
  const r1 = await addProduct(w, cookie, c.id);
  assert.equal(r1.res.status, 429);
  assert.equal(r1.body.code, 'studio_site_limit');
  assert.ok(r1.body.nextAt > w.clock.t);
  assert.equal(w.rpc.state.sent.length, sent, 'nothing sent');
  assert.equal(products(), 0);
  assert.equal(count(`studio-product:${w.buyer.address}`), 0, 'the product turn is given back');
  assert.equal(count(`studio-ata:${w.buyer.address}`), 0);

  // payee accounts that already exist cost nothing: not counted, not refused
  w.rpc.state.missingAtas.clear();
  const ok = await addProduct(w, cookie, c.id);
  assert.equal(ok.res.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.ata.status, 'exists');

  // per wallet: 12 a day — a new product and a split change to a new co-creator are both refused
  setCount('studio-ata:all', 0);
  setCount(`studio-ata:${w.buyer.address}`, 12);
  w.rpc.state.missingAtas.add(ownerAta);
  const r2 = await addProduct(w, cookie, c.id);
  assert.equal(r2.res.status, 429);
  assert.equal(r2.body.code, 'studio_daily_limit');
  w.rpc.state.missingAtas.clear();
  const co = (await generateKeyPairSigner()).address;
  w.rpc.state.missingAtas.add(await ataOf(co, w.mint));
  const put = await call(w, 'PUT', `/api/studio/products/${ok.body.id}`, {
    splits: [{ role: 'owner', bps: 7000 }, { role: 'co', bps: 2500, wallet: co, name: 'New friend' }, { role: 'platform', bps: 500 }],
  }, { cookie });
  assert.equal(put.status, 429);
  assert.equal((await put.json()).code, 'studio_daily_limit');
  assert.deepEqual(splitRows(w, ok.body.id).map((r) => r.role), ['owner', 'platform'], 'split unchanged');
  assert.equal(w.rpc.state.sent.length, sent, 'still nothing sent');

  // the next KST day works again, and a sent transaction is counted once (wallet + site)
  w.clock.t += 86_400_000;
  w.rpc.state.missingAtas.add(ownerAta);
  const next = await addProduct(w, cookie, c.id, { title: 'Tomorrow set' });
  assert.equal(next.res.status, 201, JSON.stringify(next.body));
  assert.equal(next.body.ata.status, 'confirmed');
  const day2 = kstDay(w.clock.t);
  const count2 = (k) => Number(w.db.sqlite.prepare('SELECT n FROM usage WHERE day = ? AND k = ?').get(day2, k)?.n ?? 0);
  assert.equal(count2(`studio-ata:${w.buyer.address}`), 1);
  assert.equal(count2('studio-ata:all'), 1);
});

// ---- Task F3: settlement export (CSV receipt) ----------------------------------------------------------------------

const CSV_HEAD = 'paid_at_utc,paid_at_kst,order_id,character,product_id,product_title,amount_tusdc,role,share_bps,payout_tusdc,recipient_wallet,tx_signature,explorer_url';
const blockAt = (seconds) => (tx) => ({ ...tx, blockTime: BigInt(seconds) }); // the fake chain's block time for the next sale

/** RFC 4180 reader for the tests: quoted fields may hold , " CR LF; "" is one quote. → rows of fields. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(field); rows.push(row); row = []; field = ''; i += 1;
    } else field += ch;
  }
  assert.equal(quoted, false, 'a quoted field is left open');
  assert.equal(row.length + field.length, 0, 'the last line ends with CRLF');
  return rows;
}

/** GET the CSV → {res, bytes, text (BOM kept), rows (parsed, BOM dropped)}. */
async function payoutsCsv(w, cookie, query = '') {
  const res = await call(w, 'GET', `/api/studio/payouts.csv${query}`, undefined, { cookie, headers: { accept: 'text/csv' } });
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  return { res, bytes, text, rows: res.status === 200 ? parseCsv(text.replace(/^\uFEFF/, '')) : null };
}

test('F3 payouts CSV: each wallet gets only the payout rows it received itself (6-decimal amounts, signature, Explorer, BOM, CRLF) — never a co-creator\'s, another creator\'s or the platform\'s row', async () => {
  const w = await studioWorld();
  const ownerCookie = await login(w, w.buyer);
  const { body: c } = await register(w, ownerCookie);
  const coSigner = await generateKeyPairSigner();
  const { body: p } = await addProduct(w, ownerCookie, c.id, {
    coCreator: JSON.stringify({ name: 'Mira', wallet: coSigner.address, bps: 2500 }), price: '4', title_ko: '별빛 병 세트', title_ja: '星の瓶セット',
  });
  assert.equal(p.id.startsWith('pr_'), true, JSON.stringify(p));

  w.rpc.state.tamper = blockAt(1796600000); // 2026-12-06 23:33:20 UTC = 12-07 08:33:20 KST
  const sale = await buy(w, w.other, p.id);
  assert.equal(sale.result.status, 'paid');
  w.rpc.state.tamper = blockAt(1796610000);
  const solumiSale = await buy(w, w.other, 'solumi_wallpaper'); // Solumi belongs to the seed's original creator
  assert.equal(solumiSale.result.status, 'paid');
  // an order that failed after payout rows were written must not appear
  w.db.sqlite.prepare(`INSERT INTO orders (id, wallet, product_id, amount_units, status, signature, created_at, updated_at)
    VALUES ('ord_failed9', ?, ?, 4000000, 'failed', 'sigFailed9', ?, ?)`).run(w.other.address, p.id, T0, T0);
  w.db.sqlite.prepare("INSERT INTO payouts (order_id, creator_id, role, wallet, ata, amount_units) VALUES ('ord_failed9', 'x_owner', 'owner', ?, 'y', 2800000)").run(w.buyer.address);
  // nor a 'paid' order the server never verified (no receipt)
  w.db.sqlite.prepare(`INSERT INTO orders (id, wallet, product_id, amount_units, status, signature, created_at, updated_at)
    VALUES ('ord_unverified9', ?, ?, 4000000, 'paid', 'sigUnverified9', ?, ?)`).run(w.other.address, p.id, T0, T0);
  w.db.sqlite.prepare("INSERT INTO payouts (order_id, creator_id, role, wallet, ata, amount_units) VALUES ('ord_unverified9', 'x_owner', 'owner', ?, 'y', 2800000)").run(w.buyer.address);

  const sig = sale.result.signature;
  const orderId = sale.created.order.id;
  const explorer = `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
  const at = ['2026-12-06T23:33:20Z', '2026-12-07T08:33:20+09:00'];

  const en = await payoutsCsv(w, ownerCookie, '?lang=en');
  assert.equal(en.res.status, 200);
  assert.equal(en.res.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(en.res.headers.get('content-disposition'), 'attachment; filename="solive-payouts-20261207.csv"'); // KST day of the download
  assert.equal(en.res.headers.get('cache-control'), 'no-store');
  assert.equal(en.res.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual([...en.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM, so Excel reads Korean and Japanese');
  assert.ok(en.text.endsWith('\r\n'));
  assert.equal(en.text.slice(1).split('\r\n')[0], CSV_HEAD);
  assert.deepEqual(CSV_COLUMNS.join(','), CSV_HEAD);
  assert.deepEqual(en.rows.slice(1), [
    [...at, orderId, 'Lumen', p.id, 'Starlight Jar Set', '4.000000', 'owner', '7000', '2.800000', w.buyer.address, sig, explorer],
  ], 'the owner\'s own row only: amount_tusdc (whole order) + share_bps show its cut');
  assert.ok(!en.text.includes(coSigner.address), 'the co-creator’s wallet and amount are not in the owner’s file');
  assert.ok(!en.text.includes(w.platform.address), 'nor the platform’s');
  assert.ok(!en.text.includes('1.000000') && !en.text.includes('0.200000'), 'nor their amounts');
  assert.deepEqual(en.rows.slice(1).map((r) => r[10]), [w.buyer.address], 'every row is paid to the signed-in wallet');
  assert.ok(!en.text.includes(solumiSale.result.signature), 'another creator’s sale is not in it');
  assert.ok(!en.text.includes(w.other.address), 'the buyer is not in it');
  assert.ok(!en.text.includes('ord_failed9') && !en.text.includes('ord_unverified9'), 'only paid + verified orders');

  // titles and names follow ?lang=, else Korean; a missing language falls back to Korean
  const ko = await payoutsCsv(w, ownerCookie);
  assert.deepEqual(ko.rows.slice(1).map((r) => [r[3], r[5]]), [['루멘', '별빛 병 세트']]);
  const ja = await payoutsCsv(w, ownerCookie, '?lang=ja');
  assert.deepEqual(ja.rows.slice(1).map((r) => [r[3], r[5]]), [['루멘', '星の瓶セット']]);
  const odd = await payoutsCsv(w, ownerCookie, '?lang=fr');
  assert.deepEqual(odd.rows.slice(1).map((r) => r[5]), ['별빛 병 세트']);

  // Solumi's original creator (owner of the character): its own 'original' row — not the voice creator's, not the platform's, not Lumen's
  const solumi = await payoutsCsv(w, await login(w, w.original));
  const ssig = solumiSale.result.signature;
  assert.deepEqual(solumi.rows.slice(1).map((r) => [r[3], r[4], r[6], r[7], r[8], r[9], r[10], r[11]]), [
    ['솔루미', 'solumi_wallpaper', '3.000000', 'original', '7000', '2.100000', w.original.address, ssig],
  ]);
  assert.ok(!solumi.text.includes(w.voice) && !solumi.text.includes(w.platform.address));
  assert.ok(!solumi.text.includes(sig));

  // the platform wallet is not a creator: its 500 bps rows are in no one's file, its own included
  const platform = await payoutsCsv(w, await login(w, w.platform));
  assert.equal(platform.res.status, 200);
  assert.equal(platform.text, `\uFEFF${CSV_HEAD}\r\n`);

  // the co-creator owns no character: only the rows paid to its own wallet
  const co = await payoutsCsv(w, await login(w, coSigner));
  assert.deepEqual(co.rows.slice(1).map((r) => [r[2], r[7], r[8], r[9], r[10]]), [[orderId, 'co', '2500', '1.000000', coSigner.address]]);
  assert.ok(!co.text.includes(w.buyer.address) && !co.text.includes(w.platform.address), 'not the owner’s or the platform’s row of that order');

  // the buyer created and was paid nothing: the header line only
  const none = await payoutsCsv(w, await login(w, w.other));
  assert.equal(none.res.status, 200);
  assert.equal(none.text, `\uFEFF${CSV_HEAD}\r\n`);

  // signed out → 401 JSON, no file
  const out = await payoutsCsv(w, undefined);
  assert.equal(out.res.status, 401);
  assert.match(out.res.headers.get('content-type'), /application\/json/);
});

test('F3 payouts CSV: RFC 4180 quoting, and a cell starting with = + - @ gets a leading \' so a spreadsheet shows it as text', async () => {
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField(''), '');
  assert.equal(csvField(null), '');
  assert.equal(csvField(7000), '7000');
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('two\r\nlines'), '"two\r\nlines"');
  assert.equal(csvField('=1+1'), "'=1+1");
  assert.equal(csvField('+82'), "'+82");
  assert.equal(csvField('-5'), "'-5");
  assert.equal(csvField('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvField('\t=1'), "'\t=1");
  assert.equal(csvField('=HYPERLINK("http://x",1)'), '"\'=HYPERLINK(""http://x"",1)"');
  assert.equal(csvField('a=b'), 'a=b', 'only the first character matters');
  assert.equal(units6(4_000_000), '4.000000');
  assert.equal(units6(1), '0.000001');
  assert.equal(units6(0), '0.000000');
  assert.equal(units6(123_456_789), '123.456789');

  // end to end: a creator types a formula into its character's name and the product title
  const w = await studioWorld();
  const cookie = await login(w, w.buyer);
  const { body: c } = await register(w, cookie, { name_ko: '=cmd|\' /C calc\'!A0', name_en: '' });
  const { body: p } = await addProduct(w, cookie, c.id, { title: '@SUM(1,2) "deluxe"', lang: 'ko', price: '2' });
  w.rpc.state.tamper = blockAt(1796600000);
  const { result } = await buy(w, w.other, p.id);
  assert.equal(result.status, 'paid');
  const { text, rows } = await payoutsCsv(w, cookie);
  assert.equal(rows.length, 2, 'header + the owner\'s own row');
  for (const r of rows.slice(1)) {
    assert.equal(r.length, 13);
    assert.equal(r[3], "'=cmd|' /C calc'!A0");
    assert.equal(r[5], '\'@SUM(1,2) "deluxe"');
  }
  assert.ok(text.includes('"\'@SUM(1,2) ""deluxe"""'), 'the title cell is quoted, its quotes doubled');
  for (const line of text.replace(/^\uFEFF/, '').split('\r\n').filter(Boolean)) {
    for (const cell of parseCsv(`${line}\r\n`)[0]) assert.ok(!/^[=+\-@\t\r]/.test(cell), `cell starts like a formula: ${cell}`);
  }
});

test('F3 payouts CSV: ?from=&to= are KST days, both ends included; a bad date or from after to → 400', async () => {
  const w = await studioWorld();
  const cookie = await login(w, w.buyer);
  const { body: c } = await register(w, cookie);
  const { body: p1 } = await addProduct(w, cookie, c.id, { price: '2' });
  const { body: p2 } = await addProduct(w, cookie, c.id, { title: 'Second set', price: '3' });
  w.rpc.state.tamper = blockAt(1796600000); // UTC 12-06 23:33:20 = KST 12-07 08:33:20
  const a = (await buy(w, w.other, p1.id)).result.signature;
  w.rpc.state.tamper = blockAt(1796700000); // UTC 12-08 03:20:00 = KST 12-08 12:20:00
  const b = (await buy(w, w.other, p2.id)).result.signature;

  const sigs = async (q) => {
    const { res, rows } = await payoutsCsv(w, cookie, q);
    assert.equal(res.status, 200, q);
    return [...new Set(rows.slice(1).map((r) => r[11]))];
  };
  assert.deepEqual(await sigs(''), [a, b], 'oldest first');
  assert.deepEqual(await sigs('?from=2026-12-07&to=2026-12-07'), [a]);
  assert.deepEqual(await sigs('?from=2026-12-06&to=2026-12-06'), [], 'its UTC date is 12-06, its KST date is 12-07');
  assert.deepEqual(await sigs('?from=2026-12-08'), [b]);
  assert.deepEqual(await sigs('?to=2026-12-07'), [a]);
  assert.deepEqual(await sigs('?from=2026-12-07&to=2026-12-08'), [a, b]);
  assert.deepEqual(await sigs('?from=&to='), [a, b], 'empty = not given');

  for (const q of ['?from=2026-13-01', '?from=2026-02-30', '?to=2026-1-01', '?from=yesterday', '?to=0000-01-01', '?from=2026-12-07T00:00']) {
    const { res } = await payoutsCsv(w, cookie, q);
    assert.equal(res.status, 400, q);
    assert.equal((await call(w, 'GET', `/api/studio/payouts.csv${q}`, undefined, { cookie }).then((r) => r.json())).code, 'bad_date', q);
  }
  const back = await call(w, 'GET', '/api/studio/payouts.csv?from=2026-12-08&to=2026-12-07', undefined, { cookie });
  assert.equal(back.status, 400);
  assert.equal((await back.json()).code, 'bad_range');
});

test('F3 Studio page: one export link (lang carried), one line saying the signatures and Explorer links are inside, in ko · en · ja', () => {
  assert.equal(payoutsCsvUrl('ko'), '/api/studio/payouts.csv?lang=ko');
  assert.equal(payoutsCsvUrl('ja'), '/api/studio/payouts.csv?lang=ja');
  assert.equal(payoutsCsvUrl('xx'), '/api/studio/payouts.csv?lang=en');
  assert.equal(STUDIO_STR.ko['export.note'], '거래 서명과 Explorer 링크가 함께 들어 있어요');
  for (const lang of ['ko', 'en', 'ja']) {
    assert.match(STUDIO_STR[lang]['export.link'], /CSV/, lang);
    assert.match(STUDIO_STR[lang]['export.note'], /Explorer/, lang);
  }
  const src = readFileSync(new URL('../src/web/pages/studio.js', import.meta.url), 'utf8');
  assert.equal(src.match(/payoutsCsvUrl\(lang\)/g)?.length, 1, 'one link builder on the page');
  assert.equal(src.match(/exportLine\(/g)?.length, 3, 'defined once, drawn under the sales and on the empty note');
  const routes = readFileSync(new URL('../src/worker/index.js', import.meta.url), 'utf8');
  assert.match(routes, /\['GET', '\/api\/studio\/payouts\\\\\.csv', payoutsCsvRoute\]/, 'the dot is escaped: the path is a regex');
});

test('F3 payouts CSV route: the dot is literal — /api/studio/payoutsXcsv is not the CSV', async () => {
  const w = await studioWorld();
  const cookie = await login(w, w.buyer);
  for (const path of ['/api/studio/payoutsXcsv', '/api/studio/payouts-csv', '/api/studio/payouts.csvx']) {
    const res = await call(w, 'GET', path, undefined, { cookie });
    assert.equal(res.status, 404, path);
    assert.match(res.headers.get('content-type'), /application\/json/, path);
  }
  const ok = await call(w, 'GET', '/api/studio/payouts.csv', undefined, { cookie });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'text/csv; charset=utf-8');
  const slash = await call(w, 'GET', '/api/studio/payouts.csv/', undefined, { cookie });
  assert.equal(slash.status, 200, 'a trailing slash still works, as for every route');
});
