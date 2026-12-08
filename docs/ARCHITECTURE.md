# Solive 구조

Cloudflare Worker 하나가 정적 화면과 `/api/*`를 함께 낸다. 데이터는 D1, 유료 원본 파일은 KV에 있다.
대화는 DGrid, 받아쓰기·목소리는 ElevenLabs, 결제는 Solana devnet이다. 화면은 순수 JS를 esbuild로 묶은 `public/app.js`다.

## 한 장 그림

```
브라우저  public/index.html + public/app.js (src/web/main.js 번들)
 ├ 라우터  #/ · #/explore · #/room/:slug · #/collection · #/studio · #/studio/new
 ├ 캐릭터 렌더러  frames(솔루미, 부품 아틀라스 — 방 고정, 몸통·머리·머리카락 층) | static(그림 1장 + 숨쉬기)
 ├ 마이크 → POST /api/stt          (말 끝 0.9초 조용하면 멈춤, 최대 15초)
 ├ 대화창 ← POST /api/chat          (글 스트림, [[card:…]] [[mood:…]] 표시)
 ├ 목소리 ← POST /api/tts           (문장마다 mp3 + 글자 시각 → 자막·립싱크)
 └ 지갑   데모 지갑 | Wallet Standard 지갑 — signMessage(로그인) · signTransaction(결제)만
        │
        ▼  같은 출처(Origin)에서 온 쓰기만 받는다
Cloudflare Worker "solive"  src/worker/index.js
 ├ /api/* 아닌 주소 → ASSETS (./public)
 ├ D1  DB      사용자·캐릭터·상품·배분·대화·주문·영수증·지급·보관함·nonce·사용량
 ├ KV  FILES   files/<상품 id>/<파일>  유료 원본 · chars/<캐릭터 id>/image  등록 캐릭터 그림
 ├ DGrid       https://api.dgrid.ai/v1/messages  anthropic/claude-haiku-5.5 (Anthropic 형식)
 ├ ElevenLabs  /v1/speech-to-text (scribe_v3) · /v1/text-to-speech/{voice}/with-timestamps
 └ Solana devnet RPC  거래 만들기·보내기·다시 읽기 (@solana/kit 8)
```

`wrangler.toml`의 `run_worker_first = ["/api/*"]` 때문에 `/api/*`만 Worker 코드를 거치고 나머지는 정적 파일로 바로 나간다.

## API

라우트 표는 `src/worker/index.js`의 `ROUTES` 하나다. POST·PUT·DELETE는 요청의 `Origin`이 이 사이트와 같아야 하고, 아니면 403 `bad_origin`이다.

| 묶음 | 라우트 | 코드 |
|---|---|---|
| 설정·캐릭터 | `GET /api/config` · `GET /api/characters?listed=1` · `GET /api/characters/:slug` | `index.js` |
| 로그인 | `POST /api/auth/nonce` · `POST /api/auth/verify` · `POST /api/auth/logout` · `GET /api/me` · `PUT /api/me/limit` | `session.js` |
| 받기 | `POST /api/faucet` (20 tUSDC) | `faucet.js` |
| 주문 | `POST /api/orders` · `GET /api/orders/:id` · `POST /api/orders/:id/submit` · `POST /api/orders/:id/cancel` | `orders.js` (주문 제작 상품: `personal.js`) |
| 보관함 | `GET /api/collection` · `GET /api/files/:productId/:name` | `collection.js` (이름 보이스: `personal.js`) |
| 대화·목소리 | `POST /api/chat` · `POST /api/stt` · `POST /api/tts` | `chat.js` · `voice.js` |
| Studio | `GET /api/studio/showcase/:slug` · `GET /api/studio/mine` · `GET /api/studio/payouts.csv?lang=&from=&to=` · `POST /api/studio/characters` · `POST /api/studio/characters/:id/products` · `PUT /api/studio/products/:id` · `GET /api/character-image/:id` | `studio.js` |
| 공개 지표 | `GET /api/stats` (로그인 없음) | `stats.js` |

