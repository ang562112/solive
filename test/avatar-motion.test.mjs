// Task M (2026-12-07): the Pokki Lounge character Takaki's natural motion, moved onto Solumi's engine (src/web/avatar).
// Ported from td-wt-takaki test/breath-cycle.test.js · avatar-variants.test.js · tk-avatar-motion.test.js (commits
// f4c9de6 · d4bf941) where they apply to Solumi (one picture on a WebGL mesh — no torso cut, no raised arm, no chart
// head turn), plus the face lead, which Solive does in the room's speaker (src/web/room/speech.js) instead of tk-audio.
//
//   breath     in 40 · out 48 · rest 12, a deeper breath every 4–7, shallower while speaking
//   head       resting drift under 0.3°, tilt and head-follow springs, nod shape, nod size varies
//   faces      gesture variants per mood (first = the original one, never the same twice in a row), blink on change
//   speaker    the reply's mood reaches the face FACE_LEAD_MS before the sentence is heard (fake clock)

import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { BREATH_SPLIT, BreathCycle, breathShape } from '../src/web/avatar/breath-cycle.js';
import { Avatar, EXPR_VARIANTS, PortraitMotion, nodShape } from '../src/web/avatar/tk-avatar.js';
import { ConversationGaze, HEAD, HEAD_SHARE, springStep } from '../src/web/avatar/tk-gaze.js';
import { PuppetRig } from '../src/web/avatar/tk-puppet.js';
import { FACE_LEAD_MS, createSpeaker } from '../src/web/room/speech.js';

const seeded = (seed = 1) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
// for counting how often something happens (Park–Miller above is fine for picks, a bit lumpy for rates)
const mulberry = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const solumi = () => new Avatar({ getContext: () => ({}) }, '/img/solumi/');
/** Run fn with Math.random replaced by a seeded one (the engine draws blink times and gesture sides from it). */
function withRandom(rnd, fn) {
  const real = Math.random;
  Math.random = rnd;
  try { return fn(); } finally { Math.random = real; }
}

// ---- breath ------------------------------------------------------------------------------------------------------------

test('숨 모양: 들숨 40% · 날숨 48% · 멈춤 12% — 사인파처럼 대칭이 아니다', () => {
  assert.equal(BREATH_SPLIT.inhale + BREATH_SPLIT.exhale + BREATH_SPLIT.hold, 1);
  assert.equal(breathShape(0), 0);
  assert.ok(Math.abs(breathShape(0.4) - 1) < 1e-9, '들숨 끝이 꼭대기');
  for (let i = 89; i < 100; i++) assert.equal(breathShape(i / 100), 0, `날숨 끝 멈춤 ${i}`);
  let prev = -1;
  for (let i = 0; i <= 40; i++) { const v = breathShape(i / 100); assert.ok(v >= prev - 1e-12, `들숨 ${i}`); prev = v; }
  for (let i = 40; i < 88; i++) { const v = breathShape(i / 100); assert.ok(v <= prev + 1e-12, `날숨 ${i}`); prev = v; }
  // 날숨은 처음에 빨리 빠진다: 날숨 절반에서 이미 절반 넘게 빠졌다
  assert.ok(breathShape(0.4 + 0.24) < 0.5);
});

test('숨 흐름: 1분에 10~20번 · 깊은 숨은 4~7번에 한 번 · 쉬는 자리가 튀지 않는다 · 말하면 얕다', () => {
  const b = new BreathCycle({ period: 4.2, random: seeded(7) });
  let last = b.count, breaths = 0, deep = 0, sum = 0, n = 0, jump = 0, prev = b.step(0);
  const gaps = []; // breaths between two deep ones
  let since = 0;
  for (let t = 0; t < 300; t += 1 / 60) {
    const v = b.step(1 / 60);
    jump = Math.max(jump, Math.abs(v - prev));
    prev = v; sum += v; n++;
    if (b.count !== last) {
      breaths++;
      since++;
      if (b.deep) { deep++; if (deep > 1) gaps.push(since); since = 0; }
      last = b.count;
    }
  }
  const perMin = breaths / 5;
  assert.ok(perMin >= 10 && perMin <= 20, `1분 ${perMin}번`);
  assert.ok(deep >= 3 && deep / breaths < 0.3, `깊은 숨 ${deep}/${breaths}`);
  assert.ok(gaps.length >= 2 && gaps.every((g) => g >= 4 && g <= 7), `깊은 숨 간격 ${gaps}`);
  assert.ok(Math.abs(sum / n) < 0.1, `평균 ${sum / n}`);
  assert.ok(jump < 0.08, `한 프레임 변화 ${jump}`);
  const peak = (speak) => {
    const c = new BreathCycle({ period: 4, random: () => 0.5 });
    let max = -9;
    for (let t = 0; t < 8; t += 1 / 60) max = Math.max(max, c.step(1 / 60, { speak }));
    return max;
  };
  assert.ok(peak(1) < peak(0) * 0.8, '말할 때 얕게');
});

