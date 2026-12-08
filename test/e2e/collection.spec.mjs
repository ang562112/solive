// Task 10 · I10 e2e — My Collection (#/collection) in headless Chrome.
//
//   npm run build && node --test test/e2e/collection.spec.mjs
//       BASE unset → starts the stand-in API (test/e2e/helpers/stub-collection.mjs) on port 4402 (STUB_PORT to change)
//       and stops it at the end.
//   BASE=http://127.0.0.1:4401 E2E_STORAGE_STATE=.wrangler/e2e-state-4401.json node --test test/e2e/collection.spec.mjs
//       real server (wrangler dev). The storage state is the browser of the Task 9 e2e that bought the voice pack
//       (demo wallet in localStorage + sl_sess cookie); without it a fresh demo wallet signs in and owns nothing.
//       Stub-only checks (wallpaper, gallery, delivery failure, expired session, empty list, list error) are skipped
//       when BASE is not the stub.
//   Other knobs: STUB_APP_JS=<bundle> (stub serves it as /app.js), SHOTS_DIR, CHROME_PATH, PLAYWRIGHT_CORE.
//   Screenshots: the real server writes docs/screens/collection-desktop.png (1440×900) · collection-mobile.png (375×812)
//   · collection-desktop-full.png · collection-mobile-full.png · collection-desktop-signed-out.png; the stub writes
//   collection-stub-*.png (+ collection-desktop-delivery-failed.png, a stub-only scene), so a stub run never replaces
//   the real-server pictures.
//
// What it checks (Task 10 Step 1 + Task I10):
//   - signed out → a sign-in prompt, no purchases shown
//   - demo wallet signed in → exactly one voice pack, 6 tracks; nothing is downloaded before a track is played; every
//     track plays its own file (the row's name ↔ the file the audio element loaded) and the six lengths all differ
//   - purchase history rows (date · product · amount · receipt) and every Explorer link is ?cluster=devnet
//   - downloads are direct same-site links with ?download=1 (no blob prepared in advance)
//   - (stub) wallpaper: preview + 2 download buttons (desktop · phone) that really download
//   - (stub) collection: gallery of 5 pictures, larger view with its own download
//   - (stub) square pictures (sticker pack, profile icons) get square tiles; the 2:3 message card keeps its tile (R3)
//   - (stub) a language switch does not download the pictures again (the browser keeps them: private, max-age=3600)
//   - (stub) a picture answering 404 → "download again" + refund policy, its <img> hidden; download again recovers
//   - (stub) a voice track answering 404 when played → the same, for the voice pack
//   - R18: switching language unmounts the page and stops the audio
//   - (stub) empty collection; the list failing once → error + try again
//   - (stub) a name voice that failed: "try again" waits only what is left of retryInMs since the list was drawn (page
//     clock fast-forwarded); a paid order without its name says "could not be made" (R52 · R4 review r1 m3 · m4)
//   - a file answering 401 (cookie gone) → the sign-in prompt, not "delivery failed"
//   - session expired while the wallet stays connected → the prompt asks for a login signature at once (no "connect"
//     label first) after one GET /api/collection, and signing works (real server: the browser drops the cookie; a new
//     sign-in signs a message only, never a transaction)
//   - 375 px: no horizontal overflow; screenshots
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStub, trackSeconds } from './helpers/stub-collection.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PW = process.env.PLAYWRIGHT_CORE || '/Users/pokki/Desktop/SSNS/shorts-channel/node_modules/playwright-core/index.mjs';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = process.env.SHOTS_DIR || join(ROOT, 'docs', 'screens');
const EXPLORER_DEVNET = /^https:\/\/explorer\.solana\.com\/tx\/[1-9A-HJ-NP-Za-km-z]{32,100}\?cluster=devnet$/;
const VOICE = 'solumi_winter_voice';
const LANG_KO = { ko: '한국어', en: '영어', ja: '일본어' };

let stub = null;
let BASE = '';
let isStub = false;
let browser = null;
let signedInState = null; // storage state of the signed-in desktop run (reused by fresh contexts and the mobile run)
const pageErrors = [];
const results = {}; // printed at the end (report evidence)

before(async () => {
  if (process.env.BASE) {
    BASE = process.env.BASE.replace(/\/+$/, '');
  } else {
    stub = await startStub({ port: Number(process.env.STUB_PORT || 4402) });
    BASE = stub.url;
  }
  isStub = await fetch(`${BASE}/__stub/state`).then((r) => r.ok, () => false);
  if (isStub) await stubState({ owned: [VOICE, 'solumi_wallpaper', 'solumi_collection'], fail: {}, listFail: 0, resetHits: true });
  const { chromium } = await import(PW);
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  if (!existsSync(SHOTS)) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close().catch(() => {});
  await stub?.close();
  console.log(`# collection e2e results ${JSON.stringify(results)}`);
});

/** docs/screens name: real server → collection-<name>.png, stub → collection-stub-<name>.png */
const shot = (name) => join(SHOTS, `collection-${isStub ? 'stub-' : ''}${name}.png`);