- `payouts.csv`: 로그인한 지갑의 정산 영수증. paid 주문의 지급 행 중 **그 지갑이 직접 받은 행만** 들어간다(내 캐릭터의 owner·original 행, 남의 캐릭터에서 받은 co·voice 행). 같은 주문의 다른 사람 행과 플랫폼 500 bps 행은 넣지 않는다(플랫폼 지갑으로 로그인해도 머리줄만). `amount_tusdc`(주문 전체)와 `share_bps`로 내 몫이 맞는지 보고, `tx_signature`로 체인과 맞춰 본다. 열은 `paid_at_utc, paid_at_kst, order_id, character, product_id, product_title, amount_tusdc, role, share_bps, payout_tusdc, recipient_wallet, tx_signature, explorer_url`이고 금액은 소수 6자리 문자열이다. UTF-8 BOM, CRLF, RFC 4180 따옴표, `= + - @`로 시작하는 칸 앞에 `'`. `from`·`to`는 KST 날짜(양 끝 포함), 틀리면 400 `bad_date`·`bad_range`. `no-store`.
- `stats`: `{cluster:'devnet', paidOrders, volumeUnits, creatorPayoutUnits, creators, products, latest:[{signature, explorer, paidAt}]}`. paid + 영수증이 있는 주문만 세고 시험 거래도 그대로 센다. 창작자 지급과 창작자 수는 플랫폼 행(`cr_platform`)을 뺀다. 지갑 주소·주문 id·구매자는 내보내지 않는다. `Cache-Control: public, max-age=60`, Worker 안에서도 10초 보관한다.

## D1

스키마는 `migrations/0001_init.sql`과 `0002_personal.sql`(이름 보이스 주문 표)이다. 돈은 언제나 정수 units(소수점 6자리, 10 tUSDC = 10000000)이고 시각은 unix 밀리초다.

| 표 | 담는 것 |
|---|---|
| `users` | 지갑, 하루 구매 한도(기본 20 tUSDC) |
| `creators` | 받는 사람: 이름·지갑·역할. 솔루미는 데모 시험 지갑 3개(원작자·음성 제작자·플랫폼) |
| `characters` | slug, 이름(ko/en/ja), 세계관·성격·말투, 목소리 키, 렌더러(`frames`·`static`), 그림 위치, `listed`(Explore 공개 여부) |
| `products` | 캐릭터의 상품: 종류·제목·설명(3개 언어)·가격·미리보기·원본 파일 목록·판매 여부 |
| `revenue_splits` | 상품별 배분 bps. 합 10000, 플랫폼 행 500 고정(코드 `validateSplits`가 확인) |
| `conversations` · `messages` | 대화 기록. 방문자 하루 해시 또는 로그인한 지갑 기준 |
| `orders` | 주문: 금액, 상태, 메시지 해시, 서버가 만든 거래, 서명, 블록해시 수명, 만료 시각 |
| `personal_orders` | 이름 보이스 주문마다: 이름·상황·언어, 이름을 넣은 고정 문장, 만들기 상태(`pending`·`ready`·`failed`)·시도 횟수·KV 키 |
| `payment_receipts` | 체인에서 다시 읽어 확인한 결과(slot, 시각, 확인 내용) |
| `payouts` | paid 주문에서 받는 사람별로 실제 나간 금액과 도착 계정 |
| `collections` | 지갑이 가진 상품(지갑·상품당 1개) |
| `nonces` | 로그인 nonce(한 번 쓰면 지움) |
| `usage` | 날짜·키별 횟수(대화·목소리·받기·등록 상한) |

지갑·상품당 열린 주문(`created`·`submitted`)은 하나뿐이다. 부분 유일 인덱스 `orders_one_open`이 DB에서 한 번 더 막는다.

캐릭터와 상품은 코드에 없다. 솔루미는 `seed/solumi.json`을 `scripts/seed-sql.mjs`로 넣고, 등록 캐릭터는 마법사가 넣는다.

## KV

| 키 | 내용 | 누가 받나 |
|---|---|---|
| `files/<상품 id>/<파일>` | 유료 원본(mp3·jpg·png). 솔루미 것은 `scripts/put-files.mjs`, 등록 캐릭터 것은 Studio 업로드 | 그 상품을 가진 지갑과 캐릭터 주인만 |
| `chars/<캐릭터 id>/image` | 마법사로 올린 캐릭터 그림 | 누구나(`/api/character-image/:id`) |

