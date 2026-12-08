// 타카키 앱(takaki/web/lib/visemes.js)에서 옮겨 온 파일 — 2026-11-20. 라운지 경로(/js/tk-*.js, /img/takaki/)에 맞춰 import 경로만 바꿨다.
// 글자 → 입모양. 브라우저와 테스트(node)가 같이 쓴다.
//
// 이미지 세트의 입모양은 아(a) 이(i) 우(u) 에(e) 오(o) 음(m, 다문 입) 여섯 가지다.
// 한글은 음절 하나에 중성 하나라서 중성 번호만 보면 입모양이 정해진다.
//   중성 번호 = ((코드 - 0xAC00) / 28) % 21,  초성 번호 = (코드 - 0xAC00) / 588,  종성(받침) 번호 = (코드 - 0xAC00) % 28
// 받침: ㅁ·ㅂ·ㅍ(과 ㄻ·ㄼ·ㄿ·ㅄ)은 음절 끝에 입술을 다문다('합니다'·'감사'), ㄴ·ㅇ 은 입을 반쯤 닫는다(w×0.45).
// ㅓ·ㅕ 는 2D·3D 이미지 세트에 따로 없어서 v 는 그대로 o 지만 shape:'eo'(입술이 둥글지 않은 벌림)를 같이 준다 — Live2D 가 쓴다.

// ㅏ ㅐ ㅑ ㅒ ㅓ ㅔ ㅕ ㅖ ㅗ ㅘ ㅙ ㅚ ㅛ ㅜ ㅝ ㅞ ㅟ ㅠ ㅡ ㅢ ㅣ
const JUNG = ['a', 'e', 'a', 'e', 'o', 'e', 'o', 'e', 'o', 'a', 'e', 'e', 'o', 'u', 'o', 'e', 'u', 'u', 'i', 'i', 'i'];
const EO = new Set([4, 6]);                       // ㅓ ㅕ
// 초성 ㅁ ㅂ ㅃ ㅍ 는 입술을 다물었다 연다
const LIP_CHO = new Set([6, 7, 8, 17]);
// 받침 ㄻ(10) ㄼ(11) ㄿ(14) ㅁ(16) ㅂ(17) ㅄ(18) ㅍ(26) 은 입술을 다물며 끝난다 · ㄴ(4) ㄵ(5) ㄶ(6) ㅇ(21) 은 반쯤 닫힌다
const LIP_JONG = new Set([10, 11, 14, 16, 17, 18, 26]);
const NASAL_JONG = new Set([4, 5, 6, 21]);
const CODA_MS = 60;                               // 받침 입모양 길이(음절의 30% 까지)
// 풀어쓴 중성 자모(U+1161–U+1175) — 정규화가 안 된 채 오는 경우 대비
const JAMO_V0 = 0x1161;

// 일본어 가나(2026-10-10): 가나 하나 = 모음 하나라서 표로 바로 정한다(가타카나는 히라가나로 바꿔 본다).
// ま·ば·ぱ 줄은 입술을 다물었다 연다. ー 는 앞 모음을 그대로 끈다(=), っ 은 잠깐 다문다(쉼).
// ん 은 다문 입(m) — 정렬의 m 이라서 audio.js 가 그 둘레 소리 골에서 입술을 닫고(lipClosure), 골이 없고 소리가 나면 소리 크기만큼 연다.
// 오·에 뒤의 う·い 는 긴소리라("そう"=소오, "せんせい"=센세에) 앞 모음을 끈다.
// 한자는 정렬에 읽기가 없다. 그래서 길이를 모라(약 130ms)로 나눠 아·에·오를 돌려 가며 놓고(guess), 모양을 30% 남짓 '아' 쪽으로 섞는다(mix).
// 여닫는 때·벌림은 어차피 소리 크기(VoiceMouth)가 정한다 — 한자 하나에 같은 입이 굳어 있지 않게만 한다
const KANA_ROWS = {
  a: 'あかさたなはまやらわがざだばぱぁゃゎ',
  i: 'いきしちにひみりぎじぢびぴぃゐ',
  u: 'うくすつぬふむゆるぐずづぶぷぅゅゔ',
  e: 'えけせてねへめれげぜでべぺぇゑ',
  o: 'おこそとのほもよろをごぞどぼぽぉょ',
};
const KANA_V = new Map();
for (const [v, row] of Object.entries(KANA_ROWS)) for (const ch of row) KANA_V.set(ch, v);
const KANA_LIP = new Set('まみむめもばびぶべぼぱぴぷぺぽ');
const LATIN_V = { a: 'a', e: 'e', i: 'i', o: 'o', u: 'u', y: 'i' };
const LATIN_LIP = new Set(['m', 'b', 'p']);
const LATIN_ROUND = new Set(['w', 'q']);

