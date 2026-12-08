#!/usr/bin/env node
// 솔루미 프레임(scripts/character/raw/*.png, Codex image_gen 정사각) → 웹용 JPEG 1024 + manifest.json (public/img/solumi/)
// 아키 agent-id-lounge/character/build-assets.mjs 를 옮겨 솔루미용으로 고친 것(손바닥 홀로그램 포즈는 뺐다).
// 움직이는 방식은 아키와 같다(tk-avatar.js + tk-puppet.js):
//   대기 컷(idle) 위에 입·눈 영역만 페더 타원으로 얹고, 포즈 컷은 통째로 크로스페이드한다.
//   입·눈 컷은 "대기 컷과 정말 달라진 곳"만 남기고 나머지는 대기 컷 픽셀로 바꿔 저장한다(앞머리 일렁임 방지),
//   패치 타원은 그 달라진 곳에서 자동으로 맞춘다.
//   웃음(happy)·놀람(surprised)은 손 없이 눈·눈썹·입만 바꾼 반응 표정 컷이다(speakingExpression — 말하는 얼굴에 바로 얹는다).
//
//   node scripts/character/build-assets.mjs        (프레임 만들기: scripts/character/src/gen.sh)
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const RAW = path.join(HERE, 'raw');
const OUT = path.join(ROOT, 'public/img/solumi');
const FFMPEG = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
const FFPROBE = fs.existsSync('/opt/homebrew/bin/ffprobe') ? '/opt/homebrew/bin/ffprobe' : 'ffprobe';
const SIZE = 1024; // 웹용 한 변

// 구도: 지시문은 "눈 37% · 입 50%" 였는데 고른 대기 컷(raw/idle.png = idle-a)은 눈 31.7% · 입 41% 로 나왔다(얼굴이 작고 위쪽).
// 모든 컷을 같은 정사각으로 잘라 지시한 구도에 맞춘다: 원본 1254 에서 (142, 24) 부터 한 변 1006 → 웹용 1024(거의 1:1).
// 정수리는 그림 안에 남고(위 여백 약 10px), 눈 37.2% · 입 48.6% 가 된다. raw/ 는 자르지 않은 원본 그대로 둔다(코르셋까지 보이는 전체 디자인).
const CROP = { raw: 1254, x: 142, y: 24, side: 1006 };

// 아래 자리 값은 모두 웹용 1024 격자(잘라 낸 뒤) 기준이다. 2026-12-07 대기 컷을 격자로 잼:
// 눈썹 y≈300(오른쪽)·345(왼쪽, 앞머리 아래), 홍채 가운데 (427,390)·(602,372) — 고개가 그림 오른쪽 위로 약 6° 기울었다,
// 코끝 (522,448), 입 x 495~565 · y≈498, 턱 끝 (540,580), 귀걸이 (380,520~550)·(685,480~540), 깃 y 590~650, 어깨 위 y≈700.
const MEASURED = {
  face: { x0: 330, y0: 285, x1: 720, y1: 600 }, // 눈썹 위 ~ 턱 아래(얼굴 어긋남을 재는 칸)
  splitY: 472, // 코끝과 윗입술 사이 — 위는 눈, 아래는 입
  eyeCore: { x0: 360, y0: 330, x1: 690, y1: 430 }, // 눈 덩어리 무게중심이 있어야 할 곳
  mouthCore: { x0: 480, y0: 472, x1: 580, y1: 545 }, // 입 덩어리 무게중심이 있어야 할 곳(귀걸이 덩어리는 x 가 밖이라 버려진다)
  reactEyeCore: { x0: 360, y0: 290, x1: 690, y1: 440 }, // 놀라 올라간 눈썹까지
  reactMouthCore: { x0: 470, y0: 465, x1: 590, y1: 560 }, // 크게 벌린 입까지
  avatar: [335, 235, 380], // 대화 목록용 얼굴 그림: [x, y, 한 변]
};

