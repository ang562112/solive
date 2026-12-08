// Character room · talking (Task 5 contract: POST /api/chat {characterSlug, messages:[{role,text}], lang?} → text/plain stream).
// The stream may carry only two kinds of marker, already filtered by the server:
//   [[card:<productId>]]                      a product card to show under the reply
//   [[mood:happy|surprised|thanks|thinking]]  how the character feels (face / pose)
// Nothing here touches the DOM, so Node tests import it directly (test/room-parse.test.mjs).
//
//   parseReply(text)        → {text, cards:[id], moods:[m]}   markers removed, spaces around them tidied
//   visibleText(raw)        → text to show while streaming (a marker that is still arriving is hidden)
//   detectLang(text, fb)    → 'ko' | 'en' | 'ja' — the language the user wrote in (the character answers in it)
//   talkLang(items, page)   → the language of the talk so far (last user line, else the page) · lineLang(…) a new line's
//   streamChat({...})       → full raw reply; onText(chunk, all) for every piece
//   historyForServer(items) → the last turns as [{role:'user'|'assistant', text}], starting with a user turn

export const MOODS = Object.freeze(['happy', 'surprised', 'thanks', 'thinking']);
// ids up to 64 characters, like the Worker's cardFilter judge (a longer "[[card:…]]" reaches the page as plain text)
const MARKER = /\[\[(card|mood):([A-Za-z0-9_-]{1,64})\]\]/g;
const HOLE = '\u0000'; // where a marker was
const PUNCT = /[。、．，.,!?！？…:;：；)）」』\]]/;
const MAX_MARKER = 80; // same limit as the server's cardFilter: an unclosed "[[" longer than this is plain text

/** '좋아! [[mood:happy]] 여기 [[card:x]]' → {text:'좋아! 여기', cards:['x'], moods:['happy']} */
export function parseReply(raw) {
  const cards = [];
  const moods = [];
  const holed = String(raw ?? '').replace(MARKER, (_, kind, value) => {
    if (kind === 'card') {
      if (!cards.includes(value)) cards.push(value);
    } else if (MOODS.includes(value)) {
      moods.push(value);
    }
    return HOLE;
  });
  return { text: tidy(holed), cards, moods };
}

// A run of spaces with marker holes in it becomes one space between words, nothing at a line edge or before punctuation.
function tidy(s) {
  const out = s.replace(/[ \t]*\u0000[ \t\u0000]*/g, (run, at, all) => {
    const before = all[at - 1];
    const after = all[at + run.length];
    if (before === undefined || before === '\n' || after === undefined || after === '\n') return '';
    if (PUNCT.test(after)) return '';
    return /[ \t]/.test(run) ? ' ' : '';
  });
  return out.trim();
}

/** Streaming view: hide a trailing "[[…" that has not closed yet (it may become a card or mood marker). */
export function visibleText(raw) {
  const s = String(raw ?? '');
  const open = s.lastIndexOf('[[');
  const cut = open >= 0 && s.indexOf(']]', open) < 0 && s.length - open <= MAX_MARKER ? s.slice(0, open) : s;
  return parseReply(cut).text;
}

const count = (s, re) => (s.match(re) || []).length;

export const LANGS = Object.freeze(['ko', 'en', 'ja']);

/**
 * Which of the three UI languages a message is written in. Kana → ja, more hangul than kana → ko, latin → en.
 * Kanji without kana could be Chinese (a Korean line once came back from the transcriber as "哦，来啊。", R38), so it
 * gives the fallback — the language of the talk (talkLang) — like any other text without a clear script.
 */
export function detectLang(text, fallback = 'en') {
  const s = String(text ?? '');
  const hangul = count(s, /[가-힣ᄀ-ᇿ㄰-㆏]/g);
  const kana = count(s, /[぀-ヿㇰ-ㇿｦ-ﾟ]/g);
  const latin = count(s, /[A-Za-z]/g);
  if (hangul > kana) return 'ko';
  if (kana > 0) return 'ja';
  if (latin > 0) return 'en';
  return fallback;
}

/**
 * The language of the talk so far: the visitor's last line (voice or text) in ko/en/ja, else the page language.
 * It is the hint sent with a recording (/api/stt?hint=) and the fallback of detectLang for a typed line.
 * @param {{kind: string, lang?: string}[]} items room log  @param {string} pageLang ctx.lang
 */
export function talkLang(items, pageLang) {
  for (let i = (items?.length || 0) - 1; i >= 0; i -= 1) {
    const it = items[i];
    if (it?.kind === 'user' && LANGS.includes(it.lang)) return it.lang;
  }
  return LANGS.includes(pageLang) ? pageLang : 'en';
}

