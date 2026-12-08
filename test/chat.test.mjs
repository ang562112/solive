// Task 5: POST /api/chat — the system prompt, the marker filter (Review Focus 4), the DGrid stream, daily caps and the
// conversation log. No network: DGrid is a fake fetch (createApp({ fetch })), D1 is makeD1, the clock is fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSigner } from '@solana/kit';
import { createApp } from '../src/worker/index.js';
import { APOLOGY, CHAT_IDLE_MS, CHAT_START_MS, LIMITS, buildSystem, cardFilter, replyStream } from '../src/worker/chat.js';
import { REPLY_IDLE_MS, REPLY_START_MS } from '../src/web/room/chat.js';
import { utcDay, visitorKey } from '../src/worker/usage.js';
import { makeD1 } from './helpers/d1.mjs';
import { SESSION_SECRET, T0, call, login } from './helpers/worker-env.mjs';

const IP = '203.0.113.7';

/** Worker with a fake upstream: answer(url, init, n) → Response. calls keeps every upstream request. extra = more deps. */
function world(answer = () => sse(['はい!']), extra = {}) {
  const calls = [];
  const db = makeD1({ seed: true });
  const clock = { t: T0 };
  const app = createApp({
    now: () => clock.t,
    sleep: async () => {},
    fetch: async (url, init) => {
      calls.push({ url: String(url), init, body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
      return answer(String(url), init, calls.length);
    },
    ...extra,
  });
  const env = { DB: db, SESSION_SECRET, DGRID_API_KEY: 'test-dgrid-key', CLUSTER: 'devnet' };
  return { app, env, db, calls, clock };
}

/** An Anthropic-format SSE reply whose text arrives in the given pieces. */
function sse(pieces, { error = null } = {}) {
  const events = [
    { type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [] } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...pieces.map((text) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
    ...(error ? [{ type: 'error', error: { type: 'overloaded_error', message: error } }] : []),
    { type: 'content_block_stop', index: 0 },
    { type: 'message_stop' },
  ];
  const raw = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  const bytes = new TextEncoder().encode(raw);
  // hand it over in uneven slices so a line (and a UTF-8 character) is split between reads
  return new Response(new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += 37) c.enqueue(bytes.slice(i, i + 37));
      c.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const chat = (w, body, opts = {}) => call(w, 'POST', '/api/chat', body, { headers: { 'cf-connecting-ip': IP }, ...opts });
const ask = (text, extra = {}) => ({ characterSlug: 'solumi', messages: [{ role: 'user', text }], ...extra });
const usageOf = (w, k) => Number(w.db.sqlite.prepare('SELECT n FROM usage WHERE day = ? AND k = ?').get(utcDay(T0), k)?.n ?? 0);
const setUsage = (w, k, n) => w.db.sqlite.prepare('INSERT OR REPLACE INTO usage (day, k, n) VALUES (?, ?, ?)').run(utcDay(T0), k, n);

async function runFilter(allowed, pieces) {
  const out = [];
  const writer = new WritableStream({ write(c) { out.push(c); } });
  await new ReadableStream({
    start(c) {
      for (const p of pieces) c.enqueue(p);
      c.close();
    },
  }).pipeThrough(cardFilter(new Set(allowed))).pipeTo(writer);
  return out.join('');
}

// ---- cardFilter ----------------------------------------------------------------------------------------------------

test("card filter keeps only this character's ids across chunk splits", async () => {
  const got = await runFilter(['p_voice'], ['안녕 [[ca', 'rd:p_voice]] 그리고 [[card:other]] [[mood:hap', 'py]]']);
  assert.equal(got, '안녕 [[card:p_voice]] 그리고  [[mood:happy]]');
});

test('card filter: unknown moods and junk markers go, one card per reply, a split "[" still joins', async () => {
  assert.equal(await runFilter(['a'], ['x [[mood:angry]] y [[hello]] z']), 'x  y  z');
  assert.equal(await runFilter(['a', 'b'], ['[[card:a]] and [[card:b]] [[card:a]]']), '[[card:a]] and  ');
  // a foreign or made-up id never becomes a card and does not use up the one card
  assert.equal(await runFilter(['a'], ['[[card:other]] x [[ca', 'rd:a]]']), ' x [[card:a]]');
  assert.equal(await runFilter(['a'], ['[[card:A]] [[card:a b]] [[card:]] [[card:a]x]]']), '   ');
  assert.equal(await runFilter(['a'], ['hi [', '[card:a]] [', '[mood:thanks', ']]']), 'hi [[card:a]] [[mood:thanks]]');
  // a stray "[[" before a real marker is only text; the marker after it is still judged
  assert.equal(await runFilter(['a'], ['[[[card:a]]']), '[[[card:a]]');
  assert.equal(await runFilter(['a'], ['[[oops [[card:a]]']), '[[oops [[card:a]]');
});

test('card filter: an unclosed marker longer than 80 characters flows out as text; a cut-off one at the end is dropped', async () => {
  const long = `[[card:${'x'.repeat(90)}`;
  assert.equal(await runFilter(['a'], [long.slice(0, 40), long.slice(40), ' tail']), `${long} tail`);
  assert.equal(await runFilter(['a'], ['bye [[card:a']), 'bye ');
  // a closed bracket over 80 characters is text too (same answer however the pieces were cut)
  const closed = `[[card:${'y'.repeat(90)}]]`;
  assert.equal(await runFilter(['a'], [closed]), closed);
});

test('card filter: when the reply ends inside a marker, only the marker-shaped head is dropped; text after it stays', async () => {
  // e.g. the model broke off mid-marker and the "cut off" line came right after it (review r1 M3)
  assert.equal(await runFilter(['a'], ['bye [[card:a', '…sorry, I got cut off.']), 'bye …sorry, I got cut off.');
  assert.equal(await runFilter(['a'], ['ok [[mo', 'od:hap…']), 'ok …');
  assert.equal(await runFilter(['a'], ['ok [[', ' fine']), 'ok  fine');
  // a "]" right after the open head goes with it (no stray "]" before the cut-off line)
  assert.equal(await runFilter(['a'], ['はい [[card:a]', '…sorry, I got cut off.']), 'はい …sorry, I got cut off.');
});

// The room reads markers with this pattern (src/web/room/chat.js parseReply). Whatever the filter sends, every match
// must be one it judged: an allowed card (at most one) or one of the four moods.
const ROOM_MARKER = /\[\[(card|mood):([A-Za-z0-9_-]{1,80})\]\]/g;
const unjudged = (out, allowed) => {
  const found = [...out.matchAll(ROOM_MARKER)];
  const cards = found.filter((m) => m[1] === 'card');
  const bad = found.filter((m) => (m[1] === 'card' ? !allowed.includes(m[2]) : !['happy', 'surprised', 'thanks', 'thinking'].includes(m[2])));
  return cards.length > 1 ? [...bad, ...cards.slice(1)].map((m) => m[0]) : bad.map((m) => m[0]);
};

test('card filter: text sent earlier and text after a removed marker or a dropped head never join into a marker (review r2-I1)', async () => {
  const cases = [
    // the reply ends inside a marker; "[[card:other_pack]" already went out as text (review r2 table)
    [['a'], ['Sure [[card:other_pack][[x]!'], 'Sure [[card:other_pack]!'],
    [['a'], ['Sure [[card:other_pa', 'ck]', '[[x', ']!'], 'Sure [[card:other_pack]!'],
    [['a', 'b'], ['[[card:a]] and [[card:b][[x]!'], '[[card:a]] and [[card:b]!'],
    [['a'], ['ok [[mood:angry][[x]!'], 'ok [[mood:angry]!'],
    // a marker removed in the middle of the reply sits between two pieces of text that would otherwise join
    [['a'], ['[[ca[[x]]rd:other]]'], '[[ca rd:other]]'],
    [['a'], ['Sure [[card:other_pack][[x]]]!'], 'Sure [[card:other_pack] ]!'],
    [['a'], ['[[card:other_pack[[x]]]]!'], '[[card:other_pack ]]!'],
    [['a'], ['[[[[x]]card:other]]'], '[[ card:other]]'],
    [['a', 'b'], ['[[card:a]] [[card:b[[x]]]] ok'], '[[card:a]] [[card:b ]] ok'],
    [['a'], ['[[mood:angry[', '[x]]]] ok'], '[[mood:angry ]] ok'],
  ];
  for (const [allowed, pieces, want] of cases) {
    const got = await runFilter(allowed, pieces);
    assert.equal(got, want, JSON.stringify(pieces));
    assert.deepEqual(unjudged(got, allowed), [], JSON.stringify(pieces));
  }
});

test('card filter (property): over 3000 bracket-heavy replies, every marker sent was judged and the cut of the pieces does not matter', async () => {
  let seed = 20261207; // fixed: the same replies on every run
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const MARKS = ['[[card:a]]', '[[card:b]]', '[[card:other]]', '[[mood:happy]]', '[[mood:angry]]', '[[x]]'];
  const NOISE = [' ', '!', 'a', '[', ']'];
  for (let n = 0; n < 3000; n++) {
    // 2–8 fragments: the start of a marker, the end of one, a whole one, or a little text — the shapes that can join
    let s = '';
    for (let k = 2 + Math.floor(rand() * 7); k > 0; k--) {
      const m = pick(MARKS);
      const r = rand();
      s += r < 0.3 ? m.slice(0, 1 + Math.floor(rand() * (m.length - 1)))
        : r < 0.6 ? m.slice(1 + Math.floor(rand() * (m.length - 1)))
          : r < 0.8 ? m : pick(NOISE);
    }
    const allowed = rand() < 0.5 ? ['a'] : ['a', 'b'];
    const whole = await runFilter(allowed, [s]);
    assert.deepEqual(unjudged(whole, allowed), [], `${JSON.stringify(s)} → ${JSON.stringify(whole)}`);
    const pieces = [];
    for (let i = 0; i < s.length;) {
      const k = 1 + Math.floor(rand() * 6);
      pieces.push(s.slice(i, i + k));
      i += k;
    }
    assert.equal(await runFilter(allowed, pieces), whole, JSON.stringify(pieces));
  }
});

// ---- buildSystem ---------------------------------------------------------------------------------------------------

test('buildSystem has the character, the 3 active products with "10.00 tUSDC", the rules, and no inactive product', () => {
  const db = makeD1({ seed: true });
  const character = db.sqlite.prepare("SELECT * FROM characters WHERE slug = 'solumi'").get();
  const products = db.sqlite.prepare('SELECT * FROM products WHERE character_id = ? ORDER BY created_at, id').all('solumi');
  const inactive = { ...products[0], id: 'solumi_retired_pack', title_en: 'Retired Pack', price_units: 7_770_000, active: 0 };
  const s = buildSystem(character, [...products, inactive], 'ja');

  for (const id of ['solumi_winter_voice', 'solumi_wallpaper', 'solumi_collection']) assert.ok(s.includes(id), id);
  assert.ok(s.includes('10.00 tUSDC'));
  assert.ok(s.includes('3.00 tUSDC') && s.includes('5.00 tUSDC'));
  assert.ok(s.includes('ソルミ 冬のボイスパック') && s.includes('솔루미 겨울 보이스팩') && s.includes('Solumi Winter Voice Pack'));
  assert.ok(s.includes('voice_pack'));
  assert.ok(s.includes(character.world) && s.includes(character.personality) && s.includes(character.speech_style));
  assert.ok(!s.includes('solumi_retired_pack') && !s.includes('Retired Pack') && !s.includes('7.77'));
  assert.match(s, /\[\[card:<id>\]\]/);
  assert.match(s, /\[\[mood:happy\|surprised\|thanks\|thinking\]\]/);
  // the six rules of the brief, each one by its own words
  assert.match(s, /Only mention products and prices from the list above/);
  assert.match(s, /At most one card per reply/);
  assert.match(s, /Reply in the language the fan writes in/);
  // review I9 r1 m-b: a Japanese reply once named the pack by its Korean title (every title is in the list)
  assert.match(s, /Call a product by its title in the language of your reply: the ko title when you reply in Korean, en in English, ja in Japanese/);
  assert.match(s, /Never use another language's title/);
  assert.match(s, /At most three sentences, short and easy to say out loud/);
  assert.match(s, /Never push them to buy\. Chatting without buying is just as welcome/);
  assert.match(s, /Don't end with an offer or a filler question/);
  assert.match(s, /no proverbs or life lessons/);
});

// Task L (R38): on the live site a Korean line transcribed as Chinese got a Chinese answer ("Reply in the language the
// fan writes in"). Replies are now Korean, English or Japanese only; any other language, or an unclear one, gets the
// visitor's language (the request's lang). The title rule no longer has an "any other language" case.
test('buildSystem R38: replies only in ko/en/ja; another or unclear language → the visitor language; no title rule for others', () => {
  const db = makeD1({ seed: true });
  const character = db.sqlite.prepare("SELECT * FROM characters WHERE slug = 'solumi'").get();
  const products = db.sqlite.prepare('SELECT * FROM products WHERE character_id = ?').all('solumi');
  for (const [lang, name] of [['ko', 'Korean'], ['en', 'English'], ['ja', 'Japanese']]) {
    const s = buildSystem(character, products, lang);
    assert.match(s, /Reply only in Korean, English or Japanese\./);
    assert.match(s, /Reply in the language the fan writes in when it is one of these three/);
    assert.ok(s.includes(`if they write in any other language (Chinese, for one) or you cannot tell which language it is, reply in ${name}.`), lang);
    assert.doesNotMatch(s, /any other language\)/, 'the old "(en for any other language)" title case is gone');
    assert.match(s, /Talk the way "How you talk" describes for the language of your reply/);
  }
  // a bad lang is English, as before
  assert.match(buildSystem(character, products, 'zh'), /cannot tell which language it is, reply in English\./);
});

test('chat R38: a Chinese line ("哦，来啊。") with lang ko → the prompt says to reply in Korean; logged and apologised in ko', async () => {
  const w = world(() => sse(['어서 와요, 오늘도 왔네요.']));
  const res = await chat(w, ask('哦，来啊。', { lang: 'ko' }));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '어서 와요, 오늘도 왔네요.'); // read to the end: the reply is logged when the stream ends
  const system = w.calls[0].body.system;
  assert.ok(system.includes('or you cannot tell which language it is, reply in Korean.'));
  assert.doesNotMatch(system, /looks like/, 'kanji alone names no language');
  assert.deepEqual(w.db.sqlite.prepare('SELECT role, lang FROM messages ORDER BY id').all().map((m) => ({ ...m })), [
    { role: 'user', lang: 'ko' },
    { role: 'assistant', lang: 'ko' },
  ]);
  const w2 = world(() => new Response('{}', { status: 500 }));
  assert.equal(await (await chat(w2, ask('哦，来啊。', { lang: 'ko' }))).text(), APOLOGY.ko.failed);
});

test('chat R38: without a usable lang, kanji alone is not taken for Japanese — the visitor language falls back to English', async () => {
  for (const extra of [{}, { lang: 'zh' }]) {
    const w = world(() => sse(['Come on in.']));
    assert.equal((await chat(w, ask('哦，来啊。', extra))).status, 200);
    assert.ok(w.calls[0].body.system.includes('reply in English.'), JSON.stringify(extra));
    assert.equal(w.db.sqlite.prepare("SELECT lang FROM messages WHERE role = 'user'").get().lang, 'en');
  }
  // kana still says Japanese, Hangul Korean
  const w = world(() => sse(['はい']));
  await chat(w, ask('来てね'));
  assert.equal(w.db.sqlite.prepare("SELECT lang FROM messages WHERE role = 'user'").get().lang, 'ja');
});

test('buildSystem: the "looks like <language>" hint appears only when the script of the message is clear', () => {
  const db = makeD1({ seed: true });
  const character = db.sqlite.prepare("SELECT * FROM characters WHERE slug = 'solumi'").get();
  const products = db.sqlite.prepare('SELECT * FROM products WHERE character_id = ?').all('solumi');
  assert.match(buildSystem(character, products, 'ja', { seen: 'ja' }), /their last message looks like Japanese/);
  assert.match(buildSystem(character, products, 'ja', { seen: 'ko' }), /their last message looks like Korean/);
  for (const s of [buildSystem(character, products, 'en'), buildSystem(character, products, 'ja', { seen: null })]) {
    assert.doesNotMatch(s, /looks like/);
    assert.match(s, /Reply in the language the fan writes in/);
  }
});

// ---- /api/chat -----------------------------------------------------------------------------------------------------

test('chat streams the reply through the filter, calls DGrid with the system prompt, and logs both turns', async () => {
  const w = world(() => sse(['冬のボイスパックは、', '雪の夜のあいさつが入っています。', ' [[card:solumi_win', 'ter_voice]] [[card:other_char_pack]] [[mood:happy]]']));
  const res = await chat(w, ask('冬のボイスパックについて教えて'));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/plain/);
  const text = await res.text();
  assert.equal(text, '冬のボイスパックは、雪の夜のあいさつが入っています。 [[card:solumi_winter_voice]]  [[mood:happy]]');

  assert.equal(w.calls.length, 1);
  const up = w.calls[0];
  assert.equal(up.url, 'https://api.dgrid.ai/v1/messages');
  assert.equal(up.init.headers.authorization, 'Bearer test-dgrid-key');
  assert.equal(up.body.model, 'anthropic/claude-haiku-5.5');
  assert.equal(up.body.stream, true);
  assert.ok(up.body.max_tokens <= 400);
  assert.ok(up.body.system.includes('solumi_winter_voice'));
  assert.deepEqual(up.body.messages, [{ role: 'user', content: '冬のボイスパックについて教えて' }]);

  // one visitor message counted; the IP itself is never stored
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  assert.equal(usageOf(w, `chat:${vk}`), 1);
  assert.equal(usageOf(w, 'chat:all'), 1);
  assert.equal(res.headers.get('x-chat-left'), String(LIMITS.perVisitor - 1));

  const convs = w.db.sqlite.prepare('SELECT * FROM conversations').all();
  assert.equal(convs.length, 1);
  assert.equal(convs[0].character_id, 'solumi');
  assert.equal(convs[0].visitor, vk);
  assert.equal(convs[0].wallet, null);
  const msgs = w.db.sqlite.prepare('SELECT role, text, lang FROM messages ORDER BY id').all();
  assert.deepEqual(msgs.map((m) => ({ ...m })), [
    { role: 'user', text: '冬のボイスパックについて教えて', lang: 'ja' },
    { role: 'assistant', text: '冬のボイスパックは、雪の夜のあいさつが入っています。', lang: 'ja' },
  ]);
  assert.ok(!JSON.stringify(w.db.sqlite.prepare('SELECT * FROM conversations').all()).includes(IP));
});

test('chat: history goes to the model as alternating turns ending with the user; a signed-in visitor is logged by wallet', async () => {
  const w = world(() => sse(['좋아요!']));
  const signer = await generateKeyPairSigner();
  const cookie = await login(w, signer);
  const res = await chat(w, {
    characterSlug: 'solumi',
    lang: 'ko',
    messages: [
      { role: 'assistant', text: '어서 와요.' }, // a leading assistant turn is dropped
      { role: 'user', text: '안녕' },
      { role: 'assistant', text: '안녕하세요! [[card:solumi_wallpaper]]' },
      { role: 'user', text: '배경화면' },
      { role: 'user', text: '얼마예요?' }, // two user turns in a row are joined
    ],
  }, { cookie, headers: { 'cf-connecting-ip': IP } });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '좋아요!');
  assert.deepEqual(w.calls[0].body.messages, [
    { role: 'user', content: '안녕' },
    { role: 'assistant', content: '안녕하세요!' },
    { role: 'user', content: '배경화면\n얼마예요?' },
  ]);
  const conv = w.db.sqlite.prepare('SELECT * FROM conversations').get();
  assert.equal(conv.wallet, signer.address);
  assert.equal(w.db.sqlite.prepare("SELECT text FROM messages WHERE role = 'user'").get().text, '얼마예요?');
});

test('chat: DGrid answering 500 gives an apology stream in the user language (and the message is not counted)', async () => {
  const w = world(() => new Response('{"error":"boom"}', { status: 500 }));
  const res = await chat(w, ask('冬のボイスパックについて教えて'));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/plain/);
  assert.equal(await res.text(), APOLOGY.ja.failed);
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  assert.equal(usageOf(w, `chat:${vk}`), 0);
  assert.equal(usageOf(w, 'chat:all'), 0);

  const w2 = world(() => { throw new TypeError('fetch failed'); });
  const res2 = await chat(w2, ask('hello there'));
  assert.equal(res2.status, 200);
  assert.equal(await res2.text(), APOLOGY.en.failed);

  // an error event in the middle of the stream: what came so far + a short "cut off" line
  const w3 = world(() => sse(['안녕하세요, '], { error: 'overloaded' }));
  const res3 = await chat(w3, ask('안녕'));
  assert.equal(await res3.text(), `안녕하세요, ${APOLOGY.ko.cut}`);
});

test('chat: over the daily cap → 429 (visitor 40, site 2000), DGrid not called', async () => {
  const w = world();
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  setUsage(w, `chat:${vk}`, LIMITS.perVisitor);
  const res = await chat(w, ask('hi'));
  assert.equal(res.status, 429);
  const body = await res.json();
  assert.equal(body.code, 'daily_limit');
  assert.equal(body.reason, 'visitor');
  assert.equal(w.calls.length, 0);
  assert.equal(LIMITS.perVisitor, 40);
  assert.equal(LIMITS.perDay, 2000);

  const w2 = world();
  setUsage(w2, 'chat:all', LIMITS.perDay);
  const res2 = await chat(w2, ask('hi'));
  assert.equal(res2.status, 429);
  assert.equal((await res2.json()).reason, 'site');
  assert.equal(w2.calls.length, 0);
  // the refused visitor keeps the turn for when the site has room
  assert.equal(usageOf(w2, `chat:${vk}`), 0);
});

test('chat: bad input → 400 / 404 / 413, cross-site → 403, no key → 503; nothing reaches DGrid', async () => {
  const w = world();
  assert.equal((await chat(w, { characterSlug: 'solumi', messages: [] })).status, 400);
  assert.equal((await chat(w, { characterSlug: 'solumi', messages: [{ role: 'system', text: 'x' }] })).status, 400);
  assert.equal((await chat(w, { characterSlug: 'solumi', messages: [{ role: 'assistant', text: 'hi' }] })).status, 400);
  assert.equal((await chat(w, ask('a'.repeat(LIMITS.maxChars + 1)))).status, 413);
  assert.equal((await chat(w, { ...ask('hi'), characterSlug: 'nobody' })).status, 404);
  assert.equal((await chat(w, ask('hi'), { origin: 'https://evil.example' })).status, 403);
  const w2 = world();
  delete w2.env.DGRID_API_KEY;
  assert.equal((await chat(w2, ask('hi'))).status, 503);
  assert.equal(w.calls.length + w2.calls.length, 0);
});

// ---- review r1 fixes -----------------------------------------------------------------------------------------------

test('chat: a too-long turn refused earlier (413) stays in the room history but does not block the next message', async () => {
  // the room keeps a refused user turn in its history (historyForServer) and its input allows 600 characters (I1)
  const w = world(() => sse(['はい!']));
  const long = 'あ'.repeat(LIMITS.maxChars + 50);
  const first = await chat(w, ask(long));
  assert.equal(first.status, 413);
  assert.equal((await first.json()).code, 'too_long');

  const next = await chat(w, { characterSlug: 'solumi', messages: [{ role: 'user', text: long }, { role: 'user', text: 'こんにちは' }] });
  assert.equal(next.status, 200);
  assert.equal(await next.text(), 'はい!');
  assert.equal(w.calls.length, 1);
  // the old turn reaches the model cut to the limit, like an old reply
  assert.deepEqual(w.calls[0].body.messages, [{ role: 'user', content: `${'あ'.repeat(LIMITS.maxChars)}\nこんにちは` }]);
  assert.deepEqual(w.db.sqlite.prepare("SELECT text FROM messages WHERE role = 'user'").all().map((r) => r.text), ['こんにちは']);

  // the newest turn is still held to the limit (also when blank turns follow it)
  assert.equal((await chat(w, { characterSlug: 'solumi', messages: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hello' }, { role: 'user', text: long }] })).status, 413);
  assert.equal((await chat(w, { characterSlug: 'solumi', messages: [{ role: 'user', text: long }, { role: 'user', text: '   ' }] })).status, 413);
  assert.equal(w.calls.length, 1);
});

test('chat: the history sent to the model keeps the 4000-character budget, newest first, and starts with a user turn', async () => {
  const w = world(() => sse(['ok']));
  // 14 turns, oldest first: assistant, user, assistant, …, user (i = 13). User turns ~452 characters, assistant 702 → cut to 600.
  const messages = Array.from({ length: 14 }, (_, i) => (i % 2
    ? { role: 'user', text: `${i}:${'u'.repeat(450)}` }
    : { role: 'assistant', text: `${i}:${'a'.repeat(700)}` }));
  const res = await chat(w, { characterSlug: 'solumi', lang: 'en', messages });
  assert.equal(res.status, 200);
  const sent = w.calls[0].body.messages;
  // from the newest: 13 u, 12 a, 11 u, 10 a, 9 u, 8 a, 7 u = 3610; adding 6 a (600) would pass 4000
  assert.deepEqual(sent.map((m) => m.content.split(':')[0]), ['7', '8', '9', '10', '11', '12', '13']);
  assert.deepEqual(sent.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user']);
  assert.ok(sent.reduce((n, m) => n + m.content.length, 0) <= LIMITS.historyChars);
  assert.ok(sent.filter((m) => m.role === 'assistant').every((m) => m.content.length === LIMITS.replyChars));
});

test('chat: an empty reply → the "lost my words" line, not logged as the character, but counted (the call went through)', async () => {
  // review r2 m1: a call that finished with no text was still paid for, so it uses one of the daily turns
  const w = world(() => sse([]));
  const res = await chat(w, ask('冬のボイスパックについて教えて'));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), APOLOGY.ja.empty);
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  assert.equal(usageOf(w, `chat:${vk}`), 1);
  assert.equal(usageOf(w, 'chat:all'), 1);
  assert.equal(res.headers.get('x-chat-left'), String(LIMITS.perVisitor - 1));
  assert.deepEqual(w.db.sqlite.prepare('SELECT role FROM messages').all().map((r) => r.role), ['user']);
});

test('chat: user turns in a row are joined but still kept to the 4000-character budget, newest turn whole (review r2 m3)', async () => {
  const w = world(() => sse(['ok']));
  // 12 user turns of 500 characters in a row (e.g. refused or unanswered ones the room kept): joined, 6011 characters
  const messages = Array.from({ length: 12 }, (_, i) => ({ role: 'user', text: `${String(i).padStart(2, '0')}${'u'.repeat(498)}` }));
  const res = await chat(w, { characterSlug: 'solumi', lang: 'en', messages });
  assert.equal(res.status, 200);
  const sent = w.calls[0].body.messages;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].role, 'user');
  assert.ok(sent[0].content.length <= LIMITS.historyChars, String(sent[0].content.length));
  // whole turns only, oldest dropped first: 500 + 6 × 501 = 3506 fits, a seventh earlier turn would not
  assert.deepEqual(sent[0].content.split('\n').map((t) => t.slice(0, 2)), ['05', '06', '07', '08', '09', '10', '11']);
  assert.ok(sent[0].content.split('\n').every((t) => t.length === 500));
});

test('chat: the model failing on its first event → apology, logged as an error line, not counted, no apology in the log', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const w = world(() => sse([], { error: 'overloaded' }));
  const res = await chat(w, ask('안녕'));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), APOLOGY.ko.failed);
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  assert.equal(usageOf(w, `chat:${vk}`), 0);
  assert.equal(usageOf(w, 'chat:all'), 0);
  assert.deepEqual(w.db.sqlite.prepare('SELECT role FROM messages').all().map((r) => r.role), ['user']);
  const lines = errors.mock.calls.map((c) => c.arguments.join(' '));
  assert.ok(lines.some((l) => /chat: model stream broke/.test(l) && /overloaded_error/.test(l)), lines.join('\n'));
  assert.ok(lines.every((l) => !l.includes('test-dgrid-key')));
});

