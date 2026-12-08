// Landing (#/): the first screen (moving Solumi + slogan + two doors), then fans, creators, popular characters and
// the same navigation as the header.
//
//   hero      Task 9 createRenderer(stage, {renderer:'frames', base:'/img/solumi/'}) — the room's engine, unchanged.
//             It pauses while the stage is out of view or the tab is hidden; unmount disposes it (R18).
//   stats     Task F3: one line at the foot of the first screen — "devnet so far · N payments · X tUSDC paid to creators ·
//             latest transaction ↗" from GET /api/stats, the numbers as they are (test purchases included). Any
//             failure or odd answer leaves it out silently. Not a [data-section] (the e2e reads the section order).
//   fans      talk · buy · keep — one line each, then a small pile of the hero character's goods (same
//             GET /api/characters/solumi as the split example: count + price range from the server, → the room's shelf)
//   creators  register · price · automatic split, with a worked example taken from Solumi's real voice pack split
//             (GET /api/characters/solumi → priciest product → its splits); the 70/25/5 rule if that call fails
//   popular   GET /api/characters?listed=1 (cards from explore.js), most products first (popularFirst)
//   nav       Explore · My Collection · Creator Studio, the header's own labels
//
// Words live in this module's own table (R23). `#/?debug=1` opens window.__landingDebug for the e2e.

import { splitUnits } from '../../shared/money.js';
import { createRenderer, liveRendererCount } from '../avatar/renderer.js';
import { normalizeCharacter, productTitle } from '../room/cards.js';
import { ICONS, STRINGS as CARD_STRINGS, loadCharacters, renderCharacterList, svg } from './explore.js';

const HERO = { slug: 'solumi', base: '/img/solumi/' };
// The example split when Solumi's real one cannot be read: the global rule for the seed products (original 7000 ·
// voice 2500 · platform 500 bps). Not every product splits this way — a wizard product is owner · co · platform — only
// the platform's 500 bps is the same everywhere.
const RULE = { priceUnits: 10_000_000, splits: [{ role: 'original', bps: 7000 }, { role: 'voice', bps: 2500 }, { role: 'platform', bps: 500 }] };
const ROLE_ORDER = ['original', 'owner', 'voice', 'co', 'platform'];
const NAV = [
  { href: '#/explore', label: 'nav.explore' },
  { href: '#/collection', label: 'nav.collection' },
  { href: '#/studio', label: 'nav.studio' },
];

