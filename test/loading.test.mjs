// Task NET (2026-12-08): the room's loading screen — progress numbers (src/web/room/loading.js createProgress) and the
// boot copy in public/index.html (drawn before app.js). The screen in a real page (claimed, 100 % at the first frame, gone
// from the DOM, Fast 3G timing) is checked by test/e2e/loading.spec.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BOOT_APP, DATA_SHARE, FADE_MS, LOAD_STRINGS, MINI_SLUG, STALL_MS, createLoading, createProgress } from '../src/web/room/loading.js';
import { atlasInTime } from '../src/web/avatar/renderer.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const html = readFileSync(ROOT + 'public/index.html', 'utf8');
const mulberry = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

test('progress: boot start, data steps, bytes of the planned files → 99 at most, 100 only on finish', () => {
  const p = createProgress(BOOT_APP);
  assert.equal(p.value, BOOT_APP);
  const dataEnd = BOOT_APP + (99 - BOOT_APP) * DATA_SHARE;
  assert.equal(p.step('character'), Math.floor(BOOT_APP + (dataEnd - BOOT_APP) / 2));
  assert.equal(p.step('manifest'), Math.floor(dataEnd));
  p.plan(['base', 'atlas']);
  assert.equal(p.value, Math.floor(dataEnd), 'no bytes yet');
  p.bytes('base', 0, 200);
  p.bytes('atlas', 0, 1800);
  p.bytes('base', 200, 200); // 200 of 2000
  assert.equal(p.value, Math.floor(dataEnd + (99 - dataEnd) * 0.1));
  p.bytes('sheet', 999, 1000); // not planned: does not count
  assert.equal(p.value, Math.floor(dataEnd + (99 - dataEnd) * 0.1));
  p.bytes('atlas', 1800, 1800);
  assert.equal(p.value, 99, 'everything received is still 99 — 100 is the first frame');
  assert.equal(p.done, false);
  assert.equal(p.finish(), 100);
  assert.equal(p.value, 100);
  assert.equal(p.bytes('base', 0, 200), 100, 'nothing moves after finish');
});

test('progress: a file of unknown size counts 0 until complete; then each planned file weighs the same', () => {
  const p = createProgress(0);
  p.plan(['base', 'atlas']);
  const start = p.value;
  p.bytes('base', 100, 0);
  assert.equal(p.value, start, 'unknown size: nothing yet');
  p.bytes('atlas', 500, 1000);
  const half = p.value;
  assert.ok(half > start);
  p.bytes('base', 300, 300); // done (size now known): Σ got / Σ size = 800 / 1300
  assert.ok(p.value >= half);
  assert.ok(p.value < 99);
});

test('progress never goes down — random steps, plans, restarts of a file, odd numbers', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const rnd = mulberry(seed);
    const p = createProgress(Math.floor(rnd() * 40));
    let last = p.value;
    for (let k = 0; k < 60; k++) {
      const r = rnd();
      let v;
      if (r < 0.1) v = p.step(rnd() < 0.5 ? 'character' : 'manifest');
      else if (r < 0.2) v = p.plan(rnd() < 0.5 ? ['base'] : ['base', 'atlas']);
      else {
        const key = rnd() < 0.5 ? 'base' : rnd() < 0.8 ? 'atlas' : 'sheet';
        const total = rnd() < 0.2 ? 0 : Math.floor(rnd() * 3000) + 1;
        const got = rnd() < 0.1 ? -5 : rnd() < 0.1 ? NaN : Math.floor(rnd() * (total || 3000));
        v = p.bytes(key, got, total);
      }
      assert.ok(Number.isInteger(v) && v >= last && v <= 99, `seed ${seed} step ${k}: ${last} → ${v}`);
      last = v;
    }
    assert.equal(p.finish(), 100);
  }
});

test('progress: in-app (0 %) and a static picture (no counted bytes) still end at 100 only on finish', () => {
  const p = createProgress();
  assert.equal(p.value, 0);
  p.step('character');
  p.plan([]);
  assert.ok(p.value > 0 && p.value < 15);
  assert.equal(p.finish(), 100);
});

// ---- the screen itself (createLoading) with a tiny stand-in document ------------------------------------------------------