async function stubState(body) {
  const r = await fetch(`${BASE}/__stub/state`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  return r.json();
}

/** A scenario's own failed API answers (401 signed out, 404 missing file, 500 list error) are expected; nothing else. */
function watchErrors(page, label) {
  page.on('pageerror', (e) => pageErrors.push(`${label}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const where = m.location()?.url || '';
    if (/Failed to load resource/.test(m.text()) && /\/api\/(me|collection|files\/)/.test(where)) return;
    pageErrors.push(`${label}: ${m.text()} ${where}`);
  });
}

/** Every /api/files/* request the browser makes (method + path + query), stub and real alike. */
function watchFiles(page, list) {
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/files/')) list.push({ method: r.method(), path: u.pathname, search: u.search, at: Date.now() });
  });
}

async function newPage({ width = 1440, height = 900, locale = 'ko-KR', scale = 1, storageState } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, locale, storageState, acceptDownloads: true });
  const page = await ctx.newPage();
  const files = [];
  watchErrors(page, `${width}px`);
  watchFiles(page, files);
  return { ctx, page, files };
}

async function openCollection(page) {
  await page.goto(`${BASE}/#/collection`);
  await page.waitForSelector('.page--collection .vault-gate, .page--collection .vault-items, .page--collection .vault-empty', { timeout: 20000 });
}

/** Sign-in prompt → (wallet picker → demo wallet, unless one is already connected) → login signature → approve. */
async function signInWithDemo(page) {
  await page.click('.vault-gate__action');
  const first = await page.waitForSelector('dialog.sheet--wallets[open], dialog.sheet--sign[open]');
  if (await first.evaluate((d) => d.classList.contains('sheet--wallets'))) {
    await page.locator('dialog.sheet--wallets .wallet-option').last().click(); // demo wallet is always last
  }
  await page.waitForSelector('dialog.sheet--sign[open]');
  await page.click('dialog.sheet--sign .btn--primary');
  await page.waitForSelector('.page--collection .vault-items', { timeout: 20000 });
}

/** A new browser context signed in as the desktop run (fresh HTTP cache: nothing downloaded yet). */
async function freshDesk() {
  assert.ok(signedInState, 'signed-in state from the desktop run');
  const d = await newPage({ storageState: signedInState });
  await openCollection(d.page);
  await d.page.waitForSelector('.vault-items', { timeout: 20000 });
  return d;
}

/** Pictures load when they come into view: scroll every product through the screen, then wait for them. */
async function loadAllPictures(page, scope = '.page--collection') {
  const n = await page.locator(`${scope} .vault-item`).count();
  for (let i = 0; i < n; i += 1) {
    await page.locator(`${scope} .vault-item`).nth(i).scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
  }
  await page.waitForFunction((s) => [...document.querySelectorAll(`${s} .vault-shot, ${s} .vault-wall__frame`)]
    .every((b) => b.dataset.state === 'ok' || b.dataset.state === 'failed'), scope, { timeout: 20000 });
}

/** Before a screenshot: no toast on top, every picture decoded (a lazy one out of view gives up after 3 s). */
async function settleForShot(page) {
  await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 8000 }).catch(() => {});
  await page.evaluate(() => Promise.race([
    Promise.all([...document.images].map((i) => (i.decode && i.getAttribute('src') ? i.decode().catch(() => {}) : null))),
    new Promise((r) => setTimeout(r, 3000)),
  ]));
  await page.waitForTimeout(150);
}

const allLoaded = (sel) => (s) => {
  const imgs = [...document.querySelectorAll(s)];
  return imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0);
};

/** "한국어 1" → ko-1.mp3 (the page names a track from its file name, see trackInfo). */
function fileOfLabel(label) {
  const m = /^(\S+)\s+(\d+)$/.exec(label.trim());
  const lang = m && Object.keys(LANG_KO).find((k) => LANG_KO[k] === m[1]);
  return lang ? `${lang}-${m[2]}.mp3` : null;
}

let desk = null; // { ctx, page, files } signed in at 1440×900

