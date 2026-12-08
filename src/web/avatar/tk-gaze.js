// Solive 복사본(td-wt-aki/public/js/tk-gaze.js). 2026-12-07 Task M: 타카키 d4bf941 의 고개 스프링(HEAD · springStep)만 옮겼다 —
// 손 들어 보여 주기(look · release · presenting)는 솔루미에 없어 옮기지 않았다. 목록은 docs/REUSE.md.
// 2026-12-08 Task M2: 고개는 시선의 일부(HEAD_SHARE)만 따라간다.
// 양수는 화면의 오른쪽·아래. 눈이 먼저 상대를 찾고, 같은 지점을 목과 갈비뼈가 늦게 따라간다.
// 타카키의 기존 live2d-motion Gaze/GazeAway처럼, 움직일 시간보다 시선을 유지하는 시간이 길다.
const clamp = v => Math.max(-1, Math.min(1, v));
const follow = (from, to, dt, tau) => from + (to - from) * -Math.expm1(-dt / tau);

// 고개는 감쇠 스프링으로 눈을 따라간다(2026-12-07). 예전에는 한 번 늦춘 따라가기(310ms)라 출발이 제일 빠르고 끝이 1초 넘게 끌렸다 —
// 사람 고개는 멈춘 데서 부드럽게 출발해 0.5~0.6초에 닿고, 아주 조금 넘었다가 가라앉는다. 세로는 가로보다 조금 느리다.
export const HEAD = Object.freeze({ wx: 7.6, wy: 7.0, z: 0.8 });   // 고유 진동수(rad/s) · 감쇠비(넘침 1.5%)
// 고개가 시선을 얼마나 따라가는가(2026-12-08 Task M2): 눈이 먼저 가고 고개는 그 일부만 늦게 따라간다. 예전에는 시선을 다(100%)
// 따라가서 눈을 돌릴 때마다 얼굴이 그림째로 기울고 옆으로 밀렸다(1분 측정: 고개 기울기 범위 5.4°, 머리 ±15px — 대부분 시선 때문).
// 생각할 때(위 옆을 올려다봄)는 고개가 더 많이 간다 — 솔루미는 생각 컷 없이 고개·시선으로 생각하는 얼굴을 만든다
export const HEAD_SHARE = Object.freeze({ glance: 0.38, thinking: 0.75 });
/** 감쇠 스프링 한 걸음(z < 1). 풀이식 그대로라 dt 가 커도(프레임이 밀려도) 튀지 않는다 → [자리, 속도(1초당)] */
export function springStep(x, v, to, dtMs, w, z) {
  const t = Math.max(0, dtMs) / 1000, a = x - to, k = z * w, wd = w * Math.sqrt(1 - z * z);
  const b = (v + k * a) / wd, e = Math.exp(-k * t), c = Math.cos(wd * t), s = Math.sin(wd * t);
  return [to + e * (a * c + b * s), e * ((b * wd - k * a) * c - (a * wd + k * b) * s)];
}

export class ConversationGaze {
  constructor(random = Math.random) {
    this.random = random;
    this.x = this.y = this.headX = this.headY = this.bodyX = 0;
    this.headVX = this.headVY = 0;   // 고개 속도(1초당) — 스프링이 잇는다
    this.targetX = this.targetY = this.weight = 0;
    this.next = this.shiftAt = this.pointerUntil = this.phraseAt = -Infinity;
    this.pointerX = this.pointerY = 0;
    this.side = 1;
    this.away = false;
    this.mode = '';
  }

  point(x, y, now) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      this.pointerUntil = -Infinity;
      return;
    }
    this.pointerX = clamp(x);
    this.pointerY = clamp(y);
    this.pointerUntil = now + 1250;
  }

  step(now, dt, mode, phrase) {
    const quiet = mode === 'chart' || mode === 'confirm' || mode === 'pose';
    if (mode !== this.mode) {
      this.mode = mode;
      this.away = mode === 'thinking';
      this.targetX = this.away ? this.side * 0.64 : 0;
      this.targetY = this.away ? -0.38 : 0;
      this.next = now + (mode === 'speaking' ? 920 : 2600);
      this.shiftAt = now + (mode === 'listening' ? 2900 : 650);
      if (quiet) {
        this.point(null);
        this.weight = 0;
      }
    }
    // 말을 새로 꺼내면 잠깐 상대와 눈을 맞춘다. 한 음을 계속 내는 동안은 다시 시작하지 않는다.
    if (mode === 'speaking' && phrase) {
      this.phraseAt = now;
      this.targetX = this.targetY = 0;
      this.away = false;
      this.next = now + 1050;
    }
    if (!quiet && now >= this.next) {
      this.away = !this.away;
      if (this.away) this.side *= -1;
      const span = mode === 'listening' ? 0.32 : 0.60;
      this.targetX = this.away ? this.side * span * (0.7 + 0.3 * this.random()) : 0;
      this.targetY = this.away ? this.random() * 0.36 - 0.23 : 0;
      this.next = now + (this.away ? 840 + 850 * this.random() : 1600 + 1900 * this.random());
    }
    if (!quiet && now >= this.shiftAt) {
      // 허리의 무게중심은 시선 방향과 독립적으로, 한 번 고쳐 앉은 뒤 몇 초간 그대로 둔다.
      this.weight = (this.weight > 0 ? -1 : 1) * (0.32 + 0.35 * this.random());
      this.shiftAt = now + 3400 + 2400 * this.random();
    }
    let pointer = quiet ? 0 : Math.max(0, Math.min(1, (this.pointerUntil - now) / 420));
    if (mode === 'speaking') pointer *= 0.70 * Math.max(0, Math.min(1, (now - this.phraseAt - 350) / 360));
    const tx = this.targetX * (1 - pointer) + this.pointerX * pointer;
    const ty = this.targetY * (1 - pointer) + this.pointerY * pointer;
    this.x = follow(this.x, tx, dt, 104);
    this.y = follow(this.y, ty, dt, 115);
    const share = mode === 'thinking' ? HEAD_SHARE.thinking : HEAD_SHARE.glance;
    [this.headX, this.headVX] = springStep(this.headX, this.headVX, this.x * share, dt, HEAD.wx, HEAD.z);
    [this.headY, this.headVY] = springStep(this.headY, this.headVY, this.y * share, dt, HEAD.wy, HEAD.z);
    this.bodyX = follow(this.bodyX, this.weight + this.headX * 0.39, dt, 650);
  }
}