function fakeDoc() {
  const body = { kids: [], prepend(el) { this.kids.unshift(el); el.isConnected = true; } };
  const node = (extra = {}) => ({ textContent: '', lang: '', style: {}, attrs: {}, ...extra,
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; } });
  const screen = () => {
    const fill = node();
    const bar = node({ querySelector: (q) => (q === 'i' ? fill : null) });
    const parts = { '.sl-load__fig': node({ remove() { delete parts['.sl-load__fig']; } }), '.sl-load__line': node(),
      '[role="progressbar"]': bar, '.sl-load__num': node() };
    const el = node({
      isConnected: false, classes: new Set(),
      classList: { add: (c) => el.classes.add(c) },
      querySelector: (q) => parts[q] ?? null,
      remove() { el.isConnected = false; body.kids = body.kids.filter((x) => x !== el); },
      now: () => Number(bar.getAttribute('aria-valuenow')),
    });
    return el;
  };
  return { body, screen, getElementById: (id) => (id === 'sl-load-tpl' ? { content: { firstElementChild: { cloneNode: () => screen() } } } : null) };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('loading screen: show:false (a language switch in the room) never puts a screen up, still counts, ends quietly', async () => {
  const doc = fakeDoc();
  const l = createLoading({ slug: MINI_SLUG, lang: 'ko', doc, boot: null, delay: 0, show: false, stallMs: 20 });
  await sleep(40);
  assert.equal(doc.body.kids.length, 0, 'no screen');
  assert.equal(l.quiet, true);
  l.step('character');
  l.hooks.onPlan(['base']);
  l.hooks.onBytes('base', 50, 100);
  assert.ok(l.value > 0 && l.value < 99);
  assert.equal(l.stalled, false, 'no screen → nothing to give up on');
  await l.done();
  assert.equal(l.value, 100);
  assert.equal(doc.body.kids.length, 0);
});

test('loading screen: a boot screen of the same room is not claimed by a quiet one (it is let go)', async () => {
  const doc = fakeDoc();
  const el = doc.screen();
  doc.body.prepend(el);
  const boot = { el, slug: MINI_SLUG, claimed: false };
  createLoading({ slug: MINI_SLUG, lang: 'ko', doc, boot, show: false });
  assert.equal(boot.claimed, true);
  assert.equal(boot.el, null);
  await sleep(FADE_MS + 60);
  assert.equal(el.isConnected, false);
});

test('loading screen: nothing new for stallMs → it fades away without 100 (the room shows); news keeps it up', async () => {
  assert.ok(STALL_MS >= 10000 && STALL_MS <= 20000, `STALL_MS ${STALL_MS}`);
  const doc = fakeDoc();
  const l = createLoading({ slug: MINI_SLUG, lang: 'en', doc, boot: null, delay: 0, stallMs: 80 });
  await sleep(20);
  const el = doc.body.kids[0];
  assert.ok(el?.isConnected, 'in-app screen up');
  l.step('character');
  l.hooks.onPlan(['base']);
  for (let k = 1; k <= 4; k++) { await sleep(50); l.hooks.onBytes('base', k * 10, 100); } // 200 ms of news, 50 ms apart
  assert.equal(l.stalled, false, 'bytes kept coming');
  assert.ok(el.isConnected);
  await sleep(130); // > stallMs without news
  assert.equal(l.stalled, true);
  assert.ok(el.classes.has('is-out'), 'fading');
  assert.ok(el.now() < 100, `gave up at ${el.now()}, not 100`);
  await sleep(FADE_MS + 60);
  assert.equal(el.isConnected, false, 'gone from the page');
  l.hooks.onBytes('base', 100, 100);
  await l.done();
  assert.ok(l.value < 100, 'a late done() does not bring it back');
  assert.equal(doc.body.kids.length, 0);
});

test('loading screen: the claimed boot screen gives up the same way (it had no limit once claimed)', async () => {
  const doc = fakeDoc();
  const el = doc.screen();
  doc.body.prepend(el);
  const boot = { el, slug: MINI_SLUG, claimed: false };
  const l = createLoading({ slug: MINI_SLUG, lang: 'ko', doc, boot, stallMs: 60 });
  assert.equal(boot.claimed, true);
  assert.equal(el.now(), BOOT_APP);
  await sleep(100);
  assert.equal(l.stalled, true);
  assert.equal(boot.el, null);
  await sleep(FADE_MS + 60);
  assert.equal(el.isConnected, false);
});