- 파일 응답에는 `content-security-policy: sandbox; default-src 'none'`과 `x-content-type-options: nosniff`가 붙는다.
- 오디오·래스터 그림·pdf·zip·txt만 그 형식으로 보낸다. 그 밖은 `attachment` + `application/octet-stream`이다.
- 업로드는 확장자, 밝힌 형식, 첫 바이트가 모두 png·jpeg·webp일 때만 받는다. 저장 형식과 파일 이름은 서버가 정한다.

## 로그인과 세션

1. `POST /api/auth/nonce {wallet}` → SIWS 형식 메시지(빈 줄 포함 11줄, `Chain ID: devnet`). nonce는 5분, 한 번만 쓴다.
2. 지갑이 그 메시지에 서명한다. 메시지에 "돈을 옮기지 않는다"는 문장이 들어 있다.
3. `POST /api/auth/verify` → 서버가 저장한 nonce로 메시지를 다시 만들어 글자 그대로 같은지, 서명이 맞는지 본다.
4. 맞으면 `sl_sess` 쿠키를 준다. 값은 `지갑.만료시각`과 그 HMAC-SHA256(`SESSION_SECRET`)이다. 7일, `HttpOnly`, `SameSite=Lax`, https에서는 `Secure`.

주문·받기·보관함·Studio 쓰기는 이 쿠키의 지갑으로만 한다.

## 대화

`POST /api/chat`(`src/worker/chat.js`)이 처리한다.

- 시스템 프롬프트는 D1의 캐릭터 설정(세계관·성격·말투)과 그 캐릭터의 판매 중 상품 목록으로 만든다.
- 모델은 DGrid의 `anthropic/claude-haiku-5.5`다. 답은 최대 320토큰이고 글 스트림으로 내려간다.
- 모델이 낼 수 있는 표시는 두 가지뿐이다. `cardFilter`가 표시가 여러 조각으로 쪼개져 와도 맞게 거른다.
  - `[[card:<id>]]`: 이 캐릭터의 판매 중 상품 id일 때만 남는다. 답 하나에 1개까지다. 다른 캐릭터의 id나 없는 id는 지운다.
  - `[[mood:happy|surprised|thanks|thinking]]`: 렌더러 표정·자세에 쓴다.
- 화면은 카드의 가격·제목을 언제나 D1 값(`GET /api/characters/:slug`)으로 그린다. 모델이 쓴 숫자를 카드에 쓰지 않는다.
- 사용자 말과 캐릭터 답(표시 지운 글)을 `conversations`·`messages`에 남긴다. 호감도나 관계 점수는 어디에도 없다.
- 모델 호출이 실패하거나 끊기면 언어별 사과 문장을 낸다.
- 답은 한국어·영어·일본어로만 한다. 팬의 말이 셋 밖 언어(중국어 등)거나 언어를 가리기 어려우면 요청의 `lang`(방문자 언어)으로 답한다. 한자만 있는 글은 일본어로 단정하지 않고 대화의 언어를 따른다.

## 목소리

`src/worker/voice.js`가 처리한다.

- **받아쓰기** `POST /api/stt`: 녹음(webm·mp4, 1.5MB 이하)을 ElevenLabs `scribe_v3`로 보낸다. Scribe가 알아낸 언어(ISO 639-3, 예 `jpn`)를 2글자로 바꿔 대화에 넘긴다.
- 방은 `?hint=ko|en|ja`로 지금 대화의 언어(직전 사용자 말의 언어, 없으면 화면 언어)를 함께 보낸다. Scribe가 셋 밖 언어를 말하거나, 힌트와 다른 언어를 확률 0.5 미만으로 말하거나, 짧은 말(단어 시각으로 2초 이하, 또는 3단어 이하, R43)을 힌트와 다른 언어로 말하면 `language_code`에 힌트를 넣어 한 번만 다시 받아 적는다(사용 한도 1회 더, 이유는 `readAgainWhy` 한 곳에서 정한다). 돌려주는 언어는 언제나 ko·en·ja 중 하나다(확률이 낮아 다시 받아 적었으면 그 글의 글자로 정하고, 짧은 말·셋 밖 언어였거나 글자로 알 수 없으면 힌트).
- **목소리** `POST /api/tts`: 문장 하나(400자 이하)를 `with-timestamps`로 받는다. 글자마다 시작·끝 시각이 함께 와서 자막과 립싱크에 쓴다.
- 모델은 `eleven_v4_turbo` → `eleven_v3` → `eleven_flash_v2_5` 순서로 시도한다. 실패하거나 글자 시각이 없으면 다음으로 넘어간다. 시간 제한은 8 / 12 / 8초다.
- 순서의 근거는 Task I9의 실제 호출 비교(12-07, 같은 목소리 ID, 언어당 2회)다. 같은 표(mp3 길이 · 발음 비교 포함)를 [TEST-RESULTS.md](TEST-RESULTS.md) "요약"에 옮겨 두었다.

