// Solive 복사본(2026-12-07, td-wt-aki/public/js/tk-avatar.js → src/web/avatar/) — 처음 바꾼 곳: PUPPET_ART 에 '/img/solumi/' 한 줄
// (Task VB 에서 다시 뺐다 — 아래 VB 줄). 목록은 docs/REUSE.md.
// 2026-12-07 Task M: 타카키(td-wt-takaki f4c9de6 · d4bf941)의 자연 모션을 얹었다 — 숨(breath-cycle.js) · 쉬는 고개 미세 흔들림 ·
// 깜박임(표정 바뀔 때 · 시선 옮길 때) · 감정별 고개 몸짓 변형(EXPR_VARIANTS) · 끄덕임 모양(nodShape) · 고개 기울기 스프링.
// 손 들어 보여 주기(팔·홀로그램·present)와 차트 고개 돌리기 섞기는 옮기지 않았다(그때 솔루미는 그림 한 장 + 그물망).
// 2026-12-08 Task M2: 입·눈이 두 겹으로 보이지 않게 — 입은 그림을 고르고 바로 바꿔 끼운다(tk-mouth.js MouthFlap, 투명도·섞기 없음),
// 깜박임은 감은 그림을 그대로 보이고(반쯤 비친 눈꺼풀 없음), 표정의 눈은 깜박여 감긴 동안 바꾼다(못 가리면 40ms). 보이는 표정은
// 한 번 바뀌면 0.7초 둔다(A→B→A 없음). 목록은 docs/REUSE.md 1-2.
// 2026-12-08 R4(판정 R49 m3): 같은 모음이 길면 골에서 같은 입을 조금 작게(scaleY 0.85) 끼운다 — 큰 입이 0.6초 넘게 멈춰 보이지 않게.
// 입술 닫힘(m)은 앞 그림의 머묾을 50ms 에서 끊는다(tk-mouth.js holdBefore).
// 2026-12-08 Task VB: 솔루미를 그물망(PUPPET_ART)에서 빼고 부품 아틀라스(manifest.torsoRig, tk-torso.js)로 그린다 — 방 층은 변환 없이,
// 인사·감사는 포즈 컷 대신 리그 안 몸짓(RIG_GESTURES). 목록은 docs/REUSE.md 1-3.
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

import { AvatarMouth, GATE, toDb } from './tk-visemes.js';
import { HeadTurn } from './tk-head-turn.js';
import { TorsoRig } from './tk-torso.js';
import { ConversationGaze } from './tk-gaze.js';
import { PuppetRig, PuppetView } from './tk-puppet.js';
import { BreathCycle } from './breath-cycle.js';
import { DIP, DIP_SCALE, MouthFlap, holdBefore } from './tk-mouth.js';

const FADE_MS = 220;
// 소리를 미리 보는 초. 입 그림은 그 프레임에 바로 바뀌지만 프레임(16ms)과 머묾(다문 입 66ms)만큼 늦을 수 있어 40ms 앞을 본다 —
// 사람 입은 소리보다 먼저 열린다. M2 실측(rt, 두 목소리 조각, 화면 프레임 기준): 열림 p50 17.5ms · 닫힘 p50 26.3ms 먼저,
// 0~40ms 먼저인 몫 열림 86% · 닫힘 89%(M2 리뷰 r1 재계산 — 판정 R49 m6).
// 예전 0.02 는 입 패치가 32ms 로 따라붙는 늦음을 메우는 값이었다
export const AMP_LEAD = 0.04;
// 골에 작게 끼우는 입(tk-mouth.js DIP)은 소리가 이만큼 안에 닫힐 거면(GATE.close 밑) 넣지 않는다 — 모음 끝에서 잦아드는 소리에 작은 입을
// 끼우면 곧 다물 입이 그 머묾에 묶여 소리보다 늦게 닫힌다(로컬 det 시험: 닫힘 p50 −30 → +1ms). 33ms 간격 세 곳을 본다(R49 m3)
export const DIP_LOOK = [0.033, 0.066, 0.1];
const GESTURE_TAU = 90;        // 표정 몸짓(고개 들썩임·갸웃)이 따라가는 시간상수(ms)
export const FACE_SWAP_MS = 40;      // 표정 눈·볼 패치를 바꿔 끼우는 섞기 — 깜박여 감긴 동안이면 안 보이고, 못 가려도 이만큼(≤ 50ms)
export const FACE_MIN_GAP_MS = 700;  // 보이는 표정은 한 번 바뀌면 적어도 이만큼 둔다 — 한 문장 안에서 눈이 A→B→A 로 오가지 않게
export const FACE_WAIT_BLINK_MS = 360; // 깜박임을 기다리는 가장 긴 시간 — 그때까지 못 감으면 FACE_SWAP_MS 로 그냥 바꾼다
export const BLINK_MS = 110;   // 깜박임: 감은 그림을 이만큼 그대로 보인다(반쯤 비친 눈꺼풀 = 두 겹 눈이 없게)
const BLINK_AGAIN_MS = 140;    // 표정 때문에 다시 깜박일 때 앞 깜박임과의 틈(사람의 두 번 깜박임)
const TALK_REST_MS = 300;      // 말소리가 멈추고 이만큼 지나면 쉬는 입(그 표정의 입)으로
const STARTLE_MS = 440;        // 놀라 눈을 크게 뜬 처음 이만큼은 깜박이지 않는다
const TORSO_WAIT_MS = 15000;   // 아틀라스가 말하는 중에 오면 조용해질 때까지 리그로 넘어가길 미루는 가장 긴 시간(adoptTorso)
// 깜박임을 기다리지 않고 바로 바뀌는 눈: 놀라 크게 뜨는 눈, 웃음 첫 박자에 접는 눈
const SNAP_FACES = new Set(['surprised', 'laughing']);
const VISEMES = ['a', 'i', 'u', 'e', 'o', 'm'];
const DIP_VISEMES = ['a', 'o']; // 큰 입이 있는 모음 — 같은 모음의 골에서 조금 작게 끼울 그림('a_' · 'o_', tk-mouth.js DIP)
// 표정마다 고개 몸짓 몇 가지. 처음엔 0번(원래 몸짓), 그다음부터는 바로 전과 다른 것을 무작위로 — 같은 반응이 되풀이되면 기계처럼 보인다
export const EXPR_VARIANTS = Object.freeze({ surprised: 2, laughing: 2, happy: 3, empathy: 2, apology: 2, confused: 2 });
// 타카키의 웃는 입은 윗니와 입꼬리가 함께 그려져 있다. 같은 원화를 입술 축에 맞춰
// 펴거나 오므려 모음을 만든다. 입술을 닫는 자음에는 다문 입 원화를 그대로 사용한다.
const REACTION_VISEMES = {
  happy:     { a: ['happy', 1, 1.22], i: ['happy', 1.03, 0.64], e: ['happy', 1, 0.91], m: ['speaking_m', 1.06, 1] },
  laughing:  { a: ['laughing', 1, 1], i: ['happy', 1.03, 0.82], e: ['laughing', 0.96, 0.69], m: ['speaking_m', 1.12, 1] },
  surprised: { a: ['speaking_a', 1, 1.15], o: ['surprised', 1, 1] },
};

