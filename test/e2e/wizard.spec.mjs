// Task 11 e2e — register a character with the wizard, sell it for real on devnet, see the sale in the Creator Studio.
//
//   npm run build && BASE=http://127.0.0.1:4403 node --test test/e2e/wizard.spec.mjs
//       real server only (wrangler dev --port 4403 --local --persist-to .wrangler/state-4403, D1 migrated + seeded).
//       BASE defaults to http://127.0.0.1:4403. Costs devnet SOL from the platform key: one token-account transaction
//       (creator A + the co-creator), one faucet mint for buyer B, one purchase (platform pays the fees).
//       E2E_SCRATCH=<dir> keeps extra evidence shots; E2E_RPC (default the public devnet RPC) is used read-only to
//       look at the payees' token balances after the sale.
//
// What it checks (Task 11 Step 4):
//   W  1440×900 ko, demo wallet A: Studio opens on "솔루미 (데모 창작자 · 읽기 전용)" (no sales in a fresh store →
//      "아직 거래가 없어요") → "새 캐릭터 등록" → 7 steps 이미지 → 이름·세계관 → 성격·말투 → 목소리 → 상품·가격 → 배분 → 공개.
//      A 3 MB picture is refused on the page; the voice step shows the rights notice and one default voice; a price
//      under 0.1 or over 20 (a new buyer's daily limit, final review F1) keeps Next off; a language
//      switch in the middle keeps the draft (R18); split 70 / 25 / 5 with a fresh co-creator wallet → publish →
//      picker → demo wallet → login → POST characters + products: the payees' token accounts are created and confirmed
//      on devnet before the product exists → link + copy + "검수 전이라 공개 목록에는 안 나와요". Not on Explore.
//   B  1440×900 ko, demo wallet B: the link → room with the 'static' renderer and the uploaded picture → chat with the
//      character's own persona → its product card (only its own products) → confirm card 2.80 / 1.00 / 0.20 → demo wallet
//      → test USDC → sign → paid on devnet (Explorer link) → the file is in B's collection. B then buys Solumi's wallpaper
//      (3 tUSDC) so the read-only showcase has one real sale.
//   S  A's Studio "내 캐릭터": the sale, role bars with amounts, the transaction (first 8 characters + Explorer) → price edit
//      on the page (50 refused: the top is 20 = a new buyer's daily limit, final review F1); Solumi stays read-only
//      (PUT → 403); 3 MB upload → 413; the 4th registration of the day → 429.
//      The Solumi tab shows exactly that one wallpaper sale (role bars 2.10 / 0.75 / 0.15, its Explorer link, no buyer).
//      Screenshots: docs/screens/studio-desktop.png (Solumi tab) · studio-mobile.png ("내 캐릭터") · wizard-desktop.png
//      (split step) · wizard-mobile.png (product step).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSigner } from '@solana/kit';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PW = process.env.PLAYWRIGHT_CORE || '/Users/pokki/Desktop/SSNS/shorts-channel/node_modules/playwright-core/index.mjs';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = process.env.SHOTS_DIR || join(ROOT, 'docs', 'screens');
const SCRATCH = process.env.E2E_SCRATCH || null;
const BASE = (process.env.BASE || 'http://127.0.0.1:4403').replace(/\/+$/, '');
const RPC = process.env.E2E_RPC || 'https://api.devnet.solana.com';
const MINT = '9GpKKBCjU38qbj48tAzmA4zoDcaLhWWqKFu5ddxCqwj9';
const EXPLORER_DEVNET = /^https:\/\/explorer\.solana\.com\/tx\/([1-9A-HJ-NP-Za-km-z]{32,100})\?cluster=devnet$/;
const GPU = ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'];
const MB = 1024 * 1024;

const CHAR = {
  ko: '루멘',
  en: 'Lumen',
  ja: 'ルーメン',
  world: '밤하늘 시장 골목 끝, 별빛을 병에 담아 파는 작은 등불 정령. 손님이 고른 별빛마다 얽힌 이야기를 기억한다.',
  personality: '느긋하고 다정하다. 손님이 고른 별빛 이야기를 들려주는 걸 좋아하고, 처음 온 손님에게 특히 친절하다.',
  speech: '짧은 해요체. 기분이 좋으면 문장 끝에 가끔 "반짝"을 붙인다.',
};
const PRODUCT = { title: '별빛 병 일러스트 세트', desc: '별빛 병 그림 2장 (PNG · JPEG).', price: '4' };
const WALLPAPER = 'solumi_wallpaper';

let chromium = null;
let browser = null;
const pageErrors = [];
const results = {}; // printed at the end (report evidence: public addresses and signatures only)
const S = {}; // shared between the tests: A, B, slug, character id, product id, co-creator address, signatures

before(async () => {
  const up = await fetch(`${BASE}/api/config`).then((r) => r.ok, () => false);
  assert.ok(up, `no server at ${BASE} — start: npx wrangler dev --port 4403 --local --persist-to .wrangler/state-4403`);
  ({ chromium } = await import(PW));
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: GPU });
  if (!existsSync(SHOTS)) mkdirSync(SHOTS, { recursive: true });
  if (SCRATCH && !existsSync(SCRATCH)) mkdirSync(SCRATCH, { recursive: true });
});

after(async () => {
  await browser?.close().catch(() => {});
  console.log(`# wizard e2e results ${JSON.stringify(results)}`);
  if (pageErrors.length) console.log(`# page errors ${JSON.stringify(pageErrors)}`);
});

function watchErrors(page, label) {
  page.on('pageerror', (e) => pageErrors.push(`${label}: ${e.message}`));
  page.on('console', (m) => {
    // 401 (signed out), 409 (not enough tUSDC), 413 / 429 / 403 (the refusals this test asks for) are logged as failed resources
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) pageErrors.push(`${label}: ${m.text()}`);
  });
}

