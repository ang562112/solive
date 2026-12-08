// Explore (#/explore): the listed characters (GET /api/characters?listed=1, Task 4) behind a category filter.
// Card = picture · name · category · one line of the world · one popular product (+ how many more goods the store has,
// from the list's productCount) · "enter store" (→ #/room/<slug>).
//
// Category: D1 has no category column (Task 1 schema), so this page keeps a small slug → category table and every
// character not in it is 'original'. A category with nobody in it shows one empty line — never made-up cards.
// The chosen filter lives in the hash (#/explore?c=anime, history.replaceState: no remount), so a language switch
// (R18: unmount → mount) keeps it.
//
// Also used by the landing (popular characters): STRINGS, renderCharacterCard, loadCharacters.

import { characterName, normalizeCharacter, productTitle } from '../room/cards.js';

export const CATEGORIES = ['all', 'anime', 'vtuber', 'game', 'webtoon', 'original'];

/** slug → category. Not listed here → 'original'. */
const CATEGORY_OF = { solumi: 'original' };

export const categoryOf = (slug) => CATEGORY_OF[slug] || 'original';

// Solumi's world text is stored once, in Korean (D1 has one world column). Her line in all three languages:
const WORLD_LINES = {
  solumi: {
    ko: '밤하늘에 떠 있는 작은 디지털 부티크.',
    en: 'A small digital boutique floating in the night sky.',
    ja: '夜空に浮かぶ小さなデジタルブティック。',
  },
};

// First sentence. A full-width stop (。！？) always ends one — Japanese puts no space after it. A half-width stop
// ends one before a space, the end, or a letter that is not ASCII ("부티크.솔루미는" → "부티크."), so "10.00" and
// "solive.app" stay whole.
const FIRST_SENTENCE = /^.*?(?:[。！？]|[.!?](?=\s|$|[^\x00-\x7F]))/s;
// A world written as one long sentence would still be a paragraph: cut it (the card also clamps it to two lines).
export const WORLD_MAX = 80;

/** One line of the character's world: this page's own line, else the first sentence of `world`, else the tagline. */
export function worldLine(c, lang) {
  const own = WORLD_LINES[c?.slug]?.[lang];
  if (own) return own;
  const w = String(c?.world || '').trim();
  const line = w ? (w.match(FIRST_SENTENCE)?.[0] || w).trim() : String(c?.tagline || '').trim();
  const chars = [...line]; // by code point, so a cut never splits a surrogate pair
  return chars.length > WORLD_MAX ? `${chars.slice(0, WORLD_MAX - 1).join('').trimEnd()}…` : line;
}

/** 'all' (or anything unknown) → everyone. */
export function filterCharacters(list, filter) {
  if (!CATEGORIES.includes(filter) || filter === 'all') return list;
  return list.filter((c) => categoryOf(c?.slug) === filter);
}

export const STRINGS = {
  ko: {
    'explore.line': '이야기하고 싶은 캐릭터의 스토어로 들어가 보세요.',
    'explore.filters': '분류',
    'cat.all': '전체',
    'cat.anime': '애니메이션',
    'cat.vtuber': '버튜버',
    'cat.game': '게임',
    'cat.webtoon': '웹툰',
    'cat.original': '오리지널',
    'card.popular': '인기 상품',
    'card.more': '외 {n}종',
    'card.enter': '스토어 입장',
    'card.enterAria': '{name} 스토어 입장',
    'empty.category': '아직 이 분류의 캐릭터가 없어요',
    'empty.none': '아직 공개된 캐릭터가 없어요',
    'empty.all': '전체 보기',
    'load.failed': '캐릭터를 불러오지 못했어요',
  },
  en: {
    'explore.line': 'Step into the store of a character you want to talk to.',
    'explore.filters': 'Category',
    'cat.all': 'All',
    'cat.anime': 'Anime',
    'cat.vtuber': 'VTuber',
    'cat.game': 'Game',
    'cat.webtoon': 'Webtoon',
    'cat.original': 'Original',
    'card.popular': 'Popular',
    'card.more': '+{n} more',
    'card.enter': 'Enter store',
    'card.enterAria': 'Enter store · {name}',
    'empty.category': 'No characters in this category yet',
    'empty.none': 'No characters are open yet',
    'empty.all': 'See all',
    'load.failed': 'Couldn’t load the characters',
  },
  ja: {
    'explore.line': '話してみたいキャラクターのストアへどうぞ。',
    'explore.filters': 'カテゴリー',
    'cat.all': 'すべて',
    'cat.anime': 'アニメ',
    'cat.vtuber': 'VTuber',
    'cat.game': 'ゲーム',
    'cat.webtoon': 'ウェブトゥーン',
    'cat.original': 'オリジナル',
    'card.popular': '人気グッズ',
    'card.more': 'ほか{n}点',
    'card.enter': 'ストアに入る',
    'card.enterAria': '{name}のストアに入る',
    'empty.category': 'このカテゴリーのキャラクターはまだいません',
    'empty.none': '公開中のキャラクターはまだいません',
    'empty.all': 'すべて見る',
    'load.failed': 'キャラクターを読み込めませんでした',
  },
};