// 한 글자의 입모양: { v, lip, coda?, shape?, guess? } — v 가 null 이면 입을 쉰다(공백·문장부호).
//   lip = 초성에서 입술을 다문다 · coda 'lip' = 받침에서 다문다, 'nasal' = 받침에서 반쯤 닫는다 · shape 'eo' = ㅓ·ㅕ
//   guess = 읽기를 모르는 글자(한자) — timeline 이 모라로 나눠 아·에·오를 돌려 놓는다
export function charViseme(ch) {
  const cp = ch.codePointAt(0);
  if (cp >= 0xAC00 && cp <= 0xD7A3) {
    const idx = cp - 0xAC00;
    const jung = Math.floor(idx / 28) % 21, jong = idx % 28;
    const out = { v: JUNG[jung], lip: LIP_CHO.has(Math.floor(idx / 588)) };
    if (LIP_JONG.has(jong)) out.coda = 'lip'; else if (NASAL_JONG.has(jong)) out.coda = 'nasal';
    if (EO.has(jung)) out.shape = 'eo';
    return out;
  }
  if (cp >= JAMO_V0 && cp <= 0x1175) return { v: JUNG[cp - JAMO_V0], lip: false, ...(EO.has(cp - JAMO_V0) ? { shape: 'eo' } : {}) };
  if (cp >= 0x3131 && cp <= 0x318E) return { v: null, lip: false }; // ㅋㅋ 같은 낱자
  // 가나(가타카나는 히라가나 자리로 옮겨 본다)
  if ((cp >= 0x3041 && cp <= 0x3096) || (cp >= 0x30A1 && cp <= 0x30F6) || cp === 0x30FC) {
    if (cp === 0x30FC) return { v: '=', lip: false };                    // ー 장음
    const h = cp >= 0x30A1 ? String.fromCodePoint(cp - 0x60) : ch;
    if (h === 'ん') return { v: 'm', lip: false };
    if (h === 'っ') return { v: null, lip: false };
    const v = KANA_V.get(h);
    return v ? { v, lip: KANA_LIP.has(h) } : { v: '~', lip: false };
  }
  if ((cp >= 0x4E00 && cp <= 0x9FFF) || (cp >= 0x3400 && cp <= 0x4DBF) || cp === 0x3005) return { v: 'a', lip: false, guess: true };   // 한자(읽기 모름)
  const c = ch.toLowerCase();
  if (LATIN_V[c]) return { v: LATIN_V[c], lip: false };
  if (LATIN_LIP.has(c)) return { v: 'm', lip: false };
  if (LATIN_ROUND.has(c)) return { v: 'u', lip: false };
  if (/[a-z]/.test(c)) return { v: '~', lip: false };   // 자음: 앞 모음을 약하게 유지
  if (/[0-9]/.test(c)) return { v: 'a', lip: false };
  return { v: null, lip: false };
}

// 한자 입모양: 모라 하나 길이(ms)·돌려 쓰는 모음·'아' 쪽 섞기·벌림
export const KANJI = Object.freeze({ mora: 130, maxMorae: 3, vowels: ['a', 'e', 'o'], mix: 0.35, w: 0.8 });
// 긴소리로 읽는 모음 + 가나: 오 뒤 う, 에 뒤 い
const LONG_AFTER = { o: new Set('うウ'), e: new Set('いイ') };

/**
 * 정렬 정보(글자·시작ms·길이ms)를 입모양 타임라인으로.
 * 반환 [{ t, d, v, w, s?, mix? }] — t/d 는 ms, w 는 벌림 정도 0..1, s 는 모양 힌트('eo' = ㅓ·ㅕ, Live2D 만 본다),
 * mix 는 모양을 잘 모르는 만큼 '아' 쪽으로 섞을 몫(한자 — VoiceMouth·visemeWeights·Live2D LipSync 가 본다).
 * 한 음절 = [초성 ㅁ·ㅂ·ㅍ 이면 다문 입] → 모음 → [받침 ㅁ·ㅂ·ㅍ 이면 다문 입 / ㄴ·ㅇ 이면 반쯤 닫힌 모음]
 */
