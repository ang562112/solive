// Character stage renderer. One interface for every character so the room (Task 9), the landing preview (Task 12) and
// registered characters (Task 11) draw the same way — and a Live2D build could replace one implementation later.
//
//   const r = createRenderer(stageEl, { renderer: 'frames' | 'static', base, imageUrl, alt });
//   await r.load(onProgress, hooks?);  await r.waitRig(ms);  r.start();  await r.drawn();
//        hooks  { onStep(name), onPlan(keys), onBytes(key, got, total) } — the loading screen's progress (room/loading.js)
//        waitRig  frames on a fast connection: wait (at most ms) for the parts atlas so the first frame is already the rig
//        drawn  resolves once the first frame is on the canvas (static: the picture is in) — the loading screen ends then
//   r.setPose('hello' | 'thanks' | 'listening' | 'thinking' | null, {hold})   r.gesture('hello', 1700) → Promise (back to base)
//   r.setExpression('happy' | 'surprised' | 'idle')
//   r.setSpeech({ audioEl, alignment, amps? } | null)   lip sync from the ElevenLabs alignment
//        audioEl  anything with currentTime (s) and paused: an <audio>, or a silent clock for subtitle-only sentences
//        alignment {characters, character_start_times_seconds, character_end_times_seconds}
//        amps     optional loudness {frames: Float32Array, hop: seconds} → mouth opens with the sound
//   r.listen(bool)  lean in while the user talks       r.stop()   r.dispose()   r.kind → 'frames' | 'static'
//   r.avatar  the engine itself (frames only, else null) — read-only use by measuring tools (room ?debug=1 → __roomDebug)
//
// 'frames' = the lounge tk-avatar engine (copied, src/web/avatar/tk-*.js): breathing (in 40 · out 48 · rest 12, a deeper
//            breath now and then — breath-cycle.js), blinking, lip sync, happy / surprised faces with a few different head
//            gestures, head · body · hair moving as cut-out parts over a room that never moves (manifest.torsoRig — Solumi,
//            Task VB) or on a WebGL mesh (manifest.puppet — kept from the copy; no Solive character uses it now), hello /
//            thanks as in-rig nods (torsoRig.gestures) or as poses.
//            If its pictures cannot load it falls back to 'static' with base + 'idle.jpg'.
// 'static' = one picture + breathing (1.2 % vertical stretch from the bottom, 4.2 s) + subtitles only.
// Both pin the fixed stage label "2D illustrated animation · not Live2D" (tag.stage) on the stage. The wording is fixed
// (global rule), so there is no option to change it.

import { Avatar } from './tk-avatar.js';
import { timeline } from './tk-visemes.js';
import { t } from '../ui.js';

let live = 0; // running renderers (the room's debug hook checks that unmount stops them)
export const liveRendererCount = () => live;

const FIRST_FRAME_MS = 3000;
// waitRig: after RIG_PEEK_MS of waiting it looks at how fast the line is moving now — the atlas and the patch sheet share it
// after the first picture (the sheet goes first, the atlas is low priority, so the atlas alone looks slow while the sheet
// comes) — and if what is left of both cannot be in before the hold is up (with RIG_SLACK to spare), it stops waiting: the
// first frame is the resting picture and the rig follows (NET review r1 Minor 2).
const RIG_PEEK_MS = 300;
const RIG_POLL_MS = 50;
const RIG_SLACK = 1.5;

/** Can the atlas still come in within `left` ms? now/from: { atlas, sheet: {got, total} } (avatar.lineLoad, at the start
 *  of the wait). Rate = bytes of both since `from` / waited; time needed ≤ (rest of both) / rate, because the atlas ends last.
 *  Unknown atlas size or nothing moved yet → yes (no rate to judge on: keep the plain hold). */
export function atlasInTime(now, from, waited, left, slack = RIG_SLACK) {
  if (!now?.atlas?.total || waited <= 0) return true;
  let moved = 0;
  let rest = 0;
  for (const [k, n] of Object.entries(now)) {
    if (!n) continue;
    moved += Math.max(0, n.got - (from?.[k]?.got || 0));
    if (n.total > 0) rest += Math.max(0, n.total - n.got);
  }
  if (moved <= 0) return true;
  return rest / (moved / waited) <= left * slack;
}
const FILL = 'position:absolute;inset:0;width:100%;height:100%;display:block;object-fit:cover;'
  + 'object-position:50% var(--avatar-focus-y, 32%);';

function alignmentTimeline(al) {
  const chars = al?.characters;
  const s = al?.character_start_times_seconds;
  const e = al?.character_end_times_seconds;
  if (!Array.isArray(chars) || !Array.isArray(s) || !Array.isArray(e) || !chars.length) return [];
  const starts = s.map((x) => Number(x) * 1000);
  const durs = e.map((x, k) => Math.max(0, (Number(x) - Number(s[k])) * 1000));
  return timeline(chars, starts, durs);
}

