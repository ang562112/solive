// Task M2 (2026-12-08): Solumi's mouth and eyes without double layers — fake clock, fake patches (no canvas, no art).
//
//   mouth   one opaque picture per frame: closed (rest · m) / small (i · e · u) / large (a · o); a swap ends in that frame,
//           a picture stays ≥ 66 ms (m ≥ 50 ms), small ↔ large has two thresholds (hysteresis), opening is never opacity,
//           the sound is read AMP_LEAD (0–40 ms) ahead
//   eyes    the expression's eye patch swaps while a blink has the eyes shut; when no blink can come it swaps in ≤ 50 ms,
//           the visible face never goes A → B → A, changes are ≥ 700 ms apart, wide patches never let the base show through
// R4 (판정 R49, M2 리뷰 r1 Minor): m3 같은 모음이 길면 골에서 같은 입을 조금 작게(DIP) — 큰 입이 300ms 넘게 멈추지 않는다 ·
//           한 프레임짜리 입술 닫힘(m)이 앞 그림 머묾에 묻히지 않는다(앞 그림은 50ms 에서 끊김) · m1 깜박임 아래 바꿀 때 감은 눈은 불투명 ·
//           m2 소리 문(GATE)의 열림/닫힘 문턱 둘과 닫힘 최소 60ms

import test from 'node:test';
import assert from 'node:assert/strict';
import { AMP_LEAD, Avatar, BLINK_MS, DIP_LOOK, FACE_MIN_GAP_MS, FACE_SWAP_MS, FACE_WAIT_BLINK_MS } from '../src/web/avatar/tk-avatar.js';
import { DIP, DIP_SCALE, MOUTH_FLAP, MouthFlap, holdBefore, mouthPicture } from '../src/web/avatar/tk-mouth.js';
import { AvatarMouth, GATE, ampOpen } from '../src/web/avatar/tk-visemes.js';

const FRAME = 1000 / 60;
const SHOW = 0.15; // "보인다" = 이보다 진하게 그렸다(측정 도구 analyse.mjs 와 같은 문턱)
const mulberry = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function withRandom(rnd, fn) {
  const real = Math.random;
  Math.random = rnd;
  try { return fn(); } finally { Math.random = real; }
}

// ---- MouthFlap (pure) --------------------------------------------------------------------------------------------------

/** Pictures shown frame by frame → runs [{ pic, ms, next }] (the last, unfinished run dropped). */
function runs(pics) {
  const out = [];
  for (const [now, pic] of pics) {
    const last = out.at(-1);
    if (last && last.pic === pic) continue;
    if (last) { last.ms = now - last.t; last.next = pic; }
    out.push({ pic, t: now });
  }
  return out.slice(0, -1);
}

test('입 그림: 작은 소리는 한 단 작은 그림(a→e, o→u), i·e·u 는 그대로, ㅁ은 다문 입술, 없음은 쉬는 입', () => {
  assert.equal(mouthPicture({ v: 'a' }, true), 'a');
  assert.equal(mouthPicture({ v: 'a' }, false), 'e');
  assert.equal(mouthPicture({ v: 'o' }, true), 'o');
  assert.equal(mouthPicture({ v: 'o' }, false), 'u');
  for (const v of ['i', 'e', 'u']) for (const big of [true, false]) assert.equal(mouthPicture({ v }, big), v);
  assert.equal(mouthPicture({ v: 'm' }, true), 'm');
  assert.equal(mouthPicture(null, true), 'rest');
  assert.equal(mouthPicture({ v: null }, false), 'rest');
});

test('입 그림 머묾: 매 프레임 모양이 바뀌어도 한 그림은 66ms 이상(ㅁ 50ms 이상) 보이고, 바꿈은 그 프레임에 끝난다', () => {
  const flap = new MouthFlap();
  const shapes = ['a', 'i', 'm', 'o', 'u', 'e', 'm', null];
  const pics = [];
  for (let k = 0, now = 0; now < 4000; k++, now += FRAME) pics.push([now, flap.step(shapes[k % shapes.length] ? { v: shapes[k % shapes.length], w: 0.9 } : null, now)]);
  const r = runs(pics);
  assert.ok(r.length > 30, `바뀐 횟수 ${r.length}`);
  // ㅁ 이 오가는 바꿈만 50ms(R49 m3 — 앞 그림을 holdM 에서 끊는다), 나머지는 66ms
  for (const { pic, ms, next } of r) assert.ok(ms >= holdBefore(pic, next) - 1e-9, `${pic}→${next} ${ms.toFixed(1)}ms`);
  // ㅁ 이 없으면 모든 그림이 66ms 이상
  const noM = new MouthFlap();
  const open = ['a', 'i', 'o', 'u', 'e', null];
  const pics2 = [];
  for (let k = 0, now = 0; now < 3000; k++, now += FRAME) pics2.push([now, noM.step(open[k % open.length] ? { v: open[k % open.length], w: 0.9 } : null, now)]);
  const r2 = runs(pics2);
  assert.ok(r2.length > 20, `바뀐 횟수 ${r2.length}`);
  for (const { pic, ms } of r2) assert.ok(ms >= MOUTH_FLAP.hold - 1e-9, `${pic} ${ms.toFixed(1)}ms`);
  assert.equal(MOUTH_FLAP.hold, 66);
  assert.equal(MOUTH_FLAP.holdM, 50);
  assert.equal(holdBefore('a', 'i'), 66);
  assert.equal(holdBefore('a', 'm'), 50);
  assert.equal(holdBefore('m', 'a'), 50);
  assert.equal(holdBefore('a' + DIP, 'rest'), 50, '작게 끼운 입이 다물 때(모음 끝 골) — 늦게 닫히지 않게');
  assert.equal(holdBefore('a' + DIP, 'a'), 66);
  // 머묾이 끝났으면 원하는 그림이 바로(같은 프레임) 나온다 — 중간 섞기 단계가 없다
  const f = new MouthFlap();
  f.step({ v: 'a', w: 0.9 }, 0);
  assert.equal(f.step({ v: 'i', w: 0.9 }, 70), 'i');
});

