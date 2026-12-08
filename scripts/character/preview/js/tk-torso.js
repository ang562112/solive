// 1024px 정면 원화의 잘린 파츠를 원래 위치에 놓는다. 가려졌던 목·귀 옆·방은 아틀라스에 들어 있다.
export class TorsoRig {
  constructor(image, rig) {
    this.image = image;
    this.layers = rig.layers;
    this.roots = rig.hairRoots;
    this.hairCurves = rig.hairCurves;
    this.lockCanvases = {};
  }

  drawPart(g, name) {
    const [x, y, w, h, dx, dy] = this.layers[name];
    g.drawImage(this.image, x, y, w, h, dx, dy, w, h);
  }

  drawBody(g, motion) {
    this.drawPart(g, 'room');
    const lean = motion.lean, weight = motion.gaze.bodyX;
    g.save();
    // 갈비뼈가 확장될 때 양쪽 어깨 높이가 조금 다르다. 허리 아래쪽을 축으로 둔다.
    g.translate(510 + lean * 2.2 + weight * 6, 918 + motion.shoulder * 1024 - lean * 3.4);
    g.transform(1 + lean * 0.035 + motion.breath * 0.003, motion.shoulderRoll,
      -weight * 0.019, 1 + lean * 0.022 + motion.breath * 0.005, 0, 0);
    g.translate(-510, -918);
    this.drawPart(g, 'torso');
    g.restore();
  }

  placeHead(g, motion, reactionLift) {
    const { lean, chart, turn, gaze } = motion;
    // 목 아래쪽을 축으로 삼아 시선·입술과 귀걸이가 얼굴에 그대로 붙어 있도록 한다.
    const x = 512 + lean * 2.6 + (chart?.x || 0) * turn * 4 + gaze.bodyX * 10 + gaze.headX * 9;
    const y = 603 + 1024 * (motion.shoulder * 0.73 + motion.drop + reactionLift + lean * 0.002) + gaze.headY * 7;
    g.translate(x, y);
    g.rotate(motion.angle + gaze.headX * 0.032 - gaze.bodyX * 0.018);
    // 목 축에서 고개가 돌아갈 때 얼굴 너비가 살짝 줄고, 위·아래를 볼 때 턱 길이가 달라진다.
    g.transform(1 + lean * 0.052 - Math.abs(gaze.headX) * 0.021, 0,
      -gaze.headX * 0.033, 1 + lean * 0.049 - gaze.headY * 0.016, 0, 0);
    g.translate(-512, -603);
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
    const margin = 10;
    let lock = this.lockCanvases[part];
    if (!lock) {
      const canvas = document.createElement('canvas');
      canvas.width = width + margin * 2;
      canvas.height = height;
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
}
