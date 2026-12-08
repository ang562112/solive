// 정면과 반측면의 같은 눈꼬리·콧등·입술을 먼저 같은 위치로 옮긴 뒤 두 원화의 색을 섞는다.
// 머리 밖은 투명하게 남겨 방과 어깨는 원래 캔버스에 그대로 그릴 수 있다.
const LEFT = 110, WIDTH = 800, HEIGHT = 660;
const RESOLUTION = 0.8, STEPS = 32;
const clamp = x => Math.max(0, Math.min(1, x));

export function turnPoint([x, y], [sx, sy], dx, dy, t) {
  const left = Math.max(0, -dx) * t, right = Math.max(0, dx) * t;
  // 각 지점의 깊이는 두 원화에서 관측한 수평 이동량으로 근사한다.
  // 모바일 세로 배치에도 눈과 코의 삼각형이 서로 접히지 않는 범위 안에서 회전한다.
  const depth = clamp((x - sx) / 126);
  return [x + (sx - x) * left + right * 72 * depth, y + (sy - y) * left + dy * t * 48 * depth];
}

function layer() {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH * RESOLUTION;
  canvas.height = HEIGHT * RESOLUTION;
  return canvas;
}

// 촬영한 동작의 이동 구간과 차트를 보고 머무는 구간을 따로 재생한다. 문장 표시가
// 복귀를 앞당겨도 같은 프레임부터 이어지고, 그 뒤 입은 현재 발음에 맞춰 따로 그린다.
export function takePosition(take, now, chart) {
  // 촬영 안에 가속과 감속이 들어 있다. 원본 시간에 추가 이징을 걸지 않는다.
  const outward = clamp((now - chart.depart) / (chart.arrived - chart.depart));
  const amount = outward * (1 - clamp((now - chart.homeward) / (chart.end - chart.homeward)));
  const heldMs = Math.max(0, Math.min(now, chart.release) - chart.arrived);
  const held = Math.min(take.mouth.length - 1 - take.arrival, heldMs * take.holdFps / 1000);
  const nearSide = clamp((amount - 0.78) / 0.22);
  return clamp(amount) * take.arrival + held * nearSide * nearSide * (3 - 2 * nearSide);
}

function featherHead(g) {
  g.globalCompositeOperation = 'destination-in';
  g.setTransform(RESOLUTION, 0, 0, RESOLUTION, -LEFT * RESOLUTION, 0);
  g.translate(500, 265);
  g.scale(383, 388);
  const rim = g.createRadialGradient(0, 0, 0.81, 0, 0, 1);
  rim.addColorStop(0, '#fff');
  rim.addColorStop(1, 'transparent');
  g.fillStyle = rim;
  g.fillRect(-2, -2, 4, 4);
  g.resetTransform();
  g.globalCompositeOperation = 'source-over';
}

// 원본 삼각형의 세 점을 새 삼각형의 세 점에 일치시키는 Canvas 2D 행렬.
function triangleMap([a, b, c], [p, q, r]) {
  const bx = b[0] - a[0], by = b[1] - a[1], cx = c[0] - a[0], cy = c[1] - a[1];
  const qx = q[0] - p[0], qy = q[1] - p[1], rx = r[0] - p[0], ry = r[1] - p[1];
  const det = bx * cy - cx * by;
  const xx = (qx * cy - rx * by) / det, xy = (rx * bx - qx * cx) / det;
  const yx = (qy * cy - ry * by) / det, yy = (ry * bx - qy * cx) / det;
  return [xx, yx, xy, yy, p[0] - xx * a[0] - xy * a[1], p[1] - yx * a[0] - yy * a[1]];
}

function drawTriangles(ctx, image, vertices, destination, triangles) {
  ctx.setTransform(RESOLUTION, 0, 0, RESOLUTION, -LEFT * RESOLUTION, 0);
  for (const tri of triangles) {
    const src = tri.map(i => vertices[i]), dst = tri.map(i => destination[i]);
    const cx = (dst[0][0] + dst[1][0] + dst[2][0]) / 3, cy = (dst[0][1] + dst[1][1] + dst[2][1]) / 3;
    ctx.save();
    ctx.beginPath();
    // 삼각형끼리 1픽셀 겹쳐 안티앨리어싱으로 인한 가는 투명선을 덮는다.
    for (let n = 0; n < 3; n++) {
      const [x, y] = dst[n], dx = x - cx, dy = y - cy;
      const bleed = 1.3 / Math.max(1, Math.hypot(dx, dy));
      if (n === 0) ctx.moveTo(x + dx * bleed, y + dy * bleed);
      else ctx.lineTo(x + dx * bleed, y + dy * bleed);
    }
    ctx.closePath();
    ctx.clip();
    ctx.transform(...triangleMap(src, dst));
    const xs = src.map(p => p[0]), ys = src.map(p => p[1]);
    const x = Math.floor(Math.min(...xs)) - 3, y = Math.floor(Math.min(...ys)) - 3;
    const w = Math.ceil(Math.max(...xs)) - x + 3, h = Math.ceil(Math.max(...ys)) - y + 3;
    ctx.drawImage(image, x, y, w, h, x, y, w, h);
    ctx.restore();
  }
  ctx.resetTransform();
}

export class HeadTurn {
  constructor(rig, profile, loadSheet) {
    this.front = rig.vertices.map(([x, y]) => [x, y]);
    this.side = rig.vertices.map(([, , x, y]) => [x, y]);
    this.triangles = [];
    for (let i = 0; i < rig.triangles.length; i += 3) this.triangles.push(rig.triangles.slice(i, i + 3));
    this.lips = rig.mouthTriangle;
    this.profile = profile;
    this.take = rig.take;
    const back = rig.returnTake;
    if (back && Number.isFinite(back.durationMs) && back.durationMs > 0 && Number.isInteger(back.settledAt)
        && back.settledAt > 0 && back.settledAt < back.mouth?.length - 1) this.returnTake = back;
    this.loadSheet = loadSheet;
    this.overlay = layer();
    this.frames = new Map();
  }

