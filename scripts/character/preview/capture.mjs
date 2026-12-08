// 솔루미 컷별 캡처(헤드리스 Chrome, WebGL): node scripts/character/preview/capture.mjs
// 1) 시선·흔들림을 멈추고 2D 원본 캔버스를 대기 상태와 픽셀로 비교 — 입·눈 패치가 정해진 타원 밖을 바꾸지 않는지, 페더 띠에서 튀지 않는지
// 2) 컷마다 무대(그물망 화면) 캡처 → docs/screens/solumi-<컷>.png, 얼굴 확대 모음 solumi-faces.png, 전체 모음 solumi-cuts.png
// 3) 가만히 있어도 움직이는지(0.6초 간격 두 장이 다른지), 동작 줄이기(2D)에서 듣기·생각 포즈 그림
// 서버(빈 포트)와 브라우저는 끝나면 끈다.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const SHOTS = path.join(ROOT, 'docs/screens');
const PW = process.env.PLAYWRIGHT_CORE || '/Users/pokki/Desktop/SSNS/shorts-channel/node_modules/playwright-core/index.mjs';
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FFMPEG = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
const { chromium } = await import(PW);

// [파일 이름, 상태, 비교할 영역(패치 컷만)]
const CUTS = [
  ['idle', {}, null],
  ...['a', 'i', 'u', 'e', 'o', 'm'].map((v) => [`speaking_${v}`, { mouth: v, talking: true }, ['mouth']]),
  ['blink', { blink: true }, ['lids']],
  ['happy', { expr: 'happy' }, ['reactionEyes', 'reactionMouth']],
  ['happy-talk-a', { expr: 'happy', mouth: 'a', talking: true }, ['reactionEyes', 'reactionMouth']],
  ['happy-talk-i', { expr: 'happy', mouth: 'i', talking: true }, ['reactionEyes', 'reactionMouth']],
  ['surprised', { expr: 'surprised' }, ['reactionEyes', 'reactionMouth']],
  ['surprised-talk-o', { expr: 'surprised', mouth: 'o', talking: true }, ['reactionEyes', 'reactionMouth']],
  ['listening', { pose: 'listening' }, null],
  ['thinking', { pose: 'thinking' }, null],
  ['hello', { pose: 'hello' }, null],
  ['thanks', { pose: 'thanks' }, null],
];

fs.mkdirSync(SHOTS, { recursive: true });
const { server, url } = await serve(0);
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const result = { checks: {}, motion: null, errors: [] };
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 1000 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => result.errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') result.errors.push(m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) result.errors.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  await page.goto(`${url}/?debug`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
  result.webgl = await page.evaluate(() => Boolean(window.__stageAvatar.puppet));
  result.version = await page.evaluate(() => window.__stageAvatar.m.v);

  // 3) 움직임: 멈추기 전에 0.6초 간격 두 장
  const stage = page.locator('#stage');
  await page.waitForTimeout(800);
  const m0 = await stage.screenshot();
  await page.waitForTimeout(600);
  const m1 = await stage.screenshot();
  result.motion = { moved: !m0.equals(m1) };

  // 1) 픽셀 비교 — 대기 상태 기준
  await page.evaluate(() => { window.__preview.freeze(); window.__preview.set({}); });
  await page.waitForTimeout(900);
  await page.evaluate(() => { window.__ref = window.__preview.pixels(); });

  const face = await page.evaluate(() => {
    const r = document.getElementById('stage').getBoundingClientRect();
    const k = r.width / 1024; // 그림 1024 → 화면
    return { x: r.x + 300 * k, y: r.y + 250 * k, width: 430 * k, height: 360 * k };
  });
  const faceShots = [];
  const stageShots = [];
  for (const [name, st, regions] of CUTS) {
    await page.evaluate((s) => window.__preview.set(s), st);
    await page.waitForTimeout(st.pose ? 1000 : 800);
    if (regions) result.checks[name] = await page.evaluate(([r]) => window.__preview.compare(window.__ref, r), [regions]);
    const file = path.join(SHOTS, `solumi-${name}.png`);
    await stage.screenshot({ path: file });
    stageShots.push(file);
    const ff = path.join(SHOTS, `.face-${name}.png`);
    await page.screenshot({ path: ff, clip: face });
    faceShots.push([name, ff]);
  }

  // 동작 줄이기(2D): 듣기·생각 포즈는 그림 컷 그대로 보인다
  const still = await browser.newPage({ viewport: { width: 900, height: 1000 }, reducedMotion: 'reduce' });
  await still.goto(`${url}/?debug`);
  await still.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
  result.reducedMotionPuppet = await still.evaluate(() => Boolean(window.__stageAvatar.puppet));
  for (const pose of ['listening', 'thinking']) {
    await still.evaluate((p) => window.__preview.set({ pose: p }), pose);
    await still.waitForTimeout(700);
    await still.locator('#stage').screenshot({ path: path.join(SHOTS, `solumi-${pose}-still.png`) });
  }
  await still.close();

  // 모음 그림: 얼굴 확대(라벨 없이 CUTS 순서대로) · 무대 전체
  const sheet = (files, cols, w, out) => {
    const n = files.length;
    const inputs = files.flatMap((f) => ['-i', f]);
    const scaled = files.map((_, i) => `[${i}]scale=${w}:-2[s${i}]`).join(';');
    // 칸 높이는 첫 그림 기준(모두 같은 크기로 찍었다)
    const layout = files.map((_, i) => `${(i % cols) * w}_${Math.floor(i / cols) === 0 ? 0 : Array(Math.floor(i / cols)).fill('h0').join('+')}`).join('|');
    execFileSync(FFMPEG, ['-loglevel', 'error', '-y', ...inputs, '-filter_complex', `${scaled};${files.map((_, i) => `[s${i}]`).join('')}xstack=inputs=${n}:layout=${layout}:fill=0x10101C`, '-frames:v', '1', out]);
  };
  sheet(faceShots.map(([, f]) => f), 5, 344, path.join(SHOTS, 'solumi-faces.png'));
  sheet(stageShots, 5, 300, path.join(SHOTS, 'solumi-cuts.png'));
  for (const [, f] of faceShots) fs.rmSync(f);
  result.faceOrder = faceShots.map(([n]) => n);
} finally {
  await browser.close();
  server.close();
}
console.log(JSON.stringify(result, null, 1));
