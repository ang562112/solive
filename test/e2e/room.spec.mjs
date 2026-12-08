// Task 9 e2e — the character room (#/room/solumi) in headless Chrome with a fake microphone.
//
//   npm run build && node --test test/e2e/room.spec.mjs
//       BASE unset → starts the stand-in API (test/e2e/helpers/stub-server.mjs) on port 4401 (STUB_PORT to change)
//       and stops it at the end.
//   BASE=http://127.0.0.1:4401 node --test test/e2e/room.spec.mjs
//       real server (wrangler dev, Task 4·5; Task I9 runs it on 4401). Stub-only knobs (the 'submitted' first answer,
//       the request log) are skipped; everything the page shows is checked the same way, and the browser's own record
//       of /api/chat · /api/stt · /api/tts answers (status, time to answer, x-tts-model) is checked on both.
//       E2E_STORAGE_OUT=<file> saves the browser state after the purchase (demo wallet + sl_sess cookie) for
//       test/e2e/collection.spec.mjs (E2E_STORAGE_STATE). E2E_SCRATCH=<dir> keeps extra evidence shots (375 mic notice).
//       On the real server the new demo wallet's test USDC may reach the balance check a moment late: the page then
//       asks to press confirm again, and the test does.
//
// What it checks (Task 9 Step 4):
//   A  1440×900, Japanese browser: greeting + hello pose, stage label, frames renderer
//      → mic (fake device plays a Japanese wav) → /api/stt → Japanese answer + voice pack card, /api/tts asked in ja
//      → "購入を確認" → confirm card (10.00 · 7.00/2.50/0.50 · DEVNET · limit tag · cancel) → screenshot room-desktop.png
//      → wallet picker → demo wallet → login signature → not enough tUSDC → test USDC → transaction sheet → approve
//      → "チェーンで確認中…" (stub answers `submitted` first, so the page has to poll GET /api/orders/:id)
//      → a chat message while checking still works → paid + devnet Explorer link + "コレクションで見る" + thanks pose
//   B  switching the language while the mic is recording unmounts the room: that recording's tracks end and it is not
//      sent, one renderer left, conversation kept, no second greeting (no hello pose, no greeting voice)
//   C  microphone permission denied → red notice, typing still works
//   D  375×812, Korean: a message → card; no sideways scroll; stage above the conversation → room-mobile.png
//   E  a 'static' character (one picture): breathing 1.2 % from the bottom over 4.2 s, stage label, subtitles
//   L  the daily limit counts today's paid AND open orders (the Worker's rule; the stub matches it — review r2 m6)
//   M  back from another page (not a language switch): hello pose and the greeting again (review r2 m1)
//   C+ 375×812, microphone denied: the red notice fits inside the short stage (review r2 m7)
//   R3 (stub only) a one-sentence reply ("좋아요. [[mood:happy]]") is voiced — the last sentence used to be dropped —
//      and the face turns happy ~150 ms before that sentence is heard (Task M requests 1 · 2); A also checks the
//      answer's last sentence went to /api/tts and (stub) the recording's ?hint= (R38). R3 also checks the reply's
//      subtitle comes with its sound — after `playing`, the audio already into its first sound, never at play() (R52)
//   F  (stub only) a payment still "checking on chain" survives a language switch (polling paused → resumed once, paid
//      in the new language) and a reload (buying again finds the order already sent: only looked up, never signed again);
//      a payment card cut from the log comes back as the same payment, never a second one (review r2 m5)
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStub } from './helpers/stub-server.mjs';
import { splitSentences } from '../../src/web/room/speech.js';
import { APOLOGY } from '../../src/worker/chat.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PW = process.env.PLAYWRIGHT_CORE || '/Users/pokki/Desktop/SSNS/shorts-channel/node_modules/playwright-core/index.mjs';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = process.env.SHOTS_DIR || join(ROOT, 'docs', 'screens');
const WAV = fileURLToPath(new URL('./fixtures/ja-voicepack.wav', import.meta.url));
const EXPLORER_DEVNET = /^https:\/\/explorer\.solana\.com\/tx\/[1-9A-HJ-NP-Za-km-z]{32,100}\?cluster=devnet$/;
const VOICE = 'solumi_winter_voice';
const WALLPAPER = 'solumi_wallpaper';
const COLLECTION = 'solumi_collection';
const GPU = ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'];

let stub = null;
let BASE = '';
let isStub = false;
let chromium = null;
let browser = null; // fake mic, permission granted
const pageErrors = [];
const results = {}; // printed at the end (report evidence)
const net = []; // the browser's record of /api/chat · /api/stt · /api/tts answers, stub and real alike
const TTS_MODELS = ['eleven_v4_turbo', 'eleven_v4', 'eleven_v3', 'eleven_flash_v2_5']; // what voice.js may answer with

// every getUserMedia stream, so the test can see the tracks end on unmount (R18)
const TRACK_STREAMS = () => {
  window.__streams = [];
  const md = navigator.mediaDevices;
  if (md?.getUserMedia) {
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => {
      const s = await orig(c);
      window.__streams.push(s);
      return s;
    };
  }
};

before(async () => {
  if (process.env.BASE) {
    BASE = process.env.BASE.replace(/\/+$/, '');
  } else {
    stub = await startStub({ port: Number(process.env.STUB_PORT || 4401) });
    BASE = stub.url;
  }
  isStub = await fetch(`${BASE}/__stub/log`).then((r) => r.ok, () => false);
  ({ chromium } = await import(PW));
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: [...GPU, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}%noloop`],
  });
  if (!existsSync(SHOTS)) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close().catch(() => {});
  await stub?.close();
  console.log(`# room e2e results ${JSON.stringify(results)}`);
});

async function stubLog() {
  return isStub ? fetch(`${BASE}/__stub/log`).then((r) => r.json()) : [];
}

async function stubMode(body) {
  if (!isStub) return null;
  return fetch(`${BASE}/__stub/mode`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
}

function watchNet(page, who) {
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (!/^\/api\/(chat|tts|stt)$/.test(u.pathname)) return;
    const t = r.request().timing();
    let text = null; // what was voiced (/api/tts), so a check can tell the answer's voice from the greeting's
    if (u.pathname === '/api/tts') try { text = String(JSON.parse(r.request().postData() || '{}').text || ''); } catch { /* not JSON */ }
    net.push({ who, path: u.pathname, status: r.status(), ms: Math.round(t.responseStart), model: r.headers()['x-tts-model'] || null, text, at: Date.now() });
  });
}
const netOf = (who, path, since = 0) => net.filter((e) => e.who === who && e.path === path && e.at >= since);