export function timeline(chars, starts, durs) {
  const out = [];
  let prev = null;
  for (let k = 0; k < chars.length; k++) {
    const ch = String(chars[k] || '').normalize('NFC');
    const t = Number(starts[k]) || 0;
    const d = Math.max(0, Number(durs[k]) || 0);
    if (!ch) continue;
    const { v, lip, coda, shape, guess } = charViseme(ch);
    if (v === null) { out.push({ t, d, v: null, w: 0 }); prev = null; continue; }
    if (v === '~') { out.push({ t, d, v: prev || 'i', w: prev ? 0.45 : 0.3 }); continue; }
    if (v === '=') { out.push({ t, d, v: prev || 'a', w: prev ? 1 : 0.45 }); continue; }   // 장음 ー: 앞 모음을 그대로
    if (prev && LONG_AFTER[prev] && LONG_AFTER[prev].has(ch)) { out.push({ t, d, v: prev, w: 0.85 }); continue; }   // そう·せい: 긴소리
    if (guess) {
      // 한자: 모라로 나눠 아·에·오를 돌려 가며(글자마다 시작 모음이 다르다) — 모양은 어림이라 '아' 쪽으로 섞는다
      const n = Math.max(1, Math.min(KANJI.maxMorae, Math.round(d / KANJI.mora)));
      const k0 = ch.codePointAt(0) % KANJI.vowels.length;
      for (let i = 0; i < n; i++) {
        const vv = KANJI.vowels[(k0 + i) % KANJI.vowels.length];
        out.push({ t: t + (d * i) / n, d: d / n, v: vv, w: KANJI.w, mix: KANJI.mix });
        prev = vv;
      }
      continue;
    }
    const vowel = (t0, d0, w = 1) => out.push(shape ? { t: t0, d: d0, v, w, s: shape } : { t: t0, d: d0, v, w });
    // 앞(초성)·뒤(받침) 몫. 모음이 음절의 40% 는 남게
    const head = lip && d > 40 ? Math.min(70, d * 0.35) : 0;
    const tail = coda && d > 60 ? Math.min(CODA_MS, d * 0.3, d - head - d * 0.4) : 0;
    if (head) out.push({ t, d: head, v: 'm', w: 1 });
    vowel(t + head, d - head - Math.max(0, tail));
    if (tail > 0) {
      if (coda === 'lip') out.push({ t: t + d - tail, d: tail, v: 'm', w: 1 });
      else vowel(t + d - tail, tail, 0.45);
    }
    if (v !== 'm') prev = v;
  }
  return out;
}

// 입술 닫힘(ㅁ·ㅂ·ㅍ) 자리 찾기 — 소리로 여닫는 립싱크용(Live2D·2D·3D, audio.js voiceNow close). 글자 정렬은 ±0.1~0.3초 틀려서 정렬 시각에 그대로 다물면 소리 한가운데서 입을 닫는다.
// 정렬의 'm' 구간 [s, e](초) ±100ms 안에서 소리 크기 골(양옆 60ms 안의 가장 큰 곳보다 4 dB 넘게 낮은 곳)을 찾아 그 가운데 60ms 를 닫는다.
// 골이 없으면 정렬 시각이 조용할 때(−20 dBFS 아래)만 40ms. ampAt(t) = 그 시각 소리 크기(RMS) 또는 모르면 null → { s, e, by } | null
export const LIP_CLOSE = Object.freeze({ search: 0.1, side: 0.06, dip: 4, len: 0.06, fallbackLen: 0.04, fallbackDb: -20 });
export function lipClosure(s, e, ampAt, o = LIP_CLOSE) {
  const db = t => { const a = ampAt(t); return a == null ? null : 20 * Math.log10(Math.max(1e-5, a)); };
  const n = Math.round(o.side / AMP_HOP);
  let best = null;
  for (let t = s - o.search; t <= e + o.search + 1e-9; t += AMP_HOP) {
    const d = db(t);
    if (d == null) continue;
    let L = -Infinity, R = -Infinity;
    for (let k = 1; k <= n; k++) {
      const a = db(t - k * AMP_HOP), b = db(t + k * AMP_HOP);
      if (a != null) L = Math.max(L, a);
      if (b != null) R = Math.max(R, b);
    }
    if (L - d >= o.dip && R - d >= o.dip && (!best || d < best.d)) best = { t, d };
  }
  if (best) return { s: best.t - o.len / 2, e: best.t + o.len / 2, by: 'dip' };
  const d0 = db(s);
  return d0 != null && d0 < o.fallbackDb ? { s, e: s + o.fallbackLen, by: 'align' } : null;
}

