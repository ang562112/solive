// Task 4: My Collection, purchased-file downloads (KV), and the character reads (R3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buy, call, login, setupWorld } from './helpers/worker-env.mjs';

test('collection lists the paid product with the Explorer link, amount, paid time and file URLs', async () => {
  const w = await setupWorld();
  const { cookie, created, result } = await buy(w, w.buyer, 'solumi_winter_voice');
  const res = await call(w, 'GET', '/api/collection', undefined, { cookie });
  assert.equal(res.status, 200);
  const items = await res.json();
  assert.equal(items.length, 1);
  const [item] = items;
  assert.equal(item.product.id, 'solumi_winter_voice');
  assert.equal(item.product.kind, 'voice_pack');
  assert.equal(item.product.title.en, 'Solumi Winter Voice Pack');
  assert.equal(item.product.characterSlug, 'solumi');
  assert.equal(item.orderId, created.order.id);
  assert.equal(item.amountUnits, 10_000_000);
  assert.equal(item.signature, result.signature);
  assert.equal(item.explorer, `https://explorer.solana.com/tx/${result.signature}?cluster=devnet`);
  assert.equal(item.paidAt, w.clock.t);
  assert.equal(item.files.length, 6);
  assert.deepEqual(item.files[0], { name: 'ko-1.mp3', url: '/api/files/solumi_winter_voice/ko-1.mp3' });

  // another wallet sees an empty collection; no session → 401
  const other = await login(w, w.other);
  assert.deepEqual(await (await call(w, 'GET', '/api/collection', undefined, { cookie: other })).json(), []);
  assert.equal((await call(w, 'GET', '/api/collection')).status, 401);
});

test('files: only the holder gets the file (other wallet 403, not signed in 401)', async () => {
  const w = await setupWorld();
  const { cookie } = await buy(w, w.buyer, 'solumi_winter_voice');
  const path = '/api/files/solumi_winter_voice/ko-1.mp3';

  const res = await call(w, 'GET', path, undefined, { cookie });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/mpeg');
  // S1: cached in this browser for an hour (a language switch does not download it again); ownership is checked on
  // every request that reaches the server
  assert.equal(res.headers.get('cache-control'), 'private, max-age=3600');
  assert.equal(res.headers.get('vary'), 'cookie', 'another sign-in in this browser is asked again, not served from cache');
  assert.match(res.headers.get('content-disposition'), /^inline; /);
  assert.equal(await res.text(), 'ID3-fake-ko-1');

  const dl = await call(w, 'GET', `${path}?download=1`, undefined, { cookie });
  assert.match(dl.headers.get('content-disposition'), /^attachment; filename="ko-1\.mp3"/);

  const other = await login(w, w.other);
  const denied = await call(w, 'GET', path, undefined, { cookie: other });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'not_owner');

  const anon = await call(w, 'GET', path);
  assert.equal(anon.status, 401);
  assert.equal((await anon.json()).code, 'login_required');
});

test('files: the owner of the product\'s character can download without buying', async () => {
  const w = await setupWorld();
  const cookie = await login(w, w.original); // seed: Solumi owner_wallet = creatorOriginal
  const res = await call(w, 'GET', '/api/files/solumi_wallpaper/desktop-2560x1440.jpg', undefined, { cookie });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
  assert.equal(await res.text(), 'jpeg-desktop');
});

test('files: for the holder, a name not in the product\'s file list → 404 no_file; listed but missing in KV → 404 file_missing', async () => {
  const w = await setupWorld();
  const { cookie } = await buy(w, w.buyer, 'solumi_winter_voice');
  const notListed = await call(w, 'GET', '/api/files/solumi_winter_voice/..%2Fsolumi_wallpaper%2Fdesktop-2560x1440.jpg', undefined, { cookie });
  assert.equal(notListed.status, 404);
  assert.equal((await notListed.json()).code, 'no_file');
  const missing = await call(w, 'GET', '/api/files/solumi_winter_voice/ja-2.mp3', undefined, { cookie });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'file_missing');
});

