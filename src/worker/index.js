// Solive Worker: JSON API under /api/* (wrangler.toml run_worker_first), everything else is ./public via ASSETS.
// Routes live in ROUTES below — later tasks add theirs there (chat/voice: Task 5, studio: Task 11).
// Every write (POST/PUT/DELETE) must come from this site's own pages (same Origin, HSK demo rule) → else 403 bad_origin.
// Handlers get ctx = { request, env, url, params, deps, exec }; deps = { now, sleep, rpc(env), platformSigner(env),
// submitTimeoutMs, pollMs } so tests swap the clock, the Solana rpc and the platform key (createApp(overrides)).
import { createSolanaRpc } from '@solana/kit';
import { HttpError, fail, json, sameOrigin } from './http.js';
import { errorKind } from './logsafe.js';
import { getCharacterBySlug, getSplitsFor, listListedCharacters, listProducts, ownerCounts, fileNames } from './db.js';
import { limitRoute, logoutRoute, meRoute, nonceRoute, verifyRoute } from './session.js';
import { cancelOrderRoute, createOrderRoute, getOrderRoute, submitOrderRoute } from './orders.js';
import { faucetRoute } from './faucet.js';
import { collectionRoute, fileRoute } from './collection.js';
import { chatRoute } from './chat.js';
import { sttRoute, ttsRoute } from './voice.js';
import { characterImageRoute, createCharacterRoute, createProductRoute, mineRoute, payoutsCsvRoute, showcaseRoute, updateProductRoute } from './studio.js';
import { statsRoute } from './stats.js';
import { loadPlatformSigner, readSolanaConfig } from './solana/config.js';

// ---- small read routes ---------------------------------------------------------------------------------------------

function configRoute({ env }) {
  const cfg = readSolanaConfig(env);
  return json({
    cluster: cfg.cluster, mint: cfg.mint, symbol: 'tUSDC', decimals: cfg.decimals, platform: cfg.platform.address,
    label: 'test USDC · devnet',
  });
}

const names = (row, prefix) => ({ ko: row[`${prefix}_ko`] ?? null, en: row[`${prefix}_en`] ?? null, ja: row[`${prefix}_ja`] ?? null });

function productView(p, splits = []) {
  return {
    id: p.id,
    characterId: p.character_id,
    kind: p.kind,
    title: names(p, 'title'),
    desc: names(p, 'desc'),
    priceUnits: p.price_units,
    previewUrl: p.preview_url,
    fileCount: fileNames(p).length,
    splits: splits.map((s) => ({ role: s.role, name: s.name, bps: s.bps })),
  };
}

function characterView(c) {
  return {
    id: c.id,
    slug: c.slug,
    name: names(c, 'name'),
    tagline: c.tagline,
    world: c.world,
    personality: c.personality,
    speechStyle: c.speech_style,
    voiceKey: c.voice_key,
    renderer: c.renderer,
    imageKey: c.image_key,
    listed: c.listed === 1,
    ownerWallet: c.owner_wallet,
    createdAt: c.created_at,
  };
}

/** GET /api/characters?listed=1 — Explore list. Only reviewed (listed) characters; wizard characters stay link-only. */
async function listCharactersRoute({ env }) {
  const db = env.DB;
  const chars = await listListedCharacters(db);
  return json(await Promise.all(chars.map(async (c) => {
    const products = await listProducts(db, c.id);
    const counts = await ownerCounts(db, products.map((p) => p.id));
    // popular = most owners; with no sales yet, the priciest (the headline product)
    const featured = [...products].sort((a, b) => (counts.get(b.id) - counts.get(a.id)) || (b.price_units - a.price_units))[0];
    return {
      id: c.id, slug: c.slug, name: names(c, 'name'), tagline: c.tagline, world: c.world, renderer: c.renderer, imageKey: c.image_key,
      productCount: products.length,
      featured: featured ? { id: featured.id, kind: featured.kind, title: names(featured, 'title'), priceUnits: featured.price_units, previewUrl: featured.preview_url } : null,
    };
  })));
}

/** GET /api/characters/:slug — the character, its active products and each product's split (role · name · bps). */
async function characterRoute({ env, params }) {
  const db = env.DB;
  const c = await getCharacterBySlug(db, params.slug);
  if (!c) throw new HttpError(404, 'no_character', 'no such character');
  const products = await listProducts(db, c.id);
  const splits = await getSplitsFor(db, products.map((p) => p.id));
  return json({ character: characterView(c), products: products.map((p) => productView(p, splits.get(p.id))) });
}

