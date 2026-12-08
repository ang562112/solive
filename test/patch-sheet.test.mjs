// Task NET (2026-12-08): the mouth · eye patch sheet (public/img/solumi/patches.webp, manifest.patchSheet).
//
//   up to date   the sheet holds exactly the rectangles the engine reads from each face cut today (+2 px margin, merged) —
//                change the art, regions or offsets without running scripts/build-patch-sheet.mjs and this fails
//   file         bytes · version (sha256) · size in the manifest match the file; lossless WebP (VP8L)
//   same patches buildPatches + eyeDirection on fake canvases, once from the full cuts and once from the sheet: every patch
//                canvas gets the same cut pixels at the same place (only whole-pixel copies, never scaled) and the same
//                masks after them. The pixels themselves are compared in headless Chrome by test/e2e/loading.spec.mjs.
//   fallback     a rectangle the sheet does not hold throws (load() then takes the full cuts)

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Avatar, SheetPic } from '../src/web/avatar/tk-avatar.js';
import { SHEET_FILE, faceCuts, mergeRects, patchRequests } from '../scripts/build-patch-sheet.mjs';

const DIR = fileURLToPath(new URL('../public/img/solumi/', import.meta.url));
const manifest = JSON.parse(readFileSync(DIR + 'manifest.json', 'utf8'));
const sheet = manifest.patchSheet;

