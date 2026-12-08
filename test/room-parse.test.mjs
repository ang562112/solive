// Task 9 — character room: pure parts that run without a browser.
//   parseReply (chat.js)       markers out, cards + moods collected
//   splitSentences / createSentenceSplitter (speech.js)   reply stream → sentences for /api/tts
//   detectLang (chat.js)       which language the user wrote in (the character answers in it)
//   normalizeCharacter (cards.js)   GET /api/characters/:slug → what the room shows
//   orderFrom / previewPayouts (checkout.js)   order + 409 open_order data → signing context, price split preview
//   streamChat · postTts · transcribe          a stalled reply stream times out; voice / transcript requests abort
//   (the payment state machine is in test/room-checkout.test.mjs)
//   I9 (real-server integration, review r2 minors): the card's "close" wording (m2), the wait after test USDC (m3),
//   cancel during the faucet (m4), a payment card cut from a long log (m5), the marker id length the Worker judges,
//   and words for every error code /api/chat and /api/stt answer with
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ApiError } from '../src/web/api.js';
import { STRINGS as SHARED } from '../src/shared/i18n.js';
import { REPLY_IDLE_MS, REPLY_START_MS, detectLang, lineLang, parseReply, streamChat, talkLang, visibleText } from '../src/web/room/chat.js';
import { createSentenceSplitter, postTts, splitSentences } from '../src/web/room/speech.js';
import { transcribe } from '../src/web/room/mic.js';
import { characterName, normalizeCharacter, productDesc, productTitle } from '../src/web/room/cards.js';
import { checkoutActions, checkoutStatus, createCheckout, orderFrom, previewPayouts, renderCheckoutCard } from '../src/web/room/checkout.js';

test('parseReply: markers are removed, cards and moods are collected', () => {
  assert.deepEqual(
    parseReply('좋아! [[mood:happy]] 여기 [[card:solumi_winter_voice]]'),
    { text: '좋아! 여기', cards: ['solumi_winter_voice'], moods: ['happy'] },
  );
});

test('parseReply: same card once, unknown moods dropped, newlines kept, no markers left', () => {
  const r = parseReply('[[mood:thinking]]えっと…\n[[mood:angry]]これ [[card:a_1]] と [[card:a_1]] [[card:b-2]]！');
  assert.deepEqual(r.cards, ['a_1', 'b-2']);
  assert.deepEqual(r.moods, ['thinking']);
  assert.equal(r.text, 'えっと…\nこれ と！');
  assert.ok(!r.text.includes('[['));
  assert.deepEqual(parseReply(''), { text: '', cards: [], moods: [] });
});

test('visibleText hides a marker that is still arriving', () => {
  assert.equal(visibleText('안녕 [[ca'), '안녕');
  assert.equal(visibleText('안녕 [[card:solumi_winter_voice]] 또'), '안녕 또');
  assert.equal(visibleText('a [ b'), 'a [ b');
});

test('splitSentences: Japanese reply → 2 sentences', () => {
  assert.deepEqual(splitSentences('こんにちは。冬のパックだよ！'), ['こんにちは。', '冬のパックだよ！']);
});

test('splitSentences: 。.!?！？ and newline end a sentence; prices and "..." stay whole', () => {
  assert.deepEqual(splitSentences('It costs 10.00 tUSDC. Want a listen? Sure!'), ['It costs 10.00 tUSDC.', 'Want a listen?', 'Sure!']);
  assert.deepEqual(splitSentences('음... 좋아요!!\n들어 볼래요？'), ['음...', '좋아요!!', '들어 볼래요？']);
  assert.deepEqual(splitSentences('끝없는 문장'), ['끝없는 문장']);
  assert.deepEqual(splitSentences('  \n '), []);
});

test('createSentenceSplitter: stream chunks (marker split across chunks) → sentences in order, cards at the end', () => {
  const got = [];
  const s = createSentenceSplitter((x) => got.push(x));
  for (const chunk of ['冬の', 'ボイスパックです！[[mood:hap', 'py]][[ca', 'rd:solumi_winter_voice]]六本', 'あります', '。']) s.push(chunk);
  assert.deepEqual(got, ['冬のボイスパックです！']); // "あります。" is not followed by anything yet: wait for more or the end
  const out = s.end();
  assert.deepEqual(got, ['冬のボイスパックです！', '六本あります。']);
  assert.deepEqual(out, { text: '冬のボイスパックです！六本あります。', cards: ['solumi_winter_voice'], moods: ['happy'] });
});

test('createSentenceSplitter: a decimal point does not end a sentence while the next digit is still on its way', () => {
  const got = [];
  const s = createSentenceSplitter((x) => got.push(x));
  s.push('Only 10.');
  assert.deepEqual(got, []);
  s.push('00 tUSDC. Nice');
  assert.deepEqual(got, ['Only 10.00 tUSDC.']);
  s.end();
  assert.deepEqual(got, ['Only 10.00 tUSDC.', 'Nice']);
});

