// Creator Studio (#/studio) — Task 11.
//
// Two tabs (DESIGN §11):
//   showcase  "솔루미 (데모 창작자 · 읽기 전용)"  GET /api/studio/showcase/solumi — public, no wallet needed. Sales per
//             product, what each role received (bars + amounts), the last 20 transactions (first 8 characters of the
//             signature + devnet Explorer link). Price and split are shown locked.
//   mine      "내 캐릭터"  GET /api/studio/mine — the signed-in wallet's characters: room link (copy / open), products with
//             price · on sale · co-creator split editing (PUT /api/studio/products/:id), sales and payouts.
//             Under the sales: "정산 내보내기(CSV)" — a plain download link to GET /api/studio/payouts.csv?lang= (Task F3;
//             the session cookie goes with it; the wallet's own payout rows) and one line saying each row carries its
//             signature and Explorer link. With no character yet the same link sits at the foot of the empty note: a
//             co-creator or voice creator of someone else's character is paid too.
// Every number is a devnet sale the server verified on chain; with none yet the page says "아직 거래가 없어요" — no samples.
// Strings: STR (ui.makeT, R23). Styles: public/css/studio.css (.page--studio). No paths or internal ids on screen.
// unmount (language switch too, R18): drops the wallet subscription, ignores late answers, closes nothing else (no timers).
// The open tab survives a language switch (module state); #/studio?tab=mine opens "내 캐릭터".

import { PRICE_MAX_UNITS, PRICE_MIN_UNITS, priceOf } from './wizard.js'; // one price range for both pages (= the server's)

const LOCALE = { ko: 'ko-KR', en: 'en-US', ja: 'ja-JP' };
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{32,100}$/;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ROLE_ORDER = ['original', 'owner', 'voice', 'co', 'platform'];

