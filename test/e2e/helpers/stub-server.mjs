// Stand-in API server for the room e2e (ruling R24: the screens are built before the Task 4·5 Worker).
// Serves public/ and fake /api/* routes in the shapes of task-4-brief.md / task-5-brief.md and rulings R18–R22:
//   GET  /api/config · /api/me · /api/characters/:slug · /api/collection · /api/orders/:id
//   POST /api/auth/nonce|verify|logout · /api/chat (text/plain stream) · /api/stt · /api/tts · /api/faucet
//   POST /api/orders · /api/orders/:id/submit · /api/orders/:id/cancel
// Orders are real transactions from Task 3's buildOrderTx (fake RPC, throwaway devnet-shaped keys and mint), and the
// wallet's signed bytes are checked with Task 3's acceptSignedTx — so the demo wallet, the page and the payment code
// meet for real; only the chain is missing (paid = accepted signature, no network).
// Test controls (stub only): POST /__stub/mode {submit:'paid'|'submitted', pollsBeforePaid}, GET /__stub/log.
// Same codes as the Worker: 401 login_required, 409 open_order per wallet + product (created or submitted),
// faucet 200 {status:'confirmed', signature, explorer, amountUnits}.
// Matched to the real Worker on 4401 (Task I9): the daily limit counts today's paid AND open orders (orders.js
// `spent.paid + spent.open`), PUT /api/me/limit, /api/me spentTodayUnits = paid only, x-chat-left / x-tts-model
// headers, tts markers stripped before the empty check, Scribe's transcript ends with "。", config `label`,
// character createdAt in ms. /api/stt logs the room's ?hint= (R38, R3).
//
//   node test/e2e/helpers/stub-server.mjs            → http://127.0.0.1:4401 (STUB_PORT to change)
//   import { startStub } from './helpers/stub-server.mjs'; const stub = await startStub(); … await stub.close();

import http from 'node:http';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generateKeyPairSigner, getBase58Decoder, getBase64Encoder, getPublicKeyFromAddress, getUtf8Encoder, verifySignature,
} from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { acceptSignedTx, buildOrderTx } from '../../../src/worker/solana/pay.js';
import { splitUnits } from '../../../src/shared/money.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.webp': 'image/webp',
  '.mp3': 'audio/mpeg', '.ico': 'image/x-icon',
};
const DAILY_LIMIT = 20_000_000; // users.daily_limit_units default (migrations/0001_init.sql)
const MAX_LIMIT_UNITS = 1_000_000_000; // src/worker/session.js
const FAUCET_UNITS = 20_000_000;

const b58 = getBase58Decoder();
const fakeSig = () => b58.decode(randomBytes(64));
const explorer = (sig) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

function detectLang(s) {
  if (/[぀-ヿ]/.test(s)) return 'ja';
  if (/[가-힣]/.test(s)) return 'ko';
  if (/[一-鿿]/.test(s)) return 'ja';
  return 'en';
}

// Canned replies in the shape the real model gives after Task 5's cardFilter (markers may arrive split).
const REPLIES = {
  voice: {
    ja: '冬のボイスパックですね！[[mood:happy]]韓国語・英語・日本語で、冬のあいさつや応援を六本収録しました。[[card:solumi_winter_voice]]試聴もできますよ。',
    ko: '겨울 보이스팩이요! [[mood:happy]] 한국어·영어·일본어로 겨울 인사와 응원을 여섯 개 담았어요. [[card:solumi_winter_voice]] 미리듣기도 할 수 있어요.',
    en: 'The winter voice pack! [[mood:happy]] Six lines of winter greetings and cheer in Korean, English and Japanese. [[card:solumi_winter_voice]] You can play a preview, too.',
  },
  wallpaper: {
    ja: 'お部屋に飾る壁紙もありますよ。[[card:solumi_wallpaper]]PC用とスマホ用の二枚です。',
    ko: '배경화면도 있어요. [[card:solumi_wallpaper]] PC용과 휴대폰용 두 장이에요.',
    en: 'There is a wallpaper, too. [[card:solumi_wallpaper]] One for desktop and one for your phone.',
  },
  other: {
    ja: 'いいですね、今夜は星がとてもきれいです。[[mood:happy]]何でも話してくださいね。',
    ko: '좋아요, 오늘 밤은 별이 유난히 반짝여요. [[mood:happy]] 무슨 이야기든 들려줘요.',
    en: 'Lovely — the stars are extra bright tonight. [[mood:happy]] Tell me anything.',
  },
};

