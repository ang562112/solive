// Task 12 e2e — landing (#/) and Explore (#/explore) in headless Chrome against the real Worker.
//
//   npm run build
//   SOLIVE_STATE=.wrangler/state-4404 npm run db:local && SOLIVE_STATE=.wrangler/state-4404 npm run seed:local
//   npx wrangler dev --port 4404 --local --persist-to .wrangler/state-4404      (in another shell)
//   BASE=http://127.0.0.1:4404 node --test test/e2e/landing.spec.mjs
//
//   BASE defaults to http://127.0.0.1:4404. Other knobs: SHOTS_DIR, CHROME_PATH, PLAYWRIGHT_CORE.
//   Nothing here buys anything or signs in: the pages only read GET /api/characters?listed=1 and /api/characters/:slug.
//
// What it checks (Task 12 Step 1):
//   U  explore.js / landing.js helpers (no browser): the filter list, slug → category table ('original' when unknown),
//      the one-line world text, filtering, ko·en·ja string tables, the split example (server split or the 70/25/5 rule)
//   A  1440×900 ko landing: sections in order (hero → fans → creators → popular → nav), the Solumi canvas moves
//      (two stage screenshots differ; a still element does not), stage label, 70/25/5 = 7.00 / 2.50 / 0.50 from the
//      real voice pack split, popular character from the API, footer nav = header nav,
//      Start Exploring → #/explore, Create Your Character → #/studio/new → landing-desktop.png
//   B  R18 on the landing: three language switches leave one renderer and one canvas; leaving the page stops it;
//      scrolled out of view the renderer pauses and comes back
//   C  1440×900 Explore: card = world line + one popular product + "enter store" → #/room/solumi; the category filter
//      changes the list (All 1 → Anime 0 + empty line → Original 1), the filter survives a language switch
//      → explore-desktop.png
//   C2 Explore when GET /api/characters?listed=1 fails (request aborted by the test): pressing filters keeps the error
//      and its retry (no false "nobody here"); a filter pressed while loading keeps the skeleton; retry lands on it
//   D  375×812: landing and Explore have no sideways scroll, hero buttons fit, all six filters in view
//      → landing-mobile.png, explore-mobile.png
//   E  320 · 360 · 375 · 390px phones in ja and en: the fixed stage label stays whole inside the arch (≤ 2 lines)
//   last: no page errors, and no picture · style · script the pages load answers 4xx/5xx
//
//   Full-page screenshots scroll the body background for the shot only (styles.css paints it `fixed`, which a
//   full-page capture draws for the first screen alone, leaving a hard edge that is never on screen).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORIES, STRINGS as EXPLORE_STRINGS, WORLD_MAX, categoryOf, filterCharacters, worldLine } from '../../src/web/pages/explore.js';
import { STRINGS as LANDING_STRINGS, popularFirst, splitExample } from '../../src/web/pages/landing.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PW = process.env.PLAYWRIGHT_CORE || '/Users/pokki/Desktop/SSNS/shorts-channel/node_modules/playwright-core/index.mjs';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = process.env.SHOTS_DIR || join(ROOT, 'docs', 'screens');
const BASE = (process.env.BASE || 'http://127.0.0.1:4404').replace(/\/+$/, '');
const GPU = ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'];

let browser = null;
const pageErrors = [];
const badFiles = []; // pictures · styles · scripts the pages asked for and did not get
const results = {}; // printed at the end (report evidence)

before(async () => {
  if (!existsSync(SHOTS)) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close().catch(() => {});
  console.log(`# landing e2e results ${JSON.stringify(results)}`);
});

/** Chrome is started on first use, so the helper tests (U) run without a server or a browser. */
async function getBrowser() {
  if (browser) return browser;
  const ok = await fetch(`${BASE}/api/characters?listed=1`).then((r) => r.ok, () => false);
  assert.ok(ok, `no Solive server at ${BASE} — start wrangler dev (see the top of this file) or set BASE`);
  const { chromium } = await import(PW);
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: GPU });
  return browser;
}

function watchErrors(page, label) {
  page.on('pageerror', (e) => pageErrors.push(`${label}: ${e.message}`));
  page.on('console', (m) => {
    // "Failed to load resource" is judged below by status, file by file: an API reply such as GET /api/me → 401 with
    // no session is part of the contract, a missing picture is not
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) pageErrors.push(`${label}: ${m.text()}`);
  });
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (u.origin === new URL(BASE).origin && !u.pathname.startsWith('/api/') && r.status() >= 400) {
      badFiles.push(`${label}: ${r.status()} ${u.pathname}`);
    }
  });
}

/** Full-page screenshot with the body background scrolled for the shot only (see the top of this file). */
async function fullShot(page, path) {
  const style = await page.addStyleTag({ content: 'body { background-attachment: scroll !important; }' });
  try {
    await page.screenshot({ path, fullPage: true });
  } finally {
    await style.evaluate((s) => s.remove());
  }
}