export const STR = {
  ko: {
    eyebrow: '창작자 스튜디오',
    'tab.showcase': '솔루미 (데모 창작자 · 읽기 전용)',
    'tab.mine': '내 캐릭터',
    'new': '새 캐릭터 등록',
    empty: '아직 거래가 없어요',
    total: '누적 매출',
    'sales.count': '실거래 {count}건',
    'split.title': '역할별 정산',
    'goods.title': '상품',
    'goods.sales': '판매 {count}',
    locked: '가격·배분은 잠겨 있어요',
    'readonly.tag': '읽기 전용',
    'tx.title': '최근 거래',
    'tx.explorer': 'Explorer',
    'tx.explorer.label': '서명 {sig}… Explorer에서 보기 (새 창)',
    'tx.note': '금액 단위는 {token}. 체인에 공개된 거래예요.',
    'gate.title': '지갑으로 로그인하면 내 캐릭터가 보여요',
    'gate.connect': '지갑 연결하고 로그인',
    'mine.empty': '아직 등록한 캐릭터가 없어요',
    'mine.today': '오늘 등록 {used}/{max}',
    'mine.linkOnly': '링크로만 공개',
    'mine.open': '방 열기',
    'mine.copy': '링크 복사',
    'mine.copied': '링크를 복사했어요',
    'mine.files': '그림 {count}장',
    'mine.onSale': '판매 중',
    'mine.paused': '판매 중지',
    'mine.price': '가격',
    'mine.save': '저장',
    'mine.saved': '바꿨어요',
    'mine.split': '배분 수정',
    'mine.noProducts': '아직 상품이 없어요',
    'split.sheet': '배분 수정',
    'split.co.name': '공동 제작자 이름',
    'split.co.wallet': '공동 제작자 지갑 주소',
    'split.co.pct': '공동 제작자 몫 (%)',
    'split.co.none': '0이면 공동 제작자 없이 창작자 95%',
    'split.owner': '창작자(나) {pct}%',
    'split.platform': '플랫폼 5% (고정)',
    'split.badWallet': '지갑 주소를 확인해 주세요',
    'error.title': '스튜디오를 불러오지 못했어요',
    'error.bad_co_wallet': '공동 제작자 지갑 주소가 올바르지 않아요',
    'error.bad_co_bps': '공동 제작자 몫은 0.01~94.99%예요',
    'error.bad_co_name': '공동 제작자 이름을 적어 주세요',
    'error.bad_price': '가격은 0.1~20 tUSDC예요 (구매자 하루 한도가 20이에요)',
    'error.read_only': '데모 캐릭터는 고칠 수 없어요',
    'error.not_owner': '내 캐릭터만 고칠 수 있어요',
    'error.ata_failed': '받는 계정을 준비하지 못했어요. 다시 해 주세요',
    'error.studio_site_limit': '오늘 준비할 수 있는 받는 계정이 다 찼어요. 내일 다시 해 주세요',
    'error.studio_daily_limit': '오늘은 여기까지예요. 내일 다시 해 주세요',
    'error.rpc_unavailable': 'devnet이 응답하지 않아요. 잠시 뒤에 다시 해 주세요',
    'export.link': '정산 내보내기(CSV)',
    'export.note': '거래 서명과 Explorer 링크가 함께 들어 있어요',
  },
  en: {
    eyebrow: 'For creators',
    'tab.showcase': 'Solumi (demo creator · read-only)',
    'tab.mine': 'My characters',
    'new': 'New character',
    empty: 'No sales yet',
    total: 'Total sales',
    'sales.count': '{count} devnet sales',
    'split.title': 'Payouts by role',
    'goods.title': 'Products',
    'goods.sales': '{count} sold',
    locked: 'Price and split are locked',
    'readonly.tag': 'Read-only',
    'tx.title': 'Latest transactions',
    'tx.explorer': 'Explorer',
    'tx.explorer.label': 'Signature {sig}… on Explorer (new window)',
    'tx.note': 'Amounts in {token}. These transactions are public on chain.',
    'gate.title': 'Sign in with your wallet to see your characters',
    'gate.connect': 'Connect wallet and sign in',
    'mine.empty': 'No characters yet',
    'mine.today': 'Registered today {used}/{max}',
    'mine.linkOnly': 'Link only',
    'mine.open': 'Open room',
    'mine.copy': 'Copy link',
    'mine.copied': 'Link copied',
    'mine.files': '{count} pictures',
    'mine.onSale': 'On sale',
    'mine.paused': 'Paused',
    'mine.price': 'Price',
    'mine.save': 'Save',
    'mine.saved': 'Saved',
    'mine.split': 'Edit split',
    'mine.noProducts': 'No products yet',
    'split.sheet': 'Edit split',
    'split.co.name': 'Co-creator name',
    'split.co.wallet': 'Co-creator wallet address',
    'split.co.pct': 'Co-creator share (%)',
    'split.co.none': '0 = no co-creator, you get 95%',
    'split.owner': 'Creator (you) {pct}%',
    'split.platform': 'Platform 5% (fixed)',
    'split.badWallet': 'Check the wallet address',
    'error.title': 'The studio could not load',
    'error.bad_co_wallet': 'The co-creator wallet address is not valid',
    'error.bad_co_bps': 'The co-creator share must be 0.01–94.99%',
    'error.bad_co_name': 'Give the co-creator a name',
    'error.bad_price': 'Prices go from 0.1 to 20 tUSDC (a buyer can spend 20 a day)',
    'error.read_only': 'The demo character cannot be changed',
    'error.not_owner': 'You can only change your own characters',
    'error.ata_failed': 'The payees’ accounts could not be prepared. Try again',
    'error.studio_site_limit': 'Today’s payee-account setups are used up. Try again tomorrow',
    'error.studio_daily_limit': 'That’s all for today. Try again tomorrow',
    'error.rpc_unavailable': 'devnet is not answering. Try again in a moment',
    'export.link': 'Export payouts (CSV)',
    'export.note': 'Each row carries its transaction signature and Explorer link',
  },
  ja: {
    eyebrow: 'クリエイター向け',
    'tab.showcase': 'ソルミ（デモクリエイター・読み取り専用）',
    'tab.mine': 'マイキャラクター',
    'new': '新しいキャラクターを登録',
    empty: 'まだ取引がありません',
    total: '累計売上',
    'sales.count': 'devnet取引 {count}件',
    'split.title': '役割ごとの精算',
    'goods.title': '商品',
    'goods.sales': '販売 {count}',
    locked: '価格・配分はロックされています',
    'readonly.tag': '読み取り専用',
    'tx.title': '最近の取引',
    'tx.explorer': 'Explorer',
    'tx.explorer.label': '署名 {sig}… をExplorerで見る（新しいウィンドウ）',
    'tx.note': '金額の単位は {token}。チェーン上で公開されている取引です。',
    'gate.title': 'ウォレットでログインするとマイキャラクターが表示されます',
    'gate.connect': 'ウォレットを接続してログイン',
    'mine.empty': 'まだ登録したキャラクターはありません',
    'mine.today': '今日の登録 {used}/{max}',
    'mine.linkOnly': 'リンクのみ公開',
    'mine.open': 'ルームを開く',
    'mine.copy': 'リンクをコピー',
    'mine.copied': 'リンクをコピーしました',
    'mine.files': '画像 {count}枚',
    'mine.onSale': '販売中',
    'mine.paused': '販売停止',
    'mine.price': '価格',
    'mine.save': '保存',
    'mine.saved': '変更しました',
    'mine.split': '配分を変更',
    'mine.noProducts': 'まだ商品がありません',
    'split.sheet': '配分を変更',
    'split.co.name': '共同制作者の名前',
    'split.co.wallet': '共同制作者のウォレットアドレス',
    'split.co.pct': '共同制作者の取り分（%）',
    'split.co.none': '0なら共同制作者なしでクリエイター95%',
    'split.owner': 'クリエイター（自分）{pct}%',
    'split.platform': 'プラットフォーム 5%（固定）',
    'split.badWallet': 'ウォレットアドレスを確認してください',
    'error.title': 'スタジオを読み込めませんでした',
    'error.bad_co_wallet': '共同制作者のウォレットアドレスが正しくありません',
    'error.bad_co_bps': '共同制作者の取り分は0.01〜94.99%です',
    'error.bad_co_name': '共同制作者の名前を入力してください',
    'error.bad_price': '価格は0.1〜20 tUSDCです（購入上限が1日20のため）',
    'error.read_only': 'デモキャラクターは変更できません',
    'error.not_owner': '自分のキャラクターだけ変更できます',
    'error.ata_failed': '受取アカウントを準備できませんでした。もう一度お試しください',
    'error.studio_site_limit': '本日準備できる受取アカウントの上限に達しました。明日もう一度お試しください',
    'error.studio_daily_limit': '今日はここまでです。明日もう一度お試しください',
    'error.rpc_unavailable': 'devnetが応答しません。少し待ってからもう一度お試しください',
    'export.link': '精算をエクスポート（CSV）',
    'export.note': '取引の署名とExplorerリンクも入っています',
  },
};

