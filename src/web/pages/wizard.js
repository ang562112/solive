// New character wizard (#/studio/new) — Task 11. Seven steps (DESIGN §11):
//   이미지 → 이름·세계관 → 성격·말투 → 목소리 → 상품·가격 → 배분 → 공개
// Publish = POST /api/studio/characters (multipart) then POST /api/studio/characters/:id/products (multipart). The
// server creates the payees' tUSDC accounts on devnet (platform key) and confirms them before the product exists, so
// the link sells for real from the first visit. Link only: the character is not on Explore until reviewed.
// The draft lives in module state, so a language switch (unmount → mount, R18) keeps every field, the chosen pictures
// and a publish that is still running; it is cleared when you come back after a finished publish.
// Strings: STR (ui.makeT, R23) — the voice notice and the publish note use the brief's exact wording.
// Styles: public/css/wizard.css (.page--wizard). No paths or internal ids on screen (the room link is the product).
// unmount: revokes picture previews, drops listeners; a running upload finishes into the draft.

import { ApiError } from '../api.js';
import { splitUnits, toUnits } from '../../shared/money.js';

const STEPS = ['image', 'about', 'persona', 'voice', 'product', 'split', 'publish'];
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 4;
const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/pjpeg': 'jpeg', 'image/webp': 'webp' }; // = the server's list
const EXTS = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp' };
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SWITCH_MS = 1500;
// = the server's price range (src/worker/studio.js MIN/MAX_PRICE_UNITS). The top is the purchase limit a new wallet
// starts with: a dearer product could not be bought from the screens (final review F1).
export const PRICE_MIN_UNITS = 100_000; // 0.1 tUSDC
export const PRICE_MAX_UNITS = 20_000_000; // 20 tUSDC

