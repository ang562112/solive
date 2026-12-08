// Character room · microphone. Press → getUserMedia + MediaRecorder. It stops by itself 0.9 s after the speaker goes
// quiet (RMS of the input), or at 15 s, or when pressed again. The recording goes to POST /api/stt (Task 5:
// body audio/webm or audio/mp4, ≤ 1.5 MB → {text, lang}).
// A refused or missing microphone throws {code:'mic_denied'|'mic_missing'|'mic_busy'|'mic_unsupported'|'mic_error'};
// the page shows a red note and the text box keeps working.
//
//   const mic = createMic({ onLevel, onState });
//   const rec = await mic.record();   // → {blob, mime} | null (nothing said / cancelled)
//   mic.stop()      finish now (keep what was said)      mic.dispose()   drop everything, release the device
//   const { text, lang } = await transcribe(rec.blob, rec.mime, { signal, hint })   // signal: abort on unmount; hint: talkLang

import { LANGS, roomError } from './chat.js';

export const MIC = Object.freeze({
  silenceMs: 900, // quiet this long after speech → stop
  maxMs: 15_000, // hard stop
  noVoiceMs: 8_000, // nothing said at all → give up
  voiceRms: 0.018, // input RMS (full scale 1) that counts as speech
  pollMs: 50,
  maxBytes: 1_500_000,
});

const MIMES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4'];

/** First recording type this browser supports (webm in Chrome/Firefox, mp4 in Safari), or '' for the default. */
export function pickMime(MR = globalThis.MediaRecorder) {
  if (!MR?.isTypeSupported) return '';
  return MIMES.find((m) => MR.isTypeSupported(m)) || '';
}

function micCode(e) {
  const n = e?.name || '';
  if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') return 'mic_denied';
  if (n === 'NotFoundError' || n === 'OverconstrainedError' || n === 'DevicesNotFoundError') return 'mic_missing';
  if (n === 'NotReadableError' || n === 'TrackStartError' || n === 'AbortError') return 'mic_busy';
  return 'mic_error';
}

/**
 * @param {{onLevel?: (rms: number) => void, onState?: (state: 'idle'|'starting'|'recording') => void, opts?: object}} [o]
 */
export function createMic({ onLevel = () => {}, onState = () => {}, opts = {} } = {}) {
  const cfg = { ...MIC, ...opts };
  let run = null; // {stream, recorder, ctx, timer, finish}
  let disposed = false;

  function release(r) {
    if (!r || r.released) return;
    r.released = true;
    clearInterval(r.timer);
    for (const tr of r.stream?.getTracks?.() || []) {
      try { tr.stop(); } catch { /* ignore */ }
    }
    try { r.ctx?.close()?.catch?.(() => {}); } catch { /* ignore */ }
    onLevel(0);
  }

  async function record() {
    if (run) return null;
    const md = globalThis.navigator?.mediaDevices;
    if (!md?.getUserMedia || typeof globalThis.MediaRecorder !== 'function') throw roomError('mic_unsupported');
    onState('starting');
    let stream;
    try {
      stream = await md.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    } catch (e) {
      onState('idle');
      throw roomError(micCode(e), e?.message);
    }
    if (disposed) {
      for (const tr of stream.getTracks()) tr.stop();
      onState('idle');
      return null;
    }
    const mime = pickMime();
    let recorder;
    try {
      recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    } catch (e) {
      for (const tr of stream.getTracks()) tr.stop();
      onState('idle');
      throw roomError('mic_error', e?.message);
    }
    // loudness of the input (for the bars and the end-of-speech check)
    let analyser = null;
    let ctx = null;
    try {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      ctx = new AC();
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
    } catch {
      analyser = null; // no level: the recording still stops at maxMs or on the second press
    }
    const buf = analyser ? new Float32Array(analyser.fftSize) : null;
    const chunks = [];
    const r = { stream, recorder, ctx, timer: null, keep: true, said: false };
    run = r;

    const done = new Promise((resolve) => {
      recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
      recorder.onstop = () => {
        release(r);
        if (run === r) run = null;
        onState('idle');
        const type = (recorder.mimeType || mime || 'audio/webm').split(';')[0];
        const blob = new Blob(chunks, { type });
        resolve(r.keep && r.said && blob.size > 0 ? { blob, mime: type } : null);
      };
    });

    r.finish = (keep = true) => {
      if (r.stopping) return;
      r.stopping = true;
      r.keep = keep;
      clearInterval(r.timer);
      try {
        if (recorder.state !== 'inactive') recorder.stop();
        else recorder.onstop?.();
      } catch {
        recorder.onstop?.();
      }
    };

    const t0 = performance.now();
    let lastVoice = 0;
    r.timer = setInterval(() => {
      const now = performance.now();
      let rms = 0;
      if (analyser) {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
        rms = Math.sqrt(sum / buf.length);
      }
      onLevel(rms);
      if (rms >= cfg.voiceRms) {
        r.said = true;
        lastVoice = now;
      }
      if (now - t0 >= cfg.maxMs) r.finish(true);
      else if (analyser && r.said && now - lastVoice >= cfg.silenceMs) r.finish(true);
      else if (analyser && !r.said && now - t0 >= cfg.noVoiceMs) r.finish(true);
    }, cfg.pollMs);
    if (!analyser) r.said = true; // cannot tell: keep what was recorded

    recorder.start(250);
    onState('recording');
    return done;
  }

  return {
    record,
    /** Finish now and keep the recording. */
    stop() { run?.finish(true); },
    /** Finish now and throw the recording away. */
    cancel() { run?.finish(false); },
    /** Page unmount: release the microphone, nothing more will start. */
    dispose() {
      disposed = true;
      const r = run;
      run = null;
      if (!r) return;
      r.keep = false;
      r.finish(false);
      release(r); // tracks stop even if the recorder never fires onstop
    },
    get recording() { return !!run; },
  };
}

/**
 * POST /api/stt with the recording as the body → {text, lang}.
 * hint: the language of the talk (chat.js talkLang) → /api/stt?hint=ko|en|ja. The server reads the recording once more
 * in it when the transcriber heard another language (R38). lang is one of ko/en/ja, or the hint when the server answered
 * anything else (an older server sent Scribe's language as it was, e.g. 'zh'); null only with neither.
 * signal: abort it (page unmount) — a recording nobody will read is not transcribed (and not paid for) once the server
 * notices the closed request. Errors: stt_empty · stt_too_long · aborted · timeout · network · the server's code.
 * @param {Blob} blob  @param {string} mime e.g. 'audio/webm'
 */
export async function transcribe(blob, mime, { fetch: fetchImpl, signal, timeoutMs = 30_000, hint } = {}) {
  if (!blob || blob.size === 0) throw roomError('stt_empty');
  if (blob.size > MIC.maxBytes) throw roomError('stt_too_long');
  const want = LANGS.includes(hint) ? hint : null;
  const doFetch = fetchImpl || globalThis.fetch;
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  let timedOut = false;
  const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs) : null;
  const stopped = () => roomError(timedOut ? 'timeout' : 'aborted', timedOut ? 'no transcript in time' : 'aborted');
  try {
    let res;
    try {
      res = await doFetch(want ? `/api/stt?hint=${want}` : '/api/stt', {
        method: 'POST',
        headers: { 'content-type': (mime || blob.type || 'audio/webm').split(';')[0], accept: 'application/json' },
        credentials: 'same-origin',
        body: blob,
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
    return { text: typeof data?.text === 'string' ? data.text.trim() : '', lang: LANGS.includes(data?.lang) ? data.lang : want };
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
