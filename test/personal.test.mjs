// Task F1 — the made-to-order name voice (src/worker/personal.js + orders.js · collection.js, the room's checkout card,
// My Collection). No network: a fake ElevenLabs answers the voice, the fake rpc lands the payment.
//   rule      the name: letters (Hangul · Latin · kana · kanji) and one space, 1–12 characters, a small block list;
//             the server's rule and the room's copy (checkout.js nameProblem) say the same for every input here
//   message   9 fixed messages (occasion × language), only the name goes in; the buyer's words never reach the voice
//   order     personal is required for this product and refused for any other; an unsigned open order takes the new
//             name; it can be bought again; names of orders never paid are not kept
//   making    paid → voice in the background → KV files/solumi_name_voice/<orderId>.mp3 → ready; a failure is tried
//             again from My Collection 20 s after it failed (not from ?watch=1, which the room uses too), a cut-off
//             attempt from either; at most 3 (a cut-off last one ends as failed); one at a time
//   cap       R47: NAME_VOICE_PER_DAY paid ones per KST day, a new order past it → 429 before paying
//   R48       F1 review r1 minors: m1 retry gap + room ?watch=1 · m2 · m3 abandoned names · m6 · m7 · m8 · m9
//   getting   one collection item per order; the file only for the wallet of that paid order, with the file headers
//   logs      never the name
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createApp } from '../src/worker/index.js';
import {
  ABANDONED_MS, MAX_ATTEMPTS, MESSAGES, NAME_MAX, NAME_VOICE_PER_DAY, OCCASIONS, PERSONAL_LANGS, PERSONAL_PRODUCT_ID,
  RETRY_GAP_MS, STALE_MS, checkName, claimAttempt, makingView, messageText, nameVoicePerDay,
} from '../src/worker/personal.js';
import { FILE_CSP } from '../src/worker/collection.js';
import { TTS_MODELS } from '../src/worker/voice.js';
import * as client from '../src/web/room/checkout.js';
import { PERSONAL_PRODUCTS, normalizeCharacter, renderProductCard } from '../src/web/room/cards.js';
import { failedNote, readPersonal, remakeWaitMs, watchNext } from '../src/web/pages/collection.js';
import { ApiError } from '../src/web/api.js';
import { STRINGS as SHARED } from '../src/shared/i18n.js';
import { T0, call, login, setupWorld, signAsBuyer } from './helpers/worker-env.mjs';

const PID = PERSONAL_PRODUCT_ID;
const MP3 = 'ID3-fake-name-voice';
const KEY = 'test-eleven-key';
const VOICE = 'voice-test-solumi';

// ---- world with a fake ElevenLabs ----------------------------------------------------------------------------------