export const STR = {
  ko: {
    eyebrow: '창작자 스튜디오',
    back: '스튜디오로',
    'step.image': '이미지',
    'step.about': '이름·세계관',
    'step.persona': '성격·말투',
    'step.voice': '목소리',
    'step.product': '상품·가격',
    'step.split': '배분',
    'step.publish': '공개',
    count: '{n} / {total}',
    prev: '이전',
    next: '다음',
    'image.pick': '그림 고르기',
    'image.change': '다른 그림으로',
    'image.hint': 'PNG · JPEG · WebP, 2MB 이하',
    'image.motion': '그림 1장에 숨 쉬는 움직임과 자막이 붙어요',
    'name.ko': '이름 · 한국어',
    'name.en': '이름 · 영어',
    'name.ja': '이름 · 일본어',
    'name.hint': '하나 이상 적어 주세요',
    world: '세계관',
    'world.ph': '어디에 살고, 무엇을 하는 캐릭터인가요?',
    personality: '성격',
    'personality.ph': '예: 호기심 많고 조금 수줍지만 금방 친해져요',
    speech: '말투',
    'speech.ph': '예: 짧고 부드럽게, 한국어는 해요체',
    'voice.notice': '사용 권한이 확보된 목소리만 쓸 수 있어요.',
    'voice.default': 'Solive 기본 목소리',
    'voice.default.sub': '플랫폼이 사용 권한을 가진 목소리 · 한·영·일',
    'product.kind': '이미지 세트',
    'product.title': '상품 이름',
    'product.desc': '설명',
    'product.price': '가격',
    'product.priceHint': '0.1~20 · {token}',
    'product.files': '판매할 그림 (최대 4장)',
    'product.add': '그림 추가',
    'product.remove': '{n}번 그림 빼기',
    'split.example': '{price} tUSDC 판매 시',
    'split.owner': '창작자 (나)',
    'split.co': '공동 제작자',
    'split.co.add': '공동 제작자 추가',
    'split.co.remove': '공동 제작자 빼기',
    'split.co.name': '이름',
    'split.co.wallet': '지갑 주소 (devnet)',
    'split.co.pct': '몫',
    'split.platform': '플랫폼 (고정)',
    'publish.title': '이대로 등록할까요?',
    'publish.go': '등록하고 링크 만들기',
    'publish.retry': '상품 다시 올리기',
    'publish.character': '캐릭터 등록 중…',
    'publish.product': '상품과 받는 계정 준비 중… devnet 확인까지 몇 초 걸려요',
    'publish.login': '등록은 지갑 로그인 뒤에 돼요',
    'done.title': '링크가 생겼어요',
    'done.note': '검수 전이라 공개 목록에는 안 나와요',
    'done.copy': '링크 복사',
    'done.copied': '링크를 복사했어요',
    'done.open': '방 열기',
    'done.studio': '스튜디오에서 보기',
    'done.another': '하나 더 등록',
    'summary.name': '캐릭터',
    'summary.product': '상품',
    'summary.split': '배분',
    'check.image': '그림을 골라 주세요',
    'check.name': '이름을 하나 이상 적어 주세요',
    'check.world': '세계관을 적어 주세요',
    'check.persona': '성격과 말투를 적어 주세요',
    'check.title': '상품 이름을 적어 주세요',
    'check.price': '가격은 0.1~20 tUSDC예요 (구매자 하루 한도가 20이에요)',
    'check.priceLow': '가격은 0.1 tUSDC부터 정할 수 있어요',
    'check.files': '판매할 그림을 1장 이상 넣어 주세요',
    'check.co': '공동 제작자 이름과 지갑 주소를 확인해 주세요',
    'error.too_large': '그림은 한 장에 2MB 이하여야 해요',
    'error.bad_type': 'PNG·JPEG·WebP 그림만 올릴 수 있어요',
    'error.name_missing': '이름을 하나 이상 적어 주세요',
    'error.studio_daily_limit': '오늘은 여기까지예요. 내일 다시 등록할 수 있어요',
    'error.bad_co_wallet': '공동 제작자 지갑 주소가 올바르지 않아요 (내 지갑·플랫폼 지갑은 안 돼요)',
    'error.bad_co_bps': '공동 제작자 몫을 확인해 주세요',
    'error.bad_co_name': '공동 제작자 이름을 적어 주세요',
    'error.bad_price': '가격은 0.1~20 tUSDC예요 (구매자 하루 한도가 20이에요)',
    'error.title_missing': '상품 이름을 적어 주세요',
    'error.files_missing': '판매할 그림을 1장 이상 넣어 주세요',
    'error.too_many_files': '그림은 4장까지예요',
    'error.too_long': '글이 너무 길어요',
    'error.too_many_products': '한 캐릭터에 상품은 6개까지예요',
    'error.ata_failed': '받는 계정을 준비하지 못했어요. 다시 해 주세요',
    'error.studio_site_limit': '오늘 준비할 수 있는 받는 계정이 다 찼어요. 내일 다시 해 주세요',
    'error.rpc_unavailable': 'devnet이 응답하지 않아요. 잠시 뒤에 다시 해 주세요',
  },
  en: {
    eyebrow: 'For creators',
    back: 'Back to studio',
    'step.image': 'Picture',
    'step.about': 'Name & world',
    'step.persona': 'Personality & tone',
    'step.voice': 'Voice',
    'step.product': 'Product & price',
    'step.split': 'Split',
    'step.publish': 'Publish',
    count: '{n} / {total}',
    prev: 'Back',
    next: 'Next',
    'image.pick': 'Choose a picture',
    'image.change': 'Choose another',
    'image.hint': 'PNG · JPEG · WebP, up to 2 MB',
    'image.motion': 'One picture, with gentle breathing and subtitles',
    'name.ko': 'Name · Korean',
    'name.en': 'Name · English',
    'name.ja': 'Name · Japanese',
    'name.hint': 'At least one',
    world: 'World',
    'world.ph': 'Where do they live, and what do they do?',
    personality: 'Personality',
    'personality.ph': 'e.g. curious, a little shy, warms up fast',
    speech: 'Way of talking',
    'speech.ph': 'e.g. short and soft, polite in Japanese',
    'voice.notice': 'Only voices with secured usage rights can be used.',
    'voice.default': 'Solive default voice',
    'voice.default.sub': 'A voice the platform holds the rights to · KO · EN · JA',
    'product.kind': 'Image set',
    'product.title': 'Product name',
    'product.desc': 'Description',
    'product.price': 'Price',
    'product.priceHint': '0.1–20 · {token}',
    'product.files': 'Pictures to sell (up to 4)',
    'product.add': 'Add picture',
    'product.remove': 'Remove picture {n}',
    'split.example': 'When it sells for {price} tUSDC',
    'split.owner': 'Creator (you)',
    'split.co': 'Co-creator',
    'split.co.add': 'Add a co-creator',
    'split.co.remove': 'Remove co-creator',
    'split.co.name': 'Name',
    'split.co.wallet': 'Wallet address (devnet)',
    'split.co.pct': 'Share',
    'split.platform': 'Platform (fixed)',
    'publish.title': 'Ready to register?',
    'publish.go': 'Register and make the link',
    'publish.retry': 'Upload the product again',
    'publish.character': 'Registering the character…',
    'publish.product': 'Preparing the product and payee accounts… devnet takes a few seconds',
    'publish.login': 'Registering needs a wallet sign-in',
    'done.title': 'Your link is ready',
    'done.note': 'Not reviewed yet, so it won’t appear in the public list',
    'done.copy': 'Copy link',
    'done.copied': 'Link copied',
    'done.open': 'Open room',
    'done.studio': 'See it in the studio',
    'done.another': 'Register another',
    'summary.name': 'Character',
    'summary.product': 'Product',
    'summary.split': 'Split',
    'check.image': 'Choose a picture',
    'check.name': 'Give at least one name',
    'check.world': 'Describe the world',
    'check.persona': 'Describe the personality and way of talking',
    'check.title': 'Name the product',
    'check.price': 'Prices go from 0.1 to 20 tUSDC (a buyer can spend 20 a day)',
    'check.priceLow': 'Prices start at 0.1 tUSDC',
    'check.files': 'Add at least one picture to sell',
    'check.co': 'Check the co-creator’s name and wallet address',
    'error.too_large': 'Each picture must be 2 MB or less',
    'error.bad_type': 'Only PNG, JPEG or WebP pictures',
    'error.name_missing': 'Give at least one name',
    'error.studio_daily_limit': 'That’s all for today. You can register again tomorrow',
    'error.bad_co_wallet': 'The co-creator wallet address is not valid (not yours, not the platform’s)',
    'error.bad_co_bps': 'Check the co-creator share',
    'error.bad_co_name': 'Give the co-creator a name',
    'error.bad_price': 'Prices go from 0.1 to 20 tUSDC (a buyer can spend 20 a day)',
    'error.title_missing': 'Name the product',
    'error.files_missing': 'Add at least one picture to sell',
    'error.too_many_files': 'Up to 4 pictures',
    'error.too_long': 'That text is too long',
    'error.too_many_products': 'Up to 6 products per character',
    'error.ata_failed': 'The payees’ accounts could not be prepared. Try again',
    'error.studio_site_limit': 'Today’s payee-account setups are used up. Try again tomorrow',
    'error.rpc_unavailable': 'devnet is not answering. Try again in a moment',
  },
  ja: {
    eyebrow: 'クリエイター向け',
    back: 'スタジオへ',
    'step.image': '画像',
    'step.about': '名前・世界観',
    'step.persona': '性格・話し方',
    'step.voice': '声',
    'step.product': '商品・価格',
    'step.split': '配分',
    'step.publish': '公開',
    count: '{n} / {total}',
    prev: '戻る',
    next: '次へ',
    'image.pick': '画像を選ぶ',
    'image.change': '別の画像にする',
    'image.hint': 'PNG・JPEG・WebP、2MBまで',
    'image.motion': '画像1枚に呼吸の動きと字幕が付きます',
    'name.ko': '名前・韓国語',
    'name.en': '名前・英語',
    'name.ja': '名前・日本語',
    'name.hint': '1つ以上',
    world: '世界観',
    'world.ph': 'どこに住み、何をしているキャラクターですか？',
    personality: '性格',
    'personality.ph': '例：好奇心旺盛で少し人見知り、すぐ打ち解ける',
    speech: '話し方',
    'speech.ph': '例：短くやわらかく、日本語はです・ます',
    'voice.notice': '使用権が確保された声だけを使えます。',
    'voice.default': 'Solive標準ボイス',
    'voice.default.sub': 'プラットフォームが使用権を持つ声・韓英日',
    'product.kind': '画像セット',
    'product.title': '商品名',
    'product.desc': '説明',
    'product.price': '価格',
    'product.priceHint': '0.1〜20・{token}',
    'product.files': '販売する画像（4枚まで）',
    'product.add': '画像を追加',
    'product.remove': '{n}枚目を外す',
    'split.example': '{price} tUSDCで売れたとき',
    'split.owner': 'クリエイター（自分）',
    'split.co': '共同制作者',
    'split.co.add': '共同制作者を追加',
    'split.co.remove': '共同制作者を外す',
    'split.co.name': '名前',
    'split.co.wallet': 'ウォレットアドレス（devnet）',
    'split.co.pct': '取り分',
    'split.platform': 'プラットフォーム（固定）',
    'publish.title': 'この内容で登録しますか？',
    'publish.go': '登録してリンクを作る',
    'publish.retry': '商品をもう一度アップロード',
    'publish.character': 'キャラクターを登録中…',
    'publish.product': '商品と受取アカウントを準備中… devnetの確認に数秒かかります',
    'publish.login': '登録にはウォレットでのログインが必要です',
    'done.title': 'リンクができました',
    'done.note': '審査前のため、公開一覧には表示されません',
    'done.copy': 'リンクをコピー',
    'done.copied': 'リンクをコピーしました',
    'done.open': 'ルームを開く',
    'done.studio': 'スタジオで見る',
    'done.another': 'もう1人登録',
    'summary.name': 'キャラクター',
    'summary.product': '商品',
    'summary.split': '配分',
    'check.image': '画像を選んでください',
    'check.name': '名前を1つ以上入力してください',
    'check.world': '世界観を入力してください',
    'check.persona': '性格と話し方を入力してください',
    'check.title': '商品名を入力してください',
    'check.price': '価格は0.1〜20 tUSDCです（購入上限が1日20のため）',
    'check.priceLow': '価格は0.1 tUSDCから設定できます',
    'check.files': '販売する画像を1枚以上入れてください',
    'check.co': '共同制作者の名前とウォレットアドレスを確認してください',
    'error.too_large': '画像は1枚2MBまでです',
    'error.bad_type': 'PNG・JPEG・WebPの画像だけアップロードできます',
    'error.name_missing': '名前を1つ以上入力してください',
    'error.studio_daily_limit': '今日はここまでです。明日また登録できます',
    'error.bad_co_wallet': '共同制作者のウォレットアドレスが正しくありません（自分・プラットフォームのものは不可）',
    'error.bad_co_bps': '共同制作者の取り分を確認してください',
    'error.bad_co_name': '共同制作者の名前を入力してください',
    'error.bad_price': '価格は0.1〜20 tUSDCです（購入上限が1日20のため）',
    'error.title_missing': '商品名を入力してください',
    'error.files_missing': '販売する画像を1枚以上入れてください',
    'error.too_many_files': '画像は4枚までです',
    'error.too_long': '文章が長すぎます',
    'error.too_many_products': '商品は1キャラクター6個までです',
    'error.ata_failed': '受取アカウントを準備できませんでした。もう一度お試しください',
    'error.studio_site_limit': '本日準備できる受取アカウントの上限に達しました。明日もう一度お試しください',
    'error.rpc_unavailable': 'devnetが応答しません。少し待ってからもう一度お試しください',
  },
};