/** 정렬 정보가 없을 때(개발용 TTS): 글자를 발화 길이에 고르게 편다. */
export function evenAlignment(text, totalMs, leadMs = 60) {
  const chars = Array.from(String(text || ''));
  const weight = ch => (/\s/.test(ch) ? 0.5 : /[.,!?…~。、！？]/.test(ch) ? 1.2 : /[가-힣]/.test(ch) ? 1.6 : /[\u4E00-\u9FFF]/.test(ch) ? 1.8 : /[\u3041-\u30FF]/.test(ch) ? 1.1 : 1);
  const total = chars.reduce((a, c) => a + weight(c), 0) || 1;
  const span = Math.max(0, totalMs - leadMs * 2);
  const starts = [], durs = [];
  let t = leadMs;
  for (const c of chars) {
    const d = (weight(c) / total) * span;
    starts.push(Math.round(t));
    durs.push(Math.round(d));
    t += d;
  }
  return { chars, charStartTimesMs: starts, charDurationsMs: durs };
}

// ── 소리 크기 ──────────────────────────────────────────────
// 입을 "언제" 여닫을지는 글자 정렬보다 실제 소리가 정확하다. ElevenLabs v3 정렬은 글자 길이를 조각 안에서 고르게 나눈 어림값이라
// 실제 소리보다 ±0.1~0.3초 틀린다(2026-09-26 데모 실측: "헐" 정렬 400ms · 소리 110ms, "Okay" 정렬 1518ms · 소리 1720ms).
// 그래서 조각마다 PCM 의 짧은 창 RMS 를 재생 시각에 같이 놓고(audio.js ampNow·voiceNow), 아바타는 여닫는 때·벌림을 이 값으로, 모양만 정렬 모음으로 정한다(아래 VoiceMouth — Live2D·2D·3D 같이).
export const AMP_HOP = 0.01;     // 10ms 마다 한 값
export const AMP_WIN = 0.03;     // 가운데 기준 ±15ms 창(창이 짧으면 음절 안에서도 값이 튄다)

// PCM16(Int16Array 또는 수 배열) → 10ms 마다 RMS(0..1, 풀스케일 = 1). 창은 조각 안으로 자른다
export function ampFrames(pcm, rate, hop = AMP_HOP, win = AMP_WIN) {
  const n = pcm.length;
  const h = Math.max(1, Math.round(rate * hop)), half = Math.max(1, Math.round(rate * win / 2));
  const out = new Float32Array(Math.ceil(n / h));
  for (let f = 0; f < out.length; f++) {
    const c = f * h + (h >> 1);
    const a = Math.max(0, c - half), b = Math.min(n, c + half);
    let s = 0;
    for (let i = a; i < b; i++) { const v = pcm[i] / 32768; s += v * v; }
    out[f] = b > a ? Math.sqrt(s / (b - a)) : 0;
  }
  return out;
}

// ── 소리로 여닫는 입 (Live2D·2D·3D 같이) ─────────────────────────

const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
// RMS(풀스케일 1) → dBFS
export const toDb = rms => 20 * Math.log10(Math.max(1e-6, Number(rms) || 0));
// 입모양 이름(v)과 모양 힌트(s) — live2d-motion.js MOUTH_SHAPES 의 열쇠와 같다
const SHAPE_KEYS = new Set(['a', 'i', 'u', 'e', 'o', 'eo', 'm']);

// 소리 크기(RMS, 풀스케일 = 1) → 입 벌림 0..1: −44 dBFS 에서 0, 위로 갈수록 부드럽게 눕는다(w = 1 − e^(−2.2x), x = −44→−6 dB 를 0→1).
// 예전 곧은 선(−12 dB 에서 1)은 모음(−8~−14 dB)이 전부 1 로 붙어서 입이 "닫힘 / 활짝" 두 가지로만 보였다.
// 타카키 v3 목소리 10ms RMS(2026-09-26): 모음 −20 ~ −8, 자음·이음 −40 ~ −25, 문장 사이 숨·바닥 소리 −37 ~ −45, 쉼 −50 아래
export const AMP_DB = Object.freeze({ lo: -44, hi: -6, knee: 2.2 });
export function ampOpen(rms, { lo = AMP_DB.lo, hi = AMP_DB.hi, knee = AMP_DB.knee } = {}) {
  const x = Math.min(1.4, Math.max(0, (toDb(rms) - lo) / (hi - lo)));
  return x <= 0 ? 0 : Math.min(1, 1 - Math.exp(-knee * x));
}
// 소리 게이트(히스테리시스): 닫혀 있으면 −32 dBFS 를 넘어야 열리고(정렬이 쉼이면 −26 — 숨소리 무시), 열려 있으면 −37 아래로 가야 닫힌다.
// 닫히면 적어도 60ms 는 닫힌 채 — 음절 사이 골에서 입이 파르르 떨지 않게
export const GATE = Object.freeze({ open: -32, close: -37, pause: -26, minClosed: 0.06 });

