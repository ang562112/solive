// My Collection (#/collection) — Task 10.
//
// GET /api/collection (Task 4) → [{product, orderId, signature, explorer, paidAt, files:[{name, url}]}] for the wallet
// of the session cookie; 401 → sign-in prompt (wallet.ensureSession). Each purchase is shown by product kind:
//   voice_pack              track list + one <audio> player for the page
//   wallpaper               desktop + phone previews, two download buttons (desktop 16:9 · phone portrait, DESIGN §10)
//   collection · image_set  gallery; a picture opens larger with its own download (square pictures get square tiles)
//   anything else           a plain list of downloads
// Paid files (GET /api/files/:productId/:name, Worker: private, max-age=3600 + vary cookie) are fetched only when needed
// (Task I10, review r1 #3): a track when it is played (the <audio> streams the same-site URL), a picture when it comes
// into view (IntersectionObserver → <img src>), a download from its own direct link (?download=1 → attachment). Nothing
// is fetched as a blob ahead of time, and a language switch (unmount → mount) finds them in the browser's cache.
// The product cover is the public preview (/img/products/…).
// A file that will not load is asked again with HEAD (the Worker answers HEAD like GET, without the body):
//   401 → the cookie is gone: the sign-in prompt (refreshSession), not a delivery failure (review r1 #2)
//   403 → the cookie is for another wallet now: the list is loaded again
//   404 · 5xx · network · a picture that does not decode → "not delivered": that product shows "download again" and
//   the refund policy (DESIGN §7 · §12: devnet test payment, no real refund transaction)
// Made-to-order goods (Task F1, item.personal = {name, occasion, lang, status, retry}): one block per order, titled with
// the name ("For Minji — Birthday message"); making → a note, and the list is asked again every WATCH_MS with ?watch=1
// (at most WATCH_MAX times; never while a track is playing) until it is ready; failed → "try again" (a plain reload
// starts the next attempt on the server; it waits what is left of retryInMs since the list was drawn) while retry, else
// the receipt / refund note (a paid order without its name was never tried: "could not be made", not "three tries").
// Its download is named by the occasion, never by the order id.
// Purchase history table: date · product · amount · receipt (Explorer, always ?cluster=devnet).
// Never shows order ids or file paths. Strings: STR (ui.makeT, ruling R23). Styles: public/css/collection.css.
// unmount (also on a language switch, R18): stops the audio and drops its source, stops watching for pictures, cancels
// pictures still loading and file checks, clears the timer, drops the wallet subscription, closes an open larger view.
//
// Pure helpers are exported for test/e2e/collection.spec.mjs (the module touches no DOM until mount()).

const LANGS = ['ko', 'en', 'ja'];
const LOCALE = { ko: 'ko-KR', en: 'en-US', ja: 'ja-JP' };
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{32,100}$/; // base58 tx signature
const OFF_PAGE = 'http://solive.invalid'; // origin used to read a relative path outside a browser (tests)
const AHEAD = '240px 0px'; // a picture starts loading this close to the screen
const WATCH_MS = 4000; // a made-to-order voice being made: the list is asked again this often …
const WATCH_MAX = 30; // … this many times (~2 minutes), then the "check again" button
const OCCASIONS = ['birthday', 'cheer', 'goodnight'];