test('waitRig judge (atlasInTime): late only when the line moved and what is left of atlas + sheet cannot come in time', () => {
  const MB = 1e6;
  const at = (atlas, sheet) => ({ atlas: { got: atlas[0], total: atlas[1] }, ...(sheet ? { sheet: { got: sheet[0], total: sheet[1] } } : {}) });
  // unknown atlas size, nothing yet, nothing moved since the wait began → keep the plain hold
  assert.equal(atlasInTime(null, {}, 300, 900), true);
  assert.equal(atlasInTime(at([5e5, 0]), {}, 300, 900), true);
  assert.equal(atlasInTime(at([4e5, 2 * MB], [1e5, 6e5]), at([4e5, 2 * MB], [1e5, 6e5]), 300, 900), true);
  // deployed normal network (dep-normal-2 of the fix round): the sheet takes the line, the atlas (low) barely moves in the
  // peek — judged on the atlas alone this looked late; the line as a whole is fast → wait
  assert.equal(atlasInTime(at([1.02 * MB, 1.96 * MB], [5.6e5, 6.26e5]), at([1.0 * MB, 1.96 * MB], [0, 6.26e5]), 300, 900), true);
  // narrow 4g (1.5 Mbps ≈ 187 KB/s): 56 KB in 300 ms, 2.1 MB left ≈ 11 s ≫ 0.9 s × slack → late
  assert.equal(atlasInTime(at([0.40 * MB, 1.96 * MB], [0.03 * MB, 0.626 * MB]), at([0.37 * MB, 1.96 * MB], [0.004 * MB, 0.626 * MB]), 300, 900), false);
  // the edge: rest / rate against left × slack (1.5 by default)
  assert.equal(atlasInTime(at([600, 2100]), at([400, 2100]), 200, 1000), true); // 1500 left at 1/ms → 1500 ≤ 1500
  assert.equal(atlasInTime(at([600, 2101]), at([400, 2101]), 200, 1000), false);
  assert.equal(atlasInTime(at([600, 2101]), at([400, 2101]), 200, 1000, 2), true);
  // the sheet is done before the wait: the atlas has the line to itself, its own rate counts
  assert.equal(atlasInTime(at([1.5 * MB, 1.96 * MB], [6.26e5, 6.26e5]), at([1.2 * MB, 1.96 * MB], [6.26e5, 6.26e5]), 300, 900), true);
});

// ---- the boot copy in index.html ---------------------------------------------------------------------------------------

test('index.html: the boot loading screen — strings match loading.js, the miniature is mini.webp (≤ 40 KB), progressbar markup', () => {
  const T = JSON.parse(/var T = (\{[^\n]*\});/.exec(html)[1].replace(/(\w+):/g, '"$1":').replace(/'/g, '"'));
  for (const lang of ['ko', 'en', 'ja']) assert.deepEqual(T[lang], [LOAD_STRINGS[lang].mini, LOAD_STRINGS[lang].room], lang);
  assert.match(html, new RegExp(`slug === '${MINI_SLUG}'`));
  const mini = readFileSync(ROOT + 'public/img/solumi/mini.webp');
  assert.ok(mini.length <= 40 * 1024, `mini.webp ${mini.length} B`);
  assert.equal(mini.toString('latin1', 8, 12), 'WEBP');
  const inline = /<template id="sl-load-tpl">[\s\S]*?src="data:image\/webp;base64,([A-Za-z0-9+/=]+)"/.exec(html);
  assert.ok(inline, 'the miniature is inline in the template (no request before it shows)');
  assert.ok(Buffer.from(inline[1], 'base64').equals(mini), 'inline picture = public/img/solumi/mini.webp');
  const tpl = /<template id="sl-load-tpl">([\s\S]*?)<\/template>/.exec(html)[1];
  assert.match(tpl, /role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"/);
  assert.match(tpl, /elementtiming="sl-mini"/);
  assert.match(tpl, /alt=""/, 'the picture is decoration: the line says who is coming');
  // the boot script runs before app.js, and the screen is mounted before the header
  assert.ok(html.indexOf('window.__solBoot = ') < html.indexOf('src="/app.js"'));
  assert.ok(html.indexOf('__solBoot.mount()') < html.indexOf('<header'));
  // reduced motion stops the bob; brand colours only
  assert.match(html, /@media \(prefers-reduced-motion:reduce\)\{\.sl-load__fig img,\.sl-load__fig::after\{animation:none\}/);
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)[1];
  // the bar and the number move together: no transition on the bar (it ran about 5 %p behind at Fast 3G pace, NET r2 nit 1)
  assert.doesNotMatch(/\.sl-load__bar i\{[^}]*\}/.exec(css)[0], /transition/);
  for (const hex of css.match(/#[0-9A-Fa-f]{6}\b/g)) assert.ok(['#10101C', '#1C1B2B', '#A78BFA', '#7765C5', '#D8B878', '#F5F3FF'].includes(hex), hex);
});

test('loading strings: three languages, short, no old names', () => {
  for (const lang of ['ko', 'en', 'ja']) {
    for (const s of Object.values(LOAD_STRINGS[lang])) {
      assert.ok(s.length > 0 && s.length <= 24, s);
      assert.doesNotMatch(s, /IP Alive|Mio|미오|ミオ|\.\.\.|…/);
    }
  }
  assert.doesNotMatch(html, /IP Alive|Mio\b|미오|ミオ/);
});