test('page helpers: string tables, devnet receipts, same-site links, readable small text', async () => {
  const mod = await import('../../src/web/pages/collection.js');
  const { STR, explorerUrl, trackInfo, wallpaperSlot, readProduct, fileUrl, sameSitePath, withParam, shotShape } = mod;
  assert.equal(typeof mod.mount, 'function');
  const keys = (l) => Object.keys(STR[l]).sort();
  assert.deepEqual(keys('en'), keys('ko'), 'en has the same keys as ko');
  assert.deepEqual(keys('ja'), keys('ko'), 'ja has the same keys as ko');
  for (const l of ['ko', 'en', 'ja']) {
    for (const [k, v] of Object.entries(STR[l])) assert.ok(typeof v === 'string' && v.trim(), `${l}.${k} filled`);
    assert.match(STR[l]['refund.text'], /devnet/, `${l} refund policy says devnet`);
  }
  const sig = '5'.repeat(87);
  assert.equal(explorerUrl({ signature: sig }), `https://explorer.solana.com/tx/${sig}?cluster=devnet`);
  assert.equal(explorerUrl({ signature: sig, explorer: `https://explorer.solana.com/tx/${sig}` }),
    `https://explorer.solana.com/tx/${sig}?cluster=devnet`, 'a link without the devnet cluster is rebuilt');
  assert.equal(explorerUrl({ signature: 'not a sig', explorer: 'https://evil.example/tx' }), null);
  assert.deepEqual(trackInfo('ja-2.mp3'), { lang: 'ja', n: 2 });
  assert.equal(trackInfo('intro.mp3'), null);
  assert.equal(wallpaperSlot('desktop-2560x1440.jpg', 0), 'desktop');
  assert.equal(wallpaperSlot('phone-1440x3120.jpg', 1), 'phone');
  const p = readProduct({ id: 'x1', kind: 'wallpaper', title_ko: '가', title_en: 'A', price_units: 3000000, preview_url: '/img/products/x1.jpg' });
  assert.equal(p.title.ko, '가');
  assert.equal(p.priceUnits, 3000000);
  assert.equal(p.previewUrl, '/img/products/x1.jpg');
  const q = readProduct({ id: 'x2', kind: 'voice_pack', title: { en: 'B' }, priceUnits: 10000000 });
  assert.equal(q.title.en, 'B');
  assert.equal(q.priceUnits, 10000000);
  // same-site check by new URL(…).origin (review r1 #5): "/\host" and "//host" are other sites
  for (const bad of ['/\\evil.example/a.jpg', '//evil.example/a.jpg', 'https://evil.example/a.jpg', 'javascript:alert(1)', 'data:image/png;base64,AA']) {
    assert.equal(readProduct({ id: 'x3', preview_url: bad }).previewUrl, null, `preview ${bad} refused`);
    assert.equal(sameSitePath(bad, 'http://127.0.0.1:4401'), null, `sameSitePath ${bad}`);
  }
  assert.equal(sameSitePath('/img/products/a.jpg?v=2', 'http://127.0.0.1:4401'), '/img/products/a.jpg?v=2');
  assert.equal(sameSitePath('http://127.0.0.1:4401/img/a.jpg', 'http://127.0.0.1:4401'), '/img/a.jpg', 'same origin, absolute');
  assert.equal(fileUrl('p1', { name: 'a b.jpg' }), '/api/files/p1/a%20b.jpg');
  assert.equal(fileUrl('p1', { name: 'a.jpg', url: '/api/files/p1/a.jpg' }), '/api/files/p1/a.jpg');
  assert.equal(fileUrl('p1', { name: 'a.jpg', url: 'https://elsewhere.example/a.jpg' }), '/api/files/p1/a.jpg', 'only same-site file URLs');
  assert.equal(fileUrl('p1', { name: 'a.jpg', url: '/\\elsewhere.example/api/files/p1/a.jpg' }), '/api/files/p1/a.jpg', 'backslash host refused');
  assert.equal(fileUrl('p1', { name: 'a.jpg', url: '/api/files/../me' }), '/api/files/p1/a.jpg', 'a path that leaves /api/files/ is rebuilt');
  assert.equal(withParam('/api/files/p1/a.jpg', 'download', '1'), '/api/files/p1/a.jpg?download=1');
  assert.equal(withParam('/api/files/p1/a.jpg?again=1', 'download', '1'), '/api/files/p1/a.jpg?again=1&download=1');
  // R3 (Task G request 5): square pictures get square tiles — stickers 512², icons 1024²; 2:3 art and cards do not
  assert.equal(shotShape(512, 512), 'square');
  assert.equal(shotShape(1024, 1024), 'square');
  assert.equal(shotShape(1000, 1015), 'square', 'within 2 %');
  assert.equal(shotShape(1024, 1536), '');
  assert.equal(shotShape(1200, 1600), '');
  assert.equal(shotShape(1200, 675), '');
  assert.equal(shotShape(0, 0), '');
  assert.equal(shotShape(undefined, 512), '');

  // review r1 #6: small text stays readable — no text colour under 62 % of --text, no font under 12 px
  const css = readFileSync(join(ROOT, 'public/css/collection.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const weak = [...css.matchAll(/(?:^|[;{\s])color:\s*color-mix\(in srgb, var\(--text\) (\d+)%, transparent\)/g)].map((m) => Number(m[1])).filter((n) => n < 62);
  assert.deepEqual(weak, [], 'text colours ≥ 62 % (≈ 6:1 on the glass panel)');
  const tiny = [...css.matchAll(/font(?:-size)?:\s*(?:\d{3}\s+)?(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1])).filter((n) => n < 12);
  assert.deepEqual(tiny, [], 'no text under 12 px');
});

test('signed out: My Collection asks to sign in and shows no purchases', { timeout: 60000 }, async () => {
  const { ctx, page } = await newPage();
  try {
    await openCollection(page);
    const gate = page.locator('.page--collection .vault-gate');
    assert.equal(await gate.count(), 1, 'sign-in prompt shown');
    assert.ok((await gate.locator('h1, h2').first().innerText()).trim().length > 0, 'prompt has a title');
    results.signedOutButton = (await page.locator('.vault-gate__action').innerText()).trim();
    assert.match(results.signedOutButton, /\S/, 'prompt has a sign-in button');
    assert.equal(await page.locator('.vault-item').count(), 0, 'no purchases while signed out');
    assert.equal(await page.locator('.vault-history').count(), 0, 'no history while signed out');
    await settleForShot(page);
    await page.screenshot({ path: shot('desktop-signed-out') });
  } finally {
    await ctx.close();
  }
});

test('signed in: one voice pack, 6 tracks, nothing downloaded before play, every track plays its own file', { timeout: 150000 }, async () => {
  const storageState = !isStub && process.env.E2E_STORAGE_STATE
    ? JSON.parse(readFileSync(process.env.E2E_STORAGE_STATE, 'utf8')) : undefined;
  desk = await newPage({ storageState });
  const { page, files } = desk;
  await openCollection(page);
  if (await page.locator('.vault-gate').count()) await signInWithDemo(page);
  await page.waitForSelector('.vault-items');
  assert.equal(await page.locator('.vault-gate').count(), 0, 'prompt gone after sign-in');
  results.wallet = await page.evaluate(() => JSON.parse(localStorage.getItem('solive.demoWallet') || 'null')?.address ?? null); // public address only

  const voice = page.locator('.vault-item[data-kind="voice_pack"]');
  assert.equal(await voice.count(), 1, 'one voice pack in the collection (Task 9 bought it)');
  const tracks = voice.locator('.vault-track');
  assert.equal(await tracks.count(), 6, 'six tracks');
  assert.match(await voice.innerText(), /Digital · /, 'Digital tag on the product');
  const list = await page.evaluate(() => fetch('/api/collection').then((r) => r.json()));
  const voiceFiles = list.find((x) => x.product?.id === 'solumi_winter_voice').files;
  assert.equal(voiceFiles.length, 6);

  // review r1 #3: opening the page downloads no paid track (they load when played)
  await page.waitForTimeout(800);
  const early = files.filter((f) => f.path.startsWith('/api/files/solumi_winter_voice/'));
  assert.deepEqual(early, [], 'no voice file requested before a track is played');
  if (isStub) assert.deepEqual(Object.keys((await stubState()).fileHits).filter((k) => k.startsWith(VOICE)), [], 'stub saw no voice file request');
  // downloads are direct same-site links (?download=1), ready before anything was fetched
  const dl = await tracks.evaluateAll((rows) => rows.map((r) => r.querySelector('.vault-track__dl').getAttribute('href')));
  assert.deepEqual(dl, voiceFiles.map((f) => `${f.url}?download=1`), 'each track downloads from its own ?download=1 link');

  const plays = [];
  for (let i = 0; i < 6; i += 1) {
    const label = (await tracks.nth(i).locator('.vault-track__name').innerText()).trim();
    await tracks.nth(i).locator('.vault-track__play').click();
    await page.waitForFunction((n) => {
      const a = document.querySelector('.page--collection audio.vault-audio');
      const row = document.querySelectorAll('.vault-track')[n];
      return a && !a.paused && a.currentTime > 0.15 && row.classList.contains('is-playing') && Number.isFinite(a.duration) && a.duration > 0;
    }, i, { timeout: 20000 });
    const state = await page.evaluate((n) => {
      const a = document.querySelector('.page--collection audio.vault-audio');
      const rows = [...document.querySelectorAll('.vault-track')];
      return {
        src: new URL(a.currentSrc).pathname,
        duration: a.duration,
        playing: rows.filter((r) => r.classList.contains('is-playing')).length,
        pressed: rows[n].querySelector('.vault-track__play').getAttribute('aria-pressed'),
        rowState: rows[n].dataset.state,
      };
    }, i);
    assert.equal(state.playing, 1, `only track ${i + 1} is marked playing`);
    assert.equal(state.pressed, 'true', `track ${i + 1} play button pressed`);
    assert.equal(state.rowState, 'ok');
    assert.equal(state.src, voiceFiles[i].url, `row ${i + 1} plays ${voiceFiles[i].name}`);
    assert.equal(decodeURIComponent(state.src.split('/').pop()), fileOfLabel(label), `"${label}" is ${fileOfLabel(label)}`);
    if (isStub) assert.ok(Math.abs(state.duration - trackSeconds(i)) < 0.06, `stub track ${i + 1} is ${trackSeconds(i)} s (${state.duration})`);
    plays.push({ label, file: voiceFiles[i].name, seconds: Math.round(state.duration * 100) / 100 });
  }
  results.tracks = plays;
  assert.equal(new Set(plays.map((p) => p.seconds.toFixed(2))).size, 6, `six different lengths: ${JSON.stringify(plays)}`);
  // the row shows the length it learned
  const times = await tracks.evaluateAll((rows) => rows.map((r) => r.querySelector('.vault-track__time').textContent));
  assert.ok(times.every((t) => /^\d+:\d{2}$/.test(t)), `lengths shown: ${times}`);
  results.trackTimes = times;

  // pause again: same button
  await tracks.nth(5).locator('.vault-track__play').click();
  await page.waitForFunction(() => document.querySelector('.page--collection audio.vault-audio')?.paused === true);
  signedInState = await desk.ctx.storageState();
  results.voiceRequests = files.filter((f) => f.path.startsWith('/api/files/solumi_winter_voice/')).map((f) => `${f.method} ${f.path.split('/').pop()}${f.search}`);

  if (!isStub) {
    // the real Worker's answers the page relies on when a file will not load (HEAD → status, no body)
    const probe = await page.evaluate(async (url) => {
      const head = await fetch(url, { method: 'HEAD', cache: 'no-store' });
      const missing = await fetch(url.replace(/[^/]+$/, 'missing-track.mp3'), { method: 'HEAD', cache: 'no-store' });
      const missingGet = await fetch(url.replace(/[^/]+$/, 'missing-track.mp3'), { cache: 'no-store' }).then((r) => r.json().then((b) => ({ status: r.status, code: b.code })));
      const other = await fetch('/api/files/solumi_wallpaper/desktop-2560x1440.jpg', { method: 'HEAD', cache: 'no-store' });
      const get = await fetch(url, { cache: 'no-store' });
      return {
        head: { status: head.status, type: head.headers.get('content-type'), cache: head.headers.get('cache-control'), vary: head.headers.get('vary') },
        get: { status: get.status, bytes: (await get.arrayBuffer()).byteLength, disposition: get.headers.get('content-disposition') },
        missingHead: missing.status,
        missingGet,
        notOwnedHead: other.status,
      };
    }, voiceFiles[0].url);
    results.realFileAnswers = probe;
    assert.equal(probe.head.status, 200);
    assert.equal(probe.missingHead, 404, 'a name the product does not have → 404 for its owner');
    assert.equal(probe.notOwnedHead, 403, 'a product this wallet does not own → 403');
    assert.match(probe.head.cache, /max-age=3600/);
  }
});

test('purchase history: date · product · amount · receipt, Explorer links are devnet', { timeout: 30000 }, async () => {
  const { page } = desk;
  const items = await page.locator('.vault-item').count();
  const rows = page.locator('.vault-history tbody tr');
  assert.equal(await rows.count(), items, 'one history row per purchase');
  for (let i = 0; i < items; i += 1) {
    const cells = await rows.nth(i).locator('td, th').allInnerTexts();
    assert.equal(cells.length, 4, 'date · product · amount · receipt');
    assert.match(cells[0], /\d/, 'date');
    assert.ok(cells[1].trim().length > 0, 'product title');
    assert.match(cells[2], /^\d+\.\d{2} tUSDC$/, 'amount in tUSDC');
  }
  const voiceRow = await rows.allInnerTexts();
  assert.ok(voiceRow.some((r) => r.includes('10.00 tUSDC')), 'voice pack row shows 10.00 tUSDC');
  const hrefs = await page.$$eval('.page--collection a[href*="explorer.solana.com"]', (as) => as.map((a) => ({ href: a.href, target: a.target, rel: a.rel })));
  assert.ok(hrefs.length >= items, 'a receipt link for every purchase');
  for (const h of hrefs) {
    assert.match(h.href, EXPLORER_DEVNET, `devnet explorer link: ${h.href}`);
    assert.equal(h.target, '_blank');
    assert.match(h.rel, /noopener/);
  }
  const list = await page.evaluate(() => fetch('/api/collection').then((r) => r.json()));
  const voice = list.find((x) => x.product?.id === VOICE);
  assert.ok(hrefs.some((h) => h.href === `https://explorer.solana.com/tx/${voice.signature}?cluster=devnet`), 'the voice pack receipt is its payment signature');
  results.receipt = `https://explorer.solana.com/tx/${voice.signature}?cluster=devnet`;
  const text = await page.locator('.page--collection').innerText();
  assert.equal(list.length, items);
  for (const x of list) assert.ok(x.orderId && !text.includes(x.orderId), 'no internal order id on screen');
  assert.doesNotMatch(text, /\/api\/files\//, 'no file path on screen');
  assert.doesNotMatch(text, /assets-private|files_json/, 'no storage names on screen');
});

test('(stub) wallpaper: preview and two download buttons — desktop and phone', { timeout: 60000 }, async (t) => {
  if (!isStub) return t.skip('stub only (Task 9 buys the voice pack only)');
  const { page } = desk;
  const wall = page.locator('.vault-item[data-kind="wallpaper"]');
  assert.equal(await wall.count(), 1);
  await wall.scrollIntoViewIfNeeded();
  const sel = '.vault-item[data-kind="wallpaper"] .vault-wall img';
  await page.waitForFunction(allLoaded(sel), sel, { timeout: 15000 });
  const buttons = wall.locator('.vault-dl');
  assert.equal(await buttons.count(), 2, 'two download buttons');
  assert.deepEqual(await buttons.evaluateAll((bs) => bs.map((b) => b.dataset.slot)), ['desktop', 'phone']);
  assert.deepEqual(await buttons.evaluateAll((bs) => bs.map((b) => new URL(b.href).search)), ['?download=1', '?download=1'], 'direct ?download=1 links');
  for (const slot of ['desktop', 'phone']) {
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      wall.locator(`.vault-dl[data-slot="${slot}"]`).click(),
    ]);
    assert.match(dl.suggestedFilename(), /\.jpg$/, `${slot} download is a .jpg`);
    assert.match(dl.suggestedFilename(), new RegExp(slot === 'desktop' ? 'desktop' : 'phone'));
  }
});

test('(stub) collection: a gallery of the 4 illustrations + the message card', { timeout: 60000 }, async (t) => {
  if (!isStub) return t.skip('stub only');
  const { page } = desk;
  await page.locator('.vault-item[data-kind="collection"]').scrollIntoViewIfNeeded();
  const sel = '.vault-item[data-kind="collection"] .vault-shot img';
  await page.waitForFunction(allLoaded(sel), sel, { timeout: 15000 });
  assert.equal(await page.locator(sel).count(), 5);
  assert.equal(await page.locator('.vault-item[data-kind="collection"] .vault-shot--card').count(), 1, 'message card marked');
  // open one larger
  await page.locator('.vault-item[data-kind="collection"] .vault-shot').first().click();
  await page.waitForSelector('dialog.sheet--vault-shot[open] img');
  const a = page.locator('dialog.sheet--vault-shot[open] a[download]');
  assert.equal(await a.count(), 1, 'download from the larger view');
  assert.match(await a.getAttribute('href'), /^\/api\/files\/solumi_collection\/[^?]+\?download=1$/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog.sheet--vault-shot', { state: 'detached' });
});

test('(stub) a language switch does not download the pictures again (review r1 #3)', { timeout: 60000 }, async (t) => {
  if (!isStub) return t.skip('stub only (counts the requests that reach the server)');
  const { page } = desk;
  await loadAllPictures(page);
  const before = (await stubState()).fileHits;
  const pictures = Object.keys(before).filter((k) => !k.startsWith(VOICE));
  assert.equal(pictures.length, 7, `wallpaper 2 + collection 5 loaded once each: ${JSON.stringify(before)}`);
  for (const l of ['en', 'ko']) {
    await page.click(`.lang-switch__btn[lang="${l}"]`);
    await page.waitForFunction((x) => document.documentElement.lang === x, l);
    await page.waitForSelector('.page--collection .vault-items');
    await loadAllPictures(page);
  }
  const afterHits = (await stubState()).fileHits;
  assert.deepEqual(afterHits, before, 'two remounts, no new file request (the browser kept them)');
  results.cacheAfterTwoSwitches = { before: Object.values(before).reduce((a, b) => a + b, 0), after: Object.values(afterHits).reduce((a, b) => a + b, 0) };
  await page.evaluate(() => window.scrollTo(0, 0));
});

test('(stub) a picture answering 404 → "download again" + refund policy; download again recovers', { timeout: 90000 }, async (t) => {
  if (!isStub) return t.skip('stub only (needs a missing file)');
  await stubState({ fail: { 'solumi_collection/message.png': 1 }, resetHits: true });
  const { ctx, page } = await freshDesk(); // empty HTTP cache: the picture really goes to the server
  try {
    const item = page.locator('.vault-item[data-kind="collection"]');
    await item.scrollIntoViewIfNeeded();
    const fail = item.locator('.vault-fail');
    await fail.waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(await page.locator('.vault-fail:visible').count(), 1, 'only the collection reports a failure');
    assert.equal((await fail.locator('.vault-fail__title').innerText()).trim(), '파일 1개를 받지 못했어요', 'says how many files are missing');
    const policy = await fail.locator('.vault-fail__policy').innerText();
    assert.match(policy, /devnet/, 'refund policy names devnet');
    assert.match(policy, /환불/, 'refund policy text (ko)');
    const failed = item.locator('.vault-shot[data-state="failed"]');
    assert.equal(await failed.count(), 1, 'the missing picture is marked');
    // review r1 #1: no broken-picture icon or alt text over the stripes
    assert.equal(await failed.locator('img').evaluate((i) => getComputedStyle(i).visibility), 'hidden', 'failed <img> hidden');
    assert.equal(await page.locator('.vault-shot[data-state="loading"] img, .vault-wall__frame[data-state="loading"] img').evaluateAll((imgs) => imgs.filter((i) => getComputedStyle(i).visibility !== 'hidden').length), 0, 'loading <img> hidden');
    await loadAllPictures(page);
    await item.scrollIntoViewIfNeeded();
    await settleForShot(page);
    await page.screenshot({ path: join(SHOTS, 'collection-desktop-delivery-failed.png') });

    await fail.locator('.vault-fail__retry').click();
    await fail.waitFor({ state: 'hidden', timeout: 15000 });
    const sel = '.vault-item[data-kind="collection"] .vault-shot img';
    await page.waitForFunction(allLoaded(sel), sel, { timeout: 15000 });
    assert.equal(await page.locator(sel).count(), 5, 'all five pictures after download again');
    const st = await stubState();
    assert.equal(st.fileHits['solumi_collection/message.png'], 2, 'the missing file was asked for again (404 then 200)');
    results.pictureRetry = { gets: st.fileHits['solumi_collection/message.png'], heads: st.headHits['solumi_collection/message.png'] ?? 0 };
  } finally {
    await ctx.close();
    await stubState({ fail: {}, resetHits: true });
  }
});

test('(stub) a voice track answering 404 when played → "download again" for the voice pack', { timeout: 90000 }, async (t) => {
  if (!isStub) return t.skip('stub only (needs a missing file)');
  await stubState({ fail: { 'solumi_winter_voice/en-1.mp3': 999 }, resetHits: true });
  const { ctx, page } = await freshDesk();
  try {
    const voice = page.locator('.vault-item[data-kind="voice_pack"]');
    const row = voice.locator('.vault-track').nth(2); // en-1.mp3
    assert.equal((await row.locator('.vault-track__name').innerText()).trim(), '영어 1');
    await row.locator('.vault-track__play').click();
    const fail = voice.locator('.vault-fail');
    await fail.waitFor({ state: 'visible', timeout: 15000 });
    assert.equal((await fail.locator('.vault-fail__title').innerText()).trim(), '파일 1개를 받지 못했어요');
    assert.equal(await row.getAttribute('data-state'), 'failed');
    assert.equal(await row.locator('.vault-track__play').isDisabled(), true, 'a missing track cannot be played');
    assert.equal(await row.locator('.vault-track__dl').getAttribute('aria-disabled'), 'true', 'nor downloaded');
    assert.match(await row.locator('.vault-track__time').innerText(), /받지 못함/);
    assert.equal(await page.evaluate(() => document.querySelector('.page--collection audio.vault-audio').paused), true);
    // still missing → a toast says so, the notice stays
    await fail.locator('.vault-fail__retry').click();
    await page.waitForSelector('.toast--error', { timeout: 10000 });
    assert.equal(await fail.isVisible(), true);
    // back → download again clears it, and the track plays
    await stubState({ fail: {} });
    await page.waitForFunction(() => !document.querySelector('.page--collection .vault-fail__retry:disabled'));
    await fail.locator('.vault-fail__retry').click();
    await fail.waitFor({ state: 'hidden', timeout: 15000 });
    await row.locator('.vault-track__play').click();
    await page.waitForFunction(() => {
      const a = document.querySelector('.page--collection audio.vault-audio');
      return a && !a.paused && a.currentTime > 0.1 && /en-1\.mp3$/.test(a.currentSrc);
    }, null, { timeout: 15000 });
    const st = await stubState();
    results.voiceRetry = { gets: st.fileHits['solumi_winter_voice/en-1.mp3'], heads: st.headHits['solumi_winter_voice/en-1.mp3'] };
  } finally {
    await ctx.close();
    await stubState({ fail: {}, resetHits: true });
  }
});

test('R18: switching language unmounts the page and stops the audio', { timeout: 60000 }, async () => {
  const { page } = desk;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator('.vault-track').first().locator('.vault-track__play').click();
  await page.waitForFunction(() => {
    const a = document.querySelector('.page--collection audio.vault-audio');
    return a && !a.paused && a.currentTime > 0.1;
  }, null, { timeout: 15000 });
  const old = await page.$('.page--collection audio.vault-audio');
  await page.click('.lang-switch__btn[lang="en"]');
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  await page.waitForSelector('.page--collection .vault-items, .page--collection .vault-gate');
  const oldState = await old.evaluate((a) => ({ paused: a.paused, src: a.getAttribute('src'), inDoc: a.isConnected }));
  assert.equal(oldState.paused, true, 'old audio paused');
  assert.equal(oldState.inDoc, false, 'old page removed');
  assert.ok(!oldState.src, 'old audio released its file');
  const playing = await page.$$eval('audio', (as) => as.filter((a) => !a.paused).length);
  assert.equal(playing, 0, 'nothing plays after the switch');
  assert.match(await page.locator('.vault-history').innerText(), /Purchase history/i, 'page came back in English');
  await page.click('.lang-switch__btn[lang="ko"]');
  await page.waitForFunction(() => document.documentElement.lang === 'ko');
  await page.waitForSelector('.page--collection .vault-items');
});

test('(stub) empty collection, and a list that fails once → error with "try again" (review r1 #7)', { timeout: 60000 }, async (t) => {
  if (!isStub) return t.skip('stub only');
  const { page } = desk;
  // remounts by language switch (a reload would also bring the wallet hub's restore, which loads the list once more)
  const remount = async (l) => {
    await page.click(`.lang-switch__btn[lang="${l}"]`);
    await page.waitForFunction((x) => document.documentElement.lang === x, l);
  };
  try {
    await stubState({ owned: [] });
    await remount('en');
    await page.waitForSelector('.page--collection .vault-empty', { timeout: 15000 });
    assert.equal(await page.locator('.vault-item').count(), 0);
    assert.equal(await page.locator('.vault-empty a[href="#/explore"]').count(), 1, 'a way to Explore');
    assert.match(await page.locator('.vault-top__count').innerText(), /0/);

    await stubState({ owned: [VOICE, 'solumi_wallpaper', 'solumi_collection'], listFail: 1 });
    await remount('ko');
    const err = page.locator('.page--collection .vault-error');
    await err.waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(await err.getAttribute('role'), 'alert');
    assert.equal(await page.locator('.vault-item').count(), 0);
    await err.locator('button').click();
    await page.waitForSelector('.page--collection .vault-items', { timeout: 15000 });
    assert.equal(await page.locator('.vault-item').count(), 3, 'try again brings the list back');
  } finally {
    await stubState({ owned: [VOICE, 'solumi_wallpaper', 'solumi_collection'], listFail: 0 });
  }
});

test('(stub) square pictures (sticker pack · profile icons) get square tiles, nothing cut off (R3, Task G request 5)', { timeout: 90000 }, async (t) => {
  if (!isStub) return t.skip('stub only (needs the wallet to own the sticker pack and the icon set)');
  // the stub answers a gallery picture with a public stand-in: 1024² Solumi frames (square) for pictures, the 1200×675
  // product preview for the collection's message card (not square)
  await stubState({ owned: ['solumi_sticker_pack', 'solumi_icon_set', 'solumi_collection'], resetHits: true });
  const d = await freshDesk();
  try {
    const { page } = d;
    await loadAllPictures(page);
    const tiles = await page.$$eval('.vault-item[data-kind="collection"]', (items) => items.map((item) => ({
      title: item.querySelector('.vault-item__title, h2, h3')?.textContent.trim() || '',
      shots: [...item.querySelectorAll('.vault-shot')].map((b) => {
        const r = b.getBoundingClientRect();
        const img = b.querySelector('img');
        return { square: b.classList.contains('vault-shot--square'), lead: b.classList.contains('vault-shot--lead'), card: b.classList.contains('vault-shot--card'),
          ratio: +(r.width / r.height).toFixed(3), nat: img ? [img.naturalWidth, img.naturalHeight] : null };
      }),
    })));
    results.squareTiles = tiles.map((g) => ({ n: g.shots.length, square: g.shots.filter((x) => x.square).length, ratios: [...new Set(g.shots.map((x) => x.ratio))] }));
    const byCount = (n) => tiles.find((g) => g.shots.length === n);
    for (const [n, what] of [[8, 'sticker pack'], [6, 'profile icons']]) {
      const g = byCount(n);
      assert.ok(g, `${what}: a gallery of ${n}`);
      assert.ok(g.shots.every((x) => x.square), `${what}: every tile is marked square`);
      for (const x of g.shots) assert.ok(Math.abs(x.ratio - 1) < 0.03, `${what}: tile ${x.ratio} is square (picture ${x.nat})`);
      assert.ok(g.shots[0].lead, `${what}: the first picture is the large tile`);
    }
    const card = byCount(5)?.shots.find((x) => x.card);
    assert.ok(card && !card.square, 'a picture that is not square (the message card) keeps its 2:3 tile');
    assert.ok(Math.abs(card.ratio - 2 / 3) < 0.03, `message card tile 2:3 (${card.ratio})`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await settleForShot(page);
    await page.screenshot({ path: shot('desktop-square-tiles'), fullPage: true });
  } finally {
    await d.ctx.close();
    await stubState({ owned: [VOICE, 'solumi_wallpaper', 'solumi_collection'], resetHits: true });
  }
});

/** Poll fn() in real time until it is truthy (or ms pass → null). */
async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, 100));
  }
}

