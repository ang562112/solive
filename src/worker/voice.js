// Listening and speaking (Task 5). ElevenLabs key = secret ELEVENLABS_API_KEY; the voice = secret ELEVENLABS_VOICE_ID
// (the Takaki voice, used as Solumi's voice — DESIGN §6 "목소리").
//   POST /api/stt[?hint=ko|en|ja]  body audio/webm | audio/mp4 (≤ 1.5 MB)  → {text, lang: 'ko'|'en'|'ja'}
//        ElevenLabs /v1/speech-to-text, multipart, model STT_MODEL, language detected by Scribe (ISO 639-3 → 2 letters).
//        hint = the language of the talk so far (the room sends it). When Scribe names a language other than the hint,
//        the recording is read once more (never twice) with language_code = the hint if that language is
//          - outside ko/en/ja (ruling R38: a Korean "어, 와 봐" once came back as Chinese "哦，来啊。" and she answered in
//            Chinese) → lang = the hint
//          - on a short utterance: at most SHORT_SPEECH_S seconds of speech by Scribe's word times, or at most
//            SHORT_WORDS words (ruling R43: a one-second Korean "어, 와 봐" came back as English "Oh, wow, wow." with
//            probability 0.92, as sure as real English) → lang = the hint: the talk keeps its language
//          - one Scribe is unsure of (language_probability under STT_MIN_LANG_PROB) → lang by the script of the
//            second text (a real English sentence read as Korean keeps its English words, Task L)
//        No hint → no second reading. lang is always one of the three. The second text is used unless it is empty.
//        Cap: 40 per visitor per day (UTC), 2000 for the site; a second reading counts as one more use.
//   POST /api/tts  {characterSlug, text (≤ 400), lang}               → {audioB64 (mp3), alignment:{characters,
//        character_start_times_seconds, character_end_times_seconds}}  + header x-tts-model
//        ElevenLabs /v1/text-to-speech/{voice}/with-timestamps: eleven_v4_turbo first, then eleven_v3, then
//        eleven_flash_v2_5 (any failure or a missing alignment → the next one).
//        Only characters with voice_key 'default' are voiced. Cap: 60 per visitor per day (UTC), 3000 for the site.
//   synthesize(fetch, {key, voiceId, text, lang, …})  the same calls in the same model order, for the Worker's own use
//        (the name voice made after a payment, src/worker/personal.js — outside the daily caps, with its own limit).
// A refused or failed upstream call gives the count back.
// Logs (final review F4): a failed call leaves "tts: <model> HTTP <status>" (or the kind of error) and nothing else —
// the upstream's error body is never read (it can echo the voice id), and no error message is logged (a fetch error
// can carry the request URL, whose path holds the voice id; a JSON error quotes the body).
import { HttpError, json, readJson } from './http.js';
import { getCharacterBySlug } from './db.js';
import { countDaily, undoDaily, utcDay, visitorKey } from './usage.js';
import { detectLang, fetcher, okLang, stripMarkers } from './chat.js';

export const ELEVEN_URL = 'https://api.elevenlabs.io';
/** Newest batch Scribe model (checked 2026-12-07: elevenlabs.io/docs/overview/models + a real call, Task 5 report). */
export const STT_MODEL = 'scribe_v3';
/**
 * Voice models in the order they are tried (Task I9, ruling R29, 2026-12-07): eleven_v4_turbo answered the same sentence
 * in ~1.0–1.3 s where eleven_v3 took 2.6–4.0 s (ko · en · ja, same voice id, both with alignment; the model list API and
 * elevenlabs.io/docs/overview/models name it and list ko/en/ja). v3 stays as the next try, flash v2.5 last.
 */