/**
 * @param {HTMLElement} stageEl  the renderer fills it (stageEl needs a size and position: relative/absolute)
 * @param {{renderer?: 'frames'|'static', base?: string, imageUrl?: string, alt?: string}} opts
 */
export function createRenderer(stageEl, { renderer = 'frames', base, imageUrl, alt = '' } = {}) {
  const root = document.createElement('div');
  root.className = 'avatar';
  root.style.cssText = 'position:absolute;inset:0;overflow:hidden;border-radius:inherit;';
  const tag = document.createElement('span');
  tag.className = 'tag avatar__tag';
  tag.textContent = t('tag.stage');
  tag.style.cssText = 'position:absolute;z-index:3;left:14px;top:14px;';
  stageEl.append(root);

  let kind = renderer === 'static' || !base ? 'static' : 'frames';
  let av = null; // frames
  let img = null; // static
  let breath = null;
  let running = false;
  let speech = null; // {clock, tl, cursor, amps}
  let disposed = false;

  function mouthNow() {
    const sp = speech;
    if (!sp || !sp.tl.length || sp.clock.paused) return null;
    const ms = Number(sp.clock.currentTime) * 1000;
    let k = sp.cursor;
    if (k >= sp.tl.length || sp.tl[k].t > ms) k = 0;
    while (k < sp.tl.length && sp.tl[k].t + sp.tl[k].d < ms) k += 1;
    sp.cursor = k;
    const x = sp.tl[k];
    if (!x || x.t > ms || !x.v) return null;
    const m = { v: x.v, w: x.w };
    if (x.s) m.s = x.s;
    if (x.mix) m.mix = x.mix;
    return m;
  }

  function ampAt(sec) {
    const a = speech?.amps;
    if (!a) return 0;
    return a.frames[Math.max(0, Math.floor(sec / a.hop))] || 0;
  }

  function mountStatic(url) {
    kind = 'static';
    root.replaceChildren();
    img = document.createElement('img');
    img.className = 'avatar__img';
    img.alt = alt;
    img.decoding = 'async';
    img.style.cssText = `${FILL}transform-origin:50% 100%;`;
    img.src = url || '';
    root.append(img, tag);
    return new Promise((resolve) => {
      if (img.complete && img.naturalWidth) resolve();
      img.onload = () => resolve();
      img.onerror = () => resolve(); // an empty stage still shows the label and subtitles
    });
  }

  function startBreath() {
    if (!img || breath || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    breath = img.animate?.(
      [{ transform: 'scaleY(1)' }, { transform: 'scaleY(1.012)' }, { transform: 'scaleY(1)' }],
      { duration: 4200, iterations: Infinity, easing: 'ease-in-out' },
    ) ?? null;
  }

  async function load(onProgress = () => {}, hooks = {}) {
    if (kind === 'static') {
      hooks.onPlan?.([]);
      await mountStatic(imageUrl);
      onProgress(1);
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.className = 'avatar__canvas';
    canvas.width = canvas.height = 1024;
    canvas.style.cssText = FILL;
    canvas.setAttribute('role', 'img');
    if (alt) canvas.setAttribute('aria-label', alt);
    root.append(canvas, tag);
    av = new Avatar(canvas, base);
    av.mouth = () => mouthNow();
    av.isPlaying = () => !!speech && !speech.clock.paused;
    av.onStep = hooks.onStep || null;
    av.onPlan = hooks.onPlan || null;
    av.onBytes = hooks.onBytes || null;
    try {
      await av.load(onProgress);
    } catch (e) {
      console.warn('avatar frames failed, showing one picture', e);
      av.dispose();
      av = null;
      if (disposed) return;
      hooks.onPlan?.([]);
      await mountStatic(imageUrl || `${base}idle.jpg`);
      onProgress(1);
      return;
    }
    if (disposed) { av.dispose(); av = null; return; }
    if (av.puppet?.view) av.puppet.view.style.cssText += FILL; // the WebGL mesh canvas sits on top of the 2D one
  }

  // the first frame on the canvas (or the static picture in): the loading screen ends here. If no frame comes
  // (a drawing error stops the loop) it ends after FIRST_FRAME_MS anyway, so it never hides the room for good
  let markDrawn;
  const firstDrawn = new Promise((resolve) => { markDrawn = resolve; });
  function watchFirstFrame() {
    const t0 = performance.now();
    const look = () => {
      if (disposed) return markDrawn(false);
      if (!av || av.view) return markDrawn(true);
      if (performance.now() - t0 > FIRST_FRAME_MS) return markDrawn(false);
      requestAnimationFrame(look); // queued after the avatar's own frame callback, so it sees that frame drawn
    };
    requestAnimationFrame(look);
    setTimeout(() => markDrawn(false), FIRST_FRAME_MS + 100); // rAF can stall (hidden tab): give up the same way
  }

  function start() {
    if (running || disposed) return;
    running = true;
    live += 1;
    if (av) av.start();
    else startBreath();
    watchFirstFrame();
  }

  /** Frames on a fast connection fetch the parts atlas together with the first picture (avatar.rigEarly): wait for it
   *  — at most `ms` — so the first frame is already the rig (no still → rig switch on screen). Else returns at once.
   *  If the atlas is coming in too slowly to make it (effectiveType said 4g, the line is narrow) it stops early and tells
   *  the loading screen the first picture now waits for the resting cut only (onPlan(['base'])): a.rigWait = 'late'.
   *  → true when the rig is on. */
  async function waitRig(ms) {
    const a = av;
    if (!a?.rigEarly || !a.torsoReady || a.torsoRig) return !!a?.torsoRig;
    const t0 = performance.now();
    const from = Object.fromEntries(Object.entries(a.lineLoad || {}).map(([k, v]) => [k, { ...v }]));
    let settled = false;
    const ready = a.torsoReady.then(() => { settled = true; }, () => { settled = true; });
    a.rigWait = 'wait';
    for (;;) {
      const waited = performance.now() - t0;
      const left = ms - waited;
      if (settled || disposed || av !== a) break;
      if (left <= 0) { a.rigWait = 'hold'; break; }
      if (waited >= RIG_PEEK_MS && !atlasInTime(a.lineLoad, from, waited, left)) {
        a.rigWait = 'late';
        a.onPlan?.(['base']);
        break;
      }
      let timer;
      await Promise.race([ready, new Promise((r) => { timer = setTimeout(r, Math.min(RIG_POLL_MS, left)); })]);
      clearTimeout(timer);
    }
    if (a.rigWait === 'wait') a.rigWait = a.torsoRig ? 'rig' : 'hold';
    return !!av?.torsoRig;
  }

  function stop() {
    if (!running) return;
    running = false;
    live -= 1;
    av?.stop();
    breath?.cancel();
    breath = null;
  }

  return {
    get kind() { return kind; },
    /** true once the WebGL mesh (head · hair movement) is on (frames only, not with reduced motion). Solumi uses the
     *  layered parts (avatar.torsoRig) instead, so this is false for her. */
    get mesh() { return !!av?.puppet; },
    /** the tk-avatar engine (null for a static picture) — for measuring its motion in a test page, not for driving it. */
    get avatar() { return av; },
    /** the pose on screen now ('hello' · 'thanks' · 'thinking' …, null = base); static pictures have none. */
    get pose() { return av?.pose ?? null; },
    load,
    start,
    stop,
    waitRig,
    /** resolves (true) after the first frame is drawn — false if it timed out or the renderer was disposed. Call after start(). */
    drawn: () => firstDrawn,
    dispose() {
      disposed = true;
      markDrawn(false);
      stop();
      av?.dispose();
      av = null;
      speech = null;
      root.remove();
    },
    setPose(name, opts = {}) {
      if (!av) return false;
      return av.setPose(name ?? null, opts);
    },
    /** Show a pose for `hold` ms, then the resting picture again. Resolves once back (face patches — lip sync,
     *  blinking — are off during whole-picture poses, so speak after this). */
    async gesture(name, hold = 1600) {
      if (!av) return false;
      if (!av.hasPose?.(name) && av.posesReady) {
        // pose pictures load after the first frame: wait a little for them
        await Promise.race([av.posesReady, new Promise((r) => setTimeout(r, 2500))]);
      }
      if (disposed || !av?.hasPose?.(name)) return false;
      av.setPose(name, { hold });
      await new Promise((r) => setTimeout(r, hold + 260));
      return !disposed;
    },
    setExpression(name) {
      av?.setExpression(name || 'idle');
    },
    setSpeech(s) {
      if (!s?.audioEl) {
        speech = null;
        if (av) av.voice = null;
        return;
      }
      speech = { clock: s.audioEl, tl: alignmentTimeline(s.alignment), cursor: 0, amps: s.amps?.frames ? s.amps : null };
      if (av) {
        av.voice = speech.amps
          ? (lead) => (speech?.clock.paused ? { amp: 0, close: false } : { amp: ampAt(Number(speech.clock.currentTime) + lead), close: false })
          : null;
      }
    },
    listen(on) {
      av?.listenToUser?.(!!on);
    },
  };
}