test('chat: cut off inside a card marker → the text so far + the "cut off" line (the line is not swallowed), counted and logged', async (t) => {
  t.mock.method(console, 'error', () => {});
  const w = world(() => sse(['はい、こちらです。 [[card:solumi_win'], { error: 'overloaded' }));
  const res = await chat(w, ask('冬のボイスパックについて教えて'));
  assert.equal(await res.text(), `はい、こちらです。 ${APOLOGY.ja.cut}`);
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  assert.equal(usageOf(w, `chat:${vk}`), 1);
  // the log keeps what was shown, tidied like every logged reply (no space before "…")
  assert.deepEqual(w.db.sqlite.prepare("SELECT text FROM messages WHERE role = 'assistant'").all().map((r) => r.text), [`はい、こちらです。${APOLOGY.ja.cut}`]);
});

test('chat: the language hint in the prompt follows the script of the message, never a guess (Spanish gets no "English")', async () => {
  const hintOf = async (body) => {
    const w = world(() => sse(['ok']));
    assert.equal((await chat(w, body)).status, 200);
    return /their last message looks like (\w+)/.exec(w.calls[0].body.system)?.[1] ?? null;
  };
  assert.equal(await hintOf(ask('Hola, ¿cómo estás?')), null);
  assert.equal(await hintOf(ask('hello there', { lang: 'ja' })), null);
  assert.equal(await hintOf(ask('你好')), null); // only kanji/hanzi: could be Chinese
  assert.equal(await hintOf(ask('冬のボイスパックについて教えて')), 'Japanese');
  assert.equal(await hintOf(ask('겨울 보이스팩 알려줘', { lang: 'ja' })), 'Korean');
});

