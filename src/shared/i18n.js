// UI strings in Korean, English and Japanese. The three tables carry the same keys (test/i18n.test.mjs).
// Default language = the first supported browser language, otherwise English.
// Page modules may keep their own small tables and use ui.makeT(table) (see src/web/ui.js); shared words live here.
// Fixed wording (do not rephrase): tag.stage · tag.limit · tag.digital · token.name · net.badge.

export const LANGS = ['ko', 'en', 'ja'];

/** Header switcher labels, in header order (EN / JP / KR). */
export const LANG_SWITCH = [
  { lang: 'en', label: 'EN' },
  { lang: 'ja', label: 'JP' },
  { lang: 'ko', label: 'KR' },
];

const ko = {
  'brand.name': 'Solive',
  'brand.slogan': 'Bring Characters to Life.',
  'character.name': '솔루미',

  'nav.menu': '주 메뉴',
  'nav.home': 'Solive 처음으로',
  'nav.explore': 'Explore',
  'nav.collection': 'My Collection',
  'nav.studio': 'Creator Studio',
  'nav.collection.short': 'Collection',
  'nav.studio.short': 'Studio',
  'lang.label': '언어',

  'net.badge': 'DEVNET · DEMO',
  'net.hint': 'Solana devnet 시험 환경이에요. 실제 돈은 쓰지 않아요.',
  'token.name': 'test USDC · devnet',
  'token.short': 'tUSDC',

  'tag.stage': '2D 원화 애니메이션 · Live2D 아님',
  'tag.limit': '서버·화면 한도 (온체인 강제 아님)',
  'tag.digital': 'Digital · 다운로드 콘텐츠',
  'tag.sample': '샘플',

  'role.original': '원작자',
  'role.voice': '음성·콘텐츠 제작자',
  'role.platform': '플랫폼',
  'role.owner': '창작자',
  'role.co': '공동 제작자',

  'common.cancel': '취소',
  'common.confirm': '확인',
  'common.close': '닫기',
  'common.retry': '다시 하기',
  'common.copy': '복사',
  'common.copied': '복사했어요',
  'common.loading': '불러오는 중…',
  'common.explorer': 'Explorer에서 보기',

  'page.soon': '준비 중이에요',
  'page.notFound': '없는 페이지예요',
  'page.goHome': '처음으로',
  'page.landing': 'Solive',
  'page.explore': 'Explore',
  'page.room': '캐릭터 룸',
  'page.collection': 'My Collection',
  'page.studio': 'Creator Studio',
  'page.wizard': '새 캐릭터 등록',

  'wallet.connect': '지갑 연결',
  'wallet.connectShort': '연결',
  'wallet.choose': '지갑 고르기',
  'wallet.account': '내 지갑',
  'wallet.standard.desc': 'devnet으로 연결해요',
  'wallet.demo.name': '데모 지갑',
  'wallet.demo.desc': 'devnet 전용 · 이 브라우저에만 저장',
  'wallet.none': '설치된 Solana 지갑이 없어요. 데모 지갑으로 바로 해 볼 수 있어요.',
  'wallet.connecting': '연결하는 중…',
  'wallet.connected': '{name} 연결됨',
  'wallet.loggedIn': '로그인됨',
  'wallet.loginNeeded': '로그인 서명이 아직 없어요',
  'wallet.login': '서명으로 로그인',
  'wallet.loginDone': '로그인했어요',
  'wallet.disconnect': '연결 끊기',
  'wallet.forget': '데모 지갑 지우기',
  'wallet.forget.warn': '이 브라우저의 데모 지갑 키를 지워요. 그 지갑의 test USDC와 산 상품은 되찾을 수 없어요.',
  'wallet.forget.done': '데모 지갑을 지웠어요',

  'sign.title': '서명 확인',
  'sign.product': '상품',
  'sign.total': '금액',
  'sign.to': '받는 사람',
  'sign.network': '네트워크',
  'sign.message': '로그인 메시지',
  'sign.approve': '서명',
  'sign.demoNote': '데모 지갑 · devnet 전용 키로 서명해요',

  'error.network': '연결이 끊겼어요. 잠시 뒤 다시 해 주세요.',
  'error.bad_response': '서버 응답이 이상해요. 잠시 뒤 다시 해 주세요.',
  'error.unknown': '문제가 생겼어요. 다시 해 주세요.',
  'error.rejected': '서명을 취소했어요',
  'error.tx_mismatch': '거래 내용이 확인 화면과 달라서 서명하지 않았어요',
  'error.missing_context': '결제 정보가 없어서 서명하지 않았어요',
  'error.timeout': '서버 응답이 늦어요. 잠시 뒤 다시 해 주세요.',
  'error.not_connected': '지갑을 먼저 연결해 주세요',
  'error.wallet_unavailable': '이 지갑을 쓸 수 없어요',
  'error.wallet_timeout': '지갑에서 답이 오지 않았어요. 지갑 창을 확인하고 다시 해 주세요.',
  'error.wallet_error': '지갑에서 오류가 났어요. 지갑을 확인하고 다시 해 주세요.',
  'error.unauthorized': '로그인이 필요해요',
  'error.login_required': '로그인이 필요해요. 지갑 서명으로 로그인해 주세요.',
  'error.no_product': '없는 상품이에요',
  'error.owned': '이미 가진 상품이에요',
  'error.name_invalid': '이 이름으로는 만들 수 없어요. 글자만, 12자까지 적어 주세요.',
  'error.personal_required': '이 상품은 부를 이름과 메시지를 먼저 골라야 해요',
  'error.personal_invalid': '메시지나 언어를 다시 골라 주세요',
  'error.personal_not_allowed': '이 상품에는 이름을 넣을 수 없어요',
  'error.not_ready': '아직 만드는 중이에요. 몇 초 뒤 다시 해 주세요.',
  'error.name_voice_daily_limit': '오늘 준비한 맞춤 보이스가 다 나갔어요. 내일 다시 와 주세요.',
  'error.insufficient': 'test USDC가 모자라요. 받기 버튼으로 먼저 받아 주세요.',
  'error.over_limit': '오늘 구매 한도를 넘어요',
  'error.open_order': '진행 중인 주문이 있어요',
  'error.platform_wallet': '운영 지갑으로는 살 수 없어요. 다른 지갑을 연결해 주세요.',
  'error.expired': '결제 시간이 지났어요. 다시 결제해 주세요.',
  'error.platform_low_sol': 'Solive 쪽 문제(운영 지갑 SOL 부족)로 결제를 보내지 못했어요. test USDC는 나가지 않았어요. 잠시 뒤 다시 해 주세요.',
  'error.buyer_signature_invalid': '로그인한 지갑의 서명이 아니어서 보내지 않았어요. 지갑에서 같은 계정을 골라 다시 결제해 주세요.',
  'error.tx_error': '거래가 체인에서 처리되지 않았어요. test USDC는 나가지 않았어요. 다시 결제해 주세요.',
  'error.failed': '결제를 확인하지 못했어요. 이미 체인에 올라갔을 수 있으니 다시 결제하지 말아 주세요.',
};