test('숨 한 번 안의 시간: 재어 보면 들숨 40 · 날숨 48 · 멈춤 12 (60fps, 깊은 숨 포함)', () => {
  const b = new BreathCycle({ period: 4.2, random: seeded(21) });
  const parts = { inhale: 0, exhale: 0, hold: 0 };
  let total = 0;
  for (let t = 0; t < 120; t += 1 / 60) {
    const before = b.phase;
    b.step(1 / 60);
    const p = before - Math.floor(before);
    const k = p < BREATH_SPLIT.inhale ? 'inhale' : p < BREATH_SPLIT.inhale + BREATH_SPLIT.exhale ? 'exhale' : 'hold';
    parts[k] += 1; total += 1;
  }
  assert.ok(Math.abs(parts.inhale / total - 0.40) < 0.01, `들숨 ${parts.inhale / total}`);
  assert.ok(Math.abs(parts.exhale / total - 0.48) < 0.01, `날숨 ${parts.exhale / total}`);
  assert.ok(Math.abs(parts.hold / total - 0.12) < 0.01, `멈춤 ${parts.hold / total}`);
});

test('솔루미 몸이 그 숨을 쓴다: PortraitMotion.breath = BreathCycle 값(예전 사인파 아님)', () => {
  const m = new PortraitMotion(seeded(3));
  const twin = new BreathCycle({ period: 4.2, random: seeded(3) });
  // PortraitMotion 이 같은 난수에서 gaze 보다 먼저 숨을 만들지 않으므로, 쌍둥이 대신 모양만 본다: 멈춤(12%) 동안 값이 평평하다
  let flat = 0, frames = 0;
  for (let now = 0; now <= 30_000; now += 16) {
    m.step(now, 16, 0, null);
    frames++;
    if (m.breathing.shape === 0) flat++;
  }
  assert.ok(m.breathing instanceof BreathCycle && twin instanceof BreathCycle);
  assert.ok(Math.abs(flat / frames - 0.12) < 0.02, `날숨 끝 멈춤 ${flat / frames}`);
  assert.ok(m.breathing.count >= 6 && m.breathing.count <= 10, `30초에 ${m.breathing.count}번`);
});

// ---- head --------------------------------------------------------------------------------------------------------------

test('쉬는 고개 미세 흔들림: 0.3° 안이고, 멈춰 있지 않고, 방마다 다르게 흔들린다(숨을 빼고 잰다)', () => {
  const idle = (seed) => {
    const m = new PortraitMotion(seeded(seed));
    m.breathing = { step: () => 0 };
    const trace = [];
    let lo = Infinity, hi = -Infinity;
    for (let now = 0; now <= 60_000; now += 16) {
      m.step(now, 16, 0, null);
      if (now > 2000) { lo = Math.min(lo, m.angle); hi = Math.max(hi, m.angle); }
      if (now % 1600 === 0) trace.push(m.angle);
    }
    return { lo, hi, trace };
  };
  const deg = (r) => (r * 180) / Math.PI;
  const a = idle(5), b = idle(6);
  assert.ok(Math.max(Math.abs(a.lo), Math.abs(a.hi)) < 0.3 / 180 * Math.PI, `흔들림 ${deg(a.lo)}° ~ ${deg(a.hi)}°`);
  assert.ok(deg(a.hi - a.lo) > 0.2, `폭 ${deg(a.hi - a.lo)}°`);
  // 숨을 빼면 예전 엔진은 고개가 아예 멈췄다. 이제는 세 겹 흔들림이 방마다(난수) 다른 자리에서 시작한다 — 똑같은 고리를 돌지 않는다
  const differs = a.trace.filter((x, i) => Math.abs(x - b.trace[i]) > 0.0005).length;
  assert.ok(differs > a.trace.length / 2, `${differs}/${a.trace.length}`);
});

