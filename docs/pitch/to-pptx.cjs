// deck.html → Solive-deck.pptx (16 slides, 1920 × 1080 pt). Usage: node to-pptx.cjs
// Each slide = the slide drawn without its text (one background picture) + every line of text as a text box at the
// same place. The words stay editable and searchable, and the line breaks stay where the PDF has them.
// Needs playwright-core (PLAYWRIGHT_CORE) and pptxgenjs (PPTXGENJS = its package folder); neither is a dependency here.
// Fonts in the deck: Pretendard (install fonts/ttf/*.ttf where the deck is opened), and the macOS fonts
// Hoefler Text · AppleMyungjo (titles), Menlo · Apple SD Gothic Neo (code) — the same fonts Chrome uses for the PDF.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '/Users/pokki/Desktop/SSNS/shorts-channel/node_modules/playwright-core');
const PPTXGENJS = process.env.PPTXGENJS || '/Users/pokki/Desktop/SSNS/archive/reverse-eng/re-minara/deck/node_modules/pptxgenjs';
const pptxgen = require(PPTXGENJS);
const JSZip = require(require.resolve('jszip', { paths: [PPTXGENJS] }));

const OUT = path.join(__dirname, 'Solive-deck.pptx');
const BG_DIR = process.env.BG_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'solive-pptx-'));
// 1 px = 1 pt: the slide is 1920 × 1080 pt (26.667 × 15 in, Keynote's wide size). With 0.5 pt per px, sizes such as
// 12.5 pt came out of Keynote rounded down to 12 pt; whole-point sizes come through the same everywhere.
const PX = 1 / 72;
const PT = 1;
const W_IN = 1920 * PX;
const H_IN = 1080 * PX;