export const STR = {
  ko: {
    eyebrow: '내 보관함',
    'count.one': '상품 {count}개',
    'count.other': '상품 {count}개',
    wallet: '지갑 {address}',
    'gate.title': '구매한 지갑으로 로그인하면 열려요',
    'gate.text': '음성팩·배경화면·컬렉션은 결제한 지갑에 묶여 있어요. 지갑을 연결하고 서명으로 로그인해 주세요.',
    'gate.connect': '지갑 연결하고 로그인',
    'empty.title': '아직 산 상품이 없어요',
    'empty.text': '캐릭터 룸에서 마음에 드는 상품을 골라 보세요.',
    'error.title': '보관함을 불러오지 못했어요',
    'kind.voice_pack': '음성팩',
    'kind.wallpaper': '배경화면',
    'kind.collection': '컬렉션',
    'kind.image_set': '이미지 세트',
    'kind.other': '디지털 상품',
    bought: '{date} 구매',
    receipt: '영수증',
    'receipt.label': 'Explorer에서 영수증 보기 (새 창)',
    'lang.ko': '한국어',
    'lang.en': '영어',
    'lang.ja': '일본어',
    'track.lang': '{lang} {n}',
    'track.n': '트랙 {n}',
    'voice.tracks.one': '트랙 {count}개',
    'voice.tracks.other': '트랙 {count}개',
    'play.label': '{name} 재생',
    'pause.label': '{name} 일시 정지',
    'play.error': '이 브라우저에서 재생하지 못했어요',
    download: '받기',
    'download.named': '{name} 받기',
    'wall.desktop': 'PC 16:9',
    'wall.phone': '휴대폰 세로',
    'gallery.card': '메시지 카드',
    'gallery.item': 'No. {n}',
    'gallery.open': '{name} 크게 보기',
    'file.failed': '받지 못함',
    'file.n': '파일 {n}',
    'files.none': '받을 파일이 없어요',
    'fail.title.one': '파일 {count}개를 받지 못했어요',
    'fail.title.other': '파일 {count}개를 받지 못했어요',
    'fail.text': '결제와 보유 기록은 그대로예요. 다시 받기를 눌러 주세요.',
    'fail.retry': '다시 받기',
    'fail.still': '아직 받지 못한 파일이 있어요. 잠시 뒤 다시 해 주세요.',
    'fail.done': '모두 받았어요',
    'refund.title': '환불 정책',
    'refund.text': 'devnet 시험 결제(test USDC)라 실제 환불 거래는 없어요. 다시 받기로도 안 되면 영수증 링크를 Solive 팀에 알려 주세요.',
    'history.title': '구매 내역',
    'history.date': '날짜',
    'history.product': '상품',
    'history.amount': '금액',
    'history.receipt': '영수증',
    'history.note': '금액 단위는 {token}이에요. 실제 돈이 아니에요.',
    'kind.personal': '이름 보이스',
    'personal.title': '{name}에게 — {occasion} 메시지',
    'occ.birthday': '생일 축하',
    'occ.cheer': '응원',
    'occ.goodnight': '굿나잇',
    'personal.track': '{name} 님',
    'personal.lang': '{lang} 메시지',
    'personal.making': '솔루미가 목소리를 만들고 있어요. 몇 초면 돼요.',
    'personal.check': '다시 확인',
    'personal.failed': '목소리를 만들지 못했어요.',
    'personal.retry': '다시 만들기',
    'personal.gaveUp': '세 번 모두 만들지 못했어요. 영수증 링크를 Solive 팀에 알려 주세요.',
    'personal.cannotMake': '목소리를 만들 수 없었어요. 영수증 링크로 Solive 팀에 문의해 주세요.',
  },
  en: {
    eyebrow: 'Your library',
    'count.one': '{count} item',
    'count.other': '{count} items',
    wallet: 'Wallet {address}',
    'gate.title': 'Sign in with the wallet you bought with',
    'gate.text': 'Voice packs, wallpapers and collections belong to the wallet that paid. Connect it and sign in with a signature.',
    'gate.connect': 'Connect and sign in',
    'empty.title': 'Nothing here yet',
    'empty.text': 'Pick something you like in a character room.',
    'error.title': "Couldn't load your collection",
    'kind.voice_pack': 'Voice pack',
    'kind.wallpaper': 'Wallpaper',
    'kind.collection': 'Collection',
    'kind.image_set': 'Image set',
    'kind.other': 'Digital item',
    bought: 'Bought {date}',
    receipt: 'Receipt',
    'receipt.label': 'View the receipt on Explorer (new tab)',
    'lang.ko': 'Korean',
    'lang.en': 'English',
    'lang.ja': 'Japanese',
    'track.lang': '{lang} {n}',
    'track.n': 'Track {n}',
    'voice.tracks.one': '{count} track',
    'voice.tracks.other': '{count} tracks',
    'play.label': 'Play {name}',
    'pause.label': 'Pause {name}',
    'play.error': "This browser couldn't play it",
    download: 'Download',
    'download.named': 'Download {name}',
    'wall.desktop': 'Desktop 16:9',
    'wall.phone': 'Phone portrait',
    'gallery.card': 'Message card',
    'gallery.item': 'No. {n}',
    'gallery.open': 'View {name} larger',
    'file.failed': 'Not delivered',
    'file.n': 'File {n}',
    'files.none': 'No files to download',
    'fail.title.one': "{count} file didn't arrive",
    'fail.title.other': "{count} files didn't arrive",
    'fail.text': 'Your payment and ownership are on record. Press download again.',
    'fail.retry': 'Download again',
    'fail.still': 'Some files still did not arrive. Please try again in a moment.',
    'fail.done': 'All files are here',
    'refund.title': 'Refund policy',
    'refund.text': "This is a devnet test payment (test USDC), so there are no real refund transactions. If downloading again doesn't help, send the receipt link to the Solive team.",
    'history.title': 'Purchase history',
    'history.date': 'Date',
    'history.product': 'Product',
    'history.amount': 'Amount',
    'history.receipt': 'Receipt',
    'history.note': 'Amounts are in {token}. Not real money.',
    'kind.personal': 'Name voice',
    'personal.title': 'For {name} — {occasion} message',
    'occ.birthday': 'Birthday',
    'occ.cheer': 'Cheer-up',
    'occ.goodnight': 'Goodnight',
    'personal.track': '{name}',
    'personal.lang': '{lang} message',
    'personal.making': 'Solumi is recording it now — just a few seconds.',
    'personal.check': 'Check again',
    'personal.failed': 'The voice could not be made.',
    'personal.retry': 'Try again',
    'personal.gaveUp': 'It could not be made in three tries. Please send the receipt link to the Solive team.',
    'personal.cannotMake': 'The voice could not be made. Please contact the Solive team with the receipt link.',
  },
  ja: {
    eyebrow: '保管庫',
    'count.one': '{count}点',
    'count.other': '{count}点',
    wallet: 'ウォレット {address}',
    'gate.title': '購入したウォレットでログインすると開きます',
    'gate.text': 'ボイスパック・壁紙・コレクションは支払ったウォレットにひも付いています。ウォレットをつないで署名でログインしてください。',
    'gate.connect': 'ウォレットをつないでログイン',
    'empty.title': 'まだ購入した商品はありません',
    'empty.text': 'キャラクタールームで気に入った商品を選んでみてください。',
    'error.title': 'コレクションを読み込めませんでした',
    'kind.voice_pack': 'ボイスパック',
    'kind.wallpaper': '壁紙',
    'kind.collection': 'コレクション',
    'kind.image_set': '画像セット',
    'kind.other': 'デジタル商品',
    bought: '{date} 購入',
    receipt: '領収書',
    'receipt.label': 'Explorerで領収書を見る(新しいタブ)',
    'lang.ko': '韓国語',
    'lang.en': '英語',
    'lang.ja': '日本語',
    'track.lang': '{lang} {n}',
    'track.n': 'トラック {n}',
    'voice.tracks.one': '{count}トラック',
    'voice.tracks.other': '{count}トラック',
    'play.label': '{name}を再生',
    'pause.label': '{name}を一時停止',
    'play.error': 'このブラウザでは再生できませんでした',
    download: 'ダウンロード',
    'download.named': '{name}をダウンロード',
    'wall.desktop': 'PC 16:9',
    'wall.phone': 'スマホ縦',
    'gallery.card': 'メッセージカード',
    'gallery.item': 'No. {n}',
    'gallery.open': '{name}を拡大',
    'file.failed': '未受信',
    'file.n': 'ファイル {n}',
    'files.none': 'ダウンロードできるファイルがありません',
    'fail.title.one': 'ファイル{count}件を受け取れませんでした',
    'fail.title.other': 'ファイル{count}件を受け取れませんでした',
    'fail.text': '決済と所有の記録はそのままです。「もう一度受け取る」を押してください。',
    'fail.retry': 'もう一度受け取る',
    'fail.still': 'まだ届いていないファイルがあります。少し待ってからもう一度お試しください。',
    'fail.done': 'すべて受け取りました',
    'refund.title': '返金ポリシー',
    'refund.text': 'devnetのテスト決済(test USDC)のため、実際の返金取引はありません。もう一度受け取っても届かない場合は、領収書リンクをSoliveチームにお知らせください。',
    'history.title': '購入履歴',
    'history.date': '日付',
    'history.product': '商品',
    'history.amount': '金額',
    'history.receipt': '領収書',
    'history.note': '金額の単位は{token}です。実際のお金ではありません。',
    'kind.personal': '名前ボイス',
    'personal.title': '{name}さんへ — {occasion}メッセージ',
    'occ.birthday': 'お誕生日',
    'occ.cheer': '応援',
    'occ.goodnight': 'おやすみ',
    'personal.track': '{name}さん',
    'personal.lang': '{lang}のメッセージ',
    'personal.making': 'ソルミが今ボイスを作っています。数秒で届きます。',
    'personal.check': 'もう一度確認',
    'personal.failed': 'ボイスを作れませんでした。',
    'personal.retry': 'もう一度作る',
    'personal.gaveUp': '3回とも作れませんでした。領収書リンクをSoliveチームにお知らせください。',
    'personal.cannotMake': 'ボイスを作れませんでした。領収書リンクを添えてSoliveチームにお問い合わせください。',
  },
};

// ── pure helpers ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The product object of a collection item, read whichever way the server spells it (D1 row: title_ko · price_units ·
 * preview_url; camelCase: titleKo · priceUnits · previewUrl; or title: {ko, en, ja}).
 * → {id, kind, title: {ko?, en?, ja?}, priceUnits: number|null, previewUrl: string|null}
 */