// 이름 → 역할(아키와 같다). viseme·eyes 는 대기 컷 위에 패치로 올리고, pose 는 통째로 크로스페이드한다.
const ROLES = {
  idle: 'base',
  speaking_a: 'viseme', speaking_i: 'viseme', speaking_u: 'viseme',
  speaking_e: 'viseme', speaking_o: 'viseme', speaking_m: 'viseme',
  blink: 'eyes',
  happy: 'pose', surprised: 'pose', // 반응 표정(SPEAKING) — 아래
  listening: 'pose', thinking: 'pose', hello: 'pose',
  thanks: 'pose', // 구매 완료: 두 손을 가슴 앞에 모으고 고개를 살짝 숙인 감사 인사
};
// 말하는 얼굴에 바로 얹는 반응 표정: 손 없이 눈·눈썹·입만 바꾼 컷이다.
// 대기 컷 위에 "달라진 눈 둘레 + 달라진 입"만 남겨 저장하고, manifest 에 speakingExpression 으로 표시한다(tk-avatar.js 가 눈·입 패치로 쓴다).
const SPEAKING = new Set(['happy', 'surprised']);

// 그물망으로 휘어 움직이는 설정(tk-puppet.js PUPPET_DEFAULTS 와 같은 뜻, 그림 한 변 = 1). 대기 컷을 격자로 잰 값.
// 솔루미는 더듬이(ahoge)·흔들리는 리본이 없다 → 두 무게는 0 이 되게(뿌리 v 0 · 반폭 아주 작게) 둔다.
const PUPPET = {
  grid: 40,
  neck: [0.522, 0.615], // 턱 끝(.566) 조금 아래
  waist: [0.52, 0.97], // 그림 아래 끝이 가슴이라 몸이 기우는 축은 맨 아래
  chin: 0.565,
  shoulder: 0.69,
  face: [0.513, 0.44, 0.12, 0.15],
  hairLeft: [0.34, 0.15],
  hairRight: [0.69, 0.88],
  hairTop: 0.45,
  hairFull: 0.8,
  ahoge: [0.5, 0, 0.001],
  ribbon: [0.5, -1, 0.001, 0.001],
  gain: { head: 1.35, breath: 1.35, yaw: 15, pitch: 9 },
  // 시선 따라 홍채를 옮길 자리(1024 px): [가운데 x, y, 반폭, 반높이, 기울기]. 오른쪽 눈은 고개 기울기만큼 비스듬하다
  eyes: [[427, 390, 32, 20, 0.02], [602, 372, 32, 20, -0.18]],
  // 터치 부위를 재는 얼굴 잣대(tk-touch.js)
  marks: { x: 0.514, eyeY: 0.372, mouthY: 0.486 },
};

// 표정을 지은 채 말할 때의 입모양(tk-avatar.js buildPatches): [쓸 컷, 가로, 세로 배율]. 웃을 때 '아·에'는 웃는 입, 놀랐을 때 '오·우'는 놀란 입
const REACTION_VISEMES = {
  happy: { a: ['happy', 1, 1], e: ['happy', 1, 1] },
  surprised: { o: ['surprised', 1, 1], u: ['surprised', 1, 1] },
};

let S = CROP.side; // 잘라 낸 원본 한 변
let MEASURE = 627; // 얼굴 어긋남은 절반 해상도 회색조로 잰다
const g = (v) => Math.round((v * S) / SIZE); // 1024 격자 → 원본 픽셀
const gb = (b) => ({ x0: g(b.x0), y0: g(b.y0), x1: g(b.x1), y1: g(b.y1) });
const r = (v) => Math.max(1, Math.round((v * CROP.raw) / 1254)); // 아키(원본 1254)에서 정한 픽셀 반지름 — 자르기만 하고 크기는 그대로라 원본 해상도 기준