async function newPage({ width = 1440, height = 900, locale = 'ko-KR' } = {}, label) {
  const ctx = await browser.newContext({ viewport: { width, height }, locale });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  const page = await ctx.newPage();
  watchErrors(page, label);
  return { ctx, page };
}

async function shot(page, file, { full = false } = {}) {
  await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 8000 }).catch(() => {});
  await page.evaluate(() => Promise.race([
    Promise.all([...document.images].map((i) => (i.decode ? i.decode().catch(() => {}) : null))),
    new Promise((r) => setTimeout(r, 3000)),
  ]));
  await page.waitForTimeout(400);
  await page.screenshot({ path: file, fullPage: full });
}
const scratchShot = (page, name, opts) => (SCRATCH ? shot(page, join(SCRATCH, name), opts) : null);

const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

/** Same-origin API call from the page (its cookie). */
function apiCall(page, method, path, body) {
  return page.evaluate(async ({ method, path, body }) => {
    const res = await fetch(path, {
      method, credentials: 'same-origin',
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }, { method, path, body });
}

/**
 * A picture drawn in the page (no files from elsewhere): 'character' = a jar spirit (webp 720×960),
 * 'jar-a' / 'jar-b' = product pictures (png / jpeg 640×640).
 */
async function paint(page, kind) {
  const b64 = await page.evaluate((kind) => {
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    let seed = kind === 'character' ? 7 : kind === 'jar-a' ? 11 : 23;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const dot = (x, y, rx, ry, color) => { g.fillStyle = color; g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); g.fill(); };
    const sparkle = (x, y, r, color) => {
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(x, y - r);
      g.quadraticCurveTo(x, y, x + r, y);
      g.quadraticCurveTo(x, y, x, y + r);
      g.quadraticCurveTo(x, y, x - r, y);
      g.quadraticCurveTo(x, y, x, y - r);
      g.fill();
    };
    const W = kind === 'character' ? 720 : 640;
    const H = kind === 'character' ? 960 : 640;
    c.width = W;
    c.height = H;
    const sky = kind === 'jar-b' ? ['#10203a', '#1d4d6b', '#0a1424'] : ['#141033', '#2b2160', '#0c0a1f'];
    let gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, sky[0]);
    gr.addColorStop(0.55, sky[1]);
    gr.addColorStop(1, sky[2]);
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    for (let i = 0; i < 160; i += 1) dot(rnd() * W, rnd() * H * 0.8, rnd() * 1.6 + 0.3, rnd() * 1.6 + 0.3, `rgba(255,240,210,${0.3 + rnd() * 0.6})`);
    gr = g.createRadialGradient(W / 2, H * 0.92, 10, W / 2, H * 0.92, W * 0.62);
    gr.addColorStop(0, 'rgba(255,214,140,0.38)');
    gr.addColorStop(1, 'rgba(255,214,140,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    const jx = W / 2;
    const jy = kind === 'character' ? H * 0.6 : H * 0.56;
    const jw = kind === 'character' ? 320 : 280;
    const jh = kind === 'character' ? 400 : 330;
    const glow = kind === 'jar-b' ? ['#eafcff', '#8fe3ff', 'rgba(80,180,255,0)'] : ['#fff6d6', '#ffd98a', 'rgba(255,190,90,0)'];
    g.save();
    g.beginPath();
    g.roundRect(jx - jw / 2, jy - jh / 2, jw, jh, 90);
    g.fillStyle = 'rgba(180,200,255,0.10)';
    g.fill();
    g.lineWidth = 6;
    g.strokeStyle = 'rgba(220,230,255,0.6)';
    g.stroke();
    g.clip();
    gr = g.createRadialGradient(jx, jy + 20, 10, jx, jy + 20, jw * 0.7);
    gr.addColorStop(0, glow[0]);
    gr.addColorStop(0.35, glow[1]);
    gr.addColorStop(1, glow[2]);
    g.fillStyle = gr;
    g.fillRect(jx - jw / 2, jy - jh / 2, jw, jh);
    for (let i = 0; i < 18; i += 1) sparkle(jx - jw / 2 + rnd() * jw, jy - jh / 2 + rnd() * jh, 4 + rnd() * 9, 'rgba(255,255,255,0.85)');
    g.restore();
    g.fillStyle = '#d3a63c';
    g.beginPath();
    g.roundRect(jx - jw * 0.36, jy - jh / 2 - 48, jw * 0.72, 58, 18);
    g.fill();
    g.fillStyle = '#8a6a22';
    g.fillRect(jx - jw * 0.36, jy - jh / 2 - 4, jw * 0.72, 8);
    if (kind === 'character') {
      dot(jx - 50, jy + 6, 15, 22, '#3b2a14');
      dot(jx + 50, jy + 6, 15, 22, '#3b2a14');
      dot(jx - 45, jy - 3, 5, 5, '#ffffff');
      dot(jx + 55, jy - 3, 5, 5, '#ffffff');
      dot(jx - 86, jy + 44, 24, 12, 'rgba(255,120,150,0.55)');
      dot(jx + 86, jy + 44, 24, 12, 'rgba(255,120,150,0.55)');
      g.strokeStyle = '#3b2a14';
      g.lineWidth = 6;
      g.lineCap = 'round';
      g.beginPath();
      g.arc(jx, jy + 36, 18, 0.15 * Math.PI, 0.85 * Math.PI);
      g.stroke();
      sparkle(jx + 190, jy - 250, 26, '#ffe3a0');
      sparkle(jx - 210, jy - 120, 16, '#c9b8ff');
    }
    const type = kind === 'character' ? 'image/webp' : kind === 'jar-a' ? 'image/png' : 'image/jpeg';
    return c.toDataURL(type, 0.9).split(',')[1];
  }, kind);
  const meta = { character: ['lumen.webp', 'image/webp'], 'jar-a': ['jar-a.png', 'image/png'], 'jar-b': ['jar-b.jpg', 'image/jpeg'] }[kind];
  return { name: meta[0], mimeType: meta[1], buffer: Buffer.from(b64, 'base64') };
}

/** No wallet yet → picker → demo wallet (always last) → login message → sign. */
async function demoLogin(page) {
  await page.waitForSelector('dialog.sheet--wallets[open]', { timeout: 15000 });
  await page.locator('dialog.sheet--wallets .wallet-option').last().click();
  await page.waitForSelector('dialog.sheet--sign[open] .sign__message', { timeout: 15000 });
  await page.click('dialog.sheet--sign[open] .btn--primary');
  await page.waitForFunction(() => !document.querySelector('dialog.sheet--sign[open]'), null, { timeout: 15000 });
  return page.evaluate(() => JSON.parse(localStorage.getItem('solive.demoWallet') || 'null')?.address ?? null);
}

async function tokenBalance(owner) {
  for (let i = 0; i < 4; i += 1) {
    try {
      const res = await fetch(RPC, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [owner, { mint: MINT }, { encoding: 'jsonParsed', commitment: 'confirmed' }] }),
      });
      const j = await res.json();
      if (j.result) return j.result.value.reduce((s, a) => s + Number(a.account.data.parsed.info.tokenAmount.amount), 0);
    } catch { /* try again */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null; // the public RPC did not answer: not counted as a failure of the app
}