const en = {
  'brand.name': 'Solive',
  'brand.slogan': 'Bring Characters to Life.',
  'character.name': 'Solumi',

  'nav.menu': 'Main menu',
  'nav.home': 'Solive home',
  'nav.explore': 'Explore',
  'nav.collection': 'My Collection',
  'nav.studio': 'Creator Studio',
  'nav.collection.short': 'Collection',
  'nav.studio.short': 'Studio',
  'lang.label': 'Language',

  'net.badge': 'DEVNET · DEMO',
  'net.hint': 'Solana devnet test network. No real money is used.',
  'token.name': 'test USDC · devnet',
  'token.short': 'tUSDC',

  'tag.stage': '2D illustrated animation · not Live2D',
  'tag.limit': 'Server & app limit (not enforced on-chain)',
  'tag.digital': 'Digital · downloadable content',
  'tag.sample': 'Sample',

  'role.original': 'Original creator',
  'role.voice': 'Voice & content creator',
  'role.platform': 'Platform',
  'role.owner': 'Creator',
  'role.co': 'Co-creator',

  'common.cancel': 'Cancel',
  'common.confirm': 'OK',
  'common.close': 'Close',
  'common.retry': 'Try again',
  'common.copy': 'Copy',
  'common.copied': 'Copied',
  'common.loading': 'Loading…',
  'common.explorer': 'View on Explorer',

  'page.soon': 'Coming soon',
  'page.notFound': 'This page does not exist',
  'page.goHome': 'Back to start',
  'page.landing': 'Solive',
  'page.explore': 'Explore',
  'page.room': 'Character room',
  'page.collection': 'My Collection',
  'page.studio': 'Creator Studio',
  'page.wizard': 'New character',

  'wallet.connect': 'Connect wallet',
  'wallet.connectShort': 'Connect',
  'wallet.choose': 'Choose a wallet',
  'wallet.account': 'My wallet',
  'wallet.standard.desc': 'Connects on devnet',
  'wallet.demo.name': 'Demo wallet',
  'wallet.demo.desc': 'devnet only · stored in this browser',
  'wallet.none': 'No Solana wallet installed. You can try everything with the demo wallet.',
  'wallet.connecting': 'Connecting…',
  'wallet.connected': '{name} connected',
  'wallet.loggedIn': 'Signed in',
  'wallet.loginNeeded': 'Not signed in yet',
  'wallet.login': 'Sign in with wallet',
  'wallet.loginDone': 'Signed in',
  'wallet.disconnect': 'Disconnect',
  'wallet.forget': 'Delete demo wallet',
  'wallet.forget.warn': 'This deletes the demo wallet key from this browser. Its test USDC and purchases cannot be recovered.',
  'wallet.forget.done': 'Demo wallet deleted',

  'sign.title': 'Confirm signature',
  'sign.product': 'Item',
  'sign.total': 'Amount',
  'sign.to': 'Recipients',
  'sign.network': 'Network',
  'sign.message': 'Sign-in message',
  'sign.approve': 'Sign',
  'sign.demoNote': 'Demo wallet · signs with a devnet-only key',

  'error.network': 'Connection lost. Please try again shortly.',
  'error.bad_response': 'The server sent an odd reply. Please try again shortly.',
  'error.unknown': 'Something went wrong. Please try again.',
  'error.rejected': 'Signature cancelled',
  'error.tx_mismatch': 'Not signed: the transaction differs from what was shown',
  'error.missing_context': 'Not signed: the payment details are missing',
  'error.timeout': 'The server is taking too long. Please try again shortly.',
  'error.not_connected': 'Connect a wallet first',
  'error.wallet_unavailable': 'This wallet is not available',
  'error.wallet_timeout': 'Your wallet didn’t answer. Check its window and try again.',
  'error.wallet_error': 'The wallet ran into an error. Check your wallet and try again.',
  'error.unauthorized': 'Please sign in',
  'error.login_required': 'Please sign in — sign the login message with your wallet.',
  'error.no_product': 'This item does not exist',
  'error.owned': 'You already own this item',
  'error.name_invalid': 'This name can’t be used. Letters only, up to 12 characters.',
  'error.personal_required': 'This item needs a name and a message first',
  'error.personal_invalid': 'Please pick the message and language again',
  'error.personal_not_allowed': 'This item doesn’t take a name',
  'error.not_ready': 'Still being made. Please try again in a few seconds.',
  'error.name_voice_daily_limit': 'Today’s name voices are all gone. Please come back tomorrow.',
  'error.insufficient': 'Not enough test USDC. Get some with the faucet button first.',
  'error.over_limit': 'This goes over today’s purchase limit',
  'error.open_order': 'You have an order in progress',
  'error.platform_wallet': 'The platform wallet can’t buy. Connect another wallet.',
  'error.expired': 'Payment timed out. Please pay again.',
  'error.platform_low_sol': 'Not sent: a problem on Solive’s side (its platform wallet is low on SOL). No test USDC moved. Please try again later.',
  'error.buyer_signature_invalid': 'Not sent: it wasn’t signed by the wallet you signed in with. Pick that account in your wallet and pay again.',
  'error.tx_error': 'The network didn’t carry out the transaction. No test USDC moved. Please pay again.',
  'error.failed': 'The payment could not be confirmed. It may already be on chain, so please don’t pay again.',
};