test('(stub) a name voice that failed: "try again" waits what is left of retryInMs since the list was drawn; no name → "could not be made" (R52 m3 · m4)', { timeout: 90000 }, async (t) => {
  if (!isStub) return t.skip('stub only (the list is answered by the test, the page clock is fast-forwarded)');
  const SIG = '5'.repeat(88); // shape only (base58), never sent anywhere
  const item = (personal) => ({
    product: { id: 'solumi_name_voice', kind: 'voice_pack', title_ko: '솔루미 이름 불러 주는 보이스', title_en: 'Name Voice Letter', title_ja: '名前を呼ぶボイスレター', price_units: 5000000, preview_url: '/img/products/solumi_name_voice-preview.mp3' },
    orderId: 'ord_0123456789abcdef01234567', amountUnits: 5000000, signature: SIG, explorer: `https://explorer.solana.com/tx/${SIG}?cluster=devnet`,
    paidAt: Date.UTC(2026, 11, 8, 3, 0), files: [], personal,
  });
  const failed = (retryInMs) => item({ name: '민지', occasion: 'birthday', lang: 'ko', status: 'failed', retry: true, retryInMs });
  const d = await newPage({ storageState: signedInState });
  const { page } = d;
  const lists = []; // every GET /api/collection the page makes (real time)
  let answer = [failed(20_000)];
  try {
    await page.clock.install(); // the page's Date and timers: running normally, and fast-forwarded below
    await page.route((u) => u.pathname === '/api/collection', (r) => {
      lists.push(Date.now());
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
    });
    await openCollection(page);
    const retry = '.page--collection .vault-made__retry';
    await page.waitForSelector(`${retry}:not(:disabled)`, { timeout: 20000 });
    assert.equal(await page.textContent('.page--collection .vault-made__text'), '목소리를 만들지 못했어요.');
    // the page asks for the list once more ~0.3 s after opening (the wallet's session check): let that pass first
    const quiet = async () => { const k = lists.length; await page.waitForTimeout(1000); return lists.length === k; };
    assert.ok(await until(quiet, 10000), 'the list settles');

    // A — pressed right after the list was drawn: the server takes it again only in 20 s, so the page waits
    answer = [failed(19_000)]; // the next list differs: the page draws it again (a new drawing time)
    let n = lists.length;
    await page.click(retry);
    await page.waitForTimeout(1500);
    assert.equal(lists.length, n, 'pressed at once: no reload in the first 1.5 s (it waits ~20 s)');
    assert.equal(await page.$eval(retry, (b) => b.disabled), true, 'the button waits, switched off');
    await page.clock.fastForward(20_000);
    assert.ok(await until(() => lists.length > n, 5000), 'the reload comes once the 20 s are over');

    // B — the new list (retryInMs 19 s) stays on the page 30 s before the press: no wait any more (m3)
    await page.waitForSelector(`${retry}:not(:disabled)`, { timeout: 10000 });
    await page.clock.fastForward(30_000);
    n = lists.length;
    const pressedAt = Date.now();
    await page.click(retry);
    assert.ok(await until(() => lists.length > n, 4000), 'pressed 30 s after drawing: reloads at once (it used to wait 19 s again)');
    results.remake = { reloadAfterMs: lists[n] - pressedAt };
    assert.ok(lists[n] - pressedAt < 3000, `reload ${lists[n] - pressedAt} ms after the press`);

    // C — a paid order without its name (never tried, m4): the product's title and "could not be made", no try again
    answer = [item({ name: '', occasion: null, lang: null, status: 'failed', retry: false })];
    await page.reload();
    await page.waitForSelector('.page--collection .vault-made--failed', { timeout: 20000 });
    const view = await page.$eval('.page--collection .vault-item--personal', (el) => ({
      title: el.querySelector('.vault-item__title')?.textContent.trim(),
      text: el.querySelector('.vault-made__text')?.textContent.trim(),
      retry: !!el.querySelector('.vault-made__retry'),
      policy: !!el.querySelector('.vault-fail__policy'),
    }));
    results.remake.noName = view;
    assert.deepEqual(view, { title: '솔루미 이름 불러 주는 보이스', text: '목소리를 만들 수 없었어요. 영수증 링크로 Solive 팀에 문의해 주세요.', retry: false, policy: true });
  } finally {
    await d.ctx.close();
  }
});