test('W · desktop ko, wallet A: Studio (read-only Solumi, no sales yet) → 7-step wizard → publish with real payee accounts → link', { timeout: 300_000 }, async () => {
  const A = await newPage({}, 'A 1440 ko');
  S.A = A;
  const { page } = A;

  // Studio: the read-only Solumi tab first; a fresh store has no sales, so the page says so (no sample numbers)
  await page.goto(`${BASE}/#/studio`);
  await page.waitForSelector('.studio[data-ready="showcase"]', { timeout: 20000 });
  const tabs = await page.$$eval('.studio-tab', (els) => els.map((e) => ({ text: e.textContent.trim(), on: e.getAttribute('aria-selected') })));
  assert.deepEqual(tabs, [{ text: '솔루미 (데모 창작자 · 읽기 전용)', on: 'true' }, { text: '내 캐릭터', on: 'false' }]);
  const empty = await page.$$eval('.ledger__empty, .studio-empty', (els) => els.map((e) => e.textContent.trim()));
  const sc0 = (await apiCall(page, 'GET', '/api/studio/showcase/solumi')).body;
  results.showcaseBefore = sc0?.totals;
  S.rolesBefore = Object.fromEntries((sc0?.roles || []).map((r) => [r.role, r.units]));
  S.wallpaperSalesBefore = sc0?.products?.find((p) => p.id === WALLPAPER)?.sales ?? 0;
  if (!results.showcaseBefore?.sales) assert.deepEqual(empty, ['아직 거래가 없어요', '아직 거래가 없어요'], 'no sales: the ledger and the transaction list both say so');
  assert.equal(await page.$$eval('.page--studio input, .page--studio .switch', (els) => els.length), 0, 'Solumi has no edit controls');
  // every active Solumi product of the seed (3 + Task G's 6 goods, R39 + Task F1's name voice) — counted from the seed,
  // so a new seed product does not need this file changed (R4)
  const seeded = JSON.parse(readFileSync(join(ROOT, 'seed', 'solumi.json'), 'utf8')).products
    .filter((p) => p.character_id === 'solumi' && (p.active ?? 1) === 1);
  assert.ok(seeded.length >= 10);
  assert.equal(await page.$$eval('.goods__item', (els) => els.length), seeded.length);
  assert.deepEqual(await page.$$eval('.goods__item:first-child .goods__share', (els) => els.map((e) => e.textContent)), ['원작자 70%', '음성·콘텐츠 제작자 25%', '플랫폼 5%']);
  await scratchShot(page, 'studio-showcase-empty-1440.png');

  // → the wizard
  await page.click('.studio-top__new');
  await page.waitForSelector('.wiz[data-step="image"]');
  assert.deepEqual(await page.$$eval('.wiz-steps__label', (els) => els.map((e) => e.textContent)), ['이미지', '이름·세계관', '성격·말투', '목소리', '상품·가격', '배분', '공개']);
  assert.equal(await page.isDisabled('.wiz-next'), true, 'no picture yet');

  // 1 picture: 3 MB is refused on the page, then the real one
  const big = Buffer.alloc(3 * MB, 1);
  big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  await page.setInputFiles('.drop input[type=file]', { name: 'big.png', mimeType: 'image/png', buffer: big });
  assert.equal((await page.textContent('.wiz-panel__problem')).trim(), '그림은 한 장에 2MB 이하여야 해요');
  assert.equal(await page.isDisabled('.wiz-next'), true);
  const picture = await paint(page, 'character');
  results.pictureBytes = picture.buffer.length;
  await page.setInputFiles('.drop input[type=file]', picture);
  await page.waitForSelector('.drop.has-image .drop__img');
  await page.waitForSelector('.wiz-card__img');
  await page.click('.wiz-next');

  // 2 name · world
  await page.waitForSelector('.wiz[data-step="about"]');
  await page.fill('.field-row input[lang="ko"]', CHAR.ko);
  await page.fill('.field-row input[lang="en"]', CHAR.en);
  await page.fill('.field-row input[lang="ja"]', CHAR.ja);
  assert.equal(await page.isDisabled('.wiz-next'), true, 'the world is still empty');
  await page.fill('.wiz-panel__body textarea', CHAR.world);
  assert.equal((await page.textContent('.wiz-card__name')).trim(), CHAR.ko, 'the preview follows the name');
  await page.click('.wiz-next');

  // 3 personality · way of talking
  await page.waitForSelector('.wiz[data-step="persona"]');
  const areas = page.locator('.wiz-panel__body textarea');
  await areas.nth(0).fill(CHAR.personality);
  await areas.nth(1).fill(CHAR.speech);
  await page.click('.wiz-next');

  // 4 voice: the rights notice + exactly one default voice
  await page.waitForSelector('.wiz[data-step="voice"]');
  assert.equal((await page.textContent('.wiz-notice')).trim(), '사용 권한이 확보된 목소리만 쓸 수 있어요.');
  assert.equal(await page.$$eval('.voice-option', (els) => els.length), 1);
  assert.equal(await page.$eval('.voice-option input', (i) => i.checked && i.value), 'default');
  await scratchShot(page, 'wizard-voice-1440.png');
  await page.click('.wiz-next');

  // 5 product · price: image set, title, description, 4 tUSDC, two pictures
  await page.waitForSelector('.wiz[data-step="product"]');
  const titleInput = page.locator('.wiz-panel__body input[type="text"]').first();
  await titleInput.fill(PRODUCT.title);
  await page.locator('.wiz-panel__body textarea').fill(PRODUCT.desc);
  await page.fill('.field__input--price', '0.05');
  assert.equal(await page.isDisabled('.wiz-next'), true, '0.05 is under the 0.1 minimum');
  // the top is a new buyer's daily limit (20): a dearer product could never be bought from the screens (final review F1)
  assert.equal((await page.textContent('.field--price .field__hint')).trim(), '0.1~20 · test USDC · devnet');
  for (const over of ['20.01', '50', '100']) {
    await page.fill('.field__input--price', over);
    assert.equal(await page.isDisabled('.wiz-next'), true, `${over} is over the 20 maximum`);
  }
  await page.locator('.field__input--price').blur(); // leaving the box says why Next stays off
  assert.equal((await page.textContent('.wiz-panel__problem')).trim(), '가격은 0.1~20 tUSDC예요 (구매자 하루 한도가 20이에요)');
  await page.fill('.field__input--price', '20');
  assert.equal(await page.isDisabled('.wiz-next'), false, '20 is allowed');
  assert.equal(await page.isHidden('.wiz-panel__problem'), true, 'typing clears the note');
  await page.fill('.field__input--price', PRODUCT.price);
  const files = [await paint(page, 'jar-a'), await paint(page, 'jar-b')];
  await page.setInputFiles('.thumbs__add input[type=file]', files);
  await page.waitForFunction(() => document.querySelectorAll('.thumbs__item:not(.thumbs__item--add)').length === 2);

  // a language switch in the middle keeps the draft (unmount → mount, R18)
  await page.click('.lang-switch__btn[lang="en"]');
  await page.waitForFunction(() => document.querySelector('.wiz-panel__title')?.textContent === 'Product & price');
  assert.equal(await page.locator('.wiz-panel__body input[type="text"]').first().inputValue(), PRODUCT.title);
  assert.equal(await page.inputValue('.field__input--price'), PRODUCT.price);
  assert.equal(await page.$$eval('.thumbs__item:not(.thumbs__item--add)', (els) => els.length), 2);
  results.langSwitchKeptDraft = true;
  await page.click('.lang-switch__btn[lang="ko"]');
  await page.waitForFunction(() => document.querySelector('.wiz-panel__title')?.textContent === '상품·가격');
  await page.click('.wiz-next');

  // 6 split: 95 / 5 alone, then a co-creator at 25 % → 70 / 25 / 5 with the amounts of a 4 tUSDC sale
  await page.waitForSelector('.wiz[data-step="split"]');
  assert.deepEqual(await page.$$eval('.split-view__pct', (els) => els.map((e) => e.textContent)), ['95%', '5%']);
  const co = await generateKeyPairSigner();
  S.co = co.address;
  await page.click('.co-add');
  await page.waitForSelector('.co-box');
  await page.locator('.co-box input[type="text"]').first().fill('별빛 채색가');
  await page.fill('.co-box .field__input--mono', 'not-an-address');
  assert.equal(await page.isDisabled('.wiz-next'), true, 'a bad co-creator address stops the step');
  await page.fill('.co-box .field__input--mono', co.address);
  assert.equal(await page.inputValue('.co-box__range'), '25');
  assert.deepEqual(await page.$$eval('.split-view__pct', (els) => els.map((e) => e.textContent)), ['70%', '25%', '5%']);
  assert.deepEqual(await page.$$eval('.split-view__amount', (els) => els.map((e) => e.textContent)), ['2.80 tUSDC', '1.00 tUSDC', '0.20 tUSDC']);
  assert.equal(await noSideScroll(page), 0);
  await shot(page, join(SHOTS, 'wizard-desktop.png'));
  await page.click('.wiz-next');

  // 7 publish: summary → sign in with demo wallet A → register + product (payee accounts on devnet) → link
  await page.waitForSelector('.wiz[data-step="publish"] .publish__go');
  assert.match(await page.textContent('.wiz-summary'), /루멘[\s\S]*별빛 병 일러스트 세트 · 4\.00 tUSDC[\s\S]*창작자 \(나\) 70% · 별빛 채색가 25% · 플랫폼 \(고정\) 5%/);
  const productRes = page.waitForResponse((r) => /\/api\/studio\/characters\/ch_[0-9a-f]{16}\/products$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST', { timeout: 150_000 });
  const charRes = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/studio/characters' && r.request().method() === 'POST', { timeout: 60_000 });
  const t0 = Date.now();
  await page.click('.publish__go');
  S.walletA = await demoLogin(page);
  assert.ok(S.walletA, 'demo wallet A');
  const cr = await charRes;
  assert.equal(cr.status(), 201);
  const created = await cr.json();
  assert.match(created.slug, /^lumen-[0-9a-f]{8}$/);
  assert.equal(created.url, `#/room/${created.slug}`);
  S.slug = created.slug;
  S.charId = created.id;
  await page.waitForSelector('.publish__status:not(:empty)', { timeout: 20000 }).catch(() => {});
  const pr = await productRes;
  const product = await pr.json();
  assert.equal(pr.status(), 201, JSON.stringify(product).slice(0, 200));
  S.productId = product.id;
  results.publishMs = Date.now() - t0;
  // the server made the payees' token accounts (A and the co-creator are new wallets) and waited for "confirmed"
  assert.equal(product.ata.status, 'confirmed', JSON.stringify(product.ata));
  assert.equal(product.ata.created, 2, 'owner A + co-creator');
  assert.match(product.ata.explorer, EXPLORER_DEVNET);
  results.ata = { status: product.ata.status, created: product.ata.created, signature: product.ata.signature, explorer: product.ata.explorer };
  S.ataSig = product.ata.signature;

  await page.waitForSelector('.done', { timeout: 30000 });
  assert.equal((await page.textContent('.done__note')).trim(), '검수 전이라 공개 목록에는 안 나와요');
  const link = await page.inputValue('.done__link');
  assert.equal(link, `${BASE}/#/room/${S.slug}`);
  S.link = link;
  await page.click('.done__copy');
  await page.waitForSelector('.toast');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link, 'the copy button puts the link on the clipboard');
  await scratchShot(page, 'wizard-done-1440.png');

  // what the server holds: splits 7000 / 2500 / 500 (A, co-creator, platform), link-only, static renderer, own picture
  const mine = await apiCall(page, 'GET', '/api/studio/mine');
  assert.equal(mine.status, 200);
  const ch = mine.body.characters.find((c) => c.slug === S.slug);
  assert.ok(ch, 'the character is in "my characters"');
  const order = ['owner', 'co', 'platform'];
  const splits = [...ch.products[0].splits].sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role)).map((s) => [s.role, s.bps, s.wallet ?? null]);
  assert.deepEqual(splits.map(([r, b]) => [r, b]), [['owner', 7000], ['co', 2500], ['platform', 500]]);
  assert.equal(splits[0][2], S.walletA);
  assert.equal(splits[1][2], S.co);
  const detail = await apiCall(page, 'GET', `/api/characters/${S.slug}`);
  assert.equal(detail.status, 200);
  const dc = detail.body.character ?? detail.body;
  assert.equal(dc.renderer, 'static');
  assert.equal(dc.image_key ?? dc.imageKey, `/api/character-image/${S.charId}`);
  const list = await apiCall(page, 'GET', '/api/characters');
  assert.ok(!JSON.stringify(list.body).includes(S.slug), 'not on the public list before review');
  results.registered = { slug: S.slug, character: S.charId, product: S.productId, walletA: S.walletA, coCreator: S.co };

  // A's "내 캐릭터" before any sale: the character and its product, and no sample numbers
  await page.click('.done__actions a[href="#/studio?tab=mine"]');
  await page.waitForSelector(`.studio[data-ready="mine"] .mychar[data-slug="${S.slug}"]`, { timeout: 20000 });
  assert.deepEqual(await page.$$eval('.ledger--mine .ledger__empty, .txlog .studio-empty', (els) => els.map((e) => e.textContent.trim())), ['아직 거래가 없어요', '아직 거래가 없어요']);
  assert.equal(await page.$('.ledger--mine .bars'), null);
  await scratchShot(page, 'studio-mine-before-sale-1440.png');
});