// Task L (R38): this test used to pin "kanji only → ja". On the live site a Korean "어, 와 봐" came back from the
// transcriber as Chinese "哦，来啊。", the room called it Japanese, and she answered in Chinese. Kanji alone can be
// Chinese, so it now gives the fallback (the room passes the language of the talk).
test('detectLang: kana → ja, hangul → ko, latin → en, kanji only or no script → fallback', () => {
  assert.equal(detectLang('冬のボイスパックについて教えて'), 'ja');
  assert.equal(detectLang('겨울 보이스팩 들려줘'), 'ko');
  assert.equal(detectLang('Can I hear your winter voice pack?'), 'en');
  assert.equal(detectLang('冬季限定'), 'en');
  assert.equal(detectLang('冬季限定', 'ja'), 'ja');
  assert.equal(detectLang('哦，来啊。', 'ko'), 'ko');
  assert.equal(detectLang('???', 'ko'), 'ko');
});

test('talkLang / lineLang (R38): the talk language is the last user line, else the page; a heard Chinese line takes it', () => {
  assert.equal(talkLang([], 'ja'), 'ja');
  assert.equal(talkLang([], 'xx'), 'en');
  const items = [
    { kind: 'bot', text: '어서 와요', lang: 'ja' }, // the greeting is not the visitor's language
    { kind: 'user', text: '안녕', lang: 'ko' },
    { kind: 'bot', text: '안녕하세요', lang: 'ko' },
    { kind: 'card', productId: 'x' },
  ];
  assert.equal(talkLang(items, 'en'), 'ko');
  assert.equal(talkLang([...items, { kind: 'user', text: 'hi', lang: 'en' }], 'ja'), 'en');
  // the live case: Scribe → "哦，来啊。" lang 'zh' (an older server) → the talk language, not 'ja'
  assert.equal(lineLang('哦，来啊。', 'zh', items, 'ja'), 'ko');
  assert.equal(lineLang('哦，来啊。', undefined, [], 'ko'), 'ko');
  // a language the server sent from the three wins; a typed line goes by its script
  assert.equal(lineLang('冬季限定', 'ja', items, 'ko'), 'ja');
  assert.equal(lineLang('こんばんは', undefined, items, 'ko'), 'ja');
  assert.equal(lineLang('hello', null, items, 'ko'), 'en');
});

