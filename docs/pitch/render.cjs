// HTML → PDF (1920×1080 px per slide). Usage: node render.cjs
// PLAYWRIGHT_CORE = path to a playwright-core folder (not a dependency of this project).
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '/Users/pokki/Desktop/SSNS/shorts-channel/node_modules/playwright-core');
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.goto('file://' + path.join(__dirname, 'deck.html'), { waitUntil: 'load' });
  await page.evaluate(() => Promise.all([...document.images].map(i => i.decode().catch(() => {}))));
  // Body text is Pretendard from fonts/ (OFL): Chrome embeds it in the PDF, so the Korean text stays searchable.
  const fonts = await page.evaluate(async () => { await document.fonts.ready; return [...document.fonts].filter(f => f.status !== 'loaded' && f.status !== 'unloaded').map(f => f.family + ' ' + f.weight + ' ' + f.status); });
  if (fonts.length) console.log('fonts not loaded:', fonts);
  const bad = await page.evaluate(() => [...document.images].filter(i => !i.naturalWidth).map(i => i.getAttribute('src')));
  const over = await page.evaluate(() => [...document.querySelectorAll('.slide')].map((s, i) => {
    const r = s.getBoundingClientRect(); let worst = 0, who = '';
    for (const el of s.querySelectorAll('*:not(.foot):not(.foot *)')) {
      if (el.closest('svg') && el.tagName !== 'svg') continue;
      const b = el.getBoundingClientRect(); if (!b.width) continue;
      const cs = getComputedStyle(el); if (cs.position === 'absolute') continue;
      const d = Math.max(b.bottom - (r.bottom - 84), b.right - (r.right - 100));
      if (d > worst) { worst = d; who = el.tagName + '.' + el.className; }
    }
    return worst > 0 ? `slide ${i + 1}: ${Math.round(worst)}px past safe area (${who})` : null;
  }).filter(Boolean));
  if (bad.length) console.log('broken images:', bad);
  console.log(over.length ? over.join('\n') : 'no overflow');
  await page.pdf({ path: path.join(__dirname, 'Solive-소개서.pdf'), width: '1920px', height: '1080px', printBackground: true, margin: { top: '0px', right: '0px', bottom: '0px', left: '0px' } });
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