test('입 벌림 히스테리시스: 문턱 둘(bigOn · bigOff) 사이 소리에서는 크게/작게가 떨지 않는다 · 한 모음 안에서는 작아지지 않는다', () => {
  const { bigOn, bigOff } = MOUTH_FLAP;
  assert.ok(bigOn - bigOff >= 0.08, `문턱 간격 ${bigOn - bigOff}`);
  const flap = new MouthFlap();
  let now = 0;
  const step = (w, v = 'a') => flap.step({ v, w }, (now += 100)); // 100ms 간격이라 머묾은 걸리지 않는다
  for (const w of [0.70, 0.68, 0.72, 0.66, 0.73]) assert.equal(step(w), 'e', `작은 쪽에서 ${w}`);
  assert.equal(step(bigOn + 0.01), 'a', '문턱 위로 올라가면 큰 입');
  for (const w of [0.70, 0.66, 0.72, 0.65, bigOff]) assert.equal(step(w), 'a', `큰 쪽에서 ${w} — 아래 문턱까지는 그대로`);
  // 같은 모음 안에서 아래 문턱 밑(골): 작은 그림 e 가 아니라 같은 입을 조금 작게(R49 m3) — 위 문턱에 닿으면 다시 큰 입
  assert.equal(step(0.3), 'a' + DIP, '같은 모음의 골');
  assert.equal(step(0.70), 'a' + DIP, '위 문턱 밑이면 작게 그대로');
  assert.equal(step(bigOn), 'a', '위 문턱에 닿으면 큰 입');
  assert.equal(step(0.68, 'o'), 'o', '모음이 바뀌어도 아래 문턱 위면 큰 입');
  assert.equal(step(bigOff - 0.01, 'a'), 'e', '모음이 바뀔 때 아래 문턱 밑이면 작은 입');
  assert.equal(step(0.70, 'o'), 'u', '작은 쪽에서는 위 문턱을 넘어야 커진다');
  // 경계 둘레에서 흔들리는 소리: 문턱 하나였다면 수십 번 바뀌었을 것
  const rnd = mulberry(3);
  const g = new MouthFlap();
  let flips = 0, prev = null, naive = 0, prevNaive = null;
  for (let k = 0; k < 600; k++) {
    const w = 0.69 + (rnd() - 0.5) * 0.09;
    const pic = g.step({ v: 'a', w }, k * 100);
    if (prev && pic !== prev) flips++;
    prev = pic;
    const n = w >= 0.69 ? 'a' : 'e';
    if (prevNaive && n !== prevNaive) naive++;
    prevNaive = n;
  }
  assert.ok(naive > 100 && flips <= 2, `히스테리시스 ${flips}번 · 문턱 하나 ${naive}번`);
});

/** "10.00 tUSDCで" 처럼 같은 모음 'a' 가 700ms — 큰 소리 사이에 골 둘(260ms −26 dB 쯤 · 520ms −34 dB 쯤, M2 리뷰 det 4.94~5.64초) */
const longA = (s) => (s < 240 ? 0.9 : s < 320 ? 0.54 : s < 500 ? 0.9 : s < 580 ? 0.42 : 0.9);

