// Solive 솔루미 미리보기용 복사본(2026-12-07, td-wt-aki/public/js/tk-avatar.js) — 바꾼 곳: PUPPET_ART 에 '/img/solumi/' 한 줄.
// 타카키 앱(takaki/web/avatar.js)에서 옮겨 온 파일 — 2026-11-20. 라운지 경로(/js/tk-*.js, /img/takaki/)에 맞춰 import 경로만 바꿨다.
// 2D 살아있는 초상화.
//
// 24장 중 대기 컷(idle)을 바탕으로 깔고, 입·눈 영역만 다른 컷에서 잘라 페더 마스크로
// 얹는다. 머리카락은 컷마다 새로 그려져 있어서 컷 전체를 빠르게 바꾸면 끓어 보이기
// 때문이다. 얼굴이 대기 컷과 어긋난 컷(듣기·생각·인사 …)은 "포즈"로 통째로 크로스페이드한다.
//
//   avatar.setPose('thinking' | null)     포즈 컷 / 바탕(null)
//   avatar.setExpression('happy' | ...)   바탕일 때 눈(과 쉴 때 입)을 가져올 컷
//   avatar.mouth = () => ({ v, w })       매 프레임 입모양(말할 때 립싱크가 채움 — 글자 정렬)
//   avatar.voice = lead => ({ amp, close }) 지금 + lead 초의 소리 크기·입술 닫힘(app.js hook → audio.voiceNow).
//                                          있으면 입을 여닫는 때·벌림은 소리로, 모양(a/i/u/e/o/m)만 정렬로(lib/visemes.js AvatarMouth) —
//                                          v3 정렬은 ±0.1~0.3초 틀린다. 없으면(null) 정렬만

import { AvatarMouth, visemeWeights } from './tk-visemes.js';
import { HeadTurn } from './tk-head-turn.js';
import { TorsoRig } from './tk-torso.js';
import { ConversationGaze } from './tk-gaze.js';
import { PuppetRig, PuppetView } from './tk-puppet.js';

const FADE_MS = 220;
const MOUTH_TAU = 32;          // 입 패치가 따라붙는 시간상수(ms)
export const AMP_LEAD = 0.02;  // 소리를 미리 보는 초 — 입 패치가 반쯤 따라붙는 시간(MOUTH_TAU·ln2 ≈ 22ms)만큼
const EXPR_TAU = 90;
const VISEMES = ['a', 'i', 'u', 'e', 'o', 'm'];
// 타카키의 웃는 입은 윗니와 입꼬리가 함께 그려져 있다. 같은 원화를 입술 축에 맞춰
// 펴거나 오므려 모음을 만든다. 입술을 닫는 자음에는 다문 입 원화를 그대로 사용한다.
const REACTION_VISEMES = {
  happy:     { a: ['happy', 1, 1.22], i: ['happy', 1.03, 0.64], e: ['happy', 1, 0.91], m: ['speaking_m', 1.06, 1] },
  laughing:  { a: ['laughing', 1, 1], i: ['happy', 1.03, 0.82], e: ['laughing', 0.96, 0.69], m: ['speaking_m', 1.12, 1] },
  surprised: { a: ['speaking_a', 1, 1.15], o: ['surprised', 1, 1] },
};

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.decoding = 'async';
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('image ' + src));
    im.src = src;
  });
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// 원화 위를 부드럽게 겹치는 머리·어깨 조각. 얼굴의 가운데(입과 눈)는 불투명하고, 머리카락과 옷 가장자리에서 원화와 섞인다.
function portraitLayer(img, top, bottom, cx, cy, rx, ry, previous) {
  const size = img.naturalWidth;
  const y = Math.floor(top * size);
  const canvas = previous?.canvas || makeCanvas(size, Math.ceil(bottom * size) - y);
  const g = canvas.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.drawImage(img, 0, -y);
  g.globalCompositeOperation = 'destination-in';
  g.translate(cx * size, cy * size - y);
  g.scale(rx * size, ry * size);
  const mask = g.createRadialGradient(0, 0, 0.70, 0, 0, 1);
  mask.addColorStop(0, '#fff');
  mask.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = mask;
  g.fillRect(-4, -5, 8, 10);
  if (top === 0) {
    // 돌렸을 때 원화의 위쪽 잘린 선이 배경 위에 비치지 않게 정수리를 고정한다.
    g.setTransform(1, 0, 0, 1, 0, 0);
    const crown = g.createLinearGradient(0, 0, 0, size * 0.09);
    crown.addColorStop(0, 'transparent');
    crown.addColorStop(1, '#fff');
    g.fillStyle = crown;
    g.fillRect(0, 0, canvas.width, canvas.height);
  }
  return { canvas, y };
}

const ease = (t) => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };

function sampleColor(img, out, dest, x, y) {
  const left = Math.floor(x), top = Math.floor(y);
  const ax = x - left, ay = y - top;
  const at = (top * img.width + left) * 4, next = at + img.width * 4;
  const pixels = img.data;
  for (let k = 0; k < 3; k++) {
    out[dest + k] = (1 - ay) * ((1 - ax) * pixels[at + k] + ax * pixels[at + 4 + k])
      + ay * ((1 - ax) * pixels[next + k] + ax * pixels[next + 4 + k]);
  }
}

// 입술 안쪽만 늘이고, 가장자리까지 남은 피부는 원위치에 이어 붙인다.
// 단순히 타일 전체를 줄이면 짧은 '이/우'에서 턱과 목걸이까지 입 아래로 따라 올라온다.
function sourceDistance(d, lip, edge, scale) {
  const a = Math.abs(d), limit = lip * scale;
  if (a >= edge || scale === 1) return d;
  if (a <= limit) return d / scale;
  return Math.sign(d) * (lip + (a - limit) * (edge - lip) / (edge - limit));
}

function shapeLips(g, w, h, cx, cy, scaleX, scaleY) {
  const source = g.getImageData(0, 0, w, h);
  const out = g.createImageData(w, h);
  out.data.set(source.data);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const u = x - cx, v = y - cy + u * 0.16;
      const sx = 1 + (scaleX - 1) * (1 - ease((Math.abs(v) - 25) / 21));
      const sy = 1 + (scaleY - 1) * (1 - ease((Math.abs(u) - 50) / 25));
      const us = sourceDistance(u, 59, 83, sx);
      const vs = v < 0 ? sourceDistance(v, 15, 33, sy) : sourceDistance(v, 34, 54, sy);
      if (us === u && vs === v) continue;
      const px = Math.max(0, Math.min(w - 2, cx + us));
      const py = Math.max(0, Math.min(h - 2, cy + vs - us * 0.16));
      sampleColor(source, out.data, (y * w + x) * 4, px, py);
    }
  }
  g.putImageData(out, 0, 0);
}

