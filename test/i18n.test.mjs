// UI strings: ko/en/ja must carry the same keys, and the language follows the browser (fallback English).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STRINGS, LANGS, pickLang, translate } from '../src/shared/i18n.js';

const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const keys = (lang) => Object.keys(STRINGS[lang]).sort();
const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('ko, en and ja have exactly the same keys', () => {
  assert.deepEqual(LANGS, ['ko', 'en', 'ja']);
  assert.deepEqual(Object.keys(STRINGS).sort(), ['en', 'ja', 'ko']);
  assert.ok(keys('en').length > 20, 'string table is filled');
  assert.deepEqual(keys('ko'), keys('en'), 'ko vs en');
  assert.deepEqual(keys('ja'), keys('en'), 'ja vs en');
});

test('every string is non-empty and uses the same {placeholders} in all three languages', () => {
  for (const key of keys('en')) {
    for (const lang of LANGS) {
      assert.equal(typeof STRINGS[lang][key], 'string', `${lang}.${key} is a string`);
      assert.ok(STRINGS[lang][key].trim().length > 0, `${lang}.${key} is not empty`);
    }
    assert.deepEqual(placeholders(STRINGS.ko[key]), placeholders(STRINGS.en[key]), `ko.${key} placeholders`);
    assert.deepEqual(placeholders(STRINGS.ja[key]), placeholders(STRINGS.en[key]), `ja.${key} placeholders`);
  }
});

test('pickLang: first supported browser language wins, otherwise English', () => {
  assert.equal(pickLang(['ja-JP']), 'ja');
  assert.equal(pickLang(['fr']), 'en');
  assert.equal(pickLang(['ko-KR', 'en-US']), 'ko');
  assert.equal(pickLang(['fr-FR', 'ja']), 'ja');
  assert.equal(pickLang(['EN-gb']), 'en');
  assert.equal(pickLang([]), 'en');
  assert.equal(pickLang(undefined), 'en');
  assert.equal(pickLang('ko'), 'ko', 'a single string works too');
});

test('fixed labels use the exact wording (stage · limit · digital · token)', () => {
  assert.equal(STRINGS.ko['tag.stage'], '2D 원화 애니메이션 · Live2D 아님');
  assert.equal(STRINGS.en['tag.stage'], '2D illustrated animation · not Live2D');
  assert.equal(STRINGS.ja['tag.stage'], '2Dイラストアニメーション · Live2Dではありません');
  assert.equal(STRINGS.ko['tag.limit'], '서버·화면 한도 (온체인 강제 아님)');
  assert.equal(STRINGS.ko['tag.digital'], 'Digital · 다운로드 콘텐츠');
  for (const lang of LANGS) {
    assert.equal(STRINGS[lang]['token.name'], 'test USDC · devnet');
    assert.equal(STRINGS[lang]['token.short'], 'tUSDC');
    assert.equal(STRINGS[lang]['net.badge'], 'DEVNET · DEMO');
  }
});

test('no retired names anywhere in the UI strings', () => {
  const all = JSON.stringify(STRINGS);
  for (const banned of ['IP Alive', 'Mio', '미오', 'ミオ']) assert.ok(!all.includes(banned), banned);
});

test('translate: fills {vars}, falls back to English, then to the key', () => {
  assert.equal(translate('ko', 'nav.explore'), STRINGS.ko['nav.explore']);
  assert.equal(translate('xx', 'nav.explore'), STRINGS.en['nav.explore']);
  assert.equal(translate('en', 'no.such.key'), 'no.such.key');
  const withVar = Object.keys(STRINGS.en).find((k) => placeholders(STRINGS.en[k]).length > 0);
  assert.ok(withVar, 'at least one string has a placeholder');
  const vars = Object.fromEntries(placeholders(STRINGS.en[withVar]).map((p) => [p, `<${p}>`]));
  const out = translate('ja', withVar, vars);
  for (const p of Object.keys(vars)) assert.ok(out.includes(`<${p}>`), `{${p}} filled`);
  assert.ok(!/\{\w+\}/.test(out), 'no placeholder left');
});

test('errorText: every client-side error code has a sentence; a page table (makeT) can word its own codes', async () => {
  const { errorText, makeT, t } = await import('../src/web/ui.js'); // no DOM needed for these
  const clientCodes = ['network', 'timeout', 'bad_response', 'rejected', 'tx_mismatch', 'missing_context', 'not_connected', 'wallet_unavailable'];
  for (const code of clientCodes) {
    for (const lang of LANGS) assert.ok(STRINGS[lang][`error.${code}`], `${lang}: error.${code}`);
    assert.equal(errorText({ code }), t(`error.${code}`));
  }
  assert.equal(errorText({ code: 'http_401' }), t('error.unauthorized'));
  assert.equal(errorText({ code: 'something_new' }), t('error.unknown'));
  assert.equal(errorText(null), t('error.unknown'));

  const pageT = makeT({ ko: { 'error.faucet_daily': '오늘은 이미 받았어요' }, en: { 'error.faucet_daily': 'Already claimed today' }, ja: { 'error.faucet_daily': '今日はもう受け取りました' } });
  assert.equal(errorText({ code: 'faucet_daily' }, pageT), pageT('error.faucet_daily'), 'page wording wins');
  assert.notEqual(errorText({ code: 'faucet_daily' }, pageT), t('error.unknown'));
  assert.equal(errorText({ code: 'insufficient' }, pageT), t('error.insufficient'), 'shared wording when the page has none');
  assert.equal(errorText({ code: 'nope' }, pageT), t('error.unknown'));
});

test('F3: every error code the wallet layer and the API client throw, and the server codes shared screens show, has its own sentence', async () => {
  const { errorText, t } = await import('../src/web/ui.js');
  // read from the source, so a new wallet / client code cannot fall back to "something went wrong" unnoticed
  const client = ['src/web/wallet/standard.js', 'src/web/wallet/index.js', 'src/web/wallet/demo.js', 'src/web/api.js'].map(source).join('\n');
  const thrown = new Set([...client.matchAll(/\bfail\('([a-z_]+)'/g), ...client.matchAll(/new ApiError\('([a-z_]+)'/g)].map((m) => m[1]));
  for (const code of ['wallet_timeout', 'wallet_error', 'network', 'timeout']) assert.ok(thrown.has(code), `the scan finds ${code}`);
  // server codes that reach toasts and cards: 401 login_required (session.js), platform_low_sol (orders.js, a refused order)
  const server = { login_required: 'src/worker/session.js', platform_low_sol: 'src/worker/orders.js' };
  for (const [code, file] of Object.entries(server)) assert.ok(source(file).includes(`'${code}'`), `${file} still sends ${code}`);
  for (const code of [...thrown, ...Object.keys(server)]) {
    for (const lang of LANGS) assert.ok(STRINGS[lang][`error.${code}`], `${lang}: error.${code}`);
    assert.notEqual(errorText({ code }), t('error.unknown'), `${code} is not "something went wrong"`);
  }
  // the wallet that never answered: say where to look (its window), in each language
  assert.match(STRINGS.ko['error.wallet_timeout'], /지갑/);
  assert.match(STRINGS.en['error.wallet_timeout'], /wallet/i);
  assert.match(STRINGS.ja['error.wallet_timeout'], /ウォレット/);
  // the platform wallet low on SOL is Solive's side, not the buyer's
  assert.match(STRINGS.en['error.platform_low_sol'], /Solive/);
});
