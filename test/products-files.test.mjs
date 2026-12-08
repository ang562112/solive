// Product content (Task 7 · Task G): every paid original named in the seed exists locally under assets-private/<productId>/,
// every preview the shop shows exists under public/, and no original (by name or by bytes) is reachable from public/.
// Originals are git-ignored (R12) and go to KV as files/<productId>/<name> through scripts/put-files.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { basename, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const PRIVATE = join(ROOT, 'assets-private');
// assets-private/ (paid originals) is git-ignored, so a public clone does not have it: the tests that read originals skip there.
const NO_PRIVATE = !existsSync(PRIVATE) && 'assets-private/ not found (git-ignored paid originals)';
const seed = JSON.parse(readFileSync(join(ROOT, 'seed/solumi.json'), 'utf8'));
const products = seed.products;
const filesOf = (p) => (Array.isArray(p.files_json) ? p.files_json : JSON.parse(p.files_json));
const product = (id) => products.find((p) => p.id === id);
const originals = () => products.flatMap((p) => filesOf(p).map((name) => ({ id: p.id, name, path: join(PRIVATE, p.id, name) })));
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p));
    else if (st.isFile()) out.push(p);
  }
  return out;
}

/** public URL path → file under public/ (refuses anything that escapes public/). */
function publicFile(url) {
  assert.match(url, /^\/img\/products\/[a-z0-9][a-z0-9._-]*$/, `preview path ${url}`);
  const f = resolve(PUBLIC, `.${url}`);
  assert.ok(f.startsWith(PUBLIC + sep), `${url} stays inside public/`);
  return f;
}

/** Width/height from a JPEG (SOFn marker) or PNG (IHDR). */
function imageSize(file) {
  const b = readFileSync(file);
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { type: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  assert.ok(b[0] === 0xff && b[1] === 0xd8, `${relative(ROOT, file)} is a JPEG or PNG`);
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
    const len = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { type: 'jpeg', width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    }
    i += 2 + len;
  }
  throw new Error(`no JPEG frame header in ${relative(ROOT, file)}`);
}

/** 8-bit RGBA PNG → {width, height, alpha(x, y)} (IDAT inflated and unfiltered; enough to read corner pixels). */
function pngAlpha(file) {
  const b = readFileSync(file);
  assert.ok(b.subarray(1, 4).toString('latin1') === 'PNG', `${relative(ROOT, file)} is a PNG`);
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  assert.equal(b[24], 8, `${relative(ROOT, file)} bit depth 8`);
  assert.equal(b[25], 6, `${relative(ROOT, file)} colour type RGBA (transparent background)`);
  assert.equal(b[28], 0, `${relative(ROOT, file)} not interlaced`);
  const idat = [];
  for (let i = 8; i < b.length;) {
    const len = b.readUInt32BE(i);
    const type = b.subarray(i + 4, i + 8).toString('latin1');
    if (type === 'IDAT') idat.push(b.subarray(i + 8, i + 8 + len));
    i += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= 4 ? px[y * stride + x - 4] : 0;
      const up = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y > 0 ? px[(y - 1) * stride + x - 4] : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = up;
      else if (f === 3) pred = (a + up) >> 1;
      else if (f === 4) {
        const p = a + up - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      }
      px[y * stride + x] = (v + pred) & 0xff;
    }
  }
  return { width, height, alpha: (x, y) => px[y * stride + x * 4 + 3] };
}

function ffprobe() {
  for (const bin of ['ffprobe', '/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe']) {
    const r = spawnSync(bin, ['-version'], { encoding: 'utf8' });
    if (r.status === 0) return bin;
  }
  return null;
}
const FFPROBE = ffprobe();
function seconds(file) {
  const r = spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, `ffprobe ${relative(ROOT, file)}`);
  return Number(r.stdout.trim());
}

test('every files_json entry exists under assets-private/<productId>/', { skip: NO_PRIVATE }, () => {
  const missing = originals().filter((o) => !existsSync(o.path) || statSync(o.path).size === 0);
  assert.deepEqual(missing.map((o) => `${o.id}/${o.name}`), [], 'missing or empty originals');
});

test('every preview_url, and a card cover /img/products/<id>.jpg, exists under public/', () => {
  for (const p of products) {
    for (const url of [p.preview_url, `/img/products/${p.id}.jpg`]) {
      const f = publicFile(url);
      assert.ok(existsSync(f) && statSync(f).size > 0, `${p.id}: ${url} missing`);
    }
  }
});

test('no original file name and no original bytes anywhere under public/', { skip: NO_PRIVATE }, () => {
  const names = new Set(originals().map((o) => o.name));
  const hashes = new Set(originals().filter((o) => existsSync(o.path)).map((o) => sha(o.path)));
  assert.ok(hashes.size > 0, 'originals present to compare against');
  for (const f of walk(PUBLIC)) {
    const rel = relative(ROOT, f);
    assert.ok(!names.has(basename(f)), `original file name in public: ${rel}`);
    assert.ok(!hashes.has(sha(f)), `original bytes in public: ${rel}`);
  }
});

