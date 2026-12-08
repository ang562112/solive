// My Collection and purchased files.
//   GET /api/collection                 → [{product, orderId, amountUnits, signature, explorer, paidAt, files:[{name, url}]}]
//                                         made-to-order goods (personal.js, Task F1): one item per paid order, + personal
//                                         {name, occasion, lang, status: making|ready|failed, retry, retryInMs (failed and
//                                         retry: ms until "try again" can start one)}, files only when ready; ?watch=1 (the
//                                         page polling while one is made, the room's owned lookup) never starts a failed one
//   GET /api/files/:productId/:name     → the original file from KV (key files/<productId>/<name>)
//                                         only for a wallet that owns the product or owns the product's character;
//                                         a made-to-order file (<orderId>.mp3) only for the wallet of that paid order;
//                                         ?download=1 → Content-Disposition attachment. 401 / 403 not_owner / 404.
// File replies (R28, Task 4 review M1·M6):
//   - only types on the allow-list (audio · png/jpeg/webp/gif · pdf · zip · txt) are sent as themselves, inline;
//     anything else (text/html, image/svg+xml, … whatever an uploader declared) → attachment + application/octet-stream
//   - every file reply: content-security-policy "sandbox; default-src 'none'" + x-content-type-options nosniff, so a
//     file opened from its URL can never run script on the Solive origin — its JSON errors too (401 · 403 · 404 · 503 ·
//     500, FU 8); only the router's own 400 bad path / 405 for that address come without
//   - a signed-in wallet that may not have the file gets 403 not_owner whatever the product / file name — no 404 that
//     tells which names exist (404 no_file / file_missing only for those allowed)
//   - cache-control private, max-age=3600 + vary cookie: the browser keeps it for an hour for the same sign-in (a language
//     switch does not download it again); every request that reaches the Worker checks ownership again
import { HttpError, fail, json } from './http.js';
import { errorKind } from './logsafe.js';
import { fileNames, getProductWithCharacter, listCollection, owns } from './db.js';
import { requireWallet } from './session.js';
import { explorerTx } from './solana/config.js';
import { PERSONAL_PRODUCT_ID, isPersonal, makingView, personalFile, personalOrders } from './personal.js';

const TYPES = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  txt: 'text/plain; charset=utf-8', pdf: 'application/pdf', zip: 'application/zip',
};
/** Allowed media type (lower case, no parameters) → the content-type we send. Nothing else is sent as itself. */
const ALLOWED = new Map([
  ['audio/mpeg', 'audio/mpeg'], ['audio/mp3', 'audio/mpeg'], ['audio/mp4', 'audio/mp4'], ['audio/x-m4a', 'audio/mp4'],
  ['audio/wav', 'audio/wav'], ['audio/x-wav', 'audio/wav'], ['audio/wave', 'audio/wav'], ['audio/ogg', 'audio/ogg'],
  ['image/png', 'image/png'], ['image/jpeg', 'image/jpeg'], ['image/webp', 'image/webp'], ['image/gif', 'image/gif'],
  ['application/pdf', 'application/pdf'], ['application/zip', 'application/zip'],
  ['text/plain', 'text/plain; charset=utf-8'],
]);
export const FILE_CSP = "sandbox; default-src 'none'";
/** On every /api/files reply, the file and its JSON errors alike (R28 "every file reply", FU 8). */
const FILE_SAFETY = { 'content-security-policy': FILE_CSP, 'x-content-type-options': 'nosniff' };
const FILE_CACHE = 'private, max-age=3600';

export function fileUrl(productId, name) {
  return `/api/files/${encodeURIComponent(productId)}/${encodeURIComponent(name)}`;
}

/**
 * What a stored file is sent as: { type, inline }. The KV metadata type (else the file extension) counts only when it
 * is on the allow-list; anything else is an opaque download.
 */
export function fileTypeOf(name, metadata) {
  const declared = typeof metadata?.contentType === 'string' && metadata.contentType
    ? metadata.contentType
    : TYPES[String(name).split('.').pop().toLowerCase()] || '';
  const type = ALLOWED.get(declared.split(';')[0].trim().toLowerCase());
  return type ? { type, inline: true } : { type: 'application/octet-stream', inline: false };
}