export const STRINGS = {
  ko: {
    'hero.line': '캐릭터와 이야기하고, 마음에 드는 굿즈를 모아요.',
    'hero.kind': '오리지널 캐릭터',
    'hero.room': '방에 들어가기',
    'hero.stage': '{name} · {tag}',
    'fans.kicker': '팬에게',
    'fans.title': '말을 걸면, 목소리로 답해요.',
    'step.talk': '대화',
    'step.talk.line': '글이나 목소리로 말을 걸면 캐릭터가 자기 목소리로 답해요.',
    'step.buy': '구매',
    'step.buy.line': '마음에 드는 디지털 굿즈는 지갑으로 바로 사요.',
    'step.keep': '보관',
    'step.keep.line': '산 콘텐츠는 My Collection에서 언제든 듣고 받아요.',
    'goods.count': '굿즈 {n}종',
    'goods.go': '방에서 모두 보기',
    'goods.aria': '{name} 굿즈 {n}종, {range}. 방에서 모두 보기',
    'creators.kicker': '창작자에게',
    'creators.title': '결제 한 번에, 만든 사람 모두에게.',
    'step.register': '등록',
    'step.register.line': '그림 한 장과 세계관이면 캐릭터 스토어가 열려요.',
    'step.price': '가격',
    'step.price.line': '상품과 가격은 창작자가 정해요.',
    'step.split': '자동 배분',
    'step.split.line': '결제마다 함께 만든 사람의 지갑으로 바로 나뉘어요.',
    'split.label': '결제 한 번',
    'split.note': '결제 한 번 → 지갑 {n}개 · Solana devnet',
    'split.aria': '{total} 배분: {rows}',
    'creators.studio': 'Creator Studio에서 정산 보기',
    'popular.title': '인기 캐릭터',
    'popular.all': '모두 보기',
    'stats.lead': 'devnet에서 지금까지',
    'stats.paid': '결제 {n}건',
    'stats.paid.one': '결제 {n}건',
    'stats.payout': '창작자 지급 {amount} tUSDC',
    'stats.latest': '최근 거래',
    'stats.latest.label': '최근 거래를 Explorer에서 보기 (새 창)',
  },
  en: {
    'hero.line': 'Talk with characters. Collect the goods you love.',
    'hero.kind': 'Original character',
    'hero.room': 'visit the room',
    'hero.stage': '{name} · {tag}',
    'fans.kicker': 'For fans',
    'fans.title': 'Say hello. They answer in their own voice.',
    'step.talk': 'Talk',
    'step.talk.line': 'Type or speak, and the character answers in their own voice.',
    'step.buy': 'Buy',
    'step.buy.line': 'Pick up the digital goods you like, straight from your wallet.',
    'step.keep': 'Keep',
    'step.keep.line': 'Everything you buy waits in My Collection.',
    'goods.count': '{n} goods',
    'goods.go': 'See them all in the room',
    'goods.aria': '{name}’s {n} goods, {range}. See them all in the room',
    'creators.kicker': 'For creators',
    'creators.title': 'One payment. Every creator paid.',
    'step.register': 'Register',
    'step.register.line': 'One picture and a world open your character’s store.',
    'step.price': 'Price',
    'step.price.line': 'You choose the goods and the prices.',
    'step.split': 'Auto split',
    'step.split.line': 'Each payment splits straight into every collaborator’s wallet.',
    'split.label': 'One purchase',
    'split.note': 'One payment → {n} wallets · Solana devnet',
    'split.aria': '{total} split: {rows}',
    'creators.studio': 'See the payouts in Creator Studio',
    'popular.title': 'Popular characters',
    'popular.all': 'See all',
    'stats.lead': 'So far on devnet',
    'stats.paid': '{n} payments',
    'stats.paid.one': '{n} payment',
    'stats.payout': '{amount} tUSDC paid to creators',
    'stats.latest': 'Latest transaction',
    'stats.latest.label': 'See the latest transaction on Explorer (new window)',
  },
  ja: {
    'hero.line': 'キャラクターと話して、好きなグッズを集めよう。',
    'hero.kind': 'オリジナルキャラクター',
    'hero.room': '部屋に入る',
    'hero.stage': '{name} · {tag}',
    'fans.kicker': 'ファンへ',
    'fans.title': '話しかけると、声で答えてくれます。',
    'step.talk': '話す',
    'step.talk.line': '文字でも声でも、キャラクターが自分の声で答えます。',
    'step.buy': '買う',
    'step.buy.line': '気に入ったデジタルグッズは、ウォレットですぐに。',
    'step.keep': '持つ',
    'step.keep.line': '買ったものは My Collection でいつでも聴けて、受け取れます。',
    'goods.count': 'グッズ{n}点',
    'goods.go': '部屋ですべて見る',
    'goods.aria': '{name}のグッズ{n}点、{range}。部屋ですべて見る',
    'creators.kicker': 'クリエイターへ',
    'creators.title': '一度の支払いで、つくった全員に。',
    'step.register': '登録',
    'step.register.line': 'イラスト1枚と世界観で、キャラクターのストアが開きます。',
    'step.price': '価格',
    'step.price.line': 'グッズと価格はクリエイターが決めます。',
    'step.split': '自動分配',
    'step.split.line': '支払いのたびに、つくった人のウォレットへそのまま分かれます。',
    'split.label': '1回の購入',
    'split.note': '1回の支払い → ウォレット{n}つ · Solana devnet',
    'split.aria': '{total} の分配: {rows}',
    'creators.studio': 'Creator Studio で精算を見る',
    'popular.title': '人気キャラクター',
    'popular.all': 'すべて見る',
    'stats.lead': 'devnetでこれまでに',
    'stats.paid': '決済 {n}件',
    'stats.paid.one': '決済 {n}件',
    'stats.payout': 'クリエイターへの支払い {amount} tUSDC',
    'stats.latest': '最新の取引',
    'stats.latest.label': '最新の取引をExplorerで見る（新しいウィンドウ）',
  },
};