test('transcribe (R38): sends ?hint= with the talk language; an answer outside ko/en/ja becomes the hint', async () => {
  const blob = new Blob([new Uint8Array(2000)], { type: 'audio/webm' });
  const seen = [];
  const answer = (body) => async (url) => {
    seen.push(url);
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  // an older server passed Scribe's language through ('zh'): the room keeps the language of the talk
  assert.deepEqual(await transcribe(blob, 'audio/webm', { hint: 'ko', fetch: answer({ text: '哦，来啊。', lang: 'zh' }) }), { text: '哦，来啊。', lang: 'ko' });
  assert.deepEqual(await transcribe(blob, 'audio/webm', { hint: 'ja', fetch: answer({ text: 'hi', lang: 'en' }) }), { text: 'hi', lang: 'en' });
  // no hint (or a bad one): no query, and a language outside the three is dropped
  assert.deepEqual(await transcribe(blob, 'audio/webm', { fetch: answer({ text: '哦', lang: 'zh' }) }), { text: '哦', lang: null });
  await transcribe(blob, 'audio/webm', { hint: 'zh', fetch: answer({ text: 'x', lang: 'ko' }) });
  assert.deepEqual(seen, ['/api/stt?hint=ko', '/api/stt?hint=ja', '/api/stt', '/api/stt']);
});

test('normalizeCharacter: Task 4 snake_case rows (with or without a {character, products} wrapper)', () => {
  const row = {
    id: 'solumi', slug: 'solumi', name_ko: '솔루미', name_en: 'Solumi', name_ja: 'ソルミ', renderer: 'frames', image_key: '/img/solumi/',
    products: [
      { id: 'p_voice', kind: 'voice_pack', title_ko: '보이스', title_en: 'Voice', title_ja: 'ボイス', desc_en: 'Six lines', price_units: 10000000, preview_url: '/img/products/p_voice-preview.mp3', active: 1,
        splits: [{ role: 'original', name: 'A', bps: 7000 }, { role: 'voice', name: 'B', bps: 2500 }, { role: 'platform', name: 'Solive', bps: 500 }] },
      { id: 'p_off', kind: 'wallpaper', title_en: 'Off', price_units: 1, active: 0 },
    ],
  };
  for (const input of [row, { character: { ...row, products: undefined }, products: row.products }]) {
    const c = normalizeCharacter(input);
    assert.equal(c.slug, 'solumi');
    assert.equal(c.renderer, 'frames');
    assert.equal(c.base, '/img/solumi/');
    assert.equal(c.name.ja, 'ソルミ');
    assert.deepEqual(c.products.map((p) => p.id), ['p_voice'], 'inactive products are not shown');
    const p = c.products[0];
    assert.equal(p.priceUnits, 10000000);
    assert.equal(p.image, '/img/products/p_voice.jpg');
    assert.equal(p.audioPreview, '/img/products/p_voice-preview.mp3');
    assert.equal(productTitle(p, 'ja'), 'ボイス');
    assert.equal(productTitle(p, 'xx'), 'Voice');
    assert.equal(p.splits.length, 3);
  }
  // a registered (wizard) character: one picture, no frames
  const s = normalizeCharacter({ character: { slug: 'neo', name_en: 'Neo', renderer: 'static', image_key: '/api/files/c/neo.png' }, products: [] });
  assert.equal(s.renderer, 'static');
  assert.equal(s.imageUrl, '/api/files/c/neo.png');
});

test('previewPayouts: 10 tUSDC with 7000/2500/500 bps → 7.00 / 2.50 / 0.50 (same split as the server)', () => {
  const rows = previewPayouts(10_000_000, [{ role: 'original', name: 'A', bps: 7000 }, { role: 'voice', name: 'B', bps: 2500 }, { role: 'platform', name: 'Solive', bps: 500 }]);
  assert.deepEqual(rows.map((r) => [r.role, r.units]), [['original', 7_000_000], ['voice', 2_500_000], ['platform', 500_000]]);
  assert.deepEqual(previewPayouts(10_000_000, []), []);
  assert.deepEqual(previewPayouts(10_000_000, [{ role: 'x', bps: 10 }]), [], 'a split that does not add up to 10000 is not shown');
});

test('orderFrom: POST /api/orders reply, 409 open_order data and GET /api/orders/:id all give the signing context', () => {
  const payouts = [{ role: 'original', name: 'A', wallet: 'W1', units: 7_000_000 }];
  const created = orderFrom({ order: { id: 'ord_1', status: 'created', amountUnits: 10_000_000, expiresAt: 123 }, txB64: 'AAA', payouts });
  assert.deepEqual(created, { orderId: 'ord_1', status: 'created', amountUnits: 10_000_000, expiresAt: 123, txB64: 'AAA', payouts, signature: null, explorer: null, title: null, code: null });
  const open = orderFrom({ error: 'open', code: 'open_order', orderId: 'ord_2', txB64: 'BBB', amountUnits: 3_000_000, payouts, title: 'Wallpaper', expiresAt: 9 });
  assert.equal(open.orderId, 'ord_2');
  assert.equal(open.txB64, 'BBB');
  assert.equal(open.title, 'Wallpaper');
  assert.equal(open.status, 'created');
  const SIG = '2R7NqY4bWkq3fV9mXo8tPzS1cH5dJ6eKuLrA7wBgCxDyEz3FhGiJjKkLmMnNpPqQrRsStTuUvVwWxXyYzZ12345';
  const paid = orderFrom({ order: { id: 'ord_1', status: 'paid', signature: SIG } });
  assert.equal(paid.status, 'paid');
  assert.equal(paid.explorer, `https://explorer.solana.com/tx/${SIG}?cluster=devnet`, 'built from the signature');
  // a link the page did not expect is never shown as is
  assert.equal(orderFrom({ status: 'paid', signature: SIG, explorer: 'https://evil.example/tx' }).explorer, `https://explorer.solana.com/tx/${SIG}?cluster=devnet`);
  assert.equal(orderFrom({ status: 'paid', signature: 'not a sig', explorer: 'javascript:alert(1)' }).explorer, null);
  assert.equal(orderFrom({ status: 'failed', code: 'verify_failed' }).code, 'verify_failed');
});

test('the Worker\'s own shapes (src/worker index.js characterView/productView, orders.js orderView) read the same', () => {
  const c = normalizeCharacter({
    character: { id: 'solumi', slug: 'solumi', name: { ko: '솔루미', en: 'Solumi', ja: 'ソルミ' }, renderer: 'frames', imageKey: '/img/solumi/', listed: true },
    products: [{
      id: 'p_voice', characterId: 'solumi', kind: 'voice_pack', title: { ko: '보이스', en: 'Voice', ja: 'ボイス' }, desc: { ko: null, en: 'Six', ja: null },
      priceUnits: 10_000_000, previewUrl: '/img/products/p_voice-preview.mp3', fileCount: 6,
      splits: [{ role: 'original', name: 'A', bps: 7000 }, { role: 'voice', name: 'B', bps: 2500 }, { role: 'platform', name: 'Solive', bps: 500 }],
    }],
  });
  assert.equal(c.base, '/img/solumi/');
  assert.equal(c.name.ja, 'ソルミ');
  assert.deepEqual(c.products.map((p) => [p.id, p.priceUnits, p.audioPreview, p.splits.length]), [['p_voice', 10_000_000, '/img/products/p_voice-preview.mp3', 3]]);
  assert.equal(productTitle(c.products[0], 'ja'), 'ボイス');
  assert.equal(productDesc(c.products[0], 'ko'), 'Six', 'a missing translation falls back to English');

  const SIG = '2R7NqY4bWkq3fV9mXo8tPzS1cH5dJ6eKuLrA7wBgCxDyEz3FhGiJjKkLmMnNpPqQrRsStTuUvVwWxXyYzZ12345';
  const payouts = [{ role: 'original', name: 'A', wallet: 'W1', units: 7_000_000 }];
  const view = { orderId: 'ord_9', amountUnits: 10_000_000, expiresAt: 5, title: 'ボイス', titles: {}, payouts };
  const created = orderFrom({ ...view, order: { id: 'ord_9', status: 'created', productId: 'p_voice', amountUnits: 10_000_000 }, txB64: 'TX' });
  assert.deepEqual([created.orderId, created.status, created.txB64, created.title], ['ord_9', 'created', 'TX', 'ボイス']);
  const open = orderFrom({ error: 'an order for this is already open', code: 'open_order', ...view, order: { id: 'ord_9', status: 'created' }, txB64: 'TX' });
  assert.deepEqual([open.orderId, open.status, open.txB64], ['ord_9', 'created', 'TX']);
  const polled = orderFrom({ ...view, order: { id: 'ord_9', status: 'paid', signature: SIG, explorer: `https://explorer.solana.com/tx/${SIG}?cluster=devnet` } });
  assert.deepEqual([polled.status, polled.explorer], ['paid', `https://explorer.solana.com/tx/${SIG}?cluster=devnet`]);
  assert.equal(orderFrom({ status: 'submitted', signature: SIG }).status, 'submitted', '202 from submit');
});

test('room page strings: ko · en · ja have the same keys, all filled; fixed greeting per language', async () => {
  const { STRINGS, mount } = await import('../src/web/pages/room.js');
  assert.equal(typeof mount, 'function');
  const keys = (l) => Object.keys(STRINGS[l]).sort();
  assert.deepEqual(keys('en'), keys('ko'));
  assert.deepEqual(keys('ja'), keys('ko'));
  for (const l of ['ko', 'en', 'ja']) for (const [k, v] of Object.entries(STRINGS[l])) assert.ok(typeof v === 'string' && v.trim(), `${l}.${k}`);
  assert.match(STRINGS.ja['room.greeting'], /いらっしゃい/);
  assert.equal(STRINGS.ja['checkout.checking'], 'チェーンで確認中…');
  assert.equal(STRINGS.ko['checkout.checking'], '체인에서 확인 중…');
});

test('no internal id or slug is shown in place of a missing name', () => {
  const c = normalizeCharacter({ character: { slug: 'neo_7f3a', renderer: 'static', image_key: '/api/files/c/neo.png' }, products: [{ id: 'p_internal_42', price_units: 1 }] });
  assert.equal(characterName(c, 'ko'), '');
  assert.equal(productTitle(c.products[0], 'ja'), '');
});

/** A fetch that answers with a text stream we control; it honours the abort signal like the browser's. */
function streamingFetch(pieces, { stallAfter = Infinity } = {}) {
  return async (_url, init) => {
    let ctrlRef;
    const body = new ReadableStream({
      start(c) {
        ctrlRef = c;
        pieces.slice(0, stallAfter).forEach((p) => c.enqueue(new TextEncoder().encode(p)));
        if (stallAfter >= pieces.length) c.close();
      },
    });
    init.signal?.addEventListener('abort', () => { try { ctrlRef.error(new DOMException('aborted', 'AbortError')); } catch { /* closed */ } });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
  };
}

test('streamChat: a reply that stops half way ends with timeout (the bubble does not stay "typing"); a whole one is read', async () => {
  const got = [];
  const whole = await streamChat({ slug: 's', messages: [], fetch: streamingFetch(['冬の', 'パック。']), onText: (c) => got.push(c) });
  assert.equal(whole, '冬のパック。');
  const seen = [];
  const t0 = Date.now();
  await assert.rejects(
    streamChat({ slug: 's', messages: [], idleMs: 60, fetch: streamingFetch(['途中', 'まで', 'and never more'], { stallAfter: 2 }), onText: (_c, all) => seen.push(all) }),
    (e) => e.code === 'timeout',
  );
  assert.equal(seen.at(-1), '途中まで', 'what arrived is still handed over');
  assert.ok(Date.now() - t0 < 2000);
  // the user's own abort (a newer message) is 'aborted', not 'timeout'
  const ac = new AbortController();
  const run = streamChat({ slug: 's', messages: [], signal: ac.signal, fetch: streamingFetch(['a', 'b'], { stallAfter: 1 }) });
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(run, (e) => e.code === 'aborted');
});

/** Headers at once, the first piece only after firstMs (the Worker answers before the model's first word). */
function lateFirstFetch(pieces, firstMs) {
  return async (_url, init) => {
    let c;
    let timer = null;
    const body = new ReadableStream({
      start(ctrl) {
        c = ctrl;
        if (firstMs == null) return; // never a word
        timer = setTimeout(() => {
          pieces.forEach((p) => c.enqueue(new TextEncoder().encode(p)));
          c.close();
        }, firstMs);
      },
    });
    init.signal?.addEventListener('abort', () => { clearTimeout(timer); try { c.error(new DOMException('aborted', 'AbortError')); } catch { /* closed */ } });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
  };
}

test('streamChat: the start clock runs until the first piece, not until the headers (review I9 r1 I1); the room waits longer than the Worker', async () => {
  // headers at once, first word after 120 ms: longer than idleMs, inside timeoutMs → read (the old code armed the idle
  // clock at the headers and gave up here)
  const late = await streamChat({ slug: 's', messages: [], timeoutMs: 600, idleMs: 40, fetch: lateFirstFetch(['冬の', 'パック。'], 120) });
  assert.equal(late, '冬のパック。');
  // headers, then never a word: 'timeout' at the start limit (not the idle one)
  const t0 = Date.now();
  await assert.rejects(streamChat({ slug: 's', messages: [], timeoutMs: 80, idleMs: 5_000, fetch: lateFirstFetch([], null) }), (e) => e.code === 'timeout');
  assert.ok(Date.now() - t0 < 1_000, 'the start limit, not the 5 s idle one');
  assert.deepEqual([REPLY_START_MS, REPLY_IDLE_MS], [45_000, 30_000]);
});

/** A fetch that never answers until its signal aborts (an /api/tts or /api/stt still on its way). */
function hangingFetch(seen) {
  return (url, init) => new Promise((_resolve, reject) => {
    seen.push(url);
    init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
}

test('postTts / transcribe: a request no longer wanted is aborted (stop · unmount), a slow one times out', async () => {
  const seen = [];
  const ac = new AbortController();
  const tts = postTts({ characterSlug: 's', text: 'こんにちは。', lang: 'ja' }, { signal: ac.signal, fetch: hangingFetch(seen) });
  ac.abort();
  await assert.rejects(tts, (e) => e.code === 'aborted');
  await assert.rejects(postTts({ text: 'x' }, { timeoutMs: 20, fetch: hangingFetch(seen) }), (e) => e.code === 'timeout');
  const ok = await postTts({ text: 'x' }, { fetch: async () => new Response(JSON.stringify({ audioB64: 'AAAA' }), { status: 200 }) });
  assert.equal(ok.audioB64, 'AAAA');
  await assert.rejects(
    postTts({ text: 'x' }, { fetch: async () => new Response(JSON.stringify({ error: 'limit', code: 'tts_limit' }), { status: 429 }) }),
    (e) => e.code === 'tts_limit' && e.status === 429,
  );

  const blob = new Blob([new Uint8Array(2000)], { type: 'audio/webm' });
  const ac2 = new AbortController();
  const stt = transcribe(blob, 'audio/webm', { signal: ac2.signal, fetch: hangingFetch(seen) });
  ac2.abort();
  await assert.rejects(stt, (e) => e.code === 'aborted');
  await assert.rejects(transcribe(blob, 'audio/webm', { timeoutMs: 20, fetch: hangingFetch(seen) }), (e) => e.code === 'timeout');
  assert.deepEqual(seen, ['/api/tts', '/api/tts', '/api/stt', '/api/stt']);
});

// ---------------------------------------------------------------------------------------------------------------------
// I9 — real-server integration and review r2 minors

const I9_SIG = '2R7NqY4bWkq3fV9mXo8tPzS1cH5dJ6eKuLrA7wBgCxDyEz3FhGiJjKkLmMnNpPqQrRsStTuUvVwWxXyYzZ12345';
const I9_PRODUCT = {
  id: 'solumi_winter_voice',
  priceUnits: 10_000_000,
  splits: [{ role: 'original', name: 'A', bps: 7000 }, { role: 'voice', name: 'B', bps: 2500 }, { role: 'platform', name: 'Solive', bps: 500 }],
};
const I9_PAYOUTS = [
  { role: 'original', name: 'A', wallet: 'W1', units: 7_000_000 },
  { role: 'voice', name: 'B', wallet: 'W2', units: 2_500_000 },
  { role: 'platform', name: 'Solive', wallet: 'W3', units: 500_000 },
];
// the Worker's orderView shape (src/worker/orders.js)
const i9View = (id, status) => ({
  order: { id, status, productId: I9_PRODUCT.id, amountUnits: 10_000_000 }, orderId: id, amountUnits: 10_000_000,
  expiresAt: Date.now() + 75_000, title: 'Winter Voice Pack', payouts: I9_PAYOUTS,
});
const i9Created = (id = 'ord_1') => ({ ...i9View(id, 'created'), txB64: `TX_${id}` });
const i9Err = (code, status) => new ApiError(code, code, { status, data: { error: code, code } });

function i9Api(handler) {
  const calls = [];
  const call = async (method, path, body) => { calls.push({ method, path }); return handler(method, path, body); };
  return {
    calls,
    count: (method, path) => calls.filter((c) => c.method === method && (path instanceof RegExp ? path.test(c.path) : c.path === path)).length,
    post: (path, body) => call('POST', path, body),
    get: (path) => call('GET', path),
  };
}
function i9Wallet({ sign } = {}) {
  const w = {
    signed: [],
    async ensureSession() { return { wallet: { address: 'BUYER' }, session: 'BUYER' }; },
    async signTransaction(tx, ctx) { w.signed.push({ tx, ctx }); return sign ? sign(tx, ctx) : `signed:${tx}`; },
    async refreshSession() { return null; },
  };
  return w;
}
async function i9Until(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('condition not reached in time');
    await new Promise((r) => setTimeout(r, 2));
  }
}
const i9Defer = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

/** Just enough of ui.el for renderCheckoutCard in Node: plain objects with children, class, text and onclick. */
function fakeUi() {
  const node = (tag, props = {}, ...kids) => {
    const n = {
      tag, className: props.class || '', text: props.text ?? '', onclick: props.onclick, disabled: !!props.disabled, attrs: {},
      children: kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false),
      setAttribute(k, v) { this.attrs[k] = v; },
      removeAttribute(k) { delete this.attrs[k]; },
      replaceChildren(...c) { this.children = c.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false); },
    };
    return n;
  };
  const textOf = (n) => (typeof n === 'string' ? n : `${n.text || ''}${n.children.map(textOf).join('')}`);
  const buttons = (n, out = []) => {
    if (typeof n === 'string') return out;
    if (n.tag === 'button') out.push(n);
    for (const c of n.children) buttons(c, out);
    return out;
  };
  return {
    ui: { el: node, t: (k) => k, fmt: (u) => String(u), fmtAmount: (u) => String(u), shortAddr: (a) => a, errorText: (e) => `error:${e.code}` },
    textOf,
    buttons,
  };
}

