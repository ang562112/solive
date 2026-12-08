// Made-to-order goods (Task F1): the name voice. Before paying, the buyer gives a name, an occasion and a language;
// once the payment is recorded, Solumi's voice reads one fixed message with that name in it, and the mp3 waits in
// My Collection. The buyer's own words never reach the voice: only a name (letters and one space, NAME_MAX at most,
// a small block list) goes into one of the 9 fixed messages (occasion × language).
//
//   POST /api/orders {productId, personal: {name, occasion, lang}}   src/worker/orders.js — required for this product,
//        refused for any other: 400 personal_required · name_invalid {reason} · personal_invalid {field} ·
//        personal_not_allowed. A still-unsigned open order (409 open_order) takes the new name (savePersonal).
//   paid → the voice is made in the background (ctx.exec.waitUntil, orders.js right after recordPaid)
//   GET /api/collection   src/worker/collection.js: one item per paid order, personal = {name, occasion, lang,
//        status: 'making'|'ready'|'failed', retry, retryInMs}. A request that finds an attempt cut off (pending for
//        STALE_MS: the Worker stopped) or failed (RETRY_GAP_MS after the failure) starts it once more; ?watch=1 (the
//        page polling while it is being made, and the room's owned lookup) only picks up cut-off ones, so a failure stays
//        on screen with its "try again" button. Out of attempts → failed, retry false (a cut-off last one too).
//   GET /api/files/solumi_name_voice/<orderId>.mp3   only the wallet of that paid order (not even the character's
//        owner: the name is the buyer's); KV files/solumi_name_voice/<orderId>.mp3
// Making: voice.js synthesize — the same calls and model order as /api/tts — within MAKE_BUDGET_MS, outside the daily
// voice caps, at most MAX_ATTEMPTS attempts per order. An attempt is taken by one conditional UPDATE (claimAttempt), so
// two requests never make the same order's voice at once.
// Daily cap (ruling R47): at most NAME_VOICE_PER_DAY ([vars], 1–1000, default 30) of these orders become paid per KST
// day; past it a new order is refused before paying (429 name_voice_daily_limit, orders.js). Every payment costs a
// voice call, and devnet test USDC can be fetched again and again.
// Logs: the order id and the kind of a failure only — never the name (personal data, docs/PRIVACY.md) or a message.
import { HttpError } from './http.js';
import { errorKind } from './logsafe.js';
import { fetcher } from './chat.js';
import { kstDayStart } from './usage.js';
import { synthesize } from './voice.js';

export const PERSONAL_PRODUCT_ID = 'solumi_name_voice';
export const OCCASIONS = Object.freeze(['birthday', 'cheer', 'goodnight']);
export const PERSONAL_LANGS = Object.freeze(['ko', 'en', 'ja']);
export const NAME_MAX = 12;
export const MAX_ATTEMPTS = 3;
/** A 'pending' attempt older than this was cut off (waitUntil ends ~30 s after the reply) and may be taken again. */
export const STALE_MS = 90_000;
/** All voice models of one attempt together (TTS_TIMEOUT_MS sums to 28 s; waitUntil gives about 30 s). */
export const MAKE_BUDGET_MS = 25_000;
/**
 * A failed attempt is taken again only this long after it failed (F1 review m1): a page mounted again and again (a
 * language switch is unmount → mount, R18) while the voice service is down cannot use up the attempts in seconds.
 */
export const RETRY_GAP_MS = 20_000;
/** A still-unsigned order this long past its expiry was left in the wallet window: its name is not kept (m3). */
export const ABANDONED_MS = 3_600_000;
export const NAME_VOICE_PER_DAY = 30; // default; wrangler.toml [vars] NAME_VOICE_PER_DAY
const CAP_MIN = 1;
const CAP_MAX = 1000;

/** Is this product made per order (a name, an occasion, a language before paying; repeatable)? */
export const isPersonal = (productId) => productId === PERSONAL_PRODUCT_ID;