function pickReply(text, lang) {
  const topic = /冬|ボイス|voice|winter|보이스|겨울|목소리/i.test(text) ? 'voice'
    : /壁紙|wallpaper|배경/i.test(text) ? 'wallpaper' : 'other';
  return REPLIES[topic][lang] || REPLIES[topic].en;
}

/** Split a reply into small chunks, cutting through markers on purpose. */
function chunks(text) {
  const out = [];
  for (let i = 0; i < text.length;) {
    const n = 3 + ((i * 7) % 5);
    out.push(text.slice(i, i + n));
    i += n;
  }
  return out;
}

function meanVolume(file) {
  return new Promise((resolve) => {
    execFile(FFMPEG, ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { timeout: 15_000 }, (err, _o, stderr) => {
      const m = String(stderr || '').match(/mean_volume:\s*(-?[\d.]+) dB/);
      resolve(m ? Number(m[1]) : null);
    });
  });
}

export async function startStub({ port = Number(process.env.STUB_PORT || 4401), host = '127.0.0.1' } = {}) {
  const seed = JSON.parse(await readFile(join(ROOT, 'seed/solumi.json'), 'utf8'));
  const ttsMp3 = await readFile(join(FIXTURES, 'tts-stub.mp3'));
  const platform = await generateKeyPairSigner();
  const wallets = { creatorOriginal: (await generateKeyPairSigner()).address, creatorVoice: (await generateKeyPairSigner()).address, platform: platform.address };
  const mint = (await generateKeyPairSigner()).address;
  const fill = (s) => String(s).replace(/\$\{(\w+)\}/g, (_, k) => wallets[k] ?? '');
  const creators = new Map(seed.creators.map((c) => [c.id, { ...c, wallet: fill(c.wallet) }]));
  const products = new Map(seed.products.map((p) => [p.id, p]));
  const splitsOf = (pid) => seed.splits.filter((s) => s.product_id === pid);

  const log = [];
  const mode = { submit: 'paid', pollsBeforePaid: 2 };
  let chatsToday = 0;
  const ttsModel = (res) => res.setHeader('x-tts-model', 'stub');
  const nonces = new Map();
  const sessions = new Map(); // cookie token → wallet
  const accounts = new Map(); // wallet → {balance, spent, faucet, owned:Set}
  const orders = new Map();
  const account = (w) => {
    if (!accounts.has(w)) accounts.set(w, { balance: 0, spent: 0, limit: DAILY_LIMIT, faucet: false, owned: new Map() });
    return accounts.get(w);
  };
  const fakeRpc = {
    getAccountInfo: () => ({ send: async () => ({ value: { owner: TOKEN_PROGRAM_ADDRESS } }) }),
    getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash: b58.decode(randomBytes(32)), lastValidBlockHeight: 1000n } }) }),
  };

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };
  const fail = (res, status, code, extra = {}) => send(res, status, { error: code, code, ...extra });
  const readBody = (req, limit = 2_000_000) => new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('too big'), { tooBig: true })); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
  const json = async (req) => { const b = await readBody(req); return b.length ? JSON.parse(b.toString('utf8')) : {}; };
  const cookieWallet = (req) => {
    const m = String(req.headers.cookie || '').match(/(?:^|;\s*)sl_sess=([^;]+)/);
    return m ? sessions.get(m[1]) ?? null : null;
  };
  const filesOf = (p) => (Array.isArray(p.files_json) ? p.files_json : JSON.parse(p.files_json || '[]')).map(String);
  const names = (row, base) => ({ ko: row[`${base}_ko`] ?? null, en: row[`${base}_en`] ?? null, ja: row[`${base}_ja`] ?? null });
  // same shape as src/worker/index.js characterView / productView (camelCase, names as {ko, en, ja})
  const characterBody = () => {
    const c = seed.characters[0];
    return {
      character: {
        id: c.id, slug: c.slug, name: names(c, 'name'), tagline: c.tagline, world: c.world, personality: c.personality,
        speechStyle: c.speech_style, voiceKey: c.voice_key, renderer: c.renderer, imageKey: c.image_key, listed: c.listed === 1,
        ownerWallet: fill(c.owner_wallet), createdAt: Date.parse('2026-12-07T00:00:00.000Z'), // ms, like D1 created_at
      },
      products: seed.products.filter((p) => p.active).map((p) => ({
        id: p.id, characterId: p.character_id, kind: p.kind, title: names(p, 'title'), desc: names(p, 'desc'),
        priceUnits: p.price_units, previewUrl: p.preview_url, fileCount: filesOf(p).length,
        splits: splitsOf(p.id).map((s) => ({ role: s.role, name: creators.get(s.creator_id)?.name ?? '', bps: s.bps })),
      })),
    };
  };
  const payoutsOf = (p) => {
    const rows = splitsOf(p.id);
    return splitUnits(p.price_units, rows.map((s, i) => ({ key: i, bps: s.bps }))).map((part) => {
      const s = rows[part.key];
      const cr = creators.get(s.creator_id);
      return { role: s.role, name: cr.name, wallet: cr.wallet, units: part.units };
    });
  };
  // same shape as src/worker/orders.js orderView: summary in `order`, signing context while `created`
  const orderView = (o) => {
    const summary = { id: o.id, status: o.status, productId: o.productId, amountUnits: o.amountUnits, expiresAt: o.expiresAt, createdAt: o.createdAt };
    if (o.status === 'paid') Object.assign(summary, { signature: o.signature, explorer: explorer(o.signature) });
    if (['failed', 'expired', 'cancelled'].includes(o.status)) summary.code = o.code || o.status;
    const p = products.get(o.productId);
    const view = {
      order: summary, orderId: o.id, amountUnits: o.amountUnits, expiresAt: o.expiresAt, title: o.title,
      titles: { ko: p.title_ko, en: p.title_en, ja: p.title_ja },
      payouts: o.payouts.map((x) => ({ role: x.role, name: x.name, wallet: x.wallet, units: x.units })),
    };
    if (o.status === 'created') view.txB64 = o.txB64;
    return view;
  };
  const submitResult = (res, o) => {
    if (o.status === 'paid') return send(res, 200, { status: 'paid', signature: o.signature, explorer: explorer(o.signature) });
    if (o.status === 'submitted') return send(res, 202, { status: 'submitted', signature: o.signature });
    if (o.status === 'created') return send(res, 409, { status: 'created', code: 'not_submitted', error: 'not submitted' });
    return send(res, 200, { status: o.status, code: o.code || o.status });
  };
  const expireStale = (w) => {
    for (const o of orders.values()) if (o.wallet === w && o.status === 'created' && Date.now() > o.expiresAt) o.status = 'expired';
  };
  // like src/worker/db.js spentSince: today's paid + still-open (created / submitted) orders
  const openUnits = (w) => [...orders.values()]
    .filter((o) => o.wallet === w && (o.status === 'created' || o.status === 'submitted'))
    .reduce((n, o) => n + o.amountUnits, 0);
  const markPaid = (o) => {
    const a = account(o.wallet);
    o.status = 'paid';
    a.balance -= o.amountUnits;
    a.spent += o.amountUnits;
    a.owned.set(o.productId, o);
  };

  async function api(req, res, url) {
    const path = url.pathname;
    const entry = { method: req.method, path };
    log.push(entry);
    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (origin && origin !== `http://${req.headers.host}`) return fail(res, 403, 'bad_origin');
    }
    const who = cookieWallet(req);

    if (path === '/api/config' && req.method === 'GET') return send(res, 200, { cluster: 'devnet', mint, symbol: 'tUSDC', decimals: 6, platform: platform.address, label: 'test USDC · devnet' });

    if (path === '/api/auth/nonce' && req.method === 'POST') {
      const b = await json(req);
      const message = `${req.headers.host} wants you to sign in with your Solana account:\n${b.wallet}\n\nSign in to Solive (devnet demo).\n\nURI: http://${req.headers.host}\nVersion: 1\nChain ID: devnet\nNonce: ${randomBytes(8).toString('hex')}\nIssued At: ${new Date().toISOString()}`;
      nonces.set(b.wallet, message);
      return send(res, 200, { message });
    }
    if (path === '/api/auth/verify' && req.method === 'POST') {
      const b = await json(req);
      let ok = false;
      try {
        ok = nonces.get(b.wallet) === b.message
          && await verifySignature(await getPublicKeyFromAddress(b.wallet), getBase64Encoder().encode(b.signature), getUtf8Encoder().encode(b.message));
      } catch { ok = false; }
      nonces.delete(b.wallet);
      entry.verified = ok;
      if (!ok) return fail(res, 401, 'bad_signature');
      const token = randomBytes(18).toString('hex');
      sessions.set(token, b.wallet);
      return send(res, 200, { wallet: b.wallet }, { 'set-cookie': `sl_sess=${token}; Path=/; HttpOnly; SameSite=Lax` });
    }
    if (path === '/api/auth/logout' && req.method === 'POST') {
      return send(res, 200, { ok: true }, { 'set-cookie': 'sl_sess=; Path=/; Max-Age=0' });
    }
    if (path === '/api/me' && req.method === 'GET') {
      if (!who) return fail(res, 401, 'login_required');
      const a = account(who);
      return send(res, 200, { wallet: who, dailyLimitUnits: a.limit, spentTodayUnits: a.spent }); // paid only, like meBody
    }
    if (path === '/api/me/limit' && req.method === 'PUT') {
      if (!who) return fail(res, 401, 'login_required');
      const { dailyLimitUnits: v } = await json(req);
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0 || v > MAX_LIMIT_UNITS) {
        return fail(res, 400, 'bad_limit');
      }
      const a = account(who);
      a.limit = v;
      return send(res, 200, { wallet: who, dailyLimitUnits: a.limit, spentTodayUnits: a.spent, limitKind: 'server' });
    }

    const ch = path.match(/^\/api\/characters\/([^/]+)$/);
    if (ch && req.method === 'GET') {
      if (decodeURIComponent(ch[1]) !== seed.characters[0].slug) return fail(res, 404, 'no_character');
      return send(res, 200, characterBody());
    }

    if (path === '/api/chat' && req.method === 'POST') {
      const b = await json(req);
      const last = [...(b.messages || [])].reverse().find((m) => m.role === 'user')?.text || '';
      const lang = ['ko', 'en', 'ja'].includes(b.lang) ? b.lang : detectLang(last);
      Object.assign(entry, { lang, last, turns: (b.messages || []).length, slug: b.characterSlug });
      if (b.characterSlug !== seed.characters[0].slug) return fail(res, 404, 'no_character');
      chatsToday += 1;
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-chat-left': String(Math.max(0, 40 - chatsToday)) });
      for (const piece of chunks(pickReply(last, lang))) {
        if (res.destroyed) return undefined;
        res.write(piece);
        await new Promise((r) => setTimeout(r, 35));
      }
      res.end();
      return undefined;
    }

    if (path === '/api/stt' && req.method === 'POST') {
      const type = String(req.headers['content-type'] || '');
      let body;
      try { body = await readBody(req, 1_500_000); } catch (e) { return fail(res, 413, 'too_large'); }
      // ?hint= = the talk language the room sends with a recording (R38, voice.js sttHint); logged so the e2e can see it
      Object.assign(entry, { type, bytes: body.length, hint: url.searchParams.get('hint') });
      if (!/^audio\/(webm|mp4)\b/.test(type)) return fail(res, 415, 'bad_audio');
      if (body.length < 500) return fail(res, 400, 'empty_audio');
      // how loud the uploaded recording is (proves the fake microphone reached MediaRecorder)
      const dir = await mkdtemp(join(tmpdir(), 'solive-stt-'));
      try {
        const f = join(dir, `rec.${type.includes('mp4') ? 'mp4' : 'webm'}`);
        await writeFile(f, body);
        entry.meanDb = await meanVolume(f);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      return send(res, 200, { text: '冬のボイスパックについて教えて。', lang: 'ja' }); // Scribe ends it with "。" (Task 5 real call)
    }

    if (path === '/api/tts' && req.method === 'POST') {
      const b = await json(req);
      Object.assign(entry, { lang: b.lang, text: b.text, slug: b.characterSlug });
      // same order as voice.js: length of what was sent, then markers out, then empty
      if (String(b.text || '').length > 400) return fail(res, 413, 'too_long');
      const text = String(b.text || '').replace(/\[\[[a-z]+:[^\]]*\]\]/g, '').replace(/\s+/g, ' ').trim();
      if (!text) return fail(res, 400, 'empty_text');
      const chars = Array.from(text);
      const step = 0.8 / chars.length;
      ttsModel(res);
      return send(res, 200, {
        audioB64: ttsMp3.toString('base64'),
        alignment: {
          characters: chars,
          character_start_times_seconds: chars.map((_, i) => +(i * step).toFixed(3)),
          character_end_times_seconds: chars.map((_, i) => +((i + 1) * step).toFixed(3)),
        },
      });
    }

    if (path === '/api/faucet' && req.method === 'POST') {
      if (!who) return fail(res, 401, 'login_required');
      const a = account(who);
      if (a.faucet) return fail(res, 429, 'faucet_used');
      a.faucet = true;
      a.balance += FAUCET_UNITS;
      const sig = fakeSig();
      return send(res, 200, { status: 'confirmed', signature: sig, explorer: explorer(sig), amountUnits: FAUCET_UNITS });
    }

    if (path === '/api/collection' && req.method === 'GET') {
      if (!who) return fail(res, 401, 'login_required');
      // same shape as src/worker/collection.js (file urls are not served by this stub)
      return send(res, 200, [...account(who).owned.values()].map((o) => {
        const p = products.get(o.productId);
        const c = seed.characters[0];
        return {
          product: {
            id: p.id, kind: p.kind, characterId: c.id, characterSlug: c.slug, characterName: names(c, 'name'),
            title: names(p, 'title'), desc: names(p, 'desc'), priceUnits: p.price_units, previewUrl: p.preview_url,
          },
          orderId: o.id, amountUnits: o.amountUnits, signature: o.signature, explorer: explorer(o.signature), paidAt: o.paidAt,
          files: filesOf(p).map((name) => ({ name, url: `/api/files/${p.id}/${encodeURIComponent(name)}` })),
        };
      }));
    }

    if (path === '/api/orders' && req.method === 'POST') {
      if (!who) return fail(res, 401, 'login_required');
      const b = await json(req);
      const p = products.get(b.productId);
      if (!p || !p.active) return fail(res, 404, 'no_product');
      const a = account(who);
      if (a.owned.has(p.id)) return fail(res, 409, 'owned');
      expireStale(who);
      // like the D1 index orders_one_open: one open order per wallet + product, `created` or already `submitted`
      // (a submitted one comes back without a tx: the page must only look it up, never sign again — R22)
      const open = [...orders.values()].find((o) => o.wallet === who && o.productId === p.id && (o.status === 'created' || o.status === 'submitted'));
      if (open) {
        entry.openOrder = open.status;
        return send(res, 409, { error: 'an order for this is already open', code: 'open_order', ...orderView(open) });
      }
      const used = a.spent + openUnits(who); // paid + open, like orders.js createOrderRoute
      if (used + p.price_units > a.limit) {
        return fail(res, 409, 'over_limit', { limitKind: 'server', limitUnits: a.limit, spentTodayUnits: used, amountUnits: p.price_units });
      }
      if (a.balance < p.price_units) return fail(res, 409, 'insufficient', { balanceUnits: a.balance, amountUnits: p.price_units, faucet: '/api/faucet' });
      const id = `ord_${randomBytes(9).toString('hex')}`;
      const payouts = payoutsOf(p);
      const built = await buildOrderTx({ rpc: fakeRpc, cfg: { mint, decimals: 6 }, platformSigner: platform, buyer: who, orderId: id, payouts });
      const lang = /^ja/i.test(String(req.headers['accept-language'] || '')) ? 'ja' : /^ko/i.test(String(req.headers['accept-language'] || '')) ? 'ko' : 'en';
      const o = {
        id, wallet: who, productId: p.id, title: p[`title_${lang}`] || p.title_en, amountUnits: p.price_units, status: 'created', payouts,
        txB64: built.txB64, msgHash: built.msgHash, expiresAt: Date.now() + 75_000, createdAt: Date.now(), polls: 0,
      };
      orders.set(id, o);
      entry.orderId = id;
      return send(res, 201, orderView(o));
    }

    const om = path.match(/^\/api\/orders\/([A-Za-z0-9_-]+)(\/submit|\/cancel)?$/);
    if (om) {
      if (!who) return fail(res, 401, 'login_required');
      const o = orders.get(om[1]);
      if (!o || o.wallet !== who) return fail(res, 404, 'no_order');
      entry.orderId = o.id;
      if (!om[2] && req.method === 'GET') {
        if (o.status === 'submitted') {
          o.polls += 1;
          if (o.polls >= mode.pollsBeforePaid) markPaid(o);
        }
        entry.status = o.status;
        return send(res, 200, orderView(o));
      }
      if (om[2] === '/cancel' && req.method === 'POST') {
        if (o.status !== 'created' && o.status !== 'cancelled') return fail(res, 409, 'not_cancellable', { status: o.status });
        o.status = 'cancelled';
        return send(res, 200, orderView(o));
      }
      if (om[2] === '/submit' && req.method === 'POST') {
        const b = await json(req);
        entry.submits = (o.submits = (o.submits || 0) + 1);
        if (o.status !== 'created') return submitResult(res, o); // same answer again (idempotent)
        if (Date.now() > o.expiresAt) { o.status = 'expired'; return submitResult(res, o); }
        const ok = await acceptSignedTx({ txB64Signed: b.txB64, msgHash: o.msgHash, buyer: who });
        entry.accepted = ok.ok ? 'OK' : ok.reason;
        if (!ok.ok) { o.status = 'failed'; o.code = ok.reason; return submitResult(res, o); }
        o.signature = ok.signature;
        o.paidAt = new Date().toISOString();
        o.status = 'submitted';
        if (mode.submit !== 'submitted') markPaid(o);
        return submitResult(res, o);
      }
    }
    return fail(res, 404, 'not_found');
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://stub');
    try {
      if (url.pathname === '/__stub/log') return send(res, 200, log);
      if (url.pathname === '/__stub/mode' && req.method === 'POST') {
        Object.assign(mode, await json(req));
        return send(res, 200, mode);
      }
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const file = normalize(join(PUBLIC, rel));
      if (!file.startsWith(PUBLIC + sep)) { res.writeHead(403); return res.end(); }
      const data = await readFile(file);
      // with the size, like the deployed Worker's pictures — the loading screen counts bytes against it (Task NET)
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'content-length': data.length });
      return res.end(data);
    } catch (e) {
      if (e?.code === 'ENOENT' || e?.code === 'EISDIR') { res.writeHead(404); return res.end('not found'); }
      if (!res.headersSent) return fail(res, 500, 'stub_error', { detail: String(e?.message || e) });
      return res.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const actual = server.address().port;
  return {
    url: `http://${host}:${actual}`,
    port: actual,
    log,
    mode,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const stub = await startStub();
  console.log(`stub API + public/ on ${stub.url} (Ctrl-C to stop)`);
  const stop = () => stub.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