// ---- time limits of the model call (Task I9 review r1 I1) -----------------------------------------------------------
// On the real server DGrid once took 24.4 s to start a reply; the old single 25 s limit covered the whole call, body
// included, so a reply starting that late was 0.6 s from being cut. Now: a start limit (until the first piece of text)
// and an idle limit (between pieces). Times below are scaled down (start 1500 ms, idle 500 ms).
// Final review F6: they were start 300 / idle 100 with a header at 220 ms and pieces 60–80 ms apart — 20–80 ms from a
// limit, so a busy machine failed the run now and then ('failed' !== 'done'). Every wait the code must beat now keeps at
// least a third of its limit spare (≥ 250 ms), and the upper bounds only check "it ended, and not by waiting it out".

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A DGrid reply on a clock. Headers after headersMs; then pieces = [[ms after the previous one, text], …]; stall = the
 * stream then goes quiet for ever. honour = the call's signal aborts the headers wait and errors the body, as fetch
 * does (false = an upstream that ignores it).
 */
function timedReply(init, { headersMs = 0, pieces = [], stall = false, honour = true } = {}) {
  const signal = init?.signal;
  const enc = new TextEncoder();
  const ev = (e) => enc.encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  return new Promise((resolve, reject) => {
    const headers = setTimeout(() => {
      let c;
      const body = new ReadableStream({ start(ctrl) { c = ctrl; } });
      if (honour) signal?.addEventListener('abort', () => { try { c.error(signal.reason); } catch { /* closed */ } }, { once: true });
      (async () => {
        try {
          c.enqueue(ev({ type: 'message_start', message: { id: 'msg_t', role: 'assistant', content: [] } }));
          c.enqueue(ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
          for (const [ms, text] of pieces) {
            await wait(ms);
            c.enqueue(ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }));
          }
          if (stall) return;
          c.enqueue(ev({ type: 'content_block_stop', index: 0 }));
          c.enqueue(ev({ type: 'message_stop' }));
          c.close();
        } catch { /* errored by the abort */ }
      })();
      resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    }, headersMs);
    if (honour) signal?.addEventListener('abort', () => { clearTimeout(headers); reject(signal.reason); }, { once: true });
  });
}