// 입모양(글자 정렬) + 소리 크기 → {v, w, s, voiced, mix}. 언제·얼마나 열지는 소리가, 어떤 모양으로 열지는 정렬 모음이 정한다.
//   게이트가 닫혔으면 정렬이 모음이어도 닫는다(ㅁ·ㅂ 이면 다문다). 열렸는데 정렬이 쉼·ㅁ 이면 마지막 모음 모양(없으면 e) + 30% 아 —
//   v3 정렬은 글자 시각이 ±0.1~0.3초 틀려서 정렬만 믿으면 첫 낱말이 소리 없이 벌어지거나 소리 나는데 다문다.
//   close(입술 닫힘, audio.js voiceNow — 정렬 ㅁ·ㅂ·ㅍ 둘레의 소리 골)면 소리가 나도 다문다. dt 는 초
export class VoiceMouth {
  constructor() { this.lastV = null; this.lastS = null; this.on = false; this.closed = 1; }
  step(m, amp, { close = false, dt = 1 / 60 } = {}) {
    const v = m && SHAPE_KEYS.has(m.v) ? m.v : null;
    const sure = v && v !== 'm';
    if (sure) { this.lastV = v; this.lastS = m.s || null; }
    const db = toDb(amp);
    if (this.on) { if (db < GATE.close) { this.on = false; this.closed = 0; } }
    else {
      this.closed += dt;
      if (this.closed >= GATE.minClosed && db >= (v ? GATE.open : GATE.pause)) this.on = true;
    }
    if (!this.on) return v === 'm' ? { v: 'm', w: 1, voiced: false } : { v: null, w: 0, voiced: false };
    if (close) return { v: 'm', w: 1, voiced: true };
    const out = { v: sure ? v : this.lastV || 'e', w: ampOpen(amp), voiced: true };
    const s = sure ? m.s : this.lastS;
    if (s) out.s = s;
    if (!sure) out.mix = 0.3;
    else if (m.mix > 0) out.mix = clamp01(Number(m.mix));     // 어림 모양(한자)
    return out;
  }
}

// 2D·3D 아바타의 입(Live2D 는 Live2DAnimator 가 VoiceMouth 를 바로 쓴다). 매 프레임
//   mouth = audio.js mouthNow() (글자 정렬 입모양), voice = voiceNow(lead) 의 { amp, close }
//   → voice 가 있으면 VoiceMouth: 여닫는 때·벌림(w)은 소리, 모양(v)만 정렬 모음. voice 가 없거나 amp 가 null 이면 예전처럼 정렬 입모양 그대로.
//   반환 { v, w, s?, mix?, voiced? } | null — null 이면 입을 쉰다(2D 는 바탕·표정 입, 3D 는 다문 입)
export class AvatarMouth {
  constructor() { this.gate = new VoiceMouth(); }
  step(mouth, voice, dt = 1 / 60) {
    if (!voice || voice.amp == null) return mouth || null;
    const o = this.gate.step(mouth || null, Number(voice.amp) || 0, { close: Boolean(voice.close), dt });
    return o.v ? o : null;
  }
}

// 입모양 하나 → 입모양별 가중치 { a, i, u, e, o, m }(합 ≤ 1). mix(모양을 잘 모를 때, VoiceMouth)는 그만큼을 '아'로 옮긴다 —
// 2D 는 { mix: false }: 그린 입 두 장을 섞으면 입이 겹쳐 보인다
export const VISEME_KEYS = Object.freeze(['a', 'i', 'u', 'e', 'o', 'm']);
export function visemeWeights(m, { mix = true } = {}) {
  const out = { a: 0, i: 0, u: 0, e: 0, o: 0, m: 0 };
  if (!m || !Object.hasOwn(out, m.v)) return out;
  const w = clamp01(Number.isFinite(m.w) ? m.w : 1);
  const k = mix && m.v !== 'm' && m.mix ? clamp01(Number(m.mix) || 0) : 0;
  out[m.v] += w * (1 - k);
  out.a += w * k;
  return out;
}