test('I9 m2: "close" on an expired · failed · error card says the card was closed, not "purchase cancelled"; a created order is given back', async () => {
  const { STRINGS } = await import('../src/web/pages/room.js');
  for (const l of ['ko', 'en', 'ja']) {
    assert.ok(STRINGS[l]['checkout.dismissed'], `${l} checkout.dismissed`);
    assert.notEqual(STRINGS[l]['checkout.dismissed'], STRINGS[l]['checkout.cancelled']);
  }
  // expired on submit: nothing open on the server any more → no cancel call
  const api = i9Api((m, p) => {
    if (m === 'POST' && p === '/api/orders') return i9Created();
    if (m === 'POST' && p === '/api/orders/ord_1/submit') return { status: 'expired', code: 'expired' };
    throw new Error(`unexpected ${m} ${p}`);
  });
  const co = createCheckout({ product: I9_PRODUCT, title: 'Voice', api, wallet: i9Wallet() });
  await co.confirm();
  assert.equal(co.state.phase, 'expired');
  const { ui, textOf, buttons } = fakeUi();
  const tt = (k) => `T:${k}`;
  const card = renderCheckoutCard(co, { ui, tt, me: null, onCollection: () => {} });
  const close = buttons(card.el).find((b) => b.text === 'common.close');
  assert.ok(close, 'the expired card has a close button');
  close.onclick();
  assert.equal(co.state.phase, 'dismissed');
  assert.equal(co.active, false);
  assert.equal(textOf(card.el), 'T:checkout.dismissed', 'neutral words, not "purchase cancelled"');
  assert.equal(api.count('POST', /\/cancel$/), 0, 'an expired order is not cancelled');
  co.payAgain(); // a closed card does nothing any more
  assert.equal(api.count('POST', '/api/orders'), 1);
  card.dispose();

  // error with the order still `created` (the wallet refused the transaction) → closing gives the order back
  const api2 = i9Api((m, p) => {
    if (m === 'POST' && p === '/api/orders') return i9Created();
    if (m === 'POST' && p === '/api/orders/ord_1/cancel') return i9View('ord_1', 'cancelled');
    throw new Error(`unexpected ${m} ${p}`);
  });
  const co2 = createCheckout({ product: I9_PRODUCT, title: 'Voice', api: api2, wallet: i9Wallet({ sign: () => { throw Object.assign(new Error('x'), { code: 'tx_mismatch' }); } }) });
  await co2.confirm();
  assert.equal(co2.state.phase, 'error');
  co2.dismiss();
  assert.equal(co2.state.phase, 'dismissed');
  assert.equal(api2.count('POST', '/api/orders/ord_1/cancel'), 1);
  // the cancel button still says "cancelled"
  const co3 = createCheckout({ product: I9_PRODUCT, title: 'Voice', api: api2, wallet: i9Wallet() });
  co3.cancel();
  assert.equal(co3.state.phase, 'cancelled');
});