test('voice packs with files: the lines of scripts/voicepack.mjs PACKS are the seed files_json, each 3–12 s, with a 2–12 s preview', { skip: NO_PRIVATE || (!FFPROBE && 'ffprobe not found') }, async () => {
  const { LINES, PACKS } = await import('../scripts/voicepack.mjs');
  assert.deepEqual(filesOf(product('solumi_winter_voice')), LINES.map((l) => l.file));
  // A voice pack whose files_json is empty has no fixed lines (a per-order pack, e.g. a name voice made after
  // payment), so it has nothing in PACKS; every pack that sells fixed files must have its lines there.
  const voicePacks = products.filter((p) => p.kind === 'voice_pack' && filesOf(p).length > 0).map((p) => p.id).sort();
  assert.deepEqual(PACKS.map((p) => p.id).sort(), voicePacks, 'every seed voice pack with files has its lines in PACKS');
  const want = {
    solumi_winter_voice: ['en', 'en', 'ja', 'ja', 'ko', 'ko'],
    solumi_morning_voice: ['en', 'en', 'ja', 'ja', 'ko', 'ko'],
    solumi_birthday_voice: ['en', 'ja', 'ko'],
  };
  for (const pack of PACKS) {
    assert.deepEqual(filesOf(product(pack.id)), pack.lines.map((l) => l.file), pack.id);
    assert.deepEqual(pack.lines.map((l) => l.lang).sort(), want[pack.id], pack.id);
    for (const l of pack.lines) {
      const f = join(PRIVATE, pack.id, l.file);
      const head = readFileSync(f).subarray(0, 3);
      assert.ok(head.toString('latin1') === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0), `${pack.id}/${l.file} is an MP3`);
      const s = seconds(f);
      assert.ok(s >= 3 && s <= 12, `${pack.id}/${l.file} is ${s.toFixed(2)} s (want 3–12)`);
    }
    // the free preview is a short MP3 and is not one of the pack's files byte for byte (checked above)
    assert.equal(product(pack.id).preview_url, `/img/products/${pack.id}-preview.mp3`);
    const prev = publicFile(product(pack.id).preview_url);
    const ps = seconds(prev);
    assert.ok(ps >= 2 && ps <= 12, `${pack.id} preview is ${ps.toFixed(2)} s`);
    // made from its previewFrom line: the whole line, or (previewCutAfter) only the part before a pause
    const src = seconds(join(PRIVATE, pack.id, pack.previewFrom));
    if (pack.previewCutAfter) {
      assert.ok(ps > pack.previewCutAfter && ps < src - 1, `${pack.id} preview ${ps.toFixed(2)} s is a part of ${pack.previewFrom} (${src.toFixed(2)} s)`);
    } else {
      assert.ok(Math.abs(ps - src) < 0.15, `${pack.id} preview ${ps.toFixed(2)} s is the whole ${pack.previewFrom} (${src.toFixed(2)} s)`);
    }
  }
  // the morning sample is the cheer line, which does not hang on how the name sounds (ko-1 says it); birthday gives only a part
  assert.equal(PACKS.find((p) => p.id === 'solumi_morning_voice').previewFrom, 'ko-2.mp3');
  assert.ok(PACKS.find((p) => p.id === 'solumi_birthday_voice').previewCutAfter > 0);
});

test('made-to-order name voice (Task F1): no files in the seed or in put-files, a 2–12 s MP3 preview with an example name', { skip: !FFPROBE && 'ffprobe not found' }, async () => {
  const p = product('solumi_name_voice');
  assert.equal(p.kind, 'voice_pack');
  assert.deepEqual(filesOf(p), [], 'its file is made per order after payment (KV files/solumi_name_voice/<orderId>.mp3)');
  const { planUploads } = await import('../scripts/put-files.mjs');
  assert.ok(!planUploads(seed, ROOT).some((u) => u.key.startsWith('files/solumi_name_voice/')));
  assert.equal(p.preview_url, '/img/products/solumi_name_voice-preview.mp3');
  const prev = publicFile(p.preview_url);
  const head = readFileSync(prev).subarray(0, 3);
  assert.ok(head.toString('latin1') === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0), 'an MP3');
  const ps = seconds(prev);
  assert.ok(ps >= 2 && ps <= 12, `preview is ${ps.toFixed(2)} s`);
  const { EXAMPLE_NAMES, MIN_S, MAX_S } = await import('../scripts/products/name-voice.mjs');
  assert.deepEqual(EXAMPLE_NAMES, { ko: '민지', en: 'Alex', ja: 'ゆい' });
  assert.deepEqual([MIN_S, MAX_S], [2, 12]);
});