// Runs in the page: every visible line of text with its box and its runs (one style each).
function extractSlides() {
  const famOf = (cs) => {
    const first = cs.fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, '').toLowerCase();
    if (first.includes('cormorant') || first === 'hoefler text') return 'serif';
    if (first === 'ui-monospace' || first === 'menlo' || first === 'sf mono') return 'mono';
    return 'sans';
  };
  const alignOf = (a) => (a === 'center' || a === '-webkit-center' ? 'center' : a === 'right' || a === 'end' || a === '-webkit-right' ? 'right' : 'left');
  const isInline = (el) => ['inline', 'contents'].includes(getComputedStyle(el).display);
  return [...document.querySelectorAll('section.slide')].map((slide) => {
    const sr = slide.getBoundingClientRect();
    const blocks = new Map();
    const tw = document.createTreeWalker(slide, NodeFilter.SHOW_TEXT);
    for (let n; (n = tw.nextNode()); ) {
      const p = n.parentElement;
      if (!p || p.closest('svg')) continue;
      const cs = getComputedStyle(p);
      if (cs.visibility !== 'visible') continue;
      let blk = p;
      while (blk !== slide && isInline(blk)) blk = blk.parentElement;
      const a = p.closest('a');
      const style = { fam: famOf(cs), w: +cs.fontWeight, it: cs.fontStyle === 'italic', size: parseFloat(cs.fontSize), color: cs.color, ls: cs.letterSpacing === 'normal' ? 0 : parseFloat(cs.letterSpacing), href: a ? a.href : '' };
      const key = JSON.stringify(style);
      for (let i = 0; i < n.data.length; ) {
        const cp = n.data.codePointAt(i);
        const len = cp > 0xffff ? 2 : 1;
        const ch = n.data.slice(i, i + len);
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + len);
        i += len;
        const rs = [...r.getClientRects()].filter((b) => b.width > 0 && b.height > 0);
        if (!rs.length) continue; // collapsed white space
        const b = rs[0];
        const sp = /\s/.test(ch);
        if (!blocks.has(blk)) blocks.set(blk, []);
        blocks.get(blk).push({ ch: sp ? ' ' : ch, sp, l: b.left - sr.left, r: b.right - sr.left, t: b.top - sr.top, b: b.bottom - sr.top, key, style });
      }
    }
    const lines = [];
    const emit = (cs, cur) => {
      let s = 0;
      let e = cs.length - 1;
      while (s <= e && cs[s].sp) s++;
      while (e >= s && cs[e].sp) e--;
      if (s > e) return;
      const body = cs.slice(s, e + 1);
      const ink = body.filter((c) => !c.sp);
      const runs = [];
      for (const c of body) {
        const last = runs[runs.length - 1];
        if (last && last.key === c.key) last.text += c.ch;
        else runs.push({ key: c.key, text: c.ch, style: c.style });
      }
      lines.push({
        x0: Math.min(...ink.map((c) => c.l)), x1: Math.max(...ink.map((c) => c.r)),
        t: Math.min(...ink.map((c) => c.t)), b: Math.max(...ink.map((c) => c.b)),
        align: cur.align, tag: cur.tag, href: ink[0].style.href, runs: runs.map(({ text, style }) => ({ text, style })),
      });
    };
    // One box per piece of a line: a new piece where the text jumps (margin between inline elements, which a
    // text box cannot keep) and where a link starts or ends (the link goes on the whole box, so it keeps its look).
    const finish = (cur) => {
      let piece = [];
      let prev = null;
      for (const c of cur.chars) {
        if (prev && (c.style.href !== prev.style.href || (!c.sp && c.l - prev.r > Math.max(3, 0.25 * c.style.size)))) {
          emit(piece, cur);
          piece = [];
        }
        piece.push(c);
        prev = c;
      }
      emit(piece, cur);
    };
    for (const [blk, chars] of blocks) {
      const bcs = getComputedStyle(blk);
      const align = alignOf(bcs.textAlign);
      const first = lines.length;
      let cur = null;
      for (const c of chars) {
        if (cur) {
          const ov = Math.min(c.b, cur.b) - Math.max(c.t, cur.t);
          const minH = Math.min(c.b - c.t, cur.b - cur.t);
          const back = c.l < cur.lastL - 1;
          if (ov < 0.5 * minH || (back && ov < 0.9 * minH)) { finish(cur); cur = null; }
        }
        if (!cur) cur = { chars: [], t: c.t, b: c.b, lastL: c.l, align, tag: blk.tagName.toLowerCase() };
        cur.chars.push(c);
        if (!c.sp) { cur.t = Math.min(cur.t, c.t); cur.b = Math.max(cur.b, c.b); }
        cur.lastL = c.l;
      }
      if (cur) finish(cur);
      // Chrome's PDF printer draws the text of a table cell that asks for vertical-align: baseline at the top of the
      // cell (rows keep their height): slide 14's results table sits 6–8 px higher in the PDF than on screen.
      if (blk.tagName === 'TD' && bcs.verticalAlign === 'baseline' && lines.length > first && bcs.lineHeight !== 'normal') {
        const top = blk.getBoundingClientRect().top - sr.top + parseFloat(bcs.borderTopWidth) + parseFloat(bcs.paddingTop);
        const l0 = lines[first];
        const dy = top + (parseFloat(bcs.lineHeight) - (l0.b - l0.t)) / 2 - l0.t;
        for (const ln of lines.slice(first)) { ln.t += dy; ln.b += dy; }
      }
    }
    // SVG: one <text> = one line (no wrapping in SVG).
    for (const te of slide.querySelectorAll('svg text')) {
      const text = te.textContent.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const cs = getComputedStyle(te);
      const b = te.getBoundingClientRect();
      if (!b.width) continue;
      const m = te.getScreenCTM();
      const k = m ? Math.hypot(m.a, m.b) : 1;
      const a = te.closest('a');
      const anchor = cs.textAnchor;
      const href = a ? a.getAttribute('href') || a.getAttribute('xlink:href') || '' : '';
      lines.push({
        x0: b.left - sr.left, x1: b.right - sr.left, t: b.top - sr.top, b: b.bottom - sr.top,
        align: anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left', tag: 'svg', href,
        runs: [{ text, style: { fam: famOf(cs), w: +cs.fontWeight, it: cs.fontStyle === 'italic', size: parseFloat(cs.fontSize) * k, color: cs.fill, ls: 0, href } }],
      });
    }
    lines.sort((p, q) => p.t - q.t || p.x0 - q.x0);
    const h1 = slide.querySelector('h1, .brand');
    return { title: h1 ? h1.textContent.replace(/\s+/g, ' ').trim() : '', lines };
  });
}

