// Task VB (2026-12-08): 솔루미를 부품(torso) 경로로 — 배경(room)은 변환 없이, 몸통·머리·다발만 움직인다.
// 타카키(order 없는 묶음)는 예전 코드와 같은 canvas 호출·같은 숫자여야 한다(아래 LegacyTorso = VB 전 tk-torso.js 그대로 옮긴 참조).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TorsoRig, bodyMatrix, headMatrix, soften } from '../src/web/avatar/tk-torso.js';
import { Avatar, PortraitMotion } from '../src/web/avatar/tk-avatar.js';

const manifest = JSON.parse(readFileSync(new URL('../public/img/solumi/manifest.json', import.meta.url), 'utf8'));
const SOLUMI = manifest.torsoRig;

// ---- 그리기 기록용 가짜 canvas --------------------------------------------------------------------------------------------
const mul = (A, B) => [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3],
  A[1] * B[2] + A[3] * B[3], A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
const tag = (x) => (x && typeof x === 'object' && 'tag' in x ? x.tag : x);

function fakeCanvas(w = 0, h = 0, name = 'canvas') {
  const c = { width: w, height: h, tag: `${name}` };
  c.ctx = recorder(c);
  c.getContext = () => c.ctx;
  return c;
}

function recorder(canvas = null) {
  const calls = [];
  let m = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const state = { globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: null };
  const log = (name, args) => calls.push({ name, args: args.map(tag), m: [...m], op: state.globalCompositeOperation, alpha: state.globalAlpha });
  const g = {
    canvas, calls,
    get m() { return m; },
    get globalAlpha() { return state.globalAlpha; }, set globalAlpha(v) { state.globalAlpha = v; },
    get globalCompositeOperation() { return state.globalCompositeOperation; }, set globalCompositeOperation(v) { state.globalCompositeOperation = v; },
    get fillStyle() { return state.fillStyle; }, set fillStyle(v) { state.fillStyle = v; },
    save() { log('save', []); stack.push({ m, ...state }); },
    restore() { log('restore', []); const s = stack.pop(); m = s.m; Object.assign(state, { globalAlpha: s.globalAlpha, globalCompositeOperation: s.globalCompositeOperation, fillStyle: s.fillStyle }); },
    translate(x, y) { log('translate', [x, y]); m = mul(m, [1, 0, 0, 1, x, y]); },
    rotate(t) { log('rotate', [t]); m = mul(m, [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0]); },
    scale(x, y) { log('scale', [x, y]); m = mul(m, [x, 0, 0, y, 0, 0]); },
    transform(...a) { log('transform', a); m = mul(m, a); },
    setTransform(...a) { log('setTransform', a); m = a.length === 6 ? a : [1, 0, 0, 1, 0, 0]; },
    resetTransform() { log('resetTransform', []); m = [1, 0, 0, 1, 0, 0]; },
    getTransform() { const [a, b, c, d, e, f] = m; return { a, b, c, d, e, f }; },
    drawImage(...a) { log('drawImage', a); },
    clearRect(...a) { log('clearRect', a); },
    fillRect(...a) { log('fillRect', a); },
    beginPath() { log('beginPath', []); },
    moveTo(x, y) { log('moveTo', [x, y]); },
    lineTo(x, y) { log('lineTo', [x, y]); },
    closePath() { log('closePath', []); },
    fill() { log('fill', [state.fillStyle?.tag, state.fillStyle?.m]); },
    createPattern(img) {
      const p = { tag: 'pattern', m: null, setTransform(t) { p.m = { ...t }; } };
      log('createPattern', [img]);
      return p;
    },
  };
  return g;
}

const IMG = { tag: 'atlas' };
const canvasMaker = (w, h) => fakeCanvas(w, h, `canvas${w}x${h}`);
globalThis.document ??= { createElement: () => fakeCanvas(0, 0, 'created') };

// ---- VB 전 tk-torso.js(타카키 경로) 그대로 — 회귀 기준 ---------------------------------------------------------------------
class LegacyTorso {
  constructor(image, rig) { this.image = image; this.layers = rig.layers; this.roots = rig.hairRoots; this.hairCurves = rig.hairCurves; this.lockCanvases = {}; }
  drawPart(g, name) { const [x, y, w, h, dx, dy] = this.layers[name]; g.drawImage(this.image, x, y, w, h, dx, dy, w, h); }
  drawBody(g, motion) {
    this.drawPart(g, 'room');
    const lean = motion.lean, weight = motion.gaze.bodyX;
    g.save();
    g.translate(510 + lean * 2.2 + weight * 6, 918 + motion.shoulder * 1024 - lean * 3.4);
    g.transform(1 + lean * 0.035 + motion.breath * 0.003, motion.shoulderRoll,
      -weight * 0.019, 1 + lean * 0.022 + motion.breath * 0.005, 0, 0);
    g.translate(-510, -918);
    this.drawPart(g, 'torso');
    g.restore();
  }
  placeHead(g, motion, reactionLift) {
    const { lean, chart, turn, gaze } = motion;
    const x = 512 + lean * 2.6 + (chart?.x || 0) * turn * 4 + gaze.bodyX * 10 + gaze.headX * 9;
    const y = 603 + 1024 * (motion.shoulder * 0.73 + motion.drop + reactionLift + lean * 0.002) + gaze.headY * 7;
    g.translate(x, y);
    g.rotate(motion.angle + gaze.headX * 0.032 - gaze.bodyX * 0.018);
    g.transform(1 + lean * 0.052 - Math.abs(gaze.headX) * 0.021, 0,
      -gaze.headX * 0.033, 1 + lean * 0.049 - gaze.headY * 0.016, 0, 0);
    g.translate(-512, -603);
    this.drawPart(g, 'head');
  }
  drawBentLock(g, part, offset, curve) {
    const [sx, sy, width, height, x, y] = this.layers[part];
    const tip = Math.round(offset * (y + height - this.roots[part][1]) * 8) / 8;
    if (!tip) { this.drawPart(g, part); return; }
    const margin = 10;
    let lock = this.lockCanvases[part];
    if (!lock) {
      const canvas = document.createElement('canvas');
      canvas.width = width + margin * 2;
      canvas.height = height;
      lock = this.lockCanvases[part] = { canvas, ctx: canvas.getContext('2d'), tip: null };
    }
    if (lock.tip !== tip) {
      const ctx = lock.ctx;
      ctx.resetTransform();
      ctx.clearRect(0, 0, lock.canvas.width, height);
      let top = 0;
      for (let i = 1; i < curve.length; i++) {
        const bottom = Math.round(height * i / (curve.length - 1));
        const shift = curve[i - 1] * tip;
        const shear = (curve[i] * tip - shift) / (bottom - top);
        ctx.setTransform(1, 0, shear, 1, margin + shift - shear * top, 0);
        ctx.drawImage(this.image, sx, sy + top, width, bottom - top, 0, top, width, bottom - top);
        top = bottom;
      }
      lock.tip = tip;
    }
    g.drawImage(lock.canvas, x - margin, y);
  }
  drawLocks(g, motion) {
    const amount = 1 - motion.turn;
    for (const [part, sway] of [['leftHair', motion.hairLeft], ['rightHair', motion.hairRight]]) {
      if (this.hairCurves?.[part]) { this.drawBentLock(g, part, sway * amount, this.hairCurves[part]); continue; }
      const [x, y] = this.roots[part];
      g.save(); g.translate(x, y); g.transform(1, 0, sway * amount, 1, 0, 0); g.translate(-x, -y); this.drawPart(g, part); g.restore();
    }
  }
}