test('I9 m3: while the room orders again by itself after test USDC arrived, the card says it is making the order (not "press confirm again")', async () => {
  const api = i9Api((m, p) => {
    if (m === 'POST' && p === '/api/orders') throw i9Err('insufficient', 409); // the balance check stays behind the mint
    if (m === 'POST' && p === '/api/faucet') return { status: 'confirmed', signature: I9_SIG, amountUnits: 20_000_000 };
    throw new Error(`unexpected ${m} ${p}`);
  });
  const co = createCheckout({ product: I9_PRODUCT, title: 'Voice', api, wallet: i9Wallet(), timing: { fundsRetryMs: 80 } });
  await co.confirm();
  assert.equal(co.state.phase, 'funds');
  const run = co.getFunds();
  await i9Until(() => co.state.phase === 'funds' && co.state.funded && co.state.busy); // waiting before ordering again
  assert.deepEqual(checkoutStatus(co.state), { key: 'checkout.fundedOrdering' });
  assert.ok(checkoutActions(co.state).every((a) => a.id !== 'confirm' || a.disabled), 'no confirm button to press while it retries');
  await run;
  assert.deepEqual(checkoutStatus(co.state), { key: 'checkout.faucetWait', warn: true }, 'only now is the user asked to press confirm again');
  const { STRINGS } = await import('../src/web/pages/room.js');
  for (const l of ['ko', 'en', 'ja']) assert.ok(STRINGS[l]['checkout.fundedOrdering'], `${l} checkout.fundedOrdering`);
});

