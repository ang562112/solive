// 1024px 정면 원화의 잘린 파츠를 원래 위치에 놓는다. 가려졌던 목·귀 옆·방은 아틀라스에 들어 있다.
// 2026-12-08 Task VB(Solive): 피벗·원화 크기·px 배율을 묶음 manifest(torsoRig.pivots · 묶음 size · torsoRig.gain)에서 읽는다.
//   없으면 타카키 값이고, 타카키(order 없는 묶음)는 예전과 같은 canvas 호출에 같은 숫자가 간다(test/avatar-torso.test.mjs).
//   torsoRig.order 가 있는 묶음(솔루미)은 draw() 가 그 순서대로 그린다 — room 은 변환 없이(배경이 움직이지 않는다), head 는
//   머리 행렬(표정 패치는 head 알파로 잘라 같이), hairFollow 가 있는 층은 가로 띠로 나눠 위는 머리·아래는 몸통 행렬을 섞고
//   hairCurves 휨을 더한다, 나머지 층은 몸통 행렬. torsoRig.limits 가 있으면 고개 기울기·머리 이동·다발 끝을 그 안으로 누른다.
const BODY = [510, 918];  // 타카키 몸통 피벗(허리 아래쪽)
const NECK = [512, 603];  // 타카키 목 피벗
const MARGIN = 10;        // 휜 다발 캐시 여백(타카키)
const BANDS = 16;         // 머리 → 몸통 섞는 구간(hairFollow)을 나누는 띠 수