/**
 * The language of a new line: the transcriber's lang when it is one of the three (the server sends only those; an older
 * one could send 'zh'), else the script of the line, else the language of the talk.
 */
export function lineLang(text, heardLang, items, pageLang) {
  return LANGS.includes(heardLang) ? heardLang : detectLang(text, talkLang(items, pageLang));
}

/** Error with a .code, the shape ui.errorText() reads. */
export function roomError(code, message, status = 0) {
  return Object.assign(new Error(message || code), { name: 'RoomError', code, status });
}

/**
 * The room's limits for one reply. The Worker's own (src/worker/chat.js CHAT_START_MS 30 s · CHAT_IDLE_MS 15 s) are
 * shorter, so a slow model ends with her "failed" / "cut off" line before these fire (test/chat.test.mjs keeps it so).
 */
export const REPLY_START_MS = 45_000;
export const REPLY_IDLE_MS = 30_000;

/**
 * POST /api/chat and read the text stream.
 * @param {{slug: string, messages: {role: string, text: string}[], lang?: string, signal?: AbortSignal,
 *   onText?: (chunk: string, all: string) => void, fetch?: typeof fetch, timeoutMs?: number, idleMs?: number}} opts
 *   timeoutMs = how long to wait for the reply's first piece (headers alone do not stop this clock: the Worker sends
 *   them as soon as the model answers, before its first word); idleMs = how long the stream may then go without a new
 *   piece (a stream that stalls half way ends with 'timeout' instead of leaving the bubble "typing" for ever).
 * @returns {Promise<string>} the whole raw reply (markers included)
 */
export async function streamChat({ slug, messages, lang, signal, onText, fetch: fetchImpl, timeoutMs = REPLY_START_MS, idleMs = REPLY_IDLE_MS }) {
  const doFetch = fetchImpl || globalThis.fetch;
  const ctrl = new AbortController();
  const stopIfAborted = () => ctrl.abort();
  signal?.addEventListener('abort', stopIfAborted, { once: true });
  let timedOut = false;
  let timer = null;
  const arm = (ms) => {
    if (timer) clearTimeout(timer);
    timer = ms > 0 ? setTimeout(() => { timedOut = true; ctrl.abort(); }, ms) : null;
  };
  arm(timeoutMs);
  const aborted = () => roomError(timedOut ? 'timeout' : 'aborted', timedOut ? 'no reply in time' : 'aborted');
  try {
    let res;
    try {
      res = await doFetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/plain' },
        credentials: 'same-origin',
        body: JSON.stringify({ characterSlug: slug, messages, ...(lang ? { lang } : {}) }),
        signal: ctrl.signal,
      });
    } catch (e) {
      throw ctrl.signal.aborted ? aborted() : roomError('network', e?.message);
    }
    // the start clock keeps running until the first piece; from then on each piece re-arms the idle clock
    if (!res.ok) {
      let body = null;
      try {
        body = await res.json();
      } catch { /* not JSON */ }
      throw roomError((body && typeof body.code === 'string' && body.code) || `http_${res.status}`, body?.error, res.status);
    }
    let all = '';
    const reader = res.body?.getReader?.();
    if (!reader) {
      all = await res.text();
      if (all) onText?.(all, all);
      return all;
    }
    const dec = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        arm(idleMs);
        const piece = dec.decode(value, { stream: true });
        if (!piece) continue;
        all += piece;
        onText?.(piece, all);
      }
    } catch (e) {
      try { reader.cancel().catch(() => {}); } catch { /* ignore */ }
      throw ctrl.signal.aborted ? aborted() : roomError('network', e?.message);
    }
    const tail = dec.decode();
    if (tail) {
      all += tail;
      onText?.(tail, all);
    }
    return all;
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', stopIfAborted);
  }
}

/**
 * The conversation the server needs: last `max` finished turns, oldest first, starting with a user turn
 * (the fixed greeting is not sent — it is not a model turn).
 * @param {{kind: string, text?: string, done?: boolean, error?: any}[]} items room log
 */
export function historyForServer(items, max = 12) {
  const turns = [];
  for (const it of items) {
    if (it.kind === 'user' && it.text) turns.push({ role: 'user', text: it.text });
    else if (it.kind === 'bot' && it.done && !it.error && it.text) turns.push({ role: 'assistant', text: it.text });
  }
  let out = turns.slice(-max);
  while (out.length && out[0].role !== 'user') out = out.slice(1);
  return out;
}