// 타카키 대기 원화(1024px) 눈 안쪽만 변형해 홍채와 하이라이트가 함께 움직이게 한다.
// 눈꺼풀·속눈썹·눈꼬리는 고정한다. 표정마다 원본 픽셀과 변형 범위는 한 번만 읽어 둔다.
function gazeEye(img, cx, cy, rx, ry, slope, offX = 0, offY = 0) {
  const x = cx - rx - 2, y = cy - ry - 12;
  const c = makeCanvas(2 * rx + 4, 2 * ry + 24);
  const g = c.getContext('2d');
  g.drawImage(img, -x - offX, -y - offY);
  const original = g.getImageData(0, 0, c.width, c.height);
  const moved = g.createImageData(c.width, c.height);
  const weights = new Float32Array(c.width * c.height);
  for (let j = 1; j < c.height - 1; j++) {
    for (let i = 1; i < c.width - 1; i++) {
      const u = x + i - cx;
      const v = y + j - cy - u * slope;
      const radius = Math.hypot(u / rx, v / ry);
      if (radius >= 1) continue;
      const at = j * c.width + i;
      weights[at] = ease((1 - radius) / 0.56);
      moved.data[at * 4 + 3] = 255 * ease((1 - radius) / 0.18);
    }
  }
  let lastX, lastY;
  return {
    c, x, y,
    aim(dx, dy) {
      if (lastX === dx && lastY === dy) return this;
      lastX = dx; lastY = dy;
      for (let j = 1; j < c.height - 1; j++) {
        for (let i = 1; i < c.width - 1; i++) {
          const at = j * c.width + i, weight = weights[at];
          if (weight) sampleColor(original, moved.data, at * 4, i - dx * 7.5 * weight, j - dy * 4.5 * weight);
        }
      }
      g.putImageData(moved, 0, 0);
      return this;
    },
  };
}

function monitorLight(g, size, x, y, rx, ry, alpha) {
  g.save();
  g.translate(x * size, y * size);
  g.scale(rx * size, ry * size);
  g.globalCompositeOperation = 'screen';
  const fade = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  fade.addColorStop(0, `rgba(145, 207, 248, ${alpha})`);
  fade.addColorStop(1, 'rgba(145, 207, 248, 0)');
  g.fillStyle = fade;
  g.fillRect(-1, -1, 2, 2);
  g.restore();
}

// 눈이 먼저 차트를 찾고, 고개가 도착한 뒤 내용을 읽을 시간을 둔다. 단위는 ms.
const EYE_TURN_MS = 300;
const HEAD_DELAY_MS = 260;
const HEAD_TURN_MS = 1900;
const RETURN_HEAD_DELAY_MS = 140;
const HEAD_RETURN_MS = 1540;
const MIN_READ_MS = 840;
const READ_MS = 1320;
const rigPose = pose => !pose || pose === 'listening' || pose === 'thinking';
// 눈 안쪽(홍채)을 시선 따라 옮길 자리: [가운데 x, y, 반폭, 반높이, 기울기]. 타카키 원화 기준 — 다른 묶음은 manifest.puppet.eyes
const TAKAKI_EYES = [[415, 356, 37, 17, -0.13], [568, 323, 36, 16, -0.28]];
// 조각 그림 없이 한 장을 그물망으로 휘어 움직이는 묶음(tk-puppet.js). 설정은 그 묶음 manifest.json 의 puppet
const PUPPET_ART = new Set(['/img/aki/', '/img/solumi/']); // Solive 미리보기: 솔루미 묶음도 그물망으로 휜다
// 입모양 그림 바꿔 쓰기: { 입모양: 대신 그릴 입모양 }. 아키 원화의 '이'(speaking_i)는 입술을 다문 미소라 휴대폰 크기에서는
// 다문 입(대기 · m)과 구별되지 않는다 — ㅣ·ㅡ 음절(은·는·지금·비트·이더 …)과 그 뒤 쉼(VoiceMouth lastV)에서 소리는 나는데 입이 닫혀 보였다(검수 V6).
// '이' 그림을 새로 그리기 전까지 이가 보이는 '에' 그림으로 그린다. 묶음 manifest.json 의 visemeAlias 가 있으면 그 표가 먼저다({} = 바꾸지 않음).
const VISEME_ALIAS = { '/img/aki/': { i: 'e' } };

// 실제 재생 RMS에서 쉬었다 말을 잇는 순간과 강세만 고른다. 음절마다 화면이 흔들리지 않게 한 동작 뒤에는 잠시 쉰다.
export class PortraitMotion {
  constructor(random = Math.random) {
    this.gaze = new ConversationGaze(random);
    this.lastVoice = -Infinity;
    this.beatAt = -Infinity;
    this.level = 0;
    this.strength = 0;
    this.direction = 1;
    this.angle = 0;
    this.drop = 0;
    this.shoulder = 0;
    this.breath = 0;
    this.shoulderRoll = 0;
    this.lockFollowLeft = 0;
    this.lockFollowRight = 0;
    this.hairLeft = 0;
    this.hairRight = 0;
    this.question = false;
    this.confirming = false;
    this.chart = null;
    this.eyes = 0;
    this.turn = 0;
    this.attending = false;
    this.lean = 0;
    this.leanSpeed = 0;
  }

  glance(x, y, now, returnTake = null) {
    this.gaze.point(null);
    const depart = now + HEAD_DELAY_MS;
    const arrived = depart + HEAD_TURN_MS;
    const release = arrived + READ_MS;
    const homeward = release + RETURN_HEAD_DELAY_MS;
    this.chart = { x, y, start: now, depart, arrived, release, homeward, returnTake, end: homeward + HEAD_RETURN_MS };
  }

  meetEyes(now) {
    const chart = this.chart;
    if (!chart) return false;
    const release = Math.max(now, chart.arrived + MIN_READ_MS);
    if (release >= chart.release) return false;
    const earlier = chart.release - release;
    chart.release = release;
    chart.homeward -= earlier;
    chart.end -= earlier;
    return true;
  }