test('R49 m3: 같은 모음이 길어도(700ms 골 둘) 큰 입은 300ms 넘게 이어지지 않는다 — 골마다 같은 입을 조금 작게 한 번', () => {
  const flap = new MouthFlap();
  const pics = [];
  let now = 0;
  for (; now < 700; now += FRAME) pics.push([now, flap.step({ v: 'a', w: longA(now) }, now)]);
  pics.push([now, flap.step(null, now)]);
  for (; now < 900; now += FRAME) pics.push([now, flap.step(null, now)]);
  const r = runs(pics);
  const big = r.filter((x) => x.pic === 'a');
  assert.ok(big.length >= 2, r.map((x) => `${x.pic}:${x.ms.toFixed(0)}`).join(' '));
  for (const x of big) assert.ok(x.ms <= 300, `큰 입 ${x.ms.toFixed(0)}ms`);
  // 골 둘 = 작게 두 번(골마다 한 번), 작은 그림 e 로 바뀌지는 않는다(같은 모음 안)
  assert.equal(r.filter((x) => x.pic === 'a' + DIP).length, 2, r.map((x) => x.pic).join(' '));
  assert.ok(!r.some((x) => x.pic === 'e'), '같은 모음 안에서는 e 로 바뀌지 않는다');
  for (const x of r) assert.ok(x.ms >= holdBefore(x.pic, x.next) - 1e-9, `${x.pic}→${x.next} ${x.ms.toFixed(0)}ms`);
  // 예전 규칙(한 모음 안에서는 작아지지 않음)이라면 700ms 내내 큰 입이었다
  const old = new MouthFlap({ ...MOUTH_FLAP, bigOff: -1 });
  const oldPics = [];
  for (let t = 0; t < 700; t += FRAME) oldPics.push([t, old.step({ v: 'a', w: longA(t) }, t)]);
  oldPics.push([700, old.step(null, 700)]);
  assert.ok(runs(oldPics).some((x) => x.pic === 'a' && x.ms > 600));
  // 큰 입이 아직 머묾(66ms)을 못 채웠으면 골이 와도 그대로 — 열자마자 작아지지 않는다
  const f = new MouthFlap();
  f.step({ v: 'a', w: 0.9 }, 0);
  assert.equal(f.step({ v: 'a', w: 0.3 }, 40), 'a');
  assert.equal(f.step({ v: 'a', w: 0.3 }, 70), 'a' + DIP);
  // 모음이 바뀌며 큰 입이 이어질 때(o → a), 새 모음의 큰 입을 한 번도 못 보였으면 골이 와도 먼저 큰 입부터
  const h = new MouthFlap();
  h.step({ v: 'o', w: 0.9 }, 0);
  assert.equal(h.step({ v: 'a', w: 0.68 }, 20), 'o');
  assert.equal(h.step({ v: 'a', w: 0.3 }, 40), 'o');
  assert.equal(h.step({ v: 'a', w: 0.3 }, 70), 'a', '새 모음의 큰 입이 먼저');
  assert.equal(h.step({ v: 'a', w: 0.3 }, 140), 'a' + DIP);
  // 작은 a(e 그림)에서는 끼우지 않는다 — 큰 입에만
  const g = new MouthFlap();
  g.step({ v: 'a', w: 0.7 }, 0);
  assert.equal(g.step({ v: 'a', w: 0.3 }, 100), 'e');
  assert.equal(DIP_SCALE, 0.85);
});

test('R49 m3: 한 프레임짜리 입술 닫힘(ㅁ)도 보인다 — 앞 그림은 50ms 에서 끊고, ㅁ 은 50ms 안에 나온다', () => {
  for (const at of [17, 33, 50, 66, 83]) {
    const flap = new MouthFlap();
    const pics = [];
    let now = 0;
    // a 를 연 지 at ms 뒤 한 프레임만 ㅁ, 다음은 i
    for (; now < 400; now += FRAME) {
      const v = Math.abs(now - at) < FRAME / 2 ? 'm' : now < at ? 'a' : 'i';
      pics.push([now, flap.step({ v, w: 0.9 }, now)]);
    }
    const r = runs(pics);
    const m = r.find((x) => x.pic === 'm');
    assert.ok(m, `${at}ms 의 ㅁ 이 사라졌다: ${r.map((x) => `${x.pic}:${x.ms.toFixed(0)}`).join(' ')}`);
    assert.ok(m.t - at <= MOUTH_FLAP.holdM + 1e-6, `ㅁ 이 ${(m.t - at).toFixed(0)}ms 늦게`);
    assert.ok(m.ms >= MOUTH_FLAP.holdM - 1e-6, `ㅁ ${m.ms.toFixed(0)}ms`);
    const before = r[r.indexOf(m) - 1];
    // 앞 그림은 holdM(50ms)이 차면 바로 ㅁ 에 자리를 내준다(66ms 까지 붙잡지 않는다)
    if (before) assert.ok(before.ms >= MOUTH_FLAP.holdM - 1e-6 && before.ms <= Math.max(MOUTH_FLAP.holdM, at) + FRAME, `앞 그림 ${before.ms.toFixed(0)}ms`);
  }
});

