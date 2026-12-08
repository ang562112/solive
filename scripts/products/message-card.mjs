// Solumi Special Collection — the message card (assets-private/solumi_collection/message.png, 1200×1600).
// Laid out as HTML and photographed with headless Chrome (playwright-core), so Korean, English and Japanese
// each get a real serif font. Portrait = the upper part of the idle cut original (scripts/character/raw/idle.png).
//
//   node scripts/products/message-card.mjs          (then: python scripts/products/build-images.py)
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PW = process.env.PLAYWRIGHT_CORE || '/Users/pokki/Desktop/SSNS/shorts-channel/node_modules/playwright-core/index.mjs';
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = join(ROOT, 'assets-private/solumi_collection/message.png');
const PORTRAIT = join(ROOT, 'scripts/character/raw/idle.png');
const W = 1200;
const H = 1600;

export const MESSAGE = {
  ko: ['와 줘서 고마워요.', '오늘 밤 부티크 창가에', '별 하나 더 켜 둘게요.'],
  en: ['Thank you for coming by.', "I'll leave one more star on", 'in the window tonight.'],
  ja: ['来てくれてありがとうございます。', '今夜は窓辺に、星をひとつ多く', '灯しておきますね。'],
  sign: 'Solumi · 솔루미 · ソルミ',
};

// small falling stars: fixed seed so the card is the same every run
function stars(n, seed = 42) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out = [];
  while (out.length < n) {
    const x = Math.round(rnd() * W);
    const y = Math.round(rnd() * H);
    if (x > 190 && x < W - 190 && y > 560 && y < 1500) continue; // keep the text column clear
    const r = 4 + rnd() * 9;
    const o = (0.25 + rnd() * 0.55).toFixed(2);
    const c = rnd() < 0.25 ? '#D8B878' : rnd() < 0.5 ? '#F5F3FF' : '#C4B5FD';
    out.push(`<svg class="s" style="left:${x}px;top:${y}px;width:${r * 2}px;height:${r * 2}px;opacity:${o}" viewBox="-10 -10 20 20"><path d="M0-10C.6-2 2-.6 10 0 2 .6.6 2 0 10-.6 2-2 .6-10 0-2-.6-.6-2 0-10Z" fill="${c}"/></svg>`);
  }
  return out.join('');
}

function html() {
  const star = readFileSync(join(ROOT, 'public/img/brand/star.svg'), 'utf8');
  const lines = (arr, cls) => arr.map((t) => `<div class="${cls}">${t}</div>`).join('');
  return `<!doctype html><meta charset="utf-8"><style>
  * { margin: 0; box-sizing: border-box; }
  html, body { width: ${W}px; height: ${H}px; background: #10101C; overflow: hidden; }
  .card { position: relative; width: ${W}px; height: ${H}px; color: #F5F3FF;
    background: radial-gradient(120% 70% at 50% 18%, #2A2550 0%, #1C1B2B 45%, #10101C 100%); }
  .s { position: absolute; }
  .frame { position: absolute; inset: 40px; border: 2px solid rgba(216,184,120,.75); border-radius: 28px; }
  .frame::after { content: ''; position: absolute; inset: 10px; border: 1px solid rgba(216,184,120,.35); border-radius: 20px; }
  .col { position: absolute; inset: 40px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
  .portrait { width: 340px; height: 340px; border-radius: 50%; flex: none;
    background: url('${pathToFileURL(PORTRAIT).href}') 50% 16% / 168% auto no-repeat;
    box-shadow: 0 0 0 4px #D8B878, 0 0 0 12px rgba(216,184,120,.18), 0 0 90px 20px rgba(167,139,250,.45); }
  .divider { margin: 46px 0 34px; color: #D8B878; font-size: 26px; letter-spacing: 18px; padding-left: 18px; }
  .ko { font-family: 'AppleMyungjo', 'Nanum Myeongjo', serif; font-size: 46px; line-height: 1.5; }
  .en { font-family: 'Hoefler Text', 'Cormorant Garamond', Georgia, serif; font-style: italic; font-size: 40px; line-height: 1.4; color: #DDD6FE; }
  .ja { font-family: 'Hiragino Mincho ProN', 'YuMincho', serif; font-size: 34px; line-height: 1.6; color: #C4B5FD; }
  .gap { height: 40px; }
  .sign { margin-top: 56px; font-family: 'Hoefler Text', Georgia, serif; font-size: 32px; color: #D8B878; letter-spacing: 1px; }
  .logo { margin-top: 34px; opacity: .9; }
  .logo svg { width: 184px; height: 64px; display: block; }
</style>
<div class="card">
  ${stars(70)}
  <div class="frame"></div>
  <div class="col">
    <div class="portrait"></div>
    <div class="divider">✦ ✦ ✦</div>
    <div class="msg">
      ${lines(MESSAGE.ko, 'ko')}<div class="gap"></div>
      ${lines(MESSAGE.en, 'en')}<div class="gap"></div>
      ${lines(MESSAGE.ja, 'ja')}
    </div>
    <div class="sign">— ${MESSAGE.sign}</div>
    <div class="logo">${star}</div>
  </div>
</div>`;
}

async function main() {
  statSync(PORTRAIT); // fail early with ENOENT if the idle cut original is missing
  const { chromium } = await import(PW);
  const dir = mkdtempSync(join(tmpdir(), 'solive-message-card-'));
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    const file = join(dir, 'card.html');
    writeFileSync(file, html());
    await page.goto(pathToFileURL(file).href);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => {
      const el = document.querySelector('.portrait');
      return el && getComputedStyle(el).backgroundImage.startsWith('url(');
    });
    await page.waitForTimeout(300);
    mkdirSync(join(ROOT, 'assets-private/solumi_collection'), { recursive: true });
    const tmp = `${OUT}.tmp.png`;
    await page.screenshot({ path: tmp, type: 'png' });
    renameSync(tmp, OUT);
    console.log(`${relative(ROOT, OUT)}  ${W}x${H}  ${Math.round(statSync(OUT).size / 1024)} KB`);
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