function sh(cmd, args, input = null) {
  return execFileSync(cmd, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], input: input || undefined, maxBuffer: 1 << 30 });
}
const probe = (file) => String(sh(FFPROBE, ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file])).trim().split(',').map(Number);
// 원본은 모두 CROP.raw 정사각이어야 하고, 읽을 때 CROP 으로 잘라 한 변 S(= CROP.side) 로 쓴다
const cropFilter = () => `crop=${CROP.side}:${CROP.side}:${CROP.x}:${CROP.y}`;
const checkRaw = (file) => {
  const [w, h] = probe(file);
  if (w !== CROP.raw || h !== CROP.raw) throw new Error(`${path.basename(file)}: ${w}x${h} — 원본은 ${CROP.raw}x${CROP.raw} 이어야 한다(CROP 기준)`);
};
const rgb = (file) => {
  checkRaw(file);
  return sh(FFMPEG, ['-loglevel', 'error', '-i', file, '-vf', cropFilter(), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
};
const writeJpeg = (buf, out) => sh(FFMPEG, ['-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${S}x${S}`, '-i', '-', '-vf', `scale=${SIZE}:${SIZE}:flags=lanczos`, '-q:v', '3', out], buf);

// ---------- 달라진 곳만 남기기 ----------
// 가로·세로로 나눠 도는 상자 흐림(반지름 r, 가장자리는 가장자리 값으로)
function boxBlur(src, rad) {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const n = 2 * rad + 1;
  for (let y = 0; y < S; y++) {
    const row = y * S;
    let sum = 0;
    for (let k = -rad; k <= rad; k++) sum += src[row + Math.min(S - 1, Math.max(0, k))];
    for (let x = 0; x < S; x++) {
      tmp[row + x] = sum / n;
      sum += src[row + Math.min(S - 1, x + rad + 1)] - src[row + Math.max(0, x - rad)];
    }
  }
  for (let x = 0; x < S; x++) {
    let sum = 0;
    for (let k = -rad; k <= rad; k++) sum += tmp[Math.min(S - 1, Math.max(0, k)) * S + x];
    for (let y = 0; y < S; y++) {
      out[y * S + x] = sum / n;
      sum += tmp[Math.min(S - 1, y + rad + 1) * S + x] - tmp[Math.max(0, y - rad) * S + x];
    }
  }
  return out;
}
// 대기 컷과 "정말" 달라진 곳(zone 안에서만): 차이 → 흐림 → 문턱 → 가는 선(머리카락 한 올) 지우기. 0/1 마스크.
// 문턱 26: 그림 모델은 안 고친 곳도 조금씩 다르게 그린다(아키 2026-11-20 측정: 흐린 차이 중앙값 8 · 95% 20~24 · 안 고친 영역 최대 35~38).
// 진짜로 바뀐 곳은 40 넘게 차이 난다(입 66~110, 눈 91~203). 그 사이를 문턱으로 잡고, 남은 작은 점은 가는 선 지우기에서 사라진다.
function strongMask(base, img, zone, threshold = 26) {
  const d = new Float32Array(S * S);
  for (let y = zone.y0; y < zone.y1; y++) {
    for (let x = zone.x0; x < zone.x1; x++) {
      const i = (y * S + x) * 3;
      d[y * S + x] = Math.max(Math.abs(base[i] - img[i]), Math.abs(base[i + 1] - img[i + 1]), Math.abs(base[i + 2] - img[i + 2]));
    }
  }
  const b = boxBlur(boxBlur(d, r(4)), r(4));
  const m = new Float32Array(S * S);
  for (let i = 0; i < m.length; i++) m[i] = b[i] > threshold ? 1 : 0;
  const er = boxBlur(m, r(3));
  for (let i = 0; i < m.length; i++) m[i] = er[i] > 0.8 ? 1 : 0;
  return m;
}
// 이어진 덩어리 가운데 무게중심이 core 안에 있고 넓이가 minArea 이상인 것들(픽셀 목록, 큰 것부터)
function blobsNear(mask, core, minArea = 120) {
  const out = [];
  const seen = new Uint8Array(S * S);
  const stack = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const pix = [];
    let sx = 0;
    let sy = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const p = stack.pop();
      pix.push(p);
      const x = p % S;
      const y = (p - x) / S;
      sx += x;
      sy += y;
      if (x > 0 && mask[p - 1] && !seen[p - 1]) (seen[p - 1] = 1), stack.push(p - 1);
      if (x < S - 1 && mask[p + 1] && !seen[p + 1]) (seen[p + 1] = 1), stack.push(p + 1);
      if (y > 0 && mask[p - S] && !seen[p - S]) (seen[p - S] = 1), stack.push(p - S);
      if (y < S - 1 && mask[p + S] && !seen[p + S]) (seen[p + S] = 1), stack.push(p + S);
    }
    const cx = sx / pix.length;
    const cy = sy / pix.length;
    if (pix.length >= minArea && cx >= core.x0 && cx <= core.x1 && cy >= core.y0 && cy <= core.y1) out.push(pix);
  }
  return out.sort((a, b) => b.length - a.length);
}
const paint = (blobs) => {
  const m = new Float32Array(S * S);
  for (const pix of blobs) for (const p of pix) m[p] = 1;
  return m;
};
const keepNear = (mask, core, minArea) => paint(blobsNear(mask, core, minArea));
const orMask = (a, b) => {
  if (!a) return b;
  for (let i = 0; i < a.length; i++) if (b[i]) a[i] = 1;
  return a;
};
// 마스크를 rad 픽셀쯤 넓히고(문턱 아래로 살짝 바뀐 둘레까지 덮게) 가장자리를 부드럽게 → { alpha, box }
function grow(mask, rad) {
  const m = new Float32Array(S * S);
  const di = boxBlur(mask, rad);
  const box = { x0: S, y0: S, x1: 0, y1: 0, area: 0 };
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const on = di[y * S + x] > 0.02;
      m[y * S + x] = on ? 1 : 0;
      if (!on) continue;
      box.area++;
      if (x < box.x0) box.x0 = x;
      if (x > box.x1) box.x1 = x;
      if (y < box.y0) box.y0 = y;
      if (y > box.y1) box.y1 = y;
    }
  }
  return { alpha: boxBlur(boxBlur(m, r(6)), r(6)), box: box.area ? box : null };
}
function composite(base, img, alphas) {
  const out = Buffer.from(base);
  for (let p = 0; p < S * S; p++) {
    let a = 0;
    for (const al of alphas) if (al[p] > a) a = al[p];
    if (a <= 0.001) continue;
    const i = p * 3;
    for (let c = 0; c < 3; c++) out[i + c] = Math.round(base[i + c] * (1 - a) + img[i + c] * a);
  }
  return out;
}
const union = (a, b) => (!a ? b : !b ? a : { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
// 상자를 다 품는 타원. tk-avatar.js patch(): 불투명한 안쪽 타원 = 바깥 타원 × (1 − feather / min(rx, ry)) → 안쪽이 상자를 품게 키운다
// k: 상자 반폭 대비 안쪽 타원 반지름. √2 = 상자 네 귀까지 다 품음(기본). 눈처럼 덩어리 자체가 타원 꼴이면 1.2 쯤으로 줄여도 된다
function fitEllipse(box, feather, pad = 14, k = Math.SQRT2) {
  const w = box.x1 - box.x0 + 2 * pad;
  const h = box.y1 - box.y0 + 2 * pad;
  const rxCore = (w / 2) * k;
  const ryCore = (h / 2) * k;
  const s = 1 + feather / Math.min(rxCore, ryCore);
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  const rx = Math.min(rxCore * s, cx, S - cx);
  const ry = Math.min(ryCore * s, cy, S - cy);
  return { cx, cy, rx, ry, feather };
}

// ---------- 포즈 컷 가장자리 ----------
// 포즈 컷은 통째로 크로스페이드한다. 그림 모델이 배경 가장자리(빛망울)를 조금씩 다르게 그려서 바뀔 때 깜빡일 수 있어,
// 맨 가장자리는 대기 컷 것을 쓴다(캐릭터 머리카락이 닿지 않는 바깥쪽만, 경계는 부드럽게). 아키 1254 기준 30 · 50 px.
function edgeBlend(base, img) {
  const left = r(30);
  const right = S - 1 - r(30);
  const ramp = r(50);
  const out = Buffer.alloc(img.length);
  for (let x = 0; x < S; x++) {
    const m = Math.max(0, Math.min(1, (x - left) / ramp, (right - x) / ramp));
    for (let y = 0; y < S; y++) {
      const i = (y * S + x) * 3;
      for (let c = 0; c < 3; c++) out[i + c] = Math.round(base[i + c] * (1 - m) + img[i + c] * m);
    }
  }
  return out;
}

// ---------- 얼굴 어긋남 재기(확인용) ----------
const gray = (file) => sh(FFMPEG, ['-loglevel', 'error', '-i', file, '-vf', `${cropFilter()},scale=${MEASURE}:${MEASURE},format=gray`, '-f', 'rawvideo', '-']);
function bestShift(base, img, [x0, y0, x1, y1], R = 16) {
  const W = MEASURE;
  let best = { e: Infinity, dx: 0, dy: 0 };
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      let e = 0;
      for (let y = y0; y < y1; y += 2) {
        const yy = y + dy;
        if (yy < 0 || yy >= W) {
          e = Infinity;
          break;
        }
        for (let x = x0; x < x1; x += 2) {
          const d = base[y * W + x] - img[yy * W + x + dx];
          e += d * d;
        }
      }
      if (e < best.e) best = { e, dx, dy };
    }
  }
  const n = Math.ceil((x1 - x0) / 2) * Math.ceil((y1 - y0) / 2);
  return { dx: best.dx, dy: best.dy, rms: Math.sqrt(best.e / n) };
}