test('R49 m2: 소리 문(GATE) — 짧은 쉼(−34 dB 골 40ms)에는 닫히지 않고, 닫히면 60ms 이상 닫혀 있다', () => {
  const db = (d) => 10 ** (d / 20);
  const STEP = 10;
  const play = (series) => {
    const mouth = new AvatarMouth();
    return series.map(([d, ms]) => Array.from({ length: Math.round(ms / STEP) }, () => mouth.step({ v: 'a' }, { amp: db(d) }, STEP / 1000))).flat();
  };
  // 큰 소리 → −34 dB 40ms → 큰 소리: 열린 채(닫힘 문턱 −37 dB 은 열림 문턱 −32 dB 보다 낮다)
  const dip = play([[-15, 200], [-34, 40], [-15, 200]]);
  assert.ok(dip.every((o) => o && o.v === 'a'), `닫힌 프레임 ${dip.filter((o) => !o).length}`);
  // −34 dB 는 닫힌 입을 열지 못한다(열림 −32 dB)
  const shut = play([[-50, 200], [-34, 200]]);
  assert.ok(shut.every((o) => !o), '−34 dB 로는 열리지 않는다');
  // 한 번 닫히면(−45 dB 20ms) 곧바로 큰 소리가 와도 60ms 는 닫힌 채
  const out = play([[-15, 200], [-45, 20], [-15, 300]]);
  const closedAt = out.findIndex((o) => !o);
  assert.ok(closedAt > 0, '닫혔다');
  const reopen = out.findIndex((o, i) => i > closedAt && o);
  assert.ok(reopen > 0, '다시 열렸다');
  assert.ok((reopen - closedAt) * STEP >= GATE.minClosed * 1000 - 1e-6, `닫힌 시간 ${(reopen - closedAt) * STEP}ms`);
  assert.ok(GATE.close < GATE.open && GATE.open - GATE.close >= 4, `문턱 ${GATE.open} / ${GATE.close}`);
  assert.ok(GATE.minClosed >= 0.06);
  assert.ok(ampOpen(db(-15)) >= MOUTH_FLAP.bigOn, '큰 소리는 큰 입 쪽');
});

// ---- Avatar with fake patches ------------------------------------------------------------------------------------------

const P = (id) => ({ c: { id }, x: 0, y: 0 });

/** Solumi's Avatar with stand-in patches and a fake clock (performance.now). Each frame logs what drawFace drew. */
function rig(t, { laughing = false } = {}) {
  const clock = { now: 0 };
  t.mock.method(performance, 'now', () => clock.now);
  const av = new Avatar({ getContext: () => ({}) }, '/img/solumi/');
  const faces = ['happy', 'surprised', ...(laughing ? ['laughing'] : [])];
  av.exprAlpha = { blink: 0 };
  av.patches.eyes.blink = P('eye:blink');
  for (const e of faces) { av.exprAlpha[e] = 0; av.patches.eyes[e] = P('eye:' + e); }
  const pics = ['a', 'i', 'u', 'e', 'o', 'm', 'a' + DIP, 'o' + DIP]; // buildPatches 가 만드는 입 그림(DIP = 같은 입을 조금 작게)
  for (const v of pics) av.patches.mouth[v] = P('mouth:' + v);
  av.patches.mouth.rest = P('mouth:rest');
  for (const e of faces) {
    av.patches.mouth['expr:' + e] = P('mouth:expr:' + e);
    av.patches.articulation[e] = Object.fromEntries(pics.map((v) => [v, P(`mouth:${e}:${v}`)]));
  }
  av.blink = { next: 1e12, t0: 0, last: -Infinity };
  const frames = [];
  const tick = (each) => {
    clock.now += FRAME;
    each?.(clock.now);
    av.update(clock.now, FRAME);
    const drawn = [];
    av.drawFace({ set globalAlpha(a) { this.a = a; }, get globalAlpha() { return this.a ?? 1; }, drawImage(c) { drawn.push([c.id, this.a ?? 1]); } }, clock.now, false);
    const lid = drawn.find(([id]) => id === 'eye:blink');
    const f = { now: clock.now, drawn, shown: av.exprShown, expr: av.expr, alpha: { ...av.exprAlpha }, blink: !!lid, blinkAlpha: lid ? lid[1] : 0, reopen: av.reopenEyes };
    frames.push(f);
    return f;
  };
  const run = (ms, each) => { const end = clock.now + ms; while (clock.now + FRAME / 2 < end) tick(each); };
  return { av, clock, frames, tick, run };
}

/** Syllable-like speech: amplitude (RMS) and the aligned vowel at time t (ms). Quiet and loud syllables, lip closures. */
function speech(t0) {
  const vowels = ['a', 'i', 'm', 'o', 'e', 'a', 'u', 'o', 'm', 'a'];
  return {
    amp: (now) => {
      const s = now - t0;
      if (s < 0 || s > 2600) return 0.001;
      const k = Math.floor(s / 130), u = (s % 130) / 130;
      const peak = k % 3 === 1 ? 0.04 : 0.2;   // 한 음절 걸러 작은 소리(−28 dB) — 작은 입 그림이 나와야 한다
      return Math.max(0.002, peak * Math.sin(Math.PI * u));
    },
    vowel: (now) => { const s = now - t0; return s < 0 || s > 2600 ? null : { v: vowels[Math.floor(s / 130) % vowels.length] }; },
  };
}

const mouthDraws = (f) => f.drawn.filter(([id]) => id.startsWith('mouth:'));
/** 그린 입 패치 id → MouthFlap 의 그림 이름('mouth:happy:a_' → 'a_', 쉬는 입 · 표정의 입 → 'rest') */
const picOf = (id) => { const k = id.split(':').at(-1); return /^[aiueo]_?$|^m$/.test(k) ? k : 'rest'; };

