// Task F3: public on-chain numbers — GET /api/stats (no sign-in) and the landing band built from it.
//   {cluster:'devnet', paidOrders, volumeUnits, creatorPayoutUnits, creators, products, latest:[{signature, explorer, paidAt}]}
// Counted like Creator Studio: orders with status 'paid' that have a payment_receipts row. No wallets, order ids or
// buyers in the answer. Cache-Control public, max-age=60, plus a short per-isolate cache in the Worker.
// No network: fake rpc / clock from test/helpers/worker-env.mjs, D1 = makeD1 (node:sqlite).
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSigner } from '@solana/kit';
import { T0, ataOf, buy, call, setupWorld } from './helpers/worker-env.mjs';
import { STATS_TTL_MS } from '../src/worker/stats.js';
import { STRINGS as LANDING_STRINGS, statsBand } from '../src/web/pages/landing.js';

const activeProducts = (w) => Number(w.db.sqlite.prepare('SELECT COUNT(*) AS n FROM products WHERE active = 1').get().n);
const blockAt = (seconds) => (tx) => ({ ...tx, blockTime: BigInt(seconds) });

async function stats(w) {
  const res = await call(w, 'GET', '/api/stats');
  const text = await res.text();
  return { res, text, body: JSON.parse(text) };
}

test('F3 stats: nothing sold yet → zeros (no samples), devnet, public cache headers, no sign-in needed', async () => {
  const w = await setupWorld();
  const { res, body } = await stats(w);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/json/);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=60');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(body, {
    cluster: 'devnet', paidOrders: 0, volumeUnits: 0, creatorPayoutUnits: 0, creators: 0, products: activeProducts(w), latest: [],
  });
  assert.ok(body.products >= 9, 'the seed’s goods are on sale');
  assert.equal((await call(w, 'HEAD', '/api/stats')).status, 200);
  assert.equal((await call(w, 'POST', '/api/stats', {})).status, 405);
});

test('F3 stats: only paid + verified orders count; creator payouts leave the platform share out; wallets, order ids and buyers never leave the Worker', async () => {
  const w = await setupWorld();
  w.rpc.state.tamper = blockAt(1796600000);
  const a = await buy(w, w.buyer, 'solumi_wallpaper'); // 3 → 2.10 original · 0.75 voice · 0.15 platform
  w.rpc.state.tamper = blockAt(1796600100);
  const b = await buy(w, w.other, 'solumi_collection'); // 5 → 3.50 · 1.25 · 0.25
  assert.deepEqual([a.result.status, b.result.status], ['paid', 'paid']);
  // a failed order with payout rows and an expired one: not counted
  const ins = w.db.sqlite.prepare(`INSERT INTO orders (id, wallet, product_id, amount_units, status, signature, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  ins.run('ord_failed1', w.other.address, 'solumi_winter_voice', 10_000_000, 'failed', 'sigFailed1', T0, T0);
  ins.run('ord_expired1', w.other.address, 'solumi_winter_voice', 10_000_000, 'expired', null, T0, T0);
  w.db.sqlite.prepare("INSERT INTO payouts (order_id, creator_id, role, wallet, ata, amount_units) VALUES ('ord_failed1', 'cr_original', 'original', ?, 'y', 7000000)").run(w.original.address);
  // a paid order without a receipt (never verified) is not counted either
  ins.run('ord_unverified', w.other.address, 'solumi_sticker_pack', 2_000_000, 'paid', 'sigUnverified', T0, T0);

  const { res, text, body } = await stats(w);
  assert.equal(res.status, 200);
  assert.equal(body.cluster, 'devnet');
  assert.equal(body.paidOrders, 2);
  assert.equal(body.volumeUnits, 8_000_000);
  assert.equal(body.creatorPayoutUnits, 2_100_000 + 750_000 + 3_500_000 + 1_250_000, 'platform 0.15 + 0.25 left out');
  assert.equal(body.creators, 2, 'original + voice: distinct wallets paid, platform left out');
  assert.equal(body.products, activeProducts(w));
  assert.deepEqual(body.latest, [
    { signature: b.result.signature, explorer: `https://explorer.solana.com/tx/${b.result.signature}?cluster=devnet`, paidAt: 1796600100 * 1000 },
    { signature: a.result.signature, explorer: `https://explorer.solana.com/tx/${a.result.signature}?cluster=devnet`, paidAt: 1796600000 * 1000 },
  ]);
  for (const secret of [w.buyer.address, w.other.address, w.original.address, w.voice, w.platform.address, a.created.order.id, b.created.order.id, 'ord_']) {
    assert.ok(!text.includes(secret), `the public answer carries ${secret}`);
  }
  assert.deepEqual(Object.keys(body).sort(), ['cluster', 'creatorPayoutUnits', 'creators', 'latest', 'paidOrders', 'products', 'volumeUnits']);
});

