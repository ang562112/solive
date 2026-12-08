#!/usr/bin/env node
// 방 배경과 OG 이미지: node scripts/character/make-brand.mjs
//   room.jpg: raw/room-b.png(Codex image_gen 1672×941, 사람 없는 부티크 방) → 1920×1080 JPEG (public/img/solumi/room.jpg)
//   og.png:   brand/og.html(방 배경 + 대기 컷 + 별 로고 + 슬로건)을 헤드리스 Chrome 으로 1200×630 → public/img/brand/og.png
// 로고(public/img/brand/star.svg)는 손으로 쓴 SVG 라 여기서 만들지 않는다. build-assets.mjs 뒤에 돌린다(OG 가 idle.jpg 를 쓴다).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './preview/serve.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const FFMPEG = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
const PW = process.env.PLAYWRIGHT_CORE || '/Users/pokki/Desktop/SSNS/shorts-channel/node_modules/playwright-core/index.mjs';
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROOM_RAW = path.join(HERE, 'raw/room-b.png'); // room-a 는 고르고 남은 후보
const ROOM = path.join(ROOT, 'public/img/solumi/room.jpg');
const OG = path.join(ROOT, 'public/img/brand/og.png');

// 16:9 로 가운데를 자르고(1672×941 → 1672×940.5 이라 거의 그대로) 1920×1080 으로 키운다
execFileSync(FFMPEG, ['-loglevel', 'error', '-y', '-i', ROOM_RAW, '-vf', "crop='min(iw,ih*16/9)':'min(ih,iw*9/16)',scale=1920:1080:flags=lanczos", '-q:v', '3', ROOM]);
console.log(`room.jpg ${(fs.statSync(ROOM).size / 1e3).toFixed(0)} KB`);

const { chromium } = await import(PW);
const { server, url } = await serve(0);
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.goto(`${url}/brand/og.html`);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => Promise.all([...document.images].map((im) => im.decode())));
  await page.screenshot({ path: OG, clip: { x: 0, y: 0, width: 1200, height: 630 } });
  console.log(`og.png ${(fs.statSync(OG).size / 1e3).toFixed(0)} KB`);
} finally {
  await browser.close();
  server.close();
}