/** ElevenLabs stand-in: mode 'ok' answers every TTS call, 'fail' answers 500, a function decides per call. */
function fakeEleven() {
  const e = {
    mode: 'ok',
    calls: [],
    async fetch(url, init) {
      const u = String(url);
      if (!u.includes('/v1/text-to-speech/')) throw new Error(`unexpected upstream ${u}`);
      const body = JSON.parse(init.body);
      e.calls.push({ url: u, body, key: init.headers['xi-api-key'] });
      const mode = typeof e.mode === 'function' ? e.mode(body, e.calls.length) : e.mode;
      if (mode === 'fail') return new Response(JSON.stringify({ detail: { message: 'busy' } }), { status: 500 });
      return new Response(JSON.stringify({ audio_base64: Buffer.from(MP3).toString('base64'), alignment: null }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    },
  };
  return e;
}

async function world() {
  const w = await setupWorld();
  const eleven = fakeEleven();
  w.eleven = eleven;
  w.app = createApp({
    rpc: () => w.rpc, platformSigner: async () => w.platform, now: () => w.clock.t, sleep: async () => {},
    submitTimeoutMs: 40, pollMs: 1, fetch: eleven.fetch,
  });
  Object.assign(w.env, { ELEVENLABS_API_KEY: KEY, ELEVENLABS_VOICE_ID: VOICE });
  w.puts = [];
  w.files.put = async (key, value, opts) => {
    w.puts.push({ key, opts });
    w.files.map.set(key, { body: new Uint8Array(value), contentType: opts?.metadata?.contentType });
  };
  return w;
}

const ask = (w, personal, cookie, productId = PID) => call(w, 'POST', '/api/orders', { productId, ...(personal === undefined ? {} : { personal }) }, { cookie });
const row = (w, orderId) => w.db.sqlite.prepare('SELECT * FROM personal_orders WHERE order_id = ?').get(orderId);

/** create (with personal) → the buyer signs → submit. */
async function buyNamed(w, signer, personal, { cookie } = {}) {
  cookie ??= await login(w, signer);
  const r = await ask(w, personal, cookie);
  const created = await r.json();
  assert.equal(r.status, 201, JSON.stringify(created));
  const submit = await call(w, 'POST', `/api/orders/${created.order.id}/submit`, { txB64: await signAsBuyer(created.txB64, signer) }, { cookie });
  return { cookie, orderId: created.order.id, created, result: await submit.json() };
}

const MINJI = { name: '민지', occasion: 'birthday', lang: 'ko' };

// ---- the name rule ---------------------------------------------------------------------------------------------------

const NAMES = [
  ['민지', null], ['Alex', null], ['ゆい', null], ['山田太郎', null], ['김 민지', null], ['Jean Luc', null], ['José', null],
  ['Zoë', null], ['ユーリ', null], ['  민지  ', null], ['Ａｌｅｘ', null], ['ﾕｲ', null], ['Cassandra', null], ['Yoshitaka', null],
  ['abcdefghijkl', null], ['가나다라마바사아자차카타', null],
  ['', 'empty'], ['   ', 'empty'], [null, 'empty'], [42, 'empty'],
  ['abcdefghijklm', 'too_long'], ['가나다라마바사아자차카타파', 'too_long'], ['x'.repeat(201), 'too_long'],
  ['민지1', 'chars'], ['Alex!', 'chars'], ['민지🎂', 'chars'], ['http://x.io', 'chars'], ['a.b', 'chars'], ['ㅋㅋ', 'chars'],
  ['민지\n', 'chars'], ['민​지', 'chars'], ['민지‮', 'chars'], ['<b>', 'chars'], ['{name}', 'chars'], ['민-지', 'chars'],
  ['Алекс', 'chars'], ['ﾟ', 'chars'],
  ['김 민 지', 'spaces'], ['a  b', 'spaces'],
  ['fuck', 'blocked'], ['Fuck You', 'blocked'], ['씨발', 'blocked'], ['개새끼', 'blocked'], ['しね', 'blocked'], ['死ね', 'blocked'],
  ['ass', 'blocked'], ['kys', 'blocked'], ['shit head', 'blocked'],
  // R48 m6: click letters and IPA look like symbols; m7: two-kana words only as the whole name / word, a few English ones
  ['Alexǃǃ', 'chars'], ['ǀǀǀ', 'chars'], ['Aǁex', 'chars'], ['ʃa', 'chars'], ['ɐlex', 'chars'],
  ['よしね', null], ['ヨシネ', null], ['しね しね', 'blocked'], ['シネ', 'blocked'], ['くそ', 'blocked'],
  ['Kill You', 'blocked'], ['stupid idiot', 'blocked'], ['nazi', 'blocked'], ['Hitler', 'blocked'], ['Killian', null],
];

test('name rule: letters and one space between, 1–12 characters, a small block list — what the server says', () => {
  assert.equal(NAME_MAX, 12);
  for (const [raw, want] of NAMES) {
    const out = checkName(raw);
    assert.equal(out.reason ?? null, want, `${JSON.stringify(raw)} → ${JSON.stringify(out)}`);
    if (!want) assert.equal(out.name, raw.normalize('NFKC').trim());
  }
  assert.deepEqual(checkName('Ａｌｅｘ'), { name: 'Alex' }, 'full-width letters become plain ones (NFKC)');
});

test('name rule: the room checks the same way (checkout.js nameProblem / cleanName = the server\'s checkName)', () => {
  assert.equal(client.NAME_MAX, NAME_MAX);
  assert.deepEqual([...client.OCCASIONS], [...OCCASIONS]);
  assert.deepEqual([...client.PERSONAL_LANGS], [...PERSONAL_LANGS]);
  const extra = ['ア', 'ー', 'Mary Ann', 'Ōno', 'ß', 'ǅ', 'Ⅻ', '①', 'ｶﾞ', '가́', '漢字かな', '민지 ', ' a b ', 'A\tB', 'Nigger', 'ashley'];
  for (const raw of [...NAMES.map(([r]) => r), ...extra]) {
    const server = checkName(raw);
    assert.equal(client.nameProblem(raw), server.reason ?? null, JSON.stringify(raw));
    if (!server.reason) assert.equal(client.cleanName(raw), server.name, JSON.stringify(raw));
  }
});

// ---- the message -------------------------------------------------------------------------------------------------------

test('message: 9 fixed messages (3 occasions × ko/en/ja), 2–3 sentences, the name the only thing put in', () => {
  assert.deepEqual(Object.keys(MESSAGES), ['birthday', 'cheer', 'goodnight']);
  for (const occ of OCCASIONS) {
    assert.deepEqual(Object.keys(MESSAGES[occ]), ['ko', 'en', 'ja']);
    for (const lang of PERSONAL_LANGS) {
      const t = MESSAGES[occ][lang];
      assert.ok(t.includes('{name}'), `${occ}.${lang} has the name`);
      const sentences = t.split(/(?<=[.!?。！？])\s*/).filter((x) => x.trim());
      assert.ok(sentences.length >= 2 && sentences.length <= 3, `${occ}.${lang}: ${sentences.length} sentences`);
      const text = messageText('민지', occ, lang);
      assert.ok(!text.includes('{') && text.includes('민지'));
      assert.ok([...text].length <= 160, `${occ}.${lang} stays short (${[...text].length})`);
    }
  }
  assert.equal(messageText('민지', 'birthday', 'ko').startsWith('민지 님, 생일 축하해요!'), true);
  assert.equal(messageText('Alex', 'goodnight', 'en').endsWith('Good night, Alex.'), true);
  assert.ok(messageText('Alex', 'birthday', 'en').endsWith('I hope the year ahead sparkles all the way through.'), 'R48 m9');
  assert.throws(() => messageText('민지', 'other', 'ko'));
});

// ---- ordering ------------------------------------------------------------------------------------------------------------

test('POST /api/orders: personal is required for the name voice, checked, and refused for any other product', async () => {
  const w = await world();
  const cookie = await login(w, w.buyer);
  const codeOf = async (r) => ({ status: r.status, ...(await r.json()) });

  let r = await codeOf(await ask(w, undefined, cookie));
  assert.deepEqual([r.status, r.code], [400, 'personal_required']);
  r = await codeOf(await ask(w, 'Minji', cookie));
  assert.deepEqual([r.status, r.code], [400, 'personal_required']);
  for (const [name, reason] of [['민지1', 'chars'], ['', 'empty'], ['a'.repeat(13), 'too_long'], ['김 민 지', 'spaces'], ['fuck', 'blocked'], ['민지🎂', 'chars']]) {
    r = await codeOf(await ask(w, { ...MINJI, name }, cookie));
    assert.deepEqual([r.status, r.code, r.reason], [400, 'name_invalid', reason], name);
  }
  r = await codeOf(await ask(w, { ...MINJI, occasion: 'party' }, cookie));
  assert.deepEqual([r.status, r.code, r.field], [400, 'personal_invalid', 'occasion']);
  r = await codeOf(await ask(w, { ...MINJI, lang: 'zh' }, cookie));
  assert.deepEqual([r.status, r.code, r.field], [400, 'personal_invalid', 'lang']);
  r = await codeOf(await ask(w, MINJI, cookie, 'solumi_winter_voice'));
  assert.deepEqual([r.status, r.code], [400, 'personal_not_allowed']);
  assert.equal(w.db.sqlite.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0, 'no order was made by any of them');
  // personal: null on another product is "none"
  assert.equal((await ask(w, null, cookie, 'solumi_winter_voice')).status, 201);
});

test('POST /api/orders: the name is kept as checked (NFKC, trimmed) with the fixed message; the view carries it', async () => {
  const w = await world();
  const cookie = await login(w, w.buyer);
  const r = await ask(w, { name: '  Ａｌｅｘ ', occasion: 'cheer', lang: 'en' }, cookie);
  const body = await r.json();
  assert.equal(r.status, 201);
  assert.deepEqual(body.personal, { name: 'Alex', occasion: 'cheer', lang: 'en' });
  const saved = row(w, body.order.id);
  assert.equal(saved.name, 'Alex');
  assert.equal(saved.text, messageText('Alex', 'cheer', 'en'));
  assert.deepEqual([saved.status, saved.attempts, saved.file_key], ['pending', 0, null]);
  assert.equal(body.amountUnits, 5_000_000);
  assert.deepEqual(body.payouts.map((p) => [p.role, p.units]), [['original', 3_500_000], ['voice', 1_250_000], ['platform', 250_000]]);
  // GET /api/orders/:id says the same
  const again = await (await call(w, 'GET', `/api/orders/${body.order.id}`, undefined, { cookie })).json();
  assert.deepEqual(again.personal, { name: 'Alex', occasion: 'cheer', lang: 'en' });
});

test('an unsigned open order takes the name typed last (409 open_order); a cancelled or expired one keeps no name', async () => {
  const w = await world();
  const cookie = await login(w, w.buyer);
  const first = await (await ask(w, MINJI, cookie)).json();
  const r = await ask(w, { name: '지수', occasion: 'goodnight', lang: 'ja' }, cookie);
  const open = await r.json();
  assert.equal(r.status, 409);
  assert.equal(open.code, 'open_order');
  assert.equal(open.orderId, first.order.id, 'the same order, never a second one');
  assert.deepEqual(open.personal, { name: '지수', occasion: 'goodnight', lang: 'ja' });
  assert.equal(row(w, first.order.id).text, messageText('지수', 'goodnight', 'ja'));

  await call(w, 'POST', `/api/orders/${first.order.id}/cancel`, {}, { cookie });
  assert.equal(row(w, first.order.id), undefined, 'cancelled: its name is gone');

  const second = await (await ask(w, MINJI, cookie)).json();
  w.clock.t += 120_000; // past the 75 s: it expires on the next order
  const third = await ask(w, { ...MINJI, name: 'Alex' }, cookie);
  assert.equal(third.status, 201);
  assert.equal(row(w, second.order.id), undefined, 'expired: its name is gone');
  assert.ok(row(w, (await third.json()).order.id));
});

// ---- making ---------------------------------------------------------------------------------------------------------------

test('paid → the voice is made in the background (fixed message, the room\'s voice and models) → KV → ready', async () => {
  const w = await world();
  const { orderId, result } = await buyNamed(w, w.buyer, MINJI);
  assert.equal(result.status, 'paid');
  assert.equal(w.eleven.calls.length, 1);
  const c = w.eleven.calls[0];
  assert.equal(c.body.text, messageText('민지', 'birthday', 'ko'), 'only the fixed message, with the name in it');
  assert.equal(c.body.language_code, 'ko');
  assert.equal(c.body.model_id, TTS_MODELS[0]);
  assert.ok(c.url.includes(`/v1/text-to-speech/${VOICE}/`), 'Solumi\'s voice');
  assert.equal(c.key, KEY);
  const key = `files/${PID}/${orderId}.mp3`;
  assert.deepEqual(w.puts, [{ key, opts: { metadata: { contentType: 'audio/mpeg' } } }]);
  assert.equal(Buffer.from(w.files.map.get(key).body).toString(), MP3);
  const saved = row(w, orderId);
  assert.deepEqual([saved.status, saved.file_key, saved.attempts], ['ready', key, 1]);
  // separate from the daily voice caps of /api/tts
  assert.equal(w.db.sqlite.prepare("SELECT COUNT(*) AS n FROM usage WHERE k LIKE 'tts%'").get().n, 0);
});

test('a model that fails → the next one, in voice.js order; every model failing → failed (attempt 1 of 3)', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const w = await world();
  w.eleven.mode = (body) => (body.model_id === TTS_MODELS[0] ? 'fail' : 'ok');
  const a = await buyNamed(w, w.buyer, MINJI);
  assert.deepEqual(w.eleven.calls.map((c) => c.body.model_id), TTS_MODELS.slice(0, 2));
  assert.equal(row(w, a.orderId).status, 'ready');

  w.eleven.mode = 'fail';
  w.eleven.calls.length = 0;
  const b = await buyNamed(w, w.buyer, { name: 'Alex', occasion: 'cheer', lang: 'en' });
  assert.equal(b.result.status, 'paid', 'the payment stands whatever the voice does');
  assert.deepEqual(w.eleven.calls.map((c) => c.body.model_id), TTS_MODELS);
  assert.deepEqual([row(w, b.orderId).status, row(w, b.orderId).attempts], ['failed', 1]);
  const lines = errors.mock.calls.map((x) => x.arguments.map(String).join(' '));
  assert.ok(lines.some((l) => l.includes(b.orderId) && l.includes('attempt 1 failed')));
  for (const l of lines) assert.ok(!/Alex|민지/.test(l), `no name in the logs: ${l}`);
});

test('My Collection tries a failed voice again (not ?watch=1, and 20 s after it failed); a cut-off one is picked up by either; 3 attempts at most', async (t) => {
  t.mock.method(console, 'error', () => {});
  const w = await world();
  w.eleven.mode = 'fail';
  const { cookie, orderId } = await buyNamed(w, w.buyer, MINJI);
  const list = async (q = '') => (await (await call(w, 'GET', `/api/collection${q}`, undefined, { cookie })).json()).find((x) => x.orderId === orderId);

  let item = await list('?watch=1');
  assert.deepEqual(item.personal, { name: '민지', occasion: 'birthday', lang: 'ko', status: 'failed', retry: true, retryInMs: RETRY_GAP_MS });
  assert.deepEqual(item.files, []);
  assert.equal(row(w, orderId).attempts, 1, '?watch=1 does not start a failed one again');
  // R48 m1: a plain reload right after the failure (a page mounted again) does not take it yet
  item = await list();
  assert.deepEqual([item.personal.status, row(w, orderId).attempts], ['failed', 1], 'within RETRY_GAP_MS: left alone');
  assert.equal(RETRY_GAP_MS, 20_000);
  w.clock.t += 5_000;
  assert.equal((await list()).personal.retryInMs, RETRY_GAP_MS - 5_000, 'the page is told how long to wait');

  w.clock.t += RETRY_GAP_MS;
  item = await list(); // attempt 2: this reply says "making" (it started), and it fails again in the background
  assert.equal(item.personal.status, 'making');
  assert.deepEqual([row(w, orderId).status, row(w, orderId).attempts], ['failed', 2]);
  item = await list('?watch=1');
  assert.deepEqual([item.personal.status, item.personal.retry], ['failed', true]);

  // attempt 3 is cut off (the Worker stopped): pending, and fresh — nobody takes it over yet
  w.db.sqlite.prepare("UPDATE personal_orders SET status = 'pending', attempts = 3, updated_at = ? WHERE order_id = ?").run(w.clock.t, orderId);
  w.eleven.mode = 'ok';
  item = await list('?watch=1');
  assert.equal(item.personal.status, 'making', 'still within STALE_MS: it may yet finish');
  assert.equal(row(w, orderId).attempts, 3);
  w.clock.t += STALE_MS + 1;
  item = await list();
  assert.equal(row(w, orderId).attempts, 3, 'no fourth attempt, even for a cut-off one');
  // R48 m2: the last attempt cut off is "failed, no try again" (the give-up note), never "making" for good
  assert.deepEqual(item.personal, { name: '민지', occasion: 'birthday', lang: 'ko', status: 'failed', retry: false });
  assert.deepEqual((await list('?watch=1')).personal.status, 'failed');
  w.db.sqlite.prepare("UPDATE personal_orders SET status = 'failed' WHERE order_id = ?").run(orderId);
  item = await list();
  assert.deepEqual([item.personal.status, item.personal.retry], ['failed', false], 'three failed: no "try again"');
  assert.equal(MAX_ATTEMPTS, 3);

  // a second order: cut off after its first attempt → ?watch=1 picks it up once STALE_MS has passed
  const b = await buyNamed(w, w.buyer, { name: 'ゆい', occasion: 'goodnight', lang: 'ja' }, { cookie });
  assert.equal(row(w, b.orderId).status, 'ready');
  w.db.sqlite.prepare("UPDATE personal_orders SET status = 'pending', file_key = NULL, updated_at = ? WHERE order_id = ?").run(w.clock.t, b.orderId);
  const before = w.eleven.calls.length;
  await list('?watch=1');
  assert.equal(w.eleven.calls.length, before, 'still fresh: left alone');
  w.clock.t += STALE_MS + 1;
  const itemB = (await (await call(w, 'GET', '/api/collection?watch=1', undefined, { cookie })).json()).find((x) => x.orderId === b.orderId);
  assert.equal(w.eleven.calls.length, before + 1);
  assert.deepEqual([row(w, b.orderId).status, row(w, b.orderId).attempts], ['ready', 2]);
  assert.equal(itemB.personal.status, 'making', 'this reply was written while it was being made; the next one says ready');
});

test('R48 m1: the room asks with ?watch=1, so switching the language (unmount → mount) never uses up a failed voice\'s attempts', async (t) => {
  t.mock.method(console, 'error', () => {});
  const src = readFileSync(new URL('../src/web/pages/room.js', import.meta.url), 'utf8');
  const owned = src.slice(src.indexOf('async function refreshOwned'), src.indexOf('// ---- talking'));
  assert.match(owned, /api\.get\('\/api\/collection\?watch=1'\)/, 'the room\'s owned lookup');
  assert.doesNotMatch(owned, /api\.get\('\/api\/collection'\)/);

  const w = await world();
  w.eleven.mode = 'fail';
  const { cookie, orderId } = await buyNamed(w, w.buyer, MINJI);
  assert.deepEqual([row(w, orderId).status, row(w, orderId).attempts], ['failed', 1]);
  // ten language switches over a few minutes: each mount of the room asks as the room does
  for (let i = 0; i < 10; i += 1) {
    w.clock.t += 30_000;
    await call(w, 'GET', '/api/collection?watch=1', undefined, { cookie });
  }
  assert.deepEqual([row(w, orderId).status, row(w, orderId).attempts], ['failed', 1], 'the room never starts it again');
  // My Collection mounted again and again within 20 s of a failure: one attempt, not one per mount
  w.clock.t += 1_000;
  await call(w, 'GET', '/api/collection', undefined, { cookie }); // attempt 2 (fails at once in the fake)
  for (let i = 0; i < 5; i += 1) {
    w.clock.t += 2_000;
    await call(w, 'GET', '/api/collection', undefined, { cookie });
  }
  assert.equal(row(w, orderId).attempts, 2, 'at most one attempt per RETRY_GAP_MS');
});

test('one attempt at a time: of two requests at once only one takes it (conditional UPDATE), and only for a paid order', async () => {
  const w = await world();
  const cookie = await login(w, w.buyer);
  const open = await (await ask(w, MINJI, cookie)).json();
  assert.equal(await claimAttempt(w.db, open.order.id, w.clock.t), 0, 'not paid: nothing to make');
  w.db.sqlite.prepare("UPDATE orders SET status = 'paid' WHERE id = ?").run(open.order.id);
  const got = await Promise.all([claimAttempt(w.db, open.order.id, w.clock.t), claimAttempt(w.db, open.order.id, w.clock.t)]);
  assert.deepEqual(got.sort(), [0, 1]);
  assert.equal(await claimAttempt(w.db, open.order.id, w.clock.t + 1000), 0, 'being made: not taken again');
  assert.equal(await claimAttempt(w.db, open.order.id, w.clock.t + STALE_MS + 1), 2, 'cut off: taken again');
  // R48 m1: a failed one only RETRY_GAP_MS after it failed, and never with failed: false (?watch=1)
  const failedAt = w.clock.t + STALE_MS + 2;
  w.db.sqlite.prepare("UPDATE personal_orders SET status = 'failed', updated_at = ? WHERE order_id = ?").run(failedAt, open.order.id);
  assert.equal(await claimAttempt(w.db, open.order.id, failedAt + RETRY_GAP_MS - 1), 0, 'just failed: not yet');
  assert.equal(await claimAttempt(w.db, open.order.id, failedAt + RETRY_GAP_MS, { failed: false }), 0, '?watch=1: never');
  assert.equal(await claimAttempt(w.db, open.order.id, failedAt + RETRY_GAP_MS), 3, 'RETRY_GAP_MS later: taken');
});

// ---- getting it ------------------------------------------------------------------------------------------------------------

test('My Collection: one item per paid order (bought again, no 409 owned), the file only once ready', async () => {
  const w = await world();
  const a = await buyNamed(w, w.buyer, MINJI);
  w.clock.t += 60_000;
  const b = await buyNamed(w, w.buyer, { name: 'Alex', occasion: 'goodnight', lang: 'en' }, { cookie: a.cookie });
  assert.equal(b.result.status, 'paid');
  w.clock.t += 60_000;
  const c = await buyNamed(w, w.buyer, { name: 'x', occasion: 'cheer', lang: 'ja' }, { cookie: a.cookie }); // one letter is a name too
  assert.equal(c.result.status, 'paid');
  const list = await (await call(w, 'GET', '/api/collection', undefined, { cookie: a.cookie })).json();
  const mine = list.filter((x) => x.product.id === PID);
  assert.deepEqual(mine.map((x) => x.orderId), [c.orderId, b.orderId, a.orderId], 'one item per order, newest first');
  const item = mine.find((x) => x.orderId === a.orderId);
  assert.deepEqual(item.personal, { name: '민지', occasion: 'birthday', lang: 'ko', status: 'ready', retry: false });
  assert.deepEqual(item.files, [{ name: `${a.orderId}.mp3`, url: `/api/files/${PID}/${a.orderId}.mp3` }]);
  assert.equal(item.product.kind, 'voice_pack');
  assert.equal(item.amountUnits, 5_000_000);
  assert.match(item.explorer, /cluster=devnet$/);
  // the other wallet sees none of them
  const other = await (await call(w, 'GET', '/api/collection', undefined, { cookie: await login(w, w.other) })).json();
  assert.equal(other.filter((x) => x.product.id === PID).length, 0);
});

test('GET /api/files/solumi_name_voice/<orderId>.mp3: only the wallet of that paid order, with the usual file headers', async (t) => {
  t.mock.method(console, 'error', () => {});
  const w = await world();
  const { cookie, orderId } = await buyNamed(w, w.buyer, MINJI);
  const path = `/api/files/${PID}/${orderId}.mp3`;
  const res = await call(w, 'GET', path, undefined, { cookie });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), MP3);
  assert.equal(res.headers.get('content-type'), 'audio/mpeg');
  assert.equal(res.headers.get('content-security-policy'), FILE_CSP);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('cache-control'), 'private, max-age=3600');
  assert.equal(res.headers.get('vary'), 'cookie');
  assert.match(res.headers.get('content-disposition'), /^inline; filename="solumi-name-voice-birthday\.mp3"/, 'named by the occasion, not the order id');
  assert.match((await call(w, 'GET', `${path}?download=1`, undefined, { cookie })).headers.get('content-disposition'), /^attachment;/);

  const refused = async (p, c) => {
    const r = await call(w, 'GET', p, undefined, { cookie: c });
    assert.equal(r.headers.get('content-security-policy'), FILE_CSP);
    return [r.status, (await r.json()).code];
  };
  assert.deepEqual(await refused(path, await login(w, w.other)), [403, 'not_owner'], 'another wallet');
  assert.deepEqual(await refused(path, await login(w, w.original)), [403, 'not_owner'], 'not even the character\'s owner: the name is the buyer\'s');
  assert.deepEqual(await refused(`/api/files/${PID}/ord_${'0'.repeat(24)}.mp3`, cookie), [403, 'not_owner'], 'an order that does not exist');
  assert.deepEqual(await refused(`/api/files/${PID}/ko-1.mp3`, cookie), [403, 'not_owner'], 'not an order file name');
  assert.equal((await call(w, 'GET', path)).status, 401);

  // an unpaid order of the same wallet: refused the same way
  const open = await (await ask(w, { ...MINJI, name: 'Alex' }, cookie)).json();
  assert.deepEqual(await refused(`/api/files/${PID}/${open.order.id}.mp3`, cookie), [403, 'not_owner']);
  await call(w, 'POST', `/api/orders/${open.order.id}/cancel`, {}, { cookie });

  // paid but not made yet → 404 not_ready (and an attempt starts when one is due)
  w.eleven.mode = 'fail';
  const b = await buyNamed(w, w.buyer, { name: 'ゆい', occasion: 'cheer', lang: 'ja' }, { cookie });
  assert.equal(row(w, b.orderId).status, 'failed');
  const before = w.eleven.calls.length;
  assert.deepEqual(await refused(`/api/files/${PID}/${b.orderId}.mp3`, cookie), [404, 'not_ready']);
  assert.equal(w.eleven.calls.length, before, 'just failed: not again within RETRY_GAP_MS');
  w.clock.t += RETRY_GAP_MS + 1;
  assert.deepEqual(await refused(`/api/files/${PID}/${b.orderId}.mp3`, cookie), [404, 'not_ready']);
  assert.ok(w.eleven.calls.length > before, 'the file request tried it again');
  assert.equal(row(w, b.orderId).attempts, 2);
});