// Where the baseline goes. Chrome's text box for a run starts A_CHROME em above the baseline (title font Hoefler Text,
// body Pretendard, code Menlo). Keynote centres a line in its box by the largest ascent and descent of the line's runs
// (font size × the em values in KEYNOTE, measured from a calibration slide), so a Hoefler Text line set at Chrome's
// box came out 0.11 em low. Each box is moved so that Keynote's baseline lands on Chrome's.
const A_CHROME = { serif: 0.73, sans: 0.95, mono: 0.93 };
const KEYNOTE = {
  'Hoefler Text': [0.94, 0.26], AppleMyungjo: [0.88, 0.31], Baskerville: [0.91, 0.24], Menlo: [0.94, 0.23], 'Apple SD Gothic Neo': [0.86, 0.34],
  Pretendard: [0.95, 0.24], 'Pretendard Medium': [0.95, 0.24], 'Pretendard SemiBold': [0.95, 0.24],
};
function boxTop(ln, runs) {
  const baseline = ln.t + Math.max(...ln.runs.map((r) => A_CHROME[r.style.fam] * r.style.size));
  let asc = 0, desc = 0;
  for (const r of runs) {
    const [a, d] = KEYNOTE[r.options.fontFace];
    asc = Math.max(asc, a * r.options.fontSize / PT);
    desc = Math.max(desc, d * r.options.fontSize / PT);
  }
  return baseline - (asc - desc) / 2 - (ln.b - ln.t) / 2;
}

const HIDE_TEXT = `
  *, *::before, *::after { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; text-decoration-color: transparent !important; }
  svg text { fill: transparent !important; stroke: none !important; }`;

// Pretendard ships as separate families per weight (name ID 1). In the title and code fonts, Hangul falls back the
// way Chrome's does (AppleMyungjo, Apple SD Gothic Neo) and spaces keep the Latin font, as in Chrome.
// The deck asks for lining figures, which Hoefler Text only has behind an OpenType switch that slides cannot
// store, so title digits use Baskerville, whose default figures are lining and closest in shape. Its figures are
// a little smaller (0.67 em high against Hoefler Text's 0.72 em) and narrower (0.5 em advance against 0.57 em, both
// tabular), so they are set 1.07 × larger with 0.035 em more space each: same height and advance as in the PDF.
const DIGIT_SCALE = 1.07;
const DIGIT_TRACK = 0.57 - 0.5 * DIGIT_SCALE;
const HANGUL = /[ᄀ-ᇿ㄰-㆏ꥠ-꥿가-힯ힰ-퟿]/;
function segments(style, text) {
  if (style.fam === 'sans') {
    const face = style.w >= 700 ? 'Pretendard' : style.w >= 600 ? 'Pretendard SemiBold' : style.w >= 500 ? 'Pretendard Medium' : 'Pretendard';
    return [{ text, face, bold: style.w >= 700, scale: 1, track: 0 }];
  }
  const latin = style.fam === 'serif' ? 'Hoefler Text' : 'Menlo';
  const ea = style.fam === 'serif' ? 'AppleMyungjo' : 'Apple SD Gothic Neo';
  const out = [];
  for (const ch of text) {
    const digit = style.fam === 'serif' && /[0-9]/.test(ch);
    const face = HANGUL.test(ch) ? ea : digit ? 'Baskerville' : latin;
    const last = out[out.length - 1];
    if (last && last.face === face) last.text += ch;
    else out.push({ text: ch, face, bold: false, scale: digit ? DIGIT_SCALE : 1, track: digit ? DIGIT_TRACK : 0 });
  }
  return out;
}

function color(css) {
  const m = css.match(/rgba?\(([^)]+)\)/);
  if (!m) return { hex: 'F5F3FF', transparency: 0 };
  const [r, g, b, a = 1] = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  const hex = [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
  return { hex, transparency: Math.round((1 - a) * 100) };
}