  step(now, dt, amp, pose) {
    const chart = this.chart;
    const towardUser = this.attending && !this.confirming && !chart;
    // 임계 감쇠 스프링. 짧은 쉼 뒤 다시 말을 걸면 현재 속도에서 이어서 기울인다.
    const target = Number(towardUser);
    const rate = towardUser ? 0.0049 : 0.004;
    const offset = this.lean - target;
    const carry = this.leanSpeed + rate * offset;
    const decay = Math.exp(-rate * dt);
    this.lean = target + (offset + carry * dt) * decay;
    this.leanSpeed = (this.leanSpeed - rate * carry * dt) * decay;
    this.eyes = chart ? ease((now - chart.start) / EYE_TURN_MS) * (1 - ease((now - chart.release) / 330)) : 0;
    if (chart) {
      const take = chart.returnTake;
      const headFraction = chart.playReturn ? take.settledAt / (take.mouth.length - 1) : 1;
      const headMs = (chart.end - chart.homeward) * headFraction;
      this.turn = ease((now - chart.depart) / HEAD_TURN_MS) * (1 - ease((now - chart.homeward) / headMs));
    } else {
      this.turn = 0;
    }
    const voiced = amp > 0.022;
    const phrase = voiced && now - this.lastVoice > 450;
    const stress = voiced && amp > Math.max(0.07, this.level * 1.85);
    if ((phrase && now - this.beatAt > 900) || (stress && now - this.beatAt > 1450)) {
      this.beatAt = now;
      this.strength = phrase ? 0.80 : Math.min(0.90, 0.4 + amp * 2);
      if (phrase) this.direction *= -1;
    }
    if (voiced) this.lastVoice = now;
    this.level += (amp - this.level) * (1 - Math.exp(-dt / 150));
    const phase = Math.min(1, (now - this.beatAt) / 740);
    const nod = this.confirming ? 0 : this.strength * Math.sin(Math.PI * phase) ** 2 * (1 - 0.7 * this.turn);
    const breath = Math.sin(now / 870) * 0.7 + Math.sin(now / 1370) * 0.3;
    this.breath = breath;
    const engaged = now - this.lastVoice < 550;
    let focus = 'idle';
    if (chart) focus = 'chart';
    else if (this.confirming) focus = 'confirm';
    else if (pose === 'thinking') focus = 'thinking';
    else if (!rigPose(pose)) focus = 'pose';
    else if (this.attending || pose === 'listening') focus = 'listening';
    else if (now - this.lastVoice < 900) focus = 'speaking';
    this.gaze.step(now, dt, focus, phrase);
    let tilt = 0;
    if (this.confirming) tilt = 0;
    else if (pose === 'thinking') tilt = -0.021;
    else if (pose === 'listening') tilt = 0.008;
    else if (engaged) tilt = this.question ? 0.030 : this.direction * 0.011;
    tilt += (chart?.x || 0) * this.turn * 0.035 + this.lean * 0.018;
    this.angle += (tilt + this.direction * nod * 0.013 + breath * 0.003 - this.angle) * (1 - Math.exp(-dt / 160));
    this.drop = nod * 0.008 + (chart?.y || 0) * this.turn * 0.019;
    this.shoulder += (-breath * 0.0028 + nod * 0.002 - this.turn * 0.002 - this.shoulder) * (1 - Math.exp(-dt / 265));
    const shoulderTilt = 0.0023 * Math.sin((now - 290) / 870) + 0.005 * this.lean + 0.08 * this.angle
      + this.gaze.bodyX * 0.018;
    this.shoulderRoll += (shoulderTilt - this.shoulderRoll) * (1 - Math.exp(-dt / 310));
    // 끝머리는 고개가 기울기 시작할 때 잠깐 뒤에 남고, 자세가 멈추면 같은 위치로 가라앉는다.
    const drive = this.angle + this.drop * 2.4 + this.lean * 0.044 + breath * 0.008
      + this.gaze.headX * 0.046 - this.gaze.bodyX * 0.018;
    this.lockFollowLeft += (drive - this.lockFollowLeft) * (1 - Math.exp(-dt / 215));
    this.lockFollowRight += (drive - this.lockFollowRight) * (1 - Math.exp(-dt / 325));
    // 430px 길이의 머리 다발이 급한 말머리에서도 끝에서 약 6px까지만 벗어난다.
    this.hairLeft = 0.014 * Math.tanh((drive - this.lockFollowLeft) / 0.015);
    this.hairRight = 0.014 * Math.tanh((drive - this.lockFollowRight) / 0.018);
  }
}

export class Avatar {
  constructor(canvas, base = '/img/takaki/') {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.base = base;
    this.imgs = {};
    this.patches = { mouth: {}, eyes: {}, articulation: {} };
    this.gazeEyes = new Map();
    this.pose = null;
    this.poseUntil = 0;
    this.poseAfter = null;
    this.expr = 'idle';
    this.exprAge = 0;
    this.reopenEyes = 0;
    this.reactionLift = 0;
    this.exprAlpha = {};          // 표정별 눈/입 패치 투명도 (부드럽게 전환)
    this.mouthAlpha = Object.fromEntries(VISEMES.map(v => [v, 0]));
    this.mouth = () => null;
    this.voice = null;            // (lead) → { amp, close } | null — 소리 크기를 모르면 null(정렬 입모양만)
    this.lips = new AvatarMouth();
    // 타카키 묶음(원본 /img/takaki/ · 머리띠 /img/takaki-hsk/)은 몸통 조각·고개 돌리기로, 꼭두각시 묶음(아키)은 한 장을 휘어서 같은 움직임 값을 쓴다
    this.puppetArt = PUPPET_ART.has(base);
    this.motion = this.puppetArt || /^\/img\/takaki(?:-hsk)?\/$/.test(base) ? new PortraitMotion() : null;
    this.puppet = null;
    this.reducedMotion = this.motion && globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.fade = null;
    this.poseQueue = null;        // 이어 바꿀 포즈들(playPoses — 손을 올리는 중간 컷 → 다 올린 컷)
    this.poseLock = null;         // 포즈를 잠근 쪽(손바닥 홀로그램, tk-present.js) — 잠긴 동안은 그쪽(owner)이 부른 setPose 만 듣는다
    this.view = null;             // 지난 프레임이 그린 방식: { mode: 'puppet' | '2d', s, ty } — pointOnCanvas 가 쓴다
    this.overlays = new Set();    // 매 프레임 그림 위에 따로 그리는 것(손바닥 홀로그램, tk-holo.js) — frame(now, avatar) · dispose()
    this.speakEnv = 0;            // "말하는 중" 봉투: 단어 사이 틈에 쉬는 입이 끼어들지 않게
    this.blink = { next: performance.now() + 2500, t0: 0 };
    this.running = false;
    this.last = performance.now();
  }