// ---- the room's checkout card -------------------------------------------------------------------------------------------

const NAMED = { id: PID, personal: true, priceUnits: 5_000_000, splits: [{ role: 'original', name: 'A', bps: 7000 }, { role: 'voice', name: 'B', bps: 2500 }, { role: 'platform', name: 'S', bps: 500 }] };
const PAYOUTS = [{ role: 'original', name: 'A', wallet: 'W1', units: 3_500_000 }, { role: 'voice', name: 'B', wallet: 'W2', units: 1_250_000 }, { role: 'platform', name: 'S', wallet: 'W3', units: 250_000 }];
const SIG = '2R7NqY4bWkq3fV9mXo8tPzS1cH5dJ6eKuLrA7wBgCxDyEz3FhGiJjKkLmMnNpPqQrRsStTuUvVwWxXyYzZ12345';

function fakeApi(handler) {
  const calls = [];
  const go = async (method, path, body) => { calls.push({ method, path, body }); return handler(method, path, body, calls); };
  return { calls, post: (p, b) => go('POST', p, b), get: (p) => go('GET', p) };
}
const wallet = () => ({
  async ensureSession() { return { wallet: { address: 'BUYER' }, session: 'BUYER' }; },
  async signTransaction(tx) { return `signed:${tx}`; },
  async refreshSession() { return null; },
});
const createdView = (personal) => ({ order: { id: 'ord_1', status: 'created', amountUnits: 5_000_000 }, orderId: 'ord_1', amountUnits: 5_000_000, txB64: 'TX', payouts: PAYOUTS, personal });