/** Every text the subtitle bubble shows from now on (window.__subs). */
async function recordSubtitles(page) {
  await page.evaluate(() => {
    window.__subs = [];
    const el = document.querySelector('.room__subtitle');
    const note = () => { const t = el.textContent.trim(); if (t && window.__subs.at(-1) !== t) window.__subs.push(t); };
    new MutationObserver(note).observe(el, { childList: true, characterData: true, subtree: true });
  });
}

function watchErrors(page, label) {
  page.on('pageerror', (e) => pageErrors.push(`${label}: ${e.message}`));
  page.on('console', (m) => {
    // 401 (signed out) and 409 (not enough tUSDC → the faucet step) are scenario steps, logged as failed resources
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) pageErrors.push(`${label}: ${m.text()}`);
  });
}

async function newPage(b, { width = 1440, height = 900, locale = 'ja-JP', scale = 1 } = {}) {
  const ctx = await b.newContext({ viewport: { width, height }, deviceScaleFactor: scale, locale });
  await ctx.addInitScript(TRACK_STREAMS);
  const page = await ctx.newPage();
  const who = `${width}px ${locale}`;
  watchErrors(page, who);
  watchNet(page, who);
  return { ctx, page, who };
}

async function openRoom(page) {
  await page.goto(`${BASE}/#/room/solumi?debug=1`);
  await page.waitForSelector('.room[data-renderer]', { timeout: 30000 });
}

const botTexts = (page) => page.$$eval('.room__log .msg--bot:not(.msg--greet) .msg__bubble', (els) => els.map((e) => e.textContent));

/** Before a screenshot: no toast on top, pictures decoded, the card scrolled into view. */
async function settleForShot(page) {
  await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 8000 }).catch(() => {});
  // a lazy picture that is out of view never loads, so its decode() would wait for ever: give up after 3 s
  await page.evaluate(() => Promise.race([
    Promise.all([...document.images].map((i) => (i.decode ? i.decode().catch(() => {}) : null))),
    new Promise((r) => setTimeout(r, 3000)),
  ]));
  await page.waitForTimeout(300);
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

let desk = null; // { ctx, page } — scenario A, reused by B