const FAST = { startMs: 1500, idleMs: 500 };
/** replyStream over timedReply → { text, how, ms } (or { error, ms } when it throws before streaming). */
async function timedRun(shape, { readGapMs = 0 } = {}) {
  const t0 = Date.now();
  let how = null;
  let stream;
  try {
    stream = await replyStream({ key: 'k', system: 's', messages: [], lang: 'ja', fetchImpl: (_u, init) => timedReply(init, shape), ...FAST, onEnd: (h) => { how = h; } });
  } catch (error) {
    return { error, ms: Date.now() - t0 };
  }
  const reader = stream.getReader();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += value;
    if (readGapMs) await wait(readGapMs);
  }
  return { text, how, ms: Date.now() - t0 };
}

test('chat time limits: a reply that starts late (like the 24.4 s one) is read whole; the limit is on the start, not on the whole reply', async (t) => {
  t.mock.method(console, 'error', () => {});
  // headers at 900 ms and the first word at 1000 ms of the 1500 ms start limit (the real server once sent its first byte
  // at 24.4 s), then the reply keeps coming for another second: the old single limit on the whole call would have cut it
  // after its first word
  const late = await timedRun({ headersMs: 900, pieces: [[100, 'はい、'], [250, '「ソルミ 冬のボイスパック」は'], [250, '冬のあいさつが'], [250, '入っています。'], [250, '10.00 tUSDC です。']] });
  assert.equal(late.how, 'done');
  assert.equal(late.text, 'はい、「ソルミ 冬のボイスパック」は冬のあいさつが入っています。10.00 tUSDC です。');
  assert.ok(late.ms > FAST.startMs, `it ran past the start limit (${late.ms} ms) and still ended well`);
  // a slow reader does not count against the model: pieces waiting in the pipe are not a stall
  const slowReader = await timedRun({ pieces: [[0, 'a'], [0, 'b'], [0, 'c']] }, { readGapMs: FAST.idleMs + 200 });
  assert.deepEqual([slowReader.how, slowReader.text], ['done', 'abc']);
});