const ja = {
  'brand.name': 'Solive',
  'brand.slogan': 'Bring Characters to Life.',
  'character.name': 'ソルミ',

  'nav.menu': 'メインメニュー',
  'nav.home': 'Solive トップへ',
  'nav.explore': 'Explore',
  'nav.collection': 'My Collection',
  'nav.studio': 'Creator Studio',
  'nav.collection.short': 'Collection',
  'nav.studio.short': 'Studio',
  'lang.label': '言語',

  'net.badge': 'DEVNET · DEMO',
  'net.hint': 'Solana devnet のテスト環境です。実際のお金は使いません。',
  'token.name': 'test USDC · devnet',
  'token.short': 'tUSDC',

  'tag.stage': '2Dイラストアニメーション · Live2Dではありません',
  'tag.limit': 'サーバー・画面の上限（オンチェーンでの強制ではありません）',
  'tag.digital': 'Digital · ダウンロードコンテンツ',
  'tag.sample': 'サンプル',

  'role.original': '原作者',
  'role.voice': 'ボイス・コンテンツ制作者',
  'role.platform': 'プラットフォーム',
  'role.owner': 'クリエイター',
  'role.co': '共同制作者',

  'common.cancel': 'キャンセル',
  'common.confirm': 'OK',
  'common.close': '閉じる',
  'common.retry': 'もう一度',
  'common.copy': 'コピー',
  'common.copied': 'コピーしました',
  'common.loading': '読み込み中…',
  'common.explorer': 'Explorer で見る',

  'page.soon': '準備中です',
  'page.notFound': 'このページはありません',
  'page.goHome': 'トップへ',
  'page.landing': 'Solive',
  'page.explore': 'Explore',
  'page.room': 'キャラクタールーム',
  'page.collection': 'My Collection',
  'page.studio': 'Creator Studio',
  'page.wizard': '新しいキャラクター登録',

  'wallet.connect': 'ウォレット接続',
  'wallet.connectShort': '接続',
  'wallet.choose': 'ウォレットを選択',
  'wallet.account': 'マイウォレット',
  'wallet.standard.desc': 'devnet で接続します',
  'wallet.demo.name': 'デモウォレット',
  'wallet.demo.desc': 'devnet専用 · このブラウザにのみ保存',
  'wallet.none': 'Solana ウォレットが見つかりません。デモウォレットですぐに試せます。',
  'wallet.connecting': '接続中…',
  'wallet.connected': '{name} に接続しました',
  'wallet.loggedIn': 'ログイン済み',
  'wallet.loginNeeded': 'まだログイン署名がありません',
  'wallet.login': '署名でログイン',
  'wallet.loginDone': 'ログインしました',
  'wallet.disconnect': '接続を解除',
  'wallet.forget': 'デモウォレットを削除',
  'wallet.forget.warn': 'このブラウザのデモウォレットの鍵を削除します。そのウォレットの test USDC と購入品は戻せません。',
  'wallet.forget.done': 'デモウォレットを削除しました',

  'sign.title': '署名の確認',
  'sign.product': '商品',
  'sign.total': '金額',
  'sign.to': '受取人',
  'sign.network': 'ネットワーク',
  'sign.message': 'ログインメッセージ',
  'sign.approve': '署名する',
  'sign.demoNote': 'デモウォレット · devnet専用の鍵で署名します',

  'error.network': '接続が切れました。少し待ってからもう一度お試しください。',
  'error.bad_response': 'サーバーの応答がおかしいです。少し待ってからお試しください。',
  'error.unknown': '問題が起きました。もう一度お試しください。',
  'error.rejected': '署名をキャンセルしました',
  'error.tx_mismatch': '取引内容が確認画面と違うため署名しませんでした',
  'error.missing_context': '支払い情報がないため署名しませんでした',
  'error.timeout': 'サーバーの応答が遅れています。少し待ってからお試しください。',
  'error.not_connected': '先にウォレットを接続してください',
  'error.wallet_unavailable': 'このウォレットは使えません',
  'error.wallet_timeout': 'ウォレットから応答がありませんでした。ウォレットの画面を確認して、もう一度お試しください。',
  'error.wallet_error': 'ウォレットでエラーが起きました。ウォレットを確認して、もう一度お試しください。',
  'error.unauthorized': 'ログインが必要です',
  'error.login_required': 'ログインが必要です。ウォレットの署名でログインしてください。',
  'error.no_product': 'この商品はありません',
  'error.owned': 'すでに持っている商品です',
  'error.name_invalid': 'この名前では作れません。文字だけで12文字までにしてください。',
  'error.personal_required': 'この商品は先に名前とメッセージを選んでください',
  'error.personal_invalid': 'メッセージか言語をもう一度選んでください',
  'error.personal_not_allowed': 'この商品には名前を入れられません',
  'error.not_ready': 'まだ作っています。数秒後にもう一度どうぞ。',
  'error.name_voice_daily_limit': '今日の名前ボイスはすべて出ました。また明日来てくださいね。',
  'error.insufficient': 'test USDC が足りません。先に受け取りボタンで受け取ってください。',
  'error.over_limit': '今日の購入上限を超えます',
  'error.open_order': '進行中の注文があります',
  'error.platform_wallet': '運営ウォレットでは購入できません。別のウォレットを接続してください。',
  'error.expired': '支払いの時間が切れました。もう一度お支払いください。',
  'error.platform_low_sol': 'Solive 側の問題（運営ウォレットの SOL 不足）で支払いを送れませんでした。test USDC は動いていません。しばらくしてからもう一度お試しください。',
  'error.buyer_signature_invalid': 'ログインしたウォレットの署名ではないため、送っていません。ウォレットで同じアカウントを選んで、もう一度お支払いください。',
  'error.tx_error': '取引がチェーンで処理されませんでした。test USDC は動いていません。もう一度お支払いください。',
  'error.failed': '支払いを確認できませんでした。すでにチェーンに記録された可能性があるため、もう一度支払わないでください。',
};

export const STRINGS = { ko, en, ja };

/**
 * Browser language list (navigator.languages) → 'ko' | 'en' | 'ja'. The first supported entry wins; else 'en'.
 * @param {string[]|string|undefined} navigatorLangs
 */
export function pickLang(navigatorLangs) {
  const list = Array.isArray(navigatorLangs) ? navigatorLangs : navigatorLangs ? [navigatorLangs] : [];
  for (const tag of list) {
    const base = String(tag || '').trim().toLowerCase().split(/[-_]/)[0];
    if (LANGS.includes(base)) return base;
  }
  return 'en';
}

/** STRINGS[lang][key] (English, then the key itself, as fallback) with {name} placeholders filled from vars. */
export function translate(lang, key, vars) {
  const table = STRINGS[lang] || STRINGS.en;
  const raw = table[key] ?? STRINGS.en[key] ?? key;
  return fill(raw, vars);
}

/** Replace {name} with vars.name; unknown placeholders stay as they are. */
export function fill(text, vars) {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, name) => (vars[name] === undefined || vars[name] === null ? m : String(vars[name])));
}