  async load(onProgress = () => {}) {
    const r = await fetch(this.base + 'manifest.json');
    if (!r.ok) throw new Error('manifest ' + r.status);
    this.m = await r.json();
    const S = this.m.size;
    this.canvas.width = this.canvas.height = S;
    this.snap = makeCanvas(S, S);
    this.snap2 = makeCanvas(S, S);
    const names = Object.keys(this.m.frames);
    // 그림은 하루 캐시다 — 자리표에 v(내용 표시)가 있으면 주소에 붙여, 그림을 다시 만든 날 예전 그림이 새 자리표와 섞이지 않게 한다(라운지 추가, 11-20)
    const ver = /^[a-z0-9]{1,16}$/.test(String(this.m.v || '')) ? `?v=${this.m.v}` : '';
    // 바탕·입·눈을 먼저, 포즈는 뒤에서 이어 받는다
    const first = names.filter(n => this.m.frames[n].role !== 'pose' || this.m.frames[n].speakingExpression);
    const later = names.filter(n => !first.includes(n));
    let done = 0;
    // 폰 망이 잠깐 흔들려도 한두 번은 다시 받는다
    const get = async n => {
      for (let k = 0; ; k++) {
        try { this.imgs[n] = await loadImage(this.base + this.m.frames[n].file + ver); break; }
        catch (e) { if (k >= 2) throw e; await new Promise(res => setTimeout(res, 600 * (k + 1))); }
      }
      onProgress(++done / names.length);
    };
    const firstFrames = first.map(get);
    const torso = this.motion && this.m.torsoRig;
    const torsoImage = torso && !globalThis.navigator?.connection?.saveData
      ? loadImage(this.base + torso.file + '?v=' + encodeURIComponent(torso.version))
        .then(async img => { await img.decode?.(); return img; }).catch(() => null)
      : null;
    let headReady;
    if (this.motion && this.m.chartTurn) {
      const rig = this.m.chartTurn;
      const loadSheet = !this.reducedMotion?.matches && !globalThis.navigator?.connection?.saveData
        ? async (file, revision) => {
          const sheet = await loadImage(this.base + file + (revision ? '?v=' + encodeURIComponent(revision) : ver));
          await sheet.decode?.();
          return sheet;
        } : null;
      const head = this.headTurn = new HeadTurn(rig, null, loadSheet);
      headReady = Promise.all([
        loadImage(this.base + rig.file + ver).then(img => { head.profile = img; }),
        globalThis.innerWidth >= 980 && head.prepareTake(),
      ]).catch(e => console.warn(e));
    }
    await Promise.all(firstFrames);
    // 꼭두각시 화면은 첫 그림을 다 받은 뒤에 붙인다 — 받다가 실패하면 겹친 캔버스와 WebGL 컨텍스트가 남지 않게(검수 11-26)
    if (this.puppetArt) this.mountPuppet();
    this.buildPatches();
    this.torsoReady = torsoImage?.then(img => {
      if (img) {
        this.torsoRig = new TorsoRig(img, torso);
        this.onTorsoReady?.();
      }
    });
    this.posesReady = Promise.all([headReady, this.torsoReady, ...later.map(get)]).catch(e => console.warn(e));
  }

  // 꼭두각시 화면: 2D 캔버스 바로 위에 WebGL 캔버스를 겹친다(2D 캔버스는 쉬는 자세 그림의 원본으로 남는다).
  // WebGL 을 못 쓰거나 동작 줄이기가 켜져 있으면 움직임 없이 예전 방식(입·눈 패치 + 숨)으로 보인다.
  mountPuppet() {
    const still = () => { this.puppet = null; this.motion = null; this.reducedMotion = null; };
    if (!this.m.puppet || this.reducedMotion?.matches || typeof document === 'undefined' || !this.canvas.after) return still();
    const view = document.createElement('canvas');
    view.width = view.height = this.m.size;
    view.className = 'tk-puppet';
    view.setAttribute('aria-hidden', 'true');
    view.style.pointerEvents = 'none';
    view.style.visibility = 'hidden'; // 첫 그림이 올라갈 때까지
    // 손 올린 포즈가 있는 묶음이면 그 팔 상자를 넘겨, 손을 든 동안 팔이 머리카락처럼 출렁이지 않게 한다(tk-puppet.js arm)
    const rig = new PuppetRig(this.m.present?.hand ? { ...this.m.puppet, arm: this.m.present.hand } : this.m.puppet, this.m.size);
    const gl = new PuppetView(view, rig);
    if (!gl.ok) return still();
    this.canvas.after(view);
    this.puppet = { rig, gl, view };
  }

  dispose() {
    this.stop();
    for (const o of this.overlays) o.dispose?.();
    this.overlays.clear();
    if (!this.puppet) return;
    this.puppet.gl.dispose();
    this.puppet.view.remove();
    this.puppet = null;
  }

  // 그림 위 한 점(u, v: 그림 한 변 = 1)이 지난 프레임에 캔버스(한 변 = manifest.size px)의 어디에 그려졌는가와 그 자리의 배율.
  // 꼭두각시면 그물망이 휜 자리, 2D 면 숨쉬기 확대·이동을 넣은 자리. 겹쳐 그리는 것(홀로그램)이 손바닥에 붙어 다니게 쓴다.
  pointOnCanvas(u, v) {
    const S = this.canvas.width;
    if (this.view?.mode === 'puppet' && this.puppet) {
      const p = this.puppet.rig.map(u, v);
      return { x: p.x, y: p.y, s: 1 };
    }
    const s = this.view?.s ?? 1, ty = this.view?.ty ?? 0;
    return { x: s * u * S + (1 - s) * S * 0.5, y: s * v * S + ty, s };
  }

  // 얼굴 칸이 대기 컷 픽셀 그대로인 포즈(build-assets.mjs faceFromBase — 손 올린 컷): 그 위에도 입·눈 패치를 얹어 말하는 입이 산다
  liveFace(pose) { return !!pose && !!this.m?.frames?.[pose]?.faceFromBase; }

  // 이 포즈 그림을 받아 두었는가(포즈 컷은 첫 화면 뒤에 받는다 — 아직이면 setPose 가 조용히 바탕으로 바꾼다)
  hasPose(name) { return !!this.imgs[name]; }