// 타카키 manifest.torsoRig 모양(층 자리는 시험용 — 호출 비교에는 숫자만 같으면 된다). pivots · gain · order · lockMargin 없음
const TAKAKI = {
  layers: { room: [0, 0, 1024, 1024, 0, 0], torso: [1026, 0, 900, 470, 62, 554], head: [0, 1026, 700, 650, 160, -20],
    leftHair: [1026, 480, 160, 436, 300, 560], rightHair: [1200, 480, 150, 420, 600, 540] },
  hairRoots: { leftHair: [360, 590], rightHair: [660, 580] },
  hairCurves: { leftHair: [0, 0, 0.0004, 0.0109, 0.054, 0.1529, 0.3314, 0.6118, 1] },
};

function lcg(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function randomMotion(r) {
  const v = (k) => (r() * 2 - 1) * k;
  return {
    lean: r(), breath: v(1.7), shoulder: v(0.005), shoulderRoll: v(0.02), angle: v(0.05), drop: r() * 0.009, turn: r() < 0.3 ? r() : 0,
    chart: r() < 0.3 ? { x: v(1), y: v(1) } : null, hairLeft: v(0.014), hairRight: v(0.014),
    gaze: { bodyX: v(0.8), headX: v(0.7), headY: v(0.5) },
  };
}

const callsOf = (draw) => { const g = recorder(); draw(g); return g.calls.map(({ name, args }) => [name, ...args]); };

test('타카키: order 없는 묶음은 VB 전 코드와 canvas 호출·숫자가 한 자리도 다르지 않다(몸통·머리·다발, 무작위 200 자세)', () => {
  const r = lcg(42);
  const now = new TorsoRig(IMG, TAKAKI, { makeCanvas: canvasMaker });
  const old = new LegacyTorso(IMG, TAKAKI);
  globalThis.document = { createElement: () => fakeCanvas(0, 0, 'created') };
  for (let i = 0; i < 200; i++) {
    const motion = randomMotion(r), lift = (r() * 2 - 1) * 0.009;
    assert.deepEqual(callsOf(g => now.drawBody(g, motion)), callsOf(g => old.drawBody(g, motion)), `몸통 ${i}`);
    assert.deepEqual(callsOf(g => now.placeHead(g, motion, lift)), callsOf(g => old.placeHead(g, motion, lift)), `머리 ${i}`);
    const a = recorder(), b = recorder();
    now.drawLocks(a, motion);
    old.drawLocks(b, motion);
    // 휜 다발 캐시 캔버스는 서로 다른 물건이라 크기만 본다(여백 10 = 248 + 20 …)
    const shape = (calls) => calls.map(({ name, args }) => [name, ...args.map(x => (x === 'created' || /^canvas/.test(x) ? 'cache' : x))]);
    assert.deepEqual(shape(a.calls), shape(b.calls), `다발 ${i}`);
    for (const part of Object.keys(now.lockCanvases)) {
      const n = now.lockCanvases[part], o = old.lockCanvases[part];
      assert.equal(n.canvas.width, o.canvas.width);
      assert.deepEqual(shape(n.ctx.calls), shape(o.ctx.calls), `다발 캐시 ${part} ${i}`);
    }
  }
});

test('행렬 함수: 같은 입력에 같은 행렬 — bodyMatrix·headMatrix 는 타카키 canvas 호출을 곱한 것과 같다(기본값 = 타카키 피벗·1024·배율 1)', () => {
  const r = lcg(7);
  const rig = new TorsoRig(IMG, TAKAKI, { makeCanvas: canvasMaker });
  for (let i = 0; i < 200; i++) {
    const motion = randomMotion(r), lift = (r() * 2 - 1) * 0.009;
    const g = recorder();
    g.save();
    rig.drawBody(g, motion); // 몸통은 save/restore 안에서 그리므로 torso drawImage 때의 행렬을 읽는다
    const torsoAt = g.calls.filter(c => c.name === 'drawImage')[1].m;
    const B = bodyMatrix(motion);
    B.forEach((v, k) => assert.ok(Math.abs(v - torsoAt[k]) < 1e-9, `몸통 ${i}.${k} ${v} vs ${torsoAt[k]}`));
    const h = recorder();
    rig.placeHead(h, motion, lift);
    const headAt = h.calls.at(-1).m;
    const H = headMatrix(motion, lift);
    H.forEach((v, k) => assert.ok(Math.abs(v - headAt[k]) < 1e-9, `머리 ${i}.${k} ${v} vs ${headAt[k]}`));
    // 같은 입력이면 늘 같은 값(순수 함수)
    assert.deepEqual(bodyMatrix(motion), B);
    assert.deepEqual(headMatrix(motion, lift), H);
    assert.deepEqual(bodyMatrix(motion, {}, 1024), bodyMatrix(motion, { pivots: { body: [510, 918] }, gain: 1 }, 1024));
  }
});

const still = () => ({ lean: 0, breath: 0, shoulder: 0, shoulderRoll: 0, angle: 0, drop: 0, turn: 0, chart: null, hairLeft: 0, hairRight: 0, gaze: { bodyX: 0, headX: 0, headY: 0 } });
const apply = (M, x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]];
const near = (a, b, eps = 1e-9) => a.every((v, i) => Math.abs(v - b[i]) < eps);