// onBytes(받은, 전체) 가 있으면 fetch 로 바이트를 세며 받아(로딩 화면의 진행률, Task NET) 같은 바이트를 <img> 로 푼다 — 픽셀은 그대로다.
// 바이트를 셀 수 없는 브라우저(스트림 없음)는 예전처럼 주소를 바로 <img> 에 넣는다
function loadImage(src, onBytes = null) {
  if (onBytes && typeof fetch === 'function' && typeof URL?.createObjectURL === 'function') {
    return fetchBlob(src, onBytes).then(async (blob) => {
      const url = URL.createObjectURL(blob);
      try { return await loadImage(url); } finally { URL.revokeObjectURL(url); }
    });
  }
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.decoding = 'async';
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('image ' + src));
    im.src = src;
  });
}

// 파일 하나를 받으며 onBytes(지금까지 받은 바이트, 전체 바이트 — 모르면 0)를 부른다. 다 받으면 onBytes(n, n).
// priority: fetch 우선순위('low' — 첫 그림과 같이 받는 아틀라스가 쉬는 컷을 앞지르지 않게)
export async function fetchBlob(src, onBytes = null, priority = undefined) {
  const r = await fetch(src, priority ? { priority } : undefined);
  if (!r.ok) throw new Error('image ' + src + ' ' + r.status);
  // 압축해 보낸 응답의 content-length 는 압축 크기라 풀린 바이트와 견줄 수 없다
  const head = (k) => r.headers?.get?.(k) ?? null;
  const total = head('content-encoding') ? 0 : Number(head('content-length')) || 0;
  const reader = onBytes && r.body?.getReader?.();
  if (!reader) {
    const blob = await r.blob();
    onBytes?.(blob.size, blob.size);
    return blob;
  }
  onBytes(0, total);
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.byteLength;
    onBytes(got, total);
  }
  onBytes(got, got);
  return new Blob(parts, { type: head('content-type') || '' });
}

// 큰 그림(부품 아틀라스 2048×1784)은 Blob → createImageBitmap 으로 메인 스레드 밖에서 디코드한다. <img> 는 decode() 를 기다려도 캔버스에
// 처음 그릴 때 다시 디코드해서(맥 Chrome 60~140ms, 가면용·GPU용 두 번) 첫 리그 프레임이 멈췄다(VB 리뷰 r2 Minor 1). 못 쓰면 reject → <img>
async function loadBitmap(src, onBytes = null, priority = undefined) {
  if (typeof globalThis.createImageBitmap !== 'function') throw new Error('createImageBitmap');
  return globalThis.createImageBitmap(await fetchBlob(src, onBytes, priority));
}

// 입·눈 패치 시트(manifest.patchSheet, Task NET): 컷 전체(장당 약 213 KB) 대신, 엔진이 그 컷에서 잘라 쓰는 사각형만 무손실로 모은 그림
// 한 장(scripts/build-patch-sheet.mjs). SheetPic 은 그 컷 하나를 대신하는 자리표다 — rects 는 [원본 x, y, 폭, 높이, 시트 x, 시트 y].
// patch()·gazeEye() 가 draw 로 원본 좌표 그대로 부르면 시트에서 같은 원본 픽셀을 1:1 로 옮긴다(픽셀까지 같다 — test/patch-sheet.test.mjs,
// test/e2e/loading.spec.mjs). 담지 않은 자리를 부르면 throw → load 가 컷 전체를 받는 예전 길로 돌아간다
export class SheetPic {
  constructor(sheet, rects, size) {
    this.sheet = sheet;
    this.rects = rects;
    this.width = this.height = this.naturalWidth = this.naturalHeight = size;
  }

  /** 원본 사각형 [x, y, w, h] 를 다 담은 시트 칸 */
  cell(x, y, w, h) {
    const c = this.rects.find(([ox, oy, rw, rh]) => x >= ox && y >= oy && x + w <= ox + rw && y + h <= oy + rh);
    if (!c) throw new Error(`patch sheet has no cell for ${x},${y} ${w}×${h}`);
    return c;
  }

