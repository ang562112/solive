// Character room · products. GET /api/characters/:slug (Task 4, ruling R3: the character + its active products + the
// split roles and names for display) is normalised here, and the product cards are drawn from it.
// Prices and titles always come from the server (D1) — the model only names a product id with [[card:<id>]].
//
//   normalizeCharacter(data) → {id, slug, name:{ko,en,ja}, renderer:'frames'|'static', base, imageUrl, products:[…]}
//   productTitle(p, lang) · productDesc(p, lang)
//   renderProductCard(p, opts) → <article>   (browser; ui.el is passed in, nothing runs at import)
//
// Product card image = /img/products/<id>.jpg (a voice pack's preview_url is an mp3, not a picture).
// Made-to-order products (PERSONAL_PRODUCTS, Task F1): the card says so and its button asks for a name first (the confirm
// card, checkout.js); they are made anew for every order, so the card never says "owned".

const LANGS = ['ko', 'en', 'ja'];
/** Products made per order from a name (src/worker/personal.js PERSONAL_PRODUCT_ID). */
export const PERSONAL_PRODUCTS = Object.freeze(['solumi_name_voice']);
const AUDIO = /\.(mp3|m4a|aac|wav|ogg|oga|webm)(?:[?#]|$)/i;

function pick3(src, base) {
  const nested = src?.[base];
  const out = {};
  for (const l of LANGS) {
    const v = (nested && typeof nested === 'object' ? nested[l] : undefined)
      ?? src?.[`${base}_${l}`]
      ?? src?.[`${base}${l[0].toUpperCase()}${l.slice(1)}`];
    out[l] = typeof v === 'string' ? v : '';
  }
  if (!out.en && typeof nested === 'string') out.en = nested;
  return out;
}

const num = (v) => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return Number.isSafeInteger(n) ? n : null;
};

function normalizeProduct(p) {
  const id = String(p?.id ?? p?.productId ?? '');
  const preview = p?.preview_url ?? p?.previewUrl ?? null;
  const audio = typeof preview === 'string' && AUDIO.test(preview);
  const ownImage = p?.image_url ?? p?.imageUrl ?? p?.image ?? null;
  const splits = (p?.splits ?? p?.revenue_splits ?? p?.revenueSplits ?? [])
    .map((s) => ({ role: String(s?.role ?? ''), name: s?.name ?? s?.creator_name ?? s?.creatorName ?? '', bps: num(s?.bps) }))
    .filter((s) => s.role && s.bps !== null);
  return {
    id,
    kind: String(p?.kind ?? ''),
    title: pick3(p, 'title'),
    desc: pick3(p, 'desc'),
    priceUnits: num(p?.priceUnits ?? p?.price_units),
    image: ownImage || (preview && !audio ? preview : `/img/products/${id}.jpg`),
    audioPreview: audio ? preview : null,
    imagePreview: preview && !audio ? preview : null,
    splits,
    personal: PERSONAL_PRODUCTS.includes(id),
    active: p?.active === undefined || p?.active === null ? true : Boolean(Number(p.active)),
  };
}

/**
 * GET /api/characters/:slug → what the room shows. Accepts {character, products} or a character row with .products,
 * snake_case (D1 rows) or camelCase. Inactive products are dropped.
 */
export function normalizeCharacter(data) {
  const c = data?.character ?? data ?? {};
  const rows = data?.products ?? c.products ?? [];
  const key = String(c.image_key ?? c.imageKey ?? '');
  const renderer = (c.renderer === 'static') ? 'static' : 'frames';
  const isFolder = key.endsWith('/');
  return {
    id: String(c.id ?? c.slug ?? ''),
    slug: String(c.slug ?? c.id ?? ''),
    name: pick3(c, 'name'),
    renderer,
    base: isFolder ? key : null,
    imageUrl: isFolder ? `${key}idle.jpg` : key || null,
    products: (Array.isArray(rows) ? rows : []).map(normalizeProduct).filter((p) => p.id && p.active && p.priceUnits !== null),
  };
}

const firstOf = (map, lang) => map?.[lang] || map?.en || map?.ko || map?.ja || '';
// No internal id or slug is ever shown in place of a missing name (global rule): an empty name stays empty.
export const productTitle = (p, lang) => firstOf(p?.title, lang);
export const productDesc = (p, lang) => firstOf(p?.desc, lang);
export const characterName = (c, lang) => firstOf(c?.name, lang);

// Static, trusted SVG markup (no user data).
const PLAY = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" fill="currentColor"/></svg>';
const STOP = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>';
const EYE = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';

function icon(el, markup) {
  const s = el('span', { class: 'pcard__icon', attrs: { 'aria-hidden': 'true' } });
  s.innerHTML = markup;
  return s;
}

/**
 * One product card.
 * @param {object} p normalized product
 * @param {{ui: object, tt: Function, lang: string, owned: boolean, playing: boolean, compact?: boolean,
 *   onPreview: (p) => void, onReview: (p) => void, onCollection: () => void}} o
 */
export function renderProductCard(p, o) {
  const { ui, tt, lang } = o;
  const { el } = ui;
  const owned = o.owned && !p.personal; // made to order: bought again, never "owned"
  const title = productTitle(p, lang);
  const desc = productDesc(p, lang);
  const descEl = el('p', { class: 'pcard__desc', text: desc, hidden: true, id: `pdesc-${p.id}-${Math.random().toString(36).slice(2, 7)}` });
  const isVoice = !!p.audioPreview;
  const previewBtn = el('button', {
    class: `btn btn--ghost btn--sm pcard__preview${o.playing ? ' is-playing' : ''}`,
    type: 'button',
    attrs: { 'aria-pressed': isVoice ? String(!!o.playing) : null },
    onclick: () => o.onPreview(p),
  }, icon(el, isVoice ? (o.playing ? STOP : PLAY) : EYE), tt(isVoice ? (o.playing ? 'card.stop' : 'card.listen') : 'card.look'));
  const detailsBtn = desc
    ? el('button', {
      class: 'btn btn--ghost btn--sm pcard__more',
      type: 'button',
      attrs: { 'aria-expanded': 'false', 'aria-controls': descEl.id },
      text: tt('card.details'),
      onclick: (e) => {
        const open = descEl.hidden;
        descEl.hidden = !open;
        e.currentTarget.setAttribute('aria-expanded', String(open));
      },
    })
    : null;
  const main = owned
    ? el('button', { class: 'btn btn--ghost btn--sm pcard__owned', type: 'button', text: tt('card.inCollection'), onclick: () => o.onCollection() })
    : el('button', { class: 'btn btn--primary btn--sm pcard__buy', type: 'button', text: tt(p.personal ? 'card.personalize' : 'card.review'), onclick: () => o.onReview(p) });
  return el('article', { class: `pcard glass pcard--${p.kind || 'item'}${o.compact ? ' pcard--compact' : ''}`, dataset: { product: p.id } },
    el('div', { class: 'pcard__media' },
      el('img', { class: 'pcard__img', src: p.image, alt: '', loading: 'lazy', decoding: 'async' }),
      owned ? el('span', { class: 'pcard__badge', text: tt('card.owned') }) : null),
    el('div', { class: 'pcard__body' },
      p.personal
        ? el('div', { class: 'pcard__tags' },
          el('span', { class: 'tag pcard__tag', text: ui.t('tag.digital') }),
          el('span', { class: 'tag tag--gold pcard__tag pcard__made', text: tt('card.madeToOrder') }))
        : el('span', { class: 'tag pcard__tag', text: ui.t('tag.digital') }),
      el('h3', { class: 'pcard__title title', text: title }),
      el('p', { class: 'pcard__price amount', text: ui.fmt(p.priceUnits) }),
      descEl,
      el('div', { class: 'pcard__actions' }, previewBtn, detailsBtn, main)));
}