// ---- the name -------------------------------------------------------------------------------------------------------
// Same rule as the room's form (src/web/room/checkout.js nameProblem; test/personal.test.mjs keeps them equal).

// Hangul syllables, Latin letters, hiragana, katakana (+ the long-vowel mark ー), kanji. No jamo alone, digits, symbols.
// Latin = upper / lower / title-case letters of Basic Latin, Latin-1, Extended-A and -B only (m6): the click letters
// ǀ ǁ ǂ ǃ (U+01C0–U+01C3, they look like | and !) and IPA are letters to Unicode but symbols to a reader.
const LETTER = '(?:(?=\\p{L})(?:(?=[\\p{Ll}\\p{Lu}\\p{Lt}])[A-Za-z\\u00C0-\\u024F]|\\p{Script=Han}|[\\uAC00-\\uD7A3\\u3041-\\u3096\\u30A1-\\u30FA])|\\u30FC)';
const NAME_RE = new RegExp(`^${LETTER}+(?: ${LETTER}+)?$`, 'u');
// line breaks, tabs, zero-width and direction marks, anything invisible
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/**
 * A small block list (abuse and hate words in ko · en · ja), matched in the name lower-cased without spaces. Latin words
 * that sit inside real romanized names (shit in Yoshitaka, ass in Cassandra) and two-kana words that sit inside real
 * names (しね in よしね, m7) only count as the whole name or one whole word of it.
 */
const BLOCK_INSIDE = [
  '씨발', '시발', '씨팔', '병신', '븅신', '개새끼', '개새기', '좆', '지랄', '니애미', '느금마', '창녀', '꺼져', '뒤져',
  '짱깨', '쪽바리', '깜둥이', '한남충', '김치녀', '틀딱',
  'fuck', 'bitch', 'cunt', 'whore', 'nigger', 'nigga', 'faggot', 'retard', 'rapist',
  '死ね', 'ころす', '殺す', 'きちがい', 'キチガイ', 'ガイジ', 'まんこ', 'マンコ', 'ちんこ', 'チンコ',
];
const BLOCK_WORD = ['shit', 'slut', 'ass', 'kys', 'kill', 'nazi', 'hitler', 'idiot', 'しね', 'シネ', 'くそ', 'クソ'];

export function isBlockedName(name) {
  const low = String(name).toLowerCase();
  const flat = low.replace(/ /g, '');
  if (BLOCK_INSIDE.some((w) => flat.includes(w))) return true;
  return low.split(' ').some((part) => BLOCK_WORD.includes(part)) || BLOCK_WORD.includes(flat);
}

/**
 * The name as it goes into the message, or why not. NFKC first (full-width letters, half-width kana and odd spaces
 * become plain ones), then nothing hidden, spaces trimmed, 1–NAME_MAX characters, letters with at most one space between.
 * @returns {{name: string} | {reason: 'empty'|'too_long'|'chars'|'spaces'|'blocked'}}
 */
export function checkName(raw) {
  if (typeof raw !== 'string') return { reason: 'empty' };
  if (raw.length > 200) return { reason: 'too_long' };
  const n = raw.normalize('NFKC');
  if (HIDDEN.test(n)) return { reason: 'chars' };
  const name = n.trim();
  if (!name) return { reason: 'empty' };
  if ([...name].length > NAME_MAX) return { reason: 'too_long' };
  if (!NAME_RE.test(name)) return { reason: / .* | {2}/.test(name) ? 'spaces' : 'chars' };
  if (isBlockedName(name)) return { reason: 'blocked' };
  return { name };
}

/**
 * POST /api/orders body.personal of the personal product → {name, occasion, lang}; anything else → HttpError 400.
 */
export function readPersonal(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'personal_required', 'this item needs a name, an occasion and a language (personal)');
  }
  const checked = checkName(input.name);
  if (checked.reason) throw new HttpError(400, 'name_invalid', 'the name can only hold letters and one space (1–12 characters)', { reason: checked.reason });
  if (!OCCASIONS.includes(input.occasion)) throw new HttpError(400, 'personal_invalid', `occasion must be one of ${OCCASIONS.join(', ')}`, { field: 'occasion' });
  if (!PERSONAL_LANGS.includes(input.lang)) throw new HttpError(400, 'personal_invalid', 'lang must be ko, en or ja', { field: 'lang' });
  return { name: checked.name, occasion: input.occasion, lang: input.lang };
}

