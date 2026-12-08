#!/usr/bin/env node
// 입·눈 패치 시트 만들기 (Task NET, 2026-12-08) — 느린 망에서 첫 화면을 빨리 띄우려고.
//
//   node scripts/build-patch-sheet.mjs [그림 폴더, 기본 public/img/solumi]
//
// 엔진(src/web/avatar/tk-avatar.js)은 입·눈 컷(입 6 · 깜박임 · 웃음 · 놀람, 장당 약 213 KB)에서 입·눈 둘레의 작은 사각형만 잘라
// 쓰는데, 예전에는 컷 전체를 받았다. 이 스크립트는
//   1. 엔진의 buildPatches · eyeDirection 을 가짜 캔버스로 돌려, 컷마다 drawImage 가 읽는 원본 사각형을 모은다(엔진과 같은 한 원천 —
//      규칙을 따로 베끼지 않는다).
//   2. 사각형마다 둘레 2px 를 더하고(소수 좌표로 그려도 이웃 픽셀이 원본과 같게), 겹치거나 닿는 것은 합친 뒤 선반 쌓기로 한 장에 놓는다.
//   3. scripts/patch-sheet.py(Pillow)가 JPEG 를 풀어 그 사각형을 그대로 옮기고 무손실 WebP 로 저장한다. 다시 읽어 픽셀이 같은지 본다.
//      Chrome 과 Pillow 의 JPEG 풀이는 솔루미 컷에서 픽셀까지 같다(Task NET 에서 확인) — 시트 길과 컷 길의 패치가 같은지는
//      test/patch-sheet.test.mjs(좌표)와 test/e2e/loading.spec.mjs(헤드리스 Chrome 픽셀)가 본다.
//   4. manifest.json 에 patchSheet = { file, version, bytes, size: [폭, 높이], rects: { 컷: [[원본 x, y, 폭, 높이, 시트 x, 시트 y], …] } }
//      를 적는다(다른 칸은 그대로). 바탕 컷(idle)은 첫 그림이라 전체를 받으므로 시트에 넣지 않는다.
// 컷 그림이나 manifest 의 regions · puppet.eyes · reactionVisemes 를 바꾸면 다시 돌린다(시험이 어긋남을 잡는다).
// 파이썬: PYTHON 환경 변수, 없으면 ~/.hermes/hermes-agent/venv/bin/python(Pillow + numpy), 그것도 없으면 python3.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const SHEET_FILE = 'patches.webp';
export const MARGIN = 2;

// ---- 1. 엔진이 읽는 사각형 ------------------------------------------------------------------------------------------

function fakeContext(canvas, log) {
  const grad = { addColorStop() {} };
  const pixels = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(1, w * h) * 4) });
  return {
    canvas,
    globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: '#000',
    drawImage(img, ...a) {
      if (!img?.__cut) return;
      if (a.length === 8) log(img.__cut, a[0], a[1], a[2], a[3]);
      else if (a.length === 2) log(img.__cut, -a[0], -a[1], canvas.width, canvas.height); // 그림 전체를 (dx, dy) 에 — 캔버스가 보는 창
      else throw new Error(`drawImage with ${a.length} args`);
    },
    getImageData: (x, y, w, h) => pixels(w, h),
    createImageData: (w, h) => pixels(w, h),
    putImageData() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {}, setTransform() {}, transform() {},
    createRadialGradient: () => grad, createLinearGradient: () => grad,
    beginPath() {}, arc() {}, fill() {}, fillRect() {}, clearRect() {}, rect() {}, clip() {}, ellipse() {},
  };
}

function fakeCanvas(log, w = 1, h = 1) {
  const c = { width: w, height: h };
  const ctx = fakeContext(c, log);
  c.getContext = () => ctx;
  return c;
}

/** manifest → { cut: [[x, y, w, h], …] } — 엔진이 그 컷에서 읽는 원본 사각형(바탕 컷 포함, 겹침 그대로) */
export async function patchRequests(manifest, base = '/img/solumi/') {
  const reqs = {};
  const log = (cut, x, y, w, h) => { (reqs[cut] ||= []).push([x, y, w, h]); };
  const hadDocument = 'document' in globalThis;
  const oldDocument = globalThis.document;
  globalThis.document = { createElement: () => fakeCanvas(log) };
  try {
    const { Avatar } = await import(pathToFileURL(join(ROOT, 'src/web/avatar/tk-avatar.js')).href);
    const av = new Avatar(fakeCanvas(log, manifest.size, manifest.size), base);
    av.m = manifest;
    const S = manifest.size;
    for (const n of faceCuts(manifest).concat(manifest.base)) {
      av.imgs[n] = { __cut: n, width: S, height: S, naturalWidth: S, naturalHeight: S };
    }
    av.buildPatches();
    // 눈동자 시선(drawConversationEyes → eyeDirection): 표정 눈 패치마다 원본에서 눈 둘레 창을 읽는다
    for (const n of Object.keys(av.exprAlpha)) if (n !== 'blink') av.eyeDirection(n, 0, 0);
    return reqs;
  } finally {
    if (hadDocument) globalThis.document = oldDocument;
    else delete globalThis.document;
  }
}