test('솔루미 피벗: 숨·무게는 몸통 피벗 [540, 950] 둘레로, 고개 기울기는 목 피벗 [538, 638] 둘레로 — gain·size 를 쓴다', () => {
  assert.deepEqual(SOLUMI.pivots, { body: [540, 950], neck: [538, 638] });
  const breath = { ...still(), breath: 1.6, shoulderRoll: 0.02 };
  assert.ok(near(apply(bodyMatrix(breath, SOLUMI), 540, 950), [540, 950]), '숨·어깨 기울기에 몸통 피벗은 제자리');
  assert.ok(!near(apply(bodyMatrix(breath, SOLUMI), 510, 918), [510, 918]), '타카키 피벗은 솔루미에서 움직인다');
  const tilt = { ...still(), angle: 0.04 };
  assert.ok(near(apply(headMatrix(tilt, 0, SOLUMI), 538, 638), [538, 638]), '기울기에 목 피벗은 제자리');
  // 무게 이동 1: 몸통 피벗 x +6px(gain 1), gain 2 면 +12px. 숨에 따른 올림은 size 배
  const w = { ...still(), gaze: { bodyX: 1, headX: 0, headY: 0 } };
  assert.ok(near(apply(bodyMatrix(w, SOLUMI), 540, 950), [546, 950]));
  assert.ok(near(apply(bodyMatrix(w, { ...SOLUMI, gain: 2 }), 540, 950), [552, 950]));
  const up = { ...still(), shoulder: -0.004 };
  assert.ok(near(apply(bodyMatrix(up, SOLUMI, 1024), 540, 950), [540, 950 - 4.096]));
  assert.ok(near(apply(bodyMatrix(up, SOLUMI, 2048), 540, 950), [540, 950 - 8.192]));
  // 쉬는 자세는 두 행렬 다 항등(= 원화 자리 그대로)
  assert.ok(near(bodyMatrix(still(), SOLUMI), [1, 0, 0, 1, 0, 0]));
  assert.ok(near(headMatrix(still(), 0, SOLUMI), [1, 0, 0, 1, 0, 0]));
});

test('상한(limits): 기울기 3° · 머리만의 이동 ±9 / 위 12.3 · 아래 11.5 px · 다발 끝 ±9 px — 75% 까지는 그대로, 넘지 않는다', () => {
  const L = SOLUMI.limits;
  assert.deepEqual(L, { tilt: 0.0524, shift: 9, up: 12.3, down: 11.5, tip: 9 });
  for (let v = -40; v <= 40; v += 0.05) {
    const s = soften(v, 9, 11.5);
    assert.ok(s >= -9 - 1e-12 && s <= 11.5 + 1e-12);
    if (v >= -6.75 && v <= 8.625) assert.equal(s, v);
    assert.ok(soften(v + 0.05, 9, 11.5) >= s, '단조');
  }
  const rig = new TorsoRig(IMG, SOLUMI, { makeCanvas: canvasMaker });
  // 실제 범위 × 1.5 를 크게 넘는 입력
  const wild = { ...still(), angle: 0.3, drop: 0.03, gaze: { bodyX: 0, headX: 2, headY: 2 }, hairLeft: 0.06, hairRight: -0.06 };
  const H = headMatrix(wild, 0, SOLUMI);
  assert.ok(Math.atan2(H[1], H[0]) <= L.tilt + 1e-12, '기울기');
  const free = headMatrix(wild, 0, { ...SOLUMI, limits: undefined });
  assert.ok(Math.atan2(free[1], free[0]) > 0.3);
  const neck = apply(H, 538, 638);
  assert.ok(neck[0] - 538 <= L.shift + 1e-9 && neck[1] - 638 <= L.down + 1e-9, `머리 이동 ${neck}`);
  const up = apply(headMatrix({ ...still(), drop: -0.05 }, 0, SOLUMI), 538, 638);
  assert.ok(638 - up[1] <= L.up + 1e-9, `머리 들림 ${up}`);
  for (const name of ['leftHair', 'rightHair', 'backHairLeft', 'backHairRight']) assert.ok(Math.abs(rig.tipFor(name, wild)) <= L.tip, name);
  // 실제 크기(말하기 −2°, 다발 끝 6px, 끄덕 7.7px)는 그대로
  const real = { ...still(), angle: -0.035, drop: 0.0075, hairLeft: 0.0133 };
  const R = headMatrix(real, 0, SOLUMI), Rf = headMatrix(real, 0, { ...SOLUMI, limits: undefined });
  assert.ok(near(R, Rf, 1e-12));
  assert.equal(rig.tipFor('leftHair', real), Math.round(0.0133 * 450 * 8) / 8);
  // 놀람 들림(표정 몸짓 0.009 × 1024 = 9.2 px, study 2절)도 그대로 — 위 상한 12.3 의 75% = 9.225
  const sup = headMatrix(still(), -0.009, SOLUMI), supFree = headMatrix(still(), -0.009, { ...SOLUMI, limits: undefined });
  assert.ok(near(sup, supFree, 1e-12));
  assert.ok(Math.abs(sup[5] + 0.009 * 1024) < 1e-9);
});