test('B · desktop ko, wallet B: the link → static room → chat with its own persona → its card → purchase paid on devnet', { timeout: 360_000 }, async () => {
  assert.ok(S.link && S.productId, 'scenario W ran');
  const B = await newPage({}, 'B 1440 ko');
  S.B = B;
  const { page } = B;
  const tts = [];
  page.on('response', (r) => { if (new URL(r.url()).pathname === '/api/tts') tts.push(r.status()); });
  await page.goto(S.link);
  await page.waitForSelector('.room[data-renderer]', { timeout: 30000 });
  assert.equal(await page.getAttribute('.room', 'data-renderer'), 'static', "a wizard character uses the 'static' renderer");
  const img = await page.$eval('.avatar__img', (i) => ({ src: new URL(i.src).pathname, w: i.naturalWidth, h: i.naturalHeight }));
  assert.deepEqual(img, { src: `/api/character-image/${S.charId}`, w: 720, h: 960 }, 'the uploaded picture');
  assert.equal(await page.$('.avatar__canvas'), null);
  const head = await page.evaluate(async (p) => {
    const r = await fetch(p);
    return { status: r.status, type: r.headers.get('content-type'), csp: r.headers.get('content-security-policy'), nosniff: r.headers.get('x-content-type-options') };
  }, img.src);
  assert.equal(head.status, 200);
  assert.equal(head.type, 'image/webp', 'type chosen by the server from the sniffed bytes');
  assert.match(head.csp, /sandbox/);
  assert.equal(head.nosniff, 'nosniff');
  assert.deepEqual(await page.$$eval('.room__chip', (els) => els.map((e) => e.dataset.product)), [S.productId], 'only its own product on the shelf');

  // chat: the model answers as this character (its name, world) and shows only its own product
  await page.fill('.room__input', '안녕! 너는 누구야? 여기서 파는 거 있으면 보여줘.');
  await page.press('.room__input', 'Enter');
  const card = await page.waitForSelector(`.room__log .msg--card [data-product="${S.productId}"]`, { timeout: 45000 }).catch(() => null);
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll('.room__log .msg--bot:not(.msg--greet) .msg__bubble')].at(-1);
    return b && b.textContent.trim().length > 4 && !b.classList.contains('is-typing');
  }, null, { timeout: 45000 });
  await page.waitForTimeout(1500);
  const answer = await page.$$eval('.room__log .msg--bot:not(.msg--greet) .msg__bubble', (els) => els.at(-1).textContent.trim());
  results.chatAnswer = answer;
  assert.match(answer, /루멘|Lumen|ルーメン/, 'it introduces itself by its own name');
  assert.doesNotMatch(answer, /솔루미|Solumi|ソルミ/);
  assert.doesNotMatch(answer, /\[\[/);
  results.cardFrom = card ? 'model' : 'shelf';
  if (!card) {
    await page.click(`.room__chip[data-product="${S.productId}"]`);
    await page.waitForSelector(`.room__log .msg--card [data-product="${S.productId}"]`, { timeout: 10000 });
  }
  const cardIds = await page.$$eval('.room__log .msg--card [data-product]', (els) => [...new Set(els.map((e) => e.dataset.product))]);
  assert.deepEqual(cardIds, [S.productId], 'cards are only this character\'s products');

  // purchase: confirm card (70 / 25 / 5 of 4.00) → demo wallet B → test USDC → sign → paid
  const cardEl = await page.$(`.room__log .msg--card [data-product="${S.productId}"]`);
  await cardEl.$eval('.pcard__buy', (b) => b.click());
  const co = await page.waitForSelector(`.room__log .checkout[data-product="${S.productId}"]`);
  assert.equal((await co.$eval('.checkout__price', (e) => e.textContent)).trim(), '4.00');
  assert.deepEqual(await co.$$eval('.checkout__amount', (els) => els.map((e) => e.textContent.trim())), ['2.80 tUSDC', '1.00 tUSDC', '0.20 tUSDC']);
  assert.deepEqual(await co.$$eval('.checkout__name', (els) => els.map((e) => e.textContent.trim())), ['별빛 채색가', 'Solive'], 'the owner line shows the wallet once (no name)');
  assert.match(await co.$eval('.checkout__net', (e) => e.textContent), /DEVNET/);
  await page.click('.checkout__go');
  S.walletB = await demoLogin(page);
  assert.ok(S.walletB && S.walletB !== S.walletA, 'a second, different demo wallet');
  const NEXT = 'dialog.sheet--sign[open] .sign__list, .checkout--funds:not(.is-busy) .checkout__faucet:not([disabled]), '
    + '.checkout--funds:not(.is-busy) .checkout__go:not([disabled]), .checkout--error, .checkout--failed';
  results.confirmAgain = 0;
  for (let step = 0; ; step += 1) {
    assert.ok(step < 8, 'the transaction sheet came up');
    const next = await page.waitForSelector(NEXT, { timeout: 90000 });
    const kind = await next.evaluate((e) => (e.matches('.sign__list') ? 'sign' : e.matches('.checkout__faucet') ? 'faucet' : e.matches('.checkout__go') ? 'again' : 'bad'));
    if (kind === 'sign') break;
    if (kind === 'bad') assert.fail(`the confirm card stopped: ${(await next.textContent()).trim()}`);
    if (kind === 'faucet') results.faucetStep = true;
    else results.confirmAgain += 1;
    await next.click();
    await page.waitForFunction(() => !!document.querySelector('dialog.sheet--sign[open], .checkout.is-busy'), null, { timeout: 10000 }).catch(() => {});
  }
  const faucetHref = await page.$eval('.checkout .checkout__link:not(.checkout__explorer)', (a) => a.href).catch(() => null);
  if (faucetHref) {
    assert.match(faucetHref, EXPLORER_DEVNET);
    results.faucet = faucetHref;
  }
  assert.match(await page.textContent('dialog.sheet--sign[open]'), /4\.00/);
  await page.click('dialog.sheet--sign[open] .btn--primary');
  await page.waitForSelector('.checkout--paid', { timeout: 120_000 });
  const href = await page.getAttribute('.checkout--paid .checkout__explorer', 'href');
  const m = EXPLORER_DEVNET.exec(href);
  assert.ok(m, `devnet Explorer link (${href})`);
  S.paySig = m[1];
  results.purchase = { explorer: href, walletB: S.walletB };
  results.ttsStatuses = tts;

  // B owns it: the collection lists it and the original file downloads
  const coll = await apiCall(page, 'GET', '/api/collection');
  assert.equal(coll.status, 200);
  assert.ok(JSON.stringify(coll.body).includes(S.productId), 'in B\'s collection');
  const file = await page.evaluate(async (pid) => {
    const r = await fetch(`/api/files/${pid}/01.png`, { credentials: 'same-origin' });
    const b = new Uint8Array(await r.arrayBuffer());
    return { status: r.status, type: r.headers.get('content-type'), png: b[0] === 0x89 && b[1] === 0x50 };
  }, S.productId);
  assert.deepEqual(file, { status: 200, type: 'image/png', png: true });
  await scratchShot(page, 'room-lumen-paid-1440.png');

  // B also buys Solumi's wallpaper (3 tUSDC, already signed in and funded) so the read-only showcase has a real sale
  await page.goto(`${BASE}/#/room/solumi`);
  await page.waitForSelector('.room[data-renderer]', { timeout: 30000 });
  await page.click(`.room__chip[data-product="${WALLPAPER}"]`);
  const wp = await page.waitForSelector(`.room__log .msg--card [data-product="${WALLPAPER}"]`, { timeout: 10000 });
  await wp.$eval('.pcard__buy', (b) => b.click());
  await page.waitForSelector(`.room__log .checkout[data-product="${WALLPAPER}"]`);
  await page.click(`.checkout[data-product="${WALLPAPER}"] .checkout__go`);
  await page.waitForSelector('dialog.sheet--sign[open] .sign__list', { timeout: 90000 });
  assert.match(await page.textContent('dialog.sheet--sign[open]'), /3\.00/);
  await page.click('dialog.sheet--sign[open] .btn--primary');
  await page.waitForSelector(`.checkout--paid[data-product="${WALLPAPER}"]`, { timeout: 120_000 });
  const wpHref = await page.getAttribute(`.checkout--paid[data-product="${WALLPAPER}"] .checkout__explorer`, 'href');
  const wm = EXPLORER_DEVNET.exec(wpHref);
  assert.ok(wm, `devnet Explorer link (${wpHref})`);
  S.solumiSig = wm[1];
  results.solumiPurchase = wpHref;
});