// Static, trusted SVG markup (no user data).
const ARROW = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M13 6l6 6-6 6"/></svg>';
const STAR = '<svg viewBox="0 0 64 64" width="22" height="22" aria-hidden="true"><path d="M32 4C33.6 24 37 30.4 60 32C37 33.6 33.6 40 32 60C30.4 40 27 33.6 4 32C27 30.4 30.4 24 32 4Z" fill="currentColor"/></svg>';

export function svg(ui, markup, cls) {
  const s = ui.el('span', { class: cls, attrs: { 'aria-hidden': 'true' } });
  s.innerHTML = markup;
  return s;
}
export const ICONS = { ARROW, STAR };

/** A picture that does not load leaves its tinted box, not a broken-image icon. */
function missing(e) {
  const img = e.currentTarget;
  img.onerror = null;
  img.removeAttribute('src');
  img.classList.add('is-missing');
}

/** GET /api/characters?listed=1 → the list (an array; anything else → []). */
export async function loadCharacters(api) {
  const data = await api.get('/api/characters?listed=1');
  return Array.isArray(data) ? data.filter((c) => c && typeof c.slug === 'string' && c.slug) : [];
}

/** A list item from GET /api/characters?listed=1 → what a card shows. */
export function cardModel(item, lang) {
  const n = normalizeCharacter({ character: item, products: item?.featured ? [item.featured] : [] });
  const product = n.products[0] || null;
  return {
    slug: n.slug,
    name: characterName(n, lang),
    category: categoryOf(n.slug),
    world: worldLine(item, lang),
    image: n.imageUrl,
    // frames characters keep their room picture next to the frames (Task 9 uses it behind the stage too)
    room: n.base && /^\/[\w./-]+\/$/.test(n.base) ? `${n.base}room.jpg` : null,
    product: product && {
      title: productTitle(product, lang),
      priceUnits: product.priceUnits,
      image: product.image,
    },
    // goods in the store besides the popular one (0 when the list does not say)
    more: product && Number.isSafeInteger(item?.productCount) && item.productCount > 1 ? item.productCount - 1 : 0,
    href: `#/room/${encodeURIComponent(n.slug)}`,
  };
}

/**
 * One character card.
 * @param {object} item list item (GET /api/characters?listed=1)
 * @param {{ui: object, tt: Function, lang: string, wide?: boolean, level?: 2|3}} o
 */
export function renderCharacterCard(item, { ui, tt, lang, wide = false, level = 2 }) {
  const { el } = ui;
  const m = cardModel(item, lang);
  const product = m.product
    ? el('div', { class: 'char-card__product' },
      el('img', { class: 'char-card__product-img', src: m.product.image, alt: '', loading: 'lazy', decoding: 'async', width: 64, height: 64, onerror: missing }),
      el('div', { class: 'char-card__product-text' },
        el('span', { class: 'char-card__product-label', text: tt('card.popular') }),
        el('span', { class: 'char-card__product-title', text: m.product.title }),
        el('span', { class: 'char-card__price-row' },
          el('span', { class: 'char-card__price amount', text: ui.fmt(m.product.priceUnits) }),
          m.more ? el('span', { class: 'char-card__more', text: tt('card.more', { n: m.more }) }) : null)),
      el('span', { class: 'tag char-card__digital', text: ui.t('tag.digital') }))
    : null;
  return el('article', {
    class: `char-card glass${wide ? ' char-card--wide' : ''}`,
    dataset: { slug: m.slug, category: m.category },
    style: m.room ? `--char-room: url("${m.room}")` : null,
  },
    el('a', { class: 'char-card__media', href: m.href, tabIndex: -1, attrs: { 'aria-hidden': 'true' } },
      m.image ? el('img', { class: 'char-card__img', src: m.image, alt: '', decoding: 'async', width: 1024, height: 1024, onerror: missing }) : null),
    el('div', { class: 'char-card__body' },
      el('span', { class: 'tag tag--gold char-card__category', text: tt(`cat.${m.category}`) }),
      el(`h${level}`, { class: 'char-card__name title', text: m.name }),
      m.world ? el('p', { class: 'char-card__world', text: m.world }) : null,
      product,
      el('a', { class: 'btn btn--primary char-card__enter', href: m.href, attrs: { 'aria-label': tt('card.enterAria', { name: m.name }) } },
        tt('card.enter'), svg(ui, ARROW, 'char-card__arrow'))));
}