test('files: a signed-in wallet that does not own the product gets the same 403 not_owner whether the file or product exists (S1 · M6)', async () => {
  const w = await setupWorld();
  await buy(w, w.buyer, 'solumi_winter_voice'); // someone else owns it
  const cookie = await login(w, w.other);
  const answers = [];
  for (const path of [
    '/api/files/solumi_winter_voice/ko-1.mp3', // exists
    '/api/files/solumi_winter_voice/no-such-file.mp3', // not in the product
    '/api/files/solumi_wallpaper/desktop-2560x1440.jpg', // another product, exists
    '/api/files/nope/a.jpg', // no such product
  ]) {
    const res = await call(w, 'GET', path, undefined, { cookie });
    answers.push([res.status, (await res.json()).code]);
  }
  assert.deepEqual(answers, Array(4).fill([403, 'not_owner']), 'nothing tells a file name or product apart');
});

test('files: a stored type outside the allow-list (text/html · image/svg+xml · unknown) → attachment + application/octet-stream; every file reply is sandboxed (S1 · M1 · R28)', async () => {
  const w = await setupWorld();
  const { cookie } = await buy(w, w.buyer, 'solumi_winter_voice');
  // what an uploader might have declared (Task 11 uploads): the server must never serve it as a page or a script
  w.files.map.set('files/solumi_winter_voice/ko-2.mp3', { body: '<script>alert(1)</script>', contentType: 'text/html' });
  w.files.map.set('files/solumi_winter_voice/ja-1.mp3', { body: '<svg onload="alert(1)"/>', contentType: 'image/svg+xml' });
  w.files.map.set('files/solumi_winter_voice/en-1.mp3', { body: 'x', contentType: 'application/x-something' });
  w.files.map.set('files/solumi_winter_voice/en-2.mp3', { body: 'x', contentType: 'TEXT/PLAIN; charset=latin1' });
  const get = (name, q = '') => call(w, 'GET', `/api/files/solumi_winter_voice/${name}${q}`, undefined, { cookie });
  for (const name of ['ko-2.mp3', 'ja-1.mp3', 'en-1.mp3']) {
    const res = await get(name);
    assert.equal(res.status, 200, name);
    assert.equal(res.headers.get('content-type'), 'application/octet-stream', name);
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="/, name);
  }
  const allowed = await get('ko-1.mp3');
  assert.equal(allowed.headers.get('content-type'), 'audio/mpeg');
  assert.match(allowed.headers.get('content-disposition'), /^inline; /);
  const text = await get('en-2.mp3');
  assert.equal(text.headers.get('content-type'), 'text/plain; charset=utf-8', 'an allowed type is sent in our own form');
  for (const res of [await get('ko-1.mp3'), await get('ko-2.mp3'), await get('ko-1.mp3', '?download=1')]) {
    assert.equal(res.headers.get('content-security-policy'), "sandbox; default-src 'none'");
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('files: the JSON error replies (401 · 403 · 404 · 503 · 500) carry the same sandbox CSP + nosniff as a file (FU 8, R28 "every file reply")', async (t) => {
  t.mock.method(console, 'error', () => {});
  const w = await setupWorld();
  const { cookie } = await buy(w, w.buyer, 'solumi_winter_voice');
  const other = await login(w, w.other);
  const errors = [
    ['401 login_required', () => call(w, 'GET', '/api/files/solumi_winter_voice/ko-1.mp3'), 401, 'login_required'],
    ['401 HEAD', () => call(w, 'HEAD', '/api/files/solumi_winter_voice/ko-1.mp3'), 401, null],
    ['403 not_owner', () => call(w, 'GET', '/api/files/solumi_winter_voice/ko-1.mp3', undefined, { cookie: other }), 403, 'not_owner'],
    ['404 no_file', () => call(w, 'GET', '/api/files/solumi_winter_voice/nope.mp3', undefined, { cookie }), 404, 'no_file'],
    ['404 file_missing', () => call(w, 'GET', '/api/files/solumi_winter_voice/ja-2.mp3', undefined, { cookie }), 404, 'file_missing'],
  ];
  for (const [what, send, status, code] of errors) {
    const res = await send();
    assert.equal(res.status, status, what);
    assert.equal(res.headers.get('content-security-policy'), "sandbox; default-src 'none'", what);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', what);
    assert.match(res.headers.get('content-type'), /^application\/json/, what);
    assert.equal(res.headers.get('cache-control'), 'no-store', `${what}: an error is never cached`);
    if (code) assert.equal((await res.json()).code, code, what);
  }
  // no file storage on this server → 503; storage failing in an unexpected way → 500 (both still sandboxed)
  const files = w.env.FILES;
  w.env.FILES = undefined;
  const r503 = await call(w, 'GET', '/api/files/solumi_winter_voice/ko-1.mp3', undefined, { cookie });
  assert.equal(r503.status, 503);
  assert.equal(r503.headers.get('content-security-policy'), "sandbox; default-src 'none'");
  w.env.FILES = { getWithMetadata: async () => { throw new Error('KV get failed https://kv.example.test/?token=SECRET'); } };
  const r500 = await call(w, 'GET', '/api/files/solumi_winter_voice/ko-1.mp3', undefined, { cookie });
  assert.equal(r500.status, 500);
  assert.equal((await r500.json()).code, 'server_error');
  assert.equal(r500.headers.get('content-security-policy'), "sandbox; default-src 'none'");
  assert.equal(r500.headers.get('x-content-type-options'), 'nosniff');
  w.env.FILES = files;
  // and a file itself still comes with them
  const ok = await call(w, 'GET', '/api/files/solumi_winter_voice/ko-1.mp3', undefined, { cookie });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-security-policy'), "sandbox; default-src 'none'");
  // other API errors are not file replies: no sandbox there (the pages' own fetches read them)
  const me = await call(w, 'GET', '/api/me');
  assert.equal(me.status, 401);
  assert.equal(me.headers.get('content-security-policy'), null);
});

test('characters: ?listed=1 lists Solumi with a featured product; /api/characters/:slug = character + active products + split roles', async () => {
  const w = await setupWorld();
  const list = await (await call(w, 'GET', '/api/characters?listed=1')).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].slug, 'solumi');
  assert.deepEqual(list[0].name, { ko: '솔루미', en: 'Solumi', ja: 'ソルミ' });
  assert.equal(list[0].renderer, 'frames');
  assert.equal(list[0].productCount, 10); // 3 + Task G's 6 goods (R39) + Task F1's name voice
  assert.ok(list[0].featured?.id);

  // a wizard character (listed = 0) is link-only: not listed, but its page works
  w.db.sqlite.exec(`INSERT INTO characters (id, slug, owner_wallet, name_en, listed) VALUES ('c2', 'nova', '${w.other.address}', 'Nova', 0)`);
  assert.equal((await (await call(w, 'GET', '/api/characters?listed=1')).json()).length, 1);
  assert.equal((await call(w, 'GET', '/api/characters/nova')).status, 200);

  w.db.sqlite.exec("UPDATE products SET active = 0 WHERE id = 'solumi_collection'");
  const res = await call(w, 'GET', '/api/characters/solumi');
  assert.equal(res.status, 200);
  const { character, products } = await res.json();
  assert.equal(character.slug, 'solumi');
  assert.equal(character.name.ja, 'ソルミ');
  assert.equal(character.renderer, 'frames');
  assert.equal(character.imageKey, '/img/solumi/');
  assert.deepEqual(products.map((p) => p.id), [
    'solumi_winter_voice', 'solumi_name_voice', 'solumi_morning_voice', 'solumi_birthday_voice', 'solumi_wallpaper',
    'solumi_holiday_wallpaper', 'solumi_starlight_art', 'solumi_sticker_pack', 'solumi_icon_set',
  ], 'every active product but the one switched off, in the seed\'s order (R44: the winter voice first)');
  const voice = products.find((p) => p.id === 'solumi_winter_voice');
  assert.equal(voice.priceUnits, 10_000_000);
  assert.equal(voice.title.ko, '솔루미 겨울 보이스팩');
  assert.equal(voice.kind, 'voice_pack');
  assert.deepEqual(voice.splits, [
    { role: 'original', name: 'Demo Original Artist', bps: 7000 },
    { role: 'voice', name: 'Demo Voice Creator', bps: 2500 },
    { role: 'platform', name: 'Solive', bps: 500 },
  ]);
  assert.equal(voice.files, undefined); // file names stay private until bought

  const none = await call(w, 'GET', '/api/characters/nobody');
  assert.equal(none.status, 404);
  assert.equal((await none.json()).code, 'no_character');
});