test('A · desktop ja: greeting, voice question by mic, Japanese answer + card, demo-wallet purchase to paid', async () => {
  desk = await newPage(browser);
  const { page, who } = desk;
  await openRoom(page);
  await recordSubtitles(page);

  // stage: frames renderer, fixed label, the hello pose with the greeting (no model call)
  assert.equal(await page.getAttribute('.room', 'data-renderer'), 'frames');
  results.mesh = await page.getAttribute('.room', 'data-mesh');
  assert.equal(await page.textContent('.avatar__tag'), '2Dイラストアニメーション · Live2Dではありません');
  await page.waitForFunction(() => window.__roomDebug?.renderer?.pose === 'hello', null, { timeout: 8000, polling: 40 });
  assert.match(await page.textContent('.msg--greet .msg__bubble'), /いらっしゃい/);
  await page.waitForFunction(() => window.__roomDebug?.renderer?.pose == null, null, { timeout: 6000, polling: 60 });
  if (isStub) assert.ok(!(await stubLog()).some((e) => e.path === '/api/chat'), 'the greeting does not call the model');

  // the product chips: more than fit → the hidden end fades, a mouse wheel scrolls the row sideways
  const chips = await page.$eval('.room__chips', (e) => ({ over: e.scrollWidth - e.clientWidth, cls: e.className, box: e.getBoundingClientRect().toJSON() }));
  results.chipsOverflow = chips.over;
  if (chips.over > 1) {
    assert.match(chips.cls, /is-more-end/, 'faded end while chips are hidden');
    await page.mouse.move(chips.box.x + chips.box.width / 2, chips.box.y + chips.box.height / 2);
    await page.mouse.wheel(0, 240);
    await page.waitForFunction(() => document.querySelector('.room__chips').scrollLeft > 0, null, { timeout: 3000 });
    results.chipsWheel = await page.$eval('.room__chips', (e) => Math.round(e.scrollLeft));
    await page.$eval('.room__chips', (e) => e.scrollTo({ left: 0 }));
  }

  // mic: the fake device plays "冬のボイスパックについて教えて" → silence stops the recording → /api/stt
  await page.click('.room__mic');
  await page.waitForSelector('.room[data-mic="recording"]', { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('.room')?.dataset.mic === 'idle', null, { timeout: 30000, polling: 100 });
  await page.waitForSelector('.room__log .msg--user', { timeout: 10000 });
  const heard = (await page.textContent('.room__log .msg--user .msg__bubble')).trim();
  if (isStub) assert.equal(heard, '冬のボイスパックについて教えて。');
  else assert.match(heard, /冬|ボイス|パック/, `the real transcript is about the voice pack (${heard})`); // Scribe may add 。 or write it differently
  results.heard = heard;
  // on failure, say what she did answer (a missing card and a broken reply look the same from the outside)
  const card = await page.waitForSelector(`.room__log .msg--card [data-product="${VOICE}"]`, { timeout: 30000 })
    .catch(async (e) => assert.fail(`no voice pack card (${e.message.split('\n')[0]}); answers: ${JSON.stringify(await botTexts(page).catch(() => []))}`));
  const answer = (await botTexts(page)).at(-1);
  assert.match(answer, /[぀-ヿ]/, 'the answer is Japanese');
  assert.doesNotMatch(answer, /\[\[/, 'no markers in the bubble');
  results.answer = answer;
  // stub and real: the recording went to /api/stt and the answer was voiced sentence by sentence (/api/tts → subtitles)
  const sttA = netOf(who, '/api/stt');
  assert.equal(sttA.length, 1, 'one recording sent');
  assert.equal(sttA[0].status, 200);
  const chatA = netOf(who, '/api/chat');
  assert.equal(chatA.at(-1)?.status, 200);
  // only voice asked for after the transcript came back is the answer's (review I9 r1 m-a: without this, a greeting
  // voiced earlier passed the check and its time was reported as the answer's)
  const sinceStt = sttA[0].at;
  const flat = (x) => String(x).replace(/\s+/g, '');
  const answerVoice = () => netOf(who, '/api/tts', sinceStt).filter((e) => e.text && flat(answer).includes(flat(e.text)));
  const voicedA = await until(() => (answerVoice().length ? answerVoice() : null), 30000);
  assert.ok(voicedA?.length >= 1, `the answer was voiced (the mic click counts as the user gesture); voiced: ${JSON.stringify(netOf(who, '/api/tts').map((e) => e.text))}`);
  assert.ok(voicedA.every((e) => e.status === 200), `tts answers ${voicedA.map((e) => e.status)}`);
  if (!isStub) assert.ok(voicedA.every((e) => TTS_MODELS.includes(e.model)), `ElevenLabs model ${voicedA.map((e) => e.model)}`);
  const greetingA = (await page.textContent('.msg--greet .msg__bubble')).trim();
  results.greetingVoicedA = netOf(who, '/api/tts').filter((e) => e.text && flat(greetingA).includes(flat(e.text))).length;
  results.ttsTextsA = netOf(who, '/api/tts').map((e) => ({ text: e.text, afterStt: e.at >= sinceStt }));
  const sentences = splitSentences(answer);
  await page.waitForFunction((list) => window.__subs.some((t) => list.includes(t)), sentences, { timeout: 30000, polling: 100 });
  // the answer's LAST sentence is voiced too (R3, Task M request 2: it used to be dropped when the stream ended)
  const lastSentence = sentences.at(-1);
  const lastVoiced = await until(() => netOf(who, '/api/tts', sinceStt).find((e) => e.text && flat(e.text) === flat(lastSentence)), 30000);
  assert.ok(lastVoiced, `the last sentence "${lastSentence}" went to /api/tts; voiced: ${JSON.stringify(netOf(who, '/api/tts', sinceStt).map((e) => e.text))}`);
  results.lastSentenceVoiced = lastSentence;
  results.voice = { stt: { ms: sttA[0].ms }, chatFirstByteMs: chatA.at(-1).ms, tts: voicedA.map((e) => ({ ms: e.ms, model: e.model })), subtitles: (await page.evaluate(() => window.__subs)).length };
  if (isStub) {
    const log = await stubLog();
    const stt = log.find((e) => e.path === '/api/stt');
    assert.ok(stt, 'the recording was sent to /api/stt');
    assert.match(stt.type, /^audio\/(webm|mp4)/);
    results.stt = { type: stt.type, bytes: stt.bytes, meanDb: stt.meanDb };
    assert.ok(stt.meanDb === null || stt.meanDb > -60, `the recording carries the fake mic's voice (mean ${stt.meanDb} dB)`);
    assert.equal(stt.hint, 'ja', 'the recording goes with ?hint= = the talk language (no line yet → the page language, R38)');
    const chat = log.find((e) => e.path === '/api/chat');
    assert.equal(chat.lang, 'ja');
    const tts = await until(async () => {
      const list = (await stubLog()).filter((e) => e.path === '/api/tts');
      return list.length ? list : null;
    }, 10000);
    assert.ok(tts?.length >= 1, 'the answer was voiced (the mic click counts as the user gesture)');
    assert.ok(tts.every((e) => e.lang === 'ja'), 'tts asked in Japanese');
    results.ttsCalls = tts.length;
  }

  // card → review: confirm card inside the chat
  assert.equal((await card.$eval('.pcard__buy', (b) => b.textContent)).trim(), '購入を確認');
  await card.$eval('.pcard__buy', (b) => b.click());
  const co = await page.waitForSelector(`.room__log .checkout[data-product="${VOICE}"]`);
  assert.equal((await co.$eval('.checkout__price', (e) => e.textContent)).trim(), '10.00');
  assert.deepEqual(await co.$$eval('.checkout__amount', (els) => els.map((e) => e.textContent.trim())), ['7.00 tUSDC', '2.50 tUSDC', '0.50 tUSDC']);
  assert.match(await co.$eval('.checkout__net', (e) => e.textContent), /DEVNET/);
  assert.ok(await co.$('.checkout__limit-tag'), 'limit tag');
  assert.ok(await co.$$eval('.checkout__actions .btn--ghost', (els) => els.length >= 1), 'cancel button');
  assert.doesNotMatch(await co.textContent(), /null|undefined|NaN/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), 0, 'the room fits the screen (no page scroll)');
  await co.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await settleForShot(page);
  await page.screenshot({ path: join(SHOTS, 'room-desktop.png') });

  // pay: no wallet → picker → demo → login message → not enough tUSDC → test USDC → transaction → checking → paid
  await stubMode({ submit: 'submitted', pollsBeforePaid: 2 });
  await page.click('.checkout__go');
  await page.waitForSelector('dialog.sheet--wallets[open]');
  await page.locator('dialog.sheet--wallets .wallet-option').last().click(); // demo wallet is always last
  await page.waitForSelector('dialog.sheet--sign[open] .sign__message');
  await page.click('dialog.sheet--sign .btn--primary');
  results.wallet = await page.evaluate(() => JSON.parse(localStorage.getItem('solive.demoWallet') || 'null')?.address ?? null); // public address only
  // a new wallet has no test USDC: "Get test USDC"; on devnet the balance check may still lag behind the mint, and then the
  // card asks to press confirm again (faucet_wait) — the test does what a person would
  const NEXT = 'dialog.sheet--sign[open] .sign__list, .checkout--funds:not(.is-busy) .checkout__faucet:not([disabled]), '
    + '.checkout--funds:not(.is-busy) .checkout__go:not([disabled]), .checkout--error, .checkout--failed';
  results.confirmAgain = 0;
  for (let step = 0; ; step += 1) {
    assert.ok(step < 8, 'the transaction sheet came up');
    const next = await page.waitForSelector(NEXT, { timeout: 60000 });
    const kind = await next.evaluate((e) => (e.matches('.sign__list') ? 'sign' : e.matches('.checkout__faucet') ? 'faucet' : e.matches('.checkout__go') ? 'again' : 'bad'));
    if (kind === 'sign') break;
    if (kind === 'bad') assert.fail(`the confirm card stopped: ${(await next.textContent()).trim()}`);
    if (kind === 'faucet') results.faucetStep = true;
    else results.confirmAgain += 1;
    await next.click();
    await page.waitForFunction(() => !!document.querySelector('dialog.sheet--sign[open], .checkout.is-busy'), null, { timeout: 10000 }).catch(() => {});
  }
  results.faucetExplorer = await page.$eval('.checkout .checkout__link:not(.checkout__explorer)', (a) => a.href).catch(() => null);
  if (results.faucetStep) assert.match(results.faucetExplorer || '', EXPLORER_DEVNET, 'the test USDC transfer has a devnet Explorer link');
  const sheetText = await page.textContent('dialog.sheet--sign[open]');
  assert.match(sheetText, /10\.00/);
  await page.click('dialog.sheet--sign[open] .btn--primary');
  await page.waitForSelector('.checkout--checking, .checkout--paid', { timeout: 30000 });
  const sawChecking = await page.$('.checkout--checking');
  if (isStub) {
    assert.ok(sawChecking, 'the stub answers `submitted`, so the card waits on chain');
    assert.match(await page.textContent('.checkout--checking .checkout__status'), /チェーンで確認中…/);
    // chatting is never blocked by a payment
    assert.equal(await page.isDisabled('.room__input'), false);
    await page.fill('.room__input', '壁紙もある？');
    await page.press('.room__input', 'Enter');
    await page.waitForSelector('.room__log .msg--card [data-product="solumi_wallpaper"]', { timeout: 15000 }); // the whole answer arrived
    results.chatWhileChecking = (await botTexts(page)).at(-1);
    results.stillCheckingDuringChat = !!(await page.$('.checkout--checking'));
    assert.ok(await page.$('.checkout--checking, .checkout--paid'), 'the payment card is still there');
  }
  await page.waitForSelector('.checkout--paid', { timeout: 60000 });
  const href = await page.getAttribute('.checkout--paid .checkout__explorer', 'href');
  assert.match(href, EXPLORER_DEVNET);
  results.explorer = href;
  assert.ok(await page.$('.checkout--paid .checkout__collection'), '"コレクションで見る" button');
  await page.waitForFunction(() => window.__roomDebug?.renderer?.pose === 'thanks', null, { timeout: 8000, polling: 40 });
  await page.waitForFunction(() => [...document.querySelectorAll('.room__log .msg--bot .msg__bubble')].some((b) => b.textContent.includes('ありがとうございます')));
  await page.waitForSelector(`.room__log .msg--card [data-product="${VOICE}"] .pcard__owned`);
  if (isStub) {
    const log = await stubLog();
    const submits = log.filter((e) => /\/submit$/.test(e.path));
    assert.equal(submits.length, 1, 'signed once, submitted once (never paid twice)');
    assert.equal(submits[0].accepted, 'OK', 'the signed bytes pass Task 3 acceptSignedTx');
    const polls = log.filter((e) => e.method === 'GET' && /^\/api\/orders\/ord_/.test(e.path));
    assert.ok(polls.length >= 2, 'paid was found by polling GET /api/orders/:id');
    results.polls = polls.map((e) => e.status);
    assert.ok(log.some((e) => e.path === '/api/auth/verify' && e.verified), 'login signature verified');
  }
  if (process.env.E2E_STORAGE_OUT) {
    writeFileSync(process.env.E2E_STORAGE_OUT, JSON.stringify(await desk.ctx.storageState()));
    results.storageOut = process.env.E2E_STORAGE_OUT;
  }
});

test('B · language switch while recording unmounts the room (R18): mic released, recording dropped, one renderer, no new greeting', async () => {
  assert.ok(desk, 'scenario A ran');
  const { page } = desk;
  // let the thank-you line from A finish (its voice request must not be counted below)
  await page.waitForFunction(() => window.__roomDebug?.renderer?.pose == null && !window.__roomDebug?.speaker?.busy, null, { timeout: 20000, polling: 100 });
  await page.waitForTimeout(400);
  const usersBefore = await page.$$eval('.room__log .msg--user', (els) => els.length);
  const greetBefore = await page.$$eval('.room__log .msg--greet', (els) => els.length);
  const streamsBefore = await page.evaluate(() => window.__streams.length);
  // start a new recording and switch the language while it is still recording
  await page.click('.room__mic');
  await page.waitForFunction((n) => window.__streams.length > n && document.querySelector('.room')?.dataset.mic === 'recording', streamsBefore, { timeout: 10000, polling: 20 });
  const live = await page.evaluate(() => window.__streams.at(-1).getTracks().map((t) => t.readyState));
  assert.deepEqual(live, ['live'], 'the microphone is open right now');
  const before = (await stubLog()).length;
  const switchedAt = Date.now();
  await page.evaluate(() => {
    // what the stage does right after the switch (a second hello would show up here)
    window.__poses = [];
    const id = setInterval(() => window.__poses.push(window.__roomDebug?.renderer?.pose ?? null), 30);
    setTimeout(() => clearInterval(id), 2000);
  });
  await page.click('.lang-switch__btn[lang="ko"]');
  await page.waitForFunction(() => window.__roomDebug?.lang === 'ko' && document.querySelector('.room[data-renderer]'), null, { timeout: 20000 });
  const ended = await page.evaluate(() => window.__streams.at(-1).getTracks().map((t) => t.readyState));
  assert.deepEqual(ended, ['ended'], 'unmount released the microphone in the middle of a recording');
  assert.equal(await page.getAttribute('.room', 'data-mic'), 'idle');
  assert.equal(await page.evaluate(() => window.__roomDebug.liveRenderers()), 1, 'exactly one renderer running');
  assert.equal(await page.$$eval('.avatar', (els) => els.length), 1);
  assert.match(await page.textContent('.avatar__tag'), /Live2D 아님/);
  assert.ok(await page.$('.checkout--paid'), 'the paid card is kept');
  await page.waitForTimeout(2100);
  assert.equal(await page.$$eval('.room__log .msg--user', (els) => els.length), usersBefore, 'conversation kept, nothing from the dropped recording');
  assert.equal(await page.$$eval('.room__log .msg--greet', (els) => els.length), greetBefore, 'no second greeting bubble');
  const poses = await page.evaluate(() => window.__poses);
  assert.ok(!poses.includes('hello'), `no hello pose on a language switch (${[...new Set(poses)].join(',')})`);
  if (isStub) {
    const since = (await stubLog()).slice(before);
    assert.ok(!since.some((e) => e.path === '/api/stt'), 'the dropped recording was not sent to /api/stt');
    assert.ok(!since.some((e) => e.path === '/api/tts'), 'no greeting voice after the switch');
  }
  assert.equal(netOf(desk.who, '/api/stt', switchedAt).length, 0, 'the dropped recording was not sent to /api/stt (browser record)');
  assert.equal(netOf(desk.who, '/api/tts', switchedAt).length, 0, 'no greeting voice after the switch (browser record)');
  results.afterSwitch = { liveRenderers: 1, micTrack: `${live[0]}→${ended[0]}`, poses: [...new Set(poses)] };
});

test('L · the daily limit counts today\'s paid and still-open orders, like the Worker (review r2 m6)', async () => {
  assert.ok(desk, 'scenario A ran');
  const r = await desk.page.evaluate(async ({ wallpaper, collection }) => {
    const call = async (method, path, body) => {
      const res = await fetch(path, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    const me = await call('GET', '/api/me');
    if (me.status !== 200 || !Number.isFinite(me.body?.dailyLimitUnits)) return { me: me.body, meStatus: me.status };
    // whatever happens below, the wallet's limit and orders are put back (Task 10 reuses this wallet on 4401 —
    // review I9 r1 m-f): the clean-up runs in finally, and a step that throws is reported, not left half done
    let open = null;
    let lim = null;
    let over = null;
    let extra = null;
    let cancel = null;
    let back = null;
    let broke = null;
    try {
      open = await call('POST', '/api/orders', { productId: wallpaper }); // left open (created), not paid
      // room for paid + 5: the open 3 + 5 more is over it only if open orders count
      lim = await call('PUT', '/api/me/limit', { dailyLimitUnits: me.body.spentTodayUnits + 5_000_000 });
      over = await call('POST', '/api/orders', { productId: collection });
    } catch (e) {
      broke = String(e?.message || e);
    } finally {
      const tidy = async (fn) => { try { return await fn(); } catch (e) { broke = broke || String(e?.message || e); return null; } };
      if (over?.status === 201) extra = await tidy(() => call('POST', `/api/orders/${over.body.orderId}/cancel`));
      if (open?.body?.orderId) cancel = await tidy(() => call('POST', `/api/orders/${open.body.orderId}/cancel`));
      back = await tidy(() => call('PUT', '/api/me/limit', { dailyLimitUnits: me.body.dailyLimitUnits }));
    }
    return {
      me: me.body,
      meStatus: me.status,
      broke,
      open: { status: open?.status ?? null, code: open?.body?.code ?? null, state: open?.body?.order?.status ?? null },
      lim: lim?.status ?? null,
      over: { status: over?.status ?? null, code: over?.body?.code ?? null, spent: over?.body?.spentTodayUnits ?? null, limit: over?.body?.limitUnits ?? null, kind: over?.body?.limitKind ?? null },
      extra: extra?.status ?? null,
      cancel: cancel?.status ?? null,
      cancelled: cancel?.body?.order?.status ?? null,
      back: back?.status ?? null,
    };
  }, { wallpaper: WALLPAPER, collection: COLLECTION });
  assert.equal(r.meStatus, 200, `signed in after A (${JSON.stringify(r.me)})`);
  assert.equal(r.broke, null, 'no step threw');
  assert.equal(r.back, 200, 'the limit was put back');
  results.limit = { paid: r.me?.spentTodayUnits, limit: r.over.limit, over: r.over.status, spent: r.over.spent };
  assert.equal(r.open.status, 201, `wallpaper order (${r.open.code})`);
  assert.equal(r.open.state, 'created');
  assert.equal(r.lim, 200);
  assert.equal(r.over.status, 409, 'over the limit once the open order is counted');
  assert.equal(r.over.code, 'over_limit');
  assert.equal(r.over.kind, 'server');
  assert.equal(r.over.spent, r.me.spentTodayUnits + 3_000_000, 'spentTodayUnits = paid today + the open wallpaper order');
  assert.equal(r.cancel, 200);
  assert.equal(r.cancelled, 'cancelled');
  assert.equal(r.back, 200);
});

test('M · back from another page (not a language switch): hello pose and the greeting again (review r2 m1)', async () => {
  assert.ok(desk, 'scenario A ran');
  const { page, who } = desk;
  await page.waitForFunction(() => !window.__roomDebug?.speaker?.busy, null, { timeout: 20000, polling: 100 });
  const greets = await page.$$eval('.room__log .msg--greet', (els) => els.length);
  await page.evaluate(() => { location.hash = '#/collection'; });
  await page.waitForFunction(() => document.body.dataset.page === 'collection', null, { timeout: 15000 });
  await page.waitForTimeout(1800); // longer than a language switch (1.5 s)
  const backAt = Date.now();
  await page.evaluate(() => { location.hash = '#/room/solumi?debug=1'; });
  await page.waitForFunction(() => window.__roomDebug?.renderer?.pose === 'hello', null, { timeout: 15000, polling: 30 });
  await page.waitForFunction((n) => document.querySelectorAll('.room__log .msg--greet').length === n + 1, greets, { timeout: 5000 });
  const last = await page.$$eval('.room__log .msg--greet .msg__bubble', (els) => els.at(-1).textContent);
  assert.match(last, /어서 와요/, 'the greeting in the page language (ko since B)');
  // the person has clicked on the page by now, so the greeting is voiced: one /api/tts for that one line
  const voiced = await until(() => (netOf(who, '/api/tts', backAt).length ? netOf(who, '/api/tts', backAt) : null), 20000);
  assert.equal(voiced?.length, 1, 'one voice request for the greeting');
  assert.equal(voiced[0].status, 200);
  assert.equal(netOf(who, '/api/chat', backAt).length, 0, 'the greeting does not call the model');
  results.again = { greetBubbles: greets + 1, ttsMs: voiced[0].ms, model: voiced[0].model };
});

// Found on the real server (Task I9): the mic press is the page's first click, so when it lands during the hello pose
// the greeting used to be voiced right after the pose — over the recording (the mic could hear her).
test('N · the mic pressed during the hello pose: the greeting stays a subtitle, never voiced over the recording', async () => {
  const { ctx, page } = await newPage(browser);
  try {
    const voicedTexts = [];
    page.on('request', (r) => {
      if (new URL(r.url()).pathname !== '/api/tts') return;
      try { voicedTexts.push(String(JSON.parse(r.postData() || '{}').text || '')); } catch { voicedTexts.push(''); }
    });
    await openRoom(page);
    await page.waitForFunction(() => window.__roomDebug?.renderer?.pose === 'hello', null, { timeout: 8000, polling: 30 });
    const greeting = (await page.textContent('.msg--greet .msg__bubble')).trim();
    await page.click('.room__mic'); // still in the hello pose
    await page.waitForSelector('.room[data-mic="recording"]', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('.room')?.dataset.mic === 'idle', null, { timeout: 30000, polling: 100 });
    await page.waitForSelector('.room__log .msg--user', { timeout: 10000 });
    // the answer streams to its end (the Worker's start / idle limits, review I9 r1 I1) and is her words, not an apology
    const t0 = Date.now();
    const reply = await page.waitForFunction(() => {
      const it = window.__roomDebug?.room?.items?.filter((x) => x.kind === 'bot' && x.raw !== undefined).at(-1);
      return it?.done ? { text: it.text, error: it.error || null } : null;
    }, null, { timeout: 60000, polling: 100 }).then((h) => h.jsonValue());
    assert.equal(reply.error, null, `the answer arrived (${JSON.stringify(reply)})`);
    assert.ok(!Object.values(APOLOGY.ja).includes(reply.text) && !reply.text.endsWith(APOLOGY.ja.cut), `her own words, not the failed / cut-off line: ${reply.text}`);
    assert.match(reply.text, /[぀-ヿ]/, 'a Japanese answer');
    await page.waitForTimeout(600);
    const greetingVoiced = voicedTexts.filter((t) => t && greeting.includes(t));
    assert.deepEqual(greetingVoiced, [], `the greeting was not sent to /api/tts (voiced: ${JSON.stringify(voicedTexts)})`);
    results.micDuringHello = { voiced: voicedTexts.length, answer: reply.text, answerDoneMs: Date.now() - t0 };
  } finally {
    await ctx.close();
  }
});

test('R3 · (stub) a one-sentence reply is voiced, and its face changes just before it is heard (Task M requests 1 · 2)', async (t) => {
  if (!isStub) return t.skip('stub only (the page is given a fixed reply, so no model call)');
  const { ctx, page, who } = await newPage(browser, { locale: 'ko-KR' });
  try {
    await ctx.addInitScript(() => {
      window.__plays = [];
      window.__audio = []; // R52 m1: when each play() was called, when it said `playing`, and the element
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        const at = performance.now();
        window.__plays.push(at);
        const rec = { at, playing: null, el: this };
        this.addEventListener('playing', () => { rec.playing ??= performance.now(); }, { once: true });
        window.__audio.push(rec);
        return play.call(this);
      };
      // every speaker.say() the page makes, from the mount on (room.js sets window.__roomDebug once its speaker exists,
      // before the greeting starts). greet() hands its line to say() only when the hello gesture's promise settles —
      // hold + 260 ms (renderer.gesture), later than the pose itself ends — so "pose gone and speaker idle" is not yet
      // "greeting done": a click in that gap made the greeting voiced after it (review R3 r1 I1)
      window.__says = [];
      let dbg;
      Object.defineProperty(window, '__roomDebug', {
        configurable: true,
        get() { return dbg; },
        set(v) {
          dbg = v;
          const sp = v?.speaker;
          if (!sp || sp.__saysRecorded) return;
          const say = sp.say;
          sp.say = function (text, opts) {
            window.__says.push({ text: String(text), voice: opts?.voice !== false, at: performance.now() });
            return say.call(this, text, opts);
          };
          sp.__saysRecorded = true;
        },
      });
    });
    // the reply is one sentence with its mood at the end — the shape almost every reply ends with
    await page.route('**/api/chat', (r) => r.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', headers: { 'x-chat-left': '19' }, body: '좋아요. [[mood:happy]]' }));
    await openRoom(page);
    await recordSubtitles(page);
    // R52 m1: each time the subtitle changes, where the last audio stood (its currentTime) and whether it was playing
    await page.evaluate(() => {
      window.__subAudio = [];
      const el = document.querySelector('.room__subtitle');
      new MutationObserver(() => {
        const last = window.__audio.at(-1);
        window.__subAudio.push({ text: el.textContent.trim(), idle: el.classList.contains('is-idle'), at: performance.now(),
          playAt: last?.at ?? null, playing: last?.playing ?? null, ct: last ? last.el.currentTime : null });
      }).observe(el, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    });
    // the greeting first: hello pose, then greet() hands its line to the speaker (no click yet), then quiet
    await page.waitForFunction(() => window.__roomDebug?.renderer?.pose === 'hello', null, { timeout: 15000, polling: 40 });
    const greeting = (await page.textContent('.msg--greet .msg__bubble')).trim();
    await page.waitForFunction((line) => window.__says.some((s) => s.text === line), greeting, { timeout: 20000, polling: 50 });
    await page.waitForFunction(() => !window.__roomDebug.speaker.busy, null, { timeout: 20000, polling: 100 });
    results.r3Greeting = await page.evaluate(() => window.__says.map((s) => ({ voice: s.voice })));
    assert.equal(results.r3Greeting.length, 1, `only the greeting was said before the visitor's line (${JSON.stringify(results.r3Greeting)})`);
    await page.evaluate(() => {
      const r = window.__roomDebug.renderer;
      window.__faces = [];
      const set = r.setExpression.bind(r);
      r.setExpression = (e, ...rest) => { window.__faces.push([e, performance.now()]); return set(e, ...rest); };
    });
    const sentAt = Date.now();
    await page.click('.room__input'); // a real click: the browser lets the page play sound
    await page.fill('.room__input', '안녕!');
    await page.press('.room__input', 'Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('.room__log .msg--bot:not(.msg--greet) .msg__bubble')].some((b) => b.textContent.trim() === '좋아요.'), null, { timeout: 15000 });
    const voiced = await until(() => (netOf(who, '/api/tts', sentAt).length ? netOf(who, '/api/tts', sentAt) : null), 15000);
    assert.deepEqual(voiced?.map((e) => [e.text, e.status]), [['좋아요.', 200]], 'the only sentence was sent to /api/tts');
    await page.waitForFunction(() => window.__plays.length > 0, null, { timeout: 15000, polling: 50 });
    await page.waitForFunction(() => window.__subs.includes('좋아요.'), null, { timeout: 15000, polling: 50 });
    const { faces, plays } = await page.evaluate(() => ({ faces: window.__faces, plays: window.__plays }));
    const happy = faces.find((f) => f[0] === 'happy');
    assert.ok(happy, `the reply's mood reached the face (speaker.face → onFace → applyMood); faces: ${JSON.stringify(faces)}`);
    const firstPlay = plays.find((p) => p >= happy[1]);
    assert.ok(firstPlay !== undefined, 'the sentence was played after the face changed');
    const lead = firstPlay - happy[1];
    results.faceLeadMs = Math.round(lead);
    assert.ok(lead >= 120 && lead < 3000, `the face leads the voice by about FACE_LEAD_MS (150 ms): ${Math.round(lead)} ms`);
    // R52 m1: the subtitle came with the sound — after play() and `playing`, once the audio had run into its first sound
    // (the stub voice is quiet for its first ~50 ms), never at play()
    const sub = (await page.evaluate(() => window.__subAudio)).find((x) => x.text === '좋아요.' && !x.idle);
    assert.ok(sub, 'the reply\'s subtitle was shown');
    results.subtitleWithSound = { afterPlayMs: Math.round(sub.at - sub.playAt), afterPlayingMs: sub.playing === null ? null : Math.round(sub.at - sub.playing), audioS: sub.ct };
    assert.ok(sub.playAt >= firstPlay - 1, 'the subtitle is measured against the reply\'s own play()');
    assert.ok(sub.playing !== null && sub.at >= sub.playing, `the subtitle after \`playing\` (${JSON.stringify(results.subtitleWithSound)})`);
    assert.ok(sub.ct >= 0.04, `the audio had played into its first sound when the subtitle came (${sub.ct} s)`);
  } finally {
    await ctx.close();
  }
});

test('C · microphone denied: red notice, the text input keeps working', async () => {
  const denied = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: [...GPU, '--use-fake-device-for-media-stream', '--deny-permission-prompts'],
  });
  try {
    const { page } = await newPage(denied, { locale: 'ja-JP' });
    await openRoom(page);
    await page.click('.room__mic');
    await page.waitForSelector('.room__mic-error:not([hidden])', { timeout: 15000 });
    results.micDenied = await page.getAttribute('.room', 'data-mic-error');
    assert.equal(results.micDenied, 'mic_denied');
    assert.match(await page.textContent('.room__mic-error'), /マイクが使えません/);
    const color = await page.$eval('.room__mic-error', (e) => getComputedStyle(e).color);
    assert.equal(color, 'rgb(244, 180, 194)', 'error color #F4B4C2');
    assert.equal(await page.isDisabled('.room__input'), false);
    await page.fill('.room__input', '冬のボイスパックについて教えて');
    await page.press('.room__input', 'Enter');
    await page.waitForSelector(`.room__log .msg--card [data-product="${VOICE}"]`, { timeout: 30000 });

    // 375×812 (review r2 m7): the red notice fits inside the short stage, over nothing it should not cover
    const small = await newPage(denied, { width: 375, height: 812, locale: 'ko-KR', scale: 2 });
    await openRoom(small.page);
    await small.page.click('.room__mic');
    await small.page.waitForSelector('.room__mic-error:not([hidden])', { timeout: 15000 });
    const box = await small.page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect().toJSON();
      const e = document.querySelector('.room__mic-error');
      return {
        err: r('.room__mic-error'), stage: r('.room__stage'), controls: r('.room__controls'), tag: r('.avatar__tag'), plate: r('.room__plate'),
        clipped: e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1,
        lineH: parseFloat(getComputedStyle(e).lineHeight) || 18,
        pageScroll: document.documentElement.scrollHeight - innerHeight,
        sideScroll: document.documentElement.scrollWidth - innerWidth,
      };
    });
    const inside = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
    const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    results.micDenied375 = { err: [Math.round(box.err.top), Math.round(box.err.bottom)], stage: [Math.round(box.stage.top), Math.round(box.stage.bottom)] };
    assert.ok(inside(box.err, box.stage), `the notice is inside the stage (${JSON.stringify(results.micDenied375)})`);
    assert.ok(!overlap(box.err, box.controls), 'it does not cover the microphone row');
    assert.ok(!overlap(box.err, box.tag), 'it does not cover the "not Live2D" label');
    assert.ok(!overlap(box.err, box.plate), 'it does not cover the name plate');
    assert.equal(box.clipped, false, 'the whole notice is readable (not cut)');
    assert.equal(box.pageScroll, 0, 'no page scroll');
    assert.ok(box.sideScroll <= 0, 'no sideways scroll');
    assert.equal(await small.page.isDisabled('.room__input'), false);
    if (process.env.E2E_SCRATCH) await small.page.screenshot({ path: join(process.env.E2E_SCRATCH, 'room-375-mic-denied.png') });
  } finally {
    await denied.close();
  }
});

test('D · mobile 375×812 ko: stage above the conversation, no sideways scroll, a card arrives', async () => {
  const { ctx, page } = await newPage(browser, { width: 375, height: 812, locale: 'ko-KR', scale: 2 });
  try {
    await openRoom(page);
    const header = await page.$eval('#site-header', (e) => Math.round(e.getBoundingClientRect().height));
    results.mobileHeader = header;
    assert.equal(header, 95, 'header 95 px at 375');
    const stage = await page.$eval('.room__stage', (e) => e.getBoundingClientRect().toJSON());
    const talk = await page.$eval('.room__talk', (e) => e.getBoundingClientRect().toJSON());
    assert.ok(stage.bottom <= talk.top + 1, 'stage above the conversation');
    await page.fill('.room__input', '겨울 보이스팩 있어요?');
    await page.press('.room__input', 'Enter');
    await page.waitForSelector(`.room__log .msg--card [data-product="${VOICE}"]`, { timeout: 30000 });
    const answer = (await botTexts(page)).at(-1);
    assert.match(answer, /[가-힣]/, 'Korean answer');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `no horizontal overflow (${overflow}px)`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), 0, 'the room fits the screen');
    await page.$eval(`.room__log .msg--card [data-product="${VOICE}"]`, (e) => e.scrollIntoView({ block: 'end' }));
    await settleForShot(page);
    await page.screenshot({ path: join(SHOTS, 'room-mobile.png') });
  } finally {
    await ctx.close();
  }
});