export const TTS_MODELS = Object.freeze(['eleven_v4_turbo', 'eleven_v3', 'eleven_flash_v2_5']);
export const TTS_LIMITS = Object.freeze({ perVisitor: 60, perDay: 3000, maxChars: 400 });
export const STT_LIMITS = Object.freeze({ perVisitor: 40, perDay: 2000, maxBytes: 1_500_000, minBytes: 500 });
/** Per-model time limits. Together they stay under the room's 30 s wait for /api/tts (src/web/room/speech.js postTts). */
export const TTS_TIMEOUT_MS = Object.freeze({ eleven_v4_turbo: 8_000, eleven_v3: 12_000, eleven_flash_v2_5: 8_000 });
/** synthesize() with a budget does not start a model with less time than this left. */
const TTS_MIN_TRY_MS = 2_000;
const STT_TIMEOUT_MS = 20_000;
/**
 * Both readings of one recording end within this (the room gives /api/stt 30 s, src/web/room/mic.js transcribe); a second
 * reading gets what is left, and none starts with less than STT_RETRY_MIN_MS left.
 */
export const STT_TOTAL_MS = 25_000;
const STT_RETRY_MIN_MS = 4_000;
/**
 * Under this Scribe language confidence (language_probability, 0–1), a language other than the hint is not trusted and
 * the recording is read again with the hint. 0.5 = the detector itself gives its pick less than an even chance.
 */
export const STT_MIN_LANG_PROB = 0.5;
/**
 * A short utterance (R43): at most this many seconds of speech (the end of Scribe's last word) or at most SHORT_WORDS
 * words. On one so short Scribe's language guess is as sure for a misheard Korean "어, 와 봐" as for real English
 * (0.92 both, Task L measurement), so a language other than the hint is not taken from it.
 */
export const SHORT_SPEECH_S = 2;
export const SHORT_WORDS = 3;
/** The hint as Scribe's language_code (ISO 639-3, the form Scribe answers with; the API takes 639-1 or 639-3). */
const SCRIBE_CODE = Object.freeze({ ko: 'kor', en: 'eng', ja: 'jpn' });

const ISO3 = {
  kor: 'ko', eng: 'en', jpn: 'ja', zho: 'zh', cmn: 'zh', yue: 'zh', spa: 'es', fra: 'fr', deu: 'de', ita: 'it', por: 'pt',
  rus: 'ru', vie: 'vi', tha: 'th', ind: 'id', msa: 'ms', fil: 'tl', tgl: 'tl', ara: 'ar', hin: 'hi', tur: 'tr', nld: 'nl',
  pol: 'pl', ukr: 'uk', swe: 'sv', nor: 'no', dan: 'da', fin: 'fi', ell: 'el', heb: 'he', ces: 'cs', hun: 'hu', ron: 'ro',
};

/** 'jpn' → 'ja', 'en' → 'en', 'xyz' → 'xyz', '' → null. */
export function isoLang(code) {
  const c = String(code ?? '').trim().toLowerCase();
  if (!c) return null;
  const base = c.split(/[-_]/)[0];
  if (/^[a-z]{2}$/.test(base)) return base;
  return ISO3[base] || base;
}

async function visitorOf(ctx, day) {
  return visitorKey(ctx.request.headers.get('cf-connecting-ip') || '', { day, salt: ctx.env.IP_SALT || '' });
}

function limitError(counted, what) {
  return new HttpError(429, 'daily_limit', counted.reason === 'visitor' ? `today’s ${what} is used up; come back tomorrow (UTC)` : `the site has reached today’s ${what} limit`, { reason: counted.reason });
}

/** An upstream HTTP error: the status only. The body is dropped unread — ElevenLabs writes it and it can echo the voice id. */
function upstreamError(r) {
  r.body?.cancel().catch(() => {});
  return Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
}

/**
 * What a failed call leaves in the log after the model name: "HTTP <status>", our own reason ("no audio" ·
 * "no alignment"), "timed out", or the error's kind (TypeError · SyntaxError …). Never e.message: a fetch error can
 * carry the URL (the voice id is in its path) and a JSON error quotes the body.
 */
function failKind(e) {
  if (Number.isInteger(e?.status)) return `HTTP ${e.status}`;
  if (e?.why === 'no audio' || e?.why === 'no alignment') return e.why;
  if (e?.name === 'TimeoutError') return 'timed out';
  return /^[A-Za-z]{1,40}$/.test(e?.name || '') ? e.name : 'error';
}

// ---- tts -----------------------------------------------------------------------------------------------------------