test('checkout card (made to order): name · occasion · language before paying; checked first, sent with the order', async () => {
  const api = fakeApi((m, p, body) => {
    if (m === 'POST' && p === '/api/orders') return createdView(body.personal);
    if (m === 'POST' && p === '/api/orders/ord_1/submit') return { status: 'paid', signature: SIG };
    throw new Error(`unexpected ${m} ${p}`);
  });
  const co = client.createCheckout({ product: NAMED, title: 'Name Voice Letter', api, wallet: wallet(), lang: 'ja' });
  assert.deepEqual(co.state.personal, { name: '', occasion: 'birthday', lang: 'ja' }, 'the talk\'s language first');
  assert.equal(co.editable, true);

  await co.confirm();
  assert.equal(co.state.nameError, 'empty');
  assert.equal(co.state.phase, 'review');
  assert.equal(api.calls.length, 0, 'nothing is ordered without a name');

  co.setPersonal({ name: '민지1' });
  assert.equal(co.state.nameError, 'chars', 'said while typing');
  co.setPersonal({ name: '' });
  assert.equal(co.state.nameError, null, '"empty" waits for confirm');
  co.setPersonal({ name: ' 민지 ', occasion: 'goodnight', lang: 'ko' });
  co.setPersonal({ occasion: 'party', lang: 'zh' }); // not one of the choices: ignored
  assert.deepEqual(co.state.personal, { name: ' 민지 ', occasion: 'goodnight', lang: 'ko' });
  await co.confirm();
  assert.deepEqual(api.calls[0].body, { productId: PID, personal: { name: '민지', occasion: 'goodnight', lang: 'ko' } });
  assert.equal(co.state.phase, 'paid');
  assert.equal(co.editable, false);
  assert.deepEqual(client.checkoutStatus(co.state), { key: 'checkout.personalPaid' });
  assert.deepEqual(co.state.order.personal, { name: '민지', occasion: 'goodnight', lang: 'ko' });
  co.setPersonal({ name: 'Alex' });
  assert.equal(co.state.personal.name, ' 민지 ', 'fixed once ordered');

  // another product has no personal part and sends none
  const api2 = fakeApi((m, p, body) => { if (p === '/api/orders') { assert.equal(body.personal, undefined); throw new ApiError('owned', 'x', { status: 409 }); } });
  const co2 = client.createCheckout({ product: { ...NAMED, id: 'solumi_winter_voice', personal: false }, title: 'W', api: api2, wallet: wallet() });
  assert.equal(co2.state.personal, null);
  await co2.confirm();
  assert.equal(api2.calls[0].body.personal, undefined);
  assert.equal(client.checkoutStatus({ phase: 'paid', personal: null }), null);
});