// ── draft (module state: survives a language switch) ──

function freshDraft() {
  return {
    step: 0,
    reached: 0,
    image: null, // File
    names: { ko: '', en: '', ja: '' },
    world: '',
    personality: '',
    speech: '',
    voice: 'default',
    title: '',
    desc: '',
    price: '5',
    files: [], // File[]
    co: { on: false, name: '', wallet: '', pct: 25 },
    character: null, // {id, slug, url} once registered
    done: null, // {slug, url, link}
    busy: null, // Promise while publishing
    phase: '', // 'character' | 'product'
    leftAt: 0,
  };
}
let draft = freshDraft();

/** png / jpeg / webp by type or name, ≤ 2 MB → null, else the error code the server would answer. */
export function checkImage(file) {
  if (!file) return 'files_missing';
  const byType = TYPES[String(file.type || '').toLowerCase()];
  const byExt = EXTS[String(file.name || '').split('.').pop().toLowerCase()];
  const declared = String(file.type || '').toLowerCase();
  const typed = declared && declared !== 'application/octet-stream';
  if (!byExt || (typed && (!byType || byType !== byExt))) return 'bad_type';
  if (file.size > MAX_BYTES) return 'too_large';
  return null;
}

/** "5" / "0.1" → units in 0.1 … 20 tUSDC, else null. */
export function priceOf(text) {
  try {
    const u = toUnits(String(text ?? '').trim());
    return u >= PRICE_MIN_UNITS && u <= PRICE_MAX_UNITS ? u : null;
  } catch {
    return null;
  }
}