  // 포즈를 차례로 바꾼다: [{ pose, hold, fade }] — 앞 컷을 hold ms 보여 주고 다음 컷으로(마지막 컷은 hold 가 없으면 그대로 머문다).
  // 바깥에서 setPose 를 부르면 남은 순서는 버린다(페이드는 화면에 보이는 그대로 이어 가서 튀지 않는다).
  // owner: 포즈가 잠겨 있으면(lockPose) 잠근 쪽만 순서를 시작할 수 있다. → 시작했으면 true
  playPoses(steps, { owner = null } = {}) {
    const list = (Array.isArray(steps) ? steps : []).filter(Boolean);
    if (!list.length) return false;
    const [first, ...rest] = list;
    if (!this.setPose(first.pose ?? null, { hold: rest.length ? Math.max(1, first.hold || 0) : first.hold || 0, after: first.after ?? null, fade: first.fade, keepQueue: true, owner })) return false;
    this.poseQueue = rest.length ? rest : null;
    return true;
  }

  // 손을 올려 보여 주는 동안(tk-present.js) 포즈를 잠근다: 문장마다 오는 setPose(null)·상태 표시(생각·듣기)·차트 곁눈질이
  // 올린 손을 내리지 않게. 잠근 쪽(owner)을 넘긴 setPose·playPoses 만 듣고, unlockPose(owner) 로 푼다.
  lockPose(owner) { if (owner) this.poseLock = owner; }
  unlockPose(owner) { if (this.poseLock === owner) this.poseLock = null; }

  eyeSpots() { return this.m?.puppet?.eyes || TAKAKI_EYES; }

  // 눌린 자리에 몸으로 반응(꼭두각시 묶음만 — tk-puppet.js poke). x: 캔버스 0~1
  poke(zone, x) {
    if (!this.puppet || this.reducedMotion?.matches) return;
    this.puppet.rig.poke(zone, x < this.faceOnCanvas().x ? -1 : 1, performance.now());
  }

  patch(img, region, off, scaleX = 1, scaleY = 1) {
    const { cx, cy, rx, ry, feather } = region;
    const x = Math.floor(cx - rx), y = Math.floor(cy - ry);
    const w = Math.ceil(rx * 2), h = Math.ceil(ry * 2);
    const c = makeCanvas(w, h);
    const g = c.getContext('2d');
    // off: img(x+dx, y+dy) 가 대기 컷의 (x, y) 에 해당한다
    // 입의 기울기와 윗입술에 축을 둬 모양이 바뀔 때 입꼬리가 떨어져 보이지 않게 한다.
    g.drawImage(img, x + off.dx, y + off.dy, w, h, 0, 0, w, h);
    if (scaleX !== 1 || scaleY !== 1) {
      shapeLips(g, w, h, cx - x, cy - y - 9, scaleX, scaleY);
    }
    g.globalCompositeOperation = 'destination-in';
    g.save();
    g.translate(w / 2, h / 2);
    g.scale(rx, ry);
    const inner = Math.max(0, 1 - feather / Math.min(rx, ry));
    const grad = g.createRadialGradient(0, 0, inner, 0, 0, 1);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(0, 0, 1, 0, Math.PI * 2);
    g.fill();
    g.restore();
    return { c, x, y };
  }

  buildPatches() {
    const R = this.m.regions;
    // 대신 그릴 입모양(그 그림이 있을 때만) — 평소 입과 표정별 입모양(아래 articulation)에 같이 쓴다
    const alias = this.m.visemeAlias || VISEME_ALIAS[this.base] || {};
    const drawn = v => (Object.hasOwn(alias, v) && this.imgs['speaking_' + alias[v]] ? alias[v] : v);
    for (const [name, f] of Object.entries(this.m.frames)) {
      const img = this.imgs[name];
      if (!img) continue;
      if (f.role === 'viseme') this.patches.mouth[name.replace('speaking_', '')] = this.patch(img, R.mouth, f.mouth);
      if (f.role === 'eyes') {
        // 깜빡임은 눈꺼풀만 덮는다 — 표정 컷의 눈썹을 지우지 않게
        // 눈꺼풀 영역이 목록이면(눈마다 타원 하나, 라운지 추가 11-20) 패치도 목록으로
        const lids = name === 'blink' && R.lids ? R.lids : null;
        this.patches.eyes[name] = Array.isArray(lids) ? lids.map((r) => this.patch(img, r, f.eyes)) : this.patch(img, lids || R.eyes, f.eyes);
        if (name === 'blink' && R.startledLids) this.patches.startledBlink = R.startledLids.map(r => this.patch(img, r, f.eyes));
        if (name !== 'blink') this.patches.mouth['expr:' + name] = this.patch(img, R.mouth, f.mouth);
        this.exprAlpha[name] = 0;
      }
      if (f.speakingExpression) {
        // 놀람 컷의 눈 오프셋에는 눈썹을 들어 올린 거리도 포함된다. 얼굴 기준으로 맞춰 그 높이를 살린다.
        this.patches.eyes[name] = this.patch(img, R.reactionEyes, f.face);
        this.exprAlpha[name] = 0;
      }
      // 표정별 입모양 표: 타카키는 위의 REACTION_VISEMES(입술을 펴고 오므려 만든다), 다른 묶음은 manifest.reactionVisemes(컷을 그대로 쓴다)
      const visemes = this.m.reactionVisemes || (this.puppetArt ? {} : REACTION_VISEMES);
      if (R.reactionMouth && Object.hasOwn(visemes, name)) {
        this.patches.mouth['expr:' + name] = this.patch(img, R.reactionMouth, f.mouth);
        const shapes = {};
        for (const v of VISEMES) {
          const [source, sx, sy] = visemes[name][v] || ['speaking_' + drawn(v), 1, 1];
          shapes[v] = this.patch(this.imgs[source], R.reactionMouth, this.m.frames[source].mouth, sx, sy);
        }
        this.patches.articulation[name] = shapes;
      } else if (f.speakingExpression && R.reactionMouth) {
        // 입모양 표가 없는 묶음(아키): 말할 때는 평소 입모양, 말이 없을 때만 그 표정의 입(웃는 입 · 놀란 입)
        this.patches.mouth['expr:' + name] = this.patch(img, R.reactionMouth, f.mouth);
      }
    }
    for (const v of VISEMES) if (drawn(v) !== v && this.patches.mouth[drawn(v)]) this.patches.mouth[v] = this.patches.mouth[drawn(v)];
    if (this.pendingExpression) {
      const { name, question } = this.pendingExpression;
      this.pendingExpression = null;
      this.setExpression(name, { question });
    }
  }

  get poses() { return this.m ? Object.keys(this.m.frames).filter(n => this.m.frames[n].role === 'pose') : []; }
  get expressions() { return Object.keys(this.exprAlpha).filter(n => n !== 'blink'); }