export function readProduct(p) {
  const src = p && typeof p === 'object' ? p : {};
  const pick = (base) => {
    const out = {};
    for (const l of LANGS) {
      const nested = src[base] && typeof src[base] === 'object' ? src[base][l] : undefined;
      const v = src[`${base}_${l}`] ?? src[`${base}${l[0].toUpperCase()}${l.slice(1)}`] ?? nested;
      if (typeof v === 'string' && v.trim()) out[l] = v.trim();
    }
    if (!Object.keys(out).length && typeof src[base] === 'string' && src[base].trim()) out.en = src[base].trim();
    return out;
  };
  return {
    id: String(src.id ?? src.productId ?? ''),
    kind: String(src.kind ?? ''),
    title: pick('title'),
    priceUnits: toUnits(src.price_units ?? src.priceUnits),
    previewUrl: sameSitePath(src.preview_url ?? src.previewUrl),
  };
}

function pageOrigin() {
  try {
    const o = globalThis.location?.origin;
    return o && o !== 'null' ? o : OFF_PAGE;
  } catch {
    return OFF_PAGE;
  }
}

/**
 * A link on this site, as a path (+ query), or null. Read with new URL(…) against the page and kept only when the
 * origin is the page's own (review r1 #5): "//host", "/\host", "https://elsewhere", "javascript:", "data:" all fall out.
 */
export function sameSitePath(value, origin = pageOrigin()) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const base = new URL(origin);
    const u = new URL(value.trim(), base);
    return u.origin === base.origin ? `${u.pathname}${u.search}` : null;
  } catch {
    return null;
  }
}

/** url + one query parameter. */
export function withParam(url, key, value) {
  return `${url}${url.includes('?') ? '&' : '?'}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

function toUnits(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** {ko, en, ja} → text in lang, else English, else any. */
export function localized(map, lang) {
  return map?.[lang] || map?.en || map?.ko || map?.ja || '';
}

/** Receipt link, always devnet: built from the signature; a server link is used only if it already says devnet. */
export function explorerUrl(item) {
  const sig = typeof item?.signature === 'string' ? item.signature.trim() : '';
  if (SIGNATURE.test(sig)) return `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
  try {
    const u = new URL(String(item?.explorer ?? ''));
    if (u.origin === 'https://explorer.solana.com' && u.pathname.startsWith('/tx/') && u.searchParams.get('cluster') === 'devnet') return u.href;
  } catch { /* not a URL */ }
  return null;
}

/** Same-site file address: the server's url when it is on this site under /api/files/, otherwise built from id + name. */
export function fileUrl(productId, file) {
  const u = sameSitePath(file?.url);
  if (u && u.startsWith('/api/files/')) return u;
  return `/api/files/${encodeURIComponent(productId)}/${encodeURIComponent(String(file?.name ?? ''))}`;
}

/** "ja-2.mp3" → {lang:'ja', n:2}; other names → null. */
export function trackInfo(name) {
  const m = /^(ko|en|ja)[-_](\d{1,3})\.[a-z0-9]+$/i.exec(String(name ?? ''));
  return m ? { lang: m[1].toLowerCase(), n: Number(m[2]) } : null;
}

/** Which wallpaper a file is: 'desktop' | 'phone' (by name, then by WxH in the name, then by position). */
export function wallpaperSlot(name, index) {
  const s = String(name ?? '');
  if (/desktop|(^|[^a-z])pc([^a-z]|$)|landscape|wide/i.test(s)) return 'desktop';
  if (/phone|mobile|portrait/i.test(s)) return 'phone';
  const m = /(\d{3,5})x(\d{3,5})/i.exec(s);
  if (m) return Number(m[1]) >= Number(m[2]) ? 'desktop' : 'phone';
  return index === 0 ? 'desktop' : 'phone';
}

/** "desktop-2560x1440.jpg" → "2560 × 1440"; null when the name carries no size. */
export function resolutionFrom(name) {
  const m = /(\d{3,5})x(\d{3,5})/i.exec(String(name ?? ''));
  return m ? `${m[1]} × ${m[2]}` : null;
}

/**
 * A gallery picture's shape from its pixel size: 'square' (sides within 2 %) or ''. Square pictures (the sticker pack's
 * 512² stickers, the 1024² profile icons — Task G) get square tiles, so their sides are not cut off by the 2:3 tile.
 */
export function shotShape(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!(w > 0 && h > 0)) return '';
  return Math.abs(w - h) <= 0.02 * Math.max(w, h) ? 'square' : '';
}

/**
 * A collection item's made-to-order part (src/worker/collection.js) → {name, occasion, lang, status, retry, retryInMs}
 * or null. status: making · ready · failed; anything unknown counts as making. A failed one may come without a name (a
 * paid order whose name row is missing, F1 review m9): it is still this kind of item, titled by the product.
 */
export function readPersonal(item) {
  const p = item?.personal;
  if (!p || typeof p !== 'object') return null;
  const name = typeof p.name === 'string' ? p.name.trim().slice(0, 40) : '';
  if (!name && p.status !== 'failed') return null;
  const retry = p.status === 'failed' && p.retry === true;
  const wait = Number(p.retryInMs);
  return {
    name,
    occasion: OCCASIONS.includes(p.occasion) ? p.occasion : null,
    lang: LANGS.includes(p.lang) ? p.lang : null,
    status: ['ready', 'failed'].includes(p.status) ? p.status : 'making',
    retry,
    retryInMs: retry && Number.isFinite(wait) && wait > 0 ? Math.min(wait, 60_000) : 0,
  };
}

/**
 * The page's watch over a voice being made (pure). → {schedule, count}: whether to look again in WATCH_MS, and the
 * looks used. A look put off because a track is playing (deferred) does not use one up (F1 review m9).
 */
export function watchNext({ making, count, deferred = false, max = WATCH_MAX }) {
  if (!making) return { schedule: false, count: 0 };
  if (deferred) return { schedule: true, count };
  if (count >= max) return { schedule: false, count };
  return { schedule: true, count: count + 1 };
}

/**
 * "Try again" on a failed voice (R52 · R4 review r1 m3): how long the button still waits before the reload (ms, pure).
 * retryInMs was the server's wait when the list was drawn (drawnAt); time spent on the page since then counts.
 */
export function remakeWaitMs(retryInMs, drawnAt, now) {
  const wait = Number(retryInMs);
  if (!Number.isFinite(wait) || wait <= 0) return 0;
  const gone = Number(now) - Number(drawnAt);
  return Math.max(0, Math.round(wait - (Number.isFinite(gone) && gone > 0 ? gone : 0)));
}

/**
 * The line under a failed voice (pure): 'personal.failed' while it can be tried again; then 'personal.gaveUp' (its
 * attempts are used up) or, for a paid order without its name (never tried, F1 review m9 · R52 m4), 'personal.cannotMake'.
 */
export function failedNote(me) {
  if (me?.retry) return 'personal.failed';
  return me?.name ? 'personal.gaveUp' : 'personal.cannotMake';
}

/** paidAt as unix ms (accepts ms, seconds or an ISO string) or null. */
export function toMillis(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' || /^\d+$/.test(String(v))) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n < 1e12 ? n * 1000 : n;
  }
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

function slug(s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
}

function downloadName(prod, name) {
  const base = slug(prod.title.en || prod.id) || 'solive';
  return `${base}-${String(name).replace(/[\\/:*?"<>|]+/g, '_')}`;
}

