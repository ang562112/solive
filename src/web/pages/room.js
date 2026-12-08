// Character room (#/room/:slug) — the core screen (Task 9). CSS: public/css/room.css.
//
// Left: the character stage (renderer.js; fixed "2D illustrated animation · not Live2D" label), the subtitle bubble,
//       the microphone, sound bars and volume. Right: the conversation — replies stream in, product cards appear
//       where the character names them ([[card:id]]), and the confirm card (checkout.js) opens inside the conversation.
// Phones: the character on top (short), the conversation below.
//
// Entering: the hello pose for a moment, then one fixed greeting in the page language (no model call).
// Talking: text box, or the mic (mic.js → POST /api/stt) → POST /api/chat stream → sentences → POST /api/tts → voice.
// Buying: card → "Review purchase" → confirm card → wallet → POST /api/orders → sign → submit → paid → thanks pose.
//
// Language switch = unmount → mount (R18). unmount stops the renderer, the voice, the preview, the microphone tracks,
// the chat stream, timers and subscriptions. The conversation and any payment in progress live at module level (per
// character) so they survive it; a payment's status polling is paused on unmount and resumed on the next mount.
// ?debug=1 in the hash query exposes window.__roomDebug (used by test/e2e/room.spec.mjs).

import { PERSONAL_PRODUCTS, characterName, normalizeCharacter, productTitle, renderProductCard } from '../room/cards.js';
import { MOODS, historyForServer, lineLang, streamChat, talkLang, visibleText } from '../room/chat.js';
import { createCheckout, renderCheckoutCard } from '../room/checkout.js';
import { createMic, transcribe } from '../room/mic.js';
import { createSentenceSplitter, createSpeaker } from '../room/speech.js';
import { createRenderer, liveRendererCount } from '../avatar/renderer.js';
import { createLoading } from '../room/loading.js';

