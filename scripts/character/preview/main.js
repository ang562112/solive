// 솔루미 미리보기(Task 6 확인용 — 실제 화면은 Task 9 캐릭터 룸).
// 엔진은 td-wt-aki/public/js/tk-*.js 복사본(./js/). 그림 묶음은 /img/solumi/ (serve.mjs 가 public/img 를 붙여 준다).
// ?debug 면 window.__stageAvatar(엔진)와 window.__preview(캡처 도우미, capture.mjs 가 쓴다)를 연다.
import { Avatar } from './js/tk-avatar.js';

const DEBUG = new URLSearchParams(location.search).has('debug');
const canvas = document.getElementById('avatar');
const status = document.getElementById('status');
const av = new Avatar(canvas, '/img/solumi/');

const state = { mouth: null, talking: false, timer: 0 };
av.mouth = () => state.mouth;
av.isPlaying = () => state.talking;

// 말하는 흉내: 입모양을 차례로(실제 립싱크는 Task 9 가 음성 정렬로 채운다)
const TALK = ['a', 'i', null, 'u', 'e', 'm', 'o', 'a', null, 'e', 'i', 'o', 'm', 'a'];
function talk(on) {
  state.talking = on;
  clearInterval(state.timer);
  state.mouth = null;
  if (!on) return;
  let k = 0;
  state.timer = setInterval(() => { state.mouth = TALK[k++ % TALK.length] ? { v: TALK[(k - 1) % TALK.length], w: 1 } : null; }, 115);
}

function buttons(el, items, onPick) {
  el.replaceChildren(...items.map(([label, value]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', () => {
      for (const x of el.children) x.setAttribute('aria-pressed', 'false');
      b.setAttribute('aria-pressed', 'true');
      onPick(value);
    });
    return b;
  }));
}

// 캡처 도우미: 상태를 정하고(포즈·표정·입·깜빡임), 2D 원본 캔버스를 대기 상태와 비교한다
const preview = {
  set({ pose = null, expr = 'idle', mouth = null, blink = false, talking = false } = {}) {
    talk(false);
    state.talking = talking;
    state.mouth = mouth ? { v: mouth, w: 1 } : null;
    av.setPose(pose);
    av.setExpression(expr);
    av.blinkAlpha = blink ? () => 1 : preview.noBlink;
    return true;
  },
  noBlink: () => 0,
  // 시선·고개 흔들림을 멈춘다(2D 원본을 대기 상태와 픽셀로 비교할 때)
  freeze() {
    const g = av.motion?.gaze;
    if (g) {
      g.step = () => {};
      for (const k of ['x', 'y', 'headX', 'headY', 'bodyX']) if (k in g) g[k] = 0;
    }
    av.blinkAlpha = preview.noBlink;
    return Boolean(g);
  },
  pixels() {
    const g = canvas.getContext('2d', { willReadFrequently: true });
    return g.getImageData(0, 0, canvas.width, canvas.height).data;
  },
  // ref 와 지금 2D 캔버스 비교: 바뀐 곳 상자, 정해진 타원(regions) 밖에서 바뀐 픽셀 수, 타원 페더 띠의 최대 차이
  compare(ref, regionNames) {
    const now = preview.pixels();
    const S = canvas.width;
    const R = av.m.regions;
    const ells = regionNames.flatMap((n) => (Array.isArray(R[n]) ? R[n] : [R[n]]));
    const inside = (x, y, e, k = 1) => ((x - e.cx) / (e.rx * k)) ** 2 + ((y - e.cy) / (e.ry * k)) ** 2 <= 1;
    let box = null;
    let outside = 0;
    let ringMax = 0;
    let changed = 0;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const i = (y * S + x) * 4;
        const d = Math.max(Math.abs(now[i] - ref[i]), Math.abs(now[i + 1] - ref[i + 1]), Math.abs(now[i + 2] - ref[i + 2]));
        const inAny = ells.some((e) => inside(x, y, e));
        // 페더 띠 = 불투명한 안쪽 타원(1 − feather/min(rx, ry))과 바깥 타원 사이(다른 타원의 안쪽이면 빼고). 여기서 크게 달라지면 패치 가장자리가 보인다
        if (inAny && !ells.some((e) => inside(x, y, e, Math.max(0, 1 - e.feather / Math.min(e.rx, e.ry))))) ringMax = Math.max(ringMax, d);
        if (d <= 20) continue;
        changed++;
        if (!inAny) outside++;
        box = box ? { x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x), y1: Math.max(box.y1, y) } : { x0: x, y0: y, x1: x, y1: y };
      }
    }
    return { changed, outside, ringMax, box };
  },
};

av.load((p) => { status.textContent = `불러오는 중… ${Math.round(p * 100)}%`; })
  .then(async () => {
    av.start();
    await av.posesReady;
    const frames = av.m.frames;
    buttons(document.getElementById('poses'), [['대기', null], ...Object.keys(frames).filter((n) => frames[n].role === 'pose' && !frames[n].speakingExpression).map((n) => [n, n])], (p) => av.setPose(p));
    buttons(document.getElementById('exprs'), [['표정 없음', 'idle'], ...av.expressions.map((e) => [e, e])], (e) => av.setExpression(e));
    buttons(document.getElementById('mouths'), [['조용히', 'quiet'], ['말하기', 'talk'], ...['a', 'i', 'u', 'e', 'o', 'm'].map((v) => [v, v])], (v) => {
      talk(v === 'talk');
      if (v !== 'talk') state.mouth = v === 'quiet' ? null : { v, w: 1 };
    });
    status.textContent = `${Object.keys(frames).length} frames · ${av.puppet ? 'WebGL 그물망' : '2D'} · v ${av.m.v}`;
    if (DEBUG) {
      window.__stageAvatar = av;
      window.__preview = preview;
    }
    document.body.dataset.ready = '1';
  })
  .catch((e) => { status.textContent = '불러오기 실패: ' + e.message; console.error(e); });