/**
 * In the page: where the fixed stage label sits inside the stage and how it breaks, and how the name plate under the
 * stage breaks. Lines are read character by character (a new line = the top jumps by more than half the font size;
 * a fallback glyph such as "·" may sit a pixel off its line).
 */
function heroFit(stageEl) {
  const linesOf = (node) => {
    const text = node?.firstChild;
    if (!text || text.nodeType !== 3) return [];
    const half = parseFloat(getComputedStyle(node).fontSize) / 2;
    const range = document.createRange();
    const out = [];
    let top = null;
    for (let i = 0; i < text.data.length; i += 1) {
      range.setStart(text, i);
      range.setEnd(text, i + 1);
      const rc = [...range.getClientRects()].find((x) => x.width > 0); // none for a space at a line break
      if (rc && (top === null || rc.top - top > half)) {
        out.push('');
        top = rc.top;
      }
      if (out.length) out[out.length - 1] += text.data[i];
    }
    return out.map((l) => l.trim());
  };
  const tag = stageEl.querySelector('.avatar__tag');
  if (!tag) return null;
  const r = tag.getBoundingClientRect();
  const box = stageEl.getBoundingClientRect();
  const plate = document.querySelector('.landing-hero__plate');
  const pr = plate.getBoundingClientRect();
  return {
    text: tag.textContent,
    stage: Math.round(box.width),
    label: Math.round(r.width),
    left: Math.round(r.left - box.left),
    right: Math.round(box.right - r.right),
    bottom: Math.round(box.bottom - r.bottom),
    lines: linesOf(tag),
    overflow: tag.scrollWidth > tag.clientWidth + 1,
    name: linesOf(plate.querySelector('.landing-hero__name')),
    kind: linesOf(plate.querySelector('.landing-hero__kind')),
    plateInside: pr.left >= 0 && pr.right <= window.innerWidth,
  };
}

async function newPage({ width = 1440, height = 900, locale = 'ko-KR', scale = 1 } = {}) {
  const b = await getBrowser();
  const ctx = await b.newContext({ viewport: { width, height }, deviceScaleFactor: scale, locale });
  const page = await ctx.newPage();
  watchErrors(page, `${width}px ${locale}`);
  return { ctx, page };
}

async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, 150));
  }
}

/** Before a full-page screenshot: walk down the page once so lazy pictures load, back to the top, pictures decoded
 *  (give up after 3 s), fonts ready. */
async function settle(page) {
  await page.evaluate(async () => {
    const step = Math.max(200, window.innerHeight * 0.8);
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 60));
    }
    window.scrollTo(0, 0);
  });
  await page.evaluate(() => Promise.race([
    Promise.all([document.fonts?.ready, ...[...document.images].map((i) => (i.decode ? i.decode().catch(() => {}) : null))]),
    new Promise((r) => setTimeout(r, 3000)),
  ]));
  await page.waitForTimeout(250);
}

/**
 * Two screenshots of one element `gapMs` apart → how many pixels changed. A WebGL canvas may read back blank
 * (preserveDrawingBuffer), so the comparison uses what Chrome actually composited on screen.
 */
async function framesDiff(page, selector, gapMs) {
  const loc = page.locator(selector).first();
  const a = await loc.screenshot({ animations: 'allow' });
  await page.waitForTimeout(gapMs);
  const b = await loc.screenshot({ animations: 'allow' });
  const scratch = await page.context().newPage();
  try {
    return await scratch.evaluate(async ([pa, pb]) => {
      const load = (b64) => new Promise((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = rej;
        i.src = `data:image/png;base64,${b64}`;
      });
      const [ia, ib] = await Promise.all([load(pa), load(pb)]);
      const w = Math.min(ia.width, ib.width);
      const h = Math.min(ia.height, ib.height);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(ia, 0, 0);
      const da = g.getImageData(0, 0, w, h).data;
      g.clearRect(0, 0, w, h);
      g.drawImage(ib, 0, 0);
      const db = g.getImageData(0, 0, w, h).data;
      let diff = 0;
      for (let k = 0; k < da.length; k += 4) {
        if (da[k] !== db[k] || da[k + 1] !== db[k + 1] || da[k + 2] !== db[k + 2]) diff += 1;
      }
      return { diff, total: w * h };
    }, [a.toString('base64'), b.toString('base64')]);
  } finally {
    await scratch.close();
  }
}

const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const hashOf = (page) => page.evaluate(() => location.hash);

async function openLanding(page, query = '') {
  await page.goto(`${BASE}/#/${query}`);
  await page.waitForSelector('.landing [data-section="hero"]', { timeout: 20000 });
}

async function waitAvatarIdle(page) {
  await page.waitForSelector('.landing__stage[data-avatar="idle"]', { timeout: 30000 });
}

async function openExplore(page, query = '') {
  await page.goto(`${BASE}/#/explore${query}`);
  await page.waitForSelector('.explore[data-state="ready"]', { timeout: 20000 });
}

async function setLang(page, label) {
  await page.click(`.lang-switch__btn:text-is("${label}")`);
}