export const STRINGS = { // exported for the key-parity test (test/room-parse.test.mjs)
  ko: {
    'room.original': '오리지널 캐릭터',
    'room.greeting': '어서 와요, 오늘은 무슨 이야기 할까요?',
    'room.thanks': '고마워요, 보관함에 바로 넣어 뒀어요!',
    'room.thanksPersonal': '고마워요! 이름 불러 주는 목소리는 몇 초 뒤 보관함에서 들을 수 있어요.',
    'room.notFound': '이 캐릭터를 찾지 못했어요',
    'room.loadError': '방을 불러오지 못했어요',
    'room.toExplore': 'Explore로 가기',
    'room.shelf': '{name}의 디지털 굿즈',
    'room.stageLabel': '{name} 무대',
    'input.label': '메시지',
    'input.placeholder': '{name}에게 말 걸기…',
    'input.send': '보내기',
    'mic.start': '말하기',
    'mic.stop': '그만 듣기',
    'mic.listening': '듣고 있어요…',
    'mic.transcribing': '받아쓰는 중…',
    'mic.denied': '마이크를 쓸 수 없어요. 브라우저에서 마이크를 허용하거나 아래에 글로 써 주세요.',
    'mic.missing': '마이크를 찾지 못했어요. 아래에 글로 써 주세요.',
    'mic.failed': '마이크를 켜지 못했어요. 아래에 글로 써 주세요.',
    'mic.noSpeech': '잘 들리지 않았어요. 한 번 더 말해 주세요.',
    'error.stt_too_long': '녹음이 너무 길어요. 조금 짧게 말해 주세요.',
    'sound.on': '소리 켜기',
    'sound.off': '소리 끄기',
    'sound.volume': '음량',
    'voice.down': '지금은 목소리를 낼 수 없어서 자막으로 보여 드려요',
    'chat.limit': '오늘 나눌 수 있는 대화를 다 썼어요. 내일 또 이야기해요.',
    'chat.retry': '다시 보내기',
    'chat.you': '나',
    'card.listen': '미리듣기',
    'card.stop': '멈추기',
    'card.look': '미리보기',
    'card.details': '자세히',
    'card.review': '구매 검토',
    'card.owned': '보유 중',
    'card.inCollection': '보관함에서 보기',
    'checkout.title': '구매 검토',
    'checkout.done': '구매 완료',
    'checkout.total': '합계',
    'checkout.recipients': '받는 사람',
    'checkout.splitLater': '주문을 만들면 받는 사람별 금액이 보여요',
    'checkout.confirm': '지갑에서 확인',
    'checkout.approveNote': '결제는 매번 지갑에서 직접 승인해요',
    'checkout.connecting': '지갑을 확인하는 중…',
    'checkout.ordering': '주문을 만드는 중…',
    'checkout.signing': '지갑에서 서명해 주세요',
    'checkout.checking': '체인에서 확인 중…',
    'checkout.slow': '확인이 늦어지고 있어요. 돈이 두 번 나가지 않도록 다시 결제하지 않고 상태만 확인해요.',
    'checkout.checkAgain': '상태 다시 확인',
    'checkout.faucet': 'test USDC 받기',
    'checkout.faucetGetting': 'test USDC를 받는 중…',
    'checkout.faucetUsed': '오늘은 이미 받았어요 (지갑당 하루 1번)',
    'checkout.faucetUsedHere': '이 네트워크에서 오늘 받을 수 있는 횟수를 다 썼어요. 내일 다시 받아 주세요.',
    'checkout.faucetWait': '받은 test USDC가 아직 잔액에 보이지 않아요. 잠시 뒤 지갑에서 확인을 다시 눌러 주세요.',
    'checkout.faucetFailed': 'test USDC를 받지 못했어요. 잠시 뒤 다시 눌러 주세요.',
    'checkout.faucetSiteCap': '오늘 준비한 test USDC가 모두 나갔어요. 내일 다시 받아 주세요.',
    'checkout.faucetTx': '받기 거래 보기',
    'checkout.toCollection': '보관함에서 보기',
    'checkout.payAgain': '다시 결제',
    'checkout.rejected': '서명을 취소했어요. 준비되면 다시 확인을 눌러 주세요.',
    'checkout.loginNeeded': '지갑 로그인 서명이 있어야 결제할 수 있어요',
    'checkout.cancelled': '구매를 취소했어요',
    'checkout.changed': '거래 내용이 바뀌어 결제하지 않았어요. 다시 결제해 주세요.',
    'checkout.limitLine': '하루 한도 {limit} · 오늘 {spent}',
    'checkout.slowLogin': '로그인이 풀려 확인을 멈췄어요. 상태 다시 확인을 누르면 로그인한 뒤 이어서 확인해요.',
    'checkout.slowOtherWallet': '지금 연결된 지갑의 주문이 아니에요. 결제한 지갑으로 연결하면 보관함에서 볼 수 있어요.',
    'checkout.closed': '확인 카드를 닫았어요. 결제가 확인되면 보관함에 들어가요.',
    'checkout.dismissed': '결제 카드를 닫았어요',
    'checkout.fundedOrdering': '받은 test USDC로 주문을 만드는 중…',
    'checkout.recipient': '받는 사람',
    'card.personalize': '이름 넣고 검토',
    'card.madeToOrder': '이름 맞춤',
    'checkout.personalPaid': '보관함에서 들을 수 있어요(만드는 데 몇 초)',
    'personal.title': '누구 이름을 불러 줄까요?',
    'personal.name': '부를 이름',
    'personal.namePh': '예: 민지',
    'personal.nameHint': '글자만, 띄어쓰기는 가운데 한 번까지 · {max}자 이하',
    'personal.occasion': '메시지',
    'personal.occ.birthday': '생일 축하',
    'personal.occ.cheer': '응원',
    'personal.occ.goodnight': '굿나잇',
    'personal.lang': '언어',
    'personal.fixed': '솔루미가 정해 둔 문장에 이름만 넣어 불러 줘요',
    'personal.summary': '{name}에게 — {occasion} 메시지',
    'personal.err.empty': '부를 이름을 적어 주세요',
    'personal.err.too_long': '이름은 {max}자까지 돼요',
    'personal.err.chars': '한글·영문·가나·한자만 쓸 수 있어요(숫자·기호·이모지 없이)',
    'personal.err.spaces': '띄어쓰기는 가운데 한 번만 돼요',
    'personal.err.blocked': '이 이름으로는 만들 수 없어요',
    'error.order_cancelled': '이 주문은 취소됐어요. 다시 결제하려면 아래 버튼을 눌러 주세요.',
    'error.rpc_unavailable': 'devnet이 응답하지 않아요. 잠시 뒤 다시 해 주세요.',
    'error.too_long': '메시지가 너무 길어요. 500자 안으로 줄여 주세요.',
    'error.too_large': '녹음이 너무 커요. 조금 짧게 말해 주세요.',
    'error.empty_audio': '녹음된 소리가 없어요. 한 번 더 말해 주세요.',
    'error.bad_audio': '이 브라우저의 녹음 형식은 받을 수 없어요. 아래에 글로 써 주세요.',
    'error.stt_failed': '말을 받아쓰지 못했어요. 한 번 더 말하거나 글로 써 주세요.',
    'error.daily_limit': '오늘 쓸 수 있는 횟수를 다 썼어요. 내일 다시 해 주세요.',
    'error.bad_request': '요청을 처리하지 못했어요. 다시 해 주세요.',
    'error.no_character': '이 캐릭터를 찾지 못했어요',
    'error.not_configured': '이 기능은 아직 준비 중이에요.',
  },
  en: {
    'room.original': 'Original character',
    'room.greeting': 'Welcome in — what shall we talk about today?',
    'room.thanks': 'Thank you — it’s waiting in your collection!',
    'room.thanksPersonal': 'Thank you! Your name voice will be in your collection in a few seconds.',
    'room.notFound': 'This character could not be found',
    'room.loadError': 'The room could not be loaded',
    'room.toExplore': 'Back to Explore',
    'room.shelf': '{name}’s digital goods',
    'room.stageLabel': '{name} on stage',
    'input.label': 'Message',
    'input.placeholder': 'Say something to {name}…',
    'input.send': 'Send',
    'mic.start': 'Talk',
    'mic.stop': 'Stop listening',
    'mic.listening': 'Listening…',
    'mic.transcribing': 'Transcribing…',
    'mic.denied': 'The microphone is blocked. Allow it in your browser, or type below.',
    'mic.missing': 'No microphone found. Please type below.',
    'mic.failed': 'The microphone could not start. Please type below.',
    'mic.noSpeech': 'I didn’t catch that — try once more.',
    'error.stt_too_long': 'That recording is too long — try a shorter message.',
    'sound.on': 'Sound on',
    'sound.off': 'Sound off',
    'sound.volume': 'Volume',
    'voice.down': 'My voice is unavailable right now, so here are subtitles',
    'chat.limit': 'We’ve used up today’s conversations. Let’s talk again tomorrow.',
    'chat.retry': 'Send again',
    'chat.you': 'You',
    'card.listen': 'Play preview',
    'card.stop': 'Stop',
    'card.look': 'Preview',
    'card.details': 'Details',
    'card.review': 'Review purchase',
    'card.owned': 'Owned',
    'card.inCollection': 'View in My Collection',
    'checkout.title': 'Review purchase',
    'checkout.done': 'Purchase complete',
    'checkout.total': 'Total',
    'checkout.recipients': 'Goes to',
    'checkout.splitLater': 'Per-recipient amounts appear once the order is made',
    'checkout.confirm': 'Confirm in wallet',
    'checkout.approveNote': 'You approve every payment in your wallet',
    'checkout.connecting': 'Checking your wallet…',
    'checkout.ordering': 'Creating the order…',
    'checkout.signing': 'Please sign in your wallet',
    'checkout.checking': 'Checking on chain…',
    'checkout.slow': 'Confirmation is taking a while. To make sure you never pay twice, this only re-checks the status.',
    'checkout.checkAgain': 'Check status again',
    'checkout.faucet': 'Get test USDC',
    'checkout.faucetGetting': 'Getting test USDC…',
    'checkout.faucetUsed': 'Already received today (once per wallet per day)',
    'checkout.faucetUsedHere': 'This network has used today’s test USDC claims. Please try again tomorrow.',
    'checkout.faucetWait': 'The new test USDC is not in your balance yet. Press confirm again in a moment.',
    'checkout.faucetFailed': 'Could not get test USDC. Please try again in a moment.',
    'checkout.faucetSiteCap': 'Today’s test USDC has all been given out. Please come back tomorrow.',
    'checkout.faucetTx': 'View faucet transaction',
    'checkout.toCollection': 'View in My Collection',
    'checkout.payAgain': 'Pay again',
    'checkout.rejected': 'Signature cancelled. Press confirm again when you’re ready.',
    'checkout.loginNeeded': 'A wallet sign-in signature is needed to pay',
    'checkout.cancelled': 'Purchase cancelled',
    'checkout.changed': 'The transaction changed, so nothing was paid. Please pay again.',
    'checkout.limitLine': 'Daily limit {limit} · today {spent}',
    'checkout.slowLogin': 'Your sign-in ended, so checking stopped. Press check again to sign in and carry on.',
    'checkout.slowOtherWallet': 'This order belongs to another wallet. Connect the wallet you paid with to see it in My Collection.',
    'checkout.closed': 'Closed. If the payment goes through, it will be in My Collection.',
    'checkout.dismissed': 'Payment card closed',
    'checkout.fundedOrdering': 'Got test USDC — creating the order…',
    'checkout.recipient': 'Recipient',
    'card.personalize': 'Add a name',
    'card.madeToOrder': 'Made for you',
    'checkout.personalPaid': 'You can listen in My Collection (it takes a few seconds to make)',
    'personal.title': 'Whose name should she call?',
    'personal.name': 'Name to call',
    'personal.namePh': 'e.g. Alex',
    'personal.nameHint': 'Letters only, one space at most · up to {max} characters',
    'personal.occasion': 'Message',
    'personal.occ.birthday': 'Birthday',
    'personal.occ.cheer': 'Cheer-up',
    'personal.occ.goodnight': 'Goodnight',
    'personal.lang': 'Language',
    'personal.fixed': 'Solumi reads her own message with just the name put in',
    'personal.summary': 'For {name} — {occasion} message',
    'personal.err.empty': 'Please type the name to call',
    'personal.err.too_long': 'Names can be up to {max} characters',
    'personal.err.chars': 'Letters only (Hangul, Latin, kana, kanji) — no numbers, symbols or emoji',
    'personal.err.spaces': 'Only one space, between two words',
    'personal.err.blocked': 'This name can’t be used',
    'error.order_cancelled': 'This order was cancelled. Use the button below to pay again.',
    'error.rpc_unavailable': 'Devnet is not answering. Please try again shortly.',
    'error.too_long': 'That message is too long — keep it under 500 characters.',
    'error.too_large': 'That recording is too large — try a shorter message.',
    'error.empty_audio': 'Nothing was recorded — please try once more.',
    'error.bad_audio': 'This browser records in a format we can’t read. Please type below.',
    'error.stt_failed': 'I couldn’t make out the recording — say it again or type it.',
    'error.daily_limit': 'Today’s allowance is used up. Please come back tomorrow.',
    'error.bad_request': 'That request didn’t go through. Please try again.',
    'error.no_character': 'This character could not be found',
    'error.not_configured': 'This isn’t set up yet.',
  },
  ja: {
    'room.original': 'オリジナルキャラクター',
    'room.greeting': 'いらっしゃい、今日は何をお話ししましょうか？',
    'room.thanks': 'ありがとうございます、コレクションに届いていますよ！',
    'room.thanksPersonal': 'ありがとうございます！名前を呼ぶボイスは数秒でコレクションに届きます。',
    'room.notFound': 'このキャラクターは見つかりませんでした',
    'room.loadError': 'ルームを読み込めませんでした',
    'room.toExplore': 'Explore へ',
    'room.shelf': '{name}のデジタルグッズ',
    'room.stageLabel': '{name}のステージ',
    'input.label': 'メッセージ',
    'input.placeholder': '{name}に話しかける…',
    'input.send': '送信',
    'mic.start': '話す',
    'mic.stop': '聞き取りを止める',
    'mic.listening': '聞いています…',
    'mic.transcribing': '文字起こし中…',
    'mic.denied': 'マイクが使えません。ブラウザで許可するか、下に文字で入力してください。',
    'mic.missing': 'マイクが見つかりません。下に文字で入力してください。',
    'mic.failed': 'マイクを開始できませんでした。下に文字で入力してください。',
    'mic.noSpeech': 'よく聞こえませんでした。もう一度どうぞ。',
    'error.stt_too_long': '録音が長すぎます。もう少し短く話してください。',
    'sound.on': '音声オン',
    'sound.off': '音声オフ',
    'sound.volume': '音量',
    'voice.down': '今は声が出せないので、字幕でお見せしますね',
    'chat.limit': '今日お話しできる回数を使い切りました。また明日お話ししましょう。',
    'chat.retry': 'もう一度送る',
    'chat.you': 'あなた',
    'card.listen': '試聴',
    'card.stop': '停止',
    'card.look': 'プレビュー',
    'card.details': '詳しく',
    'card.review': '購入を確認',
    'card.owned': '購入済み',
    'card.inCollection': 'コレクションで見る',
    'checkout.title': '購入の確認',
    'checkout.done': '購入完了',
    'checkout.total': '合計',
    'checkout.recipients': '受け取る人',
    'checkout.splitLater': '注文を作ると受け取る人ごとの金額が表示されます',
    'checkout.confirm': 'ウォレットで確認',
    'checkout.approveNote': '支払いは毎回ウォレットで承認します',
    'checkout.connecting': 'ウォレットを確認中…',
    'checkout.ordering': '注文を作成中…',
    'checkout.signing': 'ウォレットで署名してください',
    'checkout.checking': 'チェーンで確認中…',
    'checkout.slow': '確認に時間がかかっています。二重払いにならないよう、支払いはやり直さず状態だけを確認します。',
    'checkout.checkAgain': '状態をもう一度確認',
    'checkout.faucet': 'test USDC を受け取る',
    'checkout.faucetGetting': 'test USDC を受け取り中…',
    'checkout.faucetUsed': '今日はもう受け取りました（ウォレットごとに1日1回）',
    'checkout.faucetUsedHere': 'このネットワークでは今日の受け取り回数を使い切りました。また明日どうぞ。',
    'checkout.faucetWait': '受け取った test USDC がまだ残高に見えません。少し待ってからもう一度ウォレットで確認を押してください。',
    'checkout.faucetFailed': 'test USDC を受け取れませんでした。少し待ってからもう一度押してください。',
    'checkout.faucetSiteCap': '今日の test USDC はすべて配り終えました。また明日どうぞ。',
    'checkout.faucetTx': '受け取りの取引を見る',
    'checkout.toCollection': 'コレクションで見る',
    'checkout.payAgain': 'もう一度支払う',
    'checkout.rejected': '署名をキャンセルしました。準備ができたらもう一度確認を押してください。',
    'checkout.loginNeeded': '支払いにはウォレットのログイン署名が必要です',
    'checkout.cancelled': '購入をキャンセルしました',
    'checkout.changed': '取引内容が変わったため支払っていません。もう一度お支払いください。',
    'checkout.limitLine': '1日の上限 {limit} · 今日 {spent}',
    'checkout.slowLogin': 'ログインが切れたため確認を止めました。もう一度確認を押すと、ログインしてから続けます。',
    'checkout.slowOtherWallet': 'この注文は今つながっているウォレットのものではありません。支払ったウォレットにつなぐとコレクションで見られます。',
    'checkout.closed': '確認カードを閉じました。支払いが確認されるとコレクションに入ります。',
    'checkout.dismissed': '支払いカードを閉じました',
    'checkout.fundedOrdering': '受け取った test USDC で注文を作成中…',
    'checkout.recipient': '受け取る人',
    'card.personalize': '名前を入れる',
    'card.madeToOrder': '名前入り',
    'checkout.personalPaid': 'コレクションで聴けます（作るのに数秒かかります）',
    'personal.title': '誰の名前を呼びましょう？',
    'personal.name': '呼ぶ名前',
    'personal.namePh': '例：ゆい',
    'personal.nameHint': '文字だけ、スペースは間に1つまで・{max}文字以内',
    'personal.occasion': 'メッセージ',
    'personal.occ.birthday': 'お誕生日',
    'personal.occ.cheer': '応援',
    'personal.occ.goodnight': 'おやすみ',
    'personal.lang': '言語',
    'personal.fixed': 'ソルミが決まった文に名前だけを入れて呼びます',
    'personal.summary': '{name}さんへ — {occasion}メッセージ',
    'personal.err.empty': '呼ぶ名前を入力してください',
    'personal.err.too_long': '名前は{max}文字までです',
    'personal.err.chars': '使えるのはハングル・ローマ字・かな・漢字だけです（数字・記号・絵文字は不可）',
    'personal.err.spaces': 'スペースは間に1つだけです',
    'personal.err.blocked': 'この名前では作れません',
    'error.order_cancelled': 'この注文はキャンセルされました。もう一度支払うには下のボタンを押してください。',
    'error.rpc_unavailable': 'devnet が応答しません。少し待ってからもう一度どうぞ。',
    'error.too_long': 'メッセージが長すぎます。500文字以内にしてください。',
    'error.too_large': '録音が大きすぎます。もう少し短く話してください。',
    'error.empty_audio': '録音に音が入っていませんでした。もう一度どうぞ。',
    'error.bad_audio': 'このブラウザの録音形式は受け取れません。下に文字で入力してください。',
    'error.stt_failed': '聞き取れませんでした。もう一度話すか、文字で入力してください。',
    'error.daily_limit': '今日使える回数を使い切りました。また明日どうぞ。',
    'error.bad_request': 'リクエストを処理できませんでした。もう一度お試しください。',
    'error.no_character': 'このキャラクターは見つかりませんでした',
    'error.not_configured': 'この機能はまだ準備中です。',
  },
};