function main() {
  const missing = Object.keys(ROLES).filter((n) => !fs.existsSync(path.join(RAW, `${n}.png`)));
  if (missing.length) throw new Error(`프레임이 모자람: ${missing.join(', ')} (scripts/character/src/gen.sh 로 만든다)`);
  const baseFile = path.join(RAW, 'idle.png');
  checkRaw(baseFile);
  S = CROP.side;
  MEASURE = Math.round(S / 2);
  const K = SIZE / S;
  const FACE = gb(MEASURED.face);
  const SPLIT_Y = g(MEASURED.splitY);
  const EYE_ZONE = { x0: FACE.x0, y0: FACE.y0, x1: FACE.x1, y1: SPLIT_Y };
  const MOUTH_ZONE = { x0: FACE.x0, y0: SPLIT_Y, x1: FACE.x1, y1: FACE.y1 };
  const EYE_CORE = gb(MEASURED.eyeCore);
  const MOUTH_CORE = gb(MEASURED.mouthCore);
  const REACT_EYE_CORE = gb(MEASURED.reactEyeCore);
  const REACT_MOUTH_CORE = gb(MEASURED.reactMouthCore);
  const FEATHER = { mouth: r(18), eyes: r(28), lids: r(16) };

  fs.mkdirSync(OUT, { recursive: true });
  const base = rgb(baseFile);
  const baseGray = gray(baseFile);
  const half = (v) => Math.round((v * MEASURE) / S);
  const faceRect = [half(FACE.x0), half(FACE.y0), half(FACE.x1), half(FACE.y1)];
  const px = SIZE / MEASURE; // 절반 해상도 픽셀 → 출력 픽셀
  const frames = {};
  const boxes = { mouth: null, eyes: null, lids: null, reactEyes: null, reactMouth: null };
  const b = (x) => (x ? `${x.x0},${x.y0}–${x.x1},${x.y1}` : '없음');
  const report = [];

  // 입: 여섯 입모양이 대기 컷과 크게 달라진 곳을 모두 합쳐 마스크 하나로 쓴다(모든 입 컷에 같은 마스크 → 다문 입 'm' 처럼 조금만 바뀐 컷도 빠짐없이,
  // 패치끼리 가장자리도 같다). 입 둘레는 살이라 넉넉히(20px) 넓혀도 일렁이지 않는다.
  const patchImgs = {};
  let mouthStrong = null;
  for (const [name, role] of Object.entries(ROLES)) {
    if (role !== 'viseme' && role !== 'eyes') continue;
    patchImgs[name] = rgb(path.join(RAW, `${name}.png`));
    if (role === 'viseme') mouthStrong = orMask(mouthStrong, keepNear(strongMask(base, patchImgs[name], MOUTH_ZONE), MOUTH_CORE));
  }
  const mouthMask = grow(mouthStrong, r(20));
  if (!mouthMask.box) throw new Error('입모양 컷들이 대기 컷과 달라진 곳이 없음');
  boxes.mouth = mouthMask.box;
  console.log(`원본 ${S}px · 입 마스크(여섯 입모양 합침) ${b(mouthMask.box)}`);

  const shifted = (name, shift) => {
    if (Math.abs(shift.dx) > 1 || Math.abs(shift.dy) > 1) throw new Error(`${name}: 얼굴이 대기 컷과 ${shift.dx}, ${shift.dy} 만큼 어긋남 — 이 컷을 다시 만든다`);
  };
  for (const [name, role] of Object.entries(ROLES)) {
    const file = path.join(RAW, `${name}.png`);
    const outFile = `${name}.jpg`;
    const shift = role === 'base' ? { dx: 0, dy: 0, rms: 0 } : bestShift(baseGray, gray(file), faceRect);
    const off = { dx: +(shift.dx * px).toFixed(1), dy: +(shift.dy * px).toFixed(1), rms: +shift.rms.toFixed(1) };
    let note = '';
    if (role === 'base') writeJpeg(base, path.join(OUT, outFile));
    else if (SPEAKING.has(name)) {
      shifted(name, shift);
      const img = rgb(file);
      const eyes = grow(paint(blobsNear(strongMask(base, img, EYE_ZONE), REACT_EYE_CORE)), r(16));
      const mouthBlobs = blobsNear(strongMask(base, img, MOUTH_ZONE), REACT_MOUTH_CORE);
      if (!eyes.box || !mouthBlobs.length) throw new Error(`${name}: 눈이나 입이 대기 컷과 달라진 곳이 없음`);
      // 입은 여섯 입모양 마스크와 합친다: 놀란 '오' 입처럼 대기 컷의 웃는 입선보다 좁으면, 지워진 입꼬리 선(가는 선이라 문턱에서 빠진다)이
      // 대기 컷 그대로 남아 '오' 양옆에 입꼬리가 보였다(12-07 캡처). 입모양 마스크는 대기 입선을 다 덮는다
      const mouth = grow(orMask(paint(mouthBlobs), mouthStrong), r(18));
      writeJpeg(composite(base, img, [eyes.alpha, mouth.alpha]), path.join(OUT, outFile));
      boxes.reactEyes = union(boxes.reactEyes, eyes.box);
      boxes.reactMouth = union(boxes.reactMouth, mouth.box);
      note = ` 반응 표정: 눈 ${b(eyes.box)} · 입 ${b(mouth.box)}`;
      off.dx = 0;
      off.dy = 0;
    } else if (role === 'pose') writeJpeg(edgeBlend(base, rgb(file)), path.join(OUT, outFile));
    else {
      // 입·눈 컷: 얼굴이 대기 컷과 같은 자리여야 달라진 곳만 남길 수 있다(고친 컷이라 보통 0)
      shifted(name, shift);
      const img = patchImgs[name];
      if (role === 'viseme') {
        writeJpeg(composite(base, img, [mouthMask.alpha]), path.join(OUT, outFile));
        note = ' 입 마스크';
      } else {
        // 깜빡임은 눈 두 개만(가장 큰 덩어리 둘), 눈마다 작은 타원으로. 눈썹까지 덮으면 표정을 짓고 있을 때 깜빡일 때마다 눈썹이 대기 컷으로 돌아간다
        const strong = strongMask(base, img, EYE_ZONE);
        const two = blobsNear(strong, EYE_CORE).slice(0, 2).map((pix) => grow(paint([pix]), r(12)));
        if (two.length < 2) throw new Error(`${name}: 눈 두 개를 못 찾음`);
        writeJpeg(composite(base, img, two.map((e) => e.alpha)), path.join(OUT, outFile));
        boxes.lids = two.map((e) => e.box).sort((p, q) => p.x0 - q.x0);
        for (const e of two) boxes.eyes = union(boxes.eyes, e.box);
        note = ` 눈꺼풀 ${boxes.lids.map(b).join(' · ')}`;
      }
      // 달라진 곳만 남겼으니 패치는 대기 컷과 정확히 겹친다
      off.dx = 0;
      off.dy = 0;
    }
    const extra = SPEAKING.has(name) ? { speakingExpression: true } : {};
    frames[name] = { file: outFile, role, ...extra, face: { ...off }, mouth: { ...off }, eyes: { ...off } };
    const line = `${name.padEnd(12)} ${role.padEnd(6)} 어긋남 ${shift.dx},${shift.dy} rms ${shift.rms.toFixed(1)}${note}`;
    report.push(line);
    process.stdout.write(line + '\n');
  }

  const scale = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +(v * K).toFixed(1)]));
  // 눈꺼풀은 눈마다 타원 하나씩(목록) — tk-avatar.js 가 목록이면 차례로 얹는다
  const regions = {
    mouth: fitEllipse(boxes.mouth, FEATHER.mouth, r(14)), eyes: fitEllipse(boxes.eyes, FEATHER.eyes, r(14)), lids: boxes.lids.map((x) => fitEllipse(x, FEATHER.lids, 0, 1.15)),
    reactionEyes: fitEllipse(boxes.reactEyes, FEATHER.eyes, r(14)), reactionMouth: fitEllipse(boxes.reactMouth, FEATHER.mouth, r(14)),
  };
  // v: 프레임 내용이 바뀌면 바뀌는 표시. 그림을 캐시해도 다시 만든 날 예전 그림이 새 자리표와 섞이지 않게 주소에 붙인다(tk-avatar.js)
  const hv = crypto.createHash('sha1');
  for (const f of Object.values(frames)) hv.update(fs.readFileSync(path.join(OUT, f.file)));
  const manifest = {
    v: hv.digest('hex').slice(0, 8), size: SIZE, base: 'idle',
    regions: { mouth: scale(regions.mouth), eyes: scale(regions.eyes), lids: regions.lids.map(scale), reactionEyes: scale(regions.reactionEyes), reactionMouth: scale(regions.reactionMouth) },
    puppet: PUPPET,
    reactionVisemes: REACTION_VISEMES,
    frames,
  };
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');
  console.log(`영역(1024): ${JSON.stringify(manifest.regions)}`);

  // 대화 목록용 얼굴(256·128)
  const [ax, ay, aside] = MEASURED.avatar.map(g);
  const crop = (src, size, out) => sh(FFMPEG, ['-loglevel', 'error', '-y', '-i', src, '-vf', `${cropFilter()},crop=${aside}:${aside}:${ax}:${ay},scale=${size}:${size}:flags=lanczos`, out]);
  crop(baseFile, 256, path.join(OUT, 'face.png'));
  crop(baseFile, 128, path.join(OUT, 'face-128.png'));

  const bytes = (d) => fs.readdirSync(d).reduce((a, f) => a + (fs.statSync(path.join(d, f)).isFile() ? fs.statSync(path.join(d, f)).size : 0), 0);
  console.log(`\n${Object.keys(frames).length} frames → ${path.relative(ROOT, OUT)} (${(bytes(OUT) / 1e6).toFixed(2)} MB)`);
  return { manifest, report };
}

main();