test('checkout card: the server\'s name_invalid comes back to the name line; the language falls back to English', async () => {
  const api = fakeApi(() => { throw new ApiError('name_invalid', 'no', { status: 400, data: { code: 'name_invalid', reason: 'blocked' } }); });
  const co = client.createCheckout({ product: NAMED, title: 'N', api, wallet: wallet(), lang: 'zh' });
  assert.equal(co.state.personal.lang, 'en');
  co.setPersonal({ name: 'Minji' });
  await co.confirm();
  assert.deepEqual([co.state.phase, co.state.nameError], ['review', 'blocked']);
  assert.equal(co.editable, true);
});

test('product card and room strings: the name voice is "made to order", never "owned"; every new line in ko/en/ja', async () => {
  assert.deepEqual([...PERSONAL_PRODUCTS], [PID]);
  const ch = normalizeCharacter({ character: { slug: 'solumi' }, products: [{ id: PID, kind: 'voice_pack', price_units: 5_000_000, preview_url: `/img/products/${PID}-preview.mp3` }, { id: 'solumi_wallpaper', kind: 'wallpaper', price_units: 3_000_000 }] });
  assert.deepEqual(ch.products.map((p) => [p.id, p.personal]), [[PID, true], ['solumi_wallpaper', false]]);
  const node = (tag, props = {}, ...kids) => ({ tag, props, text: props.text ?? '', children: kids.flat(Infinity).filter((k) => k != null && k !== false), setAttribute() {} });
  const texts = (n) => (typeof n === 'string' ? [n] : [n.text, ...n.children.flatMap(texts)]);
  const ui = { el: node, t: (k) => k, fmt: String };
  const card = renderProductCard(ch.products[0], { ui, tt: (k) => `T:${k}`, lang: 'ko', owned: true, onPreview() {}, onReview() {}, onCollection() {} });
  const all = texts(card).join('|');
  assert.ok(all.includes('T:card.personalize') && all.includes('T:card.madeToOrder'));
  assert.ok(!all.includes('T:card.owned') && !all.includes('T:card.inCollection'), 'bought again: no "owned"');

  const { STRINGS } = await import('../src/web/pages/room.js');
  const keys = ['card.personalize', 'card.madeToOrder', 'checkout.personalPaid', 'room.thanksPersonal', 'personal.title', 'personal.name',
    'personal.namePh', 'personal.nameHint', 'personal.occasion', 'personal.lang', 'personal.fixed', 'personal.summary',
    ...OCCASIONS.map((o) => `personal.occ.${o}`), ...['empty', 'too_long', 'chars', 'spaces', 'blocked'].map((r) => `personal.err.${r}`)];
  for (const l of ['ko', 'en', 'ja']) {
    for (const k of keys) assert.ok(STRINGS[l][k], `room ${l} ${k}`);
    for (const code of ['name_invalid', 'personal_required', 'personal_invalid', 'personal_not_allowed', 'not_ready']) assert.ok(SHARED[l][`error.${code}`], `${l} error.${code}`);
  }
  assert.match(STRINGS.ko['checkout.personalPaid'], /보관함에서 들을 수 있어요\(만드는 데 몇 초\)/);
});