test('다발 띠: hairFollow 위는 머리 행렬, 아래는 몸통 행렬, 사이는 smoothstep — 띠끼리 같은 점을 나눠 가져 틈이 없다', () => {
  const rig = new TorsoRig(IMG, SOLUMI, { makeCanvas: canvasMaker });
  const motion = { ...still(), angle: 0.03, drop: 0.006, lean: 0.4, breath: 1.2, shoulder: -0.003, shoulderRoll: 0.012, hairLeft: 0.01, hairRight: -0.008, gaze: { bodyX: 0.5, headX: -0.4, headY: 0.2 } };
  const H = headMatrix(motion, 0.002, SOLUMI), B = bodyMatrix(motion, SOLUMI);
  for (const name of ['leftHair', 'rightHair', 'backHairLeft', 'backHairRight']) {
    const [, , w, h, dx, dy] = SOLUMI.layers[name], [a, b] = SOLUMI.hairFollow[name];
    const rows = rig.mesh[name], tip = rig.tipFor(name, motion), pts = rig.bandMesh(name, H, B, tip);
    assert.equal(rows[0].y, dy);
    assert.equal(rows.at(-1).y, dy + h);
    assert.ok(rows.filter(r => r.y > a && r.y < b).length >= 15, `${name} 섞는 구간 띠 ${rows.length}`);
    rows.forEach((r, i) => {
      const s = r.bend * tip;
      const M = r.y <= a ? H : r.y >= b ? B : null;
      if (M) {
        assert.ok(near(apply(M, dx + s, r.y), [pts[i * 4], pts[i * 4 + 1]]), `${name} 줄 ${r.y} 왼쪽`);
        assert.ok(near(apply(M, dx + w + s, r.y), [pts[i * 4 + 2], pts[i * 4 + 3]]), `${name} 줄 ${r.y} 오른쪽`);
      } else {
        const t = (r.y - a) / (b - a);
        assert.ok(Math.abs(r.w - t * t * (3 - 2 * t)) < 1e-12);
      }
      if (i) assert.ok(r.w >= rows[i - 1].w && r.y > rows[i - 1].y, '아래로 갈수록 몸통 쪽');
    });
  }
  // 실제 그리기: 띠마다 삼각형 둘, 'lighter' 로 빈 캔버스에 모아 정수 자리에 한 번 얹는다. 붙은 삼각형은 같은 꼭짓점·같은 아틀라스 자리
  const g = recorder();
  rig.draw(g, motion, 0.002, null);
  const band = rig.band.c.ctx.calls;
  const fills = [];
  let path = [];
  for (const c of band) {
    if (c.name === 'beginPath') path = [];
    if (c.name === 'moveTo' || c.name === 'lineTo') path.push(c.args);
    if (c.name === 'fill') {
      assert.equal(c.op, 'lighter');
      fills.push({ path, A: c.args[1] });
    }
  }
  assert.ok(fills.length > 100, `삼각형 ${fills.length}`);
  const inv = ({ a, b, c, d, e, f }, [x, y]) => { const det = a * d - b * c; return [(d * (x - e) - c * (y - f)) / det, (-b * (x - e) + a * (y - f)) / det]; };
  const key = (p) => p.map(v => v.toFixed(6)).join(',');
  const uvAt = new Map();
  for (const { path: p, A } of fills) {
    for (const v of p) {
      const uv = key(inv(A, v)), k = key(v);
      if (uvAt.has(k)) assert.equal(uvAt.get(k), uv, `꼭짓점 ${k} 의 아틀라스 자리가 삼각형마다 같다`);
      else uvAt.set(k, uv);
    }
  }
  const composites = g.calls.filter(c => c.name === 'drawImage' && /^canvas/.test(c.args[0]) && c.args.length === 9);
  assert.equal(composites.length, 4);
  for (const c of composites) {
    assert.deepEqual(c.m, [1, 0, 0, 1, 0, 0]);
    assert.ok(c.args.slice(1).every(Number.isInteger), '정수 자리에 얹는다(다시 거르지 않는다)');
  }
});

test('그리는 순서: room 은 어떤 변환도 받지 않고 맨 먼저, 그다음 order 대로(뒷머리 → 몸통 → 머리 → 앞 다발 → 칼라·리본)', () => {
  assert.deepEqual(SOLUMI.order, ['room', 'backHairLeft', 'backHairRight', 'torso', 'head', 'leftHair', 'rightHair', 'torsoFront']);
  assert.equal(SOLUMI.behind, undefined, 'behind·front 는 manifest 에서 뺐다(R53 — order 만 믿는다)');
  assert.equal(SOLUMI._note, undefined);
  const rig = new TorsoRig(IMG, SOLUMI, { makeCanvas: canvasMaker });
  const r = lcg(3);
  for (let i = 0; i < 30; i++) {
    const motion = randomMotion(r);
    motion.chart = null; motion.turn = 0;
    const g = recorder();
    g.setTransform(1.25, 0, 0, 1.25, -3, 7); // 바깥(frame)이 준 바탕 변환
    const base = [1.25, 0, 0, 1.25, -3, 7];
    let faces = 0;
    rig.draw(g, motion, 0.003, () => { faces++; });
    const draws = g.calls.filter(c => c.name === 'drawImage');
    const room = draws[0];
    assert.deepEqual(room.args, ['atlas', ...SOLUMI.layers.room.slice(0, 4), 0, 0, 1024, 1024]);
    assert.deepEqual(room.m, base, '방은 바탕 변환 그대로');
    assert.equal(draws.filter(d => d.args[0] === 'atlas' && d.args[1] === 0 && d.args[2] === 0).length, 1, '방은 한 번');
    // 층 순서: atlas 를 직접 그린 것(몸통 층)·head 캔버스·띠 캔버스를 차례로
    const seen = draws.map(d => {
      if (d.args[0] === 'atlas') return Object.entries(SOLUMI.layers).find(([, l]) => l[0] === d.args[1] && l[1] === d.args[2])[0];
      if (d.args.length === 3) return 'head';
      return 'band';
    });
    assert.deepEqual(seen, ['room', 'band', 'band', 'torso', 'head', 'band', 'band', 'torsoFront']);
    const B = mul(base, bodyMatrix(motion, SOLUMI));
    for (const d of draws.filter((_, k) => ['torso', 'torsoFront'].includes(seen[k]))) assert.ok(near(d.m, B), '몸통 층 = 몸통 행렬');
    const headDraw = draws[seen.indexOf('head')];
    assert.ok(near(headDraw.m, mul(base, headMatrix(motion, 0.003, SOLUMI))), 'head = 머리 행렬');
    assert.equal(faces, 1);
  }
});