/** Cards for a list: the first one wide (a featured door, not a row of equal tiles), the rest in a grid. */
export function renderCharacterList(list, o) {
  return list.map((c, i) => renderCharacterCard(c, { ...o, wide: i === 0 }));
}

export function mount(root, ctx) {
  const { ui, api, lang } = ctx;
  const { el } = ui;
  const tt = ui.makeT(STRINGS);
  let alive = true;
  let all = [];
  let filter = CATEGORIES.includes(ctx.query?.get('c')) ? ctx.query.get('c') : 'all';

  const listEl = el('div', { class: 'explore__list' });
  const filterBtns = CATEGORIES.map((c) => el('button', {
    class: 'explore__filter',
    type: 'button',
    dataset: { filter: c },
    attrs: { 'aria-pressed': String(c === filter) },
    text: tt(`cat.${c}`),
    onclick: () => setFilter(c),
  }));
  const view = el('div', { class: 'explore', dataset: { state: 'loading' }, attrs: { 'aria-busy': 'true' } },
    el('header', { class: 'explore__head' },
      el('h1', { class: 'explore__title title', text: ui.t('page.explore') }),
      el('p', { class: 'explore__line', text: tt('explore.line') })),
    el('div', { class: 'explore__filters', attrs: { role: 'group', 'aria-label': tt('explore.filters') } }, filterBtns),
    listEl);
  root.append(view);

  function setFilter(next) {
    if (!CATEGORIES.includes(next)) next = 'all';
    filter = next;
    for (const b of filterBtns) b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
    // keep it in the address without a hashchange (that would remount the page)
    const want = filter === 'all' ? '#/explore' : `#/explore?c=${filter}`;
    if (location.hash !== want) history.replaceState(history.state, '', want);
    // Only a loaded list is filtered here. While loading the skeleton stays, and after a failure the error with its
    // retry stays — an empty `all` is "not read", not "nobody". load() draws the chosen filter when the list arrives.
    if (view.dataset.state === 'ready') renderList();
  }

  function renderList() {
    const shown = filterCharacters(all, filter);
    view.dataset.count = String(shown.length);
    if (shown.length) {
      listEl.replaceChildren(...renderCharacterList(shown, { ui, tt, lang, level: 2 }));
      return;
    }
    listEl.replaceChildren(el('div', { class: 'explore__empty glass', attrs: { role: 'status' } },
      svg(ui, STAR, 'explore__empty-star'),
      el('p', { class: 'explore__empty-text', text: tt(all.length ? 'empty.category' : 'empty.none') }),
      filter !== 'all'
        ? el('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: tt('empty.all'), onclick: () => setFilter('all') })
        : null));
  }

  function showSkeleton() {
    listEl.replaceChildren(el('div', { class: 'explore__skeleton glass', attrs: { 'aria-hidden': 'true' } },
      el('span', { class: 'explore__skeleton-pic' }),
      el('span', { class: 'explore__skeleton-lines' }, el('i'), el('i'), el('i'))));
  }

  async function load() {
    view.dataset.state = 'loading';
    view.setAttribute('aria-busy', 'true');
    showSkeleton();
    try {
      const list = await loadCharacters(api);
      if (!alive) return;
      all = list;
      view.dataset.state = 'ready';
      renderList();
    } catch (err) {
      if (!alive) return;
      view.dataset.state = 'error';
      listEl.replaceChildren(el('div', { class: 'explore__empty glass', attrs: { role: 'alert' } },
        el('p', { class: 'explore__empty-text', text: `${tt('load.failed')} · ${ui.errorText(err)}` }),
        el('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: ui.t('common.retry'), onclick: () => load() })));
    } finally {
      if (alive) view.removeAttribute('aria-busy');
    }
  }

  load();
  return () => {
    alive = false;
  };
}