// ---- U: helpers ------------------------------------------------------------------------------------------------------

test('U · explore helpers: filters, slug → category (unknown → original), one-line world, filtering', () => {
  assert.deepEqual(CATEGORIES, ['all', 'anime', 'vtuber', 'game', 'webtoon', 'original']);
  assert.equal(categoryOf('solumi'), 'original');
  assert.equal(categoryOf('someone-new'), 'original');
  assert.equal(categoryOf(''), 'original');

  const world = '밤하늘에 떠 있는 작은 디지털 부티크. 솔루미는 이곳을 지키는 Solive의 대표 캐릭터이자 운영자로, 창작자들이 함께 만든 목소리와 그림을 팬에게 소개한다.';
  assert.equal(worldLine({ slug: 'x', world, tagline: 'tag' }, 'ko'), '밤하늘에 떠 있는 작은 디지털 부티크.');
  assert.equal(worldLine({ slug: 'x', world: '', tagline: '한 줄 소개' }, 'ko'), '한 줄 소개');
  assert.equal(worldLine({ slug: 'x', world: 'Price 10.00 stays whole. Next.', tagline: '' }, 'en'), 'Price 10.00 stays whole.');
  assert.equal(worldLine({ slug: 'x', world: 'Visit solive.app today! More.', tagline: '' }, 'en'), 'Visit solive.app today!');
  // a full-width stop ends a sentence with no space after it (Japanese); so does a stop right before Hangul
  assert.equal(worldLine({ slug: 'x', world: '夜空に浮かぶ。次の文。', tagline: '' }, 'ja'), '夜空に浮かぶ。');
  assert.equal(worldLine({ slug: 'x', world: '작은 부티크.솔루미는 운영자다.', tagline: '' }, 'ko'), '작은 부티크.');
  // one endless sentence is cut, not shown as a paragraph
  const long = worldLine({ slug: 'x', world: '가'.repeat(200), tagline: '' }, 'ko');
  assert.equal([...long].length, WORLD_MAX);
  assert.ok(long.endsWith('…'));
  assert.equal([...worldLine({ slug: 'x', world: '', tagline: 'あ'.repeat(120) }, 'ja')].length, WORLD_MAX, 'tagline too');
  // Solumi's world is stored in Korean only: the page carries its line in all three languages
  assert.match(worldLine({ slug: 'solumi', world, tagline: '' }, 'en'), /boutique/i);
  assert.match(worldLine({ slug: 'solumi', world, tagline: '' }, 'ja'), /ブティック/);
  assert.equal(worldLine({ slug: 'solumi', world, tagline: '' }, 'ko'), '밤하늘에 떠 있는 작은 디지털 부티크.');

  const list = [{ slug: 'solumi' }, { slug: 'new-one' }];
  assert.equal(filterCharacters(list, 'all').length, 2);
  assert.equal(filterCharacters(list, 'original').length, 2);
  assert.equal(filterCharacters(list, 'anime').length, 0);
  assert.equal(filterCharacters(list, 'nonsense').length, 2, 'an unknown filter shows everything');
});