  listenToUser(active) {
    if (!this.motion) return;
    this.motion.attending = Boolean(active) && !this.motion.confirming && !this.reducedMotion?.matches;
    if (this.reducedMotion?.matches) {
      this.motion.lean = 0;
      this.motion.leanSpeed = 0;
    }
  }

  // 터치 부위를 재는 얼굴 잣대(캔버스 0~1, public/js/tk-touch.js): 원화의 눈·입 높이. 고개 돌림·숨쉬기의 몇 px 는 보지 않는다
  faceOnCanvas() {
    return this.m?.puppet?.marks || { x: 0.49, eyeY: 0.335, mouthY: 0.455 };
  }

  lookAt(x, y) {
    if (!this.motion) return;
    const blocked = this.reducedMotion?.matches || this.motion.chart || this.motion.confirming || !rigPose(this.pose);
    this.motion.gaze.point(blocked ? null : x, y, performance.now());
  }

  glance(x, y, now) {
    if (!this.motion || !this.imgs.idle || this.reducedMotion?.matches || this.motion.confirming || this.poseLock) return false;
    this.setPose(null);
    this.gazePatches = this.eyeSpots().map((e) => gazeEye(this.imgs.idle, ...e).aim(x, y));
    const returnTake = this.headTurn?.aim(x, y, this.imgs.idle, this.gazePatches);
    this.motion.glance(x, y, now, returnTake);
    return true;
  }

  // 포즈 바꾸기. hold 가 있으면 그 시간 뒤 after(기본: 바탕)로 돌아간다. fade: 이번 바꿈의 페이드 길이(ms, 기본 220)
  // 포즈가 잠겨 있으면(lockPose) 잠근 쪽(owner)이 아닌 부름은 무시한다. → 받아들였으면 true
  setPose(name, { hold = 0, after = null, fade, keepQueue = false, owner = null } = {}) {
    if (this.poseLock && owner !== this.poseLock) return false;
    if (!keepQueue) this.poseQueue = null;
    const useRig = (this.torsoRig || this.puppet) && !this.reducedMotion?.matches;
    if (name && !this.imgs[name] && !(useRig && rigPose(name))) name = null;
    this.poseUntil = hold ? performance.now() + hold : 0;
    this.poseAfter = after;
    if (name === this.pose) return true;
    // 정면으로 귀를 기울였다 말할 때는 같은 리그가 계속 움직인다. 이 둘을 겹치면 눈꺼풀이 이중으로 보인다.
    const sameRig = useRig && rigPose(name) && rigPose(this.pose);
    if (!sameRig) this.startFade(fade);
    this.pose = name;
    return true;
  }

  setExpression(name, { question = false } = {}) {
    if (!Object.hasOwn(this.exprAlpha, 'blink')) this.pendingExpression = { name, question };
    const next = name && Object.hasOwn(this.exprAlpha, name) && name !== 'blink' ? name : 'idle';
    if (this.expr !== next) {
      this.expr = next;
      this.exprAge = 0;
      if (next === 'laughing') this.reopenEyes = 0;
    }
    if (this.motion) this.motion.question = question;
  }

  // 지금 화면에 보이는 그대로를 스냅샷으로 굳힌다. 페이드 도중이면 섞인 상태까지 굳혀서
  // 이어지는 페이드가 튀지 않게 한다.
  startFade(ms = FADE_MS) {
    if (!this.snap) return;
    const now = performance.now();
    const g = this.snap2.getContext('2d');
    g.globalAlpha = 1;
    g.clearRect(0, 0, this.snap2.width, this.snap2.height);
    this.drawScene(g, now, true);
    if (this.fade) {
      g.globalAlpha = this.fadeAlpha(now);
      g.drawImage(this.snap, 0, 0);
      g.globalAlpha = 1;
    }
    [this.snap, this.snap2] = [this.snap2, this.snap];
    this.fade = { t0: now, ms: Number.isFinite(ms) && ms > 0 ? ms : FADE_MS };
  }

  fadeAlpha(now) {
    const p = Math.min(1, (now - this.fade.t0) / (this.fade.ms || FADE_MS));
    return 1 - p * p * (3 - 2 * p);
  }

  fadeDone(now) { return now - this.fade.t0 >= (this.fade.ms || FADE_MS); }