test('표정 패치: head 층의 불투명한 안쪽에만 source-atop 으로(원화 좌표), 반투명 가장자리는 head 층 그대로 밑에 — 방·목으로 새지 않는다', () => {
  // 픽셀을 읽을 수 있는 가짜 canvas: 알파 255 · 254 · 128 · 0 네 픽셀
  const made = [];
  const readable = (w, h) => {
    const c = fakeCanvas(w, h, `px${made.length}`);
    const px = { data: new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 254, 70, 80, 90, 128, 1, 2, 3, 0]), width: 2, height: 2 };
    c.ctx.getImageData = (...a) => { c.ctx.calls.push({ name: 'getImageData', args: a }); return px; };
    c.ctx.putImageData = (d, x, y) => { c.ctx.calls.push({ name: 'putImageData', args: [Array.from(d.data), x, y] }); };
    made.push(c);
    return c;
  };
  const rig = new TorsoRig(IMG, SOLUMI, { makeCanvas: readable });
  const [sx, sy, w, h, dx, dy] = SOLUMI.layers.head;
  let seen = null;
  const face = (ctx) => {
    seen = { op: ctx.globalCompositeOperation, m: [...ctx.m] };
    ctx.drawImage({ tag: 'mouth' }, 470, 420);
  };
  rig.draw(recorder(), { ...still(), angle: 0.02 }, 0, face);
  rig.draw(recorder(), still(), 0, face);
  const mask = rig.faceMask;
  assert.ok(mask && mask !== rig.headCanvas.c, '가면은 따로 된 캔버스');
  assert.equal(made.filter(c => c.width === w && c.height === h).length, 2, 'head 캔버스 + 가면 한 번만(두 번 그려도)');
  const put = mask.ctx.calls.find(c => c.name === 'putImageData');
  assert.deepEqual(put.args, [[10, 20, 30, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 0, 0], '알파 255 만 남긴다');
  assert.deepEqual(mask.ctx.calls.find(c => c.name === 'drawImage').args, ['atlas', sx, sy, w, h, 0, 0, w, h]);
  assert.deepEqual(seen, { op: 'source-atop', m: [1, 0, 0, 1, -dx, -dy] });
  const all = rig.headCanvas.c.ctx.calls;
  const last = all.slice(all.map(c => c.name).lastIndexOf('clearRect'));
  const draws = last.filter(c => c.name === 'drawImage').map(c => [c.args[0], c.op, c.m.join()]);
  assert.deepEqual(draws, [
    [mask.tag, 'source-over', '1,0,0,1,0,0'],
    ['mouth', 'source-atop', [1, 0, 0, 1, -dx, -dy].join()],
    ['atlas', 'destination-over', '1,0,0,1,0,0'],
  ]);
  assert.equal(rig.headCanvas.c.ctx.globalCompositeOperation, 'source-over', '끝나면 되돌린다');

  // 픽셀을 못 읽으면(가면 없음) head 층 위에 source-atop
  const plain = new TorsoRig(IMG, SOLUMI, { makeCanvas: canvasMaker });
  plain.draw(recorder(), still(), 0, face);
  assert.equal(plain.faceMask, null);
  const hc = plain.headCanvas.c.ctx.calls.filter(c => c.name === 'drawImage');
  assert.deepEqual(hc[0].args, ['atlas', sx, sy, w, h, 0, 0, w, h]);
  assert.deepEqual(hc.map(c => c.op), ['source-over', 'source-atop']);
  assert.equal(plain.headCanvas.c.ctx.globalCompositeOperation, 'source-over');
});

// ---- Avatar(tk-avatar.js) ----------------------------------------------------------------------------------------------

function solumi({ reduced = false, rig = true } = {}) {
  const canvas = fakeCanvas(1024, 1024, 'main');
  const av = new Avatar(canvas, '/img/solumi/');
  av.m = manifest;
  av.imgs = { idle: { tag: 'idle' } };
  for (const e of ['blink', 'happy', 'surprised']) av.exprAlpha[e] = 0;
  av.patches.eyes.blink = { c: { tag: 'blinkPatch' }, x: 300, y: 320 };
  av.patches.eyes.happy = { c: { tag: 'happyEyes' }, x: 180, y: 190 };
  if (reduced) av.reducedMotion = { matches: true };
  if (rig) av.torsoRig = new TorsoRig(IMG, manifest.torsoRig, { makeCanvas: canvasMaker });
  av.drawConversationEyes = () => {}; // 홍채 옮기기는 getImageData 가 드는 따로 된 시험(avatar-mouth)
  return av;
}

test('PUPPET_ART 에 솔루미가 없다: 그물망(WebGL)을 붙이지 않고 부품 경로 — 움직임(PortraitMotion)은 그대로 켜진다', () => {
  const av = new Avatar(fakeCanvas(), '/img/solumi/');
  assert.equal(av.puppetArt, false);
  assert.ok(av.motion instanceof PortraitMotion);
  assert.equal(new Avatar(fakeCanvas(), '/img/aki/').puppetArt, true, '아키는 그대로 그물망');
  const s = solumi();
  assert.equal(s.fixedRoom, true);
  s.frame(performance.now() + 16);
  assert.equal(s.puppet, null);
  assert.deepEqual(s.view, { mode: '2d', s: 1, ty: 0 }, '확대 없음(torsoRig.zoom 1)');
  const calls = s.ctx.calls.filter(c => c.name === 'drawImage');
  assert.deepEqual(calls[0].args.slice(0, 5), ['atlas', 0, 0, 1024, 1024]);
  assert.deepEqual(calls[0].m, [1, 0, 0, 1, 0, 0]);
});