// ---- the message ----------------------------------------------------------------------------------------------------
// Solumi's way of talking (seed speech_style): short and soft — 해요체, warm light English, gentle です・ます. 2–3
// sentences each. "{name} 님" / "{name}さん": the particles after it never depend on how the name ends.

export const MESSAGES = Object.freeze({
  birthday: Object.freeze({
    ko: '{name} 님, 생일 축하해요! 오늘 밤 부티크 창밖의 별들이 모두 {name} 님을 위해 반짝이고 있어요. 새로운 한 해도 별처럼 빛나길 바랄게요.',
    en: 'Happy birthday, {name}! Tonight every star outside my boutique window is shining just for you. I hope the year ahead sparkles all the way through.',
    ja: '{name}さん、お誕生日おめでとうございます！今夜はブティックの窓の外の星が、みんな{name}さんのために輝いています。新しい一年も、星のようにきらきらしますように。',
  }),
  cheer: Object.freeze({
    ko: '{name} 님, 오늘도 정말 애썼어요. 조금 지쳐도 괜찮아요, 솔루미가 여기서 응원하고 있을게요. 힘내요, {name} 님!',
    en: "{name}, you've been working so hard. It's okay to feel a little tired; I'm right here cheering for you. You've got this, {name}!",
    ja: '{name}さん、今日も本当によくがんばりましたね。少し疲れても大丈夫、ソルミがここで応援しています。ファイトです、{name}さん！',
  }),
  goodnight: Object.freeze({
    ko: '{name} 님, 오늘 하루도 수고 많았어요. 창밖에 작은 별이 내리는 밤이니까, 푹 자고 좋은 꿈 꿔요. 잘 자요, {name} 님.',
    en: '{name}, thank you for today. Little stars are falling outside the window tonight, so rest well and have sweet dreams. Good night, {name}.',
    ja: '{name}さん、今日も一日おつかれさまでした。窓の外に小さな星が降る夜ですから、ゆっくり休んで、いい夢を見てくださいね。おやすみなさい、{name}さん。',
  }),
});

/** The fixed message of occasion × lang with the (checked) name in it — the only text the voice reads. */
export function messageText(name, occasion, lang) {
  const t = MESSAGES[occasion]?.[lang];
  if (!t) throw new Error('no message for this occasion / language');
  return t.replaceAll('{name}', name);
}

// ---- D1 (migrations/0002_personal.sql) --------------------------------------------------------------------------------

/**
 * The order's name, occasion and language. A new order gets its row; an open order that is still `created` (not yet
 * signed and sent — 409 open_order from a second confirm or tab) takes the new values; after that they stay as paid for.
 */
export async function savePersonal(db, orderId, p, now) {
  await db
    .prepare(`INSERT INTO personal_orders (order_id, name, occasion, lang, text, status, attempts, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, 'pending', 0, ?6, ?6)
      ON CONFLICT (order_id) DO UPDATE SET name = excluded.name, occasion = excluded.occasion, lang = excluded.lang,
        text = excluded.text, updated_at = excluded.updated_at
      WHERE personal_orders.attempts = 0 AND (SELECT status FROM orders WHERE id = excluded.order_id) = 'created'`)
    .bind(orderId, p.name, p.occasion, p.lang, messageText(p.name, p.occasion, p.lang), now)
    .run();
}

export async function getPersonal(db, orderId) {
  return db.prepare('SELECT * FROM personal_orders WHERE order_id = ?1').bind(orderId).first();
}

/**
 * Names of orders that were never paid are not kept: expired · cancelled · failed ones, and (m3) still-unsigned ones
 * left in the wallet window for ABANDONED_MS past their expiry (only that wallet's next order would expire them, and
 * our wallets never send by themselves, R32). Run on every name order and cancel.
 */