| 언어 | eleven_v4_turbo 응답 | eleven_v3 응답 |
|---|---|---|
| ko | 4135ms(첫 호출) / 1320ms | 3558 / 3520ms |
| en | 930 / 976ms | 3154 / 2636ms |
| ja | 1283 / 1179ms | 3997 / 3276ms |

- Task I9 실서버 e2e(로컬 `wrangler dev`)에서 대화 답의 첫 문장 목소리는 1.10초(`eleven_v4_turbo`, 서버 로그)에 왔다.
- 목소리는 플랫폼 기본 목소리 1개다. 등록 캐릭터도 같은 목소리를 쓴다(`voice_key = 'default'`만 허용).
- **이름 보이스**(`src/worker/personal.js`, Task F1): 결제 전에 받은 이름(글자와 가운데 띄어쓰기 1개, 12자 이하, 금칙어 목록)을 고정 문장 9개(상황 3 × 언어 3) 중 하나에 끼운다. 구매자의 글이 목소리로 바로 가는 길은 없다. paid가 기록되면 waitUntil로 같은 모델 순서(`synthesize`, 25초 안)로 mp3를 만들어 KV `files/solumi_name_voice/<주문 id>.mp3`에 둔다. 보관함·파일 요청이 실패한 것이나 끊긴 것(90초 넘게 pending)을 다시 시작한다(D1 조건부 UPDATE로 한 번에 하나, 주문당 3번, `/api/tts` 하루 한도와 별개). 파일은 그 주문의 지갑만 받는다. 하루에 팔리는 수는 `NAME_VOICE_PER_DAY`(기본 30, 아래 "상한")까지다.

방 화면(`src/web/room/speech.js`)은 대화 스트림을 문장 단위로 잘라 문장마다 `/api/tts`를 부르고, 받은 순서대로 재생하며 같은 문장을 자막으로 띄운다.
자막은 그 문장의 소리가 실제로 나기 시작할 때 붙는다(`playing` 뒤 재생 위치가 mp3의 첫 소리에 닿을 때. 목소리 파일 앞 30~80ms는 거의 조용하다). 1.5초 안에 소리가 안 나면 그냥 붙고, 자동재생이 막히거나 재생 오류가 나면 바로 붙는다.
소리를 끄거나 목소리가 안 되면 자막만 나온다. 마이크가 막히면 빨간 안내를 띄우고 글 입력으로 계속한다.

## 캐릭터 렌더러

방·랜딩·등록 캐릭터가 같은 인터페이스(`src/web/avatar/renderer.js`)를 쓴다. Live2D 모델이 생기면 이 구현만 바꾸면 된다.

| 종류 | 누가 | 하는 일 |
|---|---|---|
| `frames` | 솔루미 | 대기 컷을 층(방·뒷머리·몸통·머리·앞으로 늘어진 옆머리 다발·칼라)으로 나눈 아틀라스 한 장(`public/img/solumi/upper_body.webp` + `manifest.json`의 `torsoRig`, `tk-torso.js`). 방 층은 변환 없이 그려 배경이 움직이지 않는다(창문 0 px). 몸통은 숨·무게 이동, 머리는 고개 기울기·끄덕, 옆머리 다발은 위는 머리·아래는 몸통을 따라 휜다. 입·눈은 원화에서 만든 컷(JPEG 1024)에서 잘라 머리 층 안에만 얹는다(립싱크·깜빡임·웃음·놀람). 잘라 쓰는 사각형만 무손실로 모은 패치 시트(`patches.webp`, `manifest.json`의 `patchSheet`)에서 받는다. 듣기는 몸을 기울이고, 생각은 고개를 갸웃하고 시선을 옮긴다. 인사·감사는 포즈 컷 대신 손 없이 끄덕·숙이는 몸짓이다. 아틀라스를 받기 전과 동작 줄이기 설정에서는 대기 컷 한 장 + 입·눈이다 |
| `static` | 등록 캐릭터 | 그림 1장. 아래쪽 기준 1.2% 세로로 늘었다 줄며 4.2초 주기로 숨쉰다. 말할 때는 기본 목소리와 자막이 나오고, 입은 움직이지 않는다 |

