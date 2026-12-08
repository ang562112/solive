// 양수는 화면의 오른쪽·아래. 눈이 먼저 상대를 찾고, 같은 지점을 목과 갈비뼈가 늦게 따라간다.
// 타카키의 기존 live2d-motion Gaze/GazeAway처럼, 움직일 시간보다 시선을 유지하는 시간이 길다.
const clamp = v => Math.max(-1, Math.min(1, v));
const follow = (from, to, dt, tau) => from + (to - from) * -Math.expm1(-dt / tau);

export class ConversationGaze {
  constructor(random = Math.random) {
    this.random = random;
    this.x = this.y = this.headX = this.headY = this.bodyX = 0;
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
    this.headX = follow(this.headX, this.x, dt, 310);
    this.headY = follow(this.headY, this.y, dt, 355);
    this.bodyX = follow(this.bodyX, this.weight + this.headX * 0.39, dt, 650);
  }
}