let leftAt = 0; // when the landing was last unmounted (a language switch mounts it again right away: no second wave)

/** Price + split rows for the example: the priciest product of the hero character, or the platform rule. */
export function splitExample(data, lang) {
  const products = Array.isArray(data?.products) ? data.products : [];
  const p = [...products]
    .filter((x) => Number.isSafeInteger(x?.priceUnits) && x.priceUnits > 0 && Array.isArray(x.splits) && x.splits.length)
    .sort((a, b) => b.priceUnits - a.priceUnits)[0];
  let rows = null;
  if (p) {
    const splits = [...p.splits].sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
    try {
      rows = splitUnits(p.priceUnits, splits.map((s, i) => ({ key: i, bps: s.bps })))
        .map((part) => ({ role: splits[part.key].role, bps: splits[part.key].bps, units: part.units }));
    } catch {
      rows = null; // bps that do not add up: fall back to the rule
    }
  }
  if (rows) return { source: 'server', title: productTitle(p, lang), priceUnits: p.priceUnits, rows };
  return {
    source: 'rule',
    title: '',
    priceUnits: RULE.priceUnits,
    rows: splitUnits(RULE.priceUnits, RULE.splits.map((s, i) => ({ key: i, bps: s.bps })))
      .map((part) => ({ role: RULE.splits[part.key].role, bps: RULE.splits[part.key].bps, units: part.units })),
  };
}

/** Covers drawn in the goods pile. 9 already fill a 320 px phone edge to edge; the count and range still cover all. */
export const GOODS_PILE_MAX = 8;

/**
 * The goods pile under the fans steps: every active product of the hero character (GET /api/characters/:slug),
 * priciest first (ties by id, so the pile does not reshuffle), with the price range. `count` and the range cover every
 * product; `items` (the covers) stop at GOODS_PILE_MAX. null when there is nothing to show — the pile is left out
 * rather than drawn with made-up numbers.
 */