방에 들어갈 때의 순서(Task NET, 2026-12-08):

1. 주소가 `#/room/…`이면 `public/index.html`이 `app.js`보다 먼저 로딩 화면을 띄운다. 인라인 CSS · 스크립트와 미니어처 솔루미(`img/solumi/mini.webp`, data URI)로 그린다. 다른 캐릭터는 그림 없이 문구와 진행률만 보인다.
2. `app.js`가 오면 방(`src/web/room/loading.js`)이 그 화면을 이어받는다. 앱 안에서 방으로 옮길 때는 0.25초 안에 준비되지 않으면 같은 화면을 띄운다. 방 안에서 언어를 바꿀 때(같은 방문)는 띄우지 않고, 상품 줄 · 대화 얼굴 · 방 배경도 바로 다시 그린다. 단계 · 그림 목록 · 받은 바이트 소식이 15초 없으면 화면은 100% 없이 빠지고 방을 그대로 보인다.
3. 첫 그림은 쉬는 컷(`idle.jpg`) 하나만 기다린다. 진행률은 실제로 받은 바이트로 센다. 캐릭터 정보와 `manifest.json`을 받은 단계, 첫 그림 파일의 받은 몫(`content-length` 기준)을 더한다. 숫자는 줄지 않고, 100%는 첫 프레임을 캔버스에 그린 순간이다. 그 뒤 0.25초 동안 흐려지다가 DOM에서 빠진다.
4. 빠른 망(`navigator.connection` 4g · 모름)에서는 아틀라스를 쉬는 컷과 함께 낮은 우선순위로 받는다. 로딩 화면은 리그를 최대 1.2초 더 기다린다. 그래서 첫 프레임이 이미 리그다. 다만 0.3초 동안 아틀라스 + 패치 시트가 들어오는 속도를 보고 남은 바이트가 제때(여유 1.5배) 못 오면 기다리지 않는다(`renderer.waitRig`, 좁은 4g). 느린 망(2g · 3g)에서는 쉬는 컷 → 패치 시트(입 · 눈) → 아틀라스 순서다. 데이터 절약 모드에서는 아틀라스를 받지 않는다. 리그가 늦게 붙어도 쉬는 프레임 = 원화(최대 차 2)라 바뀜이 보이지 않는다.
5. 첫 프레임 뒤에는 대화의 얼굴 아이콘을 받는다. 상품 줄 그림(약 1.2 MB)과 흐린 방 배경(`room.jpg`)은 입 · 눈 그림과 아틀라스가 다 온 뒤에 받는다. 그래서 느린 망의 줄은 쉬는 컷 → 패치 시트 → 아틀라스 → 상품 그림 · 방 배경 순서다(R61/R63: 아틀라스 먼저 — 컨트롤러가 NET 리뷰 r3 뒤 받아들임). 아틀라스가 줄을 혼자 써서 Fast 3G에서 리그가 약 7.6초 빨리 붙고(약 21.5초), 상품 그림은 약 9.7초 늦게 다 보인다(약 29.7초). 기다림은 첫 프레임 뒤 최대 30초다(아틀라스를 안 받거나 리그를 그리지 않는 동작 줄이기 · 데이터 절약이면 입 · 눈만, 최대 15초).

두 렌더러 모두 무대에 "2D 원화 애니메이션 · Live2D 아님" 꼬리표를 고정으로 붙인다. 엔진 파일(`tk-*.js`)은 다른 프로젝트에서 복사했다([REUSE.md](REUSE.md)). 복사본에 WebGL 그물망 코드(`tk-puppet.js`)가 남아 있지만 지금 Solive 캐릭터는 아무도 쓰지 않는다(솔루미는 부품 아틀라스, 등록 캐릭터는 `static`).

## 지갑

`src/web/wallet/`가 처리한다.

- **데모 지갑**(`demo.js`): devnet 전용 키를 그 브라우저 localStorage에만 둔다.
  - 서명 전에 거래를 풀어 본다. 허용하는 명령은 이 지갑에서 나가는 `transferChecked`, 이 지갑이 rent를 내지 않는 토큰 계정 만들기, 메모, compute budget뿐이다.
  - 주문 응답의 받는 사람·금액과 거래 내용이 정확히 같아야 확인 시트를 띄운다. 다르면 `tx_mismatch`로 거절한다.
  - "지갑 지우기"가 있다.