/** 얼굴(입·눈) 컷: 바탕을 뺀 비포즈 컷 + 말하는 얼굴에 얹는 반응 표정 — tk-avatar.js load() 의 face 와 같은 규칙 */
export function faceCuts(m) {
  return Object.keys(m.frames).filter((n) => n !== m.base && (m.frames[n].role !== 'pose' || m.frames[n].speakingExpression));
}

// ---- 2. 합치고 놓기 ---------------------------------------------------------------------------------------------------

/** 원본 사각형 목록 → 둘레 margin 을 더하고 그림 안으로 자른 뒤, 겹치거나 닿는 것끼리 합친 정수 사각형 목록 */
export function mergeRects(list, size, margin = MARGIN) {
  let rs = list.map(([x, y, w, h]) => {
    const x0 = Math.max(0, Math.floor(x) - margin), y0 = Math.max(0, Math.floor(y) - margin);
    const x1 = Math.min(size, Math.ceil(x + w) + margin), y1 = Math.min(size, Math.ceil(y + h) + margin);
    return [x0, y0, x1, y1];
  });
  for (let changed = true; changed;) {
    changed = false;
    outer: for (let i = 0; i < rs.length; i++) {
      for (let j = i + 1; j < rs.length; j++) {
        const a = rs[i], b = rs[j];
        if (a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]) {
          rs[i] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
          rs.splice(j, 1);
          changed = true;
          break outer;
        }
      }
    }
  }
  return rs.map(([x0, y0, x1, y1]) => [x0, y0, x1 - x0, y1 - y0]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

/** [{cut, rect:[x,y,w,h]}] → 선반 쌓기(높이 순). 넓이가 가장 작은 시트 폭을 고른다 → { W, H, cells: [{cut, rect, at:[sx, sy]}] } */
export function pack(items) {
  const sorted = [...items].sort((a, b) => b.rect[3] - a.rect[3] || b.rect[2] - a.rect[2] || a.cut.localeCompare(b.cut));
  const widest = Math.max(...sorted.map((it) => it.rect[2]));
  let best = null;
  for (let W = widest; W <= 2048; W += 16) {
    let x = 0, y = 0, shelf = 0;
    const cells = [];
    for (const it of sorted) {
      const [, , w, h] = it.rect;
      if (x + w > W) { y += shelf; x = 0; shelf = 0; }
      cells.push({ ...it, at: [x, y] });
      x += w;
      shelf = Math.max(shelf, h);
    }
    const H = y + shelf;
    if (!best || W * H < best.W * best.H) best = { W, H, cells };
  }
  return best;
}

// ---- 3·4. 그림 · manifest ---------------------------------------------------------------------------------------------

function python() {
  if (process.env.PYTHON) return process.env.PYTHON;
  const venv = join(homedir(), '.hermes/hermes-agent/venv/bin/python');
  return existsSync(venv) ? venv : 'python3';
}

export async function buildPatchSheet(dir = join(ROOT, 'public/img/solumi')) {
  const manifestPath = join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const reqs = await patchRequests(manifest);
  const cuts = faceCuts(manifest);
  const items = [];
  for (const cut of cuts) {
    if (!reqs[cut]?.length) throw new Error(`엔진이 ${cut} 컷을 읽지 않는다 — manifest 를 확인`);
    for (const rect of mergeRects(reqs[cut], manifest.size)) items.push({ cut, rect });
  }
  const { W, H, cells } = pack(items);
  const work = mkdtempSync(join(tmpdir(), 'patch-sheet-'));
  try {
    const plan = join(work, 'plan.json');
    const out = join(work, SHEET_FILE);
    writeFileSync(plan, JSON.stringify({
      size: [W, H],
      cells: cells.map(({ cut, rect, at }) => ({ file: join(dir, manifest.frames[cut].file), rect, at })),
    }));
    execFileSync(python(), ['-I', join(ROOT, 'scripts/patch-sheet.py'), plan, out], { stdio: 'inherit' });
    const bytes = readFileSync(out);
    writeFileSync(join(dir, SHEET_FILE), bytes);
    const rects = {};
    for (const cut of cuts) {
      rects[cut] = cells.filter((c) => c.cut === cut).sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0])
        .map(({ rect, at }) => [...rect, ...at]);
    }
    manifest.patchSheet = {
      file: SHEET_FILE,
      version: createHash('sha256').update(bytes).digest('hex').slice(0, 8),
      bytes: bytes.length,
      size: [W, H],
      rects,
    };
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 1) + '\n');
    const fullBytes = cuts.reduce((n, c) => n + statSync(join(dir, manifest.frames[c].file)).size, 0);
    return { W, H, cells: cells.length, bytes: bytes.length, fullBytes, version: manifest.patchSheet.version };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const dir = process.argv[2] ? resolve(process.argv[2]) : undefined;
  const r = await buildPatchSheet(dir);
  console.log(`patches.webp ${r.W}×${r.H}, 칸 ${r.cells}개, ${r.bytes.toLocaleString()} B (컷 전체 ${r.fullBytes.toLocaleString()} B), version ${r.version}`);
}