test('My Collection page reads the made-to-order part; its strings exist in ko/en/ja', async () => {
  assert.deepEqual(readPersonal({ personal: { name: ' 민지 ', occasion: 'birthday', lang: 'ko', status: 'ready', retry: false } }),
    { name: '민지', occasion: 'birthday', lang: 'ko', status: 'ready', retry: false, retryInMs: 0 });
  assert.equal(readPersonal({ personal: { name: '민지', status: 'weird' } }).status, 'making');
  assert.equal(readPersonal({ personal: { name: '민지', status: 'failed', retry: true } }).retry, true);
  assert.equal(readPersonal({ personal: { name: '민지', status: 'failed', retry: true, retryInMs: 12_000 } }).retryInMs, 12_000);
  assert.equal(readPersonal({ personal: { name: '민지', status: 'failed', retry: false, retryInMs: 12_000 } }).retryInMs, 0);
  assert.equal(readPersonal({ personal: { name: '' } }), null);
  // m9: a paid order without its name row still is a made-to-order item (failed, no try again), titled by the product
  assert.deepEqual(readPersonal({ personal: { name: '', occasion: null, lang: null, status: 'failed', retry: false } }),
    { name: '', occasion: null, lang: null, status: 'failed', retry: false, retryInMs: 0 });
  assert.equal(readPersonal({ product: { id: 'solumi_wallpaper' } }), null);
  const { STR } = await import('../src/web/pages/collection.js');
  const keys = ['kind.personal', 'personal.title', 'personal.track', 'personal.lang', 'personal.making', 'personal.check',
    'personal.failed', 'personal.retry', 'personal.gaveUp', 'personal.cannotMake', ...OCCASIONS.map((o) => `occ.${o}`)];
  for (const l of ['ko', 'en', 'ja']) for (const k of keys) assert.ok(STR[l][k], `collection ${l} ${k}`);
  // R48 m5: the track line is the name itself (no "Solumi calls …" in front to be cut off); m9: "굿나잇 메시지"
  assert.deepEqual(['ko', 'en', 'ja'].map((l) => STR[l]['personal.track'].replace('{name}', '민지')), ['민지 님', '민지', '민지さん']);
  assert.equal(STR.ko['personal.title'].replace('{name}', '민지').replace('{occasion}', STR.ko['occ.goodnight']), '민지에게 — 굿나잇 메시지');
  assert.equal(STR.en['occ.goodnight'], 'Goodnight');
  const css = readFileSync(new URL('../public/css/collection.css', import.meta.url), 'utf8');
  assert.match(css, /\.vault-item--personal \.vault-track__name \{ white-space: normal;/, 'a long name wraps');
});

test("R48 m9: the page's watch — a look put off while a track plays does not use one up; ready stops it", () => {
  let c = 0;
  for (let i = 0; i < 29; i += 1) c = watchNext({ making: true, count: c }).count;
  assert.equal(c, 29);
  for (let i = 0; i < 100; i += 1) {
    const n = watchNext({ making: true, count: c, deferred: true });
    assert.deepEqual(n, { schedule: true, count: 29 }, 'a long track: still 29');
  }
  assert.deepEqual(watchNext({ making: true, count: c }), { schedule: true, count: 30 });
  assert.deepEqual(watchNext({ making: true, count: 30 }), { schedule: false, count: 30 }, 'then the "check again" button');
  assert.deepEqual(watchNext({ making: false, count: 17 }), { schedule: false, count: 0 });
  const src = readFileSync(new URL('../src/web/pages/collection.js', import.meta.url), 'utf8');
  assert.match(src, /if \(player\.slot && !audio\.paused\) watchMaking\(items, true\);/, 'the page defers through watchNext');
});

// ---- R52 (R4 review r1 minors m3 · m4) --------------------------------------------------------------------------------------

test('R52 m3: "try again" waits what is left of retryInMs since the list was drawn — a press 30 s later reloads at once (fake clock)', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-08T04:00:00Z') });
  const drawnAt = Date.now(); // the list came with retryInMs 20 s
  assert.equal(remakeWaitMs(20_000, drawnAt, Date.now()), 20_000, 'pressed at once: the whole wait');
  t.mock.timers.tick(5_000);
  assert.equal(remakeWaitMs(20_000, drawnAt, Date.now()), 15_000, '5 s on the page: 15 s left');
  t.mock.timers.tick(25_000);
  assert.equal(remakeWaitMs(20_000, drawnAt, Date.now()), 0, '30 s on the page: no wait (it used to wait 20 s again)');
  assert.equal(remakeWaitMs(0, drawnAt, Date.now()), 0);
  assert.equal(remakeWaitMs(undefined, drawnAt, Date.now()), 0);
  assert.equal(remakeWaitMs(12_000, drawnAt, drawnAt - 3_000), 12_000, 'a clock set back never makes the wait longer');
  // the page measures from its own drawing and passes what is left to remake()
  const src = readFileSync(new URL('../src/web/pages/collection.js', import.meta.url), 'utf8');
  assert.match(src, /const drawnAt = Date\.now\(\);[^\n]*\n\s*again\?\.addEventListener\('click', \(\) => remake\(again, remakeWaitMs\(me\.retryInMs, drawnAt, Date\.now\(\)\)\)\);/);
});