test('E · a one-picture (static) character: picture + 1.2 % breathing from the bottom + stage label + subtitles', async () => {
  const { ctx, page } = await newPage(browser, { locale: 'en-US' });
  try {
    // same character, answered as a registered (wizard) character would be: renderer 'static', one picture
    await page.route('**/api/characters/solumi', async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.character.renderer = 'static';
      body.character.imageKey = body.character.image_key = '/img/solumi/idle.jpg';
      await route.fulfill({ response: res, json: body });
    });
    await openRoom(page);
    assert.equal(await page.getAttribute('.room', 'data-renderer'), 'static');
    assert.ok(await page.$('.avatar__img'), 'one picture');
    assert.equal(await page.$('.avatar__canvas'), null, 'no frame canvas');
    assert.equal(await page.textContent('.avatar__tag'), '2D illustrated animation · not Live2D');
    const breath = await page.$eval('.avatar__img', (img) => {
      const a = img.getAnimations()[0];
      const kf = a?.effect?.getKeyframes().map((k) => k.transform);
      return { duration: a?.effect?.getTiming().duration, kf, origin: getComputedStyle(img).transformOrigin, h: img.offsetHeight }; // layout height (the box grows 1.2 % mid-breath)
    });
    assert.equal(breath.duration, 4200);
    assert.deepEqual(breath.kf, ['scaleY(1)', 'scaleY(1.012)', 'scaleY(1)']);
    const originY = parseFloat(breath.origin.split(' ')[1]);
    assert.ok(Math.abs(originY - breath.h) <= 1, `anchored at the bottom (${breath.origin}, height ${breath.h})`);
    await recordSubtitles(page);
    await page.fill('.room__input', 'Tell me about the winter voice pack');
    await page.press('.room__input', 'Enter');
    await page.waitForSelector(`.room__log .msg--card [data-product="${VOICE}"]`, { timeout: 30000 });
    const answer = (await botTexts(page)).at(-1);
    assert.match(answer, /voice pack/i, 'an English answer about the voice pack');
    // the static stage shows the answer's sentences as subtitles too
    await page.waitForFunction((list) => window.__subs.some((t) => list.includes(t)), splitSentences(answer), { timeout: 30000, polling: 100 });
    assert.equal(await page.evaluate(() => window.__roomDebug.liveRenderers()), 1);
  } finally {
    await ctx.close();
  }
});