const isImageUrl = (u) => typeof u === 'string' && /\.(jpe?g|png|webp|gif|avif)$/i.test(u);

function mmss(sec) {
  const total = Math.max(0, Math.round(sec));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

// Static, trusted SVG markup (no user data) — inserted with innerHTML.
const SVG = {
  play: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M8 5.6v12.8a1 1 0 0 0 1.53.85l10.1-6.4a1 1 0 0 0 0-1.7L9.53 4.75A1 1 0 0 0 8 5.6z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/></svg>',
  download: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 19.5h14"/></svg>',
  external: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 5h5v5"/><path d="M19 5 11 13"/><path d="M17 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h4"/></svg>',
  star: '<svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true"><path d="M32 6C33.5 25 37 30.5 58 32C37 33.5 33.5 39 32 58C30.5 39 27 33.5 6 32C27 30.5 30.5 25 32 6Z" fill="currentColor"/></svg>',
  alert: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/><circle cx="12" cy="16.4" r=".6" fill="currentColor"/></svg>',
};

// ── page ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const codeOf = (status) => (typeof status === 'number' ? `http_${status}` : String(status));

export function mount(root, ctx) {
  const { ui, api, wallet, t } = ctx;
  const { el } = ui;
  const tt = ui.makeT(STR);
  const lang = LANGS.includes(ctx.lang) ? ctx.lang : 'en';
  const dateFmt = new Intl.DateTimeFormat(LOCALE[lang], { dateStyle: 'medium' });
  const timeFmt = new Intl.DateTimeFormat(LOCALE[lang], { timeStyle: 'short' });

  let alive = true;
  let seq = 0; // newest load wins
  let view = null; // 'loading' | 'gate' | 'empty' | 'items' | 'error'
  let shownKey = null; // the list on screen (a reload that brings the same list keeps the page and its files)
  let lastSession = wallet.state().session;
  let cookieGone = false; // the server said 401 while the header may still think it is signed in (review r1 #4)
  let debounce = 0;
  let res = null; // resources of the list on screen: {ac, imgs, whenVisible, stop, closeSheet}
  const player = { slot: null, row: null };
  let watchTimer = 0; // made to order: the next look while a voice is being made
  let watchCount = 0;

  const icon = (name, cls = 'vault-icon') => {
    const span = el('span', { class: cls, attrs: { 'aria-hidden': 'true' } });
    span.innerHTML = SVG[name];
    return span;
  };

  // one player for the page; it lives in the outlet so tests (and the router clearing the outlet) can see it
  const audio = el('audio', { class: 'vault-audio', preload: 'none' });
  const body = el('div', { class: 'vault' });
  root.append(body, audio);

  // ── files ──
  // slot: one paid file. state 'idle' (nothing asked yet) → 'loading' → 'ok' | 'failed'
  function makeSlot(productId, file, index) {
    const url = fileUrl(productId, file);
    const slot = {
      name: String(file.name),
      url,
      src: url, // what is loaded (download again adds ?again=n, so a failed picture is asked anew)
      href: withParam(url, 'download', '1'), // direct download link: the Worker answers it as an attachment
      index,
      state: 'idle',
      code: null,
      duration: null,
      tries: 0,
      subs: new Set(),
      set(state, code = null) {
        slot.state = state;
        slot.code = code;
        slot.notify();
      },
      notify() {
        for (const f of [...slot.subs]) f(slot);
      },
    };
    return slot;
  }

  /** → the slot's state once it is no longer 'loading'. */
  const settled = (slot) => new Promise((resolve) => {
    if (slot.state !== 'loading') return resolve(slot.state);
    const f = () => {
      if (slot.state === 'loading') return;
      slot.subs.delete(f);
      resolve(slot.state);
    };
    slot.subs.add(f);
  });

  function newResources() {
    const ac = new AbortController();
    const watched = new Map(); // node → start()
    const io = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          io.unobserve(e.target);
          const start = watched.get(e.target);
          watched.delete(e.target);
          start?.();
        }
      }, { rootMargin: AHEAD })
      : null;
    return {
      ac,
      imgs: new Set(),
      closeSheet: null,
      /** start() once node comes near the screen (at once without IntersectionObserver) */
      whenVisible(node, start) {
        if (!io) return void start();
        watched.set(node, start);
        io.observe(node);
      },
      stop() {
        io?.disconnect();
        watched.clear();
      },
    };
  }

  function dropResources() {
    if (!res) return;
    const r = res;
    res = null;
    r.closeSheet?.();
    r.ac.abort();
    r.stop();
    stopAudio();
    for (const img of r.imgs) if (!img.complete) img.removeAttribute('src'); // a picture still on its way
    r.imgs.clear();
  }

  /** HEAD the file: why did it not load? → HTTP status, 'network' or 'aborted'. */
  async function checkFile(slot) {
    const r = res;
    if (!r) return 'aborted';
    try {
      const out = await fetch(slot.src, { method: 'HEAD', credentials: 'same-origin', cache: 'no-store', signal: r.ac.signal });
      return out.status;
    } catch {
      return r.ac.signal.aborted ? 'aborted' : 'network';
    }
  }

  /** The cookie is gone (401): ask the header to re-check and show the sign-in prompt (review r1 #2 · #4). */
  function sessionLost() {
    cookieGone = true;
    if (wallet.state().session) wallet.refreshSession().catch(() => {});
    showGate();
  }

  /**
   * A file did not load and HEAD says status. 401 → sign in again. 403 → the list again (the cookie is for another
   * wallet). 200 → its bytes arrived but do not decode (pictures: not delivered either). Else → not delivered.
   */
  function fileTrouble(slot, status, { ok200 } = {}) {
    if (status === 'aborted') return;
    if (status === 401) return sessionLost();
    if (status === 200 && ok200) return ok200();
    slot.set('failed', status === 200 ? 'decode' : codeOf(status));
    if (status === 403) load({ quiet: true });
  }

  /** Download again: pictures load anew (?again=n skips any cached error); tracks are checked with HEAD. */
  async function retrySlot(slot) {
    const r = res;
    if (!r || slot.state !== 'failed') return slot.state;
    if (slot.kind === 'picture') {
      slot.tries += 1;
      slot.src = withParam(slot.url, 'again', String(slot.tries));
      slot.set('loading');
      return settled(slot);
    }
    slot.set('loading');
    const status = await checkFile(slot);
    if (!alive || res !== r) return 'aborted';
    if (status === 200) slot.set('idle');
    else fileTrouble(slot, status);
    return slot.state;
  }

  // ── audio ──
  function markRow(row, playing) {
    if (!row) return;
    row.classList.toggle('is-playing', playing);
    row.querySelector('.vault-track__play')?.setAttribute('aria-pressed', playing ? 'true' : 'false');
  }
  function setProgress(row, frac) {
    row?.style.setProperty('--p', String(Math.max(0, Math.min(1, frac || 0))));
  }
  const onPlay = () => markRow(player.row, true);
  const onPause = () => markRow(player.row, false);
  const onEnded = () => {
    markRow(player.row, false);
    setProgress(player.row, 0);
  };
  const onTime = () => {
    if (player.row && audio.duration > 0) setProgress(player.row, audio.currentTime / audio.duration);
  };
  const onCanPlay = () => {
    if (player.slot?.state === 'loading') player.slot.set('ok');
  };
  const onDuration = () => {
    const s = player.slot;
    if (s && Number.isFinite(audio.duration) && audio.duration > 0 && s.duration !== audio.duration) {
      s.duration = audio.duration;
      s.notify();
    }
  };
  const onAudioError = () => {
    const slot = player.slot;
    const r = res;
    if (!slot || !r || !audio.getAttribute('src')) return;
    markRow(player.row, false);
    checkFile(slot).then((status) => {
      if (!alive || res !== r) return;
      if (player.slot === slot && status !== 'aborted') stopAudio();
      fileTrouble(slot, status, {
        // the file is there: this browser could not play it (a codec, not a delivery problem)
        ok200: () => {
          slot.set('idle');
          ui.toast(tt('play.error'), { kind: 'error' });
        },
      });
    });
  };
  const AUDIO_EVENTS = { play: onPlay, pause: onPause, ended: onEnded, timeupdate: onTime, canplay: onCanPlay, loadedmetadata: onDuration, durationchange: onDuration, error: onAudioError };
  for (const [k, f] of Object.entries(AUDIO_EVENTS)) audio.addEventListener(k, f);

  function stopAudio() {
    try {
      audio.pause();
    } catch { /* ignore */ }
    if (audio.getAttribute('src')) {
      audio.removeAttribute('src');
      try {
        audio.load();
      } catch { /* ignore */ }
    }
    if (player.slot?.state === 'loading') player.slot.set('idle');
    markRow(player.row, false);
    setProgress(player.row, 0);
    player.slot = null;
    player.row = null;
  }

  function toggleTrack(slot, row) {
    if (!res || slot.state === 'failed') return;
    if (player.slot === slot && audio.getAttribute('src')) {
      if (audio.paused) audio.play().catch(playFailed);
      else audio.pause();
      return;
    }
    if (player.row && player.row !== row) {
      markRow(player.row, false);
      setProgress(player.row, 0);
    }
    if (player.slot && player.slot !== slot && player.slot.state === 'loading') player.slot.set('idle');
    player.slot = slot;
    player.row = row;
    if (slot.state === 'idle') slot.set('loading');
    audio.src = slot.src; // streamed from the same-site URL (the cookie rides along); the browser keeps it for an hour
    audio.play().catch(playFailed);
  }
  function playFailed(e) {
    // a pause / another track (AbortError) · a source that failed (NotSupportedError — its 'error' event says why)
    if (!alive || e?.name === 'AbortError' || e?.name === 'NotSupportedError') return;
    markRow(player.row, false);
    if (player.slot?.state === 'loading') player.slot.set('idle');
    ui.toast(tt('play.error'), { kind: 'error' });
  }

  // ── pictures ──
  /** A picture of a paid file: loads when its box comes into view; shown only once it decoded (review r1 #1). */
  function bindPicture(box, img, slot) {
    const r = res;
    slot.kind = 'picture';
    r.imgs.add(img);
    img.addEventListener('load', () => {
      if (res === r && slot.state === 'loading' && img.getAttribute('src') === slot.src) slot.set('ok');
    });
    img.addEventListener('error', () => {
      if (res !== r || slot.state !== 'loading' || img.getAttribute('src') !== slot.src) return;
      checkFile(slot).then((status) => {
        if (alive && res === r && slot.state === 'loading') fileTrouble(slot, status);
      });
    });
    slot.subs.add(() => {
      box.dataset.state = slot.state;
      if (slot.state === 'loading' && img.getAttribute('src') !== slot.src) img.src = slot.src;
    });
    r.whenVisible(box, () => {
      if (slot.state === 'idle') slot.set('loading');
    });
  }

  // ── pieces ──
  function receiptLink(item, { withSig = false } = {}) {
    const href = explorerUrl(item);
    if (!href) return el('span', { class: 'muted', text: '—' });
    return el('a', {
      class: 'vault-receipt',
      href,
      target: '_blank',
      rel: 'noopener noreferrer',
      attrs: { 'aria-label': tt('receipt.label'), title: t('common.explorer') },
    }, withSig ? el('span', { class: 'vault-receipt__sig', text: ui.shortAddr(item.signature) }) : tt('receipt'), icon('external'));
  }

  /** A download link that goes straight to the file (?download=1); off only while the file is known to be missing. */
  function syncDownload(a, slot, prod) {
    const sync = () => {
      if (slot.state === 'failed') {
        a.removeAttribute('href');
        a.removeAttribute('download');
        a.setAttribute('aria-disabled', 'true');
      } else {
        a.href = slot.href;
        a.download = slot.downloadAs || downloadName(prod, slot.name);
        a.removeAttribute('aria-disabled');
      }
      a.dataset.state = slot.state;
    };
    slot.subs.add(sync);
    sync();
    return a;
  }

  function downloadLink(slot, prod, { cls = '', label, sub = null, slotName = null } = {}) {
    return syncDownload(el('a', {
      class: `btn vault-dl ${cls}`.trim(),
      dataset: slotName ? { slot: slotName } : undefined,
    }, icon('download'), el('span', { class: 'vault-dl__label', text: label }), sub ? el('small', { class: 'vault-dl__sub amount', text: sub }) : null), slot, prod);
  }

  function failPanel(slots) {
    const title = el('strong', { class: 'vault-fail__title' });
    const retry = el('button', { class: 'btn btn--primary btn--sm vault-fail__retry', type: 'button', text: tt('fail.retry') });
    const node = el('div', { class: 'vault-fail', hidden: true, attrs: { role: 'status' } },
      el('div', { class: 'vault-fail__main' },
        icon('alert', 'vault-fail__icon'),
        el('div', { class: 'vault-fail__text' }, title, el('p', { text: tt('fail.text') }))),
      retry,
      el('p', { class: 'vault-fail__policy' }, el('strong', { text: tt('refund.title') }), ' ', tt('refund.text')));
    const update = () => {
      const n = slots.filter((s) => s.state === 'failed').length;
      if (n) node.hidden = false;
      else if (!retry.disabled) node.hidden = true; // stays up while download again is still running
      if (n) title.textContent = tt(n === 1 ? 'fail.title.one' : 'fail.title.other', { count: n });
    };
    for (const s of slots) s.subs.add(update);
    retry.addEventListener('click', async () => {
      const r = res;
      const failed = slots.filter((s) => s.state === 'failed');
      if (!r || !failed.length) return;
      retry.disabled = true;
      await Promise.all(failed.map(retrySlot));
      if (!alive || res !== r) return;
      retry.disabled = false;
      update();
      const still = slots.some((s) => s.state === 'failed');
      ui.toast(tt(still ? 'fail.still' : 'fail.done'), { kind: still ? 'error' : 'success' });
    });
    return node;
  }

  /** Product cover: the public preview picture (never a paid file). */
  function coverImage(prod, title) {
    const url = isImageUrl(prod.previewUrl) ? prod.previewUrl : (prod.id ? `/img/products/${encodeURIComponent(prod.id)}.jpg` : null);
    const box = el('div', { class: 'vault-voice__cover' });
    if (!url) {
      box.classList.add('is-empty');
      box.append(icon('star', 'vault-voice__star'));
      return box;
    }
    const img = el('img', { src: url, alt: title, loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => {
      box.classList.add('is-empty');
      img.replaceWith(icon('star', 'vault-voice__star'));
    }, { once: true });
    box.append(img);
    return box;
  }

  /** @param {{trackName?: string, summary?: string}} [own] a made-to-order voice: its one track's name and the line under the cover */
  function voiceView(prod, title, slots, own = {}) {
    const rows = slots.map((slot, i) => {
      slot.kind = 'track';
      const info = trackInfo(slot.name);
      const name = own.trackName || (info ? tt('track.lang', { lang: tt(`lang.${info.lang}`), n: info.n }) : tt('track.n', { n: i + 1 }));
      const play = el('button', {
        class: 'vault-track__play',
        type: 'button',
        attrs: { 'aria-pressed': 'false', 'aria-label': tt('play.label', { name }) },
      }, icon('play', 'vault-track__icon vault-track__icon--play'), icon('pause', 'vault-track__icon vault-track__icon--pause'));
      const time = el('span', { class: 'vault-track__time amount' });
      const dl = syncDownload(el('a', { class: 'vault-track__dl', attrs: { 'aria-label': tt('download.named', { name }), title: tt('download') } }, icon('download')), slot, prod);
      const row = el('li', { class: 'vault-track', dataset: { state: slot.state, name } },
        play,
        el('span', { class: 'vault-track__no amount', text: String(i + 1).padStart(2, '0') }),
        el('span', { class: 'vault-track__name', text: name }),
        el('span', { class: 'vault-track__bar', attrs: { 'aria-hidden': 'true' } }, el('i')),
        time,
        dl);
      play.addEventListener('click', () => toggleTrack(slot, row));
      slot.subs.add(() => {
        row.dataset.state = slot.state;
        play.disabled = slot.state === 'failed';
        if (slot.state === 'failed' && player.slot === slot) stopAudio();
        time.textContent = slot.state === 'failed' ? tt('file.failed') : slot.duration ? mmss(slot.duration) : '';
      });
      return row;
    });
    const langs = [...new Set(slots.map((s) => trackInfo(s.name)?.lang).filter(Boolean))];
    return el('div', { class: 'vault-voice' },
      el('div', { class: 'vault-voice__aside' },
        coverImage(prod, title),
        el('p', { class: 'vault-voice__summary' },
          el('strong', { text: tt(slots.length === 1 ? 'voice.tracks.one' : 'voice.tracks.other', { count: slots.length }) }),
          own.summary ? el('span', { text: own.summary })
            : langs.length ? el('span', { text: langs.map((l) => tt(`lang.${l}`)).join(' · ') }) : null)),
      el('ol', { class: 'vault-tracks' }, rows));
  }

  function wallpaperView(prod, title, slots) {
    const by = {};
    const extra = [];
    slots.forEach((s, i) => {
      const k = wallpaperSlot(s.name, i);
      if (!by[k]) by[k] = s;
      else extra.push(s);
    });
    const frame = (slot, kind) => {
      const img = el('img', { alt: `${title} · ${tt(`wall.${kind}`)}`, decoding: 'async' });
      const fig = el('figure', { class: `vault-wall__frame vault-wall__frame--${kind}`, dataset: { state: slot.state } }, img,
        el('span', { class: 'vault-wall__missing', text: tt('file.failed') }));
      bindPicture(fig, img, slot);
      return fig;
    };
    const kinds = ['desktop', 'phone'].filter((k) => by[k]);
    return el('div', { class: 'vault-wallpaper' },
      el('div', { class: `vault-wall${kinds.length === 2 ? ' vault-wall--pair' : ''}` }, kinds.map((k) => frame(by[k], k))),
      el('div', { class: 'vault-wall__actions' },
        kinds.map((k, i) => downloadLink(by[k], prod, {
          cls: i === 0 ? 'btn--primary' : 'btn--ghost',
          label: tt(`wall.${k}`),
          sub: resolutionFrom(by[k].name),
          slotName: k,
        })),
        extra.map((s) => downloadLink(s, prod, { cls: 'btn--ghost', label: tt('file.n', { n: s.index + 1 }) }))));
  }

  function galleryView(prod, title, slots) {
    const lead = slots.findIndex((s) => !/message|card|letter/i.test(s.name));
    return el('div', { class: 'vault-gallery', dataset: { count: String(slots.length) } }, slots.map((slot, i) => {
      const isCard = /message|card|letter/i.test(slot.name);
      const label = isCard ? tt('gallery.card') : tt('gallery.item', { n: i + 1 });
      const img = el('img', { alt: `${title} · ${label}`, decoding: 'async' });
      const btn = el('button', {
        class: `vault-shot${isCard ? ' vault-shot--card' : ''}${i === lead && slots.length >= 5 ? ' vault-shot--lead' : ''}`,
        type: 'button',
        disabled: true,
        dataset: { state: slot.state },
        attrs: { 'aria-label': tt('gallery.open', { name: label }) },
      }, img, el('span', { class: 'vault-shot__label', text: isCard ? label : String(i + 1).padStart(2, '0') }),
      el('span', { class: 'vault-shot__missing', text: tt('file.failed') }));
      btn.addEventListener('click', () => openShot(prod, title, slot, label));
      // the tile takes the picture's shape once it is decoded: square → a square tile (collection.css)
      img.addEventListener('load', () => btn.classList.toggle('vault-shot--square', shotShape(img.naturalWidth, img.naturalHeight) === 'square'));
      slot.subs.add(() => { btn.disabled = slot.state !== 'ok'; });
      bindPicture(btn, img, slot);
      return btn;
    }));
  }

  async function openShot(prod, title, slot, label) {
    const r = res;
    if (!r || slot.state !== 'ok') return;
    await ui.sheet({
      title,
      className: 'sheet--vault-shot',
      body: (close) => {
        r.closeSheet = () => close(null);
        return el('figure', { class: 'vault-lightbox' },
          el('img', { src: slot.src, alt: `${title} · ${label}` }), // the picture already on screen (browser cache)
          el('figcaption', { class: 'vault-lightbox__bar' },
            el('span', { class: 'vault-lightbox__label', text: label }),
            el('a', { class: 'btn btn--primary btn--sm', href: slot.href, download: downloadName(prod, slot.name) }, icon('download'), tt('download'))));
      },
      actions: [{ label: t('common.close'), value: null }],
    });
    if (r.closeSheet) r.closeSheet = null;
  }

  function filesView(prod, slots) {
    return el('ul', { class: 'vault-files' }, slots.map((s) => el('li', {}, downloadLink(s, prod, { cls: 'btn--ghost', label: tt('file.n', { n: s.index + 1 }) }))));
  }

  /**
   * "Try again" on a failed voice: a plain reload starts the next attempt on the server, then it is watched again. The
   * server takes a failed one again only 20 s after it failed (retryInMs, counted from when the list was drawn —
   * remakeWaitMs): until then the button waits, then reloads.
   */
  async function remake(btn, waitMs = 0) {
    btn.disabled = true;
    watchCount = 0;
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs + 300));
      if (!alive || !btn.isConnected) return;
    }
    await load({ quiet: true });
    if (alive && btn.isConnected) btn.disabled = false;
  }

  /** One paid order of a made-to-order voice (Task F1): its own file once made, or how the making goes. */
  function personalBlock(item, me) {
    const prod = readProduct(item.product);
    const occasion = me.occasion ? tt(`occ.${me.occasion}`) : '';
    const title = me.name ? (occasion ? tt('personal.title', { name: me.name, occasion }) : me.name)
      : localized(prod.title, lang) || tt('kind.personal'); // no name row (m9): the product's own title
    const ms = toMillis(item.paidAt);
    const head = el('header', { class: 'vault-item__head' },
      el('div', { class: 'vault-item__titles' },
        el('p', { class: 'vault-item__kind', text: tt('kind.personal') }),
        el('h2', { class: 'vault-item__title title', text: title })),
      el('div', { class: 'vault-item__meta' },
        el('span', { class: 'tag', text: t('tag.digital') }),
        ms ? el('span', { class: 'vault-item__date', text: tt('bought', { date: dateFmt.format(ms) }) }) : null,
        receiptLink(item)));
    const file = (Array.isArray(item.files) ? item.files : []).find((f) => f && typeof f.name === 'string' && f.name);
    let content;
    let slots = [];
    if (me.status === 'ready' && file) {
      const slot = makeSlot(prod.id, file, 0);
      slot.downloadAs = `solumi-name-voice${me.occasion ? `-${me.occasion}` : ''}.mp3`; // never the order id
      slots = [slot];
      content = voiceView(prod, title, slots, {
        trackName: tt('personal.track', { name: me.name }),
        summary: me.lang ? tt('personal.lang', { lang: tt(`lang.${me.lang}`) }) : '',
      });
    } else if (me.status === 'failed') {
      const again = me.retry ? el('button', { class: 'btn btn--primary btn--sm vault-made__retry', type: 'button', text: tt('personal.retry') }) : null;
      const drawnAt = Date.now(); // retryInMs is "from now": a press later waits only what is left of it (m3)
      again?.addEventListener('click', () => remake(again, remakeWaitMs(me.retryInMs, drawnAt, Date.now())));
      content = el('div', { class: 'vault-made vault-made--failed', attrs: { role: 'status' } },
        icon('alert', 'vault-fail__icon'),
        el('p', { class: 'vault-made__text', text: tt(failedNote(me)) }),
        again,
        me.retry ? null : el('p', { class: 'vault-fail__policy' }, el('strong', { text: tt('refund.title') }), ' ', tt('refund.text')));
    } else {
      const check = el('button', { class: 'btn btn--ghost btn--sm vault-made__check', type: 'button', text: tt('personal.check') });
      check.addEventListener('click', async () => {
        check.disabled = true;
        watchCount = 0;
        await load({ quiet: true, watch: true });
        if (alive && check.isConnected) check.disabled = false;
      });
      content = el('div', { class: 'vault-made vault-made--making', attrs: { role: 'status' } },
        el('span', { class: 'vault-made__spin', attrs: { 'aria-hidden': 'true' } }),
        el('p', { class: 'vault-made__text', text: tt('personal.making') }),
        check);
    }
    return el('section', { class: 'vault-item vault-item--voice_pack vault-item--personal glass', dataset: { kind: prod.kind || 'voice_pack', made: me.status } },
      head, slots.length ? failPanel(slots) : null, content);
  }

  function productBlock(item) {
    const me = readPersonal(item);
    if (me) return personalBlock(item, me);
    const prod = readProduct(item.product);
    const title = localized(prod.title, lang) || tt('kind.other');
    const kind = ['voice_pack', 'wallpaper', 'collection', 'image_set'].includes(prod.kind) ? prod.kind : 'other';
    const files = (Array.isArray(item.files) ? item.files : []).filter((f) => f && typeof f.name === 'string' && f.name);
    const slots = files.map((f, i) => makeSlot(prod.id, f, i));
    const ms = toMillis(item.paidAt);
    const head = el('header', { class: 'vault-item__head' },
      el('div', { class: 'vault-item__titles' },
        el('p', { class: 'vault-item__kind', text: tt(`kind.${kind}`) }),
        el('h2', { class: 'vault-item__title title', text: title })),
      el('div', { class: 'vault-item__meta' },
        el('span', { class: 'tag', text: t('tag.digital') }),
        ms ? el('span', { class: 'vault-item__date', text: tt('bought', { date: dateFmt.format(ms) }) }) : null,
        receiptLink(item)));
    let content;
    if (!slots.length) content = el('p', { class: 'vault-item__none muted', text: tt('files.none') });
    else if (kind === 'voice_pack') content = voiceView(prod, title, slots);
    else if (kind === 'wallpaper') content = wallpaperView(prod, title, slots);
    else if (kind === 'collection' || kind === 'image_set') content = galleryView(prod, title, slots);
    else content = filesView(prod, slots);
    return el('section', { class: `vault-item vault-item--${kind} glass`, dataset: { kind: prod.kind || 'other' } },
      head, slots.length ? failPanel(slots) : null, content);
  }

  function historyView(items) {
    const rows = items.map((item) => {
      const prod = readProduct(item.product);
      const ms = toMillis(item.paidAt);
      const units = toUnits(item.amountUnits) ?? prod.priceUnits;
      return el('tr', {},
        el('td', { class: 'vault-table__date' }, ms
          ? el('time', { dateTime: new Date(ms).toISOString() },
            el('span', { text: dateFmt.format(ms) }), ' ', el('span', { class: 'vault-table__time', text: timeFmt.format(ms) }))
          : '—'),
        el('th', { class: 'vault-table__product', attrs: { scope: 'row' }, text: localized(prod.title, lang) || tt('kind.other') }),
        el('td', { class: 'vault-table__amount amount', text: units === null ? '—' : ui.fmt(units) }),
        el('td', { class: 'vault-table__receipt' }, receiptLink(item, { withSig: true })));
    });
    return el('section', { class: 'vault-history glass', attrs: { 'aria-labelledby': 'vault-history-title' } },
      el('h2', { class: 'vault-history__title title', id: 'vault-history-title', text: tt('history.title') }),
      el('div', { class: 'vault-table__wrap' },
        el('table', { class: 'vault-table' },
          el('thead', {}, el('tr', {}, ['date', 'product', 'amount', 'receipt'].map((k) => el('th', { attrs: { scope: 'col' }, class: `vault-table__h--${k}`, text: tt(`history.${k}`) })))),
          el('tbody', {}, rows))),
      el('p', { class: 'vault-history__note', text: tt('history.note', { token: t('token.name') }) }));
  }

  const walletChip = el('span', { class: 'vault-top__wallet' });
  function updateWalletChip() {
    const s = wallet.state();
    const addr = s.session && s.wallet?.address === s.session ? s.wallet.address : null;
    walletChip.textContent = addr ? tt('wallet', { address: ui.shortAddr(addr) }) : '';
    walletChip.hidden = !addr;
  }

  function top(count) {
    updateWalletChip();
    return el('header', { class: 'vault-top' },
      el('div', { class: 'vault-top__text' },
        el('p', { class: 'vault-top__eyebrow', text: tt('eyebrow') }),
        el('h1', { class: 'vault-top__title title', text: t('page.collection') })),
      count === null ? null : el('p', { class: 'vault-top__sub' },
        el('span', { class: 'vault-top__count', text: tt(count === 1 ? 'count.one' : 'count.other', { count }) }),
        walletChip));
  }

  // ── views ──
  function show(name, ...nodes) {
    dropResources();
    clearTimeout(watchTimer);
    watchTimer = 0;
    view = name;
    body.replaceChildren(...nodes);
  }

  function showLoading() {
    show('loading', top(null), el('p', { class: 'vault-loading', attrs: { role: 'status' }, text: t('common.loading') }));
  }

  const gateButton = el('button', { class: 'btn btn--primary vault-gate__action', type: 'button' });
  gateButton.addEventListener('click', signIn);
  /** Connected wallet but no live sign-in (no session, or the server just said 401) → "sign in with wallet". */
  function gateLabel() {
    const s = wallet.state();
    const signedIn = !!s.wallet && s.session === s.wallet.address && !cookieGone;
    gateButton.textContent = s.wallet && !signedIn ? t('wallet.login') : tt('gate.connect');
  }

  function showGate() {
    shownKey = null;
    gateLabel();
    if (view === 'gate') return;
    show('gate', el('section', { class: 'vault-gate glass' },
      icon('star', 'vault-gate__star'),
      el('p', { class: 'vault-top__eyebrow', text: t('page.collection') }),
      el('h1', { class: 'vault-gate__title title', text: tt('gate.title') }),
      el('p', { class: 'vault-gate__text', text: tt('gate.text') }),
      el('div', { class: 'vault-gate__actions' },
        gateButton,
        el('a', { class: 'btn btn--ghost', href: '#/explore', text: t('nav.explore') }))));
  }

  function showEmpty() {
    show('empty', top(0), el('section', { class: 'vault-empty glass' },
      icon('star', 'vault-gate__star'),
      el('h2', { class: 'vault-gate__title title', text: tt('empty.title') }),
      el('p', { class: 'vault-gate__text', text: tt('empty.text') }),
      el('a', { class: 'btn btn--primary', href: '#/explore', text: t('nav.explore') })));
  }

  function showError(err) {
    shownKey = null;
    show('error', top(null), el('section', { class: 'vault-empty vault-error glass', attrs: { role: 'alert' } },
      el('h2', { class: 'vault-gate__title title', text: tt('error.title') }),
      el('p', { class: 'vault-gate__text', text: ui.errorText(err, tt) }),
      el('button', { class: 'btn btn--ghost', type: 'button', text: t('common.retry'), onclick: () => load() })));
  }

  function showItems(items) {
    show('items');
    res = newResources();
    body.append(
      top(items.length),
      el('div', { class: 'vault-grid' },
        el('div', { class: 'vault-items' }, items.map(productBlock)),
        el('aside', { class: 'vault-side' }, historyView(items))));
  }

  /**
   * Made to order: while a voice is being made, look again in WATCH_MS (?watch=1: the server only picks up an attempt
   * that was cut off, never starts a failed one again by itself).
   */
  function watchMaking(items, deferred = false) {
    clearTimeout(watchTimer);
    watchTimer = 0;
    const next = watchNext({ making: items.some((x) => readPersonal(x)?.status === 'making'), count: watchCount, deferred });
    watchCount = next.count;
    if (!next.schedule) return; // ready / failed, or the "check again" button is there
    watchTimer = setTimeout(() => {
      watchTimer = 0;
      if (!alive || view !== 'items') return;
      // a track playing now would stop when the list is drawn again: wait for it (not counted as a look)
      if (player.slot && !audio.paused) watchMaking(items, true);
      else load({ quiet: true, watch: true });
    }, WATCH_MS);
  }

  async function load({ quiet = false, watch = false } = {}) {
    const my = ++seq;
    if (!quiet) showLoading();
    let data;
    try {
      data = await api.get(watch ? '/api/collection?watch=1' : '/api/collection');
    } catch (e) {
      if (!alive || my !== seq) return;
      // the header may still think it is signed in (cookie expired): it asks /api/me, the button offers a login
      if (e?.status === 401 || e?.code === 'unauthorized' || e?.code === 'http_401') sessionLost();
      else showError(e);
      return;
    }
    if (!alive || my !== seq) return;
    cookieGone = false;
    const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
    const items = list.filter((x) => x && typeof x === 'object')
      .sort((a, b) => (toMillis(b.paidAt) ?? 0) - (toMillis(a.paidAt) ?? 0));
    const key = JSON.stringify(items);
    if (view === 'items' && key === shownKey) {
      updateWalletChip();
      watchMaking(items);
      return;
    }
    shownKey = key;
    if (items.length) showItems(items);
    else showEmpty();
    watchMaking(items);
  }

  async function signIn() {
    gateButton.disabled = true;
    try {
      // after a 401 the header may not know yet that the cookie is gone: let it ask first, so the login is asked for
      if (cookieGone && wallet.state().session) await wallet.refreshSession().catch(() => {});
      const s = await wallet.ensureSession();
      if (!alive) return;
      if (s?.session) {
        lastSession = s.session;
        await load();
      }
    } catch (e) {
      if (alive) ui.toast(ui.errorText(e, tt), { kind: e?.code === 'rejected' ? 'info' : 'error' });
    } finally {
      if (alive) {
        gateButton.disabled = false;
        gateLabel();
      }
    }
  }

  // The list follows the signed-in wallet: sign-in, sign-out, account switch, a cookie for another wallet.
  // Bursts of wallet events (connect → session check) settle first.
  const offWallet = wallet.onChange(() => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = 0;
      if (!alive) return;
      const s = wallet.state();
      if (s.session !== lastSession) {
        lastSession = s.session;
        if (!s.session) {
          // signed out, or the header learned the cookie is gone: nothing to ask the server (review r1 #4), and a list
          // still on its way is for the cookie that was just dropped
          seq += 1;
          cookieGone = false;
          showGate();
          return;
        }
        load({ quiet: view === 'items' || view === 'empty' });
      } else if (view === 'gate') {
        gateLabel();
      } else {
        updateWalletChip();
      }
    }, 250);
  });

  load();

  return function unmount() {
    alive = false;
    seq += 1;
    clearTimeout(debounce);
    clearTimeout(watchTimer);
    offWallet();
    dropResources();
    for (const [k, f] of Object.entries(AUDIO_EVENTS)) audio.removeEventListener(k, f);
  };
}