test('동작 줄이기: 쉬는 그림 한 장 + 표정 패치 — 변환 없음, 확대 없음, 고개 몸짓 없음', () => {
  const av = solumi({ reduced: true });
  const t0 = performance.now();
  for (let t = t0; t < t0 + 3000; t += 250) {
    av.ctx.calls.length = 0;
    av.frame(t);
    const calls = av.ctx.calls;
    const first = calls.find(c => c.name === 'drawImage');
    assert.deepEqual([first.args, first.m], [['idle', 0, 0], [1, 0, 0, 1, 0, 0]]);
    assert.ok(calls.every(c => !['transform', 'rotate', 'translate', 'scale'].includes(c.name)));
    assert.ok(calls.filter(c => c.name === 'setTransform').every(c => c.args.join() === '1,0,0,1,0,0'));
    assert.ok(!calls.some(c => c.name === 'drawImage' && c.args[0] === 'atlas'), '아틀라스(리그)를 쓰지 않는다');
  }
  av.setExpression('surprised');
  for (let t = t0 + 3000; t < t0 + 3400; t += 16) av.update(t, 16);
  assert.equal(av.reactionLift, 0);
  // 리그가 아직(아틀라스를 받는 중)이어도 같은 한 장
  const early = solumi({ rig: false });
  early.frame(performance.now() + 16);
  assert.deepEqual(early.ctx.calls.find(c => c.name === 'drawImage').args, ['idle', 0, 0]);
});

test('인사·감사(R50 V-B 결정 a): 포즈 컷 대신 리그 안 몸짓 — 섞기 없음, 끄덕·숙임 뒤 제자리, 그동안 웃는 표정, 감사는 눈 감기', () => {
  const av = solumi();
  let fades = 0;
  av.startFade = () => { fades++; };
  assert.equal(av.hasPose('hello'), true, '그림 없이도 있다');
  assert.equal(av.hasPose('thanks'), true);
  assert.equal(av.hasPose('wave'), false);
  const t0 = performance.now();
  assert.equal(av.setPose('hello', { hold: 1700 }), true);
  assert.equal(av.pose, 'hello');
  assert.equal(fades, 0, '배경 고정 묶음은 포즈를 섞지 않는다');
  let maxLift = 0, shown = new Set();
  for (let t = t0; t < t0 + 1600; t += 16) {
    av.update(t, 16);
    maxLift = Math.max(maxLift, av.reactionLift);
    shown.add(av.exprShown);
  }
  assert.ok(maxLift > 0.006 && maxLift < 0.0085, `인사 끄덕 ${maxLift}`);
  assert.ok(shown.has('happy'), '웃는 표정');
  for (let t = t0 + 1600; t < t0 + 2600; t += 16) av.update(t, 16);
  assert.equal(av.pose, null, 'hold 뒤 쉬기로');
  assert.ok(Math.abs(av.reactionLift) < 1e-3);
  av.setPose('thanks', { hold: 1900 });
  const t1 = av.poseAt;
  let bow = 0, shut = 0;
  for (let t = t1; t < t1 + 1800; t += 16) {
    av.update(t, 16);
    bow = Math.max(bow, av.reactionLift);
    const g = recorder();
    av.drawFace(g, t, false);
    if (g.calls.some(c => c.name === 'drawImage' && c.args[0] === 'blinkPatch')) shut += 16;
  }
  assert.ok(bow > 0.0095, `숙임 ${bow}`);
  assert.ok(shut >= 850, `눈 감음 ${shut}ms`);
  assert.equal(fades, 0);
  // 원화 전체 컷이 아닌 포즈만: 없는 이름은 쉬기로
  av.setPose('dance');
  assert.equal(av.pose, null);
  // 리그 안 몸짓에는 표정 몸짓(놀람 들썩임)을 섞지 않는다 — 동작 줄이기면 몸짓도 없다
  const still2 = solumi({ reduced: true });
  still2.setPose('hello', { hold: 1700 });
  for (let t = still2.poseAt; t < still2.poseAt + 800; t += 16) still2.update(t, 16);
  assert.equal(still2.reactionLift, 0);
});

// ---- VB 리뷰 r1 Minor 5 · 10 ------------------------------------------------------------------------------------------

// load() 를 가짜 fetch·Image 로 돌린다 — 받은 주소를 모은다(<img> 는 asked, fetch 는 fetched). before(av): load 전에 상태를 꾸민다.
// bitmap: 있으면 globalThis.createImageBitmap 으로 둔다(없으면 지운다 — Node 에는 없다)
async function loadWith(m, before = () => {}, { bitmap } = {}) {
  const asked = [], fetched = [];
  const saved = { fetch: globalThis.fetch, Image: globalThis.Image, createImageBitmap: globalThis.createImageBitmap };
  globalThis.fetch = async (url) => {
    fetched.push(String(url).split('?')[0]);
    return { ok: true, json: async () => structuredClone(m), blob: async () => ({ tag: 'blob ' + url }) };
  };
  globalThis.Image = class { set src(v) { asked.push(v.split('?')[0]); this.tag = v; queueMicrotask(() => this.onload?.()); } };
  if (bitmap) globalThis.createImageBitmap = bitmap;
  else delete globalThis.createImageBitmap;
  try {
    const av = new Avatar(fakeCanvas(1024, 1024, 'main'), '/img/solumi/');
    av.buildPatches = () => {};
    before(av);
    await av.load();
    await av.posesReady;
    return { av, asked, fetched };
  } finally {
    Object.assign(globalThis, saved);
    if (!saved.createImageBitmap) delete globalThis.createImageBitmap;
  }
}

