// Loading screen of the character room (Task NET, 2026-12-08): a miniature Solumi in the middle, a line, a thin bar and
// a number going 0 → 100 %. 100 % = the character's first picture is on the canvas; then it fades out (250 ms) and is
// removed from the page.
//
// Two ways in:
//   boot    the page opens on #/room/… — public/index.html shows the screen before app.js arrives (inline CSS, the
//           miniature as a data URI in <template id="sl-load-tpl">, window.__solBoot). The room claims it (BOOT_APP %).
//   in-app  a move to a room inside the app (explore → room) — a new screen from the same template, only if the room is
//           not ready after SHOW_DELAY_MS (cached pictures: no flash).
//
// The number is real progress, never going down (createProgress):
//   BOOT_APP %            app.js has arrived (counted once it runs; the boot screen shows 0 % before that)
//   + DATA_SHARE of rest   the character record (half), the picture list (manifest.json)
//   … → 99 %              bytes of the files the first picture waits for (avatar onPlan: the resting cut, and on a fast
//                          connection the parts atlas too): Σ received / Σ size (sizes from content-length; a file of
//                          unknown size counts 0 until it is complete — then each file weighs the same)
//   100 %                 renderer.drawn() — the first frame is drawn
// Characters other than Solumi have no miniature: the same screen without the picture (line + bar + number).
//
// It never shows for a language switch inside the room (show: false — the same visit, the room stays on screen; NET r1
// Important 1), and it never covers the room for good: when nothing has come in for STALL_MS (no step, no plan, no bytes)
// it fades away without 100 % and the room shows as it is (a picture that never answers; NET r1 Minor 1).

export const BOOT_APP = 25;
export const DATA_SHARE = 0.1;
export const SHOW_DELAY_MS = 250;
export const FADE_MS = 250;
export const STALL_MS = 15000;
export const MINI_SLUG = 'solumi';

// keep in step with the boot copy in public/index.html (test/loading.test.mjs checks)
export const LOAD_STRINGS = {
  ko: { mini: '솔루미 부르는 중', room: '방을 준비하는 중' },
  en: { mini: 'Calling Solumi', room: 'Getting the room ready' },
  ja: { mini: 'ソルミを呼んでいます', room: 'ルームを準備しています' },
};

const clamp = (v, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, Number(v) || 0));

/**
 * Pure progress counter (no DOM). Every call returns the shown value: an integer, never lower than before, ≤ 99 until done().
 * @param {number} start  where it begins (boot screen claimed: BOOT_APP; in-app: 0)
 */
export function createProgress(start = 0) {
  const s0 = clamp(start, 0, 99);
  const dataEnd = s0 + (99 - s0) * DATA_SHARE;
  const steps = new Set();
  const files = new Map(); // key → { got, total }
  let plan = null;
  let shown = Math.floor(s0);
  let finished = false;

  function compute() {
    let v = s0;
    if (steps.has('manifest')) v = dataEnd;
    else if (steps.has('character')) v = s0 + (dataEnd - s0) / 2;
    if (plan?.length) {
      const list = plan.map((k) => files.get(k) || { got: 0, total: 0 });
      const f = list.every((x) => x.total > 0)
        ? list.reduce((a, x) => a + Math.min(x.got, x.total), 0) / list.reduce((a, x) => a + x.total, 0)
        : list.reduce((a, x) => a + (x.total > 0 ? Math.min(1, x.got / x.total) : 0), 0) / list.length;
      v = Math.max(v, dataEnd + (99 - dataEnd) * clamp(f, 0, 1));
    }
    return v;
  }
  function settle() {
    if (!finished) shown = Math.max(shown, Math.min(99, Math.floor(compute())));
    return shown;
  }
  return {
    get value() { return shown; },
    get done() { return finished; },
    /** 'character' (record in) · 'manifest' (picture list in) */
    step(name) { steps.add(String(name)); return settle(); },
    /** the files the first picture waits for, e.g. ['base', 'atlas'] — [] when there are no counted bytes (static picture) */
    plan(keys) { plan = Array.isArray(keys) ? keys.map(String) : []; steps.add('manifest'); return settle(); },
    bytes(key, got, total) {
      files.set(String(key), { got: Math.max(0, Number(got) || 0), total: Math.max(0, Number(total) || 0) });
      return settle();
    },
    finish() { finished = true; shown = 100; return shown; },
  };
}

function lineFor(slug, lang) {
  const s = LOAD_STRINGS[lang] || LOAD_STRINGS.en;
  return slug === MINI_SLUG ? s.mini : s.room;
}

/** One screen element: a copy of the index.html template (has the miniature), or the same markup without the picture. */
function buildScreen(doc, slug, lang) {
  const tpl = doc.getElementById?.('sl-load-tpl');
  let el = tpl?.content?.firstElementChild?.cloneNode(true) || null;
  if (!el) {
    el = doc.createElement('div');
    el.className = 'sl-load';
    el.innerHTML = '<div class="sl-load__box"><p class="sl-load__line"></p><div class="sl-load__meter">'
      + '<div class="sl-load__bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i></div>'
      + '<span class="sl-load__num" aria-hidden="true">0%</span></div></div>';
  }
  if (slug !== MINI_SLUG) el.querySelector('.sl-load__fig')?.remove();
  const line = lineFor(slug, lang);
  const text = el.querySelector('.sl-load__line');
  if (text) { text.textContent = line; text.lang = lang; }
  el.querySelector('[role="progressbar"]')?.setAttribute('aria-label', line);
  return el;
}

