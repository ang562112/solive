// 한 장 그림 꼭두각시(2026-11-26, 아키). Solive 복사본(td-wt-aki/public/js/tk-puppet.js) — 2026-12-07 Task M: 웃음(happy) 갸웃을
// 표정 몸짓 0번(원래 몸짓)일 때만 한다(1·2번은 tk-avatar.js EXPR_VARIANTS 가 정한 다른 몸짓). 목록은 docs/REUSE.md.
// 2026-12-08 Task M2: 그물망 자체의 쉬는 기울기(idleA)를 절반으로(PortraitMotion 의 쉬는 흔들림과 겹쳐서).
// 쉬는 자세로 그린 초상화(대기 컷 + 입·눈 패치, 2D 캔버스)를 그물망으로 휘어 머리·몸·머리카락이 따로 움직이게 한다.
// 타카키는 머리·몸통·옆머리를 잘라 둔 조각 그림(tk-torso.js)으로 같은 일을 한다. 아키는 긴 머리가 어깨까지 이어져 조각으로
// 자르기 어려워서, 꼭짓점마다 "머리를 얼마나 따라가는가" 같은 무게를 두고 한 장을 부드럽게 휜다(Live2D 의 변형기와 같은 생각).
// 움직임 값은 타카키와 같은 PortraitMotion(tk-avatar.js)이 낸다: 말 강세의 끄덕임 · 들을 때 기울이기 · 시선 · 숨.
//
//   PuppetRig  무게 계산과 꼭짓점 옮기기(순수 계산 — 화면 없이 시험한다)
//   PuppetView WebGL 로 그리기(2D 캔버스를 텍스처로)
//
// 좌표: 그림 한 변을 1 로 본 (u, v), 오른쪽·아래가 양수. 설정(manifest.puppet)은 character/build-assets.mjs 가 쓴다.

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// a → b 로 가며 0 → 1 (a > b 여도 된다: 그러면 내려가는 쪽)
const smooth = (a, b, x) => {
  if (a === b) return x < a ? 0 : 1; // 설정에 같은 값이 둘 들어와도 NaN 이 되지 않게(계단)
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const ease = (t) => smooth(0, 1, t);

export const PUPPET_DEFAULTS = Object.freeze({
  grid: 40,
  margin: 0.07, // 그물망을 그림 밖으로 이만큼 넓힌다 — 머리가 내려오거나 기울 때 위쪽 가장자리가 비지 않게(밖은 가장자리 픽셀로 채워진다)
  neck: [0.522, 0.625], // 고개가 도는 축(목 아래)
  waist: [0.5, 0.93], // 몸이 기우는 축
  chin: 0.575, // 여기 위는 머리를 그대로 따라간다
  shoulder: 0.7, // 여기 아래는 몸만 따라간다(사이는 목처럼 휜다)
  face: [0.513, 0.435, 0.12, 0.15], // 얼굴 안쪽(눈·코·입)이 고개 방향으로 더 가는 범위: 가운데 u, v · 반지름 u, v
  hairLeft: [0.34, 0.14], // u 가 앞 값에서 뒤 값으로 가며 무게 0 → 1
  hairRight: [0.68, 0.88],
  hairTop: 0.42, // 옆머리가 흔들리기 시작하는 높이
  hairFull: 0.78,
  ahoge: [0.62, 0.105, 0.14], // 가운데 u · 뿌리 v · 반폭 u
  ribbon: [0.765, 0.26, 0.06, 0.13],
  // 타카키 값에 곱하는 크기. 버튜버처럼 조금 더 크게 움직인다
  gain: { head: 1.35, breath: 1.35, yaw: 15, pitch: 9 },
});

// 늦게 따라오는 끝(머리카락·더듬이·리본): 감쇠 스프링
class Lag {
  constructor(hz, zeta) {
    const w = 2 * Math.PI * hz;
    this.k = w * w;
    this.c = 2 * zeta * w;
    this.p = 0;
    this.v = 0;
  }

  step(target, seconds) {
    let left = clamp(seconds, 0, 0.1);
    while (left > 1e-6) {
      const h = Math.min(left, 1 / 120);
      this.v += (-this.k * (this.p - target) - this.c * this.v) * h;
      this.p += this.v * h;
      left -= h;
    }
    return this.p;
  }
}

export class PuppetRig {
  // config.arm(선택): 손을 올린 포즈에서 팔이 차지하는 상자 [u0, v0, u1, v1] — manifest.present.hand.
  // 손을 올린 동안(포즈 이름이 present 로 시작) 이 안은 고개·오른쪽 머리카락을 따라가지 않고 몸만 따라간다(손이 머리카락처럼 출렁이지 않게).
  constructor(config = {}, size = 1024) {
    const c = { ...PUPPET_DEFAULTS, ...config, gain: { ...PUPPET_DEFAULTS.gain, ...(config.gain || {}) } };
    this.c = c;
    this.size = size;
    const n = (this.n = clamp(Math.round(c.grid) || 40, 8, 64));
    const count = (this.count = (n + 1) * (n + 1));
    this.rest = new Float32Array(count * 2); // 쉬는 자리(px)
    this.out = new Float32Array(count * 2); // 옮긴 자리(px)
    this.w = {
      head: new Float32Array(count), pin: new Float32Array(count), face: new Float32Array(count),
      hairL: new Float32Array(count), hairR: new Float32Array(count), ahoge: new Float32Array(count), ribbon: new Float32Array(count),
      arm: null,
    };
    const arm = Array.isArray(c.arm) && c.arm.length === 4 && c.arm.every(Number.isFinite) ? c.arm : null;
    if (arm) this.w.arm = new Float32Array(count);
    this.armK = 0; // 0 = 평소 · 1 = 팔이 몸만 따라감(손을 올린 동안). 포즈가 바뀌면 부드럽게 넘어간다
    const m = clamp(Number(c.margin) || 0, 0, 0.2);
    for (let j = 0, i = 0; j <= n; j++) {
      for (let k = 0; k <= n; k++, i++) {
        // 그림 밖 꼭짓점의 무게는 가장 가까운 가장자리 것을 쓴다(가장자리와 같이 움직인다)
        this.rest[i * 2] = (-m + (k / n) * (1 + 2 * m)) * size;
        this.rest[i * 2 + 1] = (-m + (j / n) * (1 + 2 * m)) * size;
        const u = clamp(this.rest[i * 2] / size, 0, 1), v = clamp(this.rest[i * 2 + 1] / size, 0, 1);
        // 양옆 끝은 붙박는다(끝 줄이 안으로 끌려 들어오면 가장자리 픽셀이 늘어져 보인다). 위쪽은 어두운 배경이라 그대로 둔다
        const edge = smooth(0, 0.08, u) * smooth(1, 0.92, u);
        this.w.head[i] = (1 - smooth(c.chin, c.shoulder, v)) * edge;
        this.w.pin[i] = smooth(1, 0.86, v) * edge; // 맨 아래 줄도 붙박는다
        this.w.face[i] = Math.exp(-(((u - c.face[0]) / c.face[2]) ** 2) - ((v - c.face[1]) / c.face[3]) ** 2);
        const hang = smooth(c.hairTop, c.hairFull, v) * smooth(1, 0.94, v) * edge;
        this.w.hairL[i] = smooth(c.hairLeft[0], c.hairLeft[1], u) * hang;
        this.w.hairR[i] = smooth(c.hairRight[0], c.hairRight[1], u) * hang;
        this.w.ahoge[i] = smooth(c.ahoge[1], c.ahoge[1] - 0.075, v) * Math.exp(-(((u - c.ahoge[0]) / c.ahoge[2]) ** 2));
        this.w.ribbon[i] = Math.exp(-(((u - c.ribbon[0]) / c.ribbon[2]) ** 2) - ((v - c.ribbon[1]) / c.ribbon[3]) ** 2);
        if (arm) {
          // 상자 둘레 0.04 만큼 부드럽게(그물 칸 하나 반쯤). 그림 끝에 닿은 변은 끝까지 1
          const f = 0.04;
          const inU = smooth(arm[0] - f, arm[0] + f, u) * (arm[2] >= 0.995 ? 1 : smooth(arm[2] + f, arm[2] - f, u));
          const inV = smooth(arm[1] - f, arm[1] + f, v) * (arm[3] >= 0.995 ? 1 : smooth(arm[3] + f, arm[3] - f, v));
          this.w.arm[i] = inU * inV;
        }
      }
    }
    this.out.set(this.rest);
    this.lag = { hairL: new Lag(1.45, 0.34), hairR: new Lag(1.7, 0.38), ahoge: new Lag(3.1, 0.24), ahogeY: new Lag(3.6, 0.3), ribbon: new Lag(2.2, 0.3) };
    this.poseName = null;
    this.poseAt = -Infinity;
    this.touch = null;
    this.eased = { x: 0, y: 0, tilt: 0, shake: 0, hair: 0 }; // 화면에 쓰는 덧몸짓(목표 값을 부드럽게 따라간다)
    this.state = null;
  }

  // 눌린 자리에 몸으로 반응한다(tk-stage.js 터치): 머리 = 쓰다듬는 손에 살짝 눌렸다 올라옴, 볼 = 찔린 반대쪽으로 고개가 밀림,
  // 머리카락 = 그쪽 머리가 출렁, 몸 = 움찔. side: 누른 쪽(-1 왼쪽 · 1 오른쪽)
  poke(zone, side, now) {
    this.touch = { zone, side: side < 0 ? -1 : 1, at: now };
  }

  // 포즈·표정에 따른 덧몸짓(ms 단위 나이). 그림을 통째로 바꾸는 포즈에도 고개가 같이 움직여야 붙어 보인다.
  // variant: 표정 몸짓 번호(tk-avatar.js EXPR_VARIANTS) — 0 = 원래 몸짓
  gesture(pose, expr, exprAge, now, variant = 0) {
    if (pose !== this.poseName) {
      this.poseName = pose;
      this.poseAt = now;
    }
    const age = now - this.poseAt;
    const g = { x: 0, y: 0, tilt: 0, shake: 0 };
    const nod = (t0, ms, px) => px * Math.sin(Math.PI * clamp((age - t0) / ms, 0, 1)) ** 2;
    if (pose === 'agree' || pose === 'understood') g.y += nod(60, 380, 9) + nod(470, 320, 5);
    else if (pose === 'hello') {
      g.tilt += 0.024 * ease(age / 260);
      g.y -= nod(0, 420, 4);
    } else if (pose === 'disagree') g.x += 4.5 * Math.sin((age / 250) * 2 * Math.PI) * (1 - ease((age - 150) / 650));
    else if (pose === 'apology') {
      g.y += 6 * ease(age / 320);
      g.tilt -= 0.012 * ease(age / 320);
    } else if (pose === 'question') g.tilt += 0.026 * ease(age / 280);
    else if (pose === 'explaining') g.tilt -= 0.012 * ease(age / 300);
    // 손바닥 위 홀로그램을 보여 줄 때: 고개를 손 쪽(그림 오른쪽)으로 살짝 — "이거 보세요"
    else if (pose === 'present') g.tilt += 0.011 * ease(age / 360);
    if (expr === 'laughing') {
      // 웃음: 어깨가 잘게 들썩이다 가라앉는다
      const fade = 1 - ease((exprAge - 320) / 760);
      g.shake = 2.6 * Math.sin((exprAge / 185) * 2 * Math.PI) * fade;
      g.y += 2.2 * fade;
    } else if (expr === 'happy' && !variant) g.tilt += 0.012 * Math.sin(Math.PI * clamp(exprAge / 900, 0, 1));
    const touch = this.touch;
    if (touch) {
      const a = now - touch.at;
      if (a > 1100 || a < 0) this.touch = null;
      else {
        const ring = Math.exp(-a / 260); // 금방 가라앉는 되튐
        if (touch.zone === 'head') g.y += 5.5 * Math.sin(Math.PI * clamp(a / 300, 0, 1)) + 2 * Math.sin((a / 210) * 2 * Math.PI) * ring;
        else if (touch.zone === 'cheek') {
          g.tilt += -touch.side * 0.03 * Math.cos((a / 420) * 2 * Math.PI) * ring;
          g.x += -touch.side * 4 * ring;
        } else if (touch.zone === 'hair' || touch.zone === 'ear' || touch.zone === 'deco') g.hair = touch.side * 9 * Math.cos((a / 330) * 2 * Math.PI) * ring;
        else g.shake += 2.4 * Math.sin((a / 150) * 2 * Math.PI) * ring;
      }
    }
    return g;
  }

  // motion: PortraitMotion · extra: { now, dt(ms), lift, pose, expr, exprAge, variant }. this.out 을 채우고 돌려준다.
  pose(motion, extra = {}) {
    const S = this.size, c = this.c, G = c.gain;
    const now = Number(extra.now) || 0;
    const seconds = clamp((Number(extra.dt) || 0) / 1000, 0, 0.1);
    const gaze = motion.gaze || { headX: 0, headY: 0, bodyX: 0 };
    const lean = motion.lean || 0, turn = motion.turn || 0, breath = motion.breath || 0;
    const chartX = motion.chart?.x || 0, chartY = motion.chart?.y || 0;
    // 덧몸짓은 목표 값으로 바로 뛰지 않는다: 포즈가 풀리는 순간·볼을 누른 순간에 머리가 한 프레임에 10px 넘게 튀었다(검수 11-26).
    // 70ms 로 따라가면 끄덕임(380ms)·웃음 들썩임(185ms 주기)은 살고 뚝 끊기는 것만 사라진다
    const goal = this.gesture(extra.pose || null, extra.expr || 'idle', Number(extra.exprAge) || 0, now, Number(extra.variant) || 0);
    const ge = this.eased;
    const follow = seconds > 0 ? 1 - Math.exp(-seconds / 0.07) : 0;
    for (const key of Object.keys(ge)) ge[key] += ((goal[key] || 0) - ge[key]) * follow;
    const t = now / 1000;
    // 가만히 있을 때도 아주 천천히 흔들린다. 기울기는 절반(2026-12-08 M2): PortraitMotion 에 타카키의 쉬는 고개 흔들림(Task M)이
    // 들어와 두 흔들림이 겹쳤다 — 둘 다 7~13초 주기라 합치면 고개가 늘 ±0.9° 남짓 떠다녔다
    const idleA = 0.0026 * Math.sin(t * 0.83) + 0.0017 * Math.sin(t * 0.47 + 1.3);
    const idleX = 2.2 * Math.sin(t * 0.61 + 0.4);
    const idleY = 1.1 * Math.sin(t * 0.39 + 2);

    const angle = ((motion.angle || 0) + gaze.headX * 0.032 - gaze.bodyX * 0.018) * G.head + idleA + ge.tilt;
    const headX = (lean * 2.6 + chartX * turn * 4 + gaze.bodyX * 10 + gaze.headX * 9) * G.head + idleX + ge.x;
    const rise = S * (motion.shoulder || 0) * G.breath + ge.shake; // 어깨 오르내림(숨 · 웃음)
    // 들을 때 다가오는 크기는 타카키(5%)보다 작게: 아키는 더듬이가 그림 맨 위까지 닿아 있어 크게 키우면 잘린다
    const headY = rise * 0.73 + S * ((motion.drop || 0) * 1.15 + (Number(extra.lift) || 0) + lean * 0.007) + gaze.headY * 7 * G.head + idleY + ge.y;
    const sx = 1 + lean * 0.032 - Math.abs(gaze.headX) * 0.021;
    const sy = 1 + lean * 0.03 - gaze.headY * 0.016;
    const shear = -gaze.headX * 0.033;
    const yaw = gaze.headX * G.yaw + chartX * turn * G.yaw * 1.5 + idleX * 0.5 + ge.x * 0.4;
    const pitch = gaze.headY * G.pitch + chartY * turn * G.pitch + S * (motion.drop || 0) * 0.45 + ge.y * 0.25;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const nx = c.neck[0] * S, ny = c.neck[1] * S, wx = c.waist[0] * S, wy = c.waist[1] * S;
    const ba = 1 + lean * 0.035 + breath * 0.003;
    const bb = motion.shoulderRoll || 0;
    const bc = -gaze.bodyX * 0.019 * G.head;
    const bd = 1 + lean * 0.022 + breath * 0.005 * G.breath;
    const bx = lean * 2.2 + gaze.bodyX * 6 * G.head;
    const by = rise - lean * 3.4;

    // 늦게 따라오는 끝: 머리가 옮겨 간 만큼을 뒤쫓다가 지나쳤다 돌아온다
    const top = headX + angle * S * 0.58; // 정수리 쪽은 기울기만큼 더 간다
    const low = headX * 0.8 + angle * S * 0.22 + bx;
    const L = this.lag;
    const tug = ge.hair; // 머리카락을 건드린 쪽이 출렁인다
    const swayL = clamp(L.hairL.step(low, seconds) - low, -11, 11) + 1.8 * Math.sin(t * 0.9 + 0.3) + (tug < 0 ? tug : tug * 0.25);
    const swayR = clamp(L.hairR.step(low, seconds) - low, -11, 11) + 1.8 * Math.sin(t * 0.78 + 1.9) + (tug > 0 ? tug : tug * 0.25);
    const swayA = clamp((L.ahoge.step(top, seconds) - top) * 1.3, -14, 14) + 1.4 * Math.sin(t * 1.3);
    const bounceA = clamp((L.ahogeY.step(headY, seconds) - headY) * 0.8, -6, 6);
    const ribbonDrive = headX + angle * S * 0.4;
    const swayRb = clamp((L.ribbon.step(ribbonDrive, seconds) - ribbonDrive) * 0.8, -7, 7);

    // 손을 올린 동안 팔 상자는 몸만 따라간다(0.15초에 걸쳐 넘어감 — 페이드와 같이). 손을 내리는 중간 컷까지 present* 라서 다 내린 뒤에 풀린다
    const w = this.w;
    const armGoal = w.arm && typeof extra.pose === 'string' && extra.pose.startsWith('present') ? 1 : 0;
    this.armK += (armGoal - this.armK) * (seconds > 0 ? 1 - Math.exp(-seconds / 0.15) : 0);
    if (Math.abs(armGoal - this.armK) < 1e-3) this.armK = armGoal;
    const armK = w.arm ? this.armK : 0;

    const rest = this.rest, out = this.out;
    for (let i = 0; i < this.count; i++) {
      const x = rest[i * 2], y = rest[i * 2 + 1];
      // 몸
      const rx = x - wx, ry = y - wy;
      const pin = w.pin[i];
      const xb = x + (wx + ba * rx + bc * ry + bx - x) * pin;
      const yb = y + (wy + bb * rx + bd * ry + by - y) * pin;
      // 머리(목을 축으로)
      const hx = x - nx, hy = y - ny;
      const ux = hx * sx + shear * hy, uy = hy * sy;
      const xh = nx + cos * ux - sin * uy + headX;
      const yh = ny + sin * ux + cos * uy + headY;
      const free = armK ? 1 - armK * w.arm[i] : 1; // 팔 상자 안: 고개·오른쪽 머리카락을 덜 따라간다
      const wh = w.head[i] * free;
      out[i * 2] = xb + (xh - xb) * wh + w.face[i] * yaw + w.hairL[i] * swayL + w.hairR[i] * swayR * free + w.ahoge[i] * swayA + w.ribbon[i] * swayRb;
      out[i * 2 + 1] = yb + (yh - yb) * wh + w.face[i] * pitch + w.ahoge[i] * bounceA;
    }
    this.state = { angle, headX, headY, yaw, pitch, rise, swayL, swayR, swayA, swayRb, armK };
    return out;
  }

  // 그림 위 한 점(u, v: 그림 한 변 = 1)이 이번 프레임에 휘어서 간 자리(px). WebGL 이 그리는 삼각형(a,c,b)·(b,c,d) 와 똑같이 보간한다.
  // 손바닥 홀로그램(tk-holo.js)이 손을 따라가게 쓴다. pose() 뒤에 부른다.
  map(u, v) {
    const m = clamp(Number(this.c.margin) || 0, 0, 0.2), n = this.n, out = this.out;
    const gx = ((u + m) / (1 + 2 * m)) * n, gy = ((v + m) / (1 + 2 * m)) * n;
    const k = clamp(Math.floor(gx), 0, n - 1), j = clamp(Math.floor(gy), 0, n - 1);
    const fx = gx - k, fy = gy - j;
    const a = j * (n + 1) + k, b = a + 1, c = a + n + 1, d = c + 1;
    if (fx + fy <= 1) {
      return {
        x: out[a * 2] + fx * (out[b * 2] - out[a * 2]) + fy * (out[c * 2] - out[a * 2]),
        y: out[a * 2 + 1] + fx * (out[b * 2 + 1] - out[a * 2 + 1]) + fy * (out[c * 2 + 1] - out[a * 2 + 1]),
      };
    }
    return {
      x: out[d * 2] + (1 - fx) * (out[c * 2] - out[d * 2]) + (1 - fy) * (out[b * 2] - out[d * 2]),
      y: out[d * 2 + 1] + (1 - fx) * (out[c * 2 + 1] - out[d * 2 + 1]) + (1 - fy) * (out[b * 2 + 1] - out[d * 2 + 1]),
    };
  }
}

const VERTEX = 'attribute vec2 p;attribute vec2 t;varying vec2 v;uniform float s;void main(){v=t;gl_Position=vec4(p.x/s*2.0-1.0,1.0-p.y/s*2.0,0.0,1.0);}';
const FRAGMENT = 'precision mediump float;varying vec2 v;uniform sampler2D m;void main(){gl_FragColor=vec4(texture2D(m,v).rgb,1.0);}';

export class PuppetView {
  // canvas: 보이는 캔버스(WebGL). 못 쓰는 브라우저면 ok = false — 부르는 쪽이 2D 그림으로 돌아간다.
  constructor(canvas, rig) {
    this.canvas = canvas;
    this.rig = rig;
    this.ok = false;
    this.fresh = true;
    const gl = (this.gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' }));
    if (!gl) return;
    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
    };
    const vs = compile(gl.VERTEX_SHADER, VERTEX), fs = compile(gl.FRAGMENT_SHADER, FRAGMENT);
    const program = gl.createProgram();
    if (!vs || !fs) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    const n = rig.n, S = rig.size;
    const uv = new Float32Array(rig.count * 2);
    for (let i = 0; i < rig.count * 2; i++) uv[i] = rig.rest[i] / S;
    const index = new Uint16Array(n * n * 6);
    for (let j = 0, q = 0; j < n; j++) {
      for (let k = 0; k < n; k++) {
        const a = j * (n + 1) + k, b = a + 1, c = a + n + 1, d = c + 1;
        index[q++] = a; index[q++] = c; index[q++] = b;
        index[q++] = b; index[q++] = c; index[q++] = d;
      }
    }
    this.count = index.length;
    const attribute = (name, data, usage) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      const at = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
      return buffer;
    };
    attribute('t', uv, gl.STATIC_DRAW);
    this.positions = attribute('p', rig.rest, gl.DYNAMIC_DRAW); // 마지막에 묶인 버퍼 = 자리(매 프레임 갈아 넣는다)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    gl.uniform1f(gl.getUniformLocation(program, 's'), S);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.viewport(0, 0, canvas.width, canvas.height);
    this.lost = () => { this.ok = false; };
    canvas.addEventListener('webglcontextlost', this.lost);
    this.ok = true;
  }

  // source: 쉬는 자세 그림(2D 캔버스), positions: PuppetRig.pose() 결과
  render(source, positions) {
    const gl = this.gl;
    if (!this.ok || gl.isContextLost()) return (this.ok = false);
    if (this.fresh) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
    else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGB, gl.UNSIGNED_BYTE, source);
    this.fresh = false;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positions);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, positions);
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0);
    return true;
  }

  dispose() {
    this.ok = false;
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