// 다 데운 부품 리그(TorsoRig.warm 을 끝까지) — 데우기와 상관없는 미루기 시험이 데우는 프레임을 세지 않게
function warmed(motion = new PortraitMotion()) {
  const rig = new TorsoRig(IMG, SOLUMI, { makeCanvas: canvasMaker });
  const g = recorder();
  while (rig.warm(motion, g));
  return rig;
}

test('확대 기본값(tk-avatar.js frame): torsoRig.zoom 이 없으면 타카키 1.012 그대로, 솔루미는 manifest 의 1', () => {
  for (const [rig, want] of [[undefined, 1.012], [{ layers: {} }, 1.012], [SOLUMI, 1]]) {
    const av = new Avatar(fakeCanvas(1024, 1024, 'main'), '/img/takaki/');
    av.m = { size: 1024, base: 'idle', frames: {}, ...(rig ? { torsoRig: rig } : {}) };
    av.imgs = { idle: { tag: 'idle' } };
    av.drawScene = () => {};
    av.frame(performance.now() + 16);
    assert.equal(av.view.s, want, JSON.stringify(rig && Object.keys(rig)));
  }
});

test('배경 고정 묶음(fixedRoom)은 포즈 jpg(듣기·생각·인사·감사)를 받지 않는다 — 고정이 아니면 받는다', async () => {
  const POSES = ['listening', 'thinking', 'hello', 'thanks'].map(n => `/img/solumi/${n}.jpg`);
  const fixed = await loadWith(manifest);
  assert.ok(fixed.asked.includes('/img/solumi/idle.jpg') && fixed.asked.includes('/img/solumi/upper_body.webp'), fixed.asked.join());
  assert.deepEqual(POSES.filter(p => fixed.asked.includes(p)), []);
  const moving = await loadWith({ ...manifest, torsoRig: { ...SOLUMI, fixedRoom: false } });
  assert.deepEqual(POSES.filter(p => moving.asked.includes(p)), POSES, '시험이 빈 것이 아님');
});

test('아틀라스가 말하는 중에 오면 리그로 넘어가길 말이 끝날 때까지 미룬다 — 굳힌 입·눈이 섞이며 비치지 않게(VB 리뷰 r1 Minor 10)', async () => {
  // load 경로: 돌고 있고 말하는 중이면 받아 두기만 한다
  const t0 = performance.now();
  const { av: live } = await loadWith(manifest, av => { av.running = true; av.talkUntil = t0 + 60_000; });
  assert.equal(live.torsoRig, undefined);
  assert.equal(live.pendingTorso?.img?.tag?.split('?')[0], '/img/solumi/upper_body.webp');

  const av = solumi({ rig: false });
  let fades = 0;
  av.startFade = () => { fades++; };
  av.running = true;
  av.blink.next = t0 + 1e6;
  av.talkUntil = t0 + 2000;
  av.pendingTorso = { img: IMG, rig: SOLUMI, at: t0 };
  for (let t = t0 + 16; t < t0 + 2000; t += 100) {
    av.ctx.calls.length = 0;
    av.frame(t);
    assert.ok(!av.torsoRig && fades === 0, `말하는 중 ${t - t0}ms`);
    assert.deepEqual(av.ctx.calls.find(c => c.name === 'drawImage').args, ['idle', 0, 0], '그동안은 정지 그림 + 입·눈');
  }
  av.blink.t0 = t0 + 2050;                                // 깜박이는 중에도 미룬다
  av.frame(t0 + 2100);
  assert.ok(!av.torsoRig);
  av.blink.t0 = 0;
  av.frame(t0 + 2200);
  assert.ok(av.torsoRig instanceof TorsoRig);
  assert.equal(fades, 1, '조용한 프레임에서 한 번 섞는다');
  assert.equal(av.pendingTorso, null);
  // 끝없이 말해도 TORSO_WAIT_MS(15초) 뒤에는 넘어간다 · 돌지 않는 중이면 섞지 않고 바로 켠다
  const long = solumi({ rig: false });
  long.startFade = () => {};
  Object.assign(long, { running: true, talkUntil: Infinity });
  long.pendingTorso = { img: IMG, rig: SOLUMI, at: 0 };   // 정수 시각 — t0 + 15000 − t0 는 부동소수로 15000 아래가 될 수 있다
  assert.equal(long.adoptTorso(14_999), false);
  assert.equal(long.adoptTorso(15_000), true);
  const idle = solumi({ rig: false });
  idle.startFade = () => { throw new Error('섞지 않는다'); };
  idle.pendingTorso = { img: IMG, rig: SOLUMI, at: t0 };
  assert.equal(idle.adoptTorso(t0), true);
  // 방에 들어와 하는 인사 끄덕임(말하기 전) 동안에는 넘어간다 — 끄덕임을 리그로. 감사 몸짓의 눈 감는 구간은 기다린다
  const nod = solumi({ rig: false });
  Object.assign(nod, { startFade() {}, running: true });
  nod.blink.next = Infinity;
  nod.setPose('hello', { hold: 1700 });
  nod.pendingTorso = { img: IMG, rig: SOLUMI, at: nod.poseAt, torso: warmed() };
  assert.equal(nod.adoptTorso(nod.poseAt + 300), true);
  const bow = solumi({ rig: false });
  Object.assign(bow, { startFade() {}, running: true });
  bow.blink.next = Infinity;
  bow.setPose('thanks', { hold: 1900 });
  bow.pendingTorso = { img: IMG, rig: SOLUMI, at: bow.poseAt, torso: warmed() };
  assert.equal(bow.adoptTorso(bow.poseAt + 600), false, '눈 감은 동안');
  assert.equal(bow.adoptTorso(bow.poseAt + 1300), true);
});

// ---- VB 리뷰 r2 Minor 1 · 2 -------------------------------------------------------------------------------------------

