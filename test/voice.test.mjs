// Task 5: POST /api/tts (ElevenLabs with-timestamps) and POST /api/stt (Scribe).
// Task I9 (R29): models eleven_v4_turbo → eleven_v3 → eleven_flash_v2_5 (v4_turbo measured ~3× faster than v3 for the
// same sentence in ko/en/ja, same voice id, alignment included — task-I9-report.md).
// No network: ElevenLabs is a fake fetch (createApp({ fetch })), D1 is makeD1, the clock is fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/worker/index.js';
import {
  SHORT_SPEECH_S, SHORT_WORDS, STT_MIN_LANG_PROB, STT_MODEL, STT_TOTAL_MS, TTS_LIMITS, STT_LIMITS, TTS_MODELS, TTS_TIMEOUT_MS,
  countWords, isShortSpeech, isoLang, readAgainWhy, wantsSecondReading,
} from '../src/worker/voice.js';
import { utcDay, visitorKey } from '../src/worker/usage.js';
import { makeD1 } from './helpers/d1.mjs';
import { BASE, SESSION_SECRET, T0, call } from './helpers/worker-env.mjs';

const IP = '198.51.100.23';
const VOICE = 'voice_takaki_test';

function world(answer) {
  const calls = [];
  const db = makeD1({ seed: true });
  const app = createApp({
    now: () => T0,
    sleep: async () => {},
    fetch: async (url, init) => {
      calls.push({ url: String(url), init, body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
      return answer(String(url), init, calls.length);
    },
  });
  const env = { DB: db, SESSION_SECRET, ELEVENLABS_API_KEY: 'test-eleven-key', ELEVENLABS_VOICE_ID: VOICE, CLUSTER: 'devnet' };
  return { app, env, db, calls };
}

const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const usageOf = (w, k) => Number(w.db.sqlite.prepare('SELECT n FROM usage WHERE day = ? AND k = ?').get(utcDay(T0), k)?.n ?? 0);
const setUsage = (w, k, n) => w.db.sqlite.prepare('INSERT OR REPLACE INTO usage (day, k, n) VALUES (?, ?, ?)').run(utcDay(T0), k, n);

function alignmentFor(text) {
  const characters = Array.from(text);
  return {
    characters,
    character_start_times_seconds: characters.map((_, i) => i * 0.1),
    character_end_times_seconds: characters.map((_, i) => (i + 1) * 0.1),
  };
}
const MP3_B64 = Buffer.from('ID3-fake-mp3-bytes').toString('base64');
const ttsOk = (text) => jsonRes({ audio_base64: MP3_B64, alignment: alignmentFor(text), normalized_alignment: alignmentFor(text) });

const tts = (w, body, opts = {}) => call(w, 'POST', '/api/tts', body, { headers: { 'cf-connecting-ip': IP }, ...opts });

function stt(w, bytes, { type = 'audio/webm', origin = BASE, hint = null } = {}) {
  const headers = { 'content-type': type, 'cf-connecting-ip': IP };
  if (origin) headers.origin = origin;
  const url = `${BASE}/api/stt${hint ? `?hint=${encodeURIComponent(hint)}` : ''}`;
  return w.app.fetch(new Request(url, { method: 'POST', headers, body: bytes }), w.env, { waitUntil() {}, passThroughOnException() {} });
}
const audio = (n = 4000) => Uint8Array.from({ length: n }, (_, i) => (i * 7) % 256);

// ---- tts -----------------------------------------------------------------------------------------------------------

test('tts: model order is eleven_v4_turbo → eleven_v3 → eleven_flash_v2_5, and the whole chain ends before the room gives up (30 s)', () => {
  assert.deepEqual([...TTS_MODELS], ['eleven_v4_turbo', 'eleven_v3', 'eleven_flash_v2_5']);
  const chain = TTS_MODELS.reduce((n, m) => n + TTS_TIMEOUT_MS[m], 0);
  assert.ok(TTS_MODELS.every((m) => TTS_TIMEOUT_MS[m] > 0), 'every model has its own time limit');
  // src/web/room/speech.js postTts waits 30 s by default: the last model must still get its turn inside that
  assert.ok(chain < 30_000, `${chain} ms of model time limits`);
});

test('tts: eleven_v4_turbo answering 400 → eleven_v3 (stability 0.5); both refusing → eleven_flash_v2_5, whose alignment is returned', async () => {
  const text = '冬のボイスパックには、雪の夜のあいさつが入っています。';
  const w1 = world((url, init) => (JSON.parse(init.body).model_id === 'eleven_v4_turbo' ? jsonRes({ detail: { status: 'invalid' } }, 400) : ttsOk(text)));
  const r1 = await tts(w1, { characterSlug: 'solumi', text, lang: 'ja' });
  assert.equal(r1.status, 200);
  assert.deepEqual(w1.calls.map((c) => c.body.model_id), ['eleven_v4_turbo', 'eleven_v3']);
  assert.equal(w1.calls[0].body.voice_settings, undefined, 'v4_turbo uses the voice as it is');
  assert.deepEqual(w1.calls[1].body.voice_settings, { stability: 0.5 }, 'v3 takes 0 / 0.5 / 1 only');
  assert.equal(r1.headers.get('x-tts-model'), 'eleven_v3');

  const w = world((url, init) => (JSON.parse(init.body).model_id !== 'eleven_flash_v2_5' ? jsonRes({ detail: { status: 'invalid' } }, 400) : ttsOk(text)));
  const res = await tts(w, { characterSlug: 'solumi', text, lang: 'ja' });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(w.calls.length, 3);
  assert.deepEqual(w.calls.map((c) => c.body.model_id), ['eleven_v4_turbo', 'eleven_v3', 'eleven_flash_v2_5']);
  for (const c of w.calls) {
    assert.equal(c.url, `https://api.elevenlabs.io/v1/text-to-speech/${VOICE}/with-timestamps?output_format=mp3_44100_128`);
    assert.equal(c.init.headers['xi-api-key'], 'test-eleven-key');
    assert.equal(c.body.text, text);
    assert.equal(c.body.language_code, 'ja');
  }
  assert.equal(res.headers.get('x-tts-model'), 'eleven_flash_v2_5');
  assert.equal(out.audioB64, MP3_B64);
  assert.deepEqual(Object.keys(out.alignment).sort(), ['character_end_times_seconds', 'character_start_times_seconds', 'characters']);
  assert.equal(out.alignment.characters.length, Array.from(text).length);
});

test('tts: eleven_v4_turbo works → one call, mp3 + alignment; markers never reach the voice; counted 1 for visitor and site', async () => {
  const w = world((url, init) => ttsOk(JSON.parse(init.body).text));
  const res = await tts(w, { characterSlug: 'solumi', text: '안녕하세요! [[mood:happy]] 반가워요.', lang: 'ko' });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(w.calls.length, 1);
  assert.equal(w.calls[0].body.model_id, 'eleven_v4_turbo');
  assert.equal(w.calls[0].body.text, '안녕하세요! 반가워요.');
  assert.equal(res.headers.get('x-tts-model'), 'eleven_v4_turbo');
  assert.ok(out.audioB64.length > 0);
  assert.equal(out.alignment.characters.join(''), '안녕하세요! 반가워요.');
  assert.equal(out.alignment.character_start_times_seconds.length, out.alignment.characters.length);
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  assert.equal(usageOf(w, `tts:${vk}`), 1);
  assert.equal(usageOf(w, 'tts:all'), 1);
});

test('tts: the language comes from the text when its script is clear (Japanese text with lang ko → ja)', async () => {
  const w = world((url, init) => ttsOk(JSON.parse(init.body).text));
  await tts(w, { characterSlug: 'solumi', text: 'こんばんは、ソルミです。', lang: 'ko' });
  assert.equal(w.calls[0].body.language_code, 'ja');
});

test('tts: 401 characters → 413, no call and nothing counted', async () => {
  const w = world(() => ttsOk('x'));
  const res = await tts(w, { characterSlug: 'solumi', text: 'あ'.repeat(401), lang: 'ja' });
  assert.equal(res.status, 413);
  assert.equal((await res.json()).code, 'too_long');
  assert.equal(w.calls.length, 0);
  assert.equal(usageOf(w, 'tts:all'), 0);
  // exactly 400 is fine
  assert.equal((await tts(w, { characterSlug: 'solumi', text: 'あ'.repeat(400), lang: 'ja' })).status, 200);
});

test('tts: every model failing → 502 and the use is given back; empty text 400; unknown character 404', async () => {
  const w = world(() => jsonRes({ detail: 'down' }, 503));
  const res = await tts(w, { characterSlug: 'solumi', text: 'hello', lang: 'en' });
  assert.equal(res.status, 502);
  assert.equal(w.calls.length, 3);
  assert.equal(usageOf(w, 'tts:all'), 0);
  assert.equal((await tts(w, { characterSlug: 'solumi', text: '   ', lang: 'en' })).status, 400);
  assert.equal((await tts(w, { characterSlug: 'nobody', text: 'hi', lang: 'en' })).status, 404);
});

test("tts: a character whose voice_key is not 'default' is refused; caps 60 / 3000 → 429", async () => {
  const w = world((url, init) => ttsOk(JSON.parse(init.body).text));
  w.db.sqlite.prepare("UPDATE characters SET voice_key = 'someone_else' WHERE slug = 'solumi'").run();
  const res = await tts(w, { characterSlug: 'solumi', text: 'hi', lang: 'en' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'voice_unavailable');
  assert.equal(w.calls.length, 0);

  assert.equal(TTS_LIMITS.perVisitor, 60);
  assert.equal(TTS_LIMITS.perDay, 3000);
  const w2 = world((url, init) => ttsOk(JSON.parse(init.body).text));
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  setUsage(w2, `tts:${vk}`, 60);
  assert.equal((await tts(w2, { characterSlug: 'solumi', text: 'hi', lang: 'en' })).status, 429);
  const w3 = world((url, init) => ttsOk(JSON.parse(init.body).text));
  setUsage(w3, 'tts:all', 3000);
  assert.equal((await tts(w3, { characterSlug: 'solumi', text: 'hi', lang: 'en' })).status, 429);
  assert.equal(w2.calls.length + w3.calls.length, 0);
});

// ---- stt -----------------------------------------------------------------------------------------------------------

test("stt: Scribe answering language_code 'jpn' → {text, lang:'ja'}; multipart with the Scribe model and the audio", async () => {
  const w = world(() => jsonRes({ language_code: 'jpn', language_probability: 0.98, text: ' 冬のボイスパックについて教えて ', words: [] }));
  const res = await stt(w, audio());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { text: '冬のボイスパックについて教えて', lang: 'ja' });
  assert.equal(w.calls.length, 1);
  const c = w.calls[0];
  assert.equal(c.url, 'https://api.elevenlabs.io/v1/speech-to-text');
  assert.equal(c.init.method, 'POST');
  assert.equal(c.init.headers['xi-api-key'], 'test-eleven-key');
  assert.ok(c.body instanceof FormData);
  assert.equal(c.body.get('model_id'), STT_MODEL);
  const file = c.body.get('file');
  assert.equal(file.size, 4000);
  assert.equal(file.type, 'audio/webm');
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  assert.equal(usageOf(w, `stt:${vk}`), 1);
});

test('stt: language codes map to two letters (kor → ko, eng → en, en → en, unknown kept)', () => {
  assert.equal(isoLang('kor'), 'ko');
  assert.equal(isoLang('eng'), 'en');
  assert.equal(isoLang('jpn'), 'ja');
  assert.equal(isoLang('en'), 'en');
  assert.equal(isoLang('cmn'), 'zh');
  assert.equal(isoLang('xyz'), 'xyz');
  assert.equal(isoLang(''), null);
  assert.equal(isoLang(undefined), null);
});

test('stt: audio/mp4 accepted; wrong type 415; over 1.5 MB 413; tiny 400; cap 40 → 429; upstream down → 502 and given back', async () => {
  const w = world(() => jsonRes({ language_code: 'kor', text: '안녕' }));
  const r1 = await stt(w, audio(), { type: 'audio/mp4' });
  assert.equal(r1.status, 200);
  assert.deepEqual(await r1.json(), { text: '안녕', lang: 'ko' });
  assert.equal(w.calls[0].body.get('file').type, 'audio/mp4');
  assert.equal((await stt(w, audio(), { type: 'text/plain' })).status, 415);
  assert.equal((await stt(w, audio(1_500_001))).status, 413);
  assert.equal((await stt(w, audio(100))).status, 400);
  assert.equal((await stt(w, audio(), { origin: 'https://evil.example' })).status, 403);
  assert.equal(w.calls.length, 1);

  assert.equal(STT_LIMITS.perVisitor, 40);
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  const w2 = world(() => jsonRes({ language_code: 'kor', text: '안녕' }));
  setUsage(w2, `stt:${vk}`, 40);
  assert.equal((await stt(w2, audio())).status, 429);
  assert.equal(w2.calls.length, 0);

  const w3 = world(() => jsonRes({ detail: 'nope' }, 500));
  assert.equal((await stt(w3, audio())).status, 502);
  assert.equal(usageOf(w3, `stt:${vk}`), 0);
});

test('tts: a model answering 200 without any alignment → the next one (v4_turbo → v3 → flash), whose alignment is returned', async () => {
  const text = 'こんばんは、ソルミです。';
  const w = world((url, init) => (JSON.parse(init.body).model_id !== 'eleven_flash_v2_5' ? jsonRes({ audio_base64: MP3_B64 }) : ttsOk(text)));
  const res = await tts(w, { characterSlug: 'solumi', text, lang: 'ja' });
  assert.equal(res.status, 200);
  assert.deepEqual(w.calls.map((c) => c.body.model_id), ['eleven_v4_turbo', 'eleven_v3', 'eleven_flash_v2_5']);
  assert.equal(res.headers.get('x-tts-model'), 'eleven_flash_v2_5');
  assert.equal((await res.json()).alignment.characters.join(''), text);
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  assert.equal(usageOf(w, `tts:${vk}`), 1);
});

// ---- stt: a second reading in the language of the talk (Task L, ruling R38) ---------------------------------------
// The live case (D1, 12-07 23:04 KST): a Korean "어, 와 봐" came back from Scribe as Chinese "哦，来啊。" (zho), and the
// character answered in Chinese. The room now sends ?hint=<language of the talk>; a language outside ko/en/ja, or an
// unsure one other than the hint, is read once more with language_code = the hint.

const scribeSaid = (language_code, text, language_probability = 0.9) => jsonRes({ language_code, language_probability, text, words: [] });

test('stt R38: Scribe hears Chinese (zho) with ?hint=ko → read again with language_code kor → the Korean text, lang ko; 2 uses', async () => {
  const w = world((url, init, n) => (n === 1 ? scribeSaid('zho', '哦，来啊。', 0.62) : scribeSaid('kor', '어, 와 봐.', 1)));
  const res = await stt(w, audio(), { hint: 'ko' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { text: '어, 와 봐.', lang: 'ko' });
  assert.equal(res.headers.get('x-stt-reread'), 'ko');
  assert.equal(w.calls.length, 2);
  assert.equal(w.calls[0].body.get('language_code'), null, 'the first reading lets Scribe find the language');
  assert.equal(w.calls[1].body.get('language_code'), 'kor', 'ISO 639-3, the form Scribe answers with');
  for (const c of w.calls) {
    assert.equal(c.body.get('model_id'), STT_MODEL);
    assert.equal(c.body.get('file').size, 4000);
    assert.equal(c.body.get('tag_audio_events'), 'false');
  }
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  assert.equal(usageOf(w, `stt:${vk}`), 2, 'the second reading is one more use');
  assert.equal(usageOf(w, 'stt:all'), 2);

  // the same for en and ja
  for (const [hint, code] of [['en', 'eng'], ['ja', 'jpn']]) {
    const w2 = world((url, init, n) => (n === 1 ? scribeSaid('spa', 'hola') : scribeSaid(code, 'hello')));
    assert.equal((await (await stt(w2, audio(), { hint })).json()).lang, hint);
    assert.equal(w2.calls[1].body.get('language_code'), code);
  }
});

test('stt R38: no hint → no second reading; lang is still one of ko/en/ja (Chinese text has no clear script → en)', async () => {
  const w = world(() => scribeSaid('zho', '哦，来啊。', 0.62));
  const res = await stt(w, audio());
  assert.deepEqual(await res.json(), { text: '哦，来啊。', lang: 'en' });
  assert.equal(w.calls.length, 1);
  assert.equal(res.headers.get('x-stt-reread'), null);
  // a bad hint is no hint
  const w2 = world(() => scribeSaid('zho', '哦，来啊。', 0.62));
  assert.equal((await (await stt(w2, audio(), { hint: 'zh' })).json()).lang, 'en');
  assert.equal(w2.calls.length, 1);
  // a Scribe language outside the three with Hangul text and no hint: the script decides
  const w3 = world(() => scribeSaid('xyz', '안녕', 0.4));
  assert.equal((await (await stt(w3, audio())).json()).lang, 'ko');
});

test('stt R38: the second reading fails too → the first text with lang = the hint; its use is given back', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  // HTTP error
  const w = world((url, init, n) => (n === 1 ? scribeSaid('zho', '哦，来啊。', 0.62) : jsonRes({ detail: { message: `key test-eleven-key ${VOICE}` } }, 500)));
  const res = await stt(w, audio(), { hint: 'ko' });
  assert.equal(res.status, 200, 'the first reading went through: no error for the visitor');
  assert.deepEqual(await res.json(), { text: '哦，来啊。', lang: 'ko' });
  assert.equal(res.headers.get('x-stt-reread'), 'no');
  assert.equal(w.calls.length, 2, 'only once more, never a third time');
  assert.equal(usageOf(w, `stt:${vk}`), 1);
  assert.equal(usageOf(w, 'stt:all'), 1);
  const lines = errors.mock.calls.map((c) => c.arguments.map(String).join(' '));
  assert.deepEqual(lines, [`stt: ${STT_MODEL} second reading HTTP 500`]);
  assert.deepEqual(leaks(lines), []);

  // still a language outside the three: its text is used (it was read in the hint), lang = the hint, no third call
  const w2 = world((url, init, n) => (n === 1 ? scribeSaid('zho', '哦，来啊。', 0.62) : scribeSaid('zho', '어 와 봐', 0.3)));
  assert.deepEqual(await (await stt(w2, audio(), { hint: 'ko' })).json(), { text: '어 와 봐', lang: 'ko' });
  assert.equal(w2.calls.length, 2);
  assert.equal(usageOf(w2, `stt:${vk}`), 2);

  // the second reading hears nothing: the first text stays
  const w3 = world((url, init, n) => (n === 1 ? scribeSaid('zho', '哦，来啊。', 0.62) : scribeSaid('kor', '   ', 1)));
  assert.deepEqual(await (await stt(w3, audio(), { hint: 'ko' })).json(), { text: '哦，来啊。', lang: 'ko' });
  assert.equal(w3.calls.length, 2);
});

test(`stt R38: low confidence — another language under ${STT_MIN_LANG_PROB} is read again in the hint; a sure one or the hint's own is not`, async () => {
  const run = async (first, hint) => {
    const w = world((url, init, n) => (n === 1 ? first : scribeSaid('kor', '어, 와 봐.', 1)));
    const out = await (await stt(w, audio(), { hint })).json();
    return { calls: w.calls.length, ...out };
  };
  // unsure English for a Korean talk → read again in Korean
  assert.deepEqual(await run(scribeSaid('eng', 'oh come on', 0.31), 'ko'), { calls: 2, text: '어, 와 봐.', lang: 'ko' });
  // Scribe answers a forced reading with the forced code (kor, 1) even when it keeps the English words (a real call,
  // 12-07): the script of the text decides, so a visitor who switched to English is not held in Korean
  const w = world((url, init, n) => (n === 1 ? scribeSaid('eng', 'Can you tell me about the winter voice pack?', 0.31) : scribeSaid('kor', 'Can you tell me about the winter voice pack?', 1)));
  assert.deepEqual(await (await stt(w, audio(), { hint: 'ko' })).json(), { text: 'Can you tell me about the winter voice pack?', lang: 'en' });
  assert.equal(w.calls.length, 2);
  // sure English: the visitor switched language — kept (a sentence: a short one is R43's, read again below)
  const LONG = 'Can you tell me about the winter voice pack, please?';
  assert.deepEqual(await run(scribeSaid('eng', LONG, 0.93), 'ko'), { calls: 1, text: LONG, lang: 'en' });
  // exactly the limit is sure enough
  assert.equal((await run(scribeSaid('eng', LONG, STT_MIN_LANG_PROB), 'ko')).calls, 1);
  // unsure, but the same language as the hint: a second reading would hear the same
  assert.deepEqual(await run(scribeSaid('kor', '어 와 봐', 0.2), 'ko'), { calls: 1, text: '어 와 봐', lang: 'ko' });
  // no probability in the answer: only a language outside the three (or a short utterance, R43) triggers it
  assert.equal((await run(jsonRes({ language_code: 'eng', text: LONG }), 'ko')).calls, 1);
  // nothing heard: nothing to read again
  assert.deepEqual(await run(scribeSaid('zho', '', 0.1), 'ko'), { calls: 1, text: '', lang: 'ko' });

  assert.equal(wantsSecondReading({ text: 'x', lang: 'zh', prob: 0.99 }, 'ja'), true);
  assert.equal(wantsSecondReading({ text: 'x', lang: 'zh', prob: 0.99 }, null), false);
  assert.equal(wantsSecondReading({ text: 'x', lang: null, prob: null }, 'en'), true);
});

// ---- R43: a short utterance in another language than the hint is read again in the hint ------------------------------

/** Scribe's word list for a text spoken from 0.3 s to endS (spaces between, like Scribe's own). */
function wordsFor(text, endS) {
  const parts = text.split(' ');
  const step = (endS - 0.3) / parts.length;
  const out = [];
  parts.forEach((w, i) => {
    if (i) out.push({ text: ' ', type: 'spacing', start: 0.3 + i * step, end: 0.3 + i * step });
    out.push({ text: w, type: 'word', start: 0.3 + i * step, end: 0.3 + (i + 1) * step });
  });
  return out;
}
const scribeTimed = (language_code, text, language_probability, endS) => jsonRes({ language_code, language_probability, text, words: wordsFor(text, endS) });

test('stt R43: "어, 와 봐" heard as sure English (eng 0.92 "Oh, wow, wow.") with ?hint=ko → read again with language_code kor', async () => {
  const w = world((url, init, n) => (n === 1 ? scribeTimed('eng', 'Oh, wow, wow.', 0.92, 1.4) : scribeTimed('kor', '어, 와 봐.', 1, 1.4)));
  const res = await stt(w, audio(), { hint: 'ko' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { text: '어, 와 봐.', lang: 'ko' });
  assert.equal(res.headers.get('x-stt-reread'), 'ko');
  assert.equal(w.calls.length, 2);
  assert.equal(w.calls[0].body.get('language_code'), null);
  assert.equal(w.calls[1].body.get('language_code'), 'kor', 'the same ISO 639-3 form as the R38 reading');
  // without word times the words decide: 3 words is short
  const w2 = world((url, init, n) => (n === 1 ? scribeSaid('eng', 'Oh, wow, wow.', 0.92) : scribeSaid('kor', '어, 와 봐.', 1)));
  assert.deepEqual(await (await stt(w2, audio(), { hint: 'ko' })).json(), { text: '어, 와 봐.', lang: 'ko' });
  assert.equal(w2.calls[1].body.get('language_code'), 'kor');
  // en / ja hints the same way
  const w3 = world((url, init, n) => (n === 1 ? scribeTimed('kor', '오케이', 0.88, 0.9) : scribeTimed('eng', 'Okay.', 1, 0.9)));
  assert.deepEqual(await (await stt(w3, audio(), { hint: 'en' })).json(), { text: 'Okay.', lang: 'en' });
  assert.equal(w3.calls[1].body.get('language_code'), 'eng');
  const w4 = world((url, init, n) => (n === 1 ? scribeTimed('kor', '하이', 0.9, 0.8) : scribeTimed('jpn', 'はい', 1, 0.8)));
  assert.deepEqual(await (await stt(w4, audio(), { hint: 'ja' })).json(), { text: 'はい', lang: 'ja' });
  assert.equal(w4.calls[1].body.get('language_code'), 'jpn');
});

test('stt R43: a long English sentence with ?hint=ko is not read again (the visitor switched language)', async () => {
  const LONG = 'Could you tell me a little more about the winter voice pack and what it sounds like?';
  const w = world(() => scribeTimed('eng', LONG, 0.95, 4.6));
  const res = await stt(w, audio(), { hint: 'ko' });
  assert.deepEqual(await res.json(), { text: LONG, lang: 'en' });
  assert.equal(w.calls.length, 1);
  assert.equal(res.headers.get('x-stt-reread'), null);
  // the same language as the hint, short or not: never read again
  const w2 = world(() => scribeTimed('kor', '네', 0.99, 0.5));
  assert.deepEqual(await (await stt(w2, audio(), { hint: 'ko' })).json(), { text: '네', lang: 'ko' });
  assert.equal(w2.calls.length, 1);
  // no hint: nothing to read it again in
  const w3 = world(() => scribeTimed('eng', 'Oh, wow, wow.', 0.92, 1.4));
  assert.deepEqual(await (await stt(w3, audio())).json(), { text: 'Oh, wow, wow.', lang: 'en' });
  assert.equal(w3.calls.length, 1);
});

test('stt R43: at most one second reading per request — an empty or still-English second reading keeps to two calls', async () => {
  // the second reading hears nothing: the first text, lang = the hint
  const w = world((url, init, n) => (n === 1 ? scribeTimed('eng', 'Oh, wow, wow.', 0.92, 1.4) : scribeSaid('kor', '', 1)));
  assert.deepEqual(await (await stt(w, audio(), { hint: 'ko' })).json(), { text: 'Oh, wow, wow.', lang: 'ko' });
  assert.equal(w.calls.length, 2);
  // the second reading is short English again: used as it is, never a third call
  const w2 = world((url, init, n) => (n === 1 ? scribeTimed('eng', 'Oh, wow, wow.', 0.92, 1.4) : scribeTimed('eng', 'Oh wow.', 0.9, 1.4)));
  assert.deepEqual(await (await stt(w2, audio(), { hint: 'ko' })).json(), { text: 'Oh wow.', lang: 'ko' });
  assert.equal(w2.calls.length, 2);
  // outside the three AND short: one reason, one second reading
  const w3 = world((url, init, n) => (n === 1 ? scribeTimed('zho', '哦，来啊。', 0.62, 1.1) : scribeTimed('kor', '어, 와 봐.', 1, 1.1)));
  assert.equal((await (await stt(w3, audio(), { hint: 'ko' })).json()).text, '어, 와 봐.');
  assert.equal(w3.calls.length, 2);
});

test('R43 rule: short = at most 2 s of speech (word times) or at most 3 words; one place decides why it is read again', () => {
  assert.equal(SHORT_SPEECH_S, 2);
  assert.equal(SHORT_WORDS, 3);
  assert.equal(countWords('Oh, wow, wow.'), 3);
  assert.equal(countWords('어, 와 봐'), 3);
  assert.equal(countWords('はい'), 1);
  assert.equal(countWords('冬のボイスパックについて教えてください'), 10, 'kana/kanji without spaces: about 2 characters a word');
  assert.equal(countWords(' ... '), 0);
  assert.equal(isShortSpeech({ speechS: 1.8, words: 9 }), true, 'a fast sentence under 2 s');
  assert.equal(isShortSpeech({ speechS: 2.4, words: 3 }), true, '3 words');
  assert.equal(isShortSpeech({ speechS: 3.1, words: 6 }), false);
  assert.equal(isShortSpeech({ speechS: null, words: 4 }), false);
  const heard = (lang, prob, speechS, words) => ({ text: 'x', lang, prob, speechS, words });
  assert.equal(readAgainWhy(heard('zh', 0.99, 5, 9), 'ko'), 'outside');
  assert.equal(readAgainWhy(heard('en', 0.92, 1.4, 3), 'ko'), 'short');
  assert.equal(readAgainWhy(heard('en', 0.31, 4, 9), 'ko'), 'unsure');
  assert.equal(readAgainWhy(heard('en', 0.95, 4, 9), 'ko'), null);
  assert.equal(readAgainWhy(heard('ko', 0.2, 1, 1), 'ko'), null);
  assert.equal(readAgainWhy(heard('en', 0.92, 1.4, 3), null), null);
  assert.equal(readAgainWhy({ text: '', lang: 'en', prob: 0.9, speechS: 0.5, words: 0 }, 'ko'), null);
});

test('stt R38: no use left for the second reading → none is made, the first text with lang = the hint', async () => {
  const vk = await visitorKey(IP, { day: utcDay(T0) });
  const w = world(() => scribeSaid('zho', '哦，来啊。', 0.62));
  setUsage(w, `stt:${vk}`, STT_LIMITS.perVisitor - 1); // the first reading is the visitor's last one today
  const res = await stt(w, audio(), { hint: 'ja' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { text: '哦，来啊。', lang: 'ja' });
  assert.equal(w.calls.length, 1);
  assert.equal(usageOf(w, `stt:${vk}`), STT_LIMITS.perVisitor);
  assert.equal(usageOf(w, 'stt:all'), 1);
  // both readings fit inside the room's 30 s wait for /api/stt (src/web/room/mic.js transcribe)
  assert.ok(STT_TOTAL_MS < 30_000);
});

// ---- logs (final review F4) ----------------------------------------------------------------------------------------
// An ElevenLabs error body is written by the other side and can echo the voice id (a secret); a fetch error can carry
// the request URL (the voice id is in its path); a JSON parse error quotes the body. The log keeps the model and the
// HTTP status or the kind of error only.

const SECRETS = [VOICE, 'test-eleven-key'];
const leaks = (lines) => lines.filter((l) => SECRETS.some((s) => l.includes(s)) || /not found|Fetch API|valid JSON|<html>/i.test(l));

test('tts logs: model + HTTP status or the kind of error only — never the upstream body, an error message or the voice id', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const w = world((url, init) => {
    const model = JSON.parse(init.body).model_id;
    if (model === 'eleven_v4_turbo') return jsonRes({ detail: { status: 'voice_not_found', message: `A voice with the voice_id ${VOICE} was not found.` } }, 400);
    if (model === 'eleven_v3') throw new TypeError(`Fetch API cannot load: ${url}`);
    return new Response(`<html>${VOICE} test-eleven-key</html>`, { status: 200, headers: { 'content-type': 'text/html' } });
  });
  const res = await tts(w, { characterSlug: 'solumi', text: 'hello', lang: 'en' });
  assert.equal(res.status, 502);
  assert.equal(w.calls.length, 3);
  const lines = errors.mock.calls.map((c) => c.arguments.map(String).join(' '));
  assert.deepEqual(leaks(lines), [], lines.join('\n'));
  assert.deepEqual(lines, ['tts: eleven_v4_turbo HTTP 400', 'tts: eleven_v3 TypeError', 'tts: eleven_flash_v2_5 SyntaxError']);
});

test('tts logs: a 200 without audio / without alignment names the model and what was missing', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const text = 'こんばんは。';
  const w = world((url, init) => {
    const model = JSON.parse(init.body).model_id;
    if (model === 'eleven_v4_turbo') return jsonRes({ detail: VOICE });
    if (model === 'eleven_v3') return jsonRes({ audio_base64: MP3_B64 });
    return ttsOk(text);
  });
  assert.equal((await tts(w, { characterSlug: 'solumi', text, lang: 'ja' })).status, 200);
  const lines = errors.mock.calls.map((c) => c.arguments.map(String).join(' '));
  assert.deepEqual(lines, ['tts: eleven_v4_turbo no audio', 'tts: eleven_v3 no alignment']);
});

test('stt logs: model + HTTP status or the kind of error only — never the upstream body or an error message', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const w = world(() => jsonRes({ detail: { status: 'invalid_api_key', message: `key test-eleven-key for voice ${VOICE} is not valid` } }, 401));
  assert.equal((await stt(w, audio())).status, 502);
  const w2 = world((url) => { throw new TypeError(`Fetch API cannot load: ${url}?voice=${VOICE}`); });
  assert.equal((await stt(w2, audio())).status, 502);
  const w3 = world(() => new Response(`<html>${VOICE}</html>`, { status: 200 }));
  assert.equal((await stt(w3, audio())).status, 502);
  const lines = errors.mock.calls.map((c) => c.arguments.map(String).join(' '));
  assert.deepEqual(leaks(lines), [], lines.join('\n'));
  assert.deepEqual(lines, [`stt: ${STT_MODEL} HTTP 401`, `stt: ${STT_MODEL} TypeError`, `stt: ${STT_MODEL} SyntaxError`]);
});