const smoothstep = (a, b, y) => {
  const t = Math.max(0, Math.min(1, (y - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function curveAt(curve, t) {
  const n = curve.length - 1;
  const x = Math.max(0, Math.min(1, t)) * n;
  const i = Math.min(n - 1, Math.floor(x));
  return curve[i] + (curve[i + 1] - curve[i]) * (x - i);
}

// 상한: cap 의 75% 까지는 그대로, 그 위는 부드럽게 cap 에 다가간다(넘지 않는다). lo·hi 는 음수 쪽·양수 쪽 상한(양수)
export function soften(v, lo, hi) {
  const cap = v < 0 ? lo : hi;
  if (!(cap > 0)) return v;
  const m = Math.abs(v), knee = cap * 0.75;
  if (m <= knee) return v;
  return Math.sign(v) * (knee + (cap - knee) * Math.tanh((m - knee) / (cap - knee)));
}

const mul = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** 몸통 행렬 [a, b, c, d, e, f](canvas transform 순서). 숨·무게 이동·어깨 기울기·듣기 기울임. */
export function bodyMatrix(motion, rig = {}, size = 1024) {
  const [px, py] = rig.pivots?.body || BODY, k = rig.gain ?? 1;
  const lean = motion.lean, weight = motion.gaze.bodyX;
  const a = 1 + lean * 0.035 + motion.breath * 0.003, b = motion.shoulderRoll;
  const c = -weight * 0.019, d = 1 + lean * 0.022 + motion.breath * 0.005;
  const x = px + lean * 2.2 * k + weight * 6 * k, y = py + motion.shoulder * size - lean * 3.4 * k;
  return [a, b, c, d, x - a * px - c * py, y - b * px - d * py];
}

/** 머리 행렬(목 피벗 둘레): 이동 → 회전 → 고개 돌림 배율·기울이기. rig.limits 가 있으면 머리만의 이동·기울기를 그 안으로. */
export function headMatrix(motion, lift = 0, rig = {}, size = 1024) {
  const [nx, ny] = rig.pivots?.neck || NECK, k = rig.gain ?? 1, lim = rig.limits;
  const { lean, chart, turn, gaze } = motion;
  let hx = (chart?.x || 0) * turn * 4 * k + gaze.headX * 9 * k;     // 머리만의 가로 이동(px)
  let hy = size * (motion.drop + lift) + gaze.headY * 7 * k;        // 머리만의 세로 이동(px, + = 숙임)
  let angle = motion.angle + gaze.headX * 0.032 - gaze.bodyX * 0.018;
  if (lim) {
    hx = soften(hx, lim.shift, lim.shift);
    hy = soften(hy, lim.up, lim.down);
    angle = soften(angle, lim.tilt, lim.tilt);
  }
  const x = nx + lean * 2.6 * k + gaze.bodyX * 10 * k + hx;
  const y = ny + size * (motion.shoulder * 0.73 + lean * 0.002) + hy;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const ka = 1 + lean * 0.052 - Math.abs(gaze.headX) * 0.021, kc = -gaze.headX * 0.033;
  const kd = 1 + lean * 0.049 - gaze.headY * 0.016;
  const a = cos * ka, b = sin * ka, c = cos * kc - sin * kd, d = sin * kc + cos * kd;
  return [a, b, c, d, x - a * nx - c * ny, y - b * nx - d * ny];
}

export class TorsoRig {
  /** image: 아틀라스, rig: manifest.torsoRig, opts.size: 원화 한 변(manifest.size), opts.makeCanvas: (w, h) → canvas(시험용) */
  constructor(image, rig, { size = 1024, makeCanvas } = {}) {
    this.image = image;
    this.rig = rig;
    this.size = size;
    this.layers = rig.layers;
    this.roots = rig.hairRoots;
    this.hairCurves = rig.hairCurves;
    this.order = Array.isArray(rig.order) ? rig.order : null;
    this.follow = rig.hairFollow || null;
    this.sway = rig.hairSway || {};
    this.limits = rig.limits || null;
    this.clipFace = rig.faceClip === 'head';
    this.margin = rig.lockMargin ?? MARGIN;
    this.makeCanvas = makeCanvas || ((w, h) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      return c;
    });
    this.lockCanvases = {};
    this.last = null;      // 지난 draw 의 { B, H, tips } — 측정 도구·시험이 읽는다
    this.mesh = {};
    for (const name of Object.keys(this.follow || {})) {
      if (!this.layers[name]) continue;
      const [, , , h, , dy] = this.layers[name], [a, b] = this.follow[name], curve = this.hairCurves?.[name];
      const ys = new Set([dy, dy + h]);
      if (curve) for (let i = 1; i < curve.length - 1; i++) ys.add(dy + h * i / (curve.length - 1));
      for (let i = 0; i <= BANDS; i++) {
        const y = a + (b - a) * i / BANDS;
        if (y > dy && y < dy + h) ys.add(y);
      }
      this.mesh[name] = [...ys].sort((p, q) => p - q)
        .map(y => ({ y, w: smoothstep(a, b, y), bend: curve ? curveAt(curve, (y - dy) / h) : 0 }));
    }
  }

  drawPart(g, name) {
    const [x, y, w, h, dx, dy] = this.layers[name];
    g.drawImage(this.image, x, y, w, h, dx, dy, w, h);
  }

  // ---- 타카키(order 없는 묶음): 예전 호출 그대로 ----------------------------------------------------------------------

  drawBody(g, motion) {
    this.drawPart(g, 'room');
    const [px, py] = this.rig.pivots?.body || BODY, k = this.rig.gain ?? 1;
    const lean = motion.lean, weight = motion.gaze.bodyX;
    g.save();
    // 갈비뼈가 확장될 때 양쪽 어깨 높이가 조금 다르다. 허리 아래쪽을 축으로 둔다.
    g.translate(px + lean * 2.2 * k + weight * 6 * k, py + motion.shoulder * this.size - lean * 3.4 * k);
    g.transform(1 + lean * 0.035 + motion.breath * 0.003, motion.shoulderRoll,
      -weight * 0.019, 1 + lean * 0.022 + motion.breath * 0.005, 0, 0);
    g.translate(-px, -py);
    this.drawPart(g, 'torso');
    g.restore();
  }

  placeHead(g, motion, reactionLift) {
    const { lean, chart, turn, gaze } = motion;
    const [nx, ny] = this.rig.pivots?.neck || NECK, k = this.rig.gain ?? 1;
    // 목 아래쪽을 축으로 삼아 시선·입술과 귀걸이가 얼굴에 그대로 붙어 있도록 한다.
    const x = nx + lean * 2.6 * k + (chart?.x || 0) * turn * 4 * k + gaze.bodyX * 10 * k + gaze.headX * 9 * k;
    const y = ny + this.size * (motion.shoulder * 0.73 + motion.drop + reactionLift + lean * 0.002) + gaze.headY * 7 * k;
    g.translate(x, y);
    g.rotate(motion.angle + gaze.headX * 0.032 - gaze.bodyX * 0.018);
    // 목 축에서 고개가 돌아갈 때 얼굴 너비가 살짝 줄고, 위·아래를 볼 때 턱 길이가 달라진다.
    g.transform(1 + lean * 0.052 - Math.abs(gaze.headX) * 0.021, 0,
      -gaze.headX * 0.033, 1 + lean * 0.049 - gaze.headY * 0.016, 0, 0);
    g.translate(-nx, -ny);
    this.drawPart(g, 'head');
  }

  drawBentLock(g, part, offset, curve) {
    const [sx, sy, width, height, x, y] = this.layers[part];
    // 곡선은 이 캐릭터의 Cubism 머리 파라미터를 움직여 측정한, 뿌리부터 끝까지의 변위다.
    const tip = Math.round(offset * (y + height - this.roots[part][1]) * 8) / 8;
    if (!tip) {
      this.drawPart(g, part);
      return;
    }
    const margin = this.margin;
    let lock = this.lockCanvases[part];
    if (!lock) {
      const canvas = this.makeCanvas(width + margin * 2, height);
      lock = this.lockCanvases[part] = { canvas, ctx: canvas.getContext('2d'), tip: null };
    }
    if (lock.tip !== tip) {
      const ctx = lock.ctx;
      ctx.resetTransform();
      ctx.clearRect(0, 0, lock.canvas.width, height);
      let top = 0;
      for (let i = 1; i < curve.length; i++) {
        const bottom = Math.round(height * i / (curve.length - 1));
        const shift = curve[i - 1] * tip;
        const shear = (curve[i] * tip - shift) / (bottom - top);
        ctx.setTransform(1, 0, shear, 1, margin + shift - shear * top, 0);
        ctx.drawImage(this.image, sx, sy + top, width, bottom - top, 0, top, width, bottom - top);
        top = bottom;
      }
      lock.tip = tip;
    }
    g.drawImage(lock.canvas, x - margin, y);
  }

  drawLocks(g, motion) {
    // 차트 촬영 컷은 자체 머리카락 연기를 담고 있으므로 측면으로 갈수록 추가 흔들림을 가라앉힌다.
    const amount = 1 - motion.turn;
    for (const [part, sway] of [['leftHair', motion.hairLeft], ['rightHair', motion.hairRight]]) {
      if (this.hairCurves?.[part]) {
        this.drawBentLock(g, part, sway * amount, this.hairCurves[part]);
        continue;
      }
      const [x, y] = this.roots[part];
      g.save();
      g.translate(x, y);
      g.transform(1, 0, sway * amount, 1, 0, 0);
      g.translate(-x, -y);
      this.drawPart(g, part);
      g.restore();
    }
  }

  // ---- order 가 있는 묶음(솔루미) ----------------------------------------------------------------------------------------

  /** 다발 끝 이동(px): 흔들림 값(hairSway) × 몫 × 지렛대(층 아래끝 − 뿌리 y), 상한(limits.tip) 안, 1/8 px 단위 */
  tipFor(name, motion) {
    const [, , , h, , dy] = this.layers[name];
    const [src, share = 1] = this.sway[name] || [/right/i.test(name) ? 'hairRight' : 'hairLeft', 1];
    const root = this.roots?.[name]?.[1] ?? dy;
    let tip = (motion[src] || 0) * share * (1 - (motion.turn || 0)) * (dy + h - root);
    if (this.limits) tip = soften(tip, this.limits.tip, this.limits.tip);
    return Math.round(tip * 8) / 8;
  }

  /** order 대로 한 장면. face(ctx): 표정 패치를 그리는 함수(원화 좌표) — head 와 같은 변환으로, head 알파 안에만 */
  draw(g, motion, lift, face) {
    const B = bodyMatrix(motion, this.rig, this.size), H = headMatrix(motion, lift, this.rig, this.size);
    const tips = {};
    for (const name of this.order) {
      if (!this.layers[name]) continue;
      if (name === 'room') this.drawPart(g, name);
      else if (name === 'head') this.drawHead(g, H, face);
      else if (this.mesh[name]) this.drawBand(g, name, H, B, tips[name] = this.tipFor(name, motion));
      else {
        g.save();
        g.transform(...B);
        this.drawPart(g, name);
        g.restore();
      }
    }
    this.last = { B, H, tips };
  }

  drawHead(g, H, face) {
    const [sx, sy, w, h, dx, dy] = this.layers.head;
    if (!this.clipFace || !face) {
      g.save();
      g.transform(...H);
      this.drawPart(g, 'head');
      face?.(g);
      g.restore();
      return;
    }
    // 표정 패치(눈·입 타원)는 머리 밖으로 나간다 — reactionEyes 의 방 조각, 입 패치의 목·칼라. head 층의 불투명한 안쪽에만
    // source-atop 으로 그리고, 반투명 가장자리(턱선·머리카락 끝)는 head 층 그대로 밑에 깐다(destination-over). 패치는 원화에서 떠 와
    // 가장자리 픽셀에 이미 목·방이 섞여 있다 — 그대로 head 알파로 얹으면 아래 층과 한 번 더 섞여 쉬는 자세 턱선이 32까지 달라졌다
    // (v/vb/probe/rest-diff-zoom.png). 그 한 장을 머리 행렬로 옮긴다(목·방은 아래 층이 그린다)
    let hc = this.headCanvas;
    if (!hc) {
      const c = this.makeCanvas(w, h);
      hc = this.headCanvas = { c, g: c.getContext('2d') };
    }
    if (this.faceMask === undefined) this.faceMask = this.opaqueHead();
    const f = hc.g, mask = this.faceMask;
    f.setTransform(1, 0, 0, 1, 0, 0);
    f.globalAlpha = 1;
    f.globalCompositeOperation = 'source-over';
    f.clearRect(0, 0, w, h);
    if (mask) f.drawImage(mask, 0, 0);
    else f.drawImage(this.image, sx, sy, w, h, 0, 0, w, h);
    f.globalCompositeOperation = 'source-atop';
    f.setTransform(1, 0, 0, 1, -dx, -dy);
    face(f);
    f.globalAlpha = 1;
    f.setTransform(1, 0, 0, 1, 0, 0);
    if (mask) {
      f.globalCompositeOperation = 'destination-over';
      f.drawImage(this.image, sx, sy, w, h, 0, 0, w, h);
    }
    f.globalCompositeOperation = 'source-over';
    g.save();
    g.transform(...H);
    g.drawImage(hc.c, dx, dy);
    g.restore();
  }

  /** 아틀라스 첫 사용을 미리 한다 — 부를 때마다 한 단계: ① head 불투명 가면(opaqueHead, 875×654 픽셀 읽기) ② 장면 한 번을 g(보이지 않는
   *  캔버스)에 그려 head·띠 캔버스를 만들고 아틀라스·가면을 GPU 에 올린다. 이 일이 첫 리그 프레임에 몰려 0.2~0.5초 멈추던 것을(VB 리뷰 r2
   *  Minor 1) 아틀라스를 받은 뒤 프레임들로 나눈다. 이번에 한 단계를 했으면 true, 이미 다 데웠으면 false */
  warm(motion, g) {
    if (this.clipFace && this.faceMask === undefined) {
      this.faceMask = this.opaqueHead();
      return true;
    }
    if (this.warmed) return false;
    this.warmed = true;
    if (!this.order || !g || !motion) return false;
    const last = this.last;
    g.save();
    this.draw(g, motion, 0, () => {});
    g.restore();
    this.last = last;
    return true;
  }

  /** head 층에서 알파 255 인 픽셀만 남긴 캔버스(표정 패치 자리). 픽셀을 못 읽으면 null → head 알파 전체로 자른다 */
  opaqueHead() {
    const [sx, sy, w, h] = this.layers.head;
    try {
      const c = this.makeCanvas(w, h), m = c.getContext('2d', { willReadFrequently: true });
      if (typeof m?.getImageData !== 'function') return null;
      m.drawImage(this.image, sx, sy, w, h, 0, 0, w, h);
      const px = m.getImageData(0, 0, w, h), d = px.data;
      for (let i = 3; i < d.length; i += 4) {
        if (d[i] === 255) continue;
        d[i - 3] = d[i - 2] = d[i - 1] = d[i] = 0;
      }
      m.putImageData(px, 0, 0);
      return c;
    } catch {
      return null;
    }
  }

  // 머리 다발: 가로 띠마다 M = (1−w)·H + w·B(w = hairFollow 구간 smoothstep), 그 위에 hairCurves 휨. 띠를 삼각형 둘로 나눠
  // 아틀라스 무늬(pattern)로 채운다 — 띠 사이가 같은 선을 나눠 가져 틈·두 겹이 없게 빈 캔버스에 'lighter' 로 모은 뒤 한 번에 얹는다
  // (GPU 래스터는 붙은 삼각형 사이가 이미 꽉 차지만, CPU 래스터는 source-over 로 채우면 경계가 75% 로 비친다 — 측정 v/vb/probe)
  drawBand(g, name, H, B, tip) {
    const [sx, sy, w, , dx, dy] = this.layers[name];
    if (!tip && H.every((v, i) => v === B[i])) {
      g.save();
      g.transform(...H);
      this.drawPart(g, name);
      g.restore();
      return;
    }
    const base = g.getTransform?.() || { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const rows = this.mesh[name], pts = this.bandMesh(name, H, B, tip);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      const cx = pts[i], cy = pts[i + 1];
      const px = base.a * cx + base.c * cy + base.e, py = base.b * cx + base.d * cy + base.f;
      pts[i] = px;
      pts[i + 1] = py;
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
    const pad = Math.max(2, Math.ceil(this.margin));
    const bx = Math.floor(x0) - pad, by = Math.floor(y0) - pad;
    const bw = Math.ceil(x1) + pad - bx, bh = Math.ceil(y1) + pad - by;
    const o = this.bandCanvas(bw, bh);
    o.setTransform(1, 0, 0, 1, 0, 0);
    o.globalAlpha = 1;
    o.globalCompositeOperation = 'source-over';
    o.clearRect(0, 0, bw, bh);
    o.globalCompositeOperation = 'lighter';
    const pattern = this.pattern;
    const tri = (ax, ay, bx2, by2, cx, cy, A) => {
      pattern.setTransform(A);
      o.fillStyle = pattern;
      o.beginPath();
      o.moveTo(ax - bx, ay - by);
      o.lineTo(bx2 - bx, by2 - by);
      o.lineTo(cx - bx, cy - by);
      o.closePath();
      o.fill();
    };
    const uL = sx, uR = sx + w;
    for (let i = 0; i + 1 < rows.length; i++) {
      const vT = sy + rows[i].y - dy, vB = sy + rows[i + 1].y - dy, du = uR - uL, dv = vB - vT;
      if (!(dv > 0)) continue;
      const q = i * 4;
      const TLx = pts[q], TLy = pts[q + 1], TRx = pts[q + 2], TRy = pts[q + 3];
      const BLx = pts[q + 4], BLy = pts[q + 5], BRx = pts[q + 6], BRy = pts[q + 7];
      // 아틀라스(u, v) → 이 캔버스(띠 캔버스 좌표): 위 삼각형은 TL 기준, 아래 삼각형은 BR 기준
      let a = (TRx - TLx) / du, b = (TRy - TLy) / du, c = (BLx - TLx) / dv, d = (BLy - TLy) / dv;
      tri(TLx, TLy, TRx, TRy, BLx, BLy, { a, b, c, d, e: TLx - bx - a * uL - c * vT, f: TLy - by - b * uL - d * vT });
      a = (BRx - BLx) / du; b = (BRy - BLy) / du; c = (BRx - TRx) / dv; d = (BRy - TRy) / dv;
      tri(TRx, TRy, BRx, BRy, BLx, BLy, { a, b, c, d, e: BRx - bx - a * uR - c * vB, f: BRy - by - b * uR - d * vB });
    }
    o.globalCompositeOperation = 'source-over';
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.band.c, 0, 0, bw, bh, bx, by, bw, bh);
    g.restore();
  }

  /** 띠 줄마다 왼·오른 끝 점(원화 좌표): [L0x, L0y, R0x, R0y, L1x, …]. 줄 = 휨 곡선 마디 + hairFollow 구간 BANDS 등분 */
  bandMesh(name, H, B, tip) {
    const [, , w, , dx] = this.layers[name];
    const rows = this.mesh[name], pts = new Float64Array(rows.length * 4);
    rows.forEach((r, i) => {
      const t = r.w, s = r.bend * tip;
      const M = t === 0 ? H : t === 1 ? B : H.map((h, j) => h + (B[j] - h) * t);
      const [lx, ly] = mul(M, dx + s, r.y), [rx, ry] = mul(M, dx + w + s, r.y);
      pts[i * 4] = lx; pts[i * 4 + 1] = ly; pts[i * 4 + 2] = rx; pts[i * 4 + 3] = ry;
    });
    return pts;
  }

  bandCanvas(w, h) {
    let band = this.band;
    if (!band || band.c.width < w || band.c.height < h) {
      const c = this.makeCanvas(Math.max(w, band?.c.width || 0), Math.max(h, band?.c.height || 0));
      const o = c.getContext('2d');
      band = this.band = { c, g: o };
      this.pattern = o.createPattern(this.image, 'no-repeat');
    }
    return band.g;
  }
}