test('desktop screenshots (1440×900 top of the page + the whole page)', { timeout: 60000 }, async () => {
  const { page } = desk;
  await page.waitForSelector('.page--collection .vault-items');
  await loadAllPictures(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await settleForShot(page);
  await page.screenshot({ path: shot('desktop') });
  await page.screenshot({ path: shot('desktop-full'), fullPage: true });
});

test('a file answering 401 (cookie gone) → the sign-in prompt, not "delivery failed" (review r1 #2)', { timeout: 90000 }, async () => {
  const { ctx, page } = await freshDesk(); // stub and real: only a login message is signed, no transaction
  try {
    await ctx.clearCookies(); // the cookie expired in the browser while the list is on screen
    await page.locator('.vault-item[data-kind="voice_pack"] .vault-track').first().locator('.vault-track__play').click();
    await page.waitForSelector('.page--collection .vault-gate', { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('.vault-gate__action')?.textContent === '서명으로 로그인', null, { timeout: 5000 });
    assert.equal(await page.locator('.vault-fail').count(), 0, 'no delivery-failure notice');
    await signInWithDemo(page); // straight to the signature sheet (the wallet stays connected)
    assert.equal(await page.locator('.vault-item[data-kind="voice_pack"]').count(), 1, 'collection back after signing in again');
  } finally {
    await ctx.close();
  }
});

test('session expired while the wallet stays connected → the prompt asks for a login signature', { timeout: 60000 }, async () => {
  const { page } = desk;
  let lists = 0;
  const count = (r) => { if (new URL(r.url()).pathname === '/api/collection') lists += 1; };
  // every label the button shows from now on (review r1 #4: no "connect" flash before "sign in")
  await page.evaluate(() => {
    window.__gateLabels = [];
    new MutationObserver(() => {
      const b = document.querySelector('.vault-gate__action');
      if (b && b.textContent && window.__gateLabels.at(-1) !== b.textContent) window.__gateLabels.push(b.textContent);
    }).observe(document.getElementById('app'), { childList: true, subtree: true, characterData: true });
  });
  // stub: the server forgets every session; real server: the browser loses the cookie (no server knob to expire it)
  if (isStub) await stubState({ dropSessions: true });
  else await desk.ctx.clearCookies();
  page.on('request', count);
  await page.click('.lang-switch__btn[lang="en"]'); // remount → GET /api/collection → 401 while the header still says signed in
  await page.waitForSelector('.page--collection .vault-gate', { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('.wallet-btn.is-connected:not(.is-signed-in)'), null, { timeout: 8000 });
  await page.waitForTimeout(600); // the hub's /api/me answer and the page's 250 ms settle
  page.off('request', count);
  const labels = await page.evaluate(() => window.__gateLabels);
  assert.deepEqual(labels, ['Sign in with wallet'], `the button asks for the login signature from the start: ${JSON.stringify(labels)}`);
  assert.equal(lists, 1, 'GET /api/collection asked once (not again after the session check)');
  await signInWithDemo(page); // straight to the signature sheet (no wallet picker)
  assert.equal(await page.locator('.vault-item[data-kind="voice_pack"]').count(), 1, 'collection back after signing in again');
  await page.click('.lang-switch__btn[lang="ko"]');
  await page.waitForFunction(() => document.documentElement.lang === 'ko');
  await page.waitForSelector('.page--collection .vault-items');
  signedInState = await desk.ctx.storageState(); // the new cookie for the phone run
});

test('375 px: fits the phone width; screenshot', { timeout: 90000 }, async () => {
  assert.ok(signedInState, 'signed-in state from the desktop run');
  const { ctx, page } = await newPage({ width: 375, height: 812, scale: 2, storageState: signedInState });
  try {
    await openCollection(page);
    await page.waitForSelector('.vault-items', { timeout: 20000 });
    assert.equal(await page.locator('.vault-track').count(), 6);
    assert.equal(await page.locator('.vault-track[data-state="failed"]').count(), 0);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(sw <= 375, `no horizontal scroll (scrollWidth ${sw})`);
    const overflow = await page.$$eval('.page--collection *', (els) => els
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > 375.5 || r.left < -0.5); })
      .map((e) => e.className || e.tagName).slice(0, 5));
    assert.deepEqual(overflow, [], 'nothing sticks out of the 375 px screen');
    const header = await page.evaluate(() => Math.round(document.getElementById('site-header').getBoundingClientRect().height));
    results.mobileHeader = header;
    assert.equal(header, 95, 'R18 header height at 375 px');
    await settleForShot(page);
    await page.screenshot({ path: shot('mobile') });
    await loadAllPictures(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await settleForShot(page);
    await page.screenshot({ path: shot('mobile-full'), fullPage: true });
  } finally {
    await ctx.close();
  }
});

test('no page errors', async () => {
  await desk?.ctx.close();
  assert.deepEqual(pageErrors, []);
});