test('입: 말하는 동안 매 프레임 입 그림은 딱 한 장 · 불투명 — 두 장이 함께 보이는 시간 0ms(≤ 34ms), 벌림은 투명도가 아니다', (t) => {
  const { av, clock, frames, run } = rig(t);
  const sp = speech(500);
  const leads = new Set();
  av.mouth = () => sp.vowel(clock.now);
  av.voice = (lead) => { leads.add(lead); return { amp: sp.amp(clock.now + lead * 1000), close: false }; };
  withRandom(mulberry(5), () => {
    run(1200);
    av.setExpression('happy');         // 말하는 도중 표정이 바뀌어도(입 묶음이 바뀌어도) 입은 한 장
    run(2400);
  });
  let both = 0;
  const pics = new Set();
  for (const f of frames) {
    const m = mouthDraws(f);
    assert.equal(m.length, 1, `${f.now.toFixed(0)}ms 입 그림 ${m.length}장`);
    for (const [id, a] of m) { assert.equal(a, 1, `${id} 투명도 ${a}`); pics.add(id); }
    if (m.filter(([, a]) => a > SHOW).length >= 2) both += FRAME;
  }
  assert.ok(both <= 34, `두 장이 함께 ${both}ms`);
  // 벌림은 그림으로: 작은 소리의 '아'는 작은 입(e), 큰 소리는 큰 입(a) — 둘 다 불투명
  assert.ok(pics.has('mouth:a') && pics.has('mouth:e'), [...pics].join(' '));
  assert.ok(pics.has('mouth:happy:m') || pics.has('mouth:m'), '입술 닫힘(ㅁ)도 그림 한 장');
  assert.ok([...pics].some((id) => id.startsWith('mouth:happy:')), '표정이 바뀌면 그 표정의 입 묶음');
  // 말소리는 AMP_LEAD 만큼 앞을 읽는다 — 입이 소리보다 0~40ms 먼저. 그 뒤 0.1초는 골에 작은 입을 끼울지(곧 닫히는가)만 본다(R49 m3)
  assert.equal([...leads][0], AMP_LEAD);
  assert.deepEqual([...leads].sort(), [AMP_LEAD, ...DIP_LOOK.map((s) => AMP_LEAD + s)].sort());
  assert.ok(Math.max(...DIP_LOOK) <= 0.1);
  assert.ok(AMP_LEAD >= 0 && AMP_LEAD <= 0.04, `AMP_LEAD ${AMP_LEAD}`);
  // 머묾: 다문 입(쉬는 입)에서 처음 벌린 뒤로, 그림은 66ms(ㅁ 이 오가면 50ms) 아래로 바뀌지 않는다
  const seq = frames.map((f) => [f.now, mouthDraws(f)[0][0]]);
  for (const { pic, ms, next } of runs(seq)) {
    const min = holdBefore(picOf(pic), picOf(next));
    assert.ok(ms >= min - 1e-6, `${pic}→${next} ${ms.toFixed(1)}ms`);
  }
});

test('입: 쉬는 입도 불투명한 한 장 — 표정 눈 패치 아래 끝에 걸린 그 표정의 입술이 비치지 않게(쉬는 표정 = 바탕 입)', (t) => {
  const { av, run, frames } = rig(t);
  run(200);
  assert.deepEqual(mouthDraws(frames.at(-1)), [['mouth:rest', 1]]);
  av.setExpression('surprised');
  run(300);
  assert.deepEqual(mouthDraws(frames.at(-1)), [['mouth:expr:surprised', 1]]);
});

test('R49 m3: 웃는 얼굴(a·e 가 한 장)에서도 같은 a 700ms 동안 큰 입이 300ms 넘게 멈추지 않는다 — 웃는 입을 조금 작게 끼운다', (t) => {
  const { av, clock, frames, run } = rig(t);
  run(200);
  av.setExpression('happy');
  run(1000); // 웃는 얼굴로 바뀐 뒤
  const t0 = clock.now + 100;
  // −14 dB(w 0.82) · 골 −30.5 dB(w 0.54) · −34.4 dB(w 0.42, 소리 문은 열린 채) — M2 리뷰가 잰 그 자리의 w
  const db = (s) => (s < 0 || s > 700 ? 0.0005 : [0.2, 0.03, 0.2, 0.019, 0.2][s < 240 ? 0 : s < 320 ? 1 : s < 500 ? 2 : s < 580 ? 3 : 4]);
  av.mouth = () => { const s = clock.now - t0; return s >= 0 && s <= 700 ? { v: 'a' } : null; };
  av.voice = (lead) => ({ amp: db(clock.now + lead * 1000 - t0), close: false });
  run(1100);
  const seq = frames.filter((f) => f.now >= t0 - 50).map((f) => [f.now, mouthDraws(f)[0][0]]);
  const r = runs(seq).slice(1); // 첫 줄은 창에 잘렸다
  const big = r.filter((x) => x.pic === 'mouth:happy:a');
  assert.ok(big.length >= 2, r.map((x) => `${x.pic}:${x.ms.toFixed(0)}`).join(' '));
  for (const x of big) assert.ok(x.ms <= 300, `웃는 큰 입 ${x.ms.toFixed(0)}ms`);
  assert.ok(r.some((x) => x.pic === 'mouth:happy:a' + DIP), '웃는 입을 조금 작게 한 그림');
  for (const x of r) assert.ok(x.ms >= holdBefore(picOf(x.pic), picOf(x.next)) - 1e-6, `${x.pic}→${x.next} ${x.ms.toFixed(0)}ms`);
});