test('U · landing helpers: string tables complete in ko · en · ja, split example = server split or the 70/25/5 rule', () => {
  for (const [name, table] of [['explore', EXPLORE_STRINGS], ['landing', LANDING_STRINGS]]) {
    const keys = (l) => Object.keys(table[l]).sort();
    assert.deepEqual(keys('en'), keys('ko'), `${name}: en has the ko keys`);
    assert.deepEqual(keys('ja'), keys('ko'), `${name}: ja has the ko keys`);
    for (const l of ['ko', 'en', 'ja']) for (const [k, v] of Object.entries(table[l])) assert.ok(String(v).trim(), `${name}.${l}.${k} filled`);
  }
  for (const c of CATEGORIES) for (const l of ['ko', 'en', 'ja']) assert.ok(EXPLORE_STRINGS[l][`cat.${c}`], `cat.${c} (${l})`);

  // server shape (GET /api/characters/:slug): the priciest product, its splits in role order, exact units
  const data = { products: [
    { id: 'w', title: { ko: '벽지', en: 'Wallpaper', ja: '壁紙' }, priceUnits: 3_000_000, splits: [{ role: 'original', bps: 7000 }, { role: 'voice', bps: 2500 }, { role: 'platform', bps: 500 }] },
    { id: 'v', title: { ko: '보이스팩', en: 'Voice Pack', ja: 'ボイス' }, priceUnits: 10_000_000, splits: [{ role: 'platform', bps: 500 }, { role: 'voice', bps: 2500 }, { role: 'original', bps: 7000 }] },
  ] };
  const ex = splitExample(data, 'en');
  assert.equal(ex.source, 'server');
  assert.equal(ex.title, 'Voice Pack');
  assert.deepEqual(ex.rows.map((r) => [r.role, r.units]), [['original', 7_000_000], ['voice', 2_500_000], ['platform', 500_000]]);
  // nothing readable → the rule every product follows, on 10 tUSDC
  for (const bad of [null, {}, { products: [{ priceUnits: 5_000_000, splits: [{ role: 'original', bps: 9000 }] }] }]) {
    const r = splitExample(bad, 'ko');
    assert.equal(r.source, 'rule');
    assert.deepEqual(r.rows.map((x) => [x.role, x.bps, x.units]), [['original', 7000, 7_000_000], ['voice', 2500, 2_500_000], ['platform', 500, 500_000]]);
  }

  // popular characters: more products first, ties keep the server order; the input is not changed
  const listed = [{ slug: 'a', productCount: 1 }, { slug: 'b', productCount: 3 }, { slug: 'c', productCount: 3 }, { slug: 'd' }, { slug: 'e', productCount: 2 }];
  assert.deepEqual(popularFirst(listed).map((c) => c.slug), ['b', 'c', 'e', 'a', 'd']);
  assert.deepEqual(listed.map((c) => c.slug), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(popularFirst([]), []);
});

// ---- A: landing, desktop -----------------------------------------------------------------------------------------

test('A · desktop ko landing: moving Solumi, sections in order, real 70/25/5 split, popular character, buttons', async () => {
  const { ctx, page } = await newPage();
  try {
    await openLanding(page, '?debug=1');

    const order = await page.$$eval('.landing [data-section]', (els) => els.map((e) => e.dataset.section));
    assert.deepEqual(order, ['hero', 'fans', 'creators', 'popular', 'nav'], 'landing order');

    // hero: slogan, one short line, two buttons
    const hero = await page.$eval('[data-section="hero"]', (s) => ({
      h1: s.querySelector('h1')?.textContent.trim(),
      explore: s.querySelector('a[data-cta="explore"]')?.getAttribute('href'),
      create: s.querySelector('a[data-cta="create"]')?.getAttribute('href'),
      exploreText: s.querySelector('a[data-cta="explore"]')?.textContent.trim(),
      createText: s.querySelector('a[data-cta="create"]')?.textContent.trim(),
    }));
    assert.match(hero.h1.replace(/\s+/g, ' '), /Bring Characters to Life\./);
    assert.equal(hero.explore, '#/explore');
    assert.equal(hero.create, '#/studio/new');
    assert.equal(hero.exploreText, 'Start Exploring');
    assert.equal(hero.createText, 'Create Your Character');

    // the stage: frames renderer on a canvas, fixed stage label
    await waitAvatarIdle(page);
    const stage = await page.$eval('.landing__stage', (s) => ({
      renderer: s.dataset.renderer,
      canvases: s.querySelectorAll('canvas').length,
      label: s.querySelector('.avatar__tag')?.textContent,
      aria: s.getAttribute('aria-label'),
      labelVisible: (() => {
        const tag = s.querySelector('.avatar__tag');
        if (!tag) return false;
        const r = tag.getBoundingClientRect();
        const box = s.getBoundingClientRect();
        return r.width > 0 && r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
      })(),
      mesh: window.__landingDebug?.mesh(),
      live: window.__landingDebug?.live(),
    }));
    assert.equal(stage.renderer, 'frames');
    assert.ok(stage.canvases >= 1, 'a canvas draws Solumi');
    assert.equal(stage.label, '2D 원화 애니메이션 · Live2D 아님');
    assert.ok(stage.labelVisible, 'the stage label sits inside the stage');
    assert.equal(stage.aria, '솔루미 · 2D 원화 애니메이션 · Live2D 아님', 'screen readers hear the fixed label (role="img" hides it)');
    assert.equal(stage.live, 1, 'one running renderer');
    results.mesh = stage.mesh;

    // she moves: two stage frames differ; a still heading does not (the comparison itself is not noise)
    const moving = await framesDiff(page, '.landing__stage .avatar', 1200);
    const still = await framesDiff(page, '[data-section="hero"] h1', 600);
    results.stageDiff = moving;
    results.stillDiff = still;
    assert.ok(moving.diff > 0, `stage pixels changed (${moving.diff}/${moving.total})`);
    assert.equal(still.diff, 0, 'a still element reads the same twice');

    // fans: talk · buy · keep — one line each
    const fans = await page.$$eval('[data-section="fans"] [data-step]', (els) => els.map((e) => ({
      step: e.dataset.step, lines: e.querySelectorAll('p').length, text: e.textContent.trim(),
    })));
    assert.deepEqual(fans.map((f) => f.step), ['talk', 'buy', 'keep']);
    for (const f of fans) assert.equal(f.lines, 1, `${f.step}: one line`);

    // creators: register · price · split, and the example equals Solumi's real voice pack split
    const creators = await page.$$eval('[data-section="creators"] [data-step]', (els) => els.map((e) => e.dataset.step));
    assert.deepEqual(creators, ['register', 'price', 'split']);
    await page.waitForSelector('[data-section="creators"] .landing-split[data-source="server"]', { timeout: 10000 });
    const split = await page.$eval('[data-section="creators"] .landing-split', (s) => ({
      total: s.querySelector('.landing-split__total')?.textContent.trim(),
      rows: [...s.querySelectorAll('[data-split-role]')].map((r) => ({
        role: r.dataset.splitRole,
        pct: r.querySelector('.landing-split__pct')?.textContent.trim(),
        amount: r.querySelector('.landing-split__amount')?.textContent.trim(),
      })),
      bars: [...s.querySelectorAll('.landing-split__bar > span')].map((b) => b.style.flexGrow || b.style.flex),
      product: s.querySelector('.landing-split__product')?.textContent.trim(),
    }));
    results.split = split;
    assert.match(split.total, /^10\.00/);
    assert.deepEqual(split.rows.map((r) => [r.role, r.pct, r.amount]), [
      ['original', '70%', '7.00'],
      ['voice', '25%', '2.50'],
      ['platform', '5%', '0.50'],
    ]);
    assert.equal(split.product, '솔루미 겨울 보이스팩');

    // popular characters: from the API, with a door to the store
    await page.waitForSelector('[data-section="popular"] .char-card', { timeout: 10000 });
    const popular = await page.$$eval('[data-section="popular"] .char-card', (els) => els.map((e) => ({
      name: e.querySelector('.char-card__name')?.textContent.trim(),
      enter: e.querySelector('a.char-card__enter')?.getAttribute('href'),
      product: e.querySelector('.char-card__product-title')?.textContent.trim(),
    })));
    assert.ok(popular.length >= 1);
    assert.equal(popular[0].name, '솔루미');
    assert.equal(popular[0].enter, '#/room/solumi');
    assert.ok(popular[0].product, 'a popular product is named');

    // the last block is the same navigation as the header
    const navs = await page.evaluate(() => ({
      header: [...document.querySelectorAll('.site-nav__link')].map((a) => [a.getAttribute('href'), a.querySelector('.label-long')?.textContent || a.textContent.trim()]),
      footer: [...document.querySelectorAll('[data-section="nav"] .landing-nav__link')].map((a) => [a.getAttribute('href'), a.textContent.trim()]),
    }));
    assert.deepEqual(navs.footer, navs.header);

    // nothing internal on screen
    const text = await page.evaluate(() => document.querySelector('.landing').innerText);
    assert.doesNotMatch(text, /undefined|null|NaN|\/img\/|solumi_|IP Alive|Mio|미오/);

    assert.ok(await noSideScroll(page), 'no sideways scroll at 1440');
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await fullShot(page, join(SHOTS, 'landing-desktop.png'));

    // the two buttons
    await page.click('[data-section="hero"] a[data-cta="explore"]');
    await until(async () => (await hashOf(page)) === '#/explore');
    assert.equal(await hashOf(page), '#/explore');
    await page.waitForSelector('.explore', { timeout: 10000 });
    await openLanding(page);
    await page.click('[data-section="hero"] a[data-cta="create"]');
    await until(async () => (await hashOf(page)) === '#/studio/new');
    assert.equal(await hashOf(page), '#/studio/new');
  } finally {
    await ctx.close();
  }
});

// ---- B: R18 on the landing ---------------------------------------------------------------------------------------

test('B · landing unmount (R18): language switches keep one renderer, leaving stops it, off-screen pauses it', async () => {
  const { ctx, page } = await newPage({ locale: 'en-US' });
  try {
    await openLanding(page, '?debug=1');
    await waitAvatarIdle(page);
    for (const l of ['JP', 'KR', 'EN']) {
      await setLang(page, l);
      await page.waitForSelector('.landing__stage[data-avatar]', { timeout: 20000 });
    }
    await waitAvatarIdle(page);
    const afterSwitch = await page.evaluate(() => ({
      live: window.__landingDebug?.live(),
      stages: document.querySelectorAll('.landing__stage').length,
      canvases: document.querySelectorAll('.landing__stage .avatar').length,
      label: document.querySelector('.landing__stage .avatar__tag')?.textContent,
    }));
    results.afterSwitch = afterSwitch;
    assert.equal(afterSwitch.live, 1, 'one running renderer after three switches');
    assert.equal(afterSwitch.stages, 1);
    assert.equal(afterSwitch.canvases, 1, 'one avatar on the stage');
    assert.equal(afterSwitch.label, '2D illustrated animation · not Live2D');

    // scrolled away → paused; back → running again
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const paused = await until(() => page.evaluate(() => window.__landingDebug.live() === 0), 5000);
    await page.evaluate(() => window.scrollTo(0, 0));
    const resumed = await until(() => page.evaluate(() => window.__landingDebug.live() === 1), 5000);
    results.offscreen = { paused: !!paused, resumed: !!resumed };
    assert.ok(paused, 'renderer paused when the stage is out of view');
    assert.ok(resumed, 'renderer running again when the stage is back');

    // leaving the page disposes it
    await page.click('.site-nav__link[data-nav="explore"]');
    await page.waitForSelector('.explore', { timeout: 10000 });
    const left = await page.evaluate(() => window.__landingDebug?.live());
    results.afterLeave = left;
    assert.equal(left, 0, 'no renderer left running after leaving the landing');
  } finally {
    await ctx.close();
  }
});

// ---- C: Explore, desktop -----------------------------------------------------------------------------------------

test('C · desktop Explore: card = world line + popular product + enter store; category filter changes the list', async () => {
  const { ctx, page } = await newPage();
  try {
    await openExplore(page);
    const filters = await page.$$eval('.explore [data-filter]', (els) => els.map((e) => [e.dataset.filter, e.textContent.trim(), e.getAttribute('aria-pressed')]));
    assert.deepEqual(filters.map((f) => f[0]), ['all', 'anime', 'vtuber', 'game', 'webtoon', 'original']);
    assert.deepEqual(filters.map((f) => f[1]), ['전체', '애니메이션', '버튜버', '게임', '웹툰', '오리지널']);
    assert.equal(filters[0][2], 'true');

    const cards = () => page.$$eval('.explore__list .char-card', (els) => els.map((e) => ({
      slug: e.dataset.slug,
      name: e.querySelector('.char-card__name')?.textContent.trim(),
      world: e.querySelector('.char-card__world')?.textContent.trim(),
      category: e.querySelector('.char-card__category')?.textContent.trim(),
      products: e.querySelectorAll('.char-card__product').length,
      productTitle: e.querySelector('.char-card__product-title')?.textContent.trim(),
      price: e.querySelector('.char-card__price')?.textContent.trim(),
      digital: e.querySelector('.char-card__product .tag')?.textContent.trim(),
      enter: e.querySelector('a.char-card__enter')?.getAttribute('href'),
      enterText: e.querySelector('a.char-card__enter')?.textContent.trim(),
      img: !!e.querySelector('img.char-card__img')?.naturalWidth,
    })));
    const all = await cards();
    results.exploreAll = all;
    assert.ok(all.length >= 1, 'at least Solumi');
    const solumi = all.find((c) => c.slug === 'solumi');
    assert.ok(solumi, 'Solumi is listed');
    assert.equal(solumi.name, '솔루미');
    assert.equal(solumi.world, '밤하늘에 떠 있는 작은 디지털 부티크.');
    assert.equal(solumi.category, '오리지널');
    assert.equal(solumi.products, 1, 'one popular product');
    assert.ok(solumi.productTitle);
    assert.match(solumi.price, /^\d+\.\d{2} tUSDC$/);
    assert.equal(solumi.digital, 'Digital · 다운로드 콘텐츠');
    assert.equal(solumi.enter, '#/room/solumi');
    assert.equal(solumi.enterText, '스토어 입장');

    // the filter changes the list
    const counts = {};
    for (const f of ['anime', 'vtuber', 'game', 'webtoon', 'original', 'all']) {
      await page.click(`.explore [data-filter="${f}"]`);
      await page.waitForSelector(`.explore [data-filter="${f}"][aria-pressed="true"]`);
      const n = (await cards()).length;
      const empty = await page.$eval('.explore', (r) => r.querySelector('.explore__empty')?.textContent.trim() || '');
      counts[f] = { n, empty, hash: await hashOf(page) };
    }
    results.filterCounts = counts;
    assert.equal(counts.anime.n, 0);
    assert.match(counts.anime.empty, /아직 이 분류의 캐릭터가 없어요/);
    assert.equal(counts.original.n, all.length, 'everyone without a table entry is original');
    assert.equal(counts.original.empty, '');
    assert.equal(counts.all.n, all.length);
    assert.equal(counts.anime.hash, '#/explore?c=anime');
    assert.equal(counts.all.hash, '#/explore');

    // the chosen filter survives a language switch (page mounted again)
    await page.click('.explore [data-filter="anime"]');
    await setLang(page, 'JP');
    await page.waitForSelector('.explore[data-state="ready"] [data-filter="anime"][aria-pressed="true"]', { timeout: 10000 });
    const ja = await page.$eval('.explore', (r) => ({
      pressed: r.querySelector('[aria-pressed="true"]')?.textContent.trim(),
      empty: r.querySelector('.explore__empty')?.textContent.trim(),
      count: r.querySelectorAll('.explore__list .char-card').length,
    }));
    assert.deepEqual(ja, { pressed: 'アニメ', empty: ja.empty, count: 0 });
    assert.ok(ja.empty);
    // "see all" in the empty state goes back to everyone
    await page.click('.explore__empty button');
    await page.waitForSelector('.explore [data-filter="all"][aria-pressed="true"]');
    await setLang(page, 'KR');
    await page.waitForSelector('.explore[data-state="ready"] .explore__list .char-card');

    const text = await page.evaluate(() => document.querySelector('.explore').innerText);
    assert.doesNotMatch(text, /undefined|null|NaN|\/img\/|solumi_|IP Alive|Mio|미오/);
    assert.ok(await noSideScroll(page));
    await settle(page);
    await fullShot(page, join(SHOTS, 'explore-desktop.png'));

    // enter the store
    await page.click('.explore__list .char-card[data-slug="solumi"] a.char-card__enter');
    await until(async () => (await hashOf(page)) === '#/room/solumi');
    assert.equal(await hashOf(page), '#/room/solumi');
  } finally {
    await ctx.close();
  }
});

// ---- C2: Explore when the list cannot be read ---------------------------------------------------------------------

test('C2 · Explore load failure: filters keep the error and its retry; a filter pressed while loading is the one shown', async () => {
  const { ctx, page } = await newPage();
  let mode = 'fail';
  try {
    await page.route((u) => u.pathname === '/api/characters' && u.searchParams.get('listed') === '1', async (route) => {
      if (mode === 'fail') return route.abort('failed');
      if (mode === 'slow') await new Promise((r) => setTimeout(r, 1500));
      return route.continue();
    });
    const view = () => page.$eval('.explore', (r) => ({
      state: r.dataset.state,
      alert: r.querySelector('.explore__list [role="alert"] .explore__empty-text')?.textContent.trim() || '',
      retry: r.querySelector('.explore__list [role="alert"] button')?.textContent.trim() || '',
      status: r.querySelector('.explore__list [role="status"]')?.textContent.trim() || '',
      skeleton: !!r.querySelector('.explore__list .explore__skeleton'),
      cards: r.querySelectorAll('.explore__list .char-card').length,
      pressed: r.querySelector('[data-filter][aria-pressed="true"]')?.dataset.filter,
    }));

    await page.goto(`${BASE}/#/explore`);
    await page.waitForSelector('.explore[data-state="error"] .explore__list [role="alert"] button', { timeout: 20000 });
    const failed = await view();
    results.loadFailed = failed;
    assert.match(failed.alert, /^캐릭터를 불러오지 못했어요 · /);
    assert.ok(failed.retry, 'a retry button');

    // pressing filters on a list that was never read: the error and the retry stay, no "nobody here yet" line
    const pressed = {};
    for (const f of ['anime', 'all', 'original']) {
      await page.click(`.explore [data-filter="${f}"]`);
      await page.waitForSelector(`.explore [data-filter="${f}"][aria-pressed="true"]`);
      const v = await view();
      pressed[f] = { state: v.state, status: v.status, retry: !!v.retry, hash: await hashOf(page) };
      assert.equal(v.state, 'error', `${f}: still the error state`);
      assert.equal(v.alert, failed.alert, `${f}: the error line stays`);
      assert.equal(v.retry, failed.retry, `${f}: the retry stays`);
      assert.equal(v.status, '', `${f}: no empty-list line`);
      assert.equal(v.cards, 0);
    }
    results.filtersOnError = pressed;
    assert.equal(pressed.original.hash, '#/explore?c=original', 'the chosen filter is still kept in the address');

    // retry, slowly: while it loads a pressed filter keeps the skeleton; the list arrives with that filter
    await page.click('.explore [data-filter="anime"]');
    mode = 'slow';
    await page.click('.explore__list [role="alert"] button');
    await page.waitForSelector('.explore[data-state="loading"] .explore__skeleton', { timeout: 5000 });
    await page.click('.explore [data-filter="original"]');
    const loading = await view();
    results.filterWhileLoading = loading;
    assert.equal(loading.state, 'loading');
    assert.ok(loading.skeleton, 'the skeleton stays while loading');
    assert.equal(loading.status, '', 'no empty-list line while loading');
    await page.waitForSelector('.explore[data-state="ready"]', { timeout: 20000 });
    const ready = await view();
    results.afterRetry = ready;
    assert.equal(ready.pressed, 'original');
    assert.ok(ready.cards >= 1, 'the list arrives filtered to Original (Solumi)');
    assert.equal(await hashOf(page), '#/explore?c=original');

    // a loaded list filters as before: Anime is empty, "see all" brings everyone back
    await page.click('.explore [data-filter="anime"]');
    await page.waitForSelector('.explore__list [role="status"]');
    assert.match((await view()).status, /아직 이 분류의 캐릭터가 없어요/);
    await page.click('.explore__list [role="status"] button');
    await page.waitForSelector('.explore [data-filter="all"][aria-pressed="true"]');
    assert.equal((await view()).cards, ready.cards);
  } finally {
    await ctx.close();
  }
});

// ---- D: phones ---------------------------------------------------------------------------------------------------

test('D · 375×812: landing and Explore fit the phone (no sideways scroll)', async () => {
  const { ctx, page } = await newPage({ width: 375, height: 812, scale: 2 });
  try {
    await openLanding(page);
    await waitAvatarIdle(page);
    await page.waitForSelector('[data-section="popular"] .char-card', { timeout: 10000 });
    await page.waitForSelector('[data-section="creators"] .landing-split[data-source="server"]', { timeout: 10000 });
    const m = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel)?.getBoundingClientRect();
      const stage = r('.landing__stage');
      const btns = [...document.querySelectorAll('[data-section="hero"] a[data-cta]')].map((a) => a.getBoundingClientRect());
      return {
        header: Math.round(document.getElementById('site-header').getBoundingClientRect().height),
        stage: stage && { w: Math.round(stage.width), h: Math.round(stage.height) },
        buttonsInside: btns.every((b) => b.left >= 0 && b.right <= window.innerWidth),
        sideScroll: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    results.mobileLanding = m;
    assert.equal(m.header, 95, 'phone header (R18)');
    assert.ok(m.stage.w > 200 && m.stage.h > 200, 'Solumi is big enough on a phone');
    assert.ok(m.buttonsInside);
    assert.equal(m.sideScroll, 0);
    const moving = await framesDiff(page, '.landing__stage .avatar', 1200);
    results.mobileStageDiff = moving;
    assert.ok(moving.diff > 0, 'she moves on the phone too');
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await fullShot(page, join(SHOTS, 'landing-mobile.png'));

    await openExplore(page);
    const e = await page.evaluate(() => ({
      sideScroll: document.documentElement.scrollWidth - window.innerWidth,
      cards: document.querySelectorAll('.explore__list .char-card').length,
      enterInside: (() => {
        const b = document.querySelector('.explore__list a.char-card__enter')?.getBoundingClientRect();
        return !!b && b.left >= 0 && b.right <= window.innerWidth;
      })(),
      // every filter on screen, none past the right edge (the only filled one, Original, is the last)
      filtersInView: [...document.querySelectorAll('.explore [data-filter]')].map((b) => {
        const r = b.getBoundingClientRect();
        return r.left >= 0 && r.right <= window.innerWidth;
      }),
    }));
    results.mobileExplore = e;
    assert.equal(e.sideScroll, 0);
    assert.ok(e.cards >= 1);
    assert.ok(e.enterInside);
    assert.deepEqual(e.filtersInView, CATEGORIES.map(() => true), 'all six filters in view on a phone');
    await settle(page);
    await fullShot(page, join(SHOTS, 'explore-mobile.png'));
  } finally {
    await ctx.close();
  }
});

// ---- E: the fixed stage label on narrow phones ---------------------------------------------------------------------

test('E · 320–390px phones, ja and en: the fixed stage label stays whole inside the arch', async () => {
  const { ctx, page } = await newPage({ width: 360, height: 780, locale: 'ja-JP', scale: 2 });
  const sizes = [[320, 640], [360, 780], [375, 812], [390, 844]];
  const fixed = { ja: '2Dイラストアニメーション · Live2Dではありません', en: '2D illustrated animation · not Live2D' };
  const fits = {};
  try {
    await openLanding(page);
    for (const lang of ['ja', 'en']) {
      if (lang === 'en') await setLang(page, 'EN');
      await page.waitForFunction((want) => document.querySelector('.landing__stage .avatar__tag')?.textContent === want, fixed[lang], { timeout: 30000 });
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(150);
        const f = await page.$eval('.landing__stage', heroFit);
        fits[`${lang}@${width}`] = f;
        const where = `${lang} at ${width}px (stage ${f.stage}, label ${f.label})`;
        assert.equal(f.text, fixed[lang], `${where}: the fixed wording`);
        // 14px clear of each side by design; ≥ 8 keeps it off the arch's 26px bottom corners
        assert.ok(f.left >= 8 && f.right >= 8, `${where}: inside the stage sideways (${f.left} / ${f.right})`);
        assert.ok(f.bottom >= 8, `${where}: above the bottom edge (${f.bottom})`);
        assert.ok(f.lines.length >= 1 && f.lines.length <= 2, `${where}: one or two lines ${JSON.stringify(f.lines)}`);
        // two lines break after the "·", never in the middle of a phrase
        if (f.lines.length === 2) assert.match(f.lines[0], /·$/, `${where}: breaks after the dot ${JSON.stringify(f.lines)}`);
        assert.equal(f.overflow, false, `${where}: nothing runs out of the label`);
        // the name plate under the stage: name and kind each whole on one line, plate on screen
        assert.equal(f.name.length, 1, `${where}: the name on one line ${JSON.stringify(f.name)}`);
        assert.equal(f.kind.length, 1, `${where}: the kind on one line ${JSON.stringify(f.kind)}`);
        assert.ok(f.plateInside, `${where}: the name plate on screen`);
      }
    }
    results.stageLabel = fits;
    await page.setViewportSize({ width: 360, height: 780 });
    await setLang(page, 'JP');
    await page.waitForFunction((want) => document.querySelector('.landing__stage .avatar__tag')?.textContent === want, fixed.ja, { timeout: 30000 });
    await page.waitForTimeout(400);
    await page.locator('.landing-hero__visual').screenshot({ path: join(SHOTS, 'landing-stage-ja-360.png') });
  } finally {
    await ctx.close();
  }
});

test('no page errors', () => {
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(badFiles, [], 'every picture · style · script the pages load is there');
});