/** Shelf chip → card → review → confirm → approve in the demo wallet → "checking on chain". → the order id */
async function buyUntilChecking(page, productId) {
  const before = (await stubLog()).length;
  await page.click(`.room__chip[data-product="${productId}"]`);
  await page.waitForSelector(`.room__log .msg--card [data-product="${productId}"] .pcard__buy`, { timeout: 10000 });
  await page.locator(`.room__log .msg--card [data-product="${productId}"] .pcard__buy`).last().click();
  await page.locator(`.room__log .checkout[data-product="${productId}"] .checkout__go`).last().click();
  await page.waitForSelector('dialog.sheet--sign[open] .sign__list', { timeout: 20000 });
  await page.click('dialog.sheet--sign[open] .btn--primary');
  await page.waitForSelector(`.checkout--checking[data-product="${productId}"]`, { timeout: 20000 });
  const made = (await stubLog()).slice(before).find((e) => e.method === 'POST' && e.path === '/api/orders' && e.orderId);
  assert.ok(made, 'a new order was made');
  return made.orderId;
}

const lookups = async (orderId) => (await stubLog()).filter((e) => e.method === 'GET' && e.path === `/api/orders/${orderId}`).length;
const submitsOf = async (orderId) => (await stubLog()).filter((e) => e.path === `/api/orders/${orderId}/submit`).length;