  /** g 의 (dx, dy) 에 원본 (sx, sy) 가 오도록 그 칸 전체를 그린다 — 캔버스 밖은 잘린다(원본 전체를 그 자리에 그린 것과 같은 픽셀) */
  draw(g, sx, sy, sw, sh, dx = 0, dy = 0) {
    const [ox, oy, rw, rh, cx, cy] = this.cell(sx, sy, sw, sh);
    g.drawImage(this.sheet, cx, cy, rw, rh, dx + ox - sx, dy + oy - sy, rw, rh);
  }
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
  if (img instanceof SheetPic) img.draw(g, x + offX, y + offY, c.width, c.height); // 패치 시트: 같은 창의 원본 픽셀
  else g.drawImage(img, -x - offX, -y - offY);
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
const HEAD_TILT_RATE = 0.0105; // 고개 기울기 스프링(1ms당 — 0.45초에 95%)
// 끄덕임 한 번의 모양(0~1 → 0~1~0): NOD_DOWN 까지 내려가고 나머지 동안 돌아온다
const NOD_DOWN = 0.42;
const smooth5 = u => u * u * u * (10 + u * (6 * u - 15));
export const nodShape = p => (p <= 0 || p >= 1 ? 0 : p < NOD_DOWN ? smooth5(p / NOD_DOWN) : 1 - smooth5((p - NOD_DOWN) / (1 - NOD_DOWN)));
const MIN_READ_MS = 840;
const READ_MS = 1320;
const rigPose = pose => !pose || pose === 'listening' || pose === 'thinking';
// 눈 안쪽(홍채)을 시선 따라 옮길 자리: [가운데 x, y, 반폭, 반높이, 기울기]. 타카키 원화 기준 — 다른 묶음은 manifest.puppet.eyes
const TAKAKI_EYES = [[415, 356, 37, 17, -0.13], [568, 323, 36, 16, -0.28]];
// 조각 그림 없이 한 장을 그물망으로 휘어 움직이는 묶음(tk-puppet.js). 설정은 그 묶음 manifest.json 의 puppet
// Solive Task VB(R50): 솔루미는 그물망에서 빼고 부품(torso) 경로로 그린다 — 그물망은 배경까지 휘었다(창문 최대 14px)
const PUPPET_ART = new Set(['/img/aki/']);
// 부품 아틀라스(manifest.torsoRig.order)로 움직이는 묶음. 설정은 manifest.torsoRig — 이 목록 밖이어도 torsoRig.order 가 있으면 load 가 켠다
const TORSO_ART = new Set(['/img/solumi/']);
// 손 없는 인사(포즈 컷 대신 리그 안에서): torsoRig.gestures 에 든 포즈만. t = 포즈가 시작된 뒤 ms, side = 기우는 쪽.
// lift(+ = 숙임)·tilt(rad)는 표정 몸짓과 같은 단위(원화 비율), face = 그동안 보일 표정, shut = 눈을 감는 구간 [시작, 끝] ms
const RIG_GESTURES = {
  hello: { face: 'happy', move: (t, side) => ({ lift: 0.0075 * nodShape((t - 120) / 820), tilt: 0.010 * side * Math.sin(Math.PI * Math.min(1, Math.max(0, t / 1500))) }) },
  thanks: { face: 'happy', shut: [330, 1250], move: (t, side) => {
    const k = ease(t / 380) * (1 - ease((t - 1250) / 520));
    return { lift: 0.0105 * k, tilt: 0.005 * side * k };
  } },
};
// 입모양 그림 바꿔 쓰기: { 입모양: 대신 그릴 입모양 }. 아키 원화의 '이'(speaking_i)는 입술을 다문 미소라 휴대폰 크기에서는
// 다문 입(대기 · m)과 구별되지 않는다 — ㅣ·ㅡ 음절(은·는·지금·비트·이더 …)과 그 뒤 쉼(VoiceMouth lastV)에서 소리는 나는데 입이 닫혀 보였다(검수 V6).
// '이' 그림을 새로 그리기 전까지 이가 보이는 '에' 그림으로 그린다. 묶음 manifest.json 의 visemeAlias 가 있으면 그 표가 먼저다({} = 바꾸지 않음).
const VISEME_ALIAS = { '/img/aki/': { i: 'e' } };

// 실제 재생 RMS에서 쉬었다 말을 잇는 순간과 강세만 고른다. 음절마다 화면이 흔들리지 않게 한 동작 뒤에는 잠시 쉰다.
export class PortraitMotion {
  constructor(random = Math.random) {
    this.gaze = new ConversationGaze(random);
    this.random = random;
    this.lastVoice = -Infinity;
    this.beatAt = -Infinity;
    this.level = 0;
    this.strength = 0;
    this.direction = 1;
    this.angle = 0;
    this.angleSpeed = 0;          // 고개 기울기 속도(1ms당) — 기울 쪽이 바뀔 때 멈춘 데서 부드럽게 출발하게(스프링)
    this.drop = 0;
    this.shoulder = 0;
    this.breath = 0;
    // 숨: 들숨 40 · 날숨 48 · 멈춤 12, 얕은 숨 사이에 가끔 깊은 숨(breath-cycle.js). 예전엔 사인파 두 개를 더했다
    this.breathing = new BreathCycle({ period: 4.2, random });
    // 쉬는 동안 고개가 아주 조금 흔들린다(0.1~0.5Hz 세 겹, 합쳐 0.3° 안쪽) — 완전히 멈춘 머리는 사진처럼 보인다
    this.drift = [random() * 6.283, random() * 6.283, random() * 6.283];
    this.accentTilt = 0;          // 표정 몸짓의 고개 기울기(Avatar 가 정한다)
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
      // 말머리 끄덕임은 매번 조금씩 다른 크기로(0.66~0.94 — 늘 같은 크기면 메트로놈처럼 보인다)
      this.strength = phrase ? 0.66 + 0.28 * this.random() : Math.min(0.90, 0.4 + amp * 2);
      if (phrase) this.direction *= -1;
    }
    if (voiced) this.lastVoice = now;
    this.level += (amp - this.level) * (1 - Math.exp(-dt / 150));
    const phase = Math.min(1, (now - this.beatAt) / 740);
    // 끄덕임은 내려갈 때가 빠르고(0.31초) 올라올 때가 느리다(0.43초) — 좌우 대칭이면 기계처럼 보인다. 양 끝과 꼭대기에서 속도·가속도가 0(최소 저크 두 조각)
    const nod = this.confirming ? 0 : this.strength * nodShape(phase) * (1 - 0.7 * this.turn);
    const breath = this.breathing.step(dt / 1000, { speak: Math.min(1, this.level * 8) });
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
    const s = now / 1000, d = this.drift, still = chart || this.confirming ? 0.3 : 1;
    tilt += still * (0.0025 * Math.sin(s * 0.71 + d[0]) + 0.0015 * Math.sin(s * 1.37 + d[1]) + 0.0008 * Math.sin(s * 2.83 + d[2]));
    tilt += this.accentTilt;
    // 고개 기울기는 임계 감쇠 스프링으로 따라간다(0.45초에 닿는다). 예전에는 한 번 늦춘 따라가기라 기울 쪽이 바뀌는 순간(말머리마다)이 제일 빨랐다
    const tiltTo = tilt + this.direction * nod * 0.013 + breath * 0.003;
    const tiltOff = this.angle - tiltTo, tiltCarry = this.angleSpeed + HEAD_TILT_RATE * tiltOff, tiltDecay = Math.exp(-HEAD_TILT_RATE * dt);
    this.angle = tiltTo + (tiltOff + tiltCarry * dt) * tiltDecay;
    this.angleSpeed = (this.angleSpeed - HEAD_TILT_RATE * tiltCarry * dt) * tiltDecay;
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
    this.variant = 0;             // 지금 표정의 고개 몸짓 번호(EXPR_VARIANTS)
    this.accentSide = 1;          // 그 몸짓이 기우는 쪽
    this.lastVariant = {};
    this.exprAlpha = {};          // 표정별 눈 패치 투명도 — 보이는 표정 하나가 1, 바꿔 끼우는 FACE_SWAP_MS 동안만 둘이 나뉜다
    this.exprShown = 'idle';      // 화면에 보이는 표정(눈·입 묶음). this.expr(고른 표정)를 깜박임에 맞춰 따라간다
    this.faceSwap = null;         // 바꿔 끼우는 중: { from, t0 }
    this.faceAt = -Infinity;      // 보이는 표정이 마지막으로 바뀐 때
    this.faceWait = null;         // 깜박임을 기다리기 시작한 때
    this.flap = new MouthFlap();  // 입 그림 고르기(tk-mouth.js)
    this.talkUntil = -Infinity;   // 이때까지는 말하는 중으로 본다(다문 입 = 그 표정의 다문 입술)
    this.clock = 0;               // 마지막 update 의 시각(그리기가 쓴다)
    this.blinkShutAt = -Infinity; // 감은 눈을 마지막으로 그린 때
    this.mouthShown = null;       // 마지막으로 그린 입 그림: { p, pic, at }
    this.mouth = () => null;
    this.voice = null;            // (lead) → { amp, close } | null — 소리 크기를 모르면 null(정렬 입모양만)
    this.lips = new AvatarMouth();
    // 타카키 묶음(원본 /img/takaki/ · 머리띠 /img/takaki-hsk/)은 몸통 조각·고개 돌리기로, 꼭두각시 묶음(아키)은 한 장을 휘어서 같은 움직임 값을 쓴다
    this.puppetArt = PUPPET_ART.has(base);
    this.motion = this.puppetArt || TORSO_ART.has(base) || /^\/img\/takaki(?:-hsk)?\/$/.test(base) ? new PortraitMotion() : null;
    this.poseAt = 0;              // 지금 포즈가 시작된 때(리그 안 인사 몸짓의 시계)
    this.puppet = null;
    this.reducedMotion = this.motion && globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.fade = null;
    this.pendingTorso = null;     // 받았지만 아직 켜지 않은 아틀라스: { img, rig, at, torso } — 데우고(torso.warm) 말이 끝나면 켠다(adoptTorso)
    this.poseQueue = null;        // 이어 바꿀 포즈들(playPoses — 손을 올리는 중간 컷 → 다 올린 컷)
    this.poseLock = null;         // 포즈를 잠근 쪽(손바닥 홀로그램, tk-present.js) — 잠긴 동안은 그쪽(owner)이 부른 setPose 만 듣는다
    this.view = null;             // 지난 프레임이 그린 방식: { mode: 'puppet' | '2d', s, ty } — pointOnCanvas 가 쓴다
    this.overlays = new Set();    // 매 프레임 그림 위에 따로 그리는 것(손바닥 홀로그램, tk-holo.js) — frame(now, avatar) · dispose()
    this.speakEnv = 0;            // "말하는 중" 봉투: 단어 사이 틈에 쉬는 입이 끼어들지 않게
    this.blink = { next: performance.now() + 2500, t0: 0, last: -Infinity };
    this.gazeAway = false;
    this.running = false;
    this.last = performance.now();
  }