test('chat time limits: a stall between pieces → the text so far + the "cut off" line; no first word in time → the "failed" line', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  for (const honour of [true, false]) { // false: an upstream that ignores the abort is still let go
    const cut = await timedRun({ pieces: [[50, 'はい、'], [50, 'こちらです。']], stall: true, honour });
    assert.equal(cut.how, 'cut', `honour ${honour}`);
    assert.equal(cut.text, `はい、こちらです。${APOLOGY.ja.cut}`);
    assert.ok(cut.ms >= FAST.idleMs && cut.ms < 3 * FAST.startMs, `cut by the idle limit (${cut.ms} ms)`);

    const mute = await timedRun({ pieces: [], stall: true, honour }); // headers, then never a word
    assert.deepEqual([mute.how, mute.text], ['failed', APOLOGY.ja.failed]);
    assert.ok(mute.ms >= FAST.startMs - 25 && mute.ms < 3 * FAST.startMs, `the start limit (${mute.ms} ms)`);
  }
  // no headers at all: replyStream throws (chatRoute turns that into the "failed" line, not counted)
  const silent = await timedRun({ headersMs: 2 * FAST.startMs, honour: false });
  assert.equal(silent.error?.name, 'TimeoutError');
  assert.ok(silent.ms >= FAST.startMs - 25 && silent.ms < 2 * FAST.startMs, `gave up at the start limit, not when the headers came (${silent.ms} ms)`);
  const lines = errors.mock.calls.map((c) => c.arguments.join(' '));
  assert.ok(lines.some((l) => /chat: model stream broke \(TimeoutError, after \d+ characters\)/.test(l)), lines.join('\n'));
});