test('R49 m3: 모음 끝에서 잦아드는 소리(곧 닫힘)에는 작은 입을 끼우지 않는다 — 다물 입이 늦지 않게', (t) => {
  // 큰 a 300ms → 80ms 동안 −20 → −50 dB 로 잦아들며 끝(골이 아니라 끝). 같은 소리에 끝 대신 다시 커지면 작은 입이 들어간다
  for (const ending of [true, false]) {
    const { av, clock, frames, run } = rig(t);
    run(200);
    const t0 = clock.now + 50;
    const dbAt = (s) => {
      if (s < 0) return -60;
      if (s < 300) return -14;
      if (s < 380) return -20 - (s - 300) * (ending ? 30 / 80 : 12 / 80); // ending: −50 dB 까지 · 아니면 −32 dB 골
      return ending ? -60 : -14;
    };
    const until = ending ? 380 : 600;
    av.mouth = () => { const s = clock.now - t0; return s >= 0 && s < until ? { v: 'a' } : null; };
    av.voice = (lead) => ({ amp: 10 ** (dbAt(clock.now + lead * 1000 - t0) / 20), close: false });
    run(900);
    const seq = frames.filter((f) => f.now >= t0).map((f) => [f.now, mouthDraws(f)[0][0]]);
    const dips = seq.filter(([, id]) => id === 'mouth:a' + DIP).length;
    if (ending) {
      assert.equal(dips, 0, '끝에서는 작은 입 없이 닫힌다');
      // 소리 문이 닫히는 때(−37 dB, s ≈ 345ms)보다 입이 늦게 닫히지 않는다(AMP_LEAD 만큼 먼저 읽으니 그보다 먼저)
      const closed = seq.find(([now, id]) => now - t0 > 300 && picOf(id) === 'rest');
      assert.ok(closed && closed[0] - t0 <= 345 + FRAME, `닫힌 때 ${closed && (closed[0] - t0).toFixed(0)}ms`);
    } else assert.ok(dips > 0, '골(다시 커지는 소리)에는 작은 입');
  }
  // 순수 함수: closingSoon 이면 골이어도 끼우지 않는다
  const f = new MouthFlap();
  f.step({ v: 'a', w: 0.9 }, 0);
  assert.equal(f.step({ v: 'a', w: 0.3 }, 80, { closingSoon: true }), 'a');
  assert.equal(f.step({ v: 'a', w: 0.3 }, 100), 'a' + DIP);
});

test('R49 m3: 화면에서도 한 프레임짜리 ㅁ 이 보인다 — 입 패치 머묾(drawMouth)도 ㅁ 앞에서는 50ms 에서 끊는다', (t) => {
  for (const at of [17, 33, 50]) {
    const { av, clock, frames, run } = rig(t);
    run(300);
    const t0 = clock.now + FRAME / 2;
    av.voice = null; // 정렬 입모양 그대로(소리 문 없이)
    av.mouth = () => {
      const s = clock.now - t0;
      if (s < 0 || s > 300) return null;
      return Math.abs(s - at) < FRAME / 2 ? { v: 'm' } : { v: s < at ? 'a' : 'i', w: 0.9 };
    };
    run(500);
    const seq = frames.filter((f) => f.now >= t0).map((f) => [f.now, mouthDraws(f)[0][0]]);
    const r = runs(seq);
    const m = r.find((x) => x.pic === 'mouth:m');
    assert.ok(m, `${at}ms 의 ㅁ 이 화면에 없다: ${r.map((x) => `${x.pic}:${x.ms.toFixed(0)}`).join(' ')}`);
    assert.ok(m.t - t0 - at <= MOUTH_FLAP.holdM + FRAME, `ㅁ 이 ${(m.t - t0 - at).toFixed(0)}ms 늦게`);
    const before = r[r.indexOf(m) - 1];
    assert.equal(before?.pic, 'mouth:a');
    assert.ok(before.ms <= MOUTH_FLAP.holdM + FRAME, `앞 입 ${before.ms.toFixed(0)}ms — 66ms 머묾이 ㅁ 을 막지 않는다`);
  }
});