/** {characters, character_start_times_seconds, character_end_times_seconds} when well formed, else null. */
function cleanAlignment(a) {
  if (!a || typeof a !== 'object') return null;
  const { characters, character_start_times_seconds: start, character_end_times_seconds: end } = a;
  if (!Array.isArray(characters) || !Array.isArray(start) || !Array.isArray(end)) return null;
  if (!characters.length || characters.length !== start.length || characters.length !== end.length) return null;
  return { characters, character_start_times_seconds: start, character_end_times_seconds: end };
}

/** One with-timestamps call. → {audioB64, alignment|null}; throws on an HTTP error, a timeout or no audio. */
async function speak(doFetch, { key, voiceId, model, text, lang, timeoutMs = TTS_TIMEOUT_MS[model] || 10_000 }) {
  const payload = { text, model_id: model, language_code: lang };
  // v3 takes stability 0 / 0.5 / 1 only; a stored value in between would be refused
  if (model === 'eleven_v3') payload.voice_settings = { stability: 0.5 };
  const r = await doFetch(`${ELEVEN_URL}/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw upstreamError(r);
  const data = await r.json();
  const audioB64 = typeof data?.audio_base64 === 'string' ? data.audio_base64 : '';
  if (!audioB64) throw Object.assign(new Error('no audio'), { why: 'no audio' });
  return { audioB64, alignment: cleanAlignment(data.alignment) || cleanAlignment(data.normalized_alignment) };
}

export async function ttsRoute(ctx) {
  const { request, env, deps } = ctx;
  const body = await readJson(request);
  const slug = typeof body.characterSlug === 'string' ? body.characterSlug.trim() : '';
  if (!slug || slug.length > 64) throw new HttpError(400, 'bad_request', 'characterSlug is missing');
  if (typeof body.text !== 'string') throw new HttpError(400, 'bad_request', 'text is missing');
  if (body.text.length > TTS_LIMITS.maxChars) throw new HttpError(413, 'too_long', `text must be ${TTS_LIMITS.maxChars} characters or less`);
  const text = stripMarkers(body.text).replace(/\s+/g, ' ').trim();
  if (!text) throw new HttpError(400, 'empty_text', 'nothing to say');

  const db = env.DB;
  const character = await getCharacterBySlug(db, slug);
  if (!character) throw new HttpError(404, 'no_character', 'no such character');
  if ((character.voice_key || 'default') !== 'default') throw new HttpError(400, 'voice_unavailable', 'this character has no voice yet');
  if (!env.ELEVENLABS_API_KEY || !env.ELEVENLABS_VOICE_ID) throw new HttpError(503, 'not_configured', 'voice is not set up on this server yet');
  // the script of the text wins over the hint (a Japanese line is read as Japanese whatever the page thought)
  const lang = detectLang(text, okLang(body.lang) || 'en');

  const day = utcDay(deps.now());
  const visitor = await visitorOf(ctx, day);
  const counted = await countDaily(db, { day, key: `tts:${visitor}`, limit: TTS_LIMITS.perVisitor, siteKey: 'tts:all', siteLimit: TTS_LIMITS.perDay });
  if (!counted.ok) throw limitError(counted, 'voice');

  const out = await synthesize(fetcher(deps), { key: env.ELEVENLABS_API_KEY, voiceId: env.ELEVENLABS_VOICE_ID, text, lang });
  if (out) return json({ audioB64: out.audioB64, alignment: out.alignment }, 200, { 'x-tts-model': out.model });
  await undoDaily(db, counted).catch(() => {});
  throw new HttpError(502, 'tts_failed', 'the voice could not be made just now');
}

/**
 * Solumi's voice for a text: TTS_MODELS in order, each within its own time limit (and within budgetMs in all, when
 * given: a model with less than TTS_MIN_TRY_MS left is not tried). → {audioB64, alignment|null, model}, or null when
 * every model failed. Each failure leaves "<log>: <model> <kind>" in the log and nothing else (F4).
 * @param {{key: string, voiceId: string, text: string, lang: string, needAlignment?: boolean, budgetMs?: number,
 *   log?: string}} o  needAlignment (the room's mouth follows the timing): an answer without it goes to the next model,
 *   except from the last one
 */
export async function synthesize(doFetch, { key, voiceId, text, lang, needAlignment = true, budgetMs = Infinity, log = 'tts' }) {
  const started = Date.now();
  for (const model of TTS_MODELS) {
    const left = budgetMs - (Date.now() - started);
    if (left < TTS_MIN_TRY_MS) break;
    try {
      const out = await speak(doFetch, { key, voiceId, text, lang, model, timeoutMs: Math.min(TTS_TIMEOUT_MS[model] || 10_000, left) });
      if (needAlignment && model !== TTS_MODELS[TTS_MODELS.length - 1] && !out.alignment) throw Object.assign(new Error('no alignment'), { why: 'no alignment' });
      return { ...out, model };
    } catch (e) {
      console.error(`${log}: ${model} ${failKind(e)}`);
    }
  }
  return null;
}

// ---- stt -----------------------------------------------------------------------------------------------------------

/** The request body, at most max bytes (413 beyond). */
async function readCapped(request, max) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > max) throw new HttpError(413, 'too_large', 'the recording is too large');
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      reader.cancel().catch(() => {});
      throw new HttpError(413, 'too_large', 'the recording is too large');
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** The language hint of a /api/stt request: ?hint=ko|en|ja, else null. */
export function sttHint(request) {
  return okLang(new URL(request.url).searchParams.get('hint'));
}

/**
 * Words in a transcript when Scribe gave no word list: whitespace-separated pieces with a letter in them; a piece of
 * kana / kanji (Japanese and Chinese have no spaces) counts one word per two of those characters.
 */
export function countWords(text) {
  let n = 0;
  for (const piece of String(text ?? '').split(/\s+/)) {
    if (!/\p{L}/u.test(piece)) continue;
    const cjk = (piece.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
    n += cjk > 2 ? Math.ceil(cjk / 2) : 1;
  }
  return n;
}

/** R43: at most SHORT_SPEECH_S seconds of speech (when Scribe gave word times) or at most SHORT_WORDS words. */
export function isShortSpeech(heard) {
  if (Number.isFinite(heard?.speechS) && heard.speechS <= SHORT_SPEECH_S) return true;
  return Number.isFinite(heard?.words) && heard.words <= SHORT_WORDS;
}

/**
 * Why a first reading is read again with the hint, or null. Only with a hint and some text, when Scribe named
 *   'outside'  a language outside ko/en/ja (R38)
 *   'short'    another language than the hint on a short utterance (R43)
 *   'unsure'   another language than the hint that it was not sure of: probability under STT_MIN_LANG_PROB (R38)
 * @param {{text: string, lang: string|null, prob: number|null, speechS?: number|null, words?: number}} heard
 * @param {'ko'|'en'|'ja'|null} hint
 */
export function readAgainWhy(heard, hint) {
  if (!hint || !heard?.text) return null;
  if (!okLang(heard.lang)) return 'outside';
  if (heard.lang === hint) return null; // read again in the same language, it would hear the same
  if (isShortSpeech(heard)) return 'short';
  if (heard.prob !== null && heard.prob !== undefined && heard.prob < STT_MIN_LANG_PROB) return 'unsure';
  return null;
}

/** Should a first reading be read again with the hint? (readAgainWhy says why.) */
export function wantsSecondReading(heard, hint) {
  return readAgainWhy(heard, hint) !== null;
}

/** Scribe's word list → {speechS: end of the last word in seconds or null, words: how many words} (null when none). */
function wordsOf(list) {
  if (!Array.isArray(list) || !list.length) return null;
  const words = list.filter((w) => w && typeof w === 'object' && (w.type === undefined ? /\p{L}/u.test(String(w.text ?? '')) : w.type === 'word'));
  const ends = list.map((w) => Number(w?.end)).filter((x) => Number.isFinite(x) && x >= 0);
  return { speechS: ends.length ? Math.max(...ends) : null, words: words.length };
}

/**
 * One Scribe call → {text, lang (2 letters or null), prob (0–1 or null), speechS (seconds of speech or null), words};
 * throws on an HTTP error, a timeout or bad JSON.
 */
async function scribe(doFetch, { key, model, bytes, kind, languageCode = null, timeoutMs = STT_TIMEOUT_MS }) {
  const form = new FormData();
  form.append('model_id', model);
  form.append('file', new Blob([bytes], { type: `audio/${kind}` }), `speech.${kind}`);
  form.append('tag_audio_events', 'false'); // no "(laughs)" in the text
  if (languageCode) form.append('language_code', languageCode);
  const r = await doFetch(`${ELEVEN_URL}/v1/speech-to-text`, {
    method: 'POST',
    headers: { 'xi-api-key': key, accept: 'application/json' },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw upstreamError(r);
  const data = await r.json();
  const prob = Number(data?.language_probability);
  const text = typeof data?.text === 'string' ? data.text.replace(/\s+/g, ' ').trim() : '';
  const timing = wordsOf(data?.words);
  return {
    text,
    lang: isoLang(data?.language_code),
    prob: data?.language_probability != null && Number.isFinite(prob) ? prob : null,
    speechS: timing?.speechS ?? null,
    words: timing && timing.words > 0 ? timing.words : countWords(text),
  };
}

export async function sttRoute(ctx) {
  const { request, env, deps } = ctx;
  const kind = /^audio\/(webm|mp4)\b/i.exec(request.headers.get('content-type') || '')?.[1]?.toLowerCase();
  if (!kind) throw new HttpError(415, 'bad_audio', 'send the recording as audio/webm or audio/mp4');
  const bytes = await readCapped(request, STT_LIMITS.maxBytes);
  if (bytes.length < STT_LIMITS.minBytes) throw new HttpError(400, 'empty_audio', 'the recording is empty');
  if (!env.ELEVENLABS_API_KEY) throw new HttpError(503, 'not_configured', 'speech input is not set up on this server yet');
  const hint = sttHint(request);

  const db = env.DB;
  const day = utcDay(deps.now());
  const visitor = await visitorOf(ctx, day);
  const cap = { day, key: `stt:${visitor}`, limit: STT_LIMITS.perVisitor, siteKey: 'stt:all', siteLimit: STT_LIMITS.perDay };
  const counted = await countDaily(db, cap);
  if (!counted.ok) throw limitError(counted, 'speech input');

  const model = env.STT_MODEL || STT_MODEL;
  const doFetch = fetcher(deps);
  const call = { key: env.ELEVENLABS_API_KEY, model, bytes, kind };
  const started = Date.now();
  let heard;
  try {
    heard = await scribe(doFetch, call);
  } catch (e) {
    console.error(`stt: ${model} ${failKind(e)}`);
    await undoDaily(db, counted).catch(() => {});
    throw new HttpError(502, 'stt_failed', 'the recording could not be read just now');
  }
  const why = readAgainWhy(heard, hint);
  if (!why) return json({ text: heard.text, lang: okLang(heard.lang) || hint || detectLang(heard.text, 'en') });

  // R38 · R43: read once more in the language of the talk. It is one more use of the cap; with no use or time left, or
  // if it fails or hears nothing, the first text stays with lang = the hint.
  let again = null;
  const left = STT_TOTAL_MS - (Date.now() - started);
  const more = left >= STT_RETRY_MIN_MS ? await countDaily(db, cap) : null;
  if (more?.ok) {
    try {
      again = await scribe(doFetch, { ...call, languageCode: SCRIBE_CODE[hint], timeoutMs: Math.min(STT_TIMEOUT_MS, left) });
    } catch (e) {
      console.error(`stt: ${model} second reading ${failKind(e)}`);
      await undoDaily(db, more).catch(() => {});
    }
  }
  const used = again?.text ? again : null;
  // Scribe answers a forced reading with the forced code itself (kor, probability 1), so that code says nothing. A real
  // English sentence read again as Korean kept its English words (real call, 12-07): after an unsure guess the script
  // of the second text decides (Latin → en, so a visitor who switched is not held in the hint). After a language
  // outside the three, or on a short utterance (R43: the talk keeps its language, a short real switch included), the
  // hint does.
  const lang = used && why === 'unsure' ? detectLang(used.text, hint) : hint;
  return json({ text: (used || heard).text, lang }, 200, { 'x-stt-reread': used ? hint : 'no' });
}