test('끄덕임 모양: 0에서 시작해 0으로 끝나고, 양 끝·꼭대기에서 멈춘 듯 이어진다', () => {
  assert.equal(nodShape(0), 0);
  assert.equal(nodShape(1), 0);
  assert.ok(Math.abs(nodShape(0.42) - 1) < 1e-9);
  let prev = 0, maxStep = 0;
  for (let p = 0.001; p <= 1; p += 0.001) { const v = nodShape(p); maxStep = Math.max(maxStep, Math.abs(v - prev)); prev = v; }
  assert.ok(maxStep < 0.006, `한 걸음 ${maxStep}`);
  assert.ok(nodShape(0.02) < 0.002 && nodShape(0.98) < 0.002, '양 끝은 천천히');
});

test('고개는 말의 첫머리에 끄덕이고, 내려갈 때가 빠르고 올라올 때가 느리다', () => {
  const motion = new PortraitMotion(() => 0.5);
  const drop = [];
  for (let t = 0; t <= 2000; t += 10) {
    motion.step(t, 10, t < 1200 || t >= 1700 ? 0.12 : 0, null);
    drop.push(motion.drop);
  }
  assert.ok(drop[37] > 0.006);
  assert.ok(drop.slice(74, 170).every((x) => x < 1e-7), '같은 크기의 긴 소리에는 박자를 되풀이하지 않는다');
  assert.ok(drop[197] > 0.005, '쉼 뒤 다시 말하면 또 끄덕인다');
  const peakAt = drop.indexOf(Math.max(...drop.slice(0, 74)));
  assert.ok(peakAt >= 29 && peakAt <= 33, `꼭대기 ${peakAt * 10}ms`);
  assert.ok(drop[3] < drop[peakAt] * 0.02, `출발 ${drop[3]}`);
  assert.ok(drop[peakAt + 20] > drop[peakAt - 20], '돌아올 때가 더 느리다');
});

test('말머리 끄덕임 크기는 매번 조금씩 다르다(0.66~0.94)', () => {
  const peak = (r) => { const m = new PortraitMotion(() => r); let mx = 0; for (let t = 0; t <= 740; t += 10) { m.step(t, 10, 0.12, null); mx = Math.max(mx, m.drop); } return mx; };
  assert.ok(peak(0) > 0.0052 && peak(0) < 0.0054, String(peak(0)));
  assert.ok(peak(0.999) > 0.0074 && peak(0.999) < 0.0076, String(peak(0.999)));
});

test('고개 기울기: 기울 쪽이 바뀌어도 멈춘 데서 부드럽게 출발한다(스프링) — 첫 프레임이 제일 빠르지 않다', () => {
  const m = new PortraitMotion(() => 0.5);
  const a = [];
  for (let t = 0; t <= 800; t += 10) { m.step(t, 10, 0.12, null); a.push(m.angle); }
  const v = a.slice(1).map((x, i) => Math.abs(x - a[i]));
  const fastest = v.indexOf(Math.max(...v));
  assert.ok(fastest >= 8, `가장 빠른 때 ${fastest * 10}ms`);
  assert.ok(v[0] < Math.max(...v) * 0.5, '출발은 느리다');
  assert.ok(Math.abs(a[80]) > 0.005, '끝내 기운다');
});