test('chat time limits through /api/chat: late start → whole reply logged and counted; stall → cut, counted; no start → failed, not counted', async (t) => {
  t.mock.method(console, 'error', () => {});
  const fast = { chatStartMs: FAST.startMs, chatIdleMs: FAST.idleMs };
  const vk = await visitorKey(IP, { day: utcDay(T0) });

  const w = world((_u, init) => timedReply(init, { headersMs: 900, pieces: [[100, '冬のボイスパックは、'], [250, '冬のあいさつです。'], [250, ' [[card:solumi_winter_voice]]']] }), fast);
  const res = await chat(w, ask('冬のボイスパックについて教えて'));
  assert.equal(await res.text(), '冬のボイスパックは、冬のあいさつです。 [[card:solumi_winter_voice]]');
  assert.equal(usageOf(w, `chat:${vk}`), 1);
  assert.deepEqual(w.db.sqlite.prepare("SELECT text FROM messages WHERE role = 'assistant'").all().map((r) => r.text), ['冬のボイスパックは、冬のあいさつです。']);

  const w2 = world((_u, init) => timedReply(init, { pieces: [[50, '冬のボイスパックは、']], stall: true }), fast);
  assert.equal(await (await chat(w2, ask('冬のボイスパックについて教えて'))).text(), `冬のボイスパックは、${APOLOGY.ja.cut}`);
  assert.equal(usageOf(w2, `chat:${vk}`), 1);

  const w3 = world((_u, init) => timedReply(init, { pieces: [], stall: true }), fast);
  assert.equal(await (await chat(w3, ask('冬のボイスパックについて教えて'))).text(), APOLOGY.ja.failed);
  assert.equal(usageOf(w3, `chat:${vk}`), 0);

  const w4 = world((_u, init) => timedReply(init, { headersMs: 10 * FAST.startMs }), fast);
  const t0 = Date.now();
  const r4 = await chat(w4, ask('冬のボイスパックについて教えて'));
  assert.equal(await r4.text(), APOLOGY.ja.failed);
  assert.ok(Date.now() - t0 < 3 * FAST.startMs, `did not wait for the headers (${Date.now() - t0} ms)`);
  assert.equal(usageOf(w4, `chat:${vk}`), 0);
});