test('미루기 조건: 곧 깜박이거나(FADE_MS 안) 표정을 바꿔 끼우는 중이면 조용한 때가 아니다(VB 리뷰 r2 Minor 2)', () => {
  const av = solumi({ rig: false });
  const now = performance.now();
  Object.assign(av, { talkUntil: 0, faceSwap: null });
  Object.assign(av.blink, { t0: 0, next: now + 10_000 });
  assert.equal(av.quietForSwap(now), true, '조용한 때');
  av.blink.next = now + 100;                          // 220ms 안에 깜박인다 — 굳힌 뜬 눈이 감는 눈 위에 비친다
  assert.equal(av.quietForSwap(now), false, '곧 깜박임');
  av.blink.next = now + 10_000;
  av.faceSwap = { from: null, t0: now - 50 };         // 표정을 바꿔 끼우는 중
  assert.equal(av.quietForSwap(now), false, '표정 바꿔 끼우는 중');
  av.faceSwap = null;
  assert.equal(av.quietForSwap(now), true);
});

test('아틀라스를 받으면 켜기 전에 한 프레임에 한 단계씩 데운다(가면 → 보이지 않는 장면) — 켜는 프레임에는 가면을 만들지 않고, 섞기 시계는 그 프레임을 다 그린 뒤부터(VB 리뷰 r2 Minor 1)', () => {
  const av = solumi({ rig: false });
  av.snap = fakeCanvas(1024, 1024, 'snapA');
  av.snap2 = fakeCanvas(1024, 1024, 'snapB');
  Object.assign(av, { running: true, talkUntil: 0 });
  av.blink.next = Infinity;
  const t0 = performance.now();
  const torso = new TorsoRig(IMG, SOLUMI, { makeCanvas: canvasMaker });
  const masks = [];
  torso.opaqueHead = () => { masks.push(1); return fakeCanvas(875, 654, 'mask'); };
  av.pendingTorso = { img: IMG, rig: SOLUMI, at: t0, torso };
  const atlasOn = (g) => g.calls.some(c => c.name === 'drawImage' && c.args[0] === 'atlas');
  // 1프레임: head 가면만 — 화면은 정지 그림
  av.ctx.calls.length = 0;
  av.frame(t0 + 16);
  assert.ok(!av.torsoRig && masks.length === 1 && !torso.warmed && !atlasOn(av.ctx), '가면만');
  // 2프레임: 보이지 않는 snap2 에 장면 한 번(head·띠 캔버스를 만들고 아틀라스를 올린다) — 화면은 여전히 정지 그림
  const hidden = av.snap2.ctx;
  hidden.calls.length = 0;
  av.ctx.calls.length = 0;
  av.frame(t0 + 32);
  assert.ok(!av.torsoRig && torso.warmed && !atlasOn(av.ctx), '데우는 중');
  assert.ok(atlasOn(hidden) && torso.headCanvas && torso.band, '보이지 않는 캔버스에 한 번 그렸다');
  assert.equal(hidden.calls.filter(c => c.name === 'save').length, hidden.calls.filter(c => c.name === 'restore').length);
  // 3프레임: 켠다 — 데운 리그 그대로, 가면을 다시 만들지 않는다. 섞기 시계는 이 프레임을 다 그린 뒤부터라 이 프레임은 굳힌 그림이 다 덮는다
  let drawnAt = null;
  const draw = av.drawScene.bind(av);
  av.drawScene = (g, now, still) => { draw(g, now, still); if (!still) drawnAt = performance.now(); };
  av.ctx.calls.length = 0;
  av.frame(t0 + 48);
  assert.ok(av.torsoRig === torso && av.pendingTorso === null && masks.length === 1 && atlasOn(av.ctx));
  assert.ok(av.fade && av.fade.t0 >= drawnAt, `섞기 시계 ${av.fade?.t0} ≥ 그린 끝 ${drawnAt}`);
  const cover = av.ctx.calls.filter(c => c.name === 'drawImage').at(-1);
  assert.deepEqual([cover.args[0], cover.alpha], [av.snap.tag, 1]);
  assert.equal(av.fadeAlpha(av.fade.t0 - 30), 1, '브라우저의 rAF now 는 그린 끝보다 앞 — 그때도 굳힌 그림 그대로');
  // 섞기는 그 뒤로 FADE_MS(220ms) 다 남는다 — 첫 리그 프레임이 길어도 그 안에서 지나가지 않는다
  const T = av.fade.t0;
  av.ctx.calls.length = 0;
  av.frame(T + 110);
  const mid = av.ctx.calls.filter(c => c.name === 'drawImage').at(-1);
  assert.ok(mid.args[0] === av.snap.tag && mid.alpha > 0.3 && mid.alpha < 0.7, `가운데 ${mid.alpha}`);
  av.frame(T + 221);
  assert.equal(av.fade, null);
});

test('아틀라스는 Blob → createImageBitmap 으로 받는다(디코드를 메인 스레드 밖에서) — 못 쓰면 <img> 로(VB 리뷰 r2 Minor 1)', async () => {
  const made = [];
  const bm = await loadWith(manifest, () => {}, {
    bitmap: async (blob) => { made.push(blob.tag.split('?')[0]); return { tag: 'bitmap', width: 2048, height: 1784 }; },
  });
  assert.deepEqual(made, ['blob /img/solumi/upper_body.webp']);
  assert.ok(bm.fetched.includes('/img/solumi/upper_body.webp') && !bm.asked.includes('/img/solumi/upper_body.webp'));
  assert.equal(bm.av.torsoRig?.image?.tag, 'bitmap', '돌지 않는 중이라 바로 켰다');
  const old = await loadWith(manifest, () => {}, { bitmap: async () => { throw new Error('webp'); } });
  assert.ok(old.asked.includes('/img/solumi/upper_body.webp'), '<img> 로 다시 받는다');
  assert.equal(old.av.torsoRig?.image?.tag?.split('?')[0], '/img/solumi/upper_body.webp');
});