  start() {
    if (this.running) return;
    this.running = true;
    const tick = () => {
      if (!this.running) return;
      this.frame(performance.now());
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  stop() { this.running = false; }

  blinkAlpha(now) {
    const b = this.blink;
    if (!b.t0 && now >= b.next) b.t0 = now;
    if (!b.t0) return 0;
    const t = now - b.t0;
    if (t > 170) {
      b.t0 = 0;
      // 가끔 두 번 연달아
      b.next = now + (Math.random() < 0.15 ? 180 : 2200 + Math.random() * 3800);
      return 0;
    }
    if (t < 50) return t / 50;
    if (t < 100) return 1;
    return 1 - (t - 100) / 70;
  }

  update(now, dt) {
    this.exprAge += dt;
    if (this.poseUntil && now > this.poseUntil) {
      const next = this.poseAfter;
      this.poseUntil = 0;
      this.poseAfter = null;
      const step = this.poseQueue?.shift();
      if (!this.poseQueue?.length) this.poseQueue = null;
      // 시간이 다 된 다음 컷은 잠근 쪽이 걸어 둔 것이다(잠긴 뒤에는 다른 쪽이 hold 를 걸 수 없다)
      if (step) {
        const more = !!this.poseQueue;
        this.setPose(step.pose ?? null, { hold: more ? Math.max(1, step.hold || 0) : step.hold || 0, after: step.after ?? null, fade: step.fade, keepQueue: true, owner: this.poseLock });
      } else this.setPose(next, { owner: this.poseLock });
    }
    // 입모양: 소리 크기를 알면 소리로 여닫고 벌림(패치 투명도)도 소리로, 모양만 정렬. 게이트가 닫히면 null → 바탕 입(말하는 중엔 다문 입)
    const mouth = this.mouth() || null;
    const voice = this.voice ? this.voice(AMP_LEAD) : null;
    const target = this.lips.step(mouth, voice, dt / 1000);
    if (this.motion && !this.reducedMotion?.matches) {
      if (this.motion.chart) this.headTurn?.selectTakes(this.motion.chart, now);
      this.motion.step(now, dt, voice?.amp || 0, this.pose);
    }
    // 입이 움직이면 곧바로 1, 멈추면 천천히(300ms) 내려간다
    const speaking = Boolean(target) || (this.isPlaying && this.isPlaying());
    this.speakEnv += ((speaking ? 1 : 0) - this.speakEnv) * (1 - Math.exp(-dt / (speaking ? 30 : 300)));
    const km = 1 - Math.exp(-dt / MOUTH_TAU);
    const want = visemeWeights(target, { mix: false });
    for (const v of VISEMES) this.mouthAlpha[v] += (want[v] - this.mouthAlpha[v]) * km;
    const ke = 1 - Math.exp(-dt / EXPR_TAU);
    if (this.motion) {
      // 웃음 첫 박자에는 눈을 접고, 길게 말할 때는 미소를 지으며 다시 눈을 맞춘다.
      if (this.expr === 'laughing') this.reopenEyes = ease((this.exprAge - 820) / 160);
      const age = this.exprAge;
      let lift = 0;
      if (!this.motion.confirming && !this.reducedMotion?.matches) {
        if (this.expr === 'surprised') lift = -0.009 * ease(age / 100) * (1 - ease((age - 150) / 450));
        else if (this.expr === 'laughing') lift = 0.006 * Math.sin(Math.min(1, age / 440) * Math.PI * 2);
      }
      this.reactionLift += (lift - this.reactionLift) * ke;
    }
    for (const e of Object.keys(this.exprAlpha)) {
      if (e === 'blink') continue;
      const want = e === this.expr ? 1 : 0;
      this.exprAlpha[e] += (want - this.exprAlpha[e]) * ke;
    }
  }

  drawPatch(g, p, alpha) {
    if (!p || alpha < 0.002) return;
    if (Array.isArray(p)) {
      for (const q of p) this.drawPatch(g, q, alpha);
      return;
    }
    g.globalAlpha = Math.min(1, alpha);
    g.drawImage(p.c, p.x, p.y);
    g.globalAlpha = 1;
  }

  // 패치 여러 장을 차례로 source-over 로 얹을 때, 최종 결과가 정확히
  //   바탕·(1-Σw) + Σ wₖ·패치ₖ
  // 가 되도록 각 장의 투명도를 누적 비율로 바꿔 그린다(키 순서와 무관, 전환 중 바탕이 비치지 않음).
  drawBlend(g, items) {
    const total = items.reduce((a, [, w]) => a + w, 0);
    const scale = total > 1 ? 1 / total : 1;
    let acc = Math.max(0, 1 - total * scale);
    for (const [p, w0] of items) {
      const w = w0 * scale;
      if (!p || w < 0.002) continue;
      acc += w;
      this.drawPatch(g, p, w / acc);
    }
  }

  eyeDirection(name, x, y) {
    let patches = this.gazeEyes.get(name);
    if (!patches) {
      const f = this.m.frames[name], offset = f.speakingExpression ? f.face : f.eyes;
      patches = this.eyeSpots().map((e) => gazeEye(this.imgs[name], ...e, offset.dx, offset.dy));
      this.gazeEyes.set(name, patches);
    }
    for (const p of patches) p.aim(x, y);
    return patches;
  }

  drawConversationEyes(g, eyes) {
    // 원화에서 약 0.5px 움직였을 때만 다시 그린다. 중간 방향에서도 홍채와 하이라이트는 하나다.
    const gaze = this.motion.gaze;
    const x = Math.round(gaze.x * 16) / 16, y = Math.round(gaze.y * 10) / 10;
    if (!x && !y) return;
    const items = [];
    // 웃음으로 눈을 접었을 때는 패치를 그대로 둔다. 감았다 다시 뜬 미소는 그 원화의 홍채를 움직인다.
    const weights = eyes.filter(([name, alpha]) => name !== 'blink' && alpha > 0.002);
    const neutral = Math.max(0, 1 - weights.reduce((sum, [, alpha]) => sum + alpha, 0));
    weights.push(['idle', neutral]);
    for (const [name, alpha] of weights) {
      if (name !== 'laughing' && alpha > 0.002) items.push([this.eyeDirection(name, x, y), alpha]);
    }
    this.drawBlend(g, items);
  }

  drawFace(g, now, still) {
    const exprs = Object.entries(this.exprAlpha).filter(([e]) => e !== 'blink');
    // 눈: 표정 → 깜빡임(눈꺼풀만)
    const gaze = this.reducedMotion?.matches ? 0 : this.motion?.eyes || 0;
    const laugh = this.exprAlpha.laughing || 0;
    const reopened = laugh * this.reopenEyes;
    const eyes = exprs.map(([e, a]) => {
      if (e === 'laughing') a -= reopened;
      if (e === 'happy') a += reopened;
      return [e, a];
    });
    this.drawBlend(g, eyes.map(([e, a]) => [this.patches.eyes[e], a * (1 - gaze)]));
    if ((this.torsoRig || this.puppet) && !this.motion.chart && !this.motion.confirming && !this.reducedMotion?.matches) {
      this.drawConversationEyes(g, eyes);
    }
    this.drawPatch(g, this.gazePatches, gaze);
    if (!still) {
      const wide = this.exprAlpha.surprised || 0;
      const startled = this.expr === 'surprised' ? (1 - ease((this.exprAge - 350) / 180)) * wide : 0;
      const blink = this.blinkAlpha(now) * (1 - (laugh - reopened)) * (1 - startled);
      this.drawPatch(g, this.patches.eyes.blink, blink * (1 - wide));
      this.drawPatch(g, this.patches.startledBlink, blink * wide);
    }
    this.drawMouth(g, exprs);
  }

  drawMouth(g, exprs = Object.entries(this.exprAlpha).filter(([e]) => e !== 'blink')) {
    // 각 표정의 여섯 입모양이 같은 음소·음량을 따라간다. 자음과 단어 사이에는 이를 다문다.
    const talk = Math.min(1, this.speakEnv);
    const opening = VISEMES.reduce((sum, v) => sum + this.mouthAlpha[v], 0);
    const mouth = [];
    let regular = 1;
    for (const [e, a] of exprs) {
      if (a < 0.002) continue;
      const shapes = this.patches.articulation[e];
      if (!shapes) {
        mouth.push([this.patches.mouth['expr:' + e], a * (1 - talk)]);
        continue;
      }
      regular -= a;
      const speech = Math.max(talk, opening);
      mouth.push([this.patches.mouth['expr:' + e], a * (1 - speech)], [shapes.m, a * (speech - opening)]);
      for (const v of VISEMES) mouth.push([shapes[v], a * this.mouthAlpha[v]]);
    }
    for (const v of VISEMES) mouth.push([this.patches.mouth[v], Math.max(0, regular) * this.mouthAlpha[v]]);
    this.drawBlend(g, mouth);
  }

  drawScene(g, now, still = false) {
    const img = this.imgs[this.pose] || this.imgs[this.m.base];
    if (!this.motion || this.reducedMotion?.matches) {
      g.drawImage(img, 0, 0);
      if (!this.pose || this.liveFace(this.pose)) this.drawFace(g, now, still);
      return;
    }
    if (this.puppet) {
      // 쉬는 자세 그림만 그린다(휘는 건 frame 이 한다). 듣기·생각은 그림을 바꾸지 않고 고개·시선으로 한다(타카키의 몸통 조각과 같은 규칙)
      // 얼굴이 대기 컷 그대로인 포즈(손 올린 컷)는 그 그림 위에 말하는 입·깜빡임을 얹는다
      const rest = rigPose(this.pose);
      g.drawImage(rest ? this.imgs[this.m.base] : img, 0, 0);
      if (rest || this.liveFace(this.pose)) this.drawFace(g, now, still);
      return;
    }
    const S = this.m.size;
    g.save();
    const { chart, turn } = this.motion;
    const rig = rigPose(this.pose) && this.torsoRig;
    if (rig) {
      rig.drawBody(g, this.motion);
      rig.placeHead(g, this.motion, this.reactionLift);
      this.drawFace(g, now, still);
      rig.drawLocks(g, this.motion);
    } else {
      g.drawImage(img, 0, 0);
      // 등 돌리기·인사 등 별도 원화는 해당 포즈에서 자른 레이어를 사용한다.
      if (this.layers?.img !== img) {
        this.layers = {
          img,
          head: portraitLayer(img, 0, 0.64, 0.50, 0.24, 0.35, 0.38, this.layers?.head),
          shoulders: portraitLayer(img, 0.44, 1, 0.50, 0.77, 0.52, 0.31, this.layers?.shoulders),
        };
      }
      const { shoulders, head } = this.layers;
      const lean = this.motion.lean, rise = (this.motion.shoulder - lean * 0.004) * S;
      g.save();
      g.translate(S * 0.5, S * 0.88 + rise);
      g.scale(1 + lean * 0.043, 1 + lean * 0.028);
      g.drawImage(shoulders.canvas, -S * 0.5, shoulders.y - S * 0.88);
      g.restore();
      const neckX = 0.50 * S, neckY = 0.59 * S;
      g.translate(neckX + (chart?.x || 0) * turn * S * 0.004, neckY + rise * 0.55 + (this.motion.drop + this.reactionLift + lean * 0.006) * S);
      g.rotate(this.motion.angle);
      g.scale(1 + lean * 0.077, 1 + lean * 0.068);
      g.translate(-neckX, -neckY);
      g.drawImage(head.canvas, 0, head.y);
      if (!this.pose) this.drawFace(g, now, still);
    }
    if (chart && (turn > 0.003 || (chart.playReturn && now < chart.end))) {
      if (!this.pose && this.headTurn?.forward && (this.headTurn.useTake || this.headTurn.profile)) {
        this.headTurn.draw(g, turn, this.speakEnv > 0.025, ctx => this.drawMouth(ctx), now, chart);
      }
      monitorLight(g, S, 0.50 + 0.088 * chart.x, 0.416 + 0.046 * chart.y, 0.071, 0.076, 0.20 * turn);
      monitorLight(g, S, 0.50 + 0.223 * chart.x, 0.458 + 0.078 * chart.y, 0.040, 0.116, 0.16 * turn);
    }
    g.restore();
  }

  frame(now) {
    const dt = Math.min(100, now - this.last);
    this.last = now;
    this.update(now, dt);
    const g = this.ctx;
    const S = this.canvas.width;
    // 도중에 동작 줄이기를 켜면 아래의 2D 그림으로 넘어간다 — 겹친 캔버스를 숨기지 않으면 마지막 장면이 굳은 채 덮고 있다(검수 11-26)
    if (this.puppet && this.reducedMotion?.matches) this.puppet.view.style.visibility = 'hidden';
    if (this.puppet && !this.reducedMotion?.matches) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
      this.drawScene(g, now);
      if (this.fade) {
        if (this.fadeDone(now)) this.fade = null;
        else {
          g.globalAlpha = this.fadeAlpha(now);
          g.drawImage(this.snap, 0, 0);
          g.globalAlpha = 1;
        }
      }
      const { rig, gl, view } = this.puppet;
      const moved = rig.pose(this.motion, { now, dt, lift: this.reactionLift, pose: this.pose, expr: this.expr, exprAge: this.exprAge });
      // 그리기에 실패하면(컨텍스트를 잃음) 겹친 캔버스를 숨겨 아래의 2D 그림이 보이게 한다
      const shown = gl.render(this.canvas, moved);
      view.style.visibility = shown ? 'visible' : 'hidden';
      this.view = shown ? { mode: 'puppet', s: 1, ty: 0 } : { mode: '2d', s: 1, ty: 0 };
      this.drawOverlays(now);
      return;
    }
    // 숨쉬기: 아래쪽 가운데를 축으로 아주 조금 커졌다 작아졌다
    const ph = (now / 4300) * Math.PI * 2;
    // 타카키는 인물 레이어가 숨을 쉰다. 배경 구도는 듣기 영상의 첫 프레임과 일치하게 고정한다.
    const s = this.motion ? 1.012 : 1.012 + 0.0045 * Math.sin(ph);
    const dy = this.motion ? 0 : 2.4 * Math.sin(ph + 0.8);
    // 위아래 가장자리가 항상 덮이도록 세로 이동을 [(1-s)·S, 0] 안에 묶는다
    const ty = Math.min(0, Math.max((1 - s) * S, (1 - s) * S * 0.92 + dy));
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.clearRect(0, 0, S, S);
    g.setTransform(s, 0, 0, s, (1 - s) * S * 0.5, ty);
    this.drawScene(g, now);
    if (this.fade) {
      if (this.fadeDone(now)) this.fade = null;
      else {
        g.globalAlpha = this.fadeAlpha(now);
        g.drawImage(this.snap, 0, 0);
        g.globalAlpha = 1;
      }
    }
    this.view = { mode: '2d', s, ty };
    this.drawOverlays(now);
  }

  // 같은 프레임 안에서 겹친 그림(홀로그램)을 그린다 — 따로 requestAnimationFrame 을 돌리면 한 프레임 늦게 따라온다
  drawOverlays(now) {
    for (const o of this.overlays) {
      try { o.frame(now, this); } catch (e) { console.warn(e); this.overlays.delete(o); o.dispose?.(); }
    }
  }
}