test('chat time limits: the Worker gives up before the room does, and later than the slowest start seen on the real server', () => {
  assert.ok(CHAT_START_MS > 24_400 + 5_000, `start ${CHAT_START_MS} ms leaves room over the 24.4 s seen on 12-07`);
  assert.ok(CHAT_START_MS + 5_000 <= REPLY_START_MS, `Worker start ${CHAT_START_MS} < room start ${REPLY_START_MS} (her "failed" line arrives first)`);
  assert.ok(CHAT_IDLE_MS + 5_000 <= REPLY_IDLE_MS, `Worker idle ${CHAT_IDLE_MS} < room idle ${REPLY_IDLE_MS} (her "cut off" line arrives first)`);
});

test('chat logs (FU 1, R36): a failing log write, model call or stream leaves the kind of error only — never its message', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const LEAK = 'https://devnet.helius-rpc.com/?api-key=SECRET';
  // D1 refusing every message insert, with a message that carries a URL (any upstream text would do)
  const w = world(() => sse(['はい!']));
  const db = w.env.DB;
  w.env.DB = new Proxy(db, {
    get(target, prop) {
      if (prop !== 'prepare') return Reflect.get(target, prop);
      return (sql) => {
        if (!/INSERT INTO messages/.test(sql)) return target.prepare(sql);
        const refuse = { bind: () => refuse, run: async () => { throw new Error(`D1_ERROR: write failed ${LEAK}`, { cause: new Error(LEAK) }); } };
        return refuse;
      };
    },
  });
  const res = await chat(w, ask('冬のボイスパックについて教えて'));
  assert.equal(await res.text(), 'はい!'); // the log never breaks the reply
  // the model call and the stream failing with the URL in their text
  await (await chat(world(() => { throw new TypeError(`fetch failed ${LEAK}`); }), ask('hello there'))).text();
  await (await chat(world(() => sse(['안녕하세요, '], { error: `overloaded ${LEAK}` })), ask('안녕'))).text();

  const lines = errors.mock.calls.map((c) => c.arguments.map(String).join(' '));
  assert.ok(lines.every((l) => !l.includes('api-key') && !l.includes('SECRET') && !l.includes('helius') && !l.includes('write failed')), lines.join('\n'));
  assert.equal(lines.filter((l) => l === 'chat: log failed (Error)').length, 2, lines.join('\n')); // the user turn and the reply
  assert.ok(lines.includes('chat: model call failed (TypeError)'), lines.join('\n'));
  assert.ok(lines.some((l) => /^chat: model stream broke \(Error overloaded_error, after \d+ characters\)$/.test(l)), lines.join('\n'));
});