// ---- router --------------------------------------------------------------------------------------------------------

export const ROUTES = [
  ['GET', '/api/config', configRoute],
  ['GET', '/api/characters', listCharactersRoute],
  ['GET', '/api/characters/:slug', characterRoute],
  ['POST', '/api/auth/nonce', nonceRoute],
  ['POST', '/api/auth/verify', verifyRoute],
  ['POST', '/api/auth/logout', logoutRoute],
  ['GET', '/api/me', meRoute],
  ['PUT', '/api/me/limit', limitRoute],
  ['POST', '/api/faucet', faucetRoute],
  ['POST', '/api/orders', createOrderRoute],
  ['GET', '/api/orders/:id', getOrderRoute],
  ['POST', '/api/orders/:id/submit', submitOrderRoute],
  ['POST', '/api/orders/:id/cancel', cancelOrderRoute],
  ['GET', '/api/collection', collectionRoute],
  ['GET', '/api/files/:productId/:name', fileRoute],
  ['POST', '/api/chat', chatRoute],
  ['POST', '/api/stt', sttRoute],
  ['POST', '/api/tts', ttsRoute],
  ['GET', '/api/studio/showcase/:slug', showcaseRoute],
  ['GET', '/api/studio/mine', mineRoute],
  ['GET', '/api/studio/payouts\\.csv', payoutsCsvRoute], // \\. : the path is a regex, so only a literal dot
  ['GET', '/api/stats', statsRoute],
  ['POST', '/api/studio/characters', createCharacterRoute],
  ['POST', '/api/studio/characters/:id/products', createProductRoute],
  ['PUT', '/api/studio/products/:id', updateProductRoute],
  ['GET', '/api/character-image/:id', characterImageRoute],
];

function compile(routes) {
  return routes.map(([method, path, handler]) => {
    const keys = [];
    const re = new RegExp(`^${path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}/?$`);
    return { method, re, keys, handler };
  });
}

function match(table, method, pathname) {
  let pathMatched = false;
  for (const r of table) {
    const m = r.re.exec(pathname);
    if (!m) continue;
    pathMatched = true;
    if (r.method !== method && !(method === 'HEAD' && r.method === 'GET')) continue;
    const params = {};
    try {
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    } catch {
      return { bad: true };
    }
    return { route: r, params };
  }
  return { pathMatched };
}

function defaultDeps(overrides) {
  const rpcs = new Map();
  return {
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    submitTimeoutMs: 30_000,
    pollMs: 1_000,
    rpc(env) {
      const url = readSolanaConfig(env).rpcUrl;
      if (!rpcs.has(url)) rpcs.set(url, createSolanaRpc(url));
      return rpcs.get(url);
    },
    platformSigner: (env) => loadPlatformSigner(env),
    ...overrides,
  };
}

/** The Worker. createApp(overrides) swaps deps for tests; the default export uses the real ones. */
export function createApp(overrides = {}, routes = ROUTES) {
  const deps = defaultDeps(overrides);
  const table = compile(routes);
  return {
    async fetch(request, env, exec) {
      const url = new URL(request.url);
      if (!url.pathname.startsWith('/api/')) {
        return env.ASSETS ? env.ASSETS.fetch(request) : fail(404, 'not_found', 'not found');
      }
      try {
        const found = match(table, request.method, url.pathname);
        if (found.bad) return fail(400, 'bad_request', 'bad path');
        if (!found.route) {
          return found.pathMatched ? fail(405, 'method_not_allowed', 'method not allowed') : fail(404, 'not_found', 'no such API');
        }
        if (!sameOrigin(request)) return fail(403, 'bad_origin', 'requests must come from this site');
        const res = await found.route.handler({ request, env, url, params: found.params, deps, exec });
        return request.method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res;
      } catch (e) {
        if (e instanceof HttpError) return fail(e.status, e.code, e.message, e.extra);
        console.error(`api ${request.method} ${url.pathname}: ${errorKind(e)}`); // never e.message: it can hold an upstream URL (R36)
        return fail(500, 'server_error', 'something went wrong; try again');
      }
    },
  };
}

export default createApp();