test('S · A\'s Studio: the sale with role bars and the Explorer link, price edit, Solumi read-only, 413 / 429 on the real server', { timeout: 240_000 }, async () => {
  assert.ok(S.A && S.paySig, 'scenarios W and B ran');
  const { page } = S.A;
  // A's page may still show "내 캐릭터" from before the sale (same hash → no new load): load the page again
  await page.goto(`${BASE}/#/studio?tab=mine`);
  await page.reload();
  await page.waitForSelector('.studio[data-ready="mine"]', { timeout: 20000 });
  const block = await page.waitForSelector(`.mychar[data-slug="${S.slug}"]`);
  assert.match(await block.$eval('.mychar__name', (e) => e.textContent), /루멘/);
  assert.match(await block.$eval('.mygood__sold', (e) => e.textContent), /판매 1 · 4\.00 tUSDC/);
  assert.deepEqual(await block.$$eval('.mygood__share', (els) => els.map((e) => e.textContent)), ['창작자 70%', '별빛 채색가 25%', '플랫폼 5%']);
  assert.match(await page.textContent('.ledger--mine .ledger__value'), /^4\.00$/);
  const bars = await page.$$eval('.ledger--mine .bars__row', (els) => els.map((e) => [e.className.match(/role--(\w+)/)[1], e.querySelector('.bars__amount').textContent]));
  assert.deepEqual(bars, [['owner', '2.80 tUSDC'], ['co', '1.00 tUSDC'], ['platform', '0.20 tUSDC']]);
  const sig = await page.$eval('.txlog__sig', (a) => ({ href: a.href, code: a.querySelector('code').textContent }));
  assert.equal(sig.href, `https://explorer.solana.com/tx/${S.paySig}?cluster=devnet`);
  assert.equal(sig.code, S.paySig.slice(0, 8));
  assert.deepEqual(await page.$$eval('.txlog__chip', (els) => els.map((e) => e.textContent)), ['창작자 2.80', '공동 제작자 1.00', '플랫폼 0.20']);
  assert.equal(await noSideScroll(page), 0);
  await scratchShot(page, 'studio-mine-1440.png');
  await scratchShot(page, 'studio-mine-1440-full.png', { full: true });

  // the read-only Solumi tab: B's wallpaper purchase is its one sale — role bars, amounts, the transaction
  await page.click('.studio-tab[data-tab="showcase"]');
  await page.waitForSelector('.studio[data-ready="showcase"]');
  const before = results.showcaseBefore?.sales ?? 0;
  const showcase = await apiCall(page, 'GET', '/api/studio/showcase/solumi');
  assert.equal(showcase.body.totals.sales, before + 1, 'counts the paid order (and nothing else)');
  // this sale moved each role by exactly 70 / 25 / 5 % of 3.00 (a store from an earlier run may already hold sales)
  const fmtU = (u) => `${(u / 1e6).toFixed(2)} tUSDC`;
  const rolesNow = Object.fromEntries(showcase.body.roles.map((r) => [r.role, r.units]));
  const delta = Object.fromEntries(['original', 'voice', 'platform'].map((r) => [r, (rolesNow[r] ?? 0) - (S.rolesBefore[r] ?? 0)]));
  assert.deepEqual(delta, { original: 2_100_000, voice: 750_000, platform: 150_000 });
  assert.equal(showcase.body.recent[0].signature, S.solumiSig, 'newest transaction first');
  assert.equal(showcase.body.products.find((p) => p.id === WALLPAPER).sales, S.wallpaperSalesBefore + 1);
  // the page shows those numbers: total, role bars with amounts, the transaction (8 characters + Explorer)
  assert.equal((await page.textContent('.ledger__value')).trim(), (showcase.body.totals.revenueUnits / 1e6).toFixed(2));
  const sbars = await page.$$eval('.ledger .bars__row', (els) => els.map((e) => [e.className.match(/role--(\w+)/)[1], e.querySelector('.bars__amount').textContent]));
  assert.deepEqual(sbars, ['original', 'voice', 'platform'].map((r) => [r, fmtU(rolesNow[r])]));
  const ssig = await page.$eval('.txlog__sig', (a) => ({ href: a.href, code: a.querySelector('code').textContent }));
  assert.equal(ssig.href, `https://explorer.solana.com/tx/${S.solumiSig}?cluster=devnet`);
  assert.equal(ssig.code, S.solumiSig.slice(0, 8));
  assert.equal((await page.textContent(`.goods__item:has(img[src*="${WALLPAPER}"]) .goods__count`)).trim(), `판매 ${S.wallpaperSalesBefore + 1}`);
  results.showcaseAfter = showcase.body.totals;
  assert.ok(!JSON.stringify(showcase.body.recent).includes(S.walletB), 'no buyer wallet on the public page');
  assert.equal(await page.$$eval('.page--studio input, .page--studio .switch', (els) => els.length), 0, 'still read-only');
  assert.equal(await noSideScroll(page), 0);
  await shot(page, join(SHOTS, 'studio-desktop.png'));
  await page.click('.studio-tab[data-tab="mine"]');
  await page.waitForSelector(`.studio[data-ready="mine"] .mychar[data-slug="${S.slug}"]`);

  // the money is on chain: A got 2.80, the co-creator 1.00 (read-only look through a public devnet RPC)
  const [balA, balCo] = [await tokenBalance(S.walletA), await tokenBalance(S.co)];
  results.onChain = { walletA: balA, coCreator: balCo };
  if (balA !== null) assert.equal(balA, 2_800_000);
  if (balCo !== null) assert.equal(balCo, 1_000_000);

  // mobile: same page at 375
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(400);
  assert.equal(await noSideScroll(page), 0, 'no sideways scroll at 375');
  await page.$eval('.txlog', (e) => e.scrollIntoView({ block: 'start' })).catch(() => {});
  await page.evaluate(() => scrollTo(0, 0));
  await shot(page, join(SHOTS, 'studio-mobile.png'));
  await scratchShot(page, 'studio-mine-375-full.png', { full: true });

  // the wizard at 375 (a new draft; not published): picture + product step
  await page.goto(`${BASE}/#/studio/new`);
  await page.waitForSelector('.wiz[data-step="image"]');
  assert.equal(await page.$('.drop.has-image'), null, 'a finished draft is not shown again');
  await page.setInputFiles('.drop input[type=file]', await paint(page, 'character'));
  await page.click('.wiz-next');
  await page.fill('.field-row input[lang="ko"]', CHAR.ko);
  await page.fill('.wiz-panel__body textarea', CHAR.world);
  await page.click('.wiz-next');
  await page.locator('.wiz-panel__body textarea').nth(0).fill(CHAR.personality);
  await page.locator('.wiz-panel__body textarea').nth(1).fill(CHAR.speech);
  await page.click('.wiz-next');
  await page.click('.wiz-next');
  await page.waitForSelector('.wiz[data-step="product"]');
  await page.locator('.wiz-panel__body input[type="text"]').first().fill(PRODUCT.title);
  await page.locator('.wiz-panel__body textarea').fill(PRODUCT.desc);
  await page.setInputFiles('.thumbs__add input[type=file]', [await paint(page, 'jar-a'), await paint(page, 'jar-b')]);
  await page.waitForFunction(() => document.querySelectorAll('.thumbs__item:not(.thumbs__item--add)').length === 2);
  assert.equal(await noSideScroll(page), 0, 'no sideways scroll at 375');
  const rail = await page.$eval('.wiz-steps', (e) => e.scrollWidth - e.clientWidth);
  results.mobileRailOverflow = rail;
  await page.evaluate(() => scrollTo(0, 0));
  await shot(page, join(SHOTS, 'wizard-mobile.png'));
  await scratchShot(page, 'wizard-product-375-full.png', { full: true });
  await page.setViewportSize({ width: 1440, height: 900 });

  // price edit from the page (owner only; no new token accounts needed)
  await page.goto(`${BASE}/#/studio?tab=mine`);
  await page.waitForSelector(`.studio[data-ready="mine"] .mychar[data-slug="${S.slug}"]`);
  // over the 20 maximum (a new buyer's daily limit): the page says so and sends nothing; the server refuses it too
  assert.equal(await page.$eval(`.mychar[data-slug="${S.slug}"] .mygood__price-input`, (i) => i.max), '20');
  await page.fill(`.mychar[data-slug="${S.slug}"] .mygood__price-input`, '50');
  await page.click(`.mychar[data-slug="${S.slug}"] .mygood__price .btn`);
  const overToast = await page.waitForSelector('.toast--error');
  assert.equal((await overToast.textContent()).trim(), '가격은 0.1~20 tUSDC예요 (구매자 하루 한도가 20이에요)');
  const over = await apiCall(page, 'PUT', `/api/studio/products/${S.productId}`, { price: '50' });
  assert.equal(over.status, 400);
  assert.equal(over.body.code, 'bad_price');
  assert.equal((await apiCall(page, 'GET', '/api/studio/mine')).body.characters.find((c) => c.slug === S.slug).products[0].priceUnits,
    Number(PRODUCT.price) * 1e6, 'the price did not change');
  await page.fill(`.mychar[data-slug="${S.slug}"] .mygood__price-input`, '4.5');
  await page.click(`.mychar[data-slug="${S.slug}"] .mygood__price .btn`);
  await page.waitForSelector('.toast--success');
  const after = await apiCall(page, 'GET', '/api/studio/mine');
  assert.equal(after.body.characters.find((c) => c.slug === S.slug).products[0].priceUnits, 4_500_000);

  // refusals on the real server: another wallet's product (B → 403), Solumi (403), 3 MB (413), 4th registration (429)
  const asB = await apiCall(S.B.page, 'PUT', `/api/studio/products/${S.productId}`, { price: '1' });
  assert.equal(asB.status, 403);
  const solumi = await apiCall(page, 'PUT', '/api/studio/products/solumi_wallpaper', { price: '1' });
  assert.equal(solumi.status, 403);
  assert.equal(solumi.body.code, 'read_only');
  const up = (size, nameKo) => page.evaluate(async ({ size, nameKo }) => {
    const b = new Uint8Array(size).fill(1);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const fd = new FormData();
    fd.append('image', new File([b], 'x.png', { type: 'image/png' }));
    fd.append('name_ko', nameKo);
    fd.append('world', '시험');
    fd.append('personality', '시험');
    fd.append('speech_style', '시험');
    fd.append('voice_key', 'default');
    const r = await fetch('/api/studio/characters', { method: 'POST', body: fd, credentials: 'same-origin' });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, { size, nameKo });
  assert.equal((await up(3 * 1024 * 1024, '큰그림')).status, 413);
  const regs = [await up(4096, '시험 둘'), await up(4096, '시험 셋'), await up(4096, '시험 넷')];
  assert.deepEqual(regs.map((r) => r.status), [201, 201, 429], 'three a day per wallet (the wizard used the first)');
  assert.equal(regs[2].body.code, 'studio_daily_limit');
  results.refusals = { otherWallet: asB.status, solumi: solumi.status, tooLarge: 413, fourth: regs[2].status };

  // the Solumi showcase only counts paid orders of Solumi's products: the wallpaper, not Lumen's set
  const show = await apiCall(page, 'GET', '/api/studio/showcase/solumi');
  assert.equal(show.body.totals.sales, (results.showcaseBefore?.sales ?? 0) + 1);
  assert.ok(!show.body.recent.some((x) => x.productId === S.productId));
  assert.equal(pageErrors.length, 0, `page errors: ${pageErrors.join(' | ')}`);
});