test('고개는 스프링으로 눈을 따라간다: 멈춘 데서 출발해 0.6초에 95%, 조금만 넘고, 끌지 않는다 — 고개 몫은 시선의 38%', () => {
  let a = [0, 0], b = [0, 0];
  a = springStep(a[0], a[1], 1, 320, HEAD.wx, HEAD.z);
  for (let i = 0; i < 20; i++) b = springStep(b[0], b[1], 1, 16, HEAD.wx, HEAD.z);
  assert.ok(Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9, '큰 걸음 한 번 = 작은 걸음 여러 번');
  const far = springStep(0, 0, 1, 1000, HEAD.wx, HEAD.z);
  assert.ok(Math.abs(far[0] - 1) < 0.02 && Math.abs(far[1]) < 0.1, '1초짜리 프레임에도 튀지 않는다');
  // 솔루미에는 손 들어 보여 주기(look)가 없다 — 눈이 늘 그렇듯 104ms 로 옮겨 가고, 고개가 그 눈을 스프링으로 따라간다
  const g = new ConversationGaze(() => 0.5);
  g.step(0, 10, 'listening', false);
  g.targetX = -1; g.targetY = 0.5; g.next = g.shiftAt = Infinity;
  const xs = [];
  // M2: 고개는 시선의 일부(HEAD_SHARE.glance)만 따라간다 — 눈이 끝까지 가도 고개는 38% 쯤에서 멈춘다. 모양은 그 몫으로 나눠 본다
  const share = HEAD_SHARE.glance;
  assert.ok(share >= 0.3 && share <= 0.4, `고개 몫 ${share}`);
  for (let now = 10; now <= 3010; now += 10) { g.step(now, 10, 'listening', false); xs.push(-g.headX / share); }
  const v = xs.slice(1).map((x, i) => x - xs[i]);
  const fastest = v.indexOf(Math.max(...v));
  assert.ok(v[0] < Math.max(...v) * 0.1, '출발은 느리다(예전에는 눈을 바로 따라 첫 프레임부터 빨랐다)');
  assert.ok(fastest >= 12 && fastest <= 35, `가장 빠른 때 ${fastest * 10}ms`);
  assert.ok(xs[59] > 0.93, `0.6초에 ${xs[59]}(예전 따라가기 310ms 는 0.79)`);
  assert.ok(Math.max(...xs) < 1.02, `넘침 ${Math.max(...xs)}`);
  assert.ok(Math.abs(xs[199] - 1) < 0.001, '2초면 다 왔다');
});

test('다가와 멈춘 뒤 양쪽 머리끝이 서로 다른 때에 가라앉는다(숨이 무작위여도 — 쌍둥이와 비교)', () => {
  // 숨·쉬는 고개 흔들림만으로도 머리끝은 늘 조금 흔들린다. 같은 난수로 돌되 다가앉지 않게 묶어 둔 쌍둥이와 비교해 '다가와서 생긴 흔들림'만 본다
  const lcg = (s) => () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const motion = new PortraitMotion(lcg(7));
  const still = new PortraitMotion(lcg(7));
  motion.attending = still.attending = true;
  const step = (now) => {
    motion.step(now, 16, 0, null);
    still.step(now, 16, 0, null);
    still.lean = still.leanSpeed = 0;
  };
  for (let now = 0; now <= 800; now += 16) step(now);
  assert.ok(motion.shoulderRoll > 0.003);
  const left = motion.hairLeft - still.hairLeft, right = motion.hairRight - still.hairRight;
  assert.ok(left > 0.006 && right > left, `${left} ${right}`);
  for (let now = 816; now <= 2208; now += 16) step(now);
  assert.ok(motion.lean > 0.99);
  assert.ok(Math.abs(motion.hairLeft - still.hairLeft) < 0.003 && Math.abs(motion.hairRight - still.hairRight) < 0.003);
});

// ---- faces -------------------------------------------------------------------------------------------------------------

test('표정 몸짓: 처음엔 원래 몸짓(0번), 그다음부터는 바로 전과 다른 것 — 모든 변형이 나온다', () => {
  const av = solumi();
  const rnd = seeded(11);
  for (const [name, n] of Object.entries(EXPR_VARIANTS)) {
    const picks = Array.from({ length: 30 }, () => av.pickVariant(name, rnd));
    assert.equal(picks[0], 0, `${name} 첫 몸짓`);
    for (let i = 1; i < picks.length; i++) assert.notEqual(picks[i], picks[i - 1], `${name} 되풀이`);
    assert.equal(new Set(picks).size, n, `${name} ${n}가지 다 나온다`);
  }
  assert.equal(av.pickVariant('idle', rnd), 0);
});