/**
 * Why a price is refused → a page key, or null when it is fine. Under 0.1 says the floor ('check.priceLow'); over 20
 * or not an amount says the range with its reason, a buyer's daily limit ('check.price') — that reason is the top's only.
 */
export function priceProblem(text) {
  if (priceOf(text) != null) return null;
  try {
    return toUnits(String(text ?? '').trim()) < PRICE_MIN_UNITS ? 'check.priceLow' : 'check.price';
  } catch {
    return 'check.price';
  }
}

async function upload(path, fd) {
  let res;
  try {
    res = await fetch(path, {
      method: 'POST', body: fd, credentials: 'same-origin', headers: { accept: 'application/json' },
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(90_000) : undefined,
    });
  } catch (e) {
    throw new ApiError(e?.name === 'TimeoutError' ? 'timeout' : 'network', e?.message || 'network error');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    if (res.ok) throw new ApiError('bad_response', `HTTP ${res.status}: not JSON`, { status: res.status });
  }
  if (!res.ok) throw new ApiError(data?.code || `http_${res.status}`, data?.error || `HTTP ${res.status}`, { status: res.status, data });
  return data;
}

export function mount(el, ctx) {
  const { ui, t, wallet } = ctx;
  const tt = ui.makeT(STR);
  const h = ui.el;
  const lang = ctx.lang;
  let alive = true;
  const urls = new Map(); // File → object URL (revoked on unmount)

  if (draft.done && !draft.busy && Date.now() - draft.leftAt > SWITCH_MS) draft = freshDraft();
  const d = draft;

  const urlOf = (file) => {
    if (!file) return '';
    if (!urls.has(file)) urls.set(file, URL.createObjectURL(file));
    return urls.get(file);
  };
  const dropUrl = (file) => {
    if (urls.has(file)) {
      URL.revokeObjectURL(urls.get(file));
      urls.delete(file);
    }
  };

  // ── skeleton ──
  const rail = h('ol', { class: 'wiz-steps', attrs: { 'aria-label': t('page.wizard') } });
  const stepTitle = h('h2', { class: 'wiz-panel__title title', attrs: { tabindex: '-1' } });
  const stepCount = h('span', { class: 'wiz-panel__count amount' });
  const stepBody = h('div', { class: 'wiz-panel__body' });
  const problem = h('p', { class: 'wiz-panel__problem', attrs: { role: 'alert' }, hidden: true });
  const prevBtn = h('button', { class: 'btn btn--ghost', type: 'button', text: tt('prev'), onclick: () => go(d.step - 1) });
  const nextBtn = h('button', { class: 'btn btn--primary wiz-next', type: 'button', text: tt('next'), onclick: () => next() });
  const nav = h('div', { class: 'wiz-panel__nav' }, prevBtn, nextBtn);
  const panel = h('section', { class: 'wiz-panel glass' },
    h('header', { class: 'wiz-panel__head' }, stepCount, stepTitle), stepBody, problem, nav);
  const preview = h('aside', { class: 'wiz-preview', attrs: { 'aria-hidden': 'true' } });
  const root = h('section', { class: 'wiz' },
    h('header', { class: 'wiz-top' },
      h('div', {},
        h('p', { class: 'wiz-top__eyebrow', text: tt('eyebrow') }),
        h('h1', { class: 'wiz-top__title title', text: t('page.wizard') })),
      h('a', { class: 'btn btn--ghost btn--sm', href: '#/studio', text: tt('back') })),
    h('div', { class: 'wiz-body' }, rail, panel, preview));
  el.append(root);

  // ── checks ──
  function stepProblem(i) {
    const key = STEPS[i];
    if (key === 'image') return !d.image ? 'check.image' : checkImage(d.image) ? `error.${checkImage(d.image)}` : null;
    if (key === 'about') {
      if (!d.names.ko.trim() && !d.names.en.trim() && !d.names.ja.trim()) return 'check.name';
      return d.world.trim() ? null : 'check.world';
    }
    if (key === 'persona') return d.personality.trim() && d.speech.trim() ? null : 'check.persona';
    if (key === 'product') {
      if (!d.title.trim()) return 'check.title';
      const priceWhy = priceProblem(d.price);
      if (priceWhy) return priceWhy;
      if (!d.files.length) return 'check.files';
      const bad = d.files.map(checkImage).find(Boolean);
      return bad ? `error.${bad}` : null;
    }
    if (key === 'split' && d.co.on) {
      const pct = Number(d.co.pct);
      if (!d.co.name.trim() || !ADDRESS.test(d.co.wallet.trim()) || !Number.isInteger(pct) || pct < 1 || pct > 90) return 'check.co';
    }
    return null;
  }

  function refreshNav() {
    const p = stepProblem(d.step);
    const last = d.step === STEPS.length - 1;
    nav.hidden = last;
    prevBtn.disabled = d.step === 0;
    nextBtn.disabled = !!p;
    nextBtn.title = p ? tt(p) : '';
    renderRail();
    renderPreview();
  }

  function next() {
    const p = stepProblem(d.step);
    if (p) {
      showProblem(tt(p));
      return;
    }
    go(d.step + 1);
  }

  function go(i) {
    if (i < 0 || i >= STEPS.length || d.busy) return;
    for (let j = 0; j < i; j += 1) if (stepProblem(j)) { i = j; break; }
    d.step = i;
    d.reached = Math.max(d.reached, i);
    render();
    stepTitle.focus({ preventScroll: true });
    if (root.getBoundingClientRect().top < 0) root.scrollIntoView({ block: 'start' });
  }

  function showProblem(text) {
    problem.textContent = text || '';
    problem.hidden = !text;
  }

  // ── rail and preview ──
  function renderRail() {
    rail.replaceChildren(...STEPS.map((key, i) => {
      const state = i === d.step ? 'is-current' : i < d.step || i <= d.reached ? 'is-done' : '';
      const canGo = !d.done && !d.busy && i !== d.step && i <= d.reached;
      return h('li', { class: `wiz-steps__item ${state}`, attrs: { 'aria-current': i === d.step ? 'step' : null } },
        h('button', {
          class: 'wiz-steps__btn', type: 'button', disabled: !canGo, onclick: () => go(i),
        }, h('span', { class: 'wiz-steps__n amount', text: String(i + 1) }), h('span', { class: 'wiz-steps__label', text: tt(`step.${key}`) })));
    }));
  }

  function displayName() {
    return d.names[lang]?.trim() || d.names.en.trim() || d.names.ko.trim() || d.names.ja.trim();
  }

  function renderPreview() {
    const name = displayName();
    preview.replaceChildren(h('div', { class: 'wiz-card glass' },
      h('div', { class: 'wiz-card__stage' },
        d.image && !checkImage(d.image)
          ? h('img', { class: 'wiz-card__img', src: urlOf(d.image), alt: '' })
          : h('span', { class: 'wiz-card__placeholder' }),
        h('span', { class: 'wiz-card__tag', text: t('tag.stage') })),
      h('div', { class: 'wiz-card__text' },
        h('p', { class: 'wiz-card__name title', text: name || '—' }),
        d.world.trim() ? h('p', { class: 'wiz-card__world', text: d.world.trim() }) : null,
        d.title.trim() && priceOf(d.price) != null
          ? h('p', { class: 'wiz-card__product' }, h('span', { text: d.title.trim() }), h('span', { class: 'amount', text: ui.fmt(priceOf(d.price)) }))
          : null)));
  }

  // ── fields ──
  function field(label, input, { hint, counter } = {}) {
    const count = counter ? h('span', { class: 'field__count amount' }) : null;
    const update = () => { if (count) count.textContent = `${input.value.length}/${counter}`; };
    input.addEventListener('input', update);
    update();
    return h('label', { class: 'field' },
      h('span', { class: 'field__top' }, h('span', { class: 'field__label', text: label }), count),
      input,
      hint ? h('span', { class: 'field__hint', text: hint }) : null);
  }

  function textInput(value, onInput, { max, area = false, placeholder, lang: inputLang, mono = false } = {}) {
    const input = h(area ? 'textarea' : 'input', {
      class: `field__input${area ? ' field__input--area' : ''}${mono ? ' field__input--mono' : ''}`,
      value,
      maxLength: max,
      placeholder: placeholder || '',
      lang: inputLang,
      attrs: { autocomplete: 'off', spellcheck: mono ? 'false' : null, rows: area ? 4 : null },
    });
    if (!area) input.type = 'text';
    input.addEventListener('input', () => {
      onInput(input.value);
      showProblem('');
      refreshNav();
    });
    return input;
  }

  function filePicker({ multiple, onFiles, label }) {
    const input = h('input', { class: 'visually-hidden', type: 'file', accept: 'image/png,image/jpeg,image/webp', multiple });
    input.addEventListener('change', () => {
      onFiles([...input.files]);
      input.value = '';
    });
    return { input, label };
  }

  function stepImage() {
    const { input } = filePicker({ multiple: false, onFiles: (files) => setImage(files[0]) });
    const drop = h('label', { class: `drop${d.image ? ' has-image' : ''}` },
      input,
      d.image && !checkImage(d.image)
        ? h('img', { class: 'drop__img', src: urlOf(d.image), alt: '' })
        : h('span', { class: 'drop__plus', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'drop__text' },
        h('span', { class: 'drop__pick', text: tt(d.image ? 'image.change' : 'image.pick') }),
        h('span', { class: 'drop__hint', text: tt('image.hint') })));
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('is-over');
      const f = e.dataTransfer?.files?.[0];
      if (f) setImage(f);
    });
    return [drop, h('p', { class: 'wiz-note', text: tt('image.motion') })];
  }

  function setImage(file) {
    if (!file) return;
    const bad = checkImage(file);
    if (bad) {
      showProblem(tt(`error.${bad}`));
      return;
    }
    if (d.image) dropUrl(d.image);
    d.image = file;
    showProblem('');
    render();
  }

  function stepAbout() {
    const order = [lang, ...['ko', 'en', 'ja'].filter((l) => l !== lang)];
    return [
      h('div', { class: 'field-row' }, order.map((l) => field(tt(`name.${l}`), textInput(d.names[l], (v) => { d.names[l] = v; }, { max: 40, lang: l })))),
      h('p', { class: 'field__hint field__hint--row', text: tt('name.hint') }),
      field(tt('world'), textInput(d.world, (v) => { d.world = v; }, { max: 1200, area: true, placeholder: tt('world.ph') }), { counter: 1200 }),
    ];
  }

  function stepPersona() {
    return [
      field(tt('personality'), textInput(d.personality, (v) => { d.personality = v; }, { max: 800, area: true, placeholder: tt('personality.ph') }), { counter: 800 }),
      field(tt('speech'), textInput(d.speech, (v) => { d.speech = v; }, { max: 800, area: true, placeholder: tt('speech.ph') }), { counter: 800 }),
    ];
  }

  function stepVoice() {
    return [
      h('p', { class: 'wiz-notice', text: tt('voice.notice') }),
      h('div', { class: 'voice-list', attrs: { role: 'radiogroup', 'aria-label': tt('step.voice') } },
        h('label', { class: 'voice-option is-checked' },
          h('input', { class: 'voice-option__radio', type: 'radio', name: 'wiz-voice', value: 'default', checked: true }),
          h('span', { class: 'voice-option__wave', attrs: { 'aria-hidden': 'true' } }, [0, 1, 2, 3, 4].map(() => h('i'))),
          h('span', { class: 'voice-option__text' },
            h('span', { class: 'voice-option__name', text: tt('voice.default') }),
            h('span', { class: 'voice-option__sub', text: tt('voice.default.sub') })))),
    ];
  }

  function stepProduct() {
    const price = h('input', {
      class: 'field__input field__input--price amount', type: 'text', value: d.price, maxLength: 9,
      attrs: { inputmode: 'decimal', autocomplete: 'off' },
    });
    price.addEventListener('input', () => {
      d.price = price.value;
      showProblem('');
      refreshNav();
    });
    // leaving the box with a price out of range says why Next stays off (e.g. 50: up to 20, a buyer's daily limit)
    price.addEventListener('change', () => {
      const why = d.price.trim() ? priceProblem(d.price) : null;
      if (why) showProblem(tt(why));
    });
    const { input } = filePicker({ multiple: true, onFiles: addFiles });
    const thumbs = d.files.map((f, i) => h('li', { class: `thumbs__item${checkImage(f) ? ' is-bad' : ''}` },
      h('img', { src: urlOf(f), alt: '' }),
      h('button', {
        class: 'thumbs__remove', type: 'button', attrs: { 'aria-label': tt('product.remove', { n: i + 1 }) }, text: '×',
        onclick: () => {
          dropUrl(f);
          d.files.splice(i, 1);
          render();
        },
      })));
    if (d.files.length < MAX_FILES) {
      thumbs.push(h('li', { class: 'thumbs__item thumbs__item--add' },
        h('label', { class: 'thumbs__add' }, input, h('span', { class: 'drop__plus', attrs: { 'aria-hidden': 'true' } }), h('span', { text: tt('product.add') }))));
    }
    return [
      h('p', { class: 'wiz-product-tags' }, h('span', { class: 'tag', text: tt('product.kind') }), h('span', { class: 'tag tag--gold', text: t('tag.digital') })),
      field(tt('product.title'), textInput(d.title, (v) => { d.title = v; }, { max: 60 })),
      field(tt('product.desc'), textInput(d.desc, (v) => { d.desc = v; }, { max: 300, area: true }), { counter: 300 }),
      h('label', { class: 'field field--price' },
        h('span', { class: 'field__top' }, h('span', { class: 'field__label', text: tt('product.price') })),
        h('span', { class: 'price-box' }, price, h('span', { class: 'price-box__unit', text: t('token.short') })),
        h('span', { class: 'field__hint', text: tt('product.priceHint', { token: t('token.name') }) })),
      h('div', { class: 'field' },
        h('span', { class: 'field__top' }, h('span', { class: 'field__label', text: tt('product.files') }), h('span', { class: 'field__count amount', text: `${d.files.length}/${MAX_FILES}` })),
        h('ul', { class: 'thumbs' }, thumbs),
        h('span', { class: 'field__hint', text: tt('image.hint') })),
    ];
  }

  function addFiles(files) {
    for (const f of files) {
      if (d.files.length >= MAX_FILES) {
        showProblem(tt('error.too_many_files'));
        break;
      }
      const bad = checkImage(f);
      if (bad) {
        showProblem(tt(`error.${bad}`));
        continue;
      }
      d.files.push(f);
    }
    const keep = problem.hidden ? '' : problem.textContent;
    render();
    showProblem(keep);
  }

  /** Split rows for the current draft: [{role, bps, label}]. */
  function splitRows() {
    const coBps = d.co.on ? Math.max(0, Math.min(90, Math.round(Number(d.co.pct) || 0))) * 100 : 0;
    return [
      { role: 'owner', bps: 9500 - coBps, label: tt('split.owner') },
      ...(coBps ? [{ role: 'co', bps: coBps, label: d.co.name.trim() || tt('split.co') }] : []),
      { role: 'platform', bps: 500, label: tt('split.platform') },
    ];
  }

  function splitView() {
    const rows = splitRows();
    const units = priceOf(d.price) ?? 0;
    const parts = units ? splitUnits(units, rows.map((r) => ({ key: r.role, bps: r.bps }))) : null;
    return h('div', { class: 'split-view' },
      h('span', { class: 'stack stack--big', attrs: { 'aria-hidden': 'true' } }, rows.map((r) => h('i', { class: `role--${r.role}`, style: `--w:${r.bps / 100}%` }))),
      units ? h('p', { class: 'split-view__example', text: tt('split.example', { price: ui.fmtAmount(units) }) }) : null,
      h('ul', { class: 'split-view__rows' }, rows.map((r, i) => h('li', { class: `split-view__row role--${r.role}` },
        h('i', { attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'split-view__label', text: r.label }),
        h('span', { class: 'split-view__pct amount', text: `${r.bps / 100}%` }),
        parts ? h('span', { class: 'split-view__amount amount', text: ui.fmt(parts[i].units) }) : null))));
  }

  function stepSplit() {
    const live = h('div', { class: 'split-live' }, splitView());
    const redrawSplit = () => live.replaceChildren(splitView());
    const coBox = d.co.on
      ? h('div', { class: 'co-box' },
        h('div', { class: 'field-row' },
          field(tt('split.co.name'), textInput(d.co.name, (v) => { d.co.name = v; redrawSplit(); }, { max: 40 })),
          (() => {
            const pct = h('input', { class: 'co-box__range', type: 'range', min: '1', max: '90', step: '1', value: String(d.co.pct) });
            const out = h('output', { class: 'co-box__pct amount', text: `${d.co.pct}%` });
            pct.addEventListener('input', () => {
              d.co.pct = Number(pct.value);
              out.textContent = `${d.co.pct}%`;
              redrawSplit();
              refreshNav();
            });
            return h('label', { class: 'field' }, h('span', { class: 'field__top' }, h('span', { class: 'field__label', text: tt('split.co.pct') }), out), pct);
          })()),
        field(tt('split.co.wallet'), textInput(d.co.wallet, (v) => { d.co.wallet = v.trim(); }, { max: 44, mono: true })),
        h('button', { class: 'btn btn--ghost btn--sm co-box__remove', type: 'button', text: tt('split.co.remove'), onclick: () => { d.co.on = false; render(); } }))
      : h('button', { class: 'btn btn--ghost co-add', type: 'button', text: `+ ${tt('split.co.add')}`, onclick: () => { d.co.on = true; render(); } });
    return [live, coBox];
  }

  function summary() {
    const rows = splitRows();
    return h('dl', { class: 'wiz-summary' },
      h('div', {}, h('dt', { text: tt('summary.name') }), h('dd', { text: displayName() })),
      h('div', {}, h('dt', { text: tt('summary.product') }), h('dd', {},
        h('span', { text: d.title.trim() }), ' · ', h('span', { class: 'amount', text: ui.fmt(priceOf(d.price) ?? 0) }))),
      h('div', {}, h('dt', { text: tt('summary.split') }), h('dd', { text: rows.map((r) => `${r.label} ${r.bps / 100}%`).join(' · ') })));
  }

  function stepPublish() {
    if (d.done) {
      const linkInput = h('input', { class: 'field__input field__input--mono done__link', type: 'text', value: d.done.link, readOnly: true });
      linkInput.addEventListener('focus', () => linkInput.select());
      return [h('div', { class: 'done' },
        h('span', { class: 'done__star', attrs: { 'aria-hidden': 'true' } }),
        h('div', { class: 'done__row' }, linkInput,
          h('button', { class: 'btn btn--primary done__copy', type: 'button', text: tt('done.copy'), onclick: () => copyLink() })),
        h('p', { class: 'done__note', text: tt('done.note') }),
        h('div', { class: 'done__actions' },
          h('a', { class: 'btn btn--ghost', href: d.done.url, text: tt('done.open') }),
          h('a', { class: 'btn btn--ghost', href: '#/studio?tab=mine', text: tt('done.studio') }),
          h('button', { class: 'btn btn--ghost', type: 'button', text: tt('done.another'), onclick: () => { draft = freshDraft(); ctx.navigate('/studio/new'); } })))];
    }
    const status = h('p', { class: 'publish__status', attrs: { role: 'status' }, text: d.busy ? tt(d.phase === 'product' ? 'publish.product' : 'publish.character') : '' });
    const go = h('button', {
      class: 'btn btn--primary publish__go', type: 'button', disabled: !!d.busy,
      text: tt(d.character ? 'publish.retry' : 'publish.go'),
      onclick: () => publish(),
    });
    return [
      summary(),
      h('div', { class: 'publish' }, go, status),
      wallet.state().session ? null : h('p', { class: 'wiz-note', text: tt('publish.login') }),
    ];
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(d.done.link);
      ui.toast(tt('done.copied'), { kind: 'success' });
    } catch {
      ui.toast(d.done.link);
    }
  }

  // ── publish ──
  async function publish() {
    if (d.busy) return;
    for (let i = 0; i < STEPS.length - 1; i += 1) {
      if (stepProblem(i)) {
        go(i);
        showProblem(tt(stepProblem(i)));
        return;
      }
    }
    let s;
    try {
      s = await wallet.ensureSession();
    } catch (e) {
      if (alive) ui.toast(ui.errorText(e, tt), { kind: e?.code === 'rejected' ? 'info' : 'error' });
      return;
    }
    if (!s?.session || !alive) return;
    showProblem('');
    const run = (async () => {
      if (!d.character) {
        d.phase = 'character';
        if (alive) render();
        const fd = new FormData();
        fd.append('image', d.image, d.image.name);
        for (const l of ['ko', 'en', 'ja']) if (d.names[l].trim()) fd.append(`name_${l}`, d.names[l].trim());
        fd.append('world', d.world.trim());
        fd.append('personality', d.personality.trim());
        fd.append('speech_style', d.speech.trim());
        fd.append('voice_key', d.voice);
        d.character = await upload('/api/studio/characters', fd);
      }
      d.phase = 'product';
      if (alive) render();
      const fd = new FormData();
      fd.append('kind', 'image_set');
      fd.append('lang', lang);
      fd.append('title', d.title.trim());
      if (d.desc.trim()) fd.append('desc', d.desc.trim());
      fd.append('price', String(d.price).trim());
      for (const f of d.files) fd.append('files[]', f, f.name);
      const coRow = splitRows().find((r) => r.role === 'co');
      if (coRow) fd.append('coCreator', JSON.stringify({ name: d.co.name.trim(), wallet: d.co.wallet.trim(), bps: coRow.bps }));
      await upload(`/api/studio/characters/${encodeURIComponent(d.character.id)}/products`, fd);
      const url = d.character.url;
      d.done = { slug: d.character.slug, url, link: `${location.origin}${location.pathname}${url}` };
    })();
    d.busy = run;
    try {
      await run;
    } catch (e) {
      if (alive) {
        showProblem(ui.errorText(e, tt));
        ui.toast(ui.errorText(e, tt), { kind: 'error' });
      }
    } finally {
      d.busy = null;
      d.phase = '';
      if (alive) {
        const keep = problem.hidden ? '' : problem.textContent;
        render();
        showProblem(keep);
      }
    }
  }

  // ── render ──
  const BODY = { image: stepImage, about: stepAbout, persona: stepPersona, voice: stepVoice, product: stepProduct, split: stepSplit, publish: stepPublish };
  function render() {
    const key = STEPS[d.step];
    root.dataset.step = key;
    root.classList.toggle('is-done', !!d.done);
    stepCount.textContent = tt('count', { n: d.step + 1, total: STEPS.length });
    stepTitle.textContent = d.done ? tt('done.title') : tt(`step.${key}`);
    stepBody.replaceChildren(...[BODY[key]()].flat().filter(Boolean));
    showProblem('');
    refreshNav();
  }

  render();
  // a publish still running from before a language switch: show its end here
  if (d.busy) d.busy.then(() => alive && render(), () => alive && render());
  const offWallet = wallet.onChange(() => { if (alive && STEPS[d.step] === 'publish' && !d.busy) render(); });

  return function unmount() {
    alive = false;
    draft.leftAt = Date.now();
    offWallet();
    for (const u of urls.values()) URL.revokeObjectURL(u);
    urls.clear();
  };
}