  // 2026-12-08 Task NET(느린 망 첫 화면): 첫 그림은 쉬는 컷(manifest.base) 하나만 기다린다 — load() 는 그 컷이 오면 끝난다.
  // 입·눈 컷(패치 시트가 있으면 시트 한 장 — 없으면 예전처럼 컷 전체)·아틀라스·포즈는 그 뒤에 받는다(this.patchesReady · torsoReady · posesReady).
  // 아틀라스: saveData 면 받지 않는다(예전과 같음). 느린 망(navigator.connection.effectiveType 2g·3g)이면 입·눈 그림 다음에 받고,
  // 그 밖(4g·모름)이면 쉬는 컷과 함께 낮은 우선순위로 받기 시작한다(rigEarly — 방이 로딩 화면을 리그까지 잠깐 더 두어 "첫 그림부터 리그").
  // 로딩 화면용 알림(있으면): onStep('manifest') · onPlan(첫 그림까지 기다리는 파일 [ 'base', 'atlas'? ]) · onBytes(파일, 받은, 전체)
  async load(onProgress = () => {}) {
    const r = await fetch(this.base + 'manifest.json');
    if (!r.ok) throw new Error('manifest ' + r.status);
    this.m = await r.json();
    this.onStep?.('manifest');
    const S = this.m.size;
    this.canvas.width = this.canvas.height = S;
    this.snap = makeCanvas(S, S);
    this.snap2 = makeCanvas(S, S);
    // 부품 아틀라스 묶음이 목록(TORSO_ART) 밖이어도 manifest 에 order 가 있으면 같은 움직임을 쓴다
    if (!this.motion && this.m.torsoRig?.order) {
      this.motion = new PortraitMotion();
      this.reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    }
    const names = Object.keys(this.m.frames);
    // 그림은 하루 캐시다 — 자리표에 v(내용 표시)가 있으면 주소에 붙여, 그림을 다시 만든 날 예전 그림이 새 자리표와 섞이지 않게 한다(라운지 추가, 11-20)
    const ver = this.ver = /^[a-z0-9]{1,16}$/.test(String(this.m.v || '')) ? `?v=${this.m.v}` : '';
    const base = this.m.base;
    // 얼굴(입·눈)에 쓰는 컷: 바탕을 뺀 비포즈 컷 + 말하는 얼굴에 얹는 반응 표정
    const face = names.filter(n => n !== base && (this.m.frames[n].role !== 'pose' || this.m.frames[n].speakingExpression));
    // 배경을 고정한 묶음(torsoRig.fixedRoom)은 원화 전체를 바꾸는 포즈 컷(듣기·생각·인사·감사)을 그리지 않는다 — 받지도 않는다
    const later = this.fixedRoom ? [] : names.filter(n => n !== base && !face.includes(n));
    const bytes = key => (this.onBytes ? (got, total) => this.onBytes(key, got, total) : null); // 로딩 화면이 없으면 예전처럼 <img>
    const conn = globalThis.navigator?.connection;
    const torso = this.motion && this.m.torsoRig;
    const torsoUrl = torso && this.base + torso.file + '?v=' + encodeURIComponent(torso.version);
    const wantTorso = !!torso && !conn?.saveData;
    this.rigEarly = wantTorso && !this.reducedMotion?.matches && !/^(slow-2g|2g|3g)$/.test(conn?.effectiveType || '');
    // 첫 그림 뒤 줄을 같이 쓰는 두 파일(아틀라스·패치 시트)이 얼마나 왔는지 { atlas, sheet: {got, total} } — renderer.waitRig 가 이
    // 줄 속도로 "기다려도 제때 못 온다"를 보고 기다림을 일찍 끝낸다(effectiveType 은 4g 인데 실제로는 좁은 망, NET 리뷰 r1 Minor 2)
    this.lineLoad = {};
    const onAtlas = this.lineBytes('atlas');
    let torsoImage = null;
    const startTorso = () => (torsoImage ||= loadBitmap(torsoUrl, onAtlas, this.rigEarly ? 'low' : undefined)
      .catch(() => loadImage(torsoUrl).then(async img => { await img.decode?.(); return img; }))
      .catch(() => null));
    this.onPlan?.(this.rigEarly ? ['base', 'atlas'] : ['base']);
    if (this.rigEarly) startTorso();
    let headReady;
    if (this.motion && this.m.chartTurn) {
      const rig = this.m.chartTurn;
      const loadSheet = !this.reducedMotion?.matches && !conn?.saveData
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
    await this.loadCut(base, bytes('base'));
    onProgress(1);
    // 꼭두각시 화면은 첫 그림을 다 받은 뒤에 붙인다 — 받다가 실패하면 겹친 캔버스와 WebGL 컨텍스트가 남지 않게(검수 11-26)
    if (this.puppetArt) this.mountPuppet();
    this.buildPatches(); // 바탕 입 한 장(쉬는 입) — 나머지 얼굴 패치는 patchesReady 에서
    this.patchesReady = this.loadFace(face);
    this.torsoReady = wantTorso ? (async () => {
      if (!this.rigEarly) await this.patchesReady; // 느린 망: 깜박임·입 그림(작다)이 먼저, 아틀라스(1.96 MB)는 그 뒤
      const img = await startTorso();
      if (!img) return;
      const now = performance.now();
      this.pendingTorso = { img, rig: torso, at: now };
      this.adoptTorso(now);
    })() : null;
    this.posesReady = Promise.all([headReady, this.torsoReady, this.patchesReady, ...later.map(n => this.loadCut(n))]).catch(e => console.warn(e));
  }

  // 받은 바이트 알림 하나: 로딩 화면(onBytes)으로 넘기고, rigEarly 면 lineLoad 에도 적는다. 둘 다 없으면 null(예전처럼 <img> 로 받음)
  lineBytes(key) {
    const fwd = this.onBytes ? (got, total) => this.onBytes(key, got, total) : null;
    if (!this.rigEarly) return fwd;
    return (got, total) => { this.lineLoad[key] = { got, total }; fwd?.(got, total); };
  }

  // 컷 한 장. 폰 망이 잠깐 흔들려도 한두 번은 다시 받는다
  async loadCut(n, onBytes = null) {
    for (let k = 0; ; k++) {
      try { this.imgs[n] = await loadImage(this.base + this.m.frames[n].file + (this.ver || ''), onBytes); return; }
      catch (e) { if (k >= 2) throw e; await new Promise(res => setTimeout(res, 600 * (k + 1))); }
    }
  }

  // 얼굴(입·눈) 그림: 패치 시트가 있으면 시트 한 장에서, 없거나 실패하면 컷 전체를 받아 패치를 다시 만든다. 실패해도 throw 하지 않는다
  // (쉬는 그림은 이미 그려진다 — 입·눈만 움직이지 않는다)
  async loadFace(names) {
    const sheet = this.m.patchSheet;
    if (sheet?.file && sheet.rects && names.every(n => sheet.rects[n])) {
      try {
        const img = await loadImage(this.base + sheet.file + '?v=' + encodeURIComponent(sheet.version || ''), this.lineBytes('sheet'));
        this.sheetPics = Object.fromEntries(names.map(n => [n, new SheetPic(img, sheet.rects[n], this.m.size)]));
        this.buildPatches();
        this.facePics = 'sheet';
        return;
      } catch (e) {
        console.warn('patch sheet failed, loading the cuts', e);
        this.sheetPics = null;
      }
    }
    try {
      await Promise.all(names.map(n => this.loadCut(n)));
      this.buildPatches();
      this.facePics = 'cuts';
    } catch (e) { console.warn(e); }
  }

  // 컷 그림(받은 원화) 또는 패치 시트 자리표(SheetPic) — 얼굴 패치를 만들 때만 쓴다(포즈·바탕 그리기는 this.imgs 만)
  pic(name) { return this.imgs[name] || this.sheetPics?.[name] || null; }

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

  // 이 포즈 그림을 받아 두었는가(포즈 컷은 첫 화면 뒤에 받는다 — 아직이면 setPose 가 조용히 바탕으로 바꾼다).
  // 배경 고정 묶음은 포즈를 리그 안에서 한다(듣기·생각·torsoRig.gestures) — 그림이 없어도 된다
  hasPose(name) { return (this.fixedRoom && this.inRig(name)) || !!this.imgs[name]; }

  // 받아 둔 아틀라스(pendingTorso)로 리그를 켠다. 배경 고정 묶음은 그때까지 쉬는 그림 한 장이라 인물만 220ms 섞는데(방은 두 장이 같다),
  // 섞기는 지금 화면을 굳혀(startFade) 비치는 것이다 — 말하는 중·깜박이는 중·표정을 바꿔 끼우는 중·인사 몸짓 중에 넘어가면 굳은 입·눈이
  // 움직이는 입·눈 위에 220ms 겹쳐 보인다(VB 리뷰 r1 Minor 10). 그동안은 미루고(정지 그림도 입·눈은 산다) 조용한 프레임에 넘어간다.
  // TORSO_WAIT_MS 안에 조용해지지 않으면 그냥 넘어간다. 돌지 않는 중·동작 줄이기·배경이 움직이는 묶음은 섞지 않고 바로 켠다. → 켰으면 true
  // 섞어 넘어가기 전에는 아틀라스 첫 사용(head 가면·GPU 올리기)을 부를 때마다 한 단계씩 먼저 해 둔다(TorsoRig.warm, 보이지 않는 snap2 에) —
  // 첫 리그 프레임이 0.2~0.5초 멈춰 220ms 섞기가 그 안에 다 지나가던 것(VB 리뷰 r2 Minor 1). 섞기 시계는 첫 리그 프레임을 그린 뒤부터 센다
  adoptTorso(now) {
    const p = this.pendingTorso;
    if (!p) return false;
    const fade = this.fixedRoom && this.running && !this.reducedMotion?.matches;
    p.torso ||= new TorsoRig(p.img, p.rig, { size: this.m.size });
    const waiting = now - p.at < TORSO_WAIT_MS;
    if (fade && waiting && p.torso.warm(this.motion, this.snap2?.getContext('2d'))) return false;
    if (fade && waiting && !this.quietForSwap(now)) return false;
    this.pendingTorso = null;
    if (fade) this.startFade(FADE_MS, true);
    this.torsoRig = p.torso;
    this.onTorsoReady?.();
    return true;
  }

  // 굳힌 화면을 섞어도 입·눈이 두 겹으로 비치지 않는 때: 말소리가 멎어 쉬는 입이고, 깜박임·표정 바꿔 끼우기 중이 아니며 섞는 동안(FADE_MS)
  // 깜박임이나 감사 몸짓의 눈 감기(굳힌 화면에는 안 그린다)가 없다. 인사 끄덕임 자체는 막지 않는다 — 방에 들어오자마자 하는 인사(1.7초)
  // 동안 아틀라스가 오면 그 끄덕임을 리그로 보여 준다(입은 그 뒤에 말한다)
  quietForSwap(now) {
    if (now < this.talkUntil || this.blink.t0 || this.blink.next - now <= FADE_MS || this.faceSwap) return false;
    const g = this.gestureNow(now), shut = g?.def.shut;
    return !(shut && g.t >= shut[0] - FADE_MS && g.t < shut[1]);
  }

  // 원화를 통째로 바꾸지 않고 배경을 고정한 묶음(manifest.torsoRig.fixedRoom): 포즈 컷·portraitLayer 를 쓰지 않는다
  get fixedRoom() { return !!this.m?.torsoRig?.fixedRoom; }

  // 리그가 그대로 그리는 포즈: 쉬기·듣기·생각, 그리고 묶음이 리그 안 몸짓으로 정한 것(torsoRig.gestures — 솔루미 hello·thanks)
  inRig(pose) { return rigPose(pose) || (!!RIG_GESTURES[pose] && !!this.m?.torsoRig?.gestures?.includes?.(pose)); }

  // 지금 리그 안 인사 몸짓 중이면 { def, t }
  gestureNow(now) {
    const def = this.pose && !rigPose(this.pose) && this.inRig(this.pose) ? RIG_GESTURES[this.pose] : null;
    return def ? { def, t: now - this.poseAt } : null;
  }

  // 표정 패치를 그리는 캔버스(부품 경로는 head 층 캔버스) — 측정 도구가 패치 그리기를 이 캔버스에서도 센다
  get faceCtx() { return this.torsoRig?.headCanvas?.g || null; }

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
    if (img instanceof SheetPic) img.draw(g, x + off.dx, y + off.dy, w, h); // 패치 시트: 같은 원본 픽셀(Task NET)
    else g.drawImage(img, x + off.dx, y + off.dy, w, h, 0, 0, w, h);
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
    const drawn = v => (Object.hasOwn(alias, v) && this.pic('speaking_' + alias[v]) ? alias[v] : v);
    for (const [name, f] of Object.entries(this.m.frames)) {
      const img = this.pic(name); // 컷 그림 또는 패치 시트 자리표(Task NET)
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
          shapes[v] = this.patch(this.pic(source), R.reactionMouth, this.m.frames[source].mouth, sx, sy);
          // 골에 끼우는 조금 작은 입: 같은 그림을 입술 축에서 세로로 줄인다 — 웃는 얼굴처럼 a·e 가 한 장인 묶음에서도 달라 보인다
          if (DIP_VISEMES.includes(v)) shapes[v + DIP] = this.patch(this.pic(source), R.reactionMouth, this.m.frames[source].mouth, sx, sy * DIP_SCALE);
        }
        this.patches.articulation[name] = shapes;
      } else if (f.speakingExpression && R.reactionMouth) {
        // 입모양 표가 없는 묶음(아키): 말할 때는 평소 입모양, 말이 없을 때만 그 표정의 입(웃는 입 · 놀란 입)
        this.patches.mouth['expr:' + name] = this.patch(img, R.reactionMouth, f.mouth);
      }
    }
    for (const v of VISEMES) if (drawn(v) !== v && this.patches.mouth[drawn(v)]) this.patches.mouth[v] = this.patches.mouth[drawn(v)];
    for (const v of DIP_VISEMES) {
      const source = 'speaking_' + drawn(v);
      if (this.pic(source) && this.m.frames[source]) this.patches.mouth[v + DIP] = this.patch(this.pic(source), R.mouth, this.m.frames[source].mouth, 1, DIP_SCALE);
    }
    // 바탕 입(대기 컷)도 한 장으로 둔다: 쉬는 입을 늘 불투명하게 그려, 표정 눈 패치(reactionEyes) 아래 끝에 걸린 그 표정의 입이
    // 다른 입 위에 비치지 않게 한다(M2 경계 측정 — 웃음·놀람 눈 패치의 아래 가장자리가 그 컷의 윗입술을 지난다)
    const rest = this.imgs[this.m.base];
    if (rest) this.patches.mouth.rest = this.patch(rest, R.mouth, this.m.frames[this.m.base].mouth || { dx: 0, dy: 0 });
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
    // 배경 고정 묶음: 리그 안 포즈만 받는다(리그가 아직이거나 동작 줄이기면 쉬는 그림 + 그 포즈의 표정)
    if (this.fixedRoom) { if (name && !this.inRig(name)) name = null; }
    else if (name && !this.imgs[name] && !(useRig && rigPose(name))) name = null;
    const now = performance.now();
    this.poseUntil = hold ? now + hold : 0;
    this.poseAfter = after;
    if (name === this.pose) return true;
    // 정면으로 귀를 기울였다 말할 때는 같은 리그가 계속 움직인다. 이 둘을 겹치면 눈꺼풀이 이중으로 보인다.
    // 배경 고정 묶음은 포즈가 바뀌어도 같은 그림·같은 리그다 — 섞지 않는다(섞으면 움직이는 머리·입이 두 겹으로 비친다)
    const sameRig = this.fixedRoom || (useRig && rigPose(name) && rigPose(this.pose));
    if (!sameRig) this.startFade(fade);
    this.pose = name;
    this.poseAt = now;
    return true;
  }

  setExpression(name, { question = false } = {}) {
    if (!Object.hasOwn(this.exprAlpha, 'blink')) this.pendingExpression = { name, question };
    const next = name && Object.hasOwn(this.exprAlpha, name) && name !== 'blink' ? name : 'idle';
    if (this.expr !== next) {
      this.expr = next;
      this.exprAge = 0;
      if (next === 'laughing') this.reopenEyes = 0;
      // 눈 그림은 깜박여 감긴 동안 바뀐다(update → updateFace). 놀라 뜨는 눈·웃음에 접는 눈은 기다리지 않는다
      else if (!SNAP_FACES.has(next)) this.blinkSoon(performance.now());
      this.variant = this.pickVariant(next);
      this.accentSide = Math.random() < 0.5 ? -1 : 1;
    }
    if (this.motion) this.motion.question = question;
  }

  // 지금 화면에 보이는 그대로를 스냅샷으로 굳힌다. 페이드 도중이면 섞인 상태까지 굳혀서
  // 이어지는 페이드가 튀지 않게 한다. afterDraw: 섞기 시계를 다음 프레임을 다 그린 뒤부터 센다(그 프레임은 굳힌 그림 그대로 —
  // 리그로 넘어가는 첫 프레임처럼 그리기가 길 수 있을 때)
  startFade(ms = FADE_MS, afterDraw = false) {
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
    this.fade = { t0: afterDraw ? null : now, ms: Number.isFinite(ms) && ms > 0 ? ms : FADE_MS };
  }

  fadeAlpha(now) {
    if (this.fade.t0 == null) return 1;
    const p = Math.max(0, Math.min(1, (now - this.fade.t0) / (this.fade.ms || FADE_MS)));
    return 1 - p * p * (3 - 2 * p);
  }

  fadeDone(now) { return this.fade.t0 != null && now - this.fade.t0 >= (this.fade.ms || FADE_MS); }

  // 그린 뒤 굳힌 그림을 섞어 얹는다. 시계가 아직이면(startFade afterDraw) 방금 그린 프레임 끝을 시작으로 삼는다 — 이번 프레임은 굳힌 그림 그대로
  // (rAF 의 now 는 프레임 시작 시각이라 그린 끝 performance.now() 보다 앞이다. 둘 중 늦은 쪽)
  drawFade(g, now) {
    if (!this.fade) return;
    if (this.fade.t0 == null) this.fade.t0 = Math.max(now, performance.now());
    if (this.fadeDone(now)) { this.fade = null; return; }
    g.globalAlpha = this.fadeAlpha(now);
    g.drawImage(this.snap, 0, 0);
    g.globalAlpha = 1;
  }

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

  pickVariant(name, random = Math.random) {
    const n = EXPR_VARIANTS[name] || 1;
    const last = this.lastVariant[name];
    let i = 0;
    if (last !== undefined && n > 1) {
      i = Math.floor(random() * (n - 1));
      if (i >= last) i++;
    }
    this.lastVariant[name] = i;
    return i;
  }

  // 곧 깜박이기: 표정이 바뀔 때·시선을 크게 옮길 때 사람은 자주 깜박인다. 눈 그림이 바뀌는 순간도 눈꺼풀에 가려진다.
  // force(표정의 눈을 바꾸려고): 방금 깜박였어도 BLINK_AGAIN_MS 뒤에 한 번 더(두 번 깜박임), 감고 있는 중이면 그대로 true
  blinkSoon(now, delay = 0, force = false) {
    const b = this.blink;
    if (b.t0) return force;
    if (!force && now - b.last < 600) return false;
    b.next = Math.min(b.next, Math.max(now + delay, force ? b.last + BLINK_AGAIN_MS : -Infinity));
    return true;
  }

  // 깜박임은 감은 그림을 BLINK_MS 동안 그대로 보인다(0 또는 1). 예전에는 0.17초 동안 눈꺼풀 패치를 비쳐 가며 덮어서
  // 뜬 눈과 감은 눈이 반투명하게 두 겹으로 보였다(그 사이 앞머리도 두 겹)
  blinkAlpha(now) {
    const b = this.blink;
    if (!b.t0 && now >= b.next) b.t0 = now;
    if (!b.t0) return 0;
    if (now - b.t0 >= BLINK_MS) {
      b.t0 = 0;
      b.last = now;
      // 가끔 두 번 연달아. 간격은 짧은 쪽이 잦게(1.8~6.4초, 평균 3.5초)
      b.next = now + (Math.random() < 0.15 ? 180 : 1800 + 4600 * Math.random() ** 1.7);
      return 0;
    }
    return 1;
  }

  // 보이는 표정(눈 패치·입 묶음)을 고른 표정(this.expr)으로 옮긴다. 깜박임으로 감긴 프레임에서 바꿔 끼우고(FACE_SWAP_MS 섞기가
  // 감긴 동안 끝난다), 깜박일 수 없으면(놀람·웃음 첫 박자, 깜박임이 FACE_WAIT_BLINK_MS 안에 안 옴) 바로 FACE_SWAP_MS 로 바꾼다.
  // 한 번 바뀌면 FACE_MIN_GAP_MS 동안은 다시 바꾸지 않는다 — 그 사이 고른 표정이 원래대로 돌아오면 아무것도 바뀌지 않는다(A→B→A 없음)
  updateFace(now) {
    if (this.faceSwap && now - this.faceSwap.t0 >= FACE_SWAP_MS) this.faceSwap = null;
    // 리그 안 인사 몸짓 동안은 그 몸짓의 표정(웃는 눈·입)
    const gesture = this.gestureNow(now);
    const want = gesture && Object.hasOwn(this.exprAlpha, gesture.def.face) ? gesture.def.face : this.expr;
    if (want === this.exprShown) this.faceWait = null;
    else if (!this.faceSwap && now - this.faceAt >= FACE_MIN_GAP_MS) {
      if (this.faceWait === null) this.faceWait = now;
      // 감은 눈을 방금(이번 깜박임 안에서) 그렸고, 섞기가 다 끝날 때까지 감겨 있다
      const b = this.blink;
      const hidden = b.t0 && this.blinkShutAt >= b.t0 && now - b.t0 <= BLINK_MS - FACE_SWAP_MS;
      if (hidden || SNAP_FACES.has(want) || now - this.faceWait >= FACE_WAIT_BLINK_MS) {
        this.faceSwap = { from: this.exprShown, t0: now };
        this.exprShown = want;
        this.faceAt = now;
        this.faceWait = null;
      } else this.blinkSoon(now, 0, true);
    }
    const p = this.faceSwap ? Math.min(1, (now - this.faceSwap.t0) / FACE_SWAP_MS) : 1;
    for (const e of Object.keys(this.exprAlpha)) {
      if (e === 'blink') continue;
      this.exprAlpha[e] = (e === this.exprShown ? p : 0) + (this.faceSwap && e === this.faceSwap.from ? 1 - p : 0);
    }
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
    this.clock = now;
    // 입모양: 소리 크기를 알면 소리로 여닫고 벌림(작은 그림/큰 그림)도 소리로, 모양만 정렬. 게이트가 닫히면 null → 바탕 입(말하는 중엔 다문 입)
    const mouth = this.mouth() || null;
    const voice = this.voice ? this.voice(AMP_LEAD) : null;
    const target = this.lips.step(mouth, voice, dt / 1000);
    const closingSoon = !!voice && this.flap.big && DIP_LOOK.some(s => toDb(this.voice(AMP_LEAD + s)?.amp) < GATE.close);
    this.flap.step(target, now, { closingSoon });
    if (this.motion && !this.reducedMotion?.matches) {
      if (this.motion.chart) this.headTurn?.selectTakes(this.motion.chart, now);
      this.motion.step(now, dt, voice?.amp || 0, this.pose);
      // 시선을 옮길 때 셋 중 하나쯤은 깜박인다
      const away = this.motion.gaze.away;
      if (away !== this.gazeAway) {
        this.gazeAway = away;
        if (Math.random() < 0.35) this.blinkSoon(now, 40);
      }
    }
    // 입이 움직이면 곧바로 1, 멈추면 천천히(300ms) 내려간다
    const speaking = Boolean(target) || (this.isPlaying && this.isPlaying());
    this.speakEnv += ((speaking ? 1 : 0) - this.speakEnv) * (1 - Math.exp(-dt / (speaking ? 30 : 300)));
    if (speaking) this.talkUntil = now + TALK_REST_MS;
    this.updateFace(now);
    const ke = 1 - Math.exp(-dt / GESTURE_TAU);
    if (this.motion) {
      // 웃음 첫 박자에는 눈을 접고, 길게 말할 때는 미소를 지으며 다시 눈을 맞춘다(접은 눈 → 뜬 눈도 FACE_SWAP_MS 로 바꿔 끼운다).
      if (this.expr === 'laughing') this.reopenEyes = Math.max(0, Math.min(1, (this.exprAge - 820) / FACE_SWAP_MS));
      const age = this.exprAge;
      let lift = 0, tilt = 0;
      const gesture = this.gestureNow(now);
      if (gesture && !this.reducedMotion?.matches) {
        // 리그 안 인사(손 없이): 인사 끄덕임·감사 숙임. 그동안 표정 몸짓은 쉰다
        ({ lift, tilt } = gesture.def.move(gesture.t, this.accentSide));
      } else if (!this.motion.confirming && !this.reducedMotion?.matches) {
        const v = this.variant, side = this.accentSide, e = this.expr;
        if (e === 'surprised') {
          const hit = ease(age / 100) * (1 - ease((age - 150) / 450));
          if (v === 0) lift = -0.009 * hit;
          else { lift = -0.006 * hit; tilt = -0.010 * side * hit; }      // 움찔하며 고개가 옆으로 빠진다
        } else if (e === 'laughing') {
          if (v === 0) lift = 0.006 * Math.sin(Math.min(1, age / 440) * Math.PI * 2);
          else {                                                       // 두 번 들썩이며 한쪽으로 기운다
            const k = Math.min(1, age / 760);
            lift = 0.004 * Math.sin(k * Math.PI * 4);
            tilt = 0.012 * side * Math.sin(k * Math.PI);
          }
        } else if (e === 'happy') {
          const k = Math.min(1, age / 620);
          if (v === 0) lift = 0.0035 * Math.sin(k * Math.PI);            // 작게 끄덕
          else if (v === 1) tilt = 0.011 * side * Math.sin(k * Math.PI); // 미소 지으며 갸웃
        } else if (e === 'empathy' || e === 'apology') {
          const k = ease(age / 500);                                     // 고개를 조금 숙인 채로(문장 동안)
          lift = (v === 0 ? 0.004 : 0.003) * k;
          if (v === 1) tilt = 0.009 * side * k;
        } else if (e === 'confused') {
          const k = ease(age / 400);
          tilt = 0.012 * side * k;
          if (v === 1) lift = -0.002 * k;
        }
      }
      this.reactionLift += (lift - this.reactionLift) * ke;
      this.motion.accentTilt += (tilt - this.motion.accentTilt) * ke;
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
      patches = this.eyeSpots().map((e) => gazeEye(this.pic(name), ...e, offset.dx, offset.dy));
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
      // 깜박임은 감은 그림 한 장(불투명). 놀라 크게 뜬 처음과 웃음에 접은 눈 위에는 깜박이지 않는다
      const wide = (this.exprAlpha.surprised || 0) >= 0.5;
      const startled = wide && this.expr === 'surprised' && this.exprAge < STARTLE_MS;
      const folded = laugh - reopened >= 0.5;
      // 감사 숙임 동안은 눈을 감는다(깜박임 그림 그대로 — 두 겹 눈 없이)
      const shut = this.gestureNow(now)?.def.shut, t = now - this.poseAt;
      if ((this.blinkAlpha(now) >= 1 || (shut && t >= shut[0] && t < shut[1])) && !startled && !folded) {
        this.drawPatch(g, (wide && this.patches.startledBlink) || this.patches.eyes.blink, 1);
        this.blinkShutAt = now;
      }
    }
    this.drawMouth(g);
  }

  // 지금 보일 입 그림 한 장: 보이는 표정의 입 묶음에서 MouthFlap 이 고른 그림('rest' · 'm' · 'a' …)
  mouthPatch(face, pic, talking) {
    const shapes = this.patches.articulation[face];
    const own = this.patches.mouth['expr:' + face];
    const rest = this.patches.mouth.rest;
    if (pic === 'rest') {
      if (!talking && own) return own;         // 쉬는 입: 그 표정의 입(웃는 입 · 놀란 입)
      return shapes ? shapes.m : rest;         // 말하는 중 다문 입: 그 표정의 다문 입술, 표정 입모양이 없으면 바탕 입
    }
    const plain = pic.endsWith(DIP) ? pic.slice(0, -DIP.length) : pic; // 작게 끼울 그림이 없는 묶음은 그 모음의 그림 그대로
    if (shapes) return shapes[pic] || shapes[plain] || shapes.m;
    return this.patches.mouth[pic] || this.patches.mouth[plain] || rest;
  }

  drawMouth(g) {
    // 입은 늘 한 장을 불투명하게 — 벌림은 투명도가 아니라 그림(작은 입 · 큰 입)으로, 바꿈은 그 프레임에 끝난다(tk-mouth.js).
    // 표정을 바꿔 끼우는 FACE_SWAP_MS 동안에도 입 묶음은 가운데에서 한 번에 바꾼다(입 두 장을 섞지 않는다)
    const swap = this.faceSwap;
    const face = swap && this.clock - swap.t0 < FACE_SWAP_MS / 2 ? swap.from : this.exprShown;
    const pic = this.flap.pic;
    let p = this.mouthPatch(face, pic, this.clock < this.talkUntil);
    // 표정이 바뀌어 입 묶음이 바뀔 때도 한 장은 MouthFlap 의 머묾(66ms · ㅁ 이 오가면 50ms)만큼 둔다 — 입이 한 프레임만 보였다 바뀌지 않게
    const last = this.mouthShown;
    if (last && p !== last.p && this.clock - last.at < holdBefore(last.pic, pic, this.flap.o)) p = last.p;
    else if (!last || p !== last.p) this.mouthShown = { p, pic, at: this.clock };
    this.drawPatch(g, p, 1);
  }

  drawScene(g, now, still = false) {
    // 배경 고정 묶음: 리그가 아직이거나(아틀라스를 받는 중·saveData) 동작 줄이기면 쉬는 그림 한 장 + 표정 패치
    const order = !!this.torsoRig?.order && !!this.motion && !this.reducedMotion?.matches;
    if (this.fixedRoom && !order) {
      g.drawImage(this.imgs[this.m.base], 0, 0);
      this.drawFace(g, now, still);
      return;
    }
    if (order && this.inRig(this.pose)) {
      // 부품 경로(torsoRig.order): 방은 그대로, 몸통·머리·다발만 움직인다. 표정 패치는 head 층 안에 잘라 넣는다(tk-torso.js draw)
      this.torsoRig.draw(g, this.motion, this.reactionLift, ctx => this.drawFace(ctx, now, still));
      return;
    }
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
    if (this.pendingTorso) this.adoptTorso(now);
    const g = this.ctx;
    const S = this.canvas.width;
    // 도중에 동작 줄이기를 켜면 아래의 2D 그림으로 넘어간다 — 겹친 캔버스를 숨기지 않으면 마지막 장면이 굳은 채 덮고 있다(검수 11-26)
    if (this.puppet && this.reducedMotion?.matches) this.puppet.view.style.visibility = 'hidden';
    if (this.puppet && !this.reducedMotion?.matches) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
      this.drawScene(g, now);
      this.drawFade(g, now);
      const { rig, gl, view } = this.puppet;
      const moved = rig.pose(this.motion, { now, dt, lift: this.reactionLift, pose: this.pose, expr: this.expr, exprAge: this.exprAge, variant: this.variant });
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
    // 층을 캔버스 밖까지 늘여 둔 묶음은 확대하지 않는다(torsoRig.zoom 1 — 원화 구도 그대로)
    const s = this.motion ? (this.m.torsoRig?.zoom ?? 1.012) : 1.012 + 0.0045 * Math.sin(ph);
    const dy = this.motion ? 0 : 2.4 * Math.sin(ph + 0.8);
    // 위아래 가장자리가 항상 덮이도록 세로 이동을 [(1-s)·S, 0] 안에 묶는다
    const ty = Math.min(0, Math.max((1 - s) * S, (1 - s) * S * 0.92 + dy));
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.clearRect(0, 0, S, S);
    g.setTransform(s, 0, 0, s, (1 - s) * S * 0.5, ty);
    this.drawScene(g, now);
    this.drawFade(g, now);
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