- **Wallet Standard 지갑**(`standard.js`): `standard:connect`·`solana:signTransaction`·`solana:signMessage`를 모두 가진 지갑만 목록에 나온다. 서명할 때 `solana:devnet`을 넘긴다.
- 두 지갑 모두 서명만 한다. 거래를 체인에 보내는 것은 서버다.

## 상한

비용과 남용을 막는 하루 상한이다. 이름 보이스 줄 말고는 모두 `usage` 표에 센다. 이름 보이스는 `orders`에서 오늘(KST) paid가 된 주문 수를 센다.

| 무엇 | 하나당 | 사이트 전체 | 날짜 기준 |
|---|---|---|---|
| 대화 | 방문자당 40 | 2000 | UTC |
| 목소리(TTS) | 방문자당 60 | 3000 | UTC |
| 받아쓰기(STT) | 방문자당 40 | 2000 | UTC |
| test USDC 받기(20 tUSDC) | 지갑당 1 · 방문자(같은 네트워크)당 3 | 100 | KST |
| 캐릭터 등록 | 지갑당 3 | 없음 | KST |
| 상품 등록 | 지갑당 12 | 없음 | KST |
| 받는 사람 토큰 계정 만드는 거래(플랫폼 SOL 부담) | 지갑당 12 | 100 | KST |
| 이름 보이스(맞춤 보이스) 주문 — paid가 된 것 | 없음 | 30 | KST |

- 방문자는 IP 대신 하루마다 바뀌는 해시로 센다([PRIVACY.md](PRIVACY.md)).
- 받기의 방문자당 3과 사이트 100은 `wrangler.toml` `[vars]`의 `FAUCET_PER_VISITOR`·`FAUCET_SITE_PER_DAY`다(정수만 쓴다. 1보다 작은 정수는 1, 1000보다 큰 정수는 1000이 되고, 없거나 정수가 아니면 3·100이다. 그래서 `"0"`으로 받기를 끌 수는 없다). 같은 네트워크(IP)에서는 지갑을 바꿔도 하루 3번이다. 데모 날 행사장 Wi-Fi처럼 한 IP를 여럿이 쓰면 `FAUCET_PER_VISITOR`를 올리고 `npm run deploy`로 다시 배포한다.
- 이름 보이스 사이트 30은 `wrangler.toml` `[vars]`의 `NAME_VOICE_PER_DAY`다(판정 R47, 읽는 법은 받기 상한과 같다: 정수 1~1000, 없거나 정수가 아니면 30). `usage` 표가 아니라 `orders`에서 오늘(KST 0시 뒤) paid가 된 이름 보이스 주문 수를 센다(`personal.js` `checkDailyCap`). 결제마다 ElevenLabs 목소리를 한 번 만들고 devnet 토큰은 받기로 다시 채울 수 있어서 둔다. 오늘 paid가 된 이름 보이스 주문이 상한에 닿으면 새 주문을 결제 전에 429 `name_voice_daily_limit`로 막는다([PAYMENTS.md](PAYMENTS.md)). 데모 날에는 31번째부터 살 수 없으니, 리허설·시연으로 많이 팔 것 같으면 값을 올리고 `npm run deploy`로 다시 배포한다.
- 날짜와 상관없이 캐릭터 하나에 상품은 6개까지다.

## devnet RPC

- 공용 `api.devnet.solana.com`은 `CF-Worker` 머리글이 붙은 요청에 HTTP 403을 준다. workerd는 모든 바깥 요청에 이 머리글을 붙인다. 그래서 배포본과 `wrangler dev` 모두 Workers 요청을 받는 RPC 주소가 필요하다.
- 이 프로젝트는 Helius devnet 주소를 `RPC_URL` 비밀 값으로 쓴다. 로컬은 `.dev.vars`, 배포본은 Worker secret이다.
- 이 컴퓨터에서 도는 Node 스크립트(`devnet-setup`, `e2e-pay --direct`)는 공용 RPC로도 된다.
- 다른 길은 로컬 전용 중계 `scripts/dev-rpc-proxy.mjs`다.
