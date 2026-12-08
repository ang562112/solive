// Character room · speaking. The reply stream is cut into sentences (。.!?！？ and line breaks); each sentence gets its
// own POST /api/tts {characterSlug, text, lang} → {audioB64 (mp3), alignment} (Task 5), fetched one after another, and
// is played in order while the same sentence is shown as the subtitle. The renderer moves the mouth from the alignment
// (and from the loudness of the decoded audio, when the browser can decode it).
//
//   splitSentences(text)               → ['こんにちは。', '冬のパックだよ！']             (pure, Node-tested)
//   createSentenceSplitter(onSentence) → {push(chunk), end() → parseReply result}       (pure, Node-tested)
//   createSpeaker({...})               → {say(text, opts), face(mood), stop(), idle(), level(), busy}  (browser)
//
// Sound off, a voice error or a browser that blocks autoplay: the sentence still shows as a subtitle and the mouth
// moves silently for about as long as it would take to say (no /api/tts call when the sound is off).
// stop() (a new message, the mic, unmount) also aborts the /api/tts request still on its way, so a sentence nobody will
// hear is not voiced (and not paid for) when the server notices the closed request.
//
// The face leads the voice (2026-12-07, from the Pokki Lounge character Takaki: tk-audio FACE_LEAD): face(mood) — the
// reply's [[mood:…]] — is handed to onFace FACE_LEAD_MS before the next sentence is heard and shown (people's faces move
// a moment before their words). The sentence waits those 150 ms. If nothing more is said, the mood shows when the
// speaker goes idle. stop() drops it.
//
// The subtitle comes with the sound (R52 · R4 review r1 m1): a voiced sentence's subtitle is shown when its audio really
// starts to sound, not when play() is called — after `playing` (or play() resolving), once audio.currentTime reaches
// the mp3's first sound (firstSoundS: the voices start with 30–80 ms of near silence). So: face → FACE_LEAD_MS →
// play() → sound + subtitle. A start that stalls shows the subtitle SUBTITLE_WAIT_MS after play() anyway; autoplay
// blocked or an audio error before any sound → the subtitle at once and the silent mouth, as with the sound off.

/** How long the face changes before the sentence is heard (ms). */
export const FACE_LEAD_MS = 150;
/** A voiced sentence's subtitle waits for its sound at most this long after play() (a start that stalls). */
export const SUBTITLE_WAIT_MS = 1500;
/** Loudness (RMS, full scale = 1) that counts as a voice's first sound: about −50 dBFS. */
export const FIRST_SOUND_LEVEL = 0.0032;
/** A quiet start never holds the subtitle back longer than this (s of audio). */
export const FIRST_SOUND_MAX_S = 0.4;
const SOUND_POLL_MS = 10; // how often currentTime is read while the subtitle waits for the first sound

import { parseReply, roomError, visibleText } from './chat.js';
import { evenAlignment } from '../avatar/tk-visemes.js';

const HARD = new Set(['。', '!', '?', '！', '？', '\n']); // always end a sentence
const CLOSERS = new Set(['"', "'", '”', '’', ')', '）', '」', '』', ']', '】']);
const isDigit = (c) => c >= '0' && c <= '9';
const isEnder = (c) => HARD.has(c) || c === '.';

/**
 * Scan `text` from `from` for whole sentences.
 * final=false (still streaming): a sentence counts only once something follows its end mark (more marks or a closing
 * quote may still come, and "10." may be the start of "10.00").
 * @returns {{sentences: string[], next: number}} next = where the unfinished rest starts
 */
function takeSentences(text, from, final) {
  const sentences = [];
  let start = from;
  let i = from;
  while (i < text.length) {
    const c = text[i];
    if (!isEnder(c)) { i += 1; continue; }
    if (c === '.') {
      const prev = text[i - 1];
      const next = text[i + 1];
      if (next === undefined && !final) break; // "10." — wait for the next piece
      if (isDigit(prev ?? '') && isDigit(next ?? '')) { i += 1; continue; } // 10.00
      if (next !== undefined && !isEnder(next) && !CLOSERS.has(next) && !/\s/.test(next)) { i += 1; continue; } // solive.app
    }
    let j = i + 1;
    while (j < text.length && (isEnder(text[j]) || CLOSERS.has(text[j]))) j += 1;
    if (j >= text.length && !final) break; // the end mark is the last thing so far
    const s = text.slice(start, j).trim();
    if (s) sentences.push(s);
    start = j;
    i = j;
  }
  if (final) {
    const rest = text.slice(start).trim();
    if (rest) sentences.push(rest);
    start = text.length;
  }
  return { sentences, next: start };
}