test('R52 m4: a paid order without its name was never tried — "could not be made", not "three tries", in ko/en/ja', async () => {
  const { STR } = await import('../src/web/pages/collection.js');
  const noRow = readPersonal({ personal: { name: '', occasion: null, lang: null, status: 'failed', retry: false } });
  assert.equal(failedNote(noRow), 'personal.cannotMake');
  assert.equal(failedNote(readPersonal({ personal: { name: '민지', status: 'failed', retry: false } })), 'personal.gaveUp', 'attempts used up');
  assert.equal(failedNote(readPersonal({ personal: { name: '민지', status: 'failed', retry: true } })), 'personal.failed');
  assert.equal(STR.ko['personal.cannotMake'], '목소리를 만들 수 없었어요. 영수증 링크로 Solive 팀에 문의해 주세요.');
  for (const l of ['ko', 'en', 'ja']) {
    const line = STR[l]['personal.cannotMake'];
    assert.ok(line && !/세 번|three|3回/.test(line), `${l}: no tries are claimed (${line})`);
    assert.ok(/Solive/.test(line), `${l}: says whom to ask`);
  }
  const src = readFileSync(new URL('../src/web/pages/collection.js', import.meta.url), 'utf8');
  assert.match(src, /el\('p', \{ class: 'vault-made__text', text: tt\(failedNote\(me\)\) \}\)/, 'the page says it');
});

test('docs: PRIVACY says what of the name is kept, why and for how long', () => {
  const privacy = readFileSync(new URL('../docs/PRIVACY.md', import.meta.url), 'utf8');
  assert.match(privacy, /personal_orders/);
});

// ---- R48 (F1 review r1 minors) ----------------------------------------------------------------------------------------------

test('R48 m3: a name order left unsigned in the wallet window loses its name 1 h after it expired (on anyone\'s next name order)', async () => {
  const w = await world();
  const cookieA = await login(w, w.buyer);
  const left = await (await ask(w, MINJI, cookieA)).json(); // the buyer closed the tab: the order stays `created`
  assert.ok(row(w, left.order.id));
  const cookieB = await login(w, w.other);
  w.clock.t += 75_000 + 10 * 60_000; // past its 75 s, but not an hour past
  const b1 = await (await ask(w, { ...MINJI, name: 'Alex' }, cookieB)).json();
  assert.ok(row(w, left.order.id), 'not yet an hour past its expiry: kept (the same wallet may still come back)');
  await call(w, 'POST', `/api/orders/${b1.order.id}/cancel`, {}, { cookie: cookieB });
  w.clock.t += ABANDONED_MS;
  assert.equal(w.db.sqlite.prepare('SELECT status FROM orders WHERE id = ?').get(left.order.id).status, 'created', 'still created: only its own wallet expires it');
  const b2 = await ask(w, { ...MINJI, name: 'ゆい' }, cookieB);
  assert.equal(b2.status, 201);
  assert.equal(row(w, left.order.id), undefined, 'an hour past its expiry: the name is gone');
  assert.ok(row(w, (await b2.json()).order.id), 'the new order keeps its own');
  assert.equal(ABANDONED_MS, 3_600_000);
  const privacy = readFileSync(new URL('../docs/PRIVACY.md', import.meta.url), 'utf8');
  assert.match(privacy, /지갑 창을 닫아 서명하지 않은 채 남은 주문의 이름도, 유효 시간\(75초\)이 끝나고 1시간이 지난 뒤/);
});

test('R48 m8: the paid submit reply carries the server\'s name — the one a second tab typed last — and the card shows it', async () => {
  const w = await world();
  const cookie = await login(w, w.buyer);
  const tabA = await (await ask(w, MINJI, cookie)).json();
  const tabB = await ask(w, { name: '지수', occasion: 'cheer', lang: 'ko' }, cookie); // the same open order takes it
  assert.equal(tabB.status, 409);
  const paid = await (await call(w, 'POST', `/api/orders/${tabA.order.id}/submit`, { txB64: await signAsBuyer(tabA.txB64, w.buyer) }, { cookie })).json();
  assert.equal(paid.status, 'paid');
  assert.deepEqual(paid.personal, { name: '지수', occasion: 'cheer', lang: 'ko' });
  // another product's paid reply has none
  const wv = await (await ask(w, undefined, cookie, 'solumi_wallpaper')).json();
  const paid2 = await (await call(w, 'POST', `/api/orders/${wv.order.id}/submit`, { txB64: await signAsBuyer(wv.txB64, w.buyer) }, { cookie })).json();
  assert.equal(paid2.status, 'paid');
  assert.equal('personal' in paid2, false);

  // the card: tab A typed 민지; the server's 지수 wins on the paid card
  const api = fakeApi((m, p, body) => {
    if (m === 'POST' && p === '/api/orders') return createdView(body.personal);
    if (m === 'POST' && p === '/api/orders/ord_1/submit') return { status: 'paid', signature: SIG, personal: { name: '지수', occasion: 'cheer', lang: 'ko' } };
    throw new Error(`unexpected ${m} ${p}`);
  });
  const co = client.createCheckout({ product: NAMED, title: 'N', api, wallet: wallet(), lang: 'ko' });
  co.setPersonal({ name: '민지' });
  await co.confirm();
  assert.equal(co.state.phase, 'paid');
  assert.deepEqual(co.state.order.personal, { name: '지수', occasion: 'cheer', lang: 'ko' });
});