function paint(el, v) {
  if (!el) return;
  const bar = el.querySelector('[role="progressbar"]');
  bar?.setAttribute('aria-valuenow', String(v));
  const fill = bar?.querySelector('i');
  if (fill) fill.style.transform = `scaleX(${v / 100})`;
  const num = el.querySelector('.sl-load__num');
  if (num) num.textContent = `${v}%`;
}

function fadeAway(el, ms = FADE_MS) {
  return new Promise((resolve) => {
    if (!el?.isConnected) { el?.remove?.(); resolve(); return; }
    el.classList.add('is-out');
    el.setAttribute('aria-hidden', 'true');
    setTimeout(() => { el.remove(); resolve(); }, ms);
  });
}

/**
 * The room's loading screen.
 * @param {{slug: string, lang: string, boot?: object|null, doc?: Document, delay?: number, show?: boolean, stallMs?: number}} o
 *   show     false: count, but never put a screen up (a language switch inside the room — the room stays as it is)
 *   stallMs  nothing new for this long → the screen fades away without 100 % (the room shows); `stalled` turns true
 * @returns {{hooks: object, step(name): void, done(): Promise<void>, cancel(): void, value: number, el: HTMLElement|null, history: Array}}
 */
export function createLoading({ slug, lang, boot = globalThis.__solBoot, doc = globalThis.document, delay = SHOW_DELAY_MS, show = true, stallMs = STALL_MS } = {}) {
  const claim = !!(show && boot?.el && !boot.claimed && boot.slug === slug);
  if (!claim) releaseBoot(boot); // drawn for another room (the address changed before app.js came): not ours to keep
  const progress = createProgress(claim ? BOOT_APP : 0);
  const history = []; // [value, ms since the room asked] — read by the e2e test through __roomDebug.loading
  const t0 = performance.now();
  let el = null;
  let timer = 0;
  let stall = 0;
  let stalled = false;
  let over = false;

  const note = (v) => {
    if (history.at(-1)?.[0] !== v) history.push([v, Math.round(performance.now() - t0)]);
    paint(el, v);
  };
  // every step · plan · byte count restarts the clock; when it runs out the screen gives up (the room stays usable)
  const watch = () => {
    if (!show || over) return;
    clearTimeout(stall);
    stall = setTimeout(() => { stall = 0; if (!over) { stalled = true; end(); } }, Math.max(0, stallMs));
    stall?.unref?.(); // node (unit tests): a pending clock does not keep the process alive
  };
  if (claim) {
    boot.claimed = true;
    el = boot.el;
    note(progress.value);
  } else if (show && doc?.body) {
    timer = setTimeout(() => {
      timer = 0;
      if (over) return;
      el = buildScreen(doc, slug, lang);
      doc.body.prepend(el);
      paint(el, progress.value);
    }, Math.max(0, delay));
  }
  note(progress.value);
  watch();

  const end = () => {
    over = true;
    clearTimeout(timer);
    clearTimeout(stall);
    timer = stall = 0;
    const gone = fadeAway(el);
    if (boot?.el === el) boot.el = null;
    el = null;
    return gone;
  };
  const move = (v) => { note(v); watch(); };
  return {
    hooks: {
      onStep: (name) => { if (!over) move(progress.step(name)); },
      onPlan: (keys) => { if (!over) move(progress.plan(keys)); },
      onBytes: (key, got, total) => { if (!over) move(progress.bytes(key, got, total)); },
    },
    step(name) { if (!over) move(progress.step(name)); },
    /** 100 %, then fade out and remove. Resolves once it is gone (at once if it never showed). */
    done() {
      if (over) return Promise.resolve();
      note(progress.finish());
      return end();
    },
    /** the room is gone or shows a problem: take the screen away without reaching 100 %. */
    cancel() { if (!over) end(); },
    get value() { return progress.value; },
    get el() { return el; },
    get shown() { return !!el; },
    /** the screen gave up (nothing came in for stallMs) */
    get stalled() { return stalled; },
    get quiet() { return !show; },
    history,
  };
}

/** The page opened on a room but another page mounted first (or the room never came): take the boot screen away. */
export function releaseBoot(boot = globalThis.__solBoot) {
  if (!boot?.el || boot.claimed) return;
  boot.claimed = true;
  const el = boot.el;
  boot.el = null;
  fadeAway(el);
}

/** Remove every loading screen at once (page error). */
export function clearLoading(doc = globalThis.document, boot = globalThis.__solBoot) {
  if (boot) { boot.claimed = true; boot.el = null; }
  for (const el of doc?.querySelectorAll?.('.sl-load') || []) el.remove();
}