// ---- module state: survives a language switch (unmount → mount) -------------------------------------------------------

const rooms = new Map(); // slug → { items, seq, checkouts: Map(productId → controller), owned: {wallet, ids:Set}, leftAt }
function roomState(slug) {
  if (!rooms.has(slug)) rooms.set(slug, { items: [], seq: 0, checkouts: new Map(), owned: { wallet: null, ids: new Set() }, leftAt: 0 });
  return rooms.get(slug);
}
const SWITCH_MS = 1500; // mounted again this soon after leaving = a language switch, not a new visit
// Loading order (Task NET, 2026-12-08). The first picture waits only for the resting cut (renderer.load → avatar.load).
// On a fast connection the parts atlas comes with it (low priority) and the loading screen waits for it up to RIG_HOLD_MS
// more, so the first frame is already the rig — unless the atlas is coming in too slowly to make it (renderer.waitRig
// stops early; then the resting picture comes first and the rig follows, unseen: rest frame = picture within 2).
// The room's pictures that the first frame does not need wait until it is drawn (the face icons in the talk, 32 KB), and
// the bigger ones — the shelf's product pictures (about 1.2 MB) and the blurred room picture (--room-bg, 229 KB) — until
// the face pictures (mouth · eyes, avatar.patchesReady) and then the parts atlas (avatar.torsoReady) are in too: the line
// goes resting cut → patch sheet → atlas → shelf. On Fast 3G the rig comes about 7.6 s sooner and the products about 9.7 s
// later than if they shared the line with the atlas (R61/R63: atlas first, accepted by the controller after NET review r3). Not
// for the atlas when the rig will not be drawn (reduced motion, saveData — no atlas) or is already on. At most
// SHELF_WAIT_MS (face pictures only) or SHELF_RIG_WAIT_MS (with the atlas) after the first frame — a line that stops
// does not keep the shelf empty for good.
const RIG_HOLD_MS = 1200;
const SHELF_WAIT_MS = 15000;
const SHELF_RIG_WAIT_MS = 30000;