  async prepareTake() {
    if (!this.take || !this.loadSheet) return;
    this.preload ||= this.loadSheet(this.take.file, this.take.version).then(img => { this.sheet = img; }).catch(() => { this.preload = null; });
    await this.preload;
    if (!this.sheet || !this.returnTake) return;
    this.returnPreload ||= this.loadSheet(this.returnTake.file, this.returnTake.version).then(img => { this.returnSheet = img; }).catch(() => { this.returnPreload = null; });
    return this.returnPreload;
  }

  aim(x, y, idle, eyes) {
    const dx = Math.round(x * 20) / 20, dy = Math.round(y * 20) / 20;
    this.canFilm = Boolean(this.take && this.loadSheet && dx <= -0.85 && Math.abs(dy) <= 0.45);
    if (this.canFilm) this.prepareTake();
    this.useTake = Boolean(this.canFilm && this.sheet);
    if (this.dx !== dx || this.dy !== dy) {
      this.dx = dx;
      this.dy = dy;
      this.frames.clear();
      this.forward = document.createElement('canvas');
      this.forward.width = this.forward.height = idle.naturalWidth;
      const g = this.forward.getContext('2d');
      g.drawImage(idle, 0, 0);
      for (const { c, x, y } of eyes) g.drawImage(c, x, y);
    }
    return this.canFilm ? this.returnTake : null;
  }

  selectTakes(chart, now) {
    // 눈이 먼저 가는 동안 바깥 컷, 차트를 읽는 동안 복귀 컷을 더 받을 수 있다.
    // 각 컷의 첫 프레임에서 재생 방식을 고정해, 늦게 온 그림으로 도중에 넘어가지 않는다.
    if (!chart.departed && now >= chart.depart) {
      this.useTake = Boolean(this.canFilm && this.sheet);
      chart.departed = true;
    }
    if (chart.playReturn == null && now >= chart.homeward) {
      chart.playReturn = Boolean(this.useTake && chart.returnTake && this.returnSheet);
      if (chart.playReturn) chart.end = chart.homeward + chart.returnTake.durationMs;
    }
  }

  frame(amount) {
    const step = Math.round(clamp(amount) * STEPS);
    if (this.frames.has(step)) return this.frames.get(step);
    const t = step / STEPS;
    const left = Math.max(0, -this.dx) * t;
    const destination = this.front.map((p, i) => turnPoint(p, this.side[i], this.dx, this.dy, t));
    const canvas = layer(), g = canvas.getContext('2d');
    const blend = left * left * (3 - 2 * left);
    if (blend < 1) drawTriangles(g, this.forward, this.front, destination, this.triangles);
    if (blend > 0) {
      const side = this.overlay.getContext('2d');
      side.clearRect(0, 0, this.overlay.width, this.overlay.height);
      drawTriangles(side, this.profile, this.side, destination, this.triangles);
      g.globalAlpha = blend;
      g.drawImage(this.overlay, 0, 0);
      g.globalAlpha = 1;
    }
    featherHead(g);
    const mouth = triangleMap(this.lips.map(i => this.front[i]), this.lips.map(i => destination[i]));
    const result = { canvas, mouth };
    if (this.frames.size >= 24) this.frames.delete(this.frames.keys().next().value);
    this.frames.set(step, result);
    return result;
  }

  filmedFrame(index, take, sheet) {
    const { columns, width, height, mouth } = take;
    const lo = Math.min(Math.floor(index), mouth.length - 1), hi = Math.min(lo + 1, mouth.length - 1);
    const mix = index - lo;
    const g = this.overlay.getContext('2d');
    const draw = i => g.drawImage(sheet, (i % columns) * width, Math.floor(i / columns) * height,
      width, height, 0, 0, this.overlay.width, this.overlay.height);
    g.clearRect(0, 0, this.overlay.width, this.overlay.height);
    draw(lo);
    if (mix > 0.001 && lo !== hi) {
      g.globalAlpha = mix;
      draw(hi);
      g.globalAlpha = 1;
    }
    featherHead(g);
    const anchors = mouth[lo].map((v, n) => v + mix * (mouth[hi][n] - v));
    return { canvas: this.overlay, mouth: triangleMap(this.lips.map(i => this.front[i]),
      [[anchors[0], anchors[1]], [anchors[2], anchors[3]], [anchors[4], anchors[5]]]) };
  }

  draw(ctx, amount, speaking, drawMouth, now, chart) {
    let frame, alpha;
    if (chart?.playReturn) {
      const progress = clamp((now - chart.homeward) / (chart.end - chart.homeward));
      frame = this.filmedFrame(progress * (chart.returnTake.mouth.length - 1), chart.returnTake, this.returnSheet);
      // 고개가 다 돌아온 뒤에도 잔머리는 계속 움직인다. 끝에서만 현재 정면 표정에 포갠다.
      alpha = clamp((chart.end - now) / 160);
    } else if (this.useTake && chart) {
      frame = this.filmedFrame(takePosition(this.take, now, chart), this.take, this.sheet);
      alpha = clamp(amount / 0.018);
    } else {
      frame = this.frame(amount);
      alpha = clamp(amount / 0.18);
    }
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(frame.canvas, LEFT, 0, WIDTH, HEIGHT);
    if (speaking) {
      ctx.transform(...frame.mouth);
      drawMouth(ctx);
    }
    ctx.restore();
  }
}