function speakerNotes() {
  const md = fs.readFileSync(path.join(__dirname, 'speaker-notes.md'), 'utf8');
  const notes = {};
  for (const m of md.matchAll(/^\*\*(\d+)\. [^*]+\*\*\n([\s\S]*?)(?=\n\*\*\d+\. |\n## |$)/gm)) notes[+m[1]] = m[2].trim();
  return notes;
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 });
  await page.goto('file://' + path.join(__dirname, 'deck.html'), { waitUntil: 'load' });
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));
  await page.evaluate(async () => { await document.fonts.ready; });
  const slides = await page.evaluate(extractSlides);
  if (process.env.DUMP) fs.writeFileSync(process.env.DUMP, JSON.stringify(slides, null, 1));
  await page.addStyleTag({ content: HIDE_TEXT });
  const els = await page.$$('section.slide');
  for (const [i, el] of els.entries()) await el.screenshot({ path: path.join(BG_DIR, `bg-${String(i + 1).padStart(2, '0')}.jpg`), type: 'jpeg', quality: 90 });
  await browser.close();

  const pres = new pptxgen();
  pres.defineLayout({ name: 'SOLIVE_1920', width: W_IN, height: H_IN });
  pres.layout = 'SOLIVE_1920';
  pres.title = 'Solive 프로젝트 소개서';
  pres.author = 'Solive';
  pres.theme = { headFontFace: 'Hoefler Text', bodyFontFace: 'Pretendard' };
  const notes = speakerNotes();
  let boxes = 0;
  for (const [i, s] of slides.entries()) {
    const slide = pres.addSlide();
    slide.background = { color: '10101C' };
    slide.addImage({ path: path.join(BG_DIR, `bg-${String(i + 1).padStart(2, '0')}.jpg`), x: 0, y: 0, w: W_IN, h: H_IN, altText: `${i + 1}장 배경(그림 · 도형)`, objectName: `Background ${i + 1}` });
    for (const [j, ln] of s.lines.entries()) {
      const runs = [];
      for (const r of ln.runs) {
        const c = color(r.style.color);
        for (const seg of segments(r.style, r.text)) {
          const o = { fontFace: seg.face, fontSize: +(r.style.size * seg.scale * PT).toFixed(2), color: c.hex, bold: seg.bold, italic: r.style.it };
          if (c.transparency) o.transparency = c.transparency;
          const ls = r.style.ls + seg.track * r.style.size;
          if (Math.abs(ls) >= 0.2) o.charSpacing = +(ls * PT).toFixed(2);
          runs.push({ text: seg.text, options: o });
        }
      }
      const width = ln.x1 - ln.x0;
      const w = width * 1.06 + 8;
      const x = ln.align === 'center' ? (ln.x0 + ln.x1) / 2 - w / 2 : ln.align === 'right' ? ln.x1 - w : ln.x0;
      slide.addText(runs, {
        x: +(x * PX).toFixed(4), y: +(boxTop(ln, runs) * PX).toFixed(4), w: +(w * PX).toFixed(4), h: +((ln.b - ln.t) * PX).toFixed(4),
        margin: 0, align: ln.align, valign: 'middle', wrap: false, fit: 'none', isTextBox: true,
        paraSpaceBefore: 0, paraSpaceAfter: 0, objectName: `Text ${j + 1}`,
      });
      // A link on the words (or on their box) makes Keynote underline them and paint them the link colour, so the
      // link sits on a clear shape over the words instead: same look as the PDF, clickable in the slide show.
      if (ln.href) {
        slide.addShape(pres.shapes.RECTANGLE, {
          x: +(ln.x0 * PX).toFixed(4), y: +(ln.t * PX).toFixed(4), w: +((ln.x1 - ln.x0) * PX).toFixed(4), h: +((ln.b - ln.t) * PX).toFixed(4),
          fill: { color: '10101C', transparency: 100 }, line: { type: 'none' }, hyperlink: { url: ln.href, tooltip: ln.href }, objectName: `Link ${j + 1}`,
        });
      }
      boxes++;
    }
    if (notes[i + 1]) slide.addNotes(notes[i + 1]);
  }

  // Theme: title/body fonts for Hangul too, and link colours that match the deck in older PowerPoint.
  const buf = await pres.write({ outputType: 'nodebuffer' });
  const zip = await JSZip.loadAsync(buf);
  let theme = await zip.file('ppt/theme/theme1.xml').async('string');
  theme = theme
    .replace(/(<a:majorFont>\s*<a:latin typeface="[^"]*"[^>]*\/>\s*)<a:ea typeface="[^"]*"/, '$1<a:ea typeface="AppleMyungjo"')
    .replace(/(<a:minorFont>\s*<a:latin typeface="[^"]*"[^>]*\/>\s*)<a:ea typeface="[^"]*"/, '$1<a:ea typeface="Pretendard"')
    .replace(/<a:hlink>[\s\S]*?<\/a:hlink>/, '<a:hlink><a:srgbClr val="A78BFA"/></a:hlink>')
    .replace(/<a:folHlink>[\s\S]*?<\/a:folHlink>/, '<a:folHlink><a:srgbClr val="A78BFA"/></a:folHlink>');
  zip.file('ppt/theme/theme1.xml', theme);
  // Files only: folder entries in the ZIP make some cloud viewers refuse the deck.
  const clean = new JSZip();
  for (const [name, f] of Object.entries(zip.files)) if (!f.dir) clean.file(name, await f.async('nodebuffer'), { createFolders: false });
  fs.writeFileSync(OUT, await clean.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  console.log(`${slides.length} slides, ${boxes} text boxes, notes on ${Object.keys(notes).length} slides → ${OUT} (${(fs.statSync(OUT).size / 1e6).toFixed(1)} MB)`);
  console.log('backgrounds:', BG_DIR);
})().catch((e) => { console.error(e); process.exit(1); });