test('솔루미 놀람: 처음은 원래대로 위로만, 다음 놀람은 고개가 옆으로 빠진다 — 동작 줄이기면 움직이지 않는다', () => {
  const av = solumi();
  av.exprAlpha.surprised = 0;
  av.exprAlpha.happy = 0;
  av.setExpression('surprised');
  for (let t = 0; t < 300; t += 16) av.update(t, 16);
  assert.ok(av.reactionLift < -0.004 && Math.abs(av.motion.accentTilt) < 1e-4, '처음은 원래대로 위로만');
  av.setExpression('happy');
  for (let t = 300; t < 1200; t += 16) av.update(t, 16);
  av.setExpression('surprised');
  av.accentSide = 1;
  let tilt = 0;
  for (let t = 1200; t < 1500; t += 16) { av.update(t, 16); tilt = Math.min(tilt, av.motion.accentTilt); }
  assert.equal(av.variant, 1);
  assert.ok(tilt < -0.004, `옆으로 ${tilt}`);
  const still = solumi();
  still.reducedMotion = { matches: true };
  still.exprAlpha.happy = 0;
  still.lastVariant.happy = 0;
  still.setExpression('happy');
  for (let t = 0; t < 600; t += 16) still.update(t, 16);
  assert.equal(still.motion.accentTilt, 0);
  assert.equal(still.reactionLift, 0);
});

test('솔루미 웃음(happy) 세 가지: 0번 = 원래 갸웃(그물망) + 작은 끄덕 · 1번 = 반대쪽도 되는 갸웃 · 2번 = 얼굴만', () => {
  const rig = new PuppetRig({}, 1024);
  const at = (variant) => rig.gesture(null, 'happy', 450, 1000 + variant, variant).tilt;
  assert.ok(at(0) > 0.011, `0번 그물망 갸웃 ${at(0)}`);
  assert.equal(at(1), 0, '1번은 tk-avatar 의 accentTilt 가 기울인다');
  assert.equal(at(2), 0);
  // Avatar 쪽: 0번은 작게 끄덕(아래로), 1번은 accentSide 쪽으로 기울기
  const lift = (variant, side) => {
    const av = solumi();
    av.exprAlpha.happy = 0;
    if (variant > 0) av.lastVariant.happy = variant === 1 ? 2 : 1; // 다음 뽑기가 그 번호가 되게
    withRandom(() => 0.999, () => av.setExpression('happy'));
    av.variant = variant;
    av.accentSide = side;
    let maxLift = 0, tilt = 0;
    for (let t = 0; t < 700; t += 16) { av.update(t, 16); maxLift = Math.max(maxLift, av.reactionLift); if (Math.abs(av.motion.accentTilt) > Math.abs(tilt)) tilt = av.motion.accentTilt; }
    return { maxLift, tilt };
  };
  const v0 = lift(0, 1), v1 = lift(1, -1), v2 = lift(2, 1);
  assert.ok(v0.maxLift > 0.002 && Math.abs(v0.tilt) < 1e-4, JSON.stringify(v0));
  assert.ok(v1.tilt < -0.006 && v1.maxLift < 1e-4, JSON.stringify(v1));
  assert.ok(v2.maxLift < 1e-4 && Math.abs(v2.tilt) < 1e-4, JSON.stringify(v2));
});

test('그물망은 Avatar 의 표정 몸짓 번호를 받는다(frame → PuppetRig.pose extra.variant)', () => {
  const rig = new PuppetRig({}, 1024);
  const motion = new PortraitMotion(() => 0.5);
  const seen = [];
  const real = rig.gesture.bind(rig);
  rig.gesture = (...args) => { seen.push(args[4]); return real(...args); };
  rig.pose(motion, { now: 100, dt: 16, expr: 'happy', exprAge: 300, variant: 2 });
  rig.pose(motion, { now: 116, dt: 16, expr: 'happy', exprAge: 316 });
  assert.deepEqual(seen, [2, 0]);
  assert.ok([...rig.out].every(Number.isFinite));
});

