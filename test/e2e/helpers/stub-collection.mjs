// Stand-in for the Task 4 Worker API, for test/e2e/collection.spec.mjs while the real server is being built
// (ruling R24). It serves public/ as static files plus contract-shaped fakes of:
//   GET  /api/config                       {cluster:'devnet', mint, symbol:'tUSDC', decimals:6, platform}
//   POST /api/auth/nonce {wallet}          {message}  (SIWS-style text with a nonce)
//   POST /api/auth/verify {wallet, message, signature}   checks the Ed25519 signature with @solana/kit → sl_sess cookie
//   POST /api/auth/logout
//   GET  /api/me                           {wallet, dailyLimitUnits, spentTodayUnits} | 401 {error, code:'login_required'}
//   GET  /api/collection                   [{product, orderId, amountUnits, signature, explorer, paidAt, files:[{name, url}]}]
//   GET  /api/files/:productId/:name       401 login_required · 403 not_owner · 404 no_file · 404 file_missing
//   HEAD /api/files/:productId/:name       the same status and headers, no body (the Worker answers HEAD like GET)
// Shapes, error codes and their order follow src/worker/collection.js + session.js (re-read 12-07 19:2x, Task I10):
// product = {id, kind, characterId, characterSlug, characterName, title:{ko,en,ja}, desc:{…}, priceUnits, previewUrl},
// paidAt = unix ms. POSTs need a same-site Origin, like the real Worker.
// File replies copy the Worker's headers: ownership is checked first (a product it does not know or the wallet does not
// own → 403 not_owner, never a 404 that tells which names exist), ?download=1 → attachment, cache-control
// "private, max-age=3600" + vary cookie (the browser keeps a file for an hour, so a language switch does not download it
// again), CSP sandbox + nosniff. API errors are JSON with no-store, like http.js.
//
// File bytes: paid originals stay in assets-private/ (never copied anywhere). Pictures are answered with a public
// preview picture from public/; each voice track with a generated tone of its own length (1.5 s, 1.9 s, … by its place in
// files_json), so a test can tell which file a track row played. Product rows come from seed/solumi.json (files_json =
// the real file names and track count).
//
// Stub-only control (absent on the real server, so the spec can tell which one it talks to):
//   GET  /__stub/state                     {owned, fail, listFail, fileHits, headHits}
//   POST /__stub/state {owned?, fail?, listFail?, resetHits?, dropSessions?}
//        owned = product ids every signed-in wallet owns (default: all three Solumi products)
//        fail  = {"<productId>/<name>": n} → the next n GETs of that file answer 404 file_missing (n ≥ 999 = always);
//                a HEAD answers 404 while n > 0 and does not use one up
//        listFail = n → the next n GET /api/collection answer 500 server_error (the Worker's answer to a crash)
//        fileHits / headHits = GET / HEAD requests per "<productId>/<name>" since the last resetHits
//        dropSessions = true → every sl_sess cookie stops working (an expired session)
//
// Run alone:  node test/e2e/helpers/stub-collection.mjs [port]     (default 4402 — Task 10's port; Ctrl-C stops)
// startStub({appJs}) / STUB_APP_JS=<file>: serve that bundle as /app.js instead of public/app.js (e.g. a bundle built
// elsewhere, so a check never has to overwrite the shared public/app.js).
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getBase58Decoder, getBase64Encoder, getPublicKeyFromAddress, getUtf8Encoder, verifySignature } from '@solana/kit';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const seed = JSON.parse(readFileSync(join(ROOT, 'seed', 'solumi.json'), 'utf8'));
const PRODUCTS = new Map(seed.products.map((p) => [p.id, p]));
const filesOf = (p) => (Array.isArray(p.files_json) ? p.files_json : JSON.parse(p.files_json || '[]'));

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.json': 'application/json', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
};

/** A mono 16-bit WAV tone: seconds long, quiet, at hz. */
export function toneWav(seconds, hz = 440, rate = 22050) {
  const n = Math.round(seconds * rate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i += 1) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 2400), 44 + i * 2);
  return buf;
}
/** Voice track i (its place in files_json) → a tone 1.5 s + 0.4 s × i long: every track has its own length. */
export const trackSeconds = (i) => 1.5 + 0.4 * i;
const TONES = new Map();
const toneFor = (i) => {
  if (!TONES.has(i)) TONES.set(i, toneWav(trackSeconds(i), 330 + 55 * i));
  return TONES.get(i);
};

/** Which public file stands in for each paid picture (by product kind and position). */
const STAND_IN = {
  wallpaper: (name) => (/phone|mobile|portrait/i.test(name) ? 'img/solumi/idle.jpg' : 'img/solumi/room.jpg'),
  collection: (name, i) => (/message|card/i.test(name)
    ? 'img/products/solumi_collection.jpg'
    : ['img/solumi/hello.jpg', 'img/solumi/happy.jpg', 'img/solumi/thanks.jpg', 'img/solumi/thinking.jpg'][i % 4]),
};
/** The bytes and type the stub sends for a paid file. */
async function fileBody(product, name) {
  const i = filesOf(product).indexOf(name);
  if (product.kind === 'voice_pack') return { data: toneFor(i), type: 'audio/wav' };
  const file = join(PUBLIC, (STAND_IN[product.kind] || (() => 'img/solumi/idle.jpg'))(name, i));
  return { data: await readFile(file), type: TYPES[extname(file)] || 'application/octet-stream' };
}