function itemOf(r) {
  const signature = r.receipt_signature || r.order_signature || null;
  return {
    product: {
      id: r.product_id,
      kind: r.kind,
      characterId: r.character_id,
      characterSlug: r.character_slug,
      characterName: { ko: r.name_ko, en: r.name_en, ja: r.name_ja },
      title: { ko: r.title_ko, en: r.title_en, ja: r.title_ja },
      desc: { ko: r.desc_ko, en: r.desc_en, ja: r.desc_ja },
      priceUnits: r.price_units,
      previewUrl: r.preview_url,
    },
    orderId: r.order_id,
    amountUnits: r.amount_units,
    signature,
    explorer: signature ? explorerTx(signature) : null,
    paidAt: r.paid_at,
    files: fileNames(r).map((name) => ({ name, url: fileUrl(r.product_id, name) })),
  };
}

/**
 * A paid order of a made-to-order product: its own file (once made) and how the making goes. A paid order without its
 * name row (never expected) shows as failed with no "try again" and no name (F1 review m9).
 */
function personalItemOf(r) {
  const item = itemOf(r);
  const { status, retry, retryInMs } = makingView(r.make_status, r.attempts, r.make_at, r.now);
  const name = `${r.order_id}.mp3`;
  item.files = status === 'ready' ? [{ name, url: fileUrl(PERSONAL_PRODUCT_ID, name) }] : [];
  item.personal = { name: r.personal_name ?? '', occasion: r.occasion ?? null, lang: r.personal_lang ?? null, status, retry };
  if (retry) item.personal.retryInMs = retryInMs;
  return item;
}

export async function collectionRoute(ctx) {
  const wallet = await requireWallet(ctx);
  const watch = new URL(ctx.request.url).searchParams.get('watch') === '1';
  const owned = (await listCollection(ctx.env.DB, wallet)).filter((r) => !isPersonal(r.product_id)).map(itemOf);
  const made = (await personalOrders(ctx, wallet, { watch })).map(personalItemOf);
  // newest first, as listCollection orders the rest (paid_at: the time the payment was recorded, both)
  const items = [...made, ...owned].sort((a, b) => (b.paidAt ?? 0) - (a.paidAt ?? 0));
  return json(items);
}

/**
 * GET /api/files/:productId/:name. Its errors (401 · 403 · 404 · 503, and an unexpected one as 500) are answered here,
 * not by the router, so they carry the same sandbox CSP as the file.
 */
export async function fileRoute(ctx) {
  try {
    return await sendFile(ctx);
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.code, e.message, e.extra, FILE_SAFETY);
    console.error(`api ${ctx.request.method} /api/files: ${errorKind(e)}`); // kind only, never the message (R36)
    return fail(500, 'server_error', 'something went wrong; try again', {}, FILE_SAFETY);
  }
}

async function sendFile(ctx) {
  const wallet = await requireWallet(ctx);
  const { productId, name } = ctx.params;
  if (isPersonal(productId)) {
    const file = await personalFile(ctx, wallet, name);
    return fileResponse(ctx, file.key, file.filename);
  }
  const db = ctx.env.DB;
  const product = await getProductWithCharacter(db, productId);
  // ownership first, one answer for everyone else: a missing product or file name must look the same as a real one
  const allowed = !!product && (product.character_owner === wallet || (await owns(db, wallet, productId)));
  if (!allowed) throw new HttpError(403, 'not_owner', 'only the owner of this product can download it');
  if (!fileNames(product).includes(name)) throw new HttpError(404, 'no_file', 'no such file in this product');
  return fileResponse(ctx, `files/${productId}/${name}`, name);
}

/** The KV file at key, sent under the download name `name` with the file headers above. */
async function fileResponse(ctx, key, name) {
  if (!ctx.env.FILES) throw new HttpError(503, 'not_configured', 'file storage is not set up on this server');
  const { value, metadata } = await ctx.env.FILES.getWithMetadata(key, { type: 'stream' });
  if (value == null) throw new HttpError(404, 'file_missing', 'the file could not be delivered; try again later');
  const download = new URL(ctx.request.url).searchParams.get('download') === '1';
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const { type, inline } = fileTypeOf(name, metadata);
  return new Response(value, {
    status: 200,
    headers: {
      'content-type': type,
      'content-disposition': `${download || !inline ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'cache-control': FILE_CACHE,
      vary: 'cookie', // another sign-in in the same browser is not served from that cache: the server checks again
      ...FILE_SAFETY,
    },
  });
}