test('R49 m3: buildPatches — 골에 끼우는 입(a_ · o_)은 같은 그림을 입술 축에서 세로 0.85 로 줄인 것(솔루미 웃는 a·e 가 한 장이어도 다르다)', async () => {
  const { readFile } = await import('node:fs/promises');
  const m = JSON.parse(await readFile(new URL('../public/img/solumi/manifest.json', import.meta.url), 'utf8'));
  const av = new Avatar({ getContext: () => ({}) }, '/img/solumi/');
  av.m = m;
  av.imgs = Object.fromEntries(Object.keys(m.frames).map((n) => [n, { name: n }]));
  av.patch = (img, region, off, sx = 1, sy = 1) => ({ src: img.name, region, sx, sy });
  av.buildPatches();
  const happy = av.patches.articulation.happy;
  assert.ok(happy, '웃는 얼굴 입 묶음');
  // 솔루미: 웃는 얼굴의 a 와 e 는 같은 그림(happy) — 그래서 작은 그림 e 로는 작아 보이지 않는다
  assert.deepEqual([happy.a.src, happy.e.src, happy.a.sy, happy.e.sy], ['happy', 'happy', 1, 1]);
  assert.deepEqual([happy['a' + DIP].src, happy['a' + DIP].sx, happy['a' + DIP].sy], ['happy', 1, DIP_SCALE]);
  assert.equal(happy['a' + DIP].region, m.regions.reactionMouth);
  assert.deepEqual([av.patches.mouth['a' + DIP].src, av.patches.mouth['a' + DIP].sy], ['speaking_a', DIP_SCALE]);
  assert.deepEqual([av.patches.mouth['o' + DIP].src, av.patches.mouth['o' + DIP].sy], ['speaking_o', DIP_SCALE]);
  assert.equal(av.patches.mouth['a' + DIP].region, m.regions.mouth);
  // 그림 고르기: 웃는 얼굴의 a_ 는 그 묶음의 a_, 작게 끼울 그림이 없는 묶음은 그 모음 그대로
  assert.equal(av.mouthPatch('happy', 'a' + DIP, true), happy['a' + DIP]);
  assert.equal(av.mouthPatch('idle', 'o' + DIP, true), av.patches.mouth['o' + DIP]);
  delete av.patches.mouth['o' + DIP];
  assert.equal(av.mouthPatch('idle', 'o' + DIP, true), av.patches.mouth.o);
});

/** Frames in which the eye patches are mid-swap: an expression's alpha strictly between 0 and 1. */
const mixing = (f) => Object.entries(f.alpha).some(([e, a]) => e !== 'blink' && a > 0.002 && a < 0.998);

test('눈: 표정 바꿈은 깜박여 감긴 동안에 일어나고 끝난다 — 뜬 눈 위로 두 표정이 섞여 보이는 프레임이 없다', (t) => {
  for (const recent of [false, true]) {
    const { av, frames, run, clock } = rig(t);
    run(1000);
    // recent: 방금(0.1초 전) 깜박였어도 한 번 더 감아서(두 번 깜박임) 그 안에서 바꾼다
    av.blink = { next: 1e12, t0: 0, last: recent ? clock.now - 100 : -Infinity };
    const at = clock.now;
    av.setExpression('happy');
    run(900);
    const changed = frames.filter((f) => f.now > at && (f.alpha.happy || 0) > 0.002);
    assert.ok(changed.length, '바뀌었다');
    const first = changed[0];
    assert.ok(first.now - at <= FACE_WAIT_BLINK_MS, `${(first.now - at).toFixed(0)}ms 만에 바꿈`);
    const swap = frames.filter((f) => f.now > at && mixing(f));
    assert.ok(swap.length >= 1 && swap.length * FRAME <= FACE_SWAP_MS + FRAME, `섞는 프레임 ${swap.length}`);
    for (const f of [first, ...swap]) {
      assert.ok(f.blink, `${(f.now - at).toFixed(0)}ms: 바꾸는 프레임에 감은 눈이 덮여 있다`);
      // R49 m1: 덮은 감은 눈은 불투명(1) — 비친 눈꺼풀 아래에서 바꾸면 두 표정이 비쳐 보인다
      assert.equal(f.blinkAlpha, 1, `${(f.now - at).toFixed(0)}ms: 감은 눈 투명도 ${f.blinkAlpha}`);
    }
    // 감은 눈은 언제나 한 장 불투명 — 반쯤 비친 눈꺼풀 프레임이 없다
    for (const f of frames) if (f.blink) assert.equal(f.blinkAlpha, 1, `${f.now.toFixed(0)}ms 감은 눈 ${f.blinkAlpha}`);
    // 바뀐 뒤 처음 눈을 뜬 프레임에는 이미 다 바뀌었다
    const open = frames.find((f) => f.now > first.now && !f.blink);
    assert.equal(open.alpha.happy, 1);
    assert.ok(BLINK_MS - FACE_SWAP_MS >= 2 * FRAME, '감긴 시간 안에 섞기가 끝날 틈');
  }
});