test('manifest.patchSheet matches the file: lossless WebP, bytes, version, size', () => {
  assert.ok(sheet, 'manifest.patchSheet');
  assert.equal(sheet.file, SHEET_FILE);
  const buf = readFileSync(DIR + sheet.file);
  assert.equal(buf.length, sheet.bytes);
  assert.equal(createHash('sha256').update(buf).digest('hex').slice(0, 8), sheet.version);
  assert.equal(buf.toString('latin1', 0, 4), 'RIFF');
  assert.equal(buf.toString('latin1', 8, 16), 'WEBPVP8L', 'lossless WebP');
  // VP8L header: 0x2f, then width-1 (14 bits) and height-1 (14 bits), little endian
  assert.equal(buf[20], 0x2f);
  const bits = buf.readUInt32LE(21);
  assert.deepEqual([(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1], sheet.size);
  assert.ok(buf.length < 0.4 * faceCuts(manifest).reduce((n, c) => n + readFileSync(DIR + manifest.frames[c].file).length, 0),
    'the sheet is well under the cuts it replaces');
});

test('the sheet is up to date: every face cut, exactly the merged rectangles the engine reads (no other cut, not the base)', async () => {
  const reqs = await patchRequests(manifest);
  const cuts = faceCuts(manifest);
  assert.deepEqual(Object.keys(sheet.rects).sort(), [...cuts].sort());
  assert.equal(sheet.rects[manifest.base], undefined, 'the resting cut is the first picture: loaded whole');
  for (const cut of cuts) {
    assert.deepEqual(sheet.rects[cut].map((r) => r.slice(0, 4)), mergeRects(reqs[cut], manifest.size), cut);
  }
  // cells sit inside the sheet without overlapping
  const cells = Object.values(sheet.rects).flat();
  for (const [, , w, h, x, y] of cells) assert.ok(x >= 0 && y >= 0 && x + w <= sheet.size[0] && y + h <= sheet.size[1]);
  for (let i = 0; i < cells.length; i++) {
    for (let j = i + 1; j < cells.length; j++) {
      const [, , aw, ah, ax, ay] = cells[i], [, , bw, bh, bx, by] = cells[j];
      assert.ok(ax + aw <= bx || bx + bw <= ax || ay + ah <= by || by + bh <= ay, `cells ${i} and ${j} overlap`);
    }
  }
});

test('SheetPic.draw copies the whole cell so that original (sx, sy) lands on (dx, dy); a rectangle outside every cell throws', () => {
  const calls = [];
  const g = { drawImage: (...a) => calls.push(a) };
  const img = { tag: 'sheet' };
  const pic = new SheetPic(img, [[100, 200, 50, 40, 7, 9], [300, 300, 10, 10, 0, 60]], 1024);
  assert.equal(pic.naturalWidth, 1024);
  pic.draw(g, 110, 205, 20, 30); // inside cell 1
  assert.deepEqual(calls[0], [img, 7, 9, 50, 40, -10, -5, 50, 40]);
  pic.draw(g, 300, 300, 10, 10, 4, 6);
  assert.deepEqual(calls[1], [img, 0, 60, 10, 10, 4, 6, 10, 10]);
  assert.throws(() => pic.draw(g, 140, 230, 20, 20), /no cell/); // runs past the cell's right and bottom edges
});

// ---- same patches from the sheet and from the cuts ---------------------------------------------------------------------

/** Run buildPatches + eyeDirection with every canvas recording its operations. → [[op, …] per canvas, in creation order] */
function recordPatches(fromSheet) {
  const canvases = [];
  const S = manifest.size;
  const grad = (kind, args) => ({ kind, args, stops: [], addColorStop(o, c) { this.stops.push([o, c]); } });
  const make = (w = 1, h = 1) => {
    const c = { width: w, height: h, ops: [] };
    const zero = (w2, h2) => ({ width: w2, height: h2, data: new Uint8ClampedArray(Math.max(1, w2 * h2) * 4) });
    const ctx = {
      canvas: c,
      globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: '#000',
      drawImage(img, ...a) {
        const state = [this.globalAlpha, this.globalCompositeOperation];
        if (img?.__cut || img?.__sheet) c.ops.push(['source', img, a, state]);
        else c.ops.push(['canvas', canvases.indexOf(img), a, state]);
      },
      getImageData: (x, y, w2, h2) => zero(w2, h2),
      createImageData: (w2, h2) => zero(w2, h2),
      createRadialGradient: (...a) => grad('radial', a), createLinearGradient: (...a) => grad('linear', a),
    };
    for (const name of ['putImageData', 'save', 'restore', 'translate', 'scale', 'rotate', 'setTransform', 'transform', 'beginPath',
      'arc', 'fill', 'fillRect', 'clearRect', 'rect', 'clip', 'ellipse', 'moveTo', 'lineTo', 'closePath', 'quadraticCurveTo', 'bezierCurveTo']) {
      ctx[name] = (...a) => c.ops.push([name, JSON.stringify(a), JSON.stringify(typeof ctx.fillStyle === 'object' ? ctx.fillStyle : String(ctx.fillStyle)), ctx.globalCompositeOperation, ctx.globalAlpha]);
    }
    c.getContext = () => ctx;
    canvases.push(c);
    return c;
  };
  const had = 'document' in globalThis;
  const old = globalThis.document;
  globalThis.document = { createElement: () => make() };
  try {
    const av = new Avatar(make(S, S), '/img/solumi/');
    av.m = manifest;
    const cut = (n) => ({ __cut: n, width: S, height: S, naturalWidth: S, naturalHeight: S });
    av.imgs[manifest.base] = cut(manifest.base);
    const sheetImg = { __sheet: true, width: sheet.size[0], height: sheet.size[1] };
    for (const n of faceCuts(manifest)) {
      if (fromSheet) (av.sheetPics ||= {})[n] = new SheetPic(sheetImg, sheet.rects[n], S);
      else av.imgs[n] = cut(n);
    }
    av.buildPatches();
    for (const n of Object.keys(av.exprAlpha)) if (n !== 'blink') av.eyeDirection(n, 0, 0);
    return { canvases, av };
  } finally {
    if (had) globalThis.document = old;
    else delete globalThis.document;
  }
}

/** A cut → canvas copy as { cut, shift: [dx, dy] (canvas = cut − shift), area: the cut rectangle that lands inside the canvas } */
function copyOf(op, canvas, S) {
  const [, img, a, state] = op;
  let cut, srcX, srcY, w, h, dx, dy;
  if (img.__sheet) {
    // SheetPic.draw: (sheet, cx, cy, rw, rh, dx, dy, rw, rh) — find which original rectangle this cell is
    const [cx, cy, rw, rh, x, y, dw, dh] = a;
    assert.equal(rw, dw); assert.equal(rh, dh);
    const hit = Object.entries(sheet.rects).flatMap(([n, rs]) => rs.filter((r) => r[4] === cx && r[5] === cy).map((r) => [n, r]));
    assert.equal(hit.length, 1);
    [cut, [srcX, srcY]] = [hit[0][0], hit[0][1]];
    [w, h, dx, dy] = [rw, rh, x, y];
  } else if (a.length === 8) {
    [srcX, srcY, w, h, dx, dy] = a;
    assert.equal(a[6], w, 'never scaled'); assert.equal(a[7], h, 'never scaled');
    cut = img.__cut;
  } else {
    assert.equal(a.length, 2);
    [srcX, srcY, w, h, dx, dy] = [0, 0, S, S, a[0], a[1]];
    cut = img.__cut;
  }
  const shift = [dx - srcX, dy - srcY];
  const x0 = Math.max(srcX, -shift[0]), y0 = Math.max(srcY, -shift[1]);
  const x1 = Math.min(srcX + w, canvas.width - shift[0]), y1 = Math.min(srcY + h, canvas.height - shift[1]);
  return { cut, shift, area: [x0, y0, x1 - x0, y1 - y0], state };
}

test('patches from the sheet = patches from the cuts: same cut pixels to the same place, whole pixels, then the same masks', () => {
  const A = recordPatches(false);
  const B = recordPatches(true);
  assert.equal(B.av.facePics, undefined); // set by loadFace, not by buildPatches
  assert.equal(A.canvases.length, B.canvases.length, 'same canvases');
  const S = manifest.size;
  let copies = 0;
  for (let i = 0; i < A.canvases.length; i++) {
    const a = A.canvases[i], b = B.canvases[i];
    assert.deepEqual([a.width, a.height], [b.width, b.height], `canvas ${i} size`);
    assert.equal(a.ops.length, b.ops.length, `canvas ${i} operations`);
    for (let k = 0; k < a.ops.length; k++) {
      const x = a.ops[k], y = b.ops[k];
      if (x[0] === 'source' && x[1].__cut === manifest.base) { assert.equal(y[1].__cut, manifest.base, 'the base cut is drawn from itself'); assert.deepEqual(y[2], x[2]); continue; }
      if (x[0] === 'source') {
        const p = copyOf(x, a, S), q = copyOf(y, b, S);
        assert.equal(q.cut, p.cut, `canvas ${i} op ${k}: cut`);
        assert.deepEqual(q.shift, p.shift, `canvas ${i} op ${k}: place`);
        assert.ok(p.shift.every(Number.isInteger), `canvas ${i} op ${k}: whole-pixel copy (${p.shift})`);
        assert.deepEqual(q.area, p.area, `canvas ${i} op ${k}: area`);
        assert.deepEqual(q.state, p.state);
        copies += 1;
        continue;
      }
      assert.deepEqual(y, x, `canvas ${i} op ${k}`);
    }
  }
  assert.ok(copies >= faceCuts(manifest).length, `${copies} cut copies compared`);
});