export async function forgetUnpaid(db, now) {
  await db
    .prepare(`DELETE FROM personal_orders WHERE order_id IN
      (SELECT id FROM orders WHERE product_id = ?1 AND (status IN ('expired', 'cancelled', 'failed')
        OR (status = 'created' AND expires_at IS NOT NULL AND expires_at <= ?2)))`)
    .bind(PERSONAL_PRODUCT_ID, now - ABANDONED_MS)
    .run();
}

/** An integer [vars] value (string, or a number if left unquoted) kept within 1–1000; missing or odd → the default. */
function capFrom(v, fallback) {
  let n = null;
  if (typeof v === 'number') n = Number.isInteger(v) ? v : null;
  else if (typeof v === 'string' && /^\s*-?\d{1,30}\s*$/.test(v)) n = Number.parseInt(v, 10);
  if (n === null || !Number.isFinite(n)) return fallback;
  return Math.min(CAP_MAX, Math.max(CAP_MIN, n));
}

/** The day's cap of paid name-voice orders (wrangler.toml [vars] NAME_VOICE_PER_DAY, same reading as the faucet's caps). */
export const nameVoicePerDay = (env) => capFrom(env?.NAME_VOICE_PER_DAY, NAME_VOICE_PER_DAY);

/** Name-voice orders paid since 00:00 KST of `now` (every wallet). */
export async function paidToday(db, now) {
  const n = await db
    .prepare("SELECT COUNT(*) AS n FROM orders WHERE product_id = ?1 AND status = 'paid' AND updated_at >= ?2")
    .bind(PERSONAL_PRODUCT_ID, kstDayStart(now))
    .first('n');
  return Number(n ?? 0);
}

/**
 * Before a new name-voice order is made (R47): today's paid ones at the cap → 429 name_voice_daily_limit {perDay,
 * nextAt}. Orders already paid are never held back (their voices are made whatever the count); two orders at once
 * may go one over — accepted.
 */
export async function checkDailyCap(env, now) {
  const perDay = nameVoicePerDay(env);
  if ((await paidToday(env.DB, now)) >= perDay) {
    throw new HttpError(429, 'name_voice_daily_limit', 'today\'s name voices are all made; try again tomorrow (KST)',
      { perDay, nextAt: kstDayStart(now) + 86_400_000 });
  }
}

/**
 * Take the next voice attempt of a paid order. One conditional UPDATE, so of two requests at once only one gets it.
 * Takes: the first attempt, one cut off (pending, taken more than STALE_MS ago) and, with failed, a failed one that
 * failed more than RETRY_GAP_MS ago — while fewer than MAX_ATTEMPTS were made. → the attempt number taken, or 0.
 */
export async function claimAttempt(db, orderId, now, { failed = true } = {}) {
  const r = await db
    .prepare(`UPDATE personal_orders SET status = 'pending', attempts = attempts + 1, updated_at = ?2
      WHERE order_id = ?1 AND attempts < ?3 AND status != 'ready'
        AND (attempts = 0 OR (status = 'pending' AND updated_at <= ?4) OR (?6 = 1 AND status = 'failed' AND updated_at <= ?5))
        AND EXISTS (SELECT 1 FROM orders o WHERE o.id = ?1 AND o.status = 'paid')
      RETURNING attempts`)
    .bind(orderId, now, MAX_ATTEMPTS, now - STALE_MS, now - RETRY_GAP_MS, failed ? 1 : 0)
    .all();
  return Number(r.results?.[0]?.attempts ?? 0);
}

/** Would claimAttempt take this row now? (Saves the UPDATE on the common cases: ready, or being made right now.) */
function due(row, now, { failed }) {
  if (!row || !row.status || row.status === 'ready' || row.attempts >= MAX_ATTEMPTS) return false;
  if (row.attempts === 0) return true;
  if (row.status === 'pending') return row.updated_at <= now - STALE_MS;
  return failed && row.status === 'failed' && row.updated_at <= now - RETRY_GAP_MS;
}