/** Whole text → sentences (end marks stay with their sentence). */
export function splitSentences(text) {
  return takeSentences(String(text ?? ''), 0, true).sentences;
}

/**
 * Feed reply chunks as they stream in; complete sentences come out through onSentence (markers already removed).
 * end() flushes the last sentence and returns parseReply(whole reply) = {text, cards, moods}.
 */
export function createSentenceSplitter(onSentence) {
  let raw = '';
  let done = 0; // index in the clean text up to which sentences went out
  const emit = (clean, final) => {
    const { sentences, next } = takeSentences(clean, Math.min(done, clean.length), final);
    done = next;
    for (const s of sentences) onSentence(s);
  };
  return {
    push(chunk) {
      raw += String(chunk ?? '');
      emit(visibleText(raw), false);
    },
    end() {
      const out = parseReply(raw);
      emit(out.text, true);
      return out;
    },
    get raw() { return raw; },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Playback (browser only)

const AMP_HOP_S = 0.01; // loudness every 10 ms (same grid as the engine's ampFrames) …
const AMP_HALF_S = 0.015; // … each over ±15 ms of sound around the frame's centre

function base64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** mp3 bytes → loudness (RMS, full scale = 1) every 10 ms, or null when the browser cannot decode it here. */
async function loudness(bytes) {
  const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Offline) return null;
  try {
    const ctx = new Offline(1, 1, 22050);
    const buf = await ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const pcm = buf.getChannelData(0);
    const rate = buf.sampleRate;
    const hop = Math.max(1, Math.round(rate * AMP_HOP_S));
    const half = Math.max(1, Math.round(rate * AMP_HALF_S));
    const frames = new Float32Array(Math.ceil(pcm.length / hop));
    for (let f = 0; f < frames.length; f += 1) {
      const c = f * hop + (hop >> 1);
      const a = Math.max(0, c - half);
      const b = Math.min(pcm.length, c + half);
      let s = 0;
      for (let k = a; k < b; k += 1) s += pcm[k] * pcm[k];
      frames[f] = b > a ? Math.sqrt(s / (b - a)) : 0;
    }
    return { frames, hop: AMP_HOP_S };
  } catch {
    return null;
  }
}

/**
 * POST /api/tts → {audioB64, alignment}. Own fetch (not api.js) so the request can be aborted.
 * Errors carry .code (aborted · timeout · network · the server's code) and .status (429 = voice limit).
 */
export async function postTts(body, { signal, fetch: fetchImpl, timeoutMs = 30_000 } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  let timedOut = false;
  const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs) : null;
  const stopped = () => roomError(timedOut ? 'timeout' : 'aborted', timedOut ? 'no voice in time' : 'aborted');
  try {
    let res;
    try {
      res = await doFetch('/api/tts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (e) {
      throw ctrl.signal.aborted ? stopped() : roomError('network', e?.message);
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      if (ctrl.signal.aborted) throw stopped();
    }
    if (!res.ok) throw roomError((data && typeof data.code === 'string' && data.code) || `http_${res.status}`, data?.error, res.status);
    return data;
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Where a voice is first heard (s): the end of the sound window of the first loudness frame at or above `level` — the
 * frame before it heard nothing, so a sharp start lies within that frame's last 10 ms and the subtitle is never ahead of
 * it — at most FIRST_SOUND_MAX_S; 0 when the loudness is unknown (the browser could not decode it here) or never gets
 * there. Pure.
 */
export function firstSoundS(amps, level = FIRST_SOUND_LEVEL) {
  const frames = amps?.frames;
  const hop = Number(amps?.hop);
  if (!frames?.length || !(hop > 0)) return 0;
  for (let k = 0; k < frames.length; k += 1) {
    if (frames[k] >= level) return Math.min(FIRST_SOUND_MAX_S, k * hop + hop / 2 + AMP_HALF_S);
  }
  return 0;
}

/** A clock that looks like a playing <audio> to the renderer (silent lip movement for subtitle-only sentences). */
function silentClock(ms) {
  const t0 = performance.now();
  return {
    get currentTime() { return (performance.now() - t0) / 1000; },
    get paused() { return performance.now() - t0 >= ms; },
    get ended() { return performance.now() - t0 >= ms; },
  };
}

/** How long a sentence stays up when it is not voiced. */
export function readingMs(text) {
  const n = Array.from(String(text || '')).length;
  return Math.max(1300, Math.min(6500, 300 + n * 75));
}

/**
 * @param {{
 *   slug: string,
 *   fetch?: typeof fetch,                       for tests (default: the global one)
 *   renderer: {setSpeech: Function},
 *   onSubtitle?: (text: string|null) => void,
 *   onVoiceError?: (err: Error) => void,       a /api/tts failure (429 limit …): the sentence is shown, not voiced
 *   onFace?: (mood: string) => void,           face(mood) arrives here FACE_LEAD_MS before the next sentence is heard
 *   prefs: () => {volume: number, muted: boolean},
 * }} opts
 */
export function createSpeaker({ slug, fetch: fetchImpl, renderer, onSubtitle = () => {}, onVoiceError = () => {}, onFace = () => {}, prefs }) {
  let gen = 0; // bumps on stop(): late TTS replies and timers from before are ignored
  let pendingFace = null; // the reply's mood, waiting for the next sentence (face())
  let queue = []; // [{text, lang, voice, fetched: Promise}]
  let current = null; // {audio?, clock, amps, timeline?}
  let pumping = false;
  let chain = Promise.resolve();
  let idleWaiters = [];
  const urls = new Set();
  let inflight = null; // AbortController of the /api/tts request on its way

  const showFace = () => {
    const mood = pendingFace;
    pendingFace = null;
    if (!mood) return;
    try { onFace(mood); } catch (e) { console.warn(e); }
  };

  const settleIdle = (face = true) => {
    if (pumping || queue.length) return;
    if (face) showFace(); // nothing more to say: no sentence to lead, show the mood now
    const w = idleWaiters;
    idleWaiters = [];
    for (const r of w) r();
  };

  function fetchVoice(item, myGen) {
    // one request at a time, in order: sentence 2 is fetched while sentence 1 plays
    const p = chain.then(async () => {
      if (myGen !== gen || !item.voice) return null;
      const ctrl = new AbortController();
      inflight = ctrl;
      try {
        const out = await postTts({ characterSlug: slug, text: item.text.slice(0, 400), lang: item.lang }, { signal: ctrl.signal, fetch: fetchImpl });
        if (myGen !== gen || !out?.audioB64) return null;
        const bytes = base64ToBytes(out.audioB64);
        const amps = await loudness(bytes);
        return { bytes, amps, alignment: out.alignment || null };
      } catch (e) {
        if (myGen === gen && e?.code !== 'aborted') onVoiceError(e);
        return null;
      } finally {
        if (inflight === ctrl) inflight = null;
      }
    });
    chain = p.then(() => {}, () => {});
    return p;
  }

  function playSilent(item, myGen) {
    return new Promise((resolve) => {
      const ms = readingMs(item.text);
      const clock = silentClock(ms);
      const al = evenAlignment(item.text, ms);
      current = { clock, amps: null };
      renderer.setSpeech({
        audioEl: clock,
        alignment: {
          characters: al.chars,
          character_start_times_seconds: al.charStartTimesMs.map((x) => x / 1000),
          character_end_times_seconds: al.charStartTimesMs.map((x, k) => (x + al.charDurationsMs[k]) / 1000),
        },
      });
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        stopHooks.delete(done);
        resolve();
      }
      stopHooks.add(done);
      if (myGen !== gen) done();
    });
  }

  /**
   * Play one voiced sentence; showSubtitle() is called once, when its sound starts (see the top of the file).
   * Resolves true once it was heard (ended) or stopped, false when no sound came at all (autoplay blocked, or an audio
   * error before any sound): the caller then shows it silently.
   */
  function playVoiced(item, voiced, myGen, showSubtitle) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(new Blob([voiced.bytes], { type: 'audio/mpeg' }));
      urls.add(url);
      const audio = new Audio();
      audio.preload = 'auto';
      const p = prefs();
      audio.volume = Math.max(0, Math.min(1, p.volume));
      audio.src = url;
      current = { audio, clock: audio, amps: voiced.amps };
      renderer.setSpeech({ audioEl: audio, alignment: voiced.alignment, amps: voiced.amps });
      const firstS = firstSoundS(voiced.amps);
      let started = false; // `playing` came (or play() resolved)
      let shown = false;
      let finished = false;
      let poll = 0;
      let wait = 0;
      const show = () => {
        if (shown || finished || myGen !== gen) return;
        shown = true;
        clearTimeout(poll);
        clearTimeout(wait);
        showSubtitle();
      };
      // from `playing` on: the audio clock has moved (a cold audio output can say `playing` and still stand at 0) and
      // reached the first sound (0 when the loudness is unknown: as soon as it moves)
      const listen = () => {
        poll = 0;
        if (shown || finished) return;
        const at = Number(audio.currentTime) || 0;
        if (at > 0 && at >= firstS - 0.001) show();
        else poll = setTimeout(listen, SOUND_POLL_MS);
      };
      const onStart = () => {
        started = true;
        clearTimeout(poll);
        listen();
      };
      const finish = (heard) => {
        if (finished) return;
        if (heard) show(); // it ended before the first sound was seen: still shown (after stop() gen moved: nothing)
        finished = true;
        clearTimeout(poll);
        clearTimeout(wait);
        stopHooks.delete(stopHook);
        audio.onplaying = null;
        audio.onended = null;
        audio.onerror = null;
        try { audio.pause(); } catch { /* ignore */ }
        URL.revokeObjectURL(url);
        urls.delete(url);
        resolve(heard);
      };
      const stopHook = () => finish(true);
      stopHooks.add(stopHook);
      audio.onplaying = onStart;
      audio.onended = () => finish(true);
      audio.onerror = () => finish(started); // an error before any sound: the silent subtitle instead
      wait = setTimeout(show, SUBTITLE_WAIT_MS); // the sound is late: the subtitle anyway
      audio.play().then(onStart, () => {
        // autoplay blocked or decode error: fall back to the silent subtitle for this sentence
        finish(false);
      });
      if (myGen !== gen) finish(true);
    });
  }

  const stopHooks = new Set();

  /** Wait ms (stop() ends the wait at once). */
  function pause(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        stopHooks.delete(done);
        resolve();
      }
      stopHooks.add(done);
    });
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    const myGen = gen;
    try {
      while (queue.length && myGen === gen) {
        const item = queue.shift();
        const voiced = await item.fetched;
        if (myGen !== gen) break;
        if (pendingFace) {
          // the face first, the sentence FACE_LEAD_MS later (its subtitle comes with its sound)
          showFace();
          await pause(FACE_LEAD_MS);
          if (myGen !== gen) break;
        }
        let shown = false;
        const subtitle = () => {
          if (shown || myGen !== gen) return;
          shown = true;
          onSubtitle(item.text);
        };
        let played = false;
        if (voiced && !prefs().muted) played = await playVoiced(item, voiced, myGen, subtitle);
        if (!played && myGen === gen) {
          subtitle(); // not voiced (sound off, no voice, autoplay blocked, an audio error): the subtitle now
          await playSilent(item, myGen);
        }
        current = null;
        if (myGen === gen) renderer.setSpeech(null);
      }
    } finally {
      const mine = myGen === gen;
      if (mine) pumping = false;
      settleIdle(mine); // a pump that was stopped does not show a mood that came after the stop
    }
  }

  return {
    /**
     * Queue one sentence. voice=false → subtitle only (no /api/tts call). Sound off → also no call.
     * @param {string} text  @param {{lang?: string, voice?: boolean}} [opts]
     */
    say(text, { lang = 'en', voice = true } = {}) {
      const s = String(text || '').trim();
      if (!s) return;
      const item = { text: s, lang, voice: voice && !prefs().muted };
      item.fetched = fetchVoice(item, gen);
      queue.push(item);
      pump();
    },
    /**
     * The reply's mood ([[mood:…]]): onFace gets it FACE_LEAD_MS before the next sentence is heard, or when the speaker
     * goes idle with nothing more to say. A newer mood replaces one still waiting.
     */
    face(mood) {
      if (!mood) return;
      pendingFace = String(mood);
    },
    /** Silence now: drop the queue, stop the audio, abort the voice request on its way (and a mood still waiting). */
    stop() {
      gen += 1;
      pendingFace = null;
      inflight?.abort(); // the sentence on its way is no longer wanted
      inflight = null;
      queue = [];
      chain = Promise.resolve();
      for (const h of [...stopHooks]) h();
      stopHooks.clear();
      current = null;
      pumping = false;
      renderer.setSpeech(null);
      onSubtitle(null);
      for (const u of urls) URL.revokeObjectURL(u);
      urls.clear();
      settleIdle();
    },
    /** Resolves once everything queued has been said (or stopped). */
    idle() {
      if (!pumping && !queue.length) {
        showFace();
        return Promise.resolve();
      }
      return new Promise((r) => idleWaiters.push(r));
    },
    /** Loudness 0..1 of what is being said right now (for the sound bars). */
    level() {
      const c = current;
      if (!c) return 0;
      if (c.amps) {
        const k = Math.floor(c.clock.currentTime / c.amps.hop);
        return Math.min(1, (c.amps.frames[k] || 0) * 3.2);
      }
      return c.clock.paused ? 0 : 0.18 + 0.12 * Math.abs(Math.sin(c.clock.currentTime * 13));
    },
    /** Apply a new volume to the sentence playing now. */
    setVolume(v) {
      if (current?.audio) current.audio.volume = Math.max(0, Math.min(1, v));
    },
    get busy() { return pumping || queue.length > 0; },
  };
}