test('R48 m9: a paid order without its name row still shows (failed, no try again, no name) instead of vanishing', async () => {
  const w = await world();
  const { cookie, orderId } = await buyNamed(w, w.buyer, MINJI);
  w.db.sqlite.prepare('DELETE FROM personal_orders WHERE order_id = ?').run(orderId);
  const before = w.eleven.calls.length;
  const item = (await (await call(w, 'GET', '/api/collection', undefined, { cookie })).json()).find((x) => x.orderId === orderId);
  assert.ok(item, 'still in My Collection (LEFT JOIN)');
  assert.deepEqual(item.personal, { name: '', occasion: null, lang: null, status: 'failed', retry: false });
  assert.deepEqual(item.files, []);
  assert.equal(w.eleven.calls.length, before, 'nothing to make without its message');
  assert.equal(readPersonal(item).status, 'failed');
  // makingView by itself
  assert.deepEqual(makingView(null, null), { status: 'failed', retry: false, retryInMs: 0 });
  assert.deepEqual(makingView('pending', 3, T0, T0 + STALE_MS), { status: 'failed', retry: false, retryInMs: 0 });
  assert.deepEqual(makingView('pending', 3, T0, T0 + STALE_MS - 1), { status: 'making', retry: false, retryInMs: 0 });
  assert.deepEqual(makingView('failed', 2, T0, T0 + 4_000), { status: 'failed', retry: true, retryInMs: RETRY_GAP_MS - 4_000 });
  assert.deepEqual(makingView('ready', 1, T0, T0), { status: 'ready', retry: false, retryInMs: 0 });
});

// ---- R47: the day's cap ----------------------------------------------------------------------------------------------------

/** n paid name-voice orders at `at` (other wallets; rows written straight into D1). */
function paidRows(w, n, at, prefix = 'cap') {
  const ins = w.db.sqlite.prepare(`INSERT INTO orders (id, wallet, product_id, amount_units, status, signature, created_at, updated_at)
    VALUES (?, ?, ?, 5000000, 'paid', ?, ?, ?)`);
  for (let i = 0; i < n; i += 1) ins.run(`ord_${prefix}${i}`, `W${prefix}${i}`, PID, `sig${prefix}${i}`, at, at);
}

test('R47: NAME_VOICE_PER_DAY — one under the cap orders, at the cap 429 name_voice_daily_limit before paying; other products go on', async () => {
  const w = await world();
  w.env.NAME_VOICE_PER_DAY = '3';
  const cookie = await login(w, w.buyer);
  paidRows(w, 2, w.clock.t - 60_000);
  const ok = await ask(w, MINJI, cookie);
  assert.equal(ok.status, 201, 'two paid today, cap 3: the third may be ordered');
  const created = await ok.json();
  // the open order is answered as before (it was made under the cap), and paying it is never held back
  paidRows(w, 1, w.clock.t - 30_000, 'cap3');
  const again = await ask(w, { ...MINJI, name: 'Alex' }, cookie);
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, 'open_order');
  const paid = await (await call(w, 'POST', `/api/orders/${created.order.id}/submit`, { txB64: await signAsBuyer(created.txB64, w.buyer) }, { cookie })).json();
  assert.equal(paid.status, 'paid', 'already ordered: paid even over the cap (4 today)');
  assert.equal(row(w, created.order.id).status, 'ready', 'and its voice is made');

  const before = w.db.sqlite.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
  const r = await ask(w, { ...MINJI, name: 'ゆい' }, cookie);
  const body = await r.json();
  assert.equal(r.status, 429);
  assert.equal(body.code, 'name_voice_daily_limit');
  assert.equal(body.perDay, 3);
  assert.equal(w.db.sqlite.prepare('SELECT COUNT(*) AS n FROM orders').get().n, before, 'no order, nothing to sign');
  // other products are not touched by it
  assert.equal((await ask(w, undefined, cookie, 'solumi_wallpaper')).status, 201);
  // failed / expired / unpaid name orders do not count
  const w2 = await world();
  w2.env.NAME_VOICE_PER_DAY = '1';
  w2.db.sqlite.prepare(`INSERT INTO orders (id, wallet, product_id, amount_units, status, created_at, updated_at) VALUES
    ('ord_f1', 'X', '${PID}', 5000000, 'failed', ${w2.clock.t}, ${w2.clock.t}), ('ord_e1', 'Y', '${PID}', 5000000, 'expired', ${w2.clock.t}, ${w2.clock.t})`).run();
  assert.equal((await ask(w2, MINJI, await login(w2, w2.buyer))).status, 201);
});

test('R47: the day is KST — paid at 23:59 KST counts for that day only; at 00:00 KST the cap is free again', async () => {
  const w = await world();
  w.env.NAME_VOICE_PER_DAY = '2';
  const cookie = await login(w, w.buyer);
  const kstMidnight = Date.UTC(2026, 11, 7, 15, 0, 0); // 12-08 00:00 KST = 12-07 15:00 UTC
  paidRows(w, 2, kstMidnight - 60_000); // 12-07 23:59 KST
  w.clock.t = kstMidnight - 1_000; // still 12-07 KST
  const r1 = await ask(w, MINJI, cookie);
  assert.equal(r1.status, 429);
  assert.equal((await r1.json()).nextAt, kstMidnight, 'try again from 00:00 KST');
  w.clock.t = kstMidnight; // 12-08 00:00 KST (still 12-07 in UTC)
  assert.equal((await ask(w, MINJI, cookie)).status, 201, 'a new KST day');
});

test('R47: NAME_VOICE_PER_DAY is read like the faucet caps (1–1000, odd values → 30); wrangler.toml sets 30; strings in ko/en/ja', () => {
  assert.equal(NAME_VOICE_PER_DAY, 30);
  const cases = [[undefined, 30], ['30', 30], [' 5 ', 5], [7, 7], ['0', 1], ['-4', 1], ['5000', 1000], ['abc', 30], ['', 30], [2.5, 30], ['1e3', 30]];
  for (const [v, want] of cases) assert.equal(nameVoicePerDay({ NAME_VOICE_PER_DAY: v }), want, JSON.stringify(v));
  assert.equal(nameVoicePerDay(undefined), 30);
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  assert.match(toml, /^NAME_VOICE_PER_DAY = "30"$/m);
  for (const l of ['ko', 'en', 'ja']) assert.ok(SHARED[l]['error.name_voice_daily_limit'], `${l} error.name_voice_daily_limit`);
  assert.equal(SHARED.ko['error.name_voice_daily_limit'], '오늘 준비한 맞춤 보이스가 다 나갔어요. 내일 다시 와 주세요.');
  // the card says it and offers no "Pay again" (it would get the same answer until tomorrow)
  assert.deepEqual(client.checkoutStatus({ phase: 'error', errorCode: 'name_voice_daily_limit' }), { error: 'name_voice_daily_limit', warn: true });
  assert.deepEqual(client.checkoutActions({ phase: 'error', errorCode: 'name_voice_daily_limit' }).map((a) => a.id), ['dismiss']);
});

test('R47: the room\'s card meets the 429 as an error line (ApiError name_voice_daily_limit), nothing to sign', async () => {
  const api = fakeApi(() => { throw new ApiError('name_voice_daily_limit', 'cap', { status: 429, data: { code: 'name_voice_daily_limit', perDay: 30 } }); });
  const co = client.createCheckout({ product: NAMED, title: 'N', api, wallet: wallet(), lang: 'ko' });
  co.setPersonal({ name: '민지' });
  await co.confirm();
  assert.deepEqual([co.state.phase, co.state.errorCode], ['error', 'name_voice_daily_limit']);
  assert.equal(api.calls.length, 1);
});