test('눈: 깜박일 수 없으면(놀람 · 깜박임이 오지 않음) 50ms 안에 바꾼다 · 웃음 뒤 다시 뜨는 눈도 50ms', (t) => {
  // 놀람: 깜박이지 않고 곧바로(놀라 크게 뜬 눈 위에는 깜박임을 그리지 않는다)
  {
    const { av, frames, run, clock } = rig(t);
    run(500);
    const at = clock.now;
    av.setExpression('surprised');
    run(600);
    const changed = frames.filter((f) => f.now > at && (f.alpha.surprised || 0) > 0.002);
    assert.ok(changed[0].now - at <= 2 * FRAME + 1e-6, `${(changed[0].now - at).toFixed(0)}ms 만에 바뀌기 시작`);
    const swap = frames.filter((f) => f.now > at && mixing(f));
    assert.ok(swap.length * FRAME <= 50, `섞기 ${swap.length * FRAME}ms`);
  }
  // 깜박임이 끝내 오지 않으면 FACE_WAIT_BLINK_MS 뒤 그냥 50ms 안에
  {
    const { av, frames, run, clock } = rig(t);
    av.blinkAlpha = () => 0;
    run(500);
    const at = clock.now;
    av.setExpression('happy');
    run(900);
    const first = frames.find((f) => f.now > at && (f.alpha.happy || 0) > 0.002);
    // (다음 update 에서 기다리기 시작 · 기다림 · 바꿔 끼우기 첫 프레임은 아직 예전 눈 — 프레임 셋)
    assert.ok(first.now - at <= FACE_WAIT_BLINK_MS + 3 * FRAME + 1e-6, `${(first.now - at).toFixed(0)}ms`);
    const swap = frames.filter((f) => f.now > at && mixing(f));
    assert.ok(swap.length * FRAME <= 50, `섞기 ${swap.length * FRAME}ms`);
  }
  // 웃음: 접은 눈 → 다시 뜬 눈(reopenEyes)도 50ms 안에
  {
    const { av, frames, run, clock } = rig(t, { laughing: true });
    run(300);
    const at = clock.now;
    av.setExpression('laughing');
    run(1600);
    const ramp = frames.filter((f) => f.now > at && f.reopen > 0.002 && f.reopen < 0.998);
    assert.ok(ramp.length * FRAME <= 50, `다시 뜨기 ${ramp.length * FRAME}ms`);
    assert.equal(frames.at(-1).reopen, 1);
  }
});

test('눈: 넓은 표정 패치끼리 바꿔 끼울 때 바탕(쉬는 눈)이 비치지 않는다 — drawBlend 의 첫 장은 불투명', (t) => {
  const { av, frames, run } = rig(t);
  run(200);
  av.setExpression('happy');
  run(1200);
  av.setExpression('surprised');      // 놀람: 깜박임 없이 FACE_SWAP_MS 로 바꿔 끼운다 — 그 사이 웃음·놀람 패치가 함께
  const from = frames.length;
  run(400);
  const swap = frames.slice(from).filter(mixing);
  assert.ok(swap.length >= 1);
  for (const f of swap) {
    const eyes = f.drawn.filter(([id]) => id === 'eye:happy' || id === 'eye:surprised');
    assert.equal(eyes.length, 2);
    assert.equal(eyes[0][1], 1, `첫 장 ${eyes[0][1]} — 1 보다 작으면 그만큼 바탕 눈이 비친다`);
    assert.ok(Math.abs(f.alpha.happy + f.alpha.surprised - 1) < 1e-9, '두 표정의 몫을 합하면 1');
  }
});

test('눈: 한 문장 안에서 보이는 표정이 A→B→A 로 오가지 않는다 — 바뀜 사이는 700ms 이상, 잠깐 바뀌었다 돌아온 기분은 보이지 않는다', (t) => {
  // 문장 하나: 웃음이 왔다가 0.15초 만에 쉬는 얼굴, 다시 웃음(답 첫머리의 기분이 흔들린 경우)
  {
    const { av, frames, run } = rig(t);
    run(300);
    av.setExpression('happy');
    run(150);
    av.setExpression('idle');
    run(250);
    av.setExpression('happy');
    run(2000);
    const shown = frames.map((f) => f.shown).filter((s, i, a) => i === 0 || s !== a[i - 1]);
    assert.deepEqual(shown, ['idle', 'happy'], `보인 차례 ${shown.join('→')}`);
  }
  // 아무렇게나 바뀌는 기분 60초: 보이는 표정은 700ms 안에 두 번 바뀌지 않는다
  {
    const { av, frames, run } = rig(t);
    const rnd = mulberry(11);
    withRandom(mulberry(12), () => {
      for (let k = 0; k < 240; k++) {
        av.setExpression(['idle', 'happy', 'surprised'][Math.floor(rnd() * 3)]);
        run(50 + rnd() * 400);
      }
    });
    const changes = [];
    for (let i = 1; i < frames.length; i++) if (frames[i].shown !== frames[i - 1].shown) changes.push([frames[i].now, frames[i - 1].shown, frames[i].shown]);
    assert.ok(changes.length > 20, `바뀜 ${changes.length}`);
    for (let i = 1; i < changes.length; i++) {
      assert.ok(changes[i][0] - changes[i - 1][0] >= FACE_MIN_GAP_MS - 1e-6, `${(changes[i][0] - changes[i - 1][0]).toFixed(0)}ms 만에 다시 바뀜`);
    }
    assert.equal(FACE_MIN_GAP_MS, 700);
  }
});