export function goodsShelf(data, lang) {
  const products = normalizeCharacter(data).products.filter((p) => p.priceUnits > 0);
  if (!products.length) return null;
  const sorted = [...products].sort((a, b) => (b.priceUnits - a.priceUnits) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const prices = sorted.map((p) => p.priceUnits);
  return {
    count: sorted.length,
    minUnits: Math.min(...prices),
    maxUnits: Math.max(...prices),
    items: sorted.slice(0, GOODS_PILE_MAX).map((p) => ({ image: p.image, title: productTitle(p, lang), priceUnits: p.priceUnits })),
  };
}

/**
 * "Popular characters" order. The list API (GET /api/characters?listed=1) carries no sales figure per character — only
 * productCount, and `featured` already is each character's best seller — so: more products first, ties keep the
 * server's order (oldest first). A sold count in the list would be the better key (see the Task 12 report).
 */
export function popularFirst(list) {
  const n = (c) => (Number.isSafeInteger(c?.productCount) && c.productCount > 0 ? c.productCount : 0);
  return list.map((c, i) => ({ c, i })).sort((a, b) => (n(b.c) - n(a.c)) || (a.i - b.i)).map((x) => x.c);
}

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const count = (v) => Number.isSafeInteger(v) && v >= 0;

/**
 * The stats band from GET /api/stats: {paid, payoutUnits, latest} or null (leave the band out). Only a devnet answer
 * with whole, non-negative numbers is shown; 0 is shown as 0. The Explorer link is rebuilt from the signature (devnet),
 * never taken from the answer as it is.
 */
export function statsBand(data) {
  if (!data || typeof data !== 'object' || data.cluster !== 'devnet') return null;
  if (!count(data.paidOrders) || !count(data.creatorPayoutUnits) || !Array.isArray(data.latest)) return null;
  const sig = data.latest[0]?.signature;
  return {
    paid: data.paidOrders,
    payoutUnits: data.creatorPayoutUnits,
    latest: typeof sig === 'string' && SIGNATURE.test(sig) ? `https://explorer.solana.com/tx/${sig}?cluster=devnet` : null,
  };
}

const pct = (bps) => `${Number.isInteger(bps / 100) ? bps / 100 : (bps / 100).toFixed(1)}%`;

export function mount(root, ctx) {
  const { ui, api, lang } = ctx;
  const { el, t } = ui;
  const tt = ui.makeT(STRINGS);
  const cardT = ui.makeT(CARD_STRINGS);
  const name = t('character.name');
  const debug = ctx.query?.get('debug') === '1';
  let alive = true;
  let renderer = null;
  let inView = true;
  let io = null;
  const quickReturn = Date.now() - leftAt < 2000;

  // ---- hero --------------------------------------------------------------------------------------------------------
  const stage = el('div', {
    class: 'landing__stage',
    dataset: { avatar: 'loading' },
    // role="img" hides what is inside from screen readers, so the fixed stage label is in the name too
    attrs: { role: 'img', 'aria-label': tt('hero.stage', { name, tag: t('tag.stage') }) },
  });
  const hero = el('section', { class: 'landing-hero', dataset: { section: 'hero' } },
    el('div', { class: 'landing-hero__copy' },
      el('h1', { class: 'landing-hero__title title' }, 'Bring Characters ', el('em', { text: 'to Life.' })),
      el('p', { class: 'landing-hero__line', text: tt('hero.line') }),
      el('div', { class: 'landing-hero__actions' },
        el('a', { class: 'btn btn--primary landing-btn', href: '#/explore', dataset: { cta: 'explore' }, text: 'Start Exploring' }),
        el('a', { class: 'btn btn--ghost landing-btn', href: '#/studio/new', dataset: { cta: 'create' }, text: 'Create Your Character' }))),
    el('div', { class: 'landing-hero__visual' },
      el('span', { class: 'landing-hero__halo', attrs: { 'aria-hidden': 'true' } }),
      el('div', { class: 'landing-hero__window' }, stage,
        svg(ui, ICONS.STAR, 'landing-twinkle landing-twinkle--a'),
        svg(ui, ICONS.STAR, 'landing-twinkle landing-twinkle--b'),
        svg(ui, ICONS.STAR, 'landing-twinkle landing-twinkle--c')),
      el('a', { class: 'landing-hero__plate glass', href: `#/room/${HERO.slug}` },
        el('span', { class: 'landing-hero__name title', text: name }),
        el('span', { class: 'landing-hero__dot', attrs: { 'aria-hidden': 'true' }, text: '·' }),
        el('span', { class: 'landing-hero__kind', text: tt('hero.kind') }),
        el('span', { class: 'visually-hidden', text: ` · ${tt('hero.room')}` }),
        svg(ui, ICONS.ARROW, 'landing-hero__arrow'))));

  // ---- devnet so far (GET /api/stats) — one line under the first screen, left out when anything goes wrong ---------------
  const band = el('p', { class: 'landing-stats', dataset: { band: 'stats' }, hidden: true });

  /** "결제 {n}건" → ['결제 ', <strong>n</strong>, '건'] (the number stands out, the words stay translated). */
  function withValue(key, name, value) {
    const [before, after = ''] = tt(key, { [name]: '\u0000' }).split('\u0000');
    return [before, el('strong', { class: 'landing-stats__num amount', text: value }), after];
  }

  function renderStats(s) {
    if (!s) {
      band.hidden = true;
      band.replaceChildren();
      return;
    }
    const sep = () => el('span', { class: 'landing-stats__sep', attrs: { 'aria-hidden': 'true' }, text: '·' });
    band.replaceChildren(
      el('span', { class: 'landing-stats__dot', attrs: { 'aria-hidden': 'true' } }),
      el('span', { class: 'landing-stats__lead', text: tt('stats.lead') }),
      sep(),
      el('span', { class: 'landing-stats__item', dataset: { stat: 'paid' } },
        withValue(s.paid === 1 ? 'stats.paid.one' : 'stats.paid', 'n', String(s.paid))),
      sep(),
      el('span', { class: 'landing-stats__item', dataset: { stat: 'payout' } }, withValue('stats.payout', 'amount', ui.fmtAmount(s.payoutUnits))),
      ...(s.latest ? [sep(), el('a', {
        class: 'landing-stats__tx',
        href: s.latest,
        target: '_blank',
        rel: 'noopener noreferrer',
        attrs: { 'aria-label': tt('stats.latest.label') },
      }, tt('stats.latest'), el('span', { class: 'landing-stats__ext', attrs: { 'aria-hidden': 'true' }, text: '↗' }))] : []));
    band.hidden = false;
  }

  async function loadStats() {
    let s = null;
    try {
      s = statsBand(await api.get('/api/stats'));
    } catch { /* left out */ }
    if (alive) renderStats(s);
  }

  // ---- fans · creators -----------------------------------------------------------------------------------------------
  const steps = (items) => el('ol', { class: 'landing-steps' }, items.map((s, i) => el('li', { class: 'landing-step', dataset: { step: s.key } },
    el('span', { class: 'landing-step__no', attrs: { 'aria-hidden': 'true' }, text: String(i + 1).padStart(2, '0') }),
    s.img ? el('img', { class: 'landing-step__img', src: s.img, alt: '', loading: 'lazy', decoding: 'async', width: 64, height: 64 }) : null,
    el('div', { class: 'landing-step__text' },
      el('h3', { class: 'landing-step__title title', text: tt(`step.${s.key}`) }),
      el('p', { class: 'landing-step__line', text: tt(`step.${s.key}.line`) })))));

  const head = (key) => el('header', { class: 'landing-sec__head' },
    el('p', { class: 'landing-sec__kicker' }, svg(ui, ICONS.STAR, 'landing-sec__star'), tt(`${key}.kicker`)),
    el('h2', { class: 'landing-sec__title title', text: tt(`${key}.title`) }));

  const goods = el('div', { class: 'landing-goods-slot' }); // filled by loadSplit (same call), empty if it fails
  const fans = el('section', { class: 'landing-sec landing-fans', dataset: { section: 'fans' } },
    head('fans'),
    el('div', { class: 'landing-fans__body' },
      steps([
        { key: 'talk', img: `${HERO.base}face.png` },
        { key: 'buy', img: '/img/products/solumi_winter_voice.jpg' },
        { key: 'keep', img: '/img/products/solumi_collection.jpg' },
      ]),
      goods));

  function renderGoods(shelf) {
    if (!shelf) {
      goods.replaceChildren();
      return;
    }
    const range = shelf.minUnits === shelf.maxUnits ? ui.fmt(shelf.maxUnits) : `${ui.fmtAmount(shelf.minUnits)}–${ui.fmt(shelf.maxUnits)}`;
    goods.replaceChildren(el('a', {
      class: 'landing-goods',
      href: `#/room/${HERO.slug}`,
      dataset: { goods: String(shelf.count) },
      attrs: { 'aria-label': tt('goods.aria', { name, n: shelf.count, range }) },
    },
    el('span', { class: 'landing-goods__pile', attrs: { 'aria-hidden': 'true' } },
      shelf.items.map((it, i) => el('img', {
        class: 'landing-goods__img',
        src: it.image,
        alt: '',
        title: it.title,
        loading: 'lazy',
        decoding: 'async',
        width: 56,
        height: 56,
        style: `--i:${i}`,
        onerror: (e) => e.currentTarget.remove(),
      }))),
    el('span', { class: 'landing-goods__text', attrs: { 'aria-hidden': 'true' } },
      el('strong', { class: 'landing-goods__count title', text: tt('goods.count', { n: shelf.count }) }),
      el('span', { class: 'landing-goods__range amount', text: range })),
    el('span', { class: 'landing-goods__go', attrs: { 'aria-hidden': 'true' } }, tt('goods.go'), svg(ui, ICONS.ARROW, 'landing-link__arrow'))));
  }

  const splitBox = el('figure', { class: 'landing-split glass', dataset: { source: 'loading' } });
  const creators = el('section', { class: 'landing-sec landing-creators', dataset: { section: 'creators' } },
    el('div', { class: 'landing-creators__text' },
      head('creators'),
      steps([{ key: 'register' }, { key: 'price' }, { key: 'split' }]),
      el('a', { class: 'landing-link', href: '#/studio' }, tt('creators.studio'), svg(ui, ICONS.ARROW, 'landing-link__arrow'))),
    splitBox);

  function renderSplit(ex) {
    const rows = ex.rows.map((r) => ({ ...r, label: t(`role.${r.role}`) }));
    splitBox.dataset.source = ex.source;
    splitBox.setAttribute('aria-label', tt('split.aria', {
      total: ui.fmt(ex.priceUnits),
      rows: rows.map((r) => `${r.label} ${pct(r.bps)} ${ui.fmt(r.units)}`).join(', '),
    }));
    splitBox.replaceChildren(
      el('figcaption', { class: 'landing-split__head' },
        el('span', { class: 'landing-split__label', text: tt('split.label') }),
        ex.title ? el('span', { class: 'landing-split__product', text: ex.title }) : null),
      el('p', { class: 'landing-split__total amount' }, ui.fmtAmount(ex.priceUnits), el('small', { class: 'landing-split__token', text: t('token.name') })),
      el('div', { class: 'landing-split__bar', attrs: { 'aria-hidden': 'true' } },
        rows.map((r) => el('span', { class: `landing-split__seg landing-split__seg--${r.role}`, style: `flex-grow:${r.bps}` }))),
      el('ul', { class: 'landing-split__rows' }, rows.map((r) => el('li', { class: 'landing-split__row', dataset: { splitRole: r.role } },
        el('span', { class: `landing-split__dot landing-split__seg--${r.role}`, attrs: { 'aria-hidden': 'true' } }),
        el('span', { class: 'landing-split__role', text: r.label }),
        el('span', { class: 'landing-split__pct', text: pct(r.bps) }),
        el('span', { class: 'landing-split__amount amount', text: ui.fmtAmount(r.units) }),
        el('span', { class: 'landing-split__unit', text: t('token.short') })))),
      el('p', { class: 'landing-split__note', text: tt('split.note', { n: rows.length }) }));
  }

  // ---- popular ---------------------------------------------------------------------------------------------------------
  const popularList = el('div', { class: 'landing-popular__list', attrs: { 'aria-busy': 'true' } },
    el('div', { class: 'landing-popular__wait glass', attrs: { 'aria-hidden': 'true' } }));
  const popular = el('section', { class: 'landing-sec landing-popular', dataset: { section: 'popular' } },
    el('header', { class: 'landing-sec__head landing-sec__head--row' },
      el('h2', { class: 'landing-sec__title title', text: tt('popular.title') }),
      el('a', { class: 'landing-link', href: '#/explore' }, tt('popular.all'), svg(ui, ICONS.ARROW, 'landing-link__arrow'))),
    popularList);

  async function loadPopular() {
    popularList.setAttribute('aria-busy', 'true');
    try {
      const list = popularFirst(await loadCharacters(api)).slice(0, 3);
      if (!alive) return;
      popularList.replaceChildren(...(list.length
        ? renderCharacterList(list, { ui, tt: cardT, lang, level: 3 })
        : [el('p', { class: 'landing-popular__empty', text: cardT('empty.none') })]));
    } catch (err) {
      if (!alive) return;
      popularList.replaceChildren(el('div', { class: 'landing-popular__empty', attrs: { role: 'alert' } },
        el('span', { text: `${cardT('load.failed')} · ${ui.errorText(err)}` }),
        el('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: t('common.retry'), onclick: () => loadPopular() })));
    } finally {
      if (alive) popularList.removeAttribute('aria-busy');
    }
  }

  async function loadSplit() {
    let data = null;
    try {
      data = await api.get(`/api/characters/${HERO.slug}`);
    } catch { /* the rule below */ }
    if (!alive) return;
    renderSplit(splitExample(data, lang));
    renderGoods(data ? goodsShelf(data, lang) : null);
  }

  // ---- the same navigation as the header ------------------------------------------------------------------------------
  const foot = el('footer', { class: 'landing-foot', dataset: { section: 'nav' } },
    el('div', { class: 'landing-foot__brand' },
      el('a', { class: 'landing-foot__logo', href: '#/', attrs: { 'aria-label': t('nav.home') } },
        el('img', { src: '/img/brand/star.svg', alt: 'Solive', width: 98, height: 34 })),
      el('p', { class: 'landing-foot__slogan title', text: t('brand.slogan') })),
    el('nav', { class: 'landing-nav', attrs: { 'aria-label': t('nav.menu') } },
      NAV.map((n) => el('a', { class: 'landing-nav__link', href: n.href, text: t(n.label) }))),
    el('p', { class: 'landing-foot__net' },
      el('span', { class: 'landing-foot__dot', attrs: { 'aria-hidden': 'true' } }),
      el('span', { text: t('net.badge') }),
      el('span', { class: 'landing-foot__hint', text: t('net.hint') })));

  root.append(el('div', { class: 'landing' }, hero, band, fans, creators, popular, foot));

  // ---- the moving preview ------------------------------------------------------------------------------------------
  function sync() {
    if (!alive || !renderer || stage.dataset.avatar === 'loading') return;
    if (inView && !document.hidden) renderer.start();
    else renderer.stop();
  }

  async function startStage() {
    renderer = createRenderer(stage, { renderer: 'frames', base: HERO.base, alt: name });
    try {
      await renderer.load();
    } catch (e) {
      console.warn(e);
    }
    if (!alive) return;
    await renderer.waitRig(1200); // fast connection: the parts atlas comes with the first picture — start on the rig (Task NET)
    if (!alive) return;
    stage.dataset.renderer = renderer.kind;
    stage.dataset.avatar = 'ready';
    sync();
    if (!quickReturn && inView) await renderer.gesture('hello', 1600);
    if (!alive) return;
    stage.dataset.avatar = 'idle';
  }

  if (typeof IntersectionObserver === 'function') {
    io = new IntersectionObserver((entries) => {
      inView = entries.some((e) => e.isIntersecting);
      sync();
    }, { threshold: 0.02 });
    io.observe(stage);
  }
  document.addEventListener('visibilitychange', sync);

  // e2e only (#/?debug=1). Unmount leaves it on purpose: B reads live() after leaving the page to prove the renderer was
  // disposed. live() is the renderer module's own count; mesh()/kind() read `renderer`, which unmount sets to null.
  if (debug) {
    window.__landingDebug = {
      live: () => liveRendererCount(),
      mesh: () => !!renderer?.mesh,
      kind: () => renderer?.kind ?? null,
    };
  }

  startStage();
  loadStats();
  loadSplit();
  loadPopular();

  return () => {
    alive = false;
    leftAt = Date.now();
    io?.disconnect();
    document.removeEventListener('visibilitychange', sync);
    renderer?.dispose();
    renderer = null;
  };
}