// R4(판정 R49 m7): 제목과 단언을 맞췄다 — 0.6초 단언은 보통 표정(idle)으로 본다. 놀람·웃음 첫 박자는 아예 깜박임을 청하지 않고,
// 표정 바꿈의 두 번 깜박임(0.14초 틈)은 setExpression 이 아니라 updateFace 가 당긴다(avatar-mouth.test.mjs 눈 시험)
test('깜박임: 표정이 바뀌면 곧 깜박이고(놀람·웃음 첫 박자 빼고), setExpression 은 방금 깜박였으면(0.6초 안) 다시 당기지 않는다', () => {
  const av = solumi();
  av.exprAlpha.happy = 0;
  av.exprAlpha.surprised = 0;
  const now = performance.now();
  av.blink.next = now + 5000;
  av.setExpression('happy');
  assert.ok(av.blink.next <= performance.now() + 1, '표정이 바뀌면 바로');
  // 깜박임이 끝난 직후에는 보통 표정으로 바뀌어도 다시 당기지 않는다
  av.blink.t0 = 0;
  av.blink.last = performance.now();
  av.blink.next = performance.now() + 5000;
  av.setExpression('idle');
  assert.ok(av.blink.next > performance.now() + 4000, '0.6초 안에는 다시 깜박이지 않는다');
  // 놀람은 깜박임을 청하지 않는다(놀라 크게 뜨는 눈은 기다리지 않고 바뀐다) — 마지막 깜박임이 오래전이어도
  av.blink.last = performance.now() - 10_000;
  av.setExpression('surprised');
  assert.ok(av.blink.next > performance.now() + 4000, '놀람은 깜박임을 당기지 않는다');
  // 깜박이는 도중에도 건드리지 않는다
  assert.equal(av.blinkSoon(performance.now() + 700), true);
  av.blink.t0 = 1;
  assert.equal(av.blinkSoon(performance.now() + 2000), false);
});

test('깜박임 간격: 짧은 쪽이 잦게 1.8~6.4초(+ 깜박임 0.11초, 평균 약 3.6초), 가끔 두 번 연달아', () => {
  const av = solumi();
  av.blink = { next: 0, t0: 0, last: -Infinity };
  const starts = [];
  withRandom(mulberry(42), () => {
    let was = 0;
    for (let now = 0; now <= 1_200_000; now += 10) {
      av.blinkAlpha(now);
      if (av.blink.t0 && !was) starts.push(now);
      was = av.blink.t0;
    }
  });
  const gaps = starts.slice(1).map((s, i) => (s - starts[i]) / 1000);
  const doubles = gaps.filter((g) => g < 0.5);
  const normal = gaps.filter((g) => g >= 0.5);
  assert.ok(normal.every((g) => g >= 1.9 && g <= 6.6), `간격 ${Math.min(...normal)}~${Math.max(...normal)}`);
  const mean = normal.reduce((a, b) => a + b, 0) / normal.length;
  assert.ok(mean > 3.3 && mean < 4.1, `평균 ${mean}`);
  assert.ok(doubles.length / gaps.length > 0.10 && doubles.length / gaps.length < 0.22, `두 번 연달아 ${doubles.length}/${gaps.length}`);
  const median = [...normal].sort((a, b) => a - b)[Math.floor(normal.length / 2)];
  assert.ok(median < mean, '짧은 간격이 더 잦다');
});

test('깜박임: 시선을 옮길 때 셋 중 하나쯤 깜박인다', () => {
  let pulled = 0, moves = 0;
  withRandom(mulberry(29), () => {
    for (let i = 0; i < 400; i++) {
      const av = solumi();
      av.update(0, 16);
      av.blink = { next: 1e12, t0: 0, last: -Infinity };
      av.motion.gaze.away = !av.gazeAway; // 시선이 옮겨 갔다
      av.motion.gaze.next = Infinity;
      av.update(16, 16);
      moves++;
      if (av.blink.next < 1e12) pulled++;
    }
  });
  assert.ok(pulled / moves > 0.27 && pulled / moves < 0.43, `${pulled}/${moves}`);
});

// ---- speaker: face before voice ----------------------------------------------------------------------------------------

/** Let queued promise callbacks run (timers are mocked, setImmediate is not). */
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

function speakerHarness({ muted = true, fetch } = {}) {
  const events = [];
  const sp = createSpeaker({
    slug: 'solumi',
    fetch,
    renderer: { setSpeech() {} },
    onSubtitle: (t) => { if (t) events.push(['sub', t, Date.now()]); },
    onFace: (m) => events.push(['face', m, Date.now()]),
    prefs: () => ({ volume: 1, muted }),
  });
  return { sp, events };
}

test('표정 선행: 답의 기분은 그 문장이 들리기 FACE_LEAD_MS(0.15초) 먼저 얼굴에 온다 — 가짜 시계', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  assert.equal(FACE_LEAD_MS, 150);
  const { sp, events } = speakerHarness();
  sp.face('happy'); // 기분 표시는 답 끝에 오지만, 마지막 문장은 흐름이 끝나야 잘린다 — 문장보다 먼저 도착한다
  sp.say('좋아, 오늘 밤 별이 예뻐요.', { lang: 'ko', voice: false });
  await flush();
  assert.deepEqual(events, [['face', 'happy', 0]], '얼굴이 먼저');
  t.mock.timers.tick(FACE_LEAD_MS - 1);
  await flush();
  assert.equal(events.length, 1, '0.15초 동안 문장은 기다린다');
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(events[1], ['sub', '좋아, 오늘 밤 별이 예뻐요.', FACE_LEAD_MS]);
  sp.stop();
});