test('wallpapers are the size their names say; collection is 4 JPEG illustrations + a PNG card', { skip: NO_PRIVATE }, () => {
  for (const p of products.filter((x) => x.kind === 'wallpaper')) {
    const names = filesOf(p);
    assert.equal(names.length, 2, `${p.id}: desktop + phone`);
    for (const name of names) {
      const m = name.match(/-(\d+)x(\d+)\.jpg$/);
      assert.ok(m, `${p.id}/${name} carries its size`);
      const s = imageSize(join(PRIVATE, p.id, name));
      assert.deepEqual([s.type, s.width, s.height], ['jpeg', Number(m[1]), Number(m[2])], `${p.id}/${name}`);
    }
  }
  const col = join(PRIVATE, 'solumi_collection');
  const names = filesOf(product('solumi_collection'));
  assert.deepEqual(names, ['01.jpg', '02.jpg', '03.jpg', '04.jpg', 'message.png']);
  for (const name of names) {
    const s = imageSize(join(col, name));
    assert.equal(s.type, name.endsWith('.png') ? 'png' : 'jpeg', name);
    assert.ok(Math.max(s.width, s.height) >= 1000, `${name} is full size (${s.width}×${s.height})`);
  }
});

test('sticker pack: 8 messenger stickers, 512×512 RGBA PNG with a transparent background', { skip: NO_PRIVATE }, () => {
  const names = filesOf(product('solumi_sticker_pack'));
  assert.equal(names.length, 8);
  for (const name of names) {
    assert.match(name, /^sticker-0[1-8]-[a-z]+\.png$/);
    const png = pngAlpha(join(PRIVATE, 'solumi_sticker_pack', name));
    assert.deepEqual([png.width, png.height], [512, 512], name);
    const edge = [[0, 0], [511, 0], [0, 511], [511, 511], [256, 0], [0, 256], [511, 256], [256, 511]];
    assert.deepEqual(edge.map(([x, y]) => png.alpha(x, y)), edge.map(() => 0), `${name}: corners and edge midpoints are transparent`);
    assert.equal(png.alpha(256, 256), 255, `${name}: the face in the middle is opaque`);
  }
});

test('profile icons: 6 square 1024×1024 JPEGs; starlight art: 3 full-size 2:3 JPEG illustrations', { skip: NO_PRIVATE }, () => {
  const icons = filesOf(product('solumi_icon_set'));
  assert.equal(icons.length, 6);
  for (const name of icons) {
    const s = imageSize(join(PRIVATE, 'solumi_icon_set', name));
    assert.deepEqual([s.type, s.width, s.height], ['jpeg', 1024, 1024], name);
  }
  assert.deepEqual(filesOf(product('solumi_starlight_art')), ['01.jpg', '02.jpg', '03.jpg']);
  for (const name of filesOf(product('solumi_starlight_art'))) {
    const s = imageSize(join(PRIVATE, 'solumi_starlight_art', name));
    assert.deepEqual([s.type, s.width, s.height], ['jpeg', 1024, 1536], name);
  }
});

test('image previews are low-res JPEGs (long side ≤ 1280)', () => {
  for (const p of products) {
    const urls = [`/img/products/${p.id}.jpg`];
    if (/\.jpe?g$/.test(p.preview_url)) urls.push(p.preview_url);
    for (const url of urls) {
      const s = imageSize(publicFile(url));
      assert.equal(s.type, 'jpeg', url);
      assert.ok(Math.max(s.width, s.height) <= 1280, `${url} is ${s.width}×${s.height}`);
    }
  }
});

test('put-files plans one KV key files/<productId>/<name> per seed file, from assets-private/', async () => {
  const { planUploads } = await import('../scripts/put-files.mjs');
  const plan = planUploads(seed, ROOT);
  assert.deepEqual(plan.map((u) => u.key), originals().map((o) => `files/${o.id}/${o.name}`));
  assert.deepEqual(plan.map((u) => u.path), originals().map((o) => o.path));
  for (const u of plan) assert.match(u.contentType, /^(audio\/mpeg|image\/jpeg|image\/png)$/, u.key);
});

test('put-files: --local writes to the 4400 dev state, --remote never carries --local', async () => {
  const { kvPutArgs } = await import('../scripts/put-files.mjs');
  const u = { key: 'files/solumi_wallpaper/desktop-2560x1440.jpg', path: '/x/desktop-2560x1440.jpg', contentType: 'image/jpeg' };
  const local = kvPutArgs(u, { mode: 'local' });
  assert.deepEqual(local.slice(0, 10), ['wrangler', 'kv', 'key', 'put', '--binding', 'FILES', '--local', '--persist-to', '.wrangler/state-4400', u.key]);
  assert.deepEqual(local.slice(10, 12), ['--path', u.path]);
  assert.deepEqual(kvPutArgs(u, { mode: 'local', persistTo: '.wrangler/state-4401' }).slice(7, 9), ['--persist-to', '.wrangler/state-4401']);
  const remote = kvPutArgs(u, { mode: 'remote' });
  assert.ok(remote.includes('--remote') && !remote.includes('--local') && !remote.includes('--persist-to'));
  assert.throws(() => kvPutArgs(u, { mode: 'prod' }));
});
