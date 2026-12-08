// 2026-12-08 Task M2 (Solive): 입은 그림 몇 장을 딱딱 바꿔 끼운다 — 애니메이션의 입 맞추기(립플랩)처럼.
// 예전(tk-avatar.js MOUTH_TAU)에는 벌림(소리 크기)을 입 패치의 투명도로, 모양 바꿈을 32ms 섞기로 그려서 다문 입 위에 벌린 입이
// 반투명하게 겹쳐 보였다(말하는 프레임의 약 77%, 측정은 docs/REUSE.md 1-2).
//
//   그림: 다문 입('rest' = 바탕·표정의 입 · 'm' = 입술 닫힘 ㅁ·ㅂ·ㅍ) / 조금 벌림(i · e · u) / 크게 벌림(a · o)
//   소리(AvatarMouth 의 w, 0..1)가 작으면 a → e, o → u 로 한 단 작은 그림을 쓴다. 크게/작게는 문턱 둘(bigOn · bigOff,
//   히스테리시스)이라 경계 근처 소리에서 그림이 떨지 않고, 작아지는 쪽은 모음이 바뀔 때만 본다(한 모음 안에서는 커지기만).
//   닫힘/열림은 AvatarMouth 의 소리 문(GATE, −32 / −37 dB)이 정한다.
//   한 그림은 적어도 hold(66ms, 애니의 2코마), 입술 닫힘 m 은 holdM(50ms) 머문다. 바꿈은 그 프레임에 끝난다(섞지 않는다).
//   투명도는 쓰지 않는다 — 보이는 입 그림은 늘 한 장, 불투명.
// 2026-12-08 R4(판정 R49 m3): 같은 모음이 길게 이어지면 큰 입이 0.6~0.7초 그대로 멈춰 보였다(M2 리뷰 — "10.00 tUSDCで" 의 'a' 704ms).
//   골: 큰 입이 머묾을 다 채운 뒤 소리가 bigOff 아래로 내려가면 같은 입을 조금 작게(DIP — 'a_' · 'o_', 입술 축에서 scaleY DIP_SCALE)
//   끼우고, 소리가 다시 bigOn 에 닿으면 큰 입으로 돌아간다. 한 골에 한 번(큰 입을 다시 머묾만큼 보인 뒤에야 다음 골).
//   웃는 얼굴처럼 a·e 가 같은 그림인 묶음에서도 DIP 은 그 그림을 줄인 것이라 보인다(tk-avatar.js buildPatches).
//   입술 닫힘(m): 앞 그림의 머묾은 holdM(50ms)에서 끊고, 한 프레임만 온 m 도 holdM 동안 기다렸다가 보인다 — 앞 그림의 66ms 에 묻혀
//   사라지지 않게. 작게 끼운 입(DIP)이 다물 때도 holdM. 소리가 곧(0.1초 안) 닫힐 거면(closingSoon, tk-avatar.js DIP_LOOK) 끼우지
//   않는다 — 모음 끝에서 잦아드는 소리는 골이 아니라 끝이고, 거기서 작게 끼우면 다물 입이 그 머묾에 묶여 늦게 닫힌다.

export const MOUTH_FLAP = Object.freeze({ hold: 66, holdM: 50, bigOn: 0.74, bigOff: 0.64 });
export const DIP = '_';          // 그림 이름 뒤에 붙으면 "같은 입을 조금 작게"('a_' · 'o_')
export const DIP_SCALE = 0.85;   // DIP 그림의 세로 크기(입술 축 기준)
const OPEN = new Set(['a', 'i', 'u', 'e', 'o']);
const SMALLER = Object.freeze({ a: 'e', o: 'u' });
const CLOSED = new Set(['rest', 'm']);

/** 입 모양 하나(AvatarMouth.step 결과) + 지금 큰 입인가 → 그릴 그림 이름. 순수 함수(시험용으로도 쓴다). */
export function mouthPicture(target, big) {
  const v = target?.v;
  if (v === 'm') return 'm';
  if (!OPEN.has(v)) return 'rest';
  return big ? v : SMALLER[v] || v;
}

/** from 을 to 로 바꾸기 전에 from 이 머무는 시간(ms): m 이 오가거나 작게 끼운 입이 다물 때는 holdM, 그 밖에는 hold. */
export function holdBefore(from, to, o = MOUTH_FLAP) {
  if (from === 'm' || to === 'm') return o.holdM;
  if (from.endsWith(DIP) && CLOSED.has(to)) return o.holdM;
  return o.hold;
}

export class MouthFlap {
  constructor(o = MOUTH_FLAP) {
    this.o = o;
    this.pic = 'rest';      // 지금 보이는 그림
    this.since = -Infinity; // 그 그림이 나온 때(ms)
    this.big = false;       // 크게 벌린 입 쪽인가(히스테리시스 상태)
    this.vowel = null;      // 지금 벌린 모음(같은 모음 안에서는 작아지지 않는다)
    this.dip = false;       // 같은 모음 안의 골에서 큰 입을 조금 작게 끼운 중인가
    this.mAt = null;        // 아직 못 보인 입술 닫힘(m)을 처음 원한 때
    this.want = 'rest';     // 소리가 지금 원하는 그림(머묾이 끝나면 이것으로)
  }

  /** target: AvatarMouth.step 결과({ v, w } | null), now: ms, closingSoon: 소리가 곧 닫힌다(골이 아니라 모음 끝) → 이번 프레임에 보일 그림 이름 */
  step(target, now, { closingSoon = false } = {}) {
    const o = this.o;
    const v = target?.v;
    if (OPEN.has(v)) {
      const w = Number.isFinite(target.w) ? target.w : 1;
      const same = v === this.vowel;
      // 크게 → 작게(a → e)는 모음이 바뀔 때만: 한 모음의 끝에서 소리가 잦아들 때 a → e 로 바꾸면, 곧 다물 입이 그 그림의 머묾(66ms)에
      // 묶여 소리보다 늦게 닫히고 다음 소리에 늦게 열린다(M2 측정: 늦은 닫힘·열림이 전부 이 경우였다)
      if (!this.big) this.big = w >= o.bigOn;
      else if (!same) this.big = w >= o.bigOff;
      // 골(R49 m3): 같은 모음 안에서는 a → e 대신 같은 입을 조금 작게 — 큰 입이 머묾을 다 채웠고 소리가 bigOff 아래일 때 한 번
      if (!same || !this.big) this.dip = false;
      else if (this.dip) { if (w >= o.bigOn) this.dip = false; }
      else if (this.pic === v && now - this.since >= o.hold && w < o.bigOff && !closingSoon) this.dip = true;
      this.vowel = v;
    } else {
      this.big = false;
      this.vowel = null;
      this.dip = false;
    }
    let want = mouthPicture(target, this.big);
    if (this.dip && want === v) want = v + DIP;
    // 입술 닫힘은 한 프레임만 와도 보인다: 못 보였으면 holdM 동안 기다린다(그사이 앞 그림의 머묾은 holdM 에서 끝난다)
    if (want === 'm') { if (this.pic !== 'm' && this.mAt === null) this.mAt = now; }
    else if (this.mAt !== null) {
      if (this.pic !== 'm' && now - this.mAt <= o.holdM) want = 'm';
      else this.mAt = null;
    }
    this.want = want;
    if (want !== this.pic && now - this.since >= holdBefore(this.pic, want, o)) {
      this.pic = want;
      this.since = now;
      if (want === 'm') this.mAt = null;
    }
    return this.pic;
  }
}