test('I9 m4: cancel stays available while test USDC is on its way; a late faucet answer orders nothing', async () => {
  const faucet = i9Defer();
  const api = i9Api((m, p) => {
    if (m === 'POST' && p === '/api/orders') throw i9Err('insufficient', 409);
    if (m === 'POST' && p === '/api/faucet') return faucet.promise;
    throw new Error(`unexpected ${m} ${p}`);
  });
  const wallet = i9Wallet();
  const co = createCheckout({ product: I9_PRODUCT, title: 'Voice', api, wallet, timing: { fundsRetryMs: 5 } });
  await co.confirm();
  const run = co.getFunds();
  await i9Until(() => co.state.phase === 'faucet');
  assert.deepEqual(checkoutActions(co.state)[0], { id: 'cancel', disabled: false }, 'cancel is offered during the faucet');
  co.cancel();
  assert.equal(co.state.phase, 'cancelled');
  faucet.resolve({ status: 'confirmed', signature: I9_SIG, amountUnits: 20_000_000 });
  await run;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(co.state.phase, 'cancelled');
  assert.equal(api.count('POST', '/api/orders'), 1, 'no order after the cancel');
  assert.equal(wallet.signed.length, 0);
});

test('I9 m5: "review" on a product whose payment is under way reuses that payment, even when its card was cut from a long log', async () => {
  const { reviewPlan } = await import('../src/web/pages/room.js');
  const co = { active: true, key: 'solumi_wallpaper:7', state: { phase: 'checking' } };
  const card = { id: 7, kind: 'checkout', key: 'solumi_wallpaper:7' };
  assert.equal(reviewPlan(co, [card], () => true), 'show', 'its card is in the log: scroll to it');
  assert.equal(reviewPlan(co, [], () => false), 'reshow', 'cut from the 120-item log: the same controller gets a card again');
  assert.equal(reviewPlan(co, [card], () => false), 'reshow');
  assert.equal(reviewPlan({ ...co, state: { phase: 'slow' } }, [], () => false), 'reshow', 'slow is still that payment');
  assert.equal(reviewPlan({ ...co, state: { phase: 'review' } }, [card], () => true), 'new', 'an untouched card is replaced');
  assert.equal(reviewPlan({ ...co, active: false, state: { phase: 'paid' } }, [card], () => true), 'new');
  assert.equal(reviewPlan(undefined, [], () => false), 'new');
});