let currentTab = 'showcase'; // kept across a language switch (unmount → mount)

const first = (map, lang) => map?.[lang] || map?.en || map?.ko || map?.ja || '';
/** 7000 → '70%', 2550 → '25.5%', 1 → '0.01%'. */
export const pctOf = (bps) => `${Number((Number(bps) / 100).toFixed(2))}%`;
const pct = pctOf;
const roleRank = (r) => (ROLE_ORDER.includes(r) ? ROLE_ORDER.indexOf(r) : 99);
const productImage = (p) => (p.previewUrl && !/\.(mp3|m4a|wav|ogg)(?:$|\?)/i.test(p.previewUrl) ? p.previewUrl : `/img/products/${p.id}.jpg`);
const safePath = (u) => (typeof u === 'string' && /^\/[\w./-]+$/.test(u) ? u : '');
/** The settlement CSV in the page's language (titles and names inside follow it). */
export const payoutsCsvUrl = (lang) => `/api/studio/payouts.csv?lang=${LOCALE[lang] ? lang : 'en'}`;

export function mount(el, ctx) {
  const { ui, api, wallet, t } = ctx;
  const tt = ui.makeT(STR);
  const h = ui.el;
  const lang = ctx.lang;
  let alive = true;
  let seq = 0;
  let lastSession = wallet.state().session;
  let debounce = 0;
  const asked = ctx.query?.get?.('tab');
  if (asked === 'mine' || asked === 'showcase') currentTab = asked;

  const dateFmt = new Intl.DateTimeFormat(LOCALE[lang] || 'en-US', { dateStyle: 'medium', timeStyle: 'short' });
  const when = (ms) => (Number.isFinite(ms) ? dateFmt.format(new Date(ms)) : '');
  const roleName = (role) => t(`role.${role}`) === `role.${role}` ? role : t(`role.${role}`);

  // ── skeleton ──
  const tabs = ['showcase', 'mine'].map((key) => h('button', {
    class: 'studio-tab', type: 'button', id: `studio-tab-${key}`,
    attrs: { role: 'tab', 'aria-controls': 'studio-panel', 'aria-selected': String(key === currentTab) },
    dataset: { tab: key },
    onclick: () => select(key),
  }, key === 'showcase' ? h('span', { class: 'studio-tab__lock', attrs: { 'aria-hidden': 'true' } }) : null, tt(`tab.${key}`)));
  const panel = h('div', { class: 'studio-panel', id: 'studio-panel', attrs: { role: 'tabpanel', 'aria-live': 'polite' } });
  const root = h('section', { class: 'studio' },
    h('header', { class: 'studio-top' },
      h('div', { class: 'studio-top__text' },
        h('p', { class: 'studio-top__eyebrow', text: tt('eyebrow') }),
        h('h1', { class: 'studio-top__title title', text: t('page.studio') })),
      h('a', { class: 'btn btn--primary studio-top__new', href: '#/studio/new' },
        h('span', { class: 'studio-star', attrs: { 'aria-hidden': 'true' } }), tt('new'))),
    h('div', { class: 'studio-tabs', attrs: { role: 'tablist', 'aria-label': t('page.studio') } }, tabs),
    panel);
  el.append(root);

  function select(key) {
    currentTab = key;
    for (const b of tabs) b.setAttribute('aria-selected', String(b.dataset.tab === key));
    panel.setAttribute('aria-labelledby', `studio-tab-${key}`);
    root.dataset.tab = key;
    load();
  }

  function show(...nodes) {
    panel.replaceChildren(...nodes);
  }

  function loading() {
    show(h('p', { class: 'studio-loading', attrs: { role: 'status' }, text: t('common.loading') }));
  }

  function problem(err) {
    show(h('section', { class: 'studio-note glass', attrs: { role: 'alert' } },
      h('h2', { class: 'studio-note__title title', text: tt('error.title') }),
      h('p', { class: 'studio-note__text', text: ui.errorText(err, tt) }),
      h('button', { class: 'btn btn--ghost', type: 'button', text: t('common.retry'), onclick: () => load() })));
  }

  // ── shared pieces ──

  /** Role bars: one row per role (label · bar · amount · share of the total). */
  function roleBars(roles) {
    const list = [...roles].filter((r) => r.units > 0).sort((a, b) => roleRank(a.role) - roleRank(b.role));
    const total = list.reduce((s, r) => s + r.units, 0);
    return h('ul', { class: 'bars' }, list.map((r) => {
      const share = total ? r.units / total : 0;
      return h('li', { class: `bars__row role--${r.role}` },
        h('span', { class: 'bars__label', text: roleName(r.role) }),
        h('span', { class: 'bars__track', attrs: { 'aria-hidden': 'true' } },
          h('span', { class: 'bars__fill', style: `--w:${(share * 100).toFixed(2)}%` })),
        h('span', { class: 'bars__amount amount', text: ui.fmt(r.units) }),
        h('span', { class: 'bars__pct amount', text: `${Math.round(share * 1000) / 10}%` }));
    }));
  }

  /** Latest transactions: date · product · amount · signature (8) + Explorer · what each role got. */
  function txLog(recent) {
    const rows = (recent || []).filter((x) => SIGNATURE.test(x?.signature || ''));
    return h('section', { class: 'txlog glass' },
      h('h2', { class: 'txlog__title title', text: tt('tx.title') }),
      rows.length
        ? h('ol', { class: 'txlog__list' }, rows.map((x) => {
          const sig8 = x.signature.slice(0, 8);
          return h('li', { class: 'txlog__item' },
            h('div', { class: 'txlog__line' },
              h('span', { class: 'txlog__what', text: first(x.title, lang) }),
              h('span', { class: 'txlog__amount amount', text: ui.fmt(x.amountUnits) })),
            h('div', { class: 'txlog__line txlog__line--meta' },
              h('time', { class: 'txlog__when', text: when(x.paidAt) }),
              h('a', {
                class: 'txlog__sig',
                href: `https://explorer.solana.com/tx/${x.signature}?cluster=devnet`,
                target: '_blank',
                rel: 'noopener noreferrer',
                attrs: { 'aria-label': tt('tx.explorer.label', { sig: sig8 }) },
              }, h('code', { text: sig8 }), h('span', { class: 'txlog__ext', text: `${tt('tx.explorer')} ↗` }))),
            x.payouts?.length
              ? h('div', { class: 'txlog__payouts' }, [...x.payouts].sort((a, b) => roleRank(a.role) - roleRank(b.role)).map((p) =>
                h('span', { class: `txlog__chip role--${p.role}` }, h('i', { attrs: { 'aria-hidden': 'true' } }), `${roleName(p.role)} ${ui.fmtAmount(p.units)}`)))
              : null);
        }))
        : h('p', { class: 'studio-empty', text: tt('empty') }),
      h('p', { class: 'txlog__note', text: tt('tx.note', { token: t('token.name') }) }));
  }

  function totalBlock(totals) {
    if (!totals?.sales) return h('p', { class: 'ledger__empty', text: tt('empty') });
    return h('div', { class: 'ledger__total' },
      h('span', { class: 'ledger__label', text: tt('total') }),
      h('span', { class: 'ledger__sum' },
        h('span', { class: 'ledger__value amount', text: ui.fmtAmount(totals.revenueUnits) }),
        h('span', { class: 'ledger__unit', text: t('token.short') })),
      h('span', { class: 'ledger__count', text: tt('sales.count', { count: totals.sales }) }));
  }

  // ── showcase ──

  function showcase(data) {
    const c = data.character || {};
    const name = first(c.name, lang);
    const goods = (data.products || []).map((p) => h('li', { class: 'goods__item' },
      h('img', { class: 'goods__thumb', src: safePath(productImage(p)), alt: '', width: 56, height: 56, loading: 'lazy' }),
      h('div', { class: 'goods__text' },
        h('span', { class: 'goods__name', text: first(p.title, lang) }),
        h('span', { class: 'goods__split' }, [...(p.splits || [])].sort((a, b) => roleRank(a.role) - roleRank(b.role))
          .map((s) => h('span', { class: `goods__share role--${s.role}`, text: `${roleName(s.role)} ${pct(s.bps)}` })))),
      h('span', { class: 'goods__price amount' }, h('span', { class: 'goods__lock', attrs: { 'aria-hidden': 'true' } }), ui.fmt(p.priceUnits)),
      h('span', { class: 'goods__sold' },
        h('span', { class: 'goods__count', text: tt('goods.sales', { count: p.sales }) }),
        h('span', { class: 'goods__revenue amount', text: ui.fmt(p.revenueUnits) }))));
    show(h('div', { class: 'studio-grid' },
      h('article', { class: 'ledger glass' },
        h('header', { class: 'ledger__head' },
          h('img', { class: 'ledger__face', src: safePath(c.imageUrl) || '/img/solumi/face-128.png', alt: '', width: 64, height: 64 }),
          h('div', { class: 'ledger__who' },
            h('h2', { class: 'ledger__name title', text: name }),
            h('p', { class: 'ledger__tags' },
              h('span', { class: 'tag', text: tt('readonly.tag') }),
              h('span', { class: 'tag tag--gold', text: t('token.name') })))),
        totalBlock(data.totals),
        data.totals?.sales ? h('section', { class: 'ledger__section' },
          h('h3', { class: 'ledger__h', text: tt('split.title') }),
          roleBars(data.roles || [])) : null,
        h('section', { class: 'ledger__section' },
          h('h3', { class: 'ledger__h' }, tt('goods.title'), h('span', { class: 'ledger__locked', text: tt('locked') })),
          h('ol', { class: 'goods' }, goods))),
      txLog(data.recent)));
  }

  // ── mine ──

  const gateBtn = h('button', { class: 'btn btn--primary', type: 'button', onclick: signIn });
  function gateLabel() {
    const s = wallet.state();
    gateBtn.textContent = s.wallet && s.session !== s.wallet.address ? t('wallet.login') : tt('gate.connect');
  }

  function gate() {
    gateLabel();
    show(h('section', { class: 'studio-note glass' },
      h('span', { class: 'studio-star studio-star--big', attrs: { 'aria-hidden': 'true' } }),
      h('h2', { class: 'studio-note__title title', text: tt('gate.title') }),
      h('div', { class: 'studio-note__actions' }, gateBtn, h('a', { class: 'btn btn--ghost', href: '#/studio/new', text: tt('new') }))));
  }

  async function signIn() {
    gateBtn.disabled = true;
    try {
      const s = await wallet.ensureSession();
      if (alive && s?.session) {
        lastSession = s.session;
        await load();
      }
    } catch (e) {
      if (alive) ui.toast(ui.errorText(e, tt), { kind: e?.code === 'rejected' ? 'info' : 'error' });
    } finally {
      if (alive) {
        gateBtn.disabled = false;
        gateLabel();
      }
    }
  }

  function roomLink(c) {
    return `${location.origin}${location.pathname}${c.url}`;
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      ui.toast(tt('mine.copied'), { kind: 'success' });
    } catch {
      ui.toast(text);
    }
  }

  async function put(productId, body, done) {
    try {
      await api.put(`/api/studio/products/${encodeURIComponent(productId)}`, body);
      if (!alive) return;
      ui.toast(tt('mine.saved'), { kind: 'success' });
      await load({ quiet: true });
    } catch (e) {
      if (alive) ui.toast(ui.errorText(e, tt), { kind: 'error' });
    } finally {
      done?.();
    }
  }

  async function editSplit(p) {
    const co = (p.splits || []).find((s) => s.role === 'co');
    const name = h('input', { class: 'field__input', type: 'text', maxLength: 40, value: co?.name || '', attrs: { autocomplete: 'off' } });
    const addr = h('input', { class: 'field__input field__input--mono', type: 'text', maxLength: 44, value: co?.wallet || '', attrs: { autocomplete: 'off', spellcheck: 'false' } });
    const share = h('input', { class: 'field__input', type: 'number', min: '0', max: '90', step: '1', value: String(co ? co.bps / 100 : 0) });
    const ownerLine = h('span', { class: 'split-edit__owner' });
    const note = h('p', { class: 'split-edit__error', attrs: { role: 'alert' }, hidden: true });
    const sync = () => {
      const v = Math.max(0, Math.min(90, Math.round(Number(share.value) || 0)));
      ownerLine.textContent = tt('split.owner', { pct: 95 - v });
    };
    share.addEventListener('input', sync);
    sync();
    const value = await ui.sheet({
      title: tt('split.sheet'),
      className: 'sheet--split',
      body: h('div', { class: 'split-edit' },
        h('label', { class: 'field' }, h('span', { class: 'field__label', text: tt('split.co.pct') }), share,
          h('span', { class: 'field__hint', text: tt('split.co.none') })),
        h('label', { class: 'field' }, h('span', { class: 'field__label', text: tt('split.co.name') }), name),
        h('label', { class: 'field' }, h('span', { class: 'field__label', text: tt('split.co.wallet') }), addr),
        h('p', { class: 'split-edit__rows' }, ownerLine, h('span', { text: tt('split.platform') })),
        note),
      actions: [{ label: t('common.cancel'), value: null }, { label: tt('mine.save'), value: 'save', primary: true }],
    });
    if (value !== 'save' || !alive) return;
    const coPct = Math.max(0, Math.min(90, Math.round(Number(share.value) || 0)));
    const splits = [{ role: 'owner', bps: 9500 - coPct * 100 }, { role: 'platform', bps: 500 }];
    if (coPct > 0) {
      if (!ADDRESS.test(addr.value.trim())) {
        ui.toast(tt('split.badWallet'), { kind: 'error' });
        return;
      }
      if (!name.value.trim()) {
        ui.toast(tt('error.bad_co_name'), { kind: 'error' });
        return;
      }
      splits.splice(1, 0, { role: 'co', bps: coPct * 100, wallet: addr.value.trim(), name: name.value.trim() });
    }
    await put(p.id, { splits });
  }

  function productRow(p, readOnly) {
    const price = h('input', {
      class: 'mygood__price-input amount', type: 'number', min: String(PRICE_MIN_UNITS / 1e6), max: String(PRICE_MAX_UNITS / 1e6), step: '0.1',
      value: ui.fmtAmount(p.priceUnits), disabled: readOnly, attrs: { 'aria-label': tt('mine.price'), inputmode: 'decimal' },
    });
    const save = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: tt('mine.save'), disabled: readOnly });
    save.addEventListener('click', () => {
      if (priceOf(price.value) == null) { // out of range: say why here instead of a 400 round trip
        ui.toast(tt('error.bad_price'), { kind: 'error' });
        return;
      }
      save.disabled = true;
      put(p.id, { price: price.value.trim() }, () => { save.disabled = false; });
    });
    const toggle = h('input', { class: 'switch__input', type: 'checkbox', checked: p.active, disabled: readOnly });
    toggle.addEventListener('change', () => {
      toggle.disabled = true;
      put(p.id, { active: toggle.checked }, () => { toggle.disabled = false; });
    });
    const splits = [...(p.splits || [])].sort((a, b) => roleRank(a.role) - roleRank(b.role));
    return h('li', { class: `mygood${p.active ? '' : ' is-paused'}` },
      h('div', { class: 'mygood__main' },
        h('span', { class: 'mygood__name', text: first(p.title, lang) }),
        h('span', { class: 'mygood__meta' },
          h('span', { text: tt('mine.files', { count: p.fileCount }) }),
          h('span', { class: 'mygood__sold', text: `${tt('goods.sales', { count: p.sales })} · ${ui.fmt(p.revenueUnits)}` }))),
      h('div', { class: 'mygood__price' },
        h('label', { class: 'mygood__price-box' }, price, h('span', { class: 'mygood__unit', text: t('token.short') })),
        save),
      h('label', { class: 'switch' }, toggle, h('span', { class: 'switch__ui', attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'switch__text', text: tt(p.active ? 'mine.onSale' : 'mine.paused') })),
      h('div', { class: 'mygood__split' },
        h('span', { class: 'stack', attrs: { 'aria-hidden': 'true' } }, splits.map((s) => h('i', { class: `role--${s.role}`, style: `--w:${s.bps / 100}%` }))),
        h('span', { class: 'mygood__legend' }, splits.map((s) => h('span', { class: `mygood__share role--${s.role}`, text: `${s.role === 'co' && s.name ? s.name : roleName(s.role)} ${pct(s.bps)}` }))),
        readOnly ? null : h('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: tt('mine.split'), onclick: () => editSplit(p) })));
  }

  function characterBlock(c) {
    const link = roomLink(c);
    return h('article', { class: 'mychar glass', dataset: { slug: c.slug } },
      h('header', { class: 'mychar__head' },
        h('img', { class: 'mychar__face', src: safePath(c.imageUrl), alt: '', width: 72, height: 72 }),
        h('div', { class: 'mychar__who' },
          h('h2', { class: 'mychar__name title', text: first(c.name, lang) }),
          h('p', { class: 'mychar__tags' },
            h('span', { class: 'tag', text: c.readOnly ? tt('readonly.tag') : tt('mine.linkOnly') }),
            c.totals?.sales ? h('span', { class: 'tag tag--gold amount', text: `${tt('sales.count', { count: c.totals.sales })} · ${ui.fmt(c.totals.revenueUnits)}` }) : null)),
        h('div', { class: 'mychar__actions' },
          h('a', { class: 'btn btn--ghost btn--sm', href: c.url, text: tt('mine.open') }),
          h('button', { class: 'btn btn--ghost btn--sm mychar__copy', type: 'button', text: tt('mine.copy'), onclick: () => copy(link) }))),
      c.products?.length
        ? h('ol', { class: 'mygoods' }, c.products.map((p) => productRow(p, c.readOnly)))
        : h('p', { class: 'studio-empty', text: tt('mine.noProducts') }));
  }

  /** "정산 내보내기(CSV)" + its one line — under the sales, or at the foot of the empty note (a co / voice creator
   *  with no character of its own still has payouts to export). */
  function exportLine(extra = '') {
    return h('p', { class: `ledger__export${extra}` },
      h('a', { class: 'ledger__csv', href: payoutsCsvUrl(lang), attrs: { download: true } },
        h('span', { class: 'ledger__csv-icon', attrs: { 'aria-hidden': 'true' } }), tt('export.link')),
      h('span', { class: 'ledger__export-note', text: tt('export.note') }));
  }

  function mine(data) {
    const chars = data.characters || [];
    if (!chars.length) {
      show(h('section', { class: 'studio-note glass' },
        h('span', { class: 'studio-star studio-star--big', attrs: { 'aria-hidden': 'true' } }),
        h('h2', { class: 'studio-note__title title', text: tt('mine.empty') }),
        h('p', { class: 'studio-note__text', text: tt('mine.today', { used: data.limits?.usedToday ?? 0, max: data.limits?.perDay ?? 3 }) }),
        h('div', { class: 'studio-note__actions' }, h('a', { class: 'btn btn--primary', href: '#/studio/new', text: tt('new') })),
        exportLine(' ledger__export--note')));
      return;
    }
    show(
      h('p', { class: 'studio-mine__line' },
        h('span', { class: 'studio-mine__wallet', text: ui.shortAddr(data.wallet) }),
        h('span', { text: tt('mine.today', { used: data.limits?.usedToday ?? 0, max: data.limits?.perDay ?? 3 }) })),
      h('div', { class: 'studio-grid' },
        h('div', { class: 'studio-mine' },
          chars.map(characterBlock),
          h('section', { class: 'ledger ledger--mine glass' },
            totalBlock(data.totals),
            data.totals?.sales ? h('section', { class: 'ledger__section' },
              h('h3', { class: 'ledger__h', text: tt('split.title') }),
              roleBars(data.roles || [])) : null,
            exportLine())),
        txLog(data.recent)));
  }

  // ── loading ──

  async function load({ quiet = false } = {}) {
    const my = ++seq;
    const tab = currentTab;
    root.dataset.tab = tab;
    if (!quiet) loading();
    try {
      const data = await api.get(tab === 'mine' ? '/api/studio/mine' : '/api/studio/showcase/solumi');
      if (!alive || my !== seq) return;
      if (tab === 'mine') mine(data);
      else showcase(data);
      root.dataset.ready = tab;
    } catch (e) {
      if (!alive || my !== seq) return;
      if (tab === 'mine' && (e?.status === 401 || e?.code === 'login_required')) {
        if (wallet.state().session) wallet.refreshSession().catch(() => {});
        gate();
        root.dataset.ready = 'gate';
      } else {
        problem(e);
      }
    }
  }

  // "내 캐릭터" follows the signed-in wallet (sign-in, sign-out, account switch).
  const offWallet = wallet.onChange(() => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = 0;
      if (!alive) return;
      const s = wallet.state();
      if (s.session !== lastSession) {
        lastSession = s.session;
        if (currentTab === 'mine') load({ quiet: true });
      } else if (currentTab === 'mine' && root.dataset.ready === 'gate') {
        gateLabel();
      }
    }, 250);
  });

  select(currentTab);

  return function unmount() {
    alive = false;
    seq += 1;
    clearTimeout(debounce);
    offWallet();
  };
}
