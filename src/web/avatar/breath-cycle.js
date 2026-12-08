// Solive 복사본(2026-12-07, td-wt-takaki d4bf941 public/js/breath-cycle.js → src/web/avatar/) — 이 줄 말고 바꾼 곳 없음. 목록은 docs/REUSE.md.
// 숨. 예전 타카키·포포는 사인파로 쉬어서 들숨과 날숨 길이가 같고 깊이도 늘 같아 기계처럼 보였다(2026-12-06).
// 한 번의 숨 = 들숨 40% → 날숨 48% → 날숨 끝 멈춤 12%. 날숨은 처음에 빨리 빠지고 끝에서 느려진다.
// 얕은 숨이 대부분이고 4~7번에 한 번 깊은 숨(조금 길고 크게)이 섞인다. 말할 때는 얕고 조금 빠르게.
// 값은 평균이 0 근처인 수(얕은 숨 약 -0.6~0.9, 깊은 숨 꼭대기 약 1.5) — 예전 사인파 자리에 그대로 넣어 쓴다.

export const BREATH_SPLIT = Object.freeze({ inhale: 0.40, exhale: 0.48, hold: 0.12 });

const clamp01 = v => Math.max(0, Math.min(1, v));
const smooth = v => { const u = clamp01(v); return u * u * (3 - 2 * u); };

// 숨 한 번의 모양(위상 0..1 → 0..1). 양 끝 속도는 0 이라 꺾이지 않는다
export function breathShape(phase) {
  const p = phase - Math.floor(phase);
  const { inhale, exhale } = BREATH_SPLIT;
  if (p < inhale) return smooth(p / inhale);
  if (p < inhale + exhale) {
    const u = (p - inhale) / exhale;
    return 1 - smooth(1 - (1 - u) ** 1.5);
  }
  return 0;
}

// 모양의 평균(가운데 맞추기용)
export const BREATH_MEAN = (() => {
  let sum = 0;
  const n = 2000;
  for (let i = 0; i < n; i++) sum += breathShape((i + 0.5) / n);
  return sum / n;
})();

const REF_DEPTH = 0.7;   // 시간 평균 깊이 — 이걸로 가운데를 맞춰 숨 깊이가 바뀌어도 쉬는 자리가 튀지 않는다

export class BreathCycle {
  // period: 보통 숨 한 번의 초. 숨마다 ±10% 흔들린다
  constructor({ period = 4, random = Math.random } = {}) {
    this.period = period;
    this.random = random;
    this.phase = random();
    this.count = 0;
    this.untilDeep = 2 + Math.floor(random() * 4);
    this.value = 0;
    this.newBreath();
  }

  newBreath() {
    const r = this.random;
    this.count++;
    this.deep = --this.untilDeep <= 0;
    if (this.deep) this.untilDeep = 4 + Math.floor(r() * 4);
    this.depth = this.deep ? 1.0 + 0.12 * r() : 0.5 + 0.25 * r();
    this.length = this.period * (this.deep ? 1.35 : 0.9 + 0.2 * r());
  }

  // dt: 초 · speak: 0..1(말하는 정도, 부드럽게 바뀌는 값을 줄 것)
  step(dt, { speak = 0 } = {}) {
    const s = clamp01(speak);
    this.phase += Math.max(0, dt) / this.length * (1 + 0.25 * s);
    while (this.phase >= 1) {
      this.phase -= 1;
      this.newBreath();
    }
    this.shape = breathShape(this.phase);
    this.value = 2 * (this.depth * (1 - 0.35 * s) * this.shape - BREATH_MEAN * REF_DEPTH);
    return this.value;
  }
}