const PREFS_KEY = 'solive.room.audio';
let prefs = (() => {
  try {
    const p = JSON.parse(window.localStorage.getItem(PREFS_KEY) || 'null');
    if (p && typeof p.volume === 'number') return { volume: Math.max(0, Math.min(1, p.volume)), muted: !!p.muted };
  } catch { /* ignore */ }
  return { volume: 0.85, muted: false };
})();
function savePrefs() {
  try { window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
}
let voiceDownUntil = 0; // /api/tts said no (limit / outage): subtitles only for a while, no more calls

// Static, trusted SVG markup (no user data).
const SVG = {
  mic: '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/></svg>',
  stop: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2.5" fill="currentColor"/></svg>',
  sound: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>',
  muted: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>',
  send: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12h13M12.5 6l6 6-6 6"/></svg>',
};

const BAR_COUNT = 26;

/**
 * "Review purchase" on a product → what to do with its purchase (pure, Node-tested).
 *   'show'   a payment of it is under way and its card is in the log: bring that card into view
 *   'reshow' a payment of it is under way but its card left the log (120-item cap): give the SAME controller a card
 *            again — never a second controller that would leave the first one polling unseen (review r2 m5)
 *   'new'    nothing under way (none, an untouched review card, or finished): start a new purchase
 * @param {{active: boolean, key: string, state: {phase: string}}|undefined} co  @param {object[]} items room log
 * @param {(id: number) => boolean} hasView
 */
export function reviewPlan(co, items, hasView) {
  if (!co || !co.active || co.state?.phase === 'review') return 'new';
  const it = items.find((x) => x.kind === 'checkout' && x.key === co.key);
  return it && hasView(it.id) ? 'show' : 'reshow';
}

/** The [[mood:…]] markers of a reply so far, in order (unknown moods left out). */
function moodsIn(raw) {
  const out = [];
  for (const m of String(raw).matchAll(/\[\[mood:([a-z]+)\]\]/g)) if (MOODS.includes(m[1])) out.push(m[1]);
  return out;
}

/**
 * One reply on its way to the speaker (pure, Node-tested in test/room-parse.test.mjs).
 *   push(chunk, all)  whole sentences go to speaker.say while owns() — this reply has not been replaced or unmounted;
 *                     the newest [[mood:…]] goes to speaker.face, so the face changes FACE_LEAD_MS before the sentence
 *                     after it is heard (Task M, speech.js)
 *   finish(letGo)     flushes the last sentence while the reply still owns the speaker, THEN lets go, and returns
 *                     parseReply(whole reply). Letting go first (R3, Task M request 2) dropped every reply's last
 *                     sentence — a one-sentence reply was never said at all.
 * @param {{speaker: {say: Function, face: Function}, owns: () => boolean, lang: string, voice: () => boolean}} opts
 */
export function replyVoice({ speaker, owns, lang, voice }) {
  let seenMoods = 0;
  const splitter = createSentenceSplitter((sentence) => {
    if (owns()) speaker.say(sentence, { lang, voice: voice() });
  });
  return {
    push(chunk, all) {
      splitter.push(chunk);
      const moods = moodsIn(all);
      if (moods.length > seenMoods && owns()) {
        speaker.face(moods[moods.length - 1]);
        seenMoods = moods.length;
      }
    },
    finish(letGo) {
      const out = splitter.end();
      letGo();
      return out;
    },
  };
}

export function mount(el, ctx) {
  const { ui, api, wallet } = ctx;
  const tt = ui.makeT(STRINGS);
  const lang = ctx.lang;
  const slug = String(ctx.params?.slug || '');
  const room = roomState(slug);
  const debug = ctx.query?.get?.('debug') === '1';
  const h = ui.el;
  // first visit and back from another page: hello pose + greeting (fixed line, no model call) · language switch: carry on
  // quietly (the same visit, only the words changed)
  const visit = !room.items.length ? 'first' : Date.now() - room.leftAt < SWITCH_MS ? 'switch' : 'again';
  // the loading screen: claims the one index.html drew before app.js (page opened here), else opens its own if slow.
  // Not for a language switch: the visitor is already in the room and it stays on screen (NET review r1 Important 1)
  const loading = createLoading({ slug, lang, show: visit !== 'switch' });

  let alive = true;
  let character = null;
  let renderer = null;
  let speaker = null;
  let mic = null;
  let chatAbort = null;
  let sttAbort = null;
  let preview = null; // {audio, id}
  let barsRaf = 0;
  let micLevel = 0;
  let exprTimer = 0;
  let micState = 'idle'; // idle · starting · recording · transcribing
  let visitorTalked = false; // pressed the mic or sent a line: the greeting is no longer voiced (it would talk over them)
  // the first frame is drawn: pictures it does not need may load now (openPictures). A language switch has them from the
  // visit it continues (in the cache): open at once, so the shelf, the face icons and the room picture do not blink
  let picsOpen = visit === 'switch';
  let roomBg = null;
  const timers = new Set();
  const offs = [];
  const views = new Map(); // item id → {el, dispose?}

  const later = (fn, ms) => {
    const id = setTimeout(() => { timers.delete(id); if (alive) fn(); }, ms);
    timers.add(id);
    return id;
  };

  // ---- skeleton ---------------------------------------------------------------------------------------------------
  const stageBox = h('div', { class: 'room__avatar' });
  const nameEl = h('h1', { class: 'room__name title' });
  const nameKind = h('span', { class: 'room__kind', text: tt('room.original') });
  const subtitle = h('p', { class: 'room__subtitle is-idle', attrs: { 'aria-live': 'polite' } });
  const micBtn = h('button', { class: 'room__mic', type: 'button', attrs: { 'aria-label': tt('mic.start') } });
  micBtn.innerHTML = SVG.mic;
  const micStatus = h('span', { class: 'room__mic-status', attrs: { 'aria-live': 'polite' } });
  const bars = h('div', { class: 'room__bars', attrs: { 'aria-hidden': 'true' } },
    Array.from({ length: BAR_COUNT }, () => h('i', { class: 'room__bar' })));
  const soundBtn = h('button', { class: 'room__sound', type: 'button' });
  const volume = h('input', {
    class: 'room__volume', type: 'range', min: '0', max: '100', step: '1', value: String(Math.round(prefs.volume * 100)),
    attrs: { 'aria-label': tt('sound.volume') },
  });
  const micError = h('p', { class: 'room__mic-error', attrs: { role: 'alert' }, hidden: true });
  const stage = h('div', { class: 'room__stage glass', attrs: { role: 'region' } },
    stageBox,
    h('div', { class: 'room__plate' }, nameEl, h('span', { class: 'room__dot', attrs: { 'aria-hidden': 'true' } }), nameKind),
    h('div', { class: 'room__deck' },
      subtitle,
      micError,
      h('div', { class: 'room__controls' },
        h('div', { class: 'room__mic-wrap' }, micBtn, micStatus),
        bars,
        h('div', { class: 'room__audio' }, soundBtn, volume))));

  const shelf = h('div', { class: 'room__shelf', hidden: true });
  const log = h('ol', { class: 'room__log', attrs: { 'aria-live': 'polite', 'aria-relevant': 'additions' } });
  const input = h('input', { class: 'room__input', type: 'text', autocomplete: 'off', enterKeyHint: 'send', maxLength: 500, attrs: { 'aria-label': tt('input.label') } });
  const sendBtn = h('button', { class: 'btn btn--primary room__send', type: 'submit', attrs: { 'aria-label': tt('input.send') } });
  sendBtn.innerHTML = SVG.send;
  const form = h('form', { class: 'room__composer glass', onsubmit: (e) => { e.preventDefault(); sendText(); } }, input, sendBtn);
  const talk = h('div', { class: 'room__talk' }, shelf, h('div', { class: 'room__scroll' }, log), form);
  const root = h('section', { class: 'room is-loading', attrs: { 'aria-busy': 'true' } }, stage, talk);
  el.append(root);

  function setSoundButton() {
    soundBtn.innerHTML = prefs.muted ? SVG.muted : SVG.sound;
    soundBtn.setAttribute('aria-label', tt(prefs.muted ? 'sound.on' : 'sound.off'));
    soundBtn.setAttribute('aria-pressed', String(prefs.muted));
    soundBtn.classList.toggle('is-muted', prefs.muted);
    volume.disabled = prefs.muted;
  }
  setSoundButton();
  soundBtn.addEventListener('click', () => {
    prefs = { ...prefs, muted: !prefs.muted };
    savePrefs();
    setSoundButton();
    if (prefs.muted) speaker?.stop();
  });
  volume.addEventListener('input', () => {
    prefs = { ...prefs, volume: Number(volume.value) / 100 };
    savePrefs();
    speaker?.setVolume(prefs.volume);
    if (preview?.audio) preview.audio.volume = prefs.volume;
  });

  // ---- load ---------------------------------------------------------------------------------------------------
  (async () => {
    let data;
    try {
      data = await api.get(`/api/characters/${encodeURIComponent(slug)}`);
    } catch (e) {
      if (!alive) return;
      showProblem(e?.status === 404 || /not_found|no_character/.test(e?.code || '') ? 'room.notFound' : 'room.loadError', e?.status !== 404);
      return;
    }
    if (!alive) return;
    character = normalizeCharacter(data);
    if (!character.slug) { showProblem('room.notFound', false); return; }
    loading.step('character');
    const name = characterName(character, lang);
    nameEl.textContent = name;
    input.placeholder = tt('input.placeholder', { name });
    stage.setAttribute('aria-label', tt('room.stageLabel', { name }));
    renderShelf();
    // the character's room picture, blurred behind everything (frames: <base>room.jpg; static: the picture itself)
    const bg = character.base ? `${character.base}room.jpg` : character.imageUrl;
    if (bg && /^\/[\w./-]+$/.test(bg)) roomBg = `url("${bg}")`; // set after the first frame (openPictures)
    if (roomBg && picsOpen) root.style.setProperty('--room-bg', roomBg); // language switch: at once, as before
    root.classList.remove('is-loading');
    root.removeAttribute('aria-busy');

    renderer = createRenderer(stageBox, { renderer: character.renderer, base: character.base, imageUrl: character.imageUrl, alt: name });
    speaker = createSpeaker({
      slug: character.slug,
      renderer,
      prefs: () => prefs,
      onSubtitle: showSubtitle,
      onFace: applyMood, // the reply's mood, FACE_LEAD_MS before the sentence after it is heard (speech.js face, Task M)
      onVoiceError: (e) => {
        if (Date.now() < voiceDownUntil) return;
        voiceDownUntil = Date.now() + (e?.status === 429 ? 30 * 60_000 : 60_000);
        ui.toast(tt('voice.down'));
      },
    });
    if (!room.items.length) push({ kind: 'greet' }, false);
    renderAll();
    resumeCheckouts();
    refreshOwned();
    offs.push(wallet.onChange(() => refreshOwned()));
    startBars();
    if (debug) exposeDebug();
    try {
      await renderer.load(undefined, loading.hooks);
    } catch (e) {
      console.warn(e);
    }
    if (!alive) return;
    await renderer.waitRig(RIG_HOLD_MS);
    if (!alive) return;
    renderer.start();
    root.dataset.renderer = renderer.kind;
    root.dataset.mesh = String(renderer.mesh);
    renderer.drawn().then(() => {
      if (!alive) return;
      loading.done();
      openPictures();
    });
    if (visit === 'switch') rejoin();
    else {
      if (visit === 'again') push({ kind: 'greet' }); // back from another page: say hello again (review r2 m1)
      greet();
    }
  })();

  function showProblem(key, retry) {
    loading.cancel();
    root.className = 'room room--problem';
    root.removeAttribute('aria-busy');
    root.replaceChildren(h('section', { class: 'soon glass' },
      h('h1', { class: 'title soon__title', text: tt(key) }),
      retry
        ? h('button', { class: 'btn btn--ghost', type: 'button', text: ui.t('common.retry'), onclick: () => ctx.navigate(ctx.path) })
        : h('a', { class: 'btn btn--ghost', href: '#/explore', text: tt('room.toExplore') })));
  }

  // ---- greeting / thanks ----------------------------------------------------------------------------------------
  const canSpeakNow = () => !prefs.muted && Date.now() >= voiceDownUntil
    && (globalThis.navigator?.userActivation ? navigator.userActivation.hasBeenActive : true);

  async function greet() {
    const line = tt('room.greeting');
    showSubtitle(line, true);
    await renderer.gesture('hello', 1700); // whole-picture pose: no lip sync on it, so the line comes after
    // the visitor started talking during the pose (the mic press is often the page's first click): stay a subtitle
    if (!alive || speaker.busy || visitorTalked) return;
    // no click on the page yet → the browser would block the sound: subtitles only, no /api/tts call
    speaker.say(line, { lang, voice: canSpeakNow() });
  }

  /** The same room in a new language: no new greeting; the last line she said stays dimmed. */
  function rejoin() {
    const last = [...room.items].reverse().find((x) => x.kind === 'bot' && x.done && x.text)?.text || tt('room.greeting');
    showSubtitle(last, true);
  }

  async function thank(madeToOrder = false) {
    const line = tt(madeToOrder ? 'room.thanksPersonal' : 'room.thanks');
    push({ kind: 'bot', text: line, done: true, lang });
    speaker.stop();
    await renderer.gesture('thanks', 1900);
    if (!alive) return;
    speaker.say(line, { lang, voice: canSpeakNow() });
    renderer.setExpression('happy');
    afterSpeech();
  }

  // ---- subtitle, bars ---------------------------------------------------------------------------------------------
  function showSubtitle(text, idle = false) {
    if (text) {
      subtitle.textContent = text;
      subtitle.classList.toggle('is-idle', idle);
    } else {
      subtitle.classList.add('is-idle'); // keep the last line, dimmed
    }
  }

  function startBars() {
    const items = [...bars.children];
    const levels = new Float32Array(items.length);
    const tick = (now) => {
      if (!alive) return;
      const level = micState === 'recording' ? Math.min(1, micLevel * 6) : speaker?.level() ?? 0;
      for (let i = 0; i < items.length; i += 1) {
        const shape = 0.45 + 0.55 * Math.abs(Math.sin(i * 1.7 + now / 170)) * Math.abs(Math.cos(i * 0.6 - now / 260));
        const target = 0.08 + level * shape;
        levels[i] += (target - levels[i]) * 0.35;
        items[i].style.transform = `scaleY(${levels[i].toFixed(3)})`;
      }
      barsRaf = requestAnimationFrame(tick);
    };
    barsRaf = requestAnimationFrame(tick);
  }

  // ---- conversation log -------------------------------------------------------------------------------------------
  function push(item, draw = true) {
    room.seq += 1;
    const it = { id: room.seq, ...item };
    room.items.push(it);
    if (room.items.length > 120) {
      const gone = room.items.splice(0, room.items.length - 120);
      for (const g of gone) dropView(g.id);
    }
    if (draw) {
      appendView(it);
      scrollDown(true);
    }
    return it;
  }

  function dropView(id) {
    const v = views.get(id);
    if (!v) return;
    v.dispose?.();
    v.el.remove();
    views.delete(id);
  }

  function renderAll() {
    for (const id of [...views.keys()]) dropView(id);
    log.replaceChildren();
    for (const it of room.items) appendView(it);
    scrollDown(false);
  }

  function appendView(it) {
    const v = makeView(it);
    if (!v) return;
    views.set(it.id, v);
    log.append(v.el);
  }

  function redraw(it) {
    const old = views.get(it.id);
    const v = makeView(it);
    if (!old || !v) return;
    old.dispose?.();
    old.el.replaceWith(v.el);
    views.set(it.id, v);
  }

  // before the first frame: the address waits in data-src (openPictures) so the first picture gets the line to itself
  const lazySrc = (src) => (picsOpen ? { src } : { dataset: { src } });
  const face = () => h('img', { class: 'msg__face', ...lazySrc(character?.base ? `${character.base}face-128.png` : character?.imageUrl || ''), alt: '', width: 40, height: 40 });

  function openPictures() {
    if (picsOpen || !alive) return;
    picsOpen = true;
    const show = (box, low) => {
      for (const img of box.querySelectorAll('img[data-src]')) {
        if (low) img.fetchPriority = 'low';
        img.src = img.dataset.src;
        delete img.dataset.src;
      }
    };
    show(log, false);
    const av = renderer?.avatar;
    // atlas first (see SHELF_RIG_WAIT_MS): only when the rig is still coming and will be drawn
    const rigIn = av?.torsoReady && !av.torsoRig && !av.reducedMotion?.matches ? av.torsoReady : null;
    const ready = Promise.all([av?.patchesReady, rigIn]).catch(() => {});
    Promise.race([ready, new Promise((r) => later(r, rigIn ? SHELF_RIG_WAIT_MS : SHELF_WAIT_MS))]).then(() => {
      if (!alive) return;
      if (roomBg) root.style.setProperty('--room-bg', roomBg);
      show(shelf, true);
    });
  }

  function makeView(it) {
    if (it.kind === 'greet') {
      return { el: h('li', { class: 'msg msg--bot msg--greet' }, face(), h('p', { class: 'msg__bubble', text: tt('room.greeting') })) };
    }
    if (it.kind === 'user') {
      return { el: h('li', { class: 'msg msg--user', attrs: { lang: it.lang || null } }, h('p', { class: 'msg__bubble', text: it.text })) };
    }
    if (it.kind === 'bot') {
      const text = it.done ? it.text : visibleText(it.raw || '');
      const bubble = h('p', { class: `msg__bubble${!text && !it.error ? ' is-typing' : ''}`, attrs: { lang: it.lang || null } });
      if (text) bubble.textContent = text;
      else if (!it.error) bubble.append(h('span', { class: 'msg__dots', attrs: { 'aria-label': ui.t('common.loading') } }, h('i'), h('i'), h('i')));
      const extra = it.error
        ? h('div', { class: 'msg__error', attrs: { role: 'alert' } },
          h('span', { text: it.error === 'limit' ? tt('chat.limit') : ui.errorText({ code: it.error }, tt) }),
          it.error !== 'limit' && it.retryText ? h('button', { class: 'btn btn--ghost btn--sm', type: 'button', text: tt('chat.retry'), onclick: () => send(it.retryText, { lang: it.lang }) }) : null)
        : null;
      return { el: h('li', { class: `msg msg--bot${it.error ? ' is-error' : ''}` }, face(), h('div', { class: 'msg__col' }, bubble, extra)), bubble };
    }
    if (it.kind === 'card') {
      const p = character?.products.find((x) => x.id === it.productId);
      if (!p) return null;
      return {
        el: h('li', { class: 'msg msg--card' }, renderProductCard(p, {
          ui, tt, lang,
          owned: room.owned.ids.has(p.id),
          playing: preview?.id === p.id,
          onPreview: togglePreview,
          onReview: review,
          onCollection: () => ctx.navigate('/collection'),
        })),
      };
    }
    if (it.kind === 'checkout') {
      const co = room.checkouts.get(it.productId);
      if (!co || co.key !== it.key) return { el: h('li', { class: 'msg msg--note', hidden: true }) };
      wireCheckout(co);
      const card = renderCheckoutCard(co, { ui, tt, me: meInfo, onCollection: () => ctx.navigate('/collection') });
      return { el: h('li', { class: 'msg msg--checkout' }, card.el), dispose: card.dispose };
    }
    return null;
  }

  function scrollDown(smooth) {
    const box = log.parentElement;
    if (!box) return;
    requestAnimationFrame(() => box.scrollTo({ top: box.scrollHeight, behavior: smooth ? 'smooth' : 'auto' }));
  }

  // ---- shelf (all products, small) ------------------------------------------------------------------------------------
  function renderShelf() {
    if (!character.products.length) return;
    shelf.hidden = false;
    const chips = h('div', { class: 'room__chips' }, character.products.map((p) => h('button', {
      class: 'room__chip', type: 'button', dataset: { product: p.id }, onclick: () => showCard(p.id),
    }, h('img', { ...lazySrc(p.image), alt: '', width: 34, height: 34, decoding: 'async' }), // not lazy: a hidden chip is one swipe away — but after the first frame (openPictures)
    h('span', { class: 'room__chip-text' }, h('span', { class: 'room__chip-title', text: productTitle(p, lang) }), h('span', { class: 'room__chip-price amount', text: ui.fmt(p.priceUnits) })))));
    shelf.replaceChildren(h('span', { class: 'room__shelf-label', text: tt('room.shelf', { name: characterName(character, lang) }) }), chips);
    // more chips than fit: the hidden side fades out, and a mouse wheel scrolls the row sideways
    const edges = () => {
      const max = chips.scrollWidth - chips.clientWidth;
      chips.classList.toggle('is-more-start', max > 1 && chips.scrollLeft > 1);
      chips.classList.toggle('is-more-end', max > 1 && chips.scrollLeft < max - 1);
    };
    chips.addEventListener('scroll', edges, { passive: true });
    chips.addEventListener('wheel', (e) => {
      if (chips.scrollWidth - chips.clientWidth <= 1 || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      e.preventDefault();
      chips.scrollLeft += e.deltaY;
    }, { passive: false });
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(edges);
      ro.observe(chips);
      offs.push(() => ro.disconnect());
    }
    edges();
  }

  function showCard(productId) {
    const last = room.items[room.items.length - 1];
    if (last?.kind === 'card' && last.productId === productId) {
      views.get(last.id)?.el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    push({ kind: 'card', productId });
  }

  // ---- preview audio ------------------------------------------------------------------------------------------------
  function stopPreview() {
    if (!preview) return;
    const { audio, id } = preview;
    preview = null;
    audio.onended = null;
    try { audio.pause(); } catch { /* ignore */ }
    audio.removeAttribute('src');
    redrawCards(id);
  }

  function togglePreview(p) {
    if (!p.audioPreview) {
      ui.sheet({
        title: productTitle(p, lang),
        className: 'sheet--preview',
        body: h('div', { class: 'room-preview' }, h('img', { class: 'room-preview__img', src: p.imagePreview || p.image, alt: productTitle(p, lang) }),
          h('span', { class: 'tag', text: ui.t('tag.digital') })),
      });
      return;
    }
    if (preview?.id === p.id) { stopPreview(); return; }
    stopPreview();
    speaker?.stop();
    const audio = new Audio(p.audioPreview);
    audio.volume = prefs.muted ? 0 : prefs.volume;
    preview = { audio, id: p.id };
    audio.onended = () => stopPreview();
    audio.play().catch(() => stopPreview());
    redrawCards(p.id);
  }

  function redrawCards(productId) {
    for (const it of room.items) if (it.kind === 'card' && it.productId === productId) redraw(it);
  }

  // ---- buying -----------------------------------------------------------------------------------------------------------
  function review(p) {
    stopPreview();
    let co = room.checkouts.get(p.id);
    const plan = reviewPlan(co, room.items, (id) => views.has(id));
    if (plan === 'show') {
      // a purchase of this item is already under way: bring its card into view
      const it = room.items.find((x) => x.kind === 'checkout' && x.key === co.key);
      views.get(it.id).el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (plan === 'reshow') {
      // under way, but its card was cut from the long log: the same purchase gets its card back at the bottom
      for (let i = room.items.length - 1; i >= 0; i -= 1) {
        const x = room.items[i];
        if (x.kind === 'checkout' && x.key === co.key) { dropView(x.id); room.items.splice(i, 1); }
      }
      push({ kind: 'checkout', productId: p.id, key: co.key });
      return;
    }
    if (co && co.state.phase === 'review') co.cancel(); // an untouched older card: replace it
    // made to order: the message language starts as the talk's (the buyer can pick another on the card)
    co = createCheckout({ product: p, title: productTitle(p, lang), api, wallet, lang: talkLang(room.items, lang) });
    co.key = `${p.id}:${room.seq + 1}`;
    room.checkouts.set(p.id, co);
    for (const it of room.items) if (it.kind === 'checkout' && it.productId === p.id && it.key !== co.key) redraw(it);
    push({ kind: 'checkout', productId: p.id, key: co.key });
  }

  function wireCheckout(co) {
    co.title = productTitle(co.product, lang); // card + wallet window in the language on screen (R18 switch included)
    co.setHooks({
      onPaid: () => {
        meCache = null; // "today {spent}" on the next confirm card
        if (!co.product.personal) markOwned(co.product.id); // made to order: bought again, never "owned"
        if (alive) thank(co.product.personal);
      },
      onOwned: () => {
        meCache = null;
        markOwned(co.product.id);
      },
    });
  }

  function resumeCheckouts() {
    for (const co of room.checkouts.values()) {
      wireCheckout(co);
      co.resume();
    }
  }

  function markOwned(id) {
    room.owned.ids.add(id);
    if (alive) redrawCards(id);
  }

  let meCache = null;
  function meInfo() {
    const s = wallet.state();
    if (!s.wallet || s.session !== s.wallet.address) return Promise.resolve(null);
    meCache ??= api.get('/api/me').catch(() => null);
    return meCache;
  }

  async function refreshOwned() {
    meCache = null;
    const s = wallet.state();
    const who = s.wallet && s.session === s.wallet.address ? s.wallet.address : null;
    if (room.owned.wallet !== who) {
      const before = [...room.owned.ids];
      room.owned = { wallet: who, ids: new Set() };
      for (const id of before) redrawCards(id);
    }
    if (!who) return;
    try {
      // ?watch=1: this lookup never starts a failed name voice again (a language switch remounts the room, F1 review m1)
      const list = await api.get('/api/collection?watch=1');
      if (!alive || room.owned.wallet !== who) return;
      const rows = Array.isArray(list) ? list : Array.isArray(list?.items) ? list.items : [];
      for (const r of rows) {
        const id = r?.product?.id ?? r?.productId ?? r?.product_id ?? (typeof r?.product === 'string' ? r.product : null);
        if (r?.personal || PERSONAL_PRODUCTS.includes(id)) continue; // made to order: one row per order, never "owned"
        if (id && !room.owned.ids.has(id)) { room.owned.ids.add(id); redrawCards(id); }
      }
    } catch { /* not signed in on the server, or no collection yet */ }
  }

  // ---- talking --------------------------------------------------------------------------------------------------------
  function sendText() {
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    send(text);
  }

  async function send(text, { lang: hint } = {}) {
    if (!character || !alive) return;
    const said = String(text).trim();
    if (!said) return;
    visitorTalked = true;
    chatAbort?.abort();
    speaker.stop();
    stopPreview();
    clearTimeout(exprTimer);
    // the transcriber's language, else the script of the line, else the language of the talk (R38: kanji alone is not 'ja')
    const userLang = lineLang(said, hint, room.items, lang);
    push({ kind: 'user', text: said, lang: userLang });
    const messages = historyForServer(room.items);
    const bot = push({ kind: 'bot', raw: '', text: '', done: false, lang: userLang });
    renderer.setPose('thinking');
    renderer.setExpression('idle');
    const abort = new AbortController();
    chatAbort = abort;
    const voice = canSpeakNow();
    const reply = replyVoice({
      speaker,
      owns: () => alive && chatAbort === abort,
      lang: userLang,
      voice: () => voice && canSpeakNow(),
    });
    let first = true;
    try {
      await streamChat({
        slug: character.slug,
        messages,
        lang: userLang,
        signal: abort.signal,
        onText: (chunk, all) => {
          if (!alive || chatAbort !== abort) return;
          if (first) { first = false; renderer.setPose(null); }
          bot.raw = all;
          const v = views.get(bot.id);
          const shown = visibleText(all);
          if (v?.bubble && shown) {
            v.bubble.classList.remove('is-typing');
            v.bubble.textContent = shown;
          }
          reply.push(chunk, all); // sentences → voice; the mood → speaker.face → applyMood just before its sentence
          scrollDown(false);
        },
      });
    } catch (e) {
      if (!alive) return; // unmount tidies the log itself
      const partial = visibleText(bot.raw);
      if (e?.code === 'aborted') {
        // replaced by a newer message: keep what had arrived (or drop the empty bubble)
        finishBot(bot, partial);
        return;
      }
      if (chatAbort === abort) chatAbort = null;
      renderer.setPose(null);
      Object.assign(bot, { done: true, text: partial, error: e?.status === 429 || /limit/.test(e?.code || '') ? 'limit' : (e?.code || 'unknown'), retryText: said });
      redraw(bot);
      return;
    }
    if (!alive || chatAbort !== abort) return;
    // the last sentence goes out while this reply still owns the speaker; only then does it let go (R3, Task M request 2)
    const out = reply.finish(() => { chatAbort = null; });
    renderer.setPose(null);
    finishBot(bot, out.text);
    for (const id of out.cards) if (character.products.some((p) => p.id === id)) push({ kind: 'card', productId: id });
    afterSpeech();
  }

  function finishBot(bot, text) {
    Object.assign(bot, { done: true, text });
    if (!text) {
      const i = room.items.indexOf(bot);
      if (i >= 0) room.items.splice(i, 1);
      dropView(bot.id);
      return;
    }
    redraw(bot);
  }

  function applyMood(m) {
    if (m === 'happy' || m === 'thanks') renderer.setExpression('happy');
    else if (m === 'surprised') renderer.setExpression('surprised');
    else if (m === 'thinking') renderer.setPose('thinking', { hold: 1400 });
  }

  function afterSpeech() {
    speaker.idle().then(() => {
      if (!alive) return;
      clearTimeout(exprTimer);
      exprTimer = later(() => renderer.setExpression('idle'), 1800);
    });
  }

  // ---- microphone -----------------------------------------------------------------------------------------------------
  mic = createMic({
    onLevel: (rms) => { micLevel = rms; },
    onState: (st) => { if (st === 'recording') setMic('recording'); },
  });

  function setMic(state) {
    micState = state;
    root.dataset.mic = state;
    micBtn.classList.toggle('is-recording', state === 'recording');
    micBtn.classList.toggle('is-busy', state === 'starting' || state === 'transcribing');
    micBtn.innerHTML = state === 'recording' ? SVG.stop : SVG.mic;
    micBtn.setAttribute('aria-label', tt(state === 'recording' ? 'mic.stop' : 'mic.start'));
    micBtn.setAttribute('aria-pressed', String(state === 'recording'));
    micStatus.textContent = state === 'recording' ? tt('mic.listening') : state === 'transcribing' ? tt('mic.transcribing') : '';
  }
  setMic('idle');

  micBtn.addEventListener('click', async () => {
    if (!character) return;
    if (micState === 'recording') { mic.stop(); return; }
    if (micState !== 'idle') return;
    visitorTalked = true;
    speaker?.stop();
    stopPreview();
    micError.hidden = true;
    setMic('starting');
    renderer?.setPose('listening');
    renderer?.listen(true);
    let rec = null;
    try {
      rec = await mic.record();
    } catch (e) {
      if (!alive) return;
      setMic('idle');
      renderer?.setPose(null);
      renderer?.listen(false);
      micError.textContent = tt(e?.code === 'mic_denied' ? 'mic.denied' : e?.code === 'mic_missing' ? 'mic.missing' : 'mic.failed');
      micError.hidden = false;
      root.dataset.micError = e?.code || 'mic_error';
      input.focus();
      return;
    }
    if (!alive) return;
    renderer?.setPose(null);
    renderer?.listen(false);
    if (!rec) { setMic('idle'); ui.toast(tt('mic.noSpeech')); return; }
    setMic('transcribing');
    let heard;
    const abort = new AbortController();
    sttAbort = abort;
    try {
      // hint = the language of the talk: the server reads the recording again in it if it heard another one (R38)
      heard = await transcribe(rec.blob, rec.mime, { signal: abort.signal, hint: talkLang(room.items, lang) });
    } catch (e) {
      if (!alive || e?.code === 'aborted') return;
      setMic('idle');
      ui.toast(ui.errorText(e, tt), { kind: 'error' });
      return;
    } finally {
      if (sttAbort === abort) sttAbort = null;
    }
    if (!alive) return;
    setMic('idle');
    if (!heard.text) { ui.toast(tt('mic.noSpeech')); return; }
    send(heard.text, { lang: heard.lang });
  });

  // ---- debug hook (e2e) -------------------------------------------------------------------------------------------------
  function exposeDebug() {
    window.__roomDebug = {
      get renderer() { return renderer; },
      get speaker() { return speaker; },
      get mic() { return mic; },
      get alive() { return alive; },
      room,
      liveRenderers: liveRendererCount,
      lang,
      loading,
    };
  }

  // ---- unmount (R18) ----------------------------------------------------------------------------------------------------
  return () => {
    alive = false;
    loading.cancel();
    room.leftAt = Date.now();
    chatAbort?.abort();
    chatAbort = null;
    sttAbort?.abort(); // a recording being transcribed is no longer wanted
    sttAbort = null;
    speaker?.stop();
    stopPreview();
    mic?.dispose();
    cancelAnimationFrame(barsRaf);
    clearTimeout(exprTimer);
    for (const id of timers) clearTimeout(id);
    timers.clear();
    renderer?.dispose();
    for (const v of views.values()) v.dispose?.();
    views.clear();
    for (const co of room.checkouts.values()) {
      co.pause();
      co.setHooks(null);
    }
    for (const off of offs) off?.();
    // a reply cut off by the switch keeps what had arrived (or disappears if nothing had)
    for (const it of [...room.items]) {
      if (it.kind === 'bot' && !it.done) {
        it.done = true;
        it.text = visibleText(it.raw || '');
        if (!it.text) room.items.splice(room.items.indexOf(it), 1);
      }
    }
    if (debug && window.__roomDebug?.lang === lang) delete window.__roomDebug;
  };
}