/** The product as GET /api/collection sends it (src/worker/collection.js). */
function productView(p) {
  return {
    id: p.id,
    kind: p.kind,
    characterId: p.character_id,
    characterSlug: 'solumi',
    characterName: { ko: '솔루미', en: 'Solumi', ja: 'ソルミ' },
    title: { ko: p.title_ko, en: p.title_en, ja: p.title_ja },
    desc: { ko: p.desc_ko, en: p.desc_en, ja: p.desc_ja },
    priceUnits: p.price_units,
    previewUrl: p.preview_url,
  };
}

/** A deterministic fake base58 tx signature (64 bytes) for a wallet + product. */
function fakeSignature(wallet, productId) {
  const a = createHash('sha512').update(`sig:${wallet}:${productId}`).digest();
  return getBase58Decoder().decode(new Uint8Array(a));
}

// paidAt: unix ms, newest first in the list (2026-12-07 15:42 / 15:20 / 14:58 KST)
const PAID_AT = { solumi_winter_voice: Date.UTC(2026, 11, 7, 6, 42), solumi_collection: Date.UTC(2026, 11, 7, 6, 20), solumi_wallpaper: Date.UTC(2026, 11, 7, 5, 58) };

export async function startStub({ port = 4402, host = '127.0.0.1', quiet = true, appJs = process.env.STUB_APP_JS || null } = {}) {
  const state = {
    owned: ['solumi_winter_voice', 'solumi_wallpaper', 'solumi_collection'],
    fail: {},
    listFail: 0,
    fileHits: {},
    headHits: {},
  };
  const nonces = new Map(); // wallet → message
  const sessions = new Map(); // token → wallet
  const log = [];

  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };
  const readBody = (req) => new Promise((resolve) => {
    let s = '';
    req.on('data', (c) => { s += c; });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { resolve(null); } });
  });
  const cookieWallet = (req) => {
    const m = /(?:^|;\s*)sl_sess=([^;]+)/.exec(req.headers.cookie || '');
    return m ? sessions.get(m[1]) ?? null : null;
  };

  function collectionFor(wallet) {
    return state.owned
      .filter((id) => PRODUCTS.has(id))
      .map((id) => {
        const p = PRODUCTS.get(id);
        const signature = fakeSignature(wallet, id);
        return {
          product: productView(p),
          orderId: `ord_${createHash('sha256').update(`${wallet}:${id}`).digest('hex').slice(0, 20)}`,
          amountUnits: p.price_units,
          signature,
          explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
          paidAt: PAID_AT[id] ?? Date.UTC(2026, 11, 7, 5, 0),
          files: filesOf(p).map((name) => ({ name, url: `/api/files/${encodeURIComponent(id)}/${encodeURIComponent(name)}` })),
        };
      })
      .sort((a, b) => b.paidAt - a.paidAt);
  }

  async function api(req, res, url) {
    const path = url.pathname;
    log.push(`${req.method} ${path}`);
    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (origin && origin !== `http://${req.headers.host}`) return json(res, 403, { error: 'cross-site request', code: 'bad_origin' });
    }
    if (path === '/api/config' && req.method === 'GET') {
      return json(res, 200, { cluster: 'devnet', mint: '', symbol: 'tUSDC', decimals: 6, platform: '', label: 'test USDC · devnet' });
    }
    if (path === '/api/me' && req.method === 'GET') {
      const wallet = cookieWallet(req);
      return wallet
        ? json(res, 200, { wallet, dailyLimitUnits: 20000000, spentTodayUnits: 0 })
        : json(res, 401, { error: 'sign in with your wallet first', code: 'login_required' });
    }
    if (path === '/api/auth/nonce' && req.method === 'POST') {
      const b = await readBody(req);
      if (!b?.wallet) return json(res, 400, { error: 'wallet missing', code: 'bad_request' });
      const message = `${req.headers.host} wants you to sign in with your Solana account:\n${b.wallet}\n\n`
        + `Sign in to Solive (devnet demo).\n\nURI: http://${req.headers.host}\nVersion: 1\nChain ID: devnet\n`
        + `Nonce: ${randomBytes(8).toString('hex')}\nIssued At: ${new Date().toISOString()}`;
      nonces.set(b.wallet, message);
      return json(res, 200, { message });
    }
    if (path === '/api/auth/verify' && req.method === 'POST') {
      const b = await readBody(req);
      let ok = false;
      try {
        ok = !!b && nonces.get(b.wallet) === b.message && await verifySignature(
          await getPublicKeyFromAddress(b.wallet), getBase64Encoder().encode(b.signature), getUtf8Encoder().encode(b.message));
      } catch { ok = false; }
      log.push(`verify ${ok ? 'OK' : 'BAD'}`);
      if (!ok) return json(res, 401, { error: 'bad signature', code: 'nonce_invalid' });
      nonces.delete(b.wallet);
      const token = randomBytes(18).toString('base64url');
      sessions.set(token, b.wallet);
      return json(res, 200, { wallet: b.wallet }, { 'set-cookie': `sl_sess=${token}; Path=/; HttpOnly; SameSite=Lax` });
    }
    if (path === '/api/auth/logout' && req.method === 'POST') {
      const m = /(?:^|;\s*)sl_sess=([^;]+)/.exec(req.headers.cookie || '');
      if (m) sessions.delete(m[1]);
      return json(res, 200, { ok: true }, { 'set-cookie': 'sl_sess=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' });
    }
    if (path === '/api/collection' && req.method === 'GET') {
      const wallet = cookieWallet(req);
      if (!wallet) return json(res, 401, { error: 'sign in with your wallet first', code: 'login_required' });
      if (state.listFail > 0) {
        state.listFail -= 1;
        return json(res, 500, { error: 'something went wrong; try again', code: 'server_error' });
      }
      return json(res, 200, collectionFor(wallet));
    }
    const fm = /^\/api\/files\/([^/]+)\/([^/]+)$/.exec(path);
    if (fm && (req.method === 'GET' || req.method === 'HEAD')) {
      const head = req.method === 'HEAD';
      const productId = decodeURIComponent(fm[1]);
      const name = decodeURIComponent(fm[2]);
      const key = `${productId}/${name}`;
      const hits = head ? state.headHits : state.fileHits;
      hits[key] = (hits[key] || 0) + 1;
      // like the Worker's router: a HEAD gets the GET answer's status and headers, without the body
      const answer = (status, body) => {
        if (!head) return json(res, status, body);
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        return res.end();
      };
      const wallet = cookieWallet(req);
      if (!wallet) return answer(401, { error: 'sign in with your wallet first', code: 'login_required' });
      const p = PRODUCTS.get(productId);
      // the Worker checks ownership first: an unknown product looks the same as one the wallet does not own
      if (!p || !state.owned.includes(productId)) return answer(403, { error: 'only the owner of this product can download it', code: 'not_owner' });
      if (!filesOf(p).includes(name)) return answer(404, { error: 'no such file in this product', code: 'no_file' });
      if (state.fail[key] > 0) {
        if (!head && state.fail[key] < 999) state.fail[key] -= 1;
        log.push(`404 ${req.method} ${key}`);
        return answer(404, { error: 'the file could not be delivered; try again later', code: 'file_missing' });
      }
      const { data, type } = await fileBody(p, name);
      const download = url.searchParams.get('download') === '1';
      const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
      res.writeHead(200, {
        'content-type': type,
        'content-length': String(data.length),
        'content-disposition': `${download ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        'cache-control': 'private, max-age=3600',
        vary: 'cookie',
        'content-security-policy': "sandbox; default-src 'none'",
        'x-content-type-options': 'nosniff',
      });
      return res.end(head ? undefined : data);
    }
    return json(res, 404, { error: 'not found', code: 'not_found' });
  }

  async function control(req, res) {
    if (req.method === 'POST') {
      const b = (await readBody(req)) || {};
      if (Array.isArray(b.owned)) state.owned = b.owned.filter((id) => PRODUCTS.has(id));
      if (b.fail && typeof b.fail === 'object') state.fail = { ...b.fail };
      if (Number.isInteger(b.listFail) && b.listFail >= 0) state.listFail = b.listFail;
      if (b.resetHits) {
        state.fileHits = {};
        state.headHits = {};
      }
      if (b.dropSessions) sessions.clear();
    }
    return json(res, 200, { owned: state.owned, fail: state.fail, listFail: state.listFail, fileHits: state.fileHits, headHits: state.headHits });
  }

  async function serveStatic(req, res, url) {
    let rel;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400);
      return res.end();
    }
    const file = rel === '/app.js' && appJs ? appJs : normalize(join(PUBLIC, rel === '/' ? 'index.html' : rel));
    if (file !== appJs && !file.startsWith(PUBLIC + sep)) {
      res.writeHead(403);
      return res.end();
    }
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      return res.end(data);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('not found');
    }
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const run = url.pathname.startsWith('/api/') ? api(req, res, url)
      : url.pathname === '/__stub/state' ? control(req, res)
        : serveStatic(req, res, url);
    run.catch((e) => {
      if (!quiet) console.error(e);
      if (!res.headersSent) json(res, 500, { error: 'stub error', code: 'internal' });
      else res.end();
    });
  });
  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const addr = server.address();
  return {
    url: `http://${host}:${addr.port}`,
    log,
    state,
    close: () => new Promise((resolve) => {
      for (const s of sockets) s.destroy();
      server.close(() => resolve());
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] || 4402);
  const stub = await startStub({ port, quiet: false });
  console.log(`collection stub on ${stub.url} (Ctrl-C to stop)`);
  const stop = () => stub.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