test('표정 선행: 기분이 없으면 문장은 기다리지 않는다 · 두 번째 문장 앞이면 첫 문장 도중에 바꾸지 않는다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const { sp, events } = speakerHarness();
  sp.say('첫 문장이에요.', { lang: 'ko', voice: false });
  sp.say('두 번째요!', { lang: 'ko', voice: false });
  await flush();
  assert.deepEqual(events, [['sub', '첫 문장이에요.', 0]], '기분이 없으면 바로');
  t.mock.timers.tick(300);
  sp.face('surprised'); // 첫 문장을 말하는 중에 도착
  await flush();
  assert.equal(events.length, 1, '말하는 도중에는 얼굴을 바꾸지 않는다');
  t.mock.timers.tick(5000); // 첫 문장(소리 없이 읽는 시간) 끝
  await flush();
  const face = events.find((e) => e[0] === 'face');
  const second = events.find((e) => e[1] === '두 번째요!');
  assert.ok(face && !second, '두 번째 문장 앞에서 얼굴 먼저');
  t.mock.timers.tick(FACE_LEAD_MS);
  await flush();
  const sub2 = events.find((e) => e[1] === '두 번째요!');
  assert.equal(sub2[2] - face[2], FACE_LEAD_MS);
  sp.stop();
});

test('표정 선행: 말할 것이 더 없으면 쉬는 때 보이고, stop() 은 기다리던 기분을 버린다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const a = speakerHarness();
  a.sp.face('thanks'); // 카드만 있는 답처럼 문장이 하나도 없다
  await a.sp.idle();
  assert.deepEqual(a.events, [['face', 'thanks', 0]]);
  const b = speakerHarness();
  b.sp.face('happy');
  b.sp.stop(); // 새 메시지 · 마이크 · 방 나가기
  b.sp.say('다음 답이에요.', { lang: 'ko', voice: false });
  await flush();
  assert.deepEqual(b.events, [['sub', '다음 답이에요.', 0]], '앞 답의 기분이 새 답에 오지 않는다');
  b.sp.stop();
  // 마지막 문장이 이미 나오고 있으면 그 문장이 끝난 뒤(쉬는 때) 보인다
  const c = speakerHarness();
  c.sp.say('하나뿐인 문장.', { lang: 'ko', voice: false });
  await flush();
  c.sp.face('happy');
  t.mock.timers.tick(10_000);
  await flush();
  assert.deepEqual(c.events.map((e) => e[0]), ['sub', 'face']);
});

test('표정 선행(소리 있음): 얼굴이 바뀐 뒤 0.15초에 소리가 재생을 시작한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const real = { Audio: globalThis.Audio, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  const played = [];
  globalThis.Audio = class {
    play() { played.push(Date.now()); queueMicrotask(() => this.onended?.()); return Promise.resolve(); }
    pause() {}
  };
  URL.createObjectURL = () => 'blob:stub';
  URL.revokeObjectURL = () => {};
  try {
    const fetch = async () => ({ ok: true, json: async () => ({ audioB64: Buffer.from('ID3').toString('base64'), alignment: null }) });
    const { sp, events } = speakerHarness({ muted: false, fetch });
    sp.face('happy');
    sp.say('冬のボイスパックです。', { lang: 'ja', voice: true });
    await flush();
    assert.deepEqual(events, [['face', 'happy', 0]]);
    assert.deepEqual(played, []);
    t.mock.timers.tick(FACE_LEAD_MS);
    await flush();
    assert.deepEqual(played, [FACE_LEAD_MS], '소리는 얼굴보다 0.15초 뒤');
    assert.deepEqual(events[1], ['sub', '冬のボイスパックです。', FACE_LEAD_MS], '자막은 소리와 같이');
    sp.stop();
  } finally {
    globalThis.Audio = real.Audio;
    URL.createObjectURL = real.create;
    URL.revokeObjectURL = real.revoke;
  }
});