test('F · stub: a payment still checking survives a language switch and a reload (R18 pause → resume, R22 open order already sent)', async (t) => {
  assert.ok(desk, 'scenario A ran');
  const { page, ctx } = desk;
  if (!isStub) {
    await ctx.close();
    t.skip('needs the stand-in API to hold an order in `submitted`');
    return;
  }
  try {
    // 1 · checking → switch the language → still checking, one polling loop again → paid in the new language
    await stubMode({ submit: 'submitted', pollsBeforePaid: 1e9 });
    const first = await buyUntilChecking(page, WALLPAPER);

    // m5: the payment card leaves the log (the 120-item cap) → "review" again brings back the SAME payment, no 2nd order
    const ordersBefore = (await stubLog()).filter((e) => e.method === 'POST' && e.path === '/api/orders').length;
    await page.evaluate((pid) => {
      const { room } = window.__roomDebug;
      room.checkouts.get(pid).__mark = 'first';
      const i = room.items.findIndex((x) => x.kind === 'checkout' && x.productId === pid);
      room.items.splice(i, 1); // what push() does to the oldest items past 120
      document.querySelectorAll(`.room__log .checkout[data-product="${pid}"]`).forEach((c) => c.closest('li').remove());
    }, WALLPAPER);
    await page.click(`.room__chip[data-product="${WALLPAPER}"]`);
    await page.locator(`.room__log .msg--card [data-product="${WALLPAPER}"] .pcard__buy`).last().click();
    await page.waitForSelector(`.room__log .checkout--checking[data-product="${WALLPAPER}"]`, { timeout: 5000 });
    assert.equal(await page.evaluate((pid) => window.__roomDebug.room.checkouts.get(pid).__mark, WALLPAPER), 'first', 'the same controller, not a new one');
    assert.equal(await page.$$eval(`.room__log .checkout[data-product="${WALLPAPER}"]`, (els) => els.length), 1, 'one card for it');
    assert.equal((await stubLog()).filter((e) => e.method === 'POST' && e.path === '/api/orders').length, ordersBefore, 'no new order');
    await page.click('.lang-switch__btn[lang="en"]');
    await page.waitForFunction(() => window.__roomDebug?.lang === 'en' && document.querySelector('.room[data-renderer]'), null, { timeout: 20000 });
    const card = `.checkout--checking[data-product="${WALLPAPER}"]`;
    assert.ok(await page.$(card), 'still checking after the switch');
    assert.match(await page.textContent(`${card} .checkout__status`), /Checking on chain…/);
    assert.match(await page.textContent(`${card} .checkout__title`), /Wallpaper/i, 'the card title follows the language');
    const at = await lookups(first);
    await page.waitForTimeout(6600);
    const resumed = (await lookups(first)) - at;
    assert.ok(resumed >= 1 && resumed <= 3, `polling resumed once, not doubled (${resumed} lookups in 6.6 s at 3 s)`);
    await stubMode({ pollsBeforePaid: 0 });
    await page.waitForSelector(`.checkout--paid[data-product="${WALLPAPER}"]`, { timeout: 15000 });
    await page.waitForFunction(() => [...document.querySelectorAll('.room__log .msg--bot .msg__bubble')].some((b) => /Thank you/.test(b.textContent)), null, { timeout: 8000 });
    assert.equal(await submitsOf(first), 1, 'signed and sent once');

    // 2 · checking → reload (the page forgets it) → buy again → the order is already sent: only looked up, no signing
    await stubMode({ pollsBeforePaid: 1e9 });
    const second = await buyUntilChecking(page, COLLECTION);
    const collectionsBefore = (await stubLog()).filter((e) => e.path === '/api/collection').length;
    await page.reload();
    await page.waitForSelector('.room[data-renderer]', { timeout: 30000 });
    // the demo wallet and the session cookie come back by themselves (the room reads the collection once signed in)
    await until(async () => (await stubLog()).filter((e) => e.path === '/api/collection').length > collectionsBefore, 15000);
    const logAt = (await stubLog()).length;
    await page.click(`.room__chip[data-product="${COLLECTION}"]`);
    await page.locator(`.room__log .msg--card [data-product="${COLLECTION}"] .pcard__buy`).last().click();
    await page.locator(`.room__log .checkout[data-product="${COLLECTION}"] .checkout__go`).last().click();
    await page.waitForSelector(`.checkout--checking[data-product="${COLLECTION}"]`, { timeout: 15000 });
    const again = (await stubLog()).slice(logAt).find((e) => e.method === 'POST' && e.path === '/api/orders');
    assert.equal(again?.openOrder, 'submitted', 'the server answered 409 open_order with the order already sent');
    assert.equal(await page.$('dialog.sheet--sign[open]'), null, 'no signing window');
    assert.equal(await page.$(`.checkout[data-product="${COLLECTION}"] .checkout__again`), null, 'no "pay again"');
    assert.doesNotMatch(await page.textContent(`.checkout[data-product="${COLLECTION}"]`), /odd reply|이상해요|おかしい|null|undefined/);
    await stubMode({ pollsBeforePaid: 0 });
    await page.waitForSelector(`.checkout--paid[data-product="${COLLECTION}"] .checkout__explorer`, { timeout: 15000 });
    assert.equal(await submitsOf(second), 1, 'the order sent before the reload was never sent again');
    results.afterReload = { openOrder: again.openOrder, submits: 1 };
  } finally {
    await ctx.close();
  }
});

test('no page errors', () => {
  assert.deepEqual(pageErrors, []);
});