test('F3 stats: a registered character\'s payees count as creators; one wallet paid twice is one creator; latest stops at 3, newest first', async () => {
  const w = await setupWorld();
  // a wizard-style product: owner = buyer (9500) + platform, its split rows written straight into D1
  w.db.sqlite.exec(`INSERT INTO characters (id, slug, owner_wallet, name_en, renderer, image_key, listed, created_at)
    VALUES ('ch_00000000000000aa', 'lumen-aa', '${w.buyer.address}', 'Lumen', 'static', '/api/character-image/ch_00000000000000aa', 0, ${T0})`);
  w.db.sqlite.exec(`INSERT INTO products (id, character_id, kind, title_en, price_units, preview_url, files_json, active, created_at)
    VALUES ('pr_00000000000000aa', 'ch_00000000000000aa', 'image_set', 'Jar', 2000000, '/x.png', '["01.png"]', 1, ${T0})`);
  w.db.sqlite.exec(`INSERT INTO creators (id, name, wallet, role) VALUES ('pr_00000000000000aa_owner', '', '${w.buyer.address}', 'owner')`);
  w.db.sqlite.exec(`INSERT INTO revenue_splits (product_id, creator_id, role, bps) VALUES
    ('pr_00000000000000aa', 'pr_00000000000000aa_owner', 'owner', 9500), ('pr_00000000000000aa', 'cr_platform', 'platform', 500)`);

  const sigs = [];
  const third = await generateKeyPairSigner();
  w.rpc.state.balances.set(await ataOf(third.address, w.mint), 100_000_000n);
  const plan = [[w.other, 'solumi_wallpaper'], [w.other, 'pr_00000000000000aa'], [third, 'solumi_wallpaper'], [third, 'solumi_sticker_pack']];
  for (const [i, [who, product]] of plan.entries()) {
    w.rpc.state.tamper = blockAt(1796600000 + i * 60);
    const r = await buy(w, who, product);
    assert.equal(r.result.status, 'paid', `${product}: ${JSON.stringify(r.result)}`);
    sigs.push(r.result.signature);
  }
  const { body } = await stats(w);
  assert.equal(body.paidOrders, 4);
  assert.equal(body.volumeUnits, 3_000_000 + 2_000_000 + 3_000_000 + 2_000_000);
  // platform: 0.15 + 0.10 + 0.15 + 0.10
  assert.equal(body.creatorPayoutUnits, body.volumeUnits - 500_000);
  assert.equal(body.creators, 3, 'original, voice, and the registered character’s owner');
  assert.deepEqual(body.latest.map((x) => x.signature), [sigs[3], sigs[2], sigs[1]]);
  assert.equal(body.products, activeProducts(w));
  // a paused product is not counted
  w.db.sqlite.exec("UPDATE products SET active = 0 WHERE id = 'pr_00000000000000aa'");
  w.clock.t += STATS_TTL_MS + 1;
  assert.equal((await stats(w)).body.products, activeProducts(w));
});

test('F3 stats: the Worker keeps the answer a few seconds (one D1 read for a burst of visitors), then reads again', async () => {
  const w = await setupWorld();
  let reads = 0;
  const prepare = w.db.prepare.bind(w.db);
  w.env.DB = { ...w.db, prepare: (sql) => { if (/payment_receipts/.test(sql)) reads += 1; return prepare(sql); }, batch: (s) => w.db.batch(s) };
  const first = (await stats(w)).body;
  const readsOnce = reads;
  assert.ok(readsOnce > 0);
  assert.equal(first.paidOrders, 0);

  w.rpc.state.tamper = blockAt(1796600000);
  const { result } = await buy(w, w.buyer, 'solumi_wallpaper');
  assert.equal(result.status, 'paid');
  const readsAfterBuy = reads;
  w.clock.t += STATS_TTL_MS - 1;
  assert.equal((await stats(w)).body.paidOrders, 0, 'still the kept answer');
  assert.equal(reads, readsAfterBuy, 'no new D1 read inside the window');
  w.clock.t += 2;
  assert.equal((await stats(w)).body.paidOrders, 1, 'read again after the window');
  assert.ok(STATS_TTL_MS > 0 && STATS_TTL_MS <= 60_000, 'never longer than the browser’s max-age');

  // another D1 binding (another world) never sees this one's numbers
  const w2 = await setupWorld();
  w2.clock.t = w.clock.t;
  assert.equal((await stats(w2)).body.paidOrders, 0);
});

test('F3 landing band: real numbers or nothing — bad answers hide it, the Explorer link is rebuilt from the signature', () => {
  const sig = '5EFUBUsQfk8iff1xyh8FzUdaKi5Z98z4UypscPnWcJQDb2oqEAZ7X3ofR6C5oNZTpNoBTKiAuUetLKgFYoSHBWyR';
  const good = { cluster: 'devnet', paidOrders: 7, volumeUnits: 31_000_000, creatorPayoutUnits: 29_450_000, creators: 3, products: 9,
    latest: [{ signature: sig, explorer: 'https://evil.example/x', paidAt: 1 }] };
  assert.deepEqual(statsBand(good), { paid: 7, payoutUnits: 29_450_000, latest: `https://explorer.solana.com/tx/${sig}?cluster=devnet` });
  assert.deepEqual(statsBand({ ...good, latest: [] }), { paid: 7, payoutUnits: 29_450_000, latest: null });
  assert.deepEqual(statsBand({ ...good, paidOrders: 0, creatorPayoutUnits: 0, latest: [] }), { paid: 0, payoutUnits: 0, latest: null }, 'zero is a real number');
  assert.equal(statsBand({ ...good, latest: [{ signature: 'not base58 0OIl' }] }).latest, null);
  for (const bad of [null, undefined, 'x', [], {}, { ...good, cluster: 'mainnet-beta' }, { ...good, paidOrders: -1 }, { ...good, paidOrders: 1.5 },
    { ...good, creatorPayoutUnits: '29' }, { ...good, creatorPayoutUnits: Number.MAX_SAFE_INTEGER + 2 }, { ...good, latest: 'x' }]) {
    assert.equal(statsBand(bad), null, JSON.stringify(bad));
  }
  for (const lang of ['ko', 'en', 'ja']) {
    const s = LANDING_STRINGS[lang];
    assert.match(s['stats.lead'], /devnet/, lang);
    assert.match(s['stats.paid'], /\{n\}/, lang);
    assert.match(s['stats.payout'], /\{amount\}/, lang);
    assert.match(s['stats.payout'], /tUSDC/, lang);
    assert.ok(s['stats.latest'] && s['stats.latest.label'], lang);
  }
});