test('I9: a card marker id longer than the Worker judges (64) is never read as a card', () => {
  const id64 = 'x'.repeat(64);
  assert.deepEqual(parseReply(`a [[card:${id64}]] b`).cards, [id64]);
  const id72 = 'x'.repeat(72); // the Worker passes a marker this long through as plain text (not judged)
  assert.deepEqual(parseReply(`a [[card:${id72}]] b`).cards, []);
});

test('I9: every error code /api/chat and /api/stt can answer has words in the room (or the shared table)', async () => {
  const { STRINGS } = await import('../src/web/pages/room.js');
  const codes = (src) => [...src.matchAll(/HttpError\(\d{3}, '([a-z_]+)'/g)].map((m) => m[1]);
  const chatSrc = readFileSync(new URL('../src/worker/chat.js', import.meta.url), 'utf8');
  const voiceSrc = readFileSync(new URL('../src/worker/voice.js', import.meta.url), 'utf8');
  const httpSrc = readFileSync(new URL('../src/worker/http.js', import.meta.url), 'utf8');
  const sttSrc = voiceSrc.slice(voiceSrc.indexOf('// ---- stt'));
  const all = new Set([...codes(chatSrc), ...codes(sttSrc), ...codes(httpSrc).filter((c) => ['too_large', 'bad_request'].includes(c))]);
  assert.ok(all.has('too_long') && all.has('stt_failed') && all.has('daily_limit'), [...all].join(','));
  for (const code of all) {
    for (const l of ['ko', 'en', 'ja']) assert.ok(STRINGS[l][`error.${code}`] || SHARED[l][`error.${code}`], `${l} error.${code}`);
  }
});

// R3 (integration of Task M's requests into room.js): the room's reply → speaker path, without a browser.
/** A speaker that only writes down what it was asked, in order. */
function recordingSpeaker() {
  const calls = [];
  return {
    calls,
    say: (text, opts) => calls.push(['say', text, opts]),
    face: (mood) => calls.push(['face', mood]),
  };
}

test('R3 · Task M request 2: a one-sentence reply "좋아요. [[mood:happy]]" is said — its last sentence goes out before the reply lets go', async () => {
  const { replyVoice } = await import('../src/web/pages/room.js');
  const speaker = recordingSpeaker();
  let owner = 'reply-1'; // what chatAbort === abort stands for in room.js send()
  const reply = replyVoice({ speaker, owns: () => owner === 'reply-1', lang: 'ko', voice: () => true });
  // the stream cuts through the marker; nothing follows "좋아요." yet, so no sentence is out while it streams
  reply.push('좋아요. [[mo', '좋아요. [[mo');
  reply.push('od:happy]]', '좋아요. [[mood:happy]]');
  assert.deepEqual(speaker.calls, [['face', 'happy']], 'the mood is handed to the speaker; the sentence waits for the end');
  const out = reply.finish(() => { owner = null; }); // send(): chatAbort = null happens inside letGo
  assert.deepEqual(speaker.calls, [['face', 'happy'], ['say', '좋아요.', { lang: 'ko', voice: true }]]);
  assert.equal(owner, null, 'the reply let go after the flush');
  assert.deepEqual(out, { text: '좋아요.', cards: [], moods: ['happy'] });

  // the old order (let go first, then flush) loses that sentence: what every reply's last sentence went through
  const old = recordingSpeaker();
  let oldOwner = 'reply-2';
  const r2 = replyVoice({ speaker: old, owns: () => oldOwner === 'reply-2', lang: 'ko', voice: () => true });
  r2.push('좋아요. [[mood:happy]]', '좋아요. [[mood:happy]]');
  oldOwner = null;
  r2.finish(() => {});
  assert.deepEqual(old.calls.filter((c) => c[0] === 'say'), [], 'nothing said when the reply no longer owns the speaker');

  // and room.js send() really lets go inside finish(), not before it (review R3 r1 m5: Node catches the old order too)
  const src = readFileSync(new URL('../src/web/pages/room.js', import.meta.url), 'utf8');
  const sendSrc = src.slice(src.indexOf('async function send('), src.indexOf('function finishBot('));
  assert.ok(sendSrc.length > 200, 'send() found in room.js');
  assert.match(sendSrc, /const out = reply\.finish\(\(\) => \{ chatAbort = null; \}\);/, 'send(): chatAbort = null inside reply.finish(), after the last sentence');
  assert.doesNotMatch(sendSrc, /chatAbort = null;\s*(?:\/\/[^\n]*\n\s*)*const out = /, 'send(): no letting go right before the flush (the old order)');
  assert.doesNotMatch(sendSrc, /splitter\.end\(\)/, 'send() leaves the flush to replyVoice');
});

test('R3 · Task M request 1: the reply\'s mood goes to speaker.face (the face leads its sentence), newest once; a replaced reply is silent', async () => {
  const { replyVoice } = await import('../src/web/pages/room.js');
  const speaker = recordingSpeaker();
  let owns = true;
  let voiceOn = true;
  const reply = replyVoice({ speaker, owns: () => owns, lang: 'ja', voice: () => voiceOn });
  let all = '';
  const feed = (chunk) => { all += chunk; reply.push(chunk, all); };
  feed('冬のボイスパックですね！[[mood:happy]]');
  feed('六本収録しました。[[mood:happy]][[mood:surprised]]');
  feed('[[mood:nope]]試聴も');
  voiceOn = false; // sound turned off half way: the next sentences are subtitles only
  feed('できますよ。おやすみ');
  // a sentence goes out once something follows it, so a mood right after it reaches face() first; speech.js then shows
  // that face FACE_LEAD_MS before the sentence is heard
  assert.deepEqual(speaker.calls, [
    ['face', 'happy'],
    ['say', '冬のボイスパックですね！', { lang: 'ja', voice: true }],
    ['face', 'surprised'], // two new moods in one piece: the newest only; an unknown mood is no mood
    ['say', '六本収録しました。', { lang: 'ja', voice: true }],
    ['say', '試聴もできますよ。', { lang: 'ja', voice: false }],
  ]);
  owns = false; // a newer message (or unmount) took the speaker: nothing more from this reply
  feed('ね。[[mood:happy]]');
  const out = reply.finish(() => {});
  assert.equal(speaker.calls.length, 5, 'a replaced reply neither speaks nor changes the face');
  assert.equal(out.text, '冬のボイスパックですね！六本収録しました。試聴もできますよ。おやすみね。');
  // room.js wires the speaker's face to the room's mood → expression (createSpeaker onFace) and hands moods to face()
  const src = readFileSync(new URL('../src/web/pages/room.js', import.meta.url), 'utf8');
  assert.match(src, /createSpeaker\(\{[\s\S]*?onFace: applyMood,[\s\S]*?\}\);/, 'createSpeaker gets onFace: applyMood');
  assert.doesNotMatch(src.slice(src.indexOf('async function send(')), /applyMood\(moods/, 'the stream no longer sets the face itself');
});