// ---- making the voice ---------------------------------------------------------------------------------------------------

export const fileKeyOf = (orderId) => `files/${PERSONAL_PRODUCT_ID}/${orderId}.mp3`;

function bytesOf(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

/** One attempt that this request has taken: voice → KV → ready, or failed. Never throws. */
async function makeVoice(env, deps, orderId, attempt) {
  const db = env.DB;
  try {
    const row = await getPersonal(db, orderId);
    if (!row?.text) throw Object.assign(new Error('no row'), { name: 'NoRow' });
    if (!env.ELEVENLABS_API_KEY || !env.ELEVENLABS_VOICE_ID || typeof env.FILES?.put !== 'function') {
      throw Object.assign(new Error('not configured'), { name: 'NotConfigured' });
    }
    const out = await synthesize(fetcher(deps), {
      key: env.ELEVENLABS_API_KEY, voiceId: env.ELEVENLABS_VOICE_ID, text: row.text, lang: row.lang,
      needAlignment: false, budgetMs: MAKE_BUDGET_MS, log: 'name voice',
    });
    if (!out) throw Object.assign(new Error('every model failed'), { name: 'VoiceFailed' });
    const key = fileKeyOf(orderId);
    await env.FILES.put(key, bytesOf(out.audioB64), { metadata: { contentType: 'audio/mpeg' } });
    // any finished attempt makes it ready (a late one that was taken over included: the file is the same message)
    await db.prepare("UPDATE personal_orders SET status = 'ready', file_key = ?2, updated_at = ?3 WHERE order_id = ?1 AND status != 'ready'")
      .bind(orderId, key, deps.now()).run();
  } catch (e) {
    console.error(`name voice ${orderId}: attempt ${attempt} failed (${errorKind(e)})`);
    // only the attempt still in charge says failed (a newer one may have taken over a cut-off one)
    await db.prepare("UPDATE personal_orders SET status = 'failed', updated_at = ?3 WHERE order_id = ?1 AND attempts = ?2 AND status = 'pending'")
      .bind(orderId, attempt, deps.now()).run().catch(() => {});
  }
}

/** Keep a job alive after the reply (Workers waitUntil); without one it still runs, unwatched. */
function inBackground(ctx, job) {
  const p = job.catch((e) => console.error(`name voice: ${errorKind(e)}`));
  if (typeof ctx.exec?.waitUntil === 'function') ctx.exec.waitUntil(p);
  return p;
}

/** Take an attempt for this order if one is due and start it. → true when one was started. */
export async function startIfDue(ctx, orderId, { failed = true } = {}) {
  const attempt = await claimAttempt(ctx.env.DB, orderId, ctx.deps.now(), { failed });
  if (!attempt) return false;
  inBackground(ctx, makeVoice(ctx.env, ctx.deps, orderId, attempt));
  return true;
}

/** Right after an order became paid (orders.js finalizeConfirmed): its voice, if it is a personal product. */
export async function afterPaid(ctx, order) {
  if (!isPersonal(order?.product_id)) return;
  try {
    await startIfDue(ctx, order.id);
  } catch (e) {
    console.error(`name voice ${order.id}: could not start (${errorKind(e)})`); // the collection asks again later
  }
}

// ---- My Collection and the file ---------------------------------------------------------------------------------------

/**
 * What My Collection shows of a row's making: making · ready · failed, whether "try again" can still help, and how
 * long until a failed one may be taken again (RETRY_GAP_MS; 0 = now).
 *   - the last attempt cut off (pending, MAX_ATTEMPTS used, older than STALE_MS: nobody will take it again) → failed,
 *     retry false (m2), never "making" for good
 *   - no row at all (a paid order whose name was never saved — not expected) → failed, retry false (m9)
 */
export function makingView(status, attempts, updatedAt = null, now = null) {
  let st = status === 'ready' ? 'ready' : status === 'failed' ? 'failed' : 'making';
  if (!status) st = 'failed';
  const spent = Number(attempts ?? 0) >= MAX_ATTEMPTS;
  if (st === 'making' && spent && updatedAt != null && now != null && updatedAt <= now - STALE_MS) st = 'failed';
  const retry = st === 'failed' && !!status && !spent;
  const retryInMs = retry && updatedAt != null && now != null ? Math.max(0, updatedAt + RETRY_GAP_MS - now) : 0;
  return { status: st, retry, retryInMs };
}

/**
 * The wallet's paid orders of the personal product, newest first, each with its row (LEFT JOIN: a paid order without
 * one still shows, as failed — m9) — and an attempt started for any that is due (cut off, or failed RETRY_GAP_MS ago
 * unless watch). → rows of listCollection's shape + personal fields.
 */
export async function personalOrders(ctx, wallet, { watch = false } = {}) {
  const db = ctx.env.DB;
  const { results } = await db
    .prepare(`SELECT o.id AS order_id, o.product_id, o.amount_units, o.signature AS order_signature, o.updated_at AS paid_at,
        r.signature AS receipt_signature, r.block_time,
        po.name AS personal_name, po.occasion, po.lang AS personal_lang, po.status AS make_status, po.attempts,
        po.updated_at AS make_at,
        p.kind, p.character_id, p.title_ko, p.title_en, p.title_ja, p.desc_ko, p.desc_en, p.desc_ja,
        p.price_units, p.preview_url, p.files_json, c.slug AS character_slug, c.name_ko, c.name_en, c.name_ja
      FROM orders o
      LEFT JOIN personal_orders po ON po.order_id = o.id
      LEFT JOIN payment_receipts r ON r.order_id = o.id
      LEFT JOIN products p ON p.id = o.product_id
      LEFT JOIN characters c ON c.id = p.character_id
      WHERE o.wallet = ?1 AND o.product_id = ?2 AND o.status = 'paid'
      ORDER BY o.updated_at DESC, o.id`)
    .bind(wallet, PERSONAL_PRODUCT_ID)
    .all();
  const now = ctx.deps.now();
  const out = [];
  for (const r of results ?? []) {
    let { make_status: status, attempts, make_at: makeAt } = r;
    if (due({ status, attempts, updated_at: makeAt }, now, { failed: !watch }) && (await startIfDue(ctx, r.order_id, { failed: !watch }))) {
      status = 'pending';
      attempts += 1;
      makeAt = now;
    }
    out.push({ ...r, make_status: status, attempts, make_at: makeAt, now });
  }
  return out;
}

const FILE_NAME = /^(ord_[0-9a-f]{24})\.mp3$/;

/**
 * GET /api/files/solumi_name_voice/<orderId>.mp3 → {key, filename} of a ready file. Only the wallet of that paid order;
 * everyone else (another wallet, a made-up name, the character's owner) gets the same 403 not_owner. Not made yet →
 * 404 not_ready (and an attempt is started when one is due).
 */
export async function personalFile(ctx, wallet, name) {
  const m = FILE_NAME.exec(String(name));
  const row = m
    ? await ctx.env.DB
      .prepare(`SELECT o.wallet, o.status AS order_status, po.status, po.file_key, po.occasion, po.attempts, po.updated_at
        FROM orders o LEFT JOIN personal_orders po ON po.order_id = o.id WHERE o.id = ?1 AND o.product_id = ?2`)
      .bind(m[1], PERSONAL_PRODUCT_ID)
      .first()
    : null;
  if (!row || row.wallet !== wallet || row.order_status !== 'paid') throw new HttpError(403, 'not_owner', 'only the owner of this product can download it');
  if (!row.status) throw new HttpError(404, 'no_file', 'no such file in this product');
  if (row.status !== 'ready' || !row.file_key) {
    if (due(row, ctx.deps.now(), { failed: true })) await startIfDue(ctx, m[1]);
    throw new HttpError(404, 'not_ready', 'the voice is still being made; try again in a moment');
  }
  return { key: row.file_key, filename: `solumi-name-voice-${row.occasion}.mp3` };
}
