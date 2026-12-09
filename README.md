# Solive

> Bring Characters to Life.

**Live demo (Solana devnet):** https://solive.pokkilab.workers.dev ·
**Pitch deck (PDF, 한국어):** [docs/pitch/Solive-소개서.pdf](docs/pitch/Solive-%EC%86%8C%EA%B0%9C%EC%84%9C.pdf)

Solive lets a character IP run its own store. A fan talks to the character by voice or text in Korean, English or
Japanese. The character suggests digital goods from the creator's real catalog, and the fan pays with a test SPL token
on Solana devnet. Each payment is split inside one transaction. Solumi's sales go 70% to the original creator, 25% to
the voice and content creator and 5% to the platform; a registered character sets its own co-creator share, and the
platform's 5% is fixed. The server reads the transaction back from the chain and checks it before it shows
"purchased". Any creator can register a character and sell image sets the same way. Built for the 2026 Busan
Blockchain Hackathon, Track 02 Solana Venture. Devnet only: there is no mainnet payment code.

Demo (devnet): https://solive.pokkilab.workers.dev (first deployed 2026-12-07 and redeployed several times since; the
live version is `a60369a2` from 2026-12-09). The landing, room, collection and wizard e2e passed on the first deploy,
and each redeploy re-checked page loads and what it changed. As of 2026-12-08 the deployed site has six paid devnet
purchases (34 tUSDC in total) — see [docs/TEST-RESULTS.md](docs/TEST-RESULTS.md).

---

## 무엇인가

캐릭터 IP를 가진 창작자가 해외 팬과 대화하고, 디지털 콘텐츠를 팔고, 함께 만든 사람끼리 수익을 자동으로 나누게 하는 서비스다.
첫 캐릭터는 **솔루미**(Solumi · ソルミ)다. 솔루미는 이 구조를 보여 주는 레퍼런스 IP다.

- 팬: 캐릭터 방에서 말로 대화하고, 대화 중에 나온 상품 카드로 산다. 산 것은 My Collection에서 듣고 받는다.
- 창작자: Creator Studio에서 캐릭터를 등록하고, 상품·가격·공동 제작자 몫을 정하고, 판매와 정산을 본다.
- 결제: Solana devnet의 시험 토큰 `test USDC · devnet`(tUSDC)으로만 한다. 실제 돈은 쓰지 않는다.

설계 결정은 [docs/DESIGN.md](docs/DESIGN.md)에 있다.

## 구현된 것과 안 된 것

| 항목 | 지금 상태 |
|---|---|
| 솔루미 방 | 된다. 대기 컷을 방·몸통·머리·머리카락 층으로 나눈 부품 그림(아틀라스) 한 장으로 움직인다. 방 배경은 움직이지 않고(창문 0 px), 몸통은 숨쉬고, 고개는 기울고 끄덕이며, 앞으로 늘어진 옆머리 다발은 위는 고개·아래는 몸통을 따라 휜다. 입·눈은 원화에서 만든 컷을 잘라 머리 위에 얹어 깜빡임·립싱크·웃음·놀람을 한다. 인사·감사는 손 없이 끄덕이고 고개 숙이는 몸짓이다 |
| 캐릭터 움직임 방식 | **Live2D 아님.** 2D 원화 애니메이션이다. 무대에 "2D 원화 애니메이션 · Live2D 아님" 꼬리표가 붙는다. 렌더러 인터페이스 뒤에 있어 Live2D 구현으로 바꿀 자리는 있다 |
| 음성 대화 | 된다. 받아쓰기(ElevenLabs Scribe) → 대화(DGrid, Claude Haiku 5.5) → 목소리(ElevenLabs, 글자 시각 포함). 마이크가 막히면 글 입력으로 계속한다 |
| 언어 | 화면·대화 모두 한·영·일. 화면 기본값은 브라우저 언어, 캐릭터는 사용자가 쓴 언어로 답한다. 셋 밖 언어(중국어 등)로 말하면 대화 중이던 언어로 답한다 |
| 상품 카드 | 된다. 모델은 `[[card:<id>]]` 표시만 내고, 서버가 그 캐릭터의 판매 중 상품 id만 남긴다. 가격·이름은 언제나 D1 값이다 |
| 솔루미 굿즈 | 10종, 2~10 tUSDC. 음성팩 3(겨울 10·모닝콜 6·생일 축하 4), 이름 불러 주는 보이스 5(주문 제작), 배경화면 2(프리미엄 3·겨울밤 3), 일러스트 컬렉션 2(스페셜 5·별빛 4), 스티커 팩·프로필 아이콘 각 2 tUSDC. 모두 다운로드 콘텐츠이고 배분은 같다. 12-07에 6종, 12-08에 이름 보이스를 더했다 |
| 이름 보이스 | 결제 전에 부를 이름·상황(생일·응원·굿나잇)·언어를 넣으면, 결제 뒤 솔루미 목소리로 그 이름을 부르는 메시지를 만들어 보관함에 넣는다. 문장은 정해 둔 9개뿐이고 이름만 끼운다. 주문마다 새로 만들어 다시 살 수 있다 |
| devnet 결제와 배분 | 된다. 한 거래 안에서 나뉜다. 솔루미 상품은 70 / 25 / 5, 등록 캐릭터는 창작자가 정한 공동 제작자 몫 + 플랫폼 5% 고정이다. 서버가 체인에서 다시 읽어 확인한 뒤에만 "구매 완료"를 띄운다. [docs/PAYMENTS.md](docs/PAYMENTS.md) |
| 메인넷 | **없다.** devnet tUSDC만 쓴다. 설정 코드가 devnet이 아닌 cluster와 호스트 이름에 mainnet이 든 RPC 주소를 거절한다. `devnet-setup`은 보내기 전에 genesis hash로 devnet인지 확인한다 |
| 하루 구매 한도 | **서버·화면 한도 (온체인 강제 아님).** 기본 20 tUSDC. 한도를 바꾸는 화면은 없고 API(`PUT /api/me/limit`)만 있다 |
| 보관함 | 된다. 산 지갑만 원본 파일을 받는다. 음성팩 재생, 배경화면·그림 받기, Explorer 영수증 |
| Creator Studio | 된다. 솔루미 탭은 읽기 전용 쇼케이스(devnet 실거래 정산), "내 캐릭터" 탭은 가격·판매 여부·공동 제작자 몫을 고친다 |
| 정산 내보내기 | 된다. "내 캐릭터" 탭의 "정산 내보내기(CSV)"가 지급 행마다 금액(소수 6자리)·역할·몫·받은 지갑·거래 서명·Explorer 링크를 담은 CSV를 내려 준다(`GET /api/studio/payouts.csv`). 내 지갑이 받은 지급 행만 들어 있다(같은 주문의 공동 제작자·플랫폼 행은 없다). 캐릭터가 없는 공동 제작자도 "내 캐릭터" 탭 빈 화면의 같은 링크로 받는다. 기간은 화면이 아니라 주소의 `?from=&to=`로만 고른다. 엑셀에서 한글이 깨지지 않고, 수식처럼 보이는 칸은 글자로 연다. 솔루미 쇼케이스 탭에는 내보내기가 없다 |
| 공개 지표 | 된다. 랜딩 첫 화면 아래 한 줄에 devnet 결제 수·창작자 지급 합계·최근 거래 Explorer 링크를 보여 준다(`GET /api/stats`). 숫자는 실제 값 그대로이고 시험 거래도 들어 있다. 불러오지 못하면 줄을 숨긴다 |
| 등록 마법사 | 된다. 7단계로 등록하면 대화와 devnet 판매가 실제로 된다 |
| 등록 캐릭터의 움직임 | 그림 1장 + 숨쉬기 + 자막뿐이다. 입·표정·자세는 움직이지 않는다. 목소리는 플랫폼 기본 목소리 1개(솔루미와 같은 목소리)다 |
| 검수 | **검수 도구 없음.** 등록 캐릭터는 링크로만 공개된다. Explore 목록에는 검수된 캐릭터(지금은 솔루미)만 나온다 |
| 호감도·관계 점수 | **없다.** 결제 금액이 캐릭터 반응에 영향을 주지 않게 하려고 아예 만들지 않았다 |
| 환불 | 실제 환불 거래는 없다(devnet 시험 결제). 보관함의 전달 실패 안내에 환불 정책 문구가 있다. 문의 창구는 아직 정하지 않았다 |
| 지갑 | 브라우저 데모 지갑과 Wallet Standard 지갑(Phantom 등)을 지원한다. **실제 Phantom 확장으로는 시험하지 않았다.** 데모 지갑과 가짜 Standard 지갑으로만 확인했다. 확장 지갑이 답하지 않으면 120초 뒤 "지갑에서 답이 오지 않았어요. 지갑 창을 확인하고 다시 해 주세요."가 나온다 |
| 스스로 방송하는 지갑 | 지원 범위 밖이다. 우리 지갑 계층은 `signTransaction`만 쓴다. 서명하면서 직접 체인에 보내는 지갑은 한계가 있다(PAYMENTS.md "한계") |
| 배포 | 됐다. https://solive.pokkilab.workers.dev (devnet). 12-07에 처음 배포했고 12-09까지 여러 번 다시 배포했다(지금 버전 `a60369a2`). 첫 배포에서 랜딩·방·보관함·마법사 e2e가 통과했고, 다시 배포할 때마다 화면 로드와 바뀐 부분을 확인했다. 배포본 paid 거래는 6건(합계 34 tUSDC, 12-08 기준)이다. [docs/TEST-RESULTS.md](docs/TEST-RESULTS.md) "배포본"·"재배포" |
| 만들지 않은 것 | NFT, 투자용 자체 토큰, 다중 캐릭터 마켓 고도화, 기업용 분석, 개인화 기억 |

## 화면

| 주소 | 화면 |
|---|---|
| `#/` | 랜딩 |
| `#/explore` | Explore (검수된 캐릭터 목록) |
| `#/room/solumi` | 캐릭터 방. 등록 캐릭터는 `#/room/<slug>` |
| `#/collection` | My Collection |
| `#/studio` | Creator Studio |
| `#/studio/new` | 새 캐릭터 등록 마법사 |

스크린숏: [방](docs/screens/room-desktop.png) · [방 모바일](docs/screens/room-mobile.png) · [Studio](docs/screens/studio-desktop.png) · [마법사](docs/screens/wizard-desktop.png) · [랜딩](docs/screens/landing-desktop.png) · [Explore](docs/screens/explore-desktop.png)

## 폴더

```
src/worker/      Cloudflare Worker (/api/*): 주문·결제·로그인·대화·목소리·보관함·Studio
src/worker/solana/  거래 만들기(pay.js) · 체인 검증(verify.js) · devnet 설정(config.js)
src/web/         브라우저 화면 (순수 JS, esbuild 번들 → public/app.js)
src/shared/      서버·화면이 같이 쓰는 돈 계산·배분 규칙·문구
public/          정적 파일 (솔루미 그림, 상품 미리보기, 로고)
migrations/      D1 스키마
seed/            솔루미 캐릭터·상품·배분 시드, 공개 주소(addresses.json)
scripts/         devnet 준비, 시드 SQL, KV 업로드, 실거래 시험, 그림·음성 만들기
test/            단위 시험(node --test), test/e2e/ 브라우저 시험
assets-private/  유료 원본 파일 (git 제외, 저장소에 없음)
```

## 로컬에서 실행

Node 22.13 이상이 필요하다. 로컬 실행(`--local`)에는 Cloudflare 로그인이 필요 없다. 로그인은 배포(원격 D1·KV·secret)에만 필요하다.

```sh
npm i

# 1. devnet 키·tUSDC mint·토큰 계정. 키는 .dev.vars(git 제외)에 쓰고 값은 출력하지 않는다.
#    플랫폼 주소에 devnet SOL이 있어야 한다. 공용 airdrop은 막혀 있어 faucet.solana.com에서 받는다.
node scripts/devnet-setup.mjs            # --dry-run 이면 보내지도 쓰지도 않는다
#    공개 클론에는 .dev.vars 가 없어 이 명령이 멈춘다(exit 3). 그때는 --new-platform 으로 돌린다. 새 키를 .dev.vars 에
#    쓰고 SOL 을 기다리며 멈춘다(exit 2). 출력된 주소로 faucet SOL 을 받은 뒤 다시 돌리면 새 mint 를 만들고
#    seed/addresses.json 과 wrangler.toml 의 주소를 바꾼다.

# 2. 로컬 D1 스키마와 시드
npm run db:local && npm run seed:local

# 3. 유료 원본을 로컬 KV에 (assets-private/ 가 있어야 한다)
node scripts/put-files.mjs --local

# 4. 화면 번들과 Worker
npm run build
npm run dev                              # http://localhost:4400
```

- 키 없이(`.dev.vars` 없이) 띄우면 랜딩·Explore·방 둘러보기·Studio 보기는 된다. 로그인·대화·결제 API는 503 `not_configured`를 낸다. 바로 써 보려면 배포본을 쓰면 된다.
- `devnet-setup`은 상위 폴더의 `.env`에서 DGrid·ElevenLabs 키를 `.dev.vars`로 복사한다. 그 파일이 없으면 [.env.example](.env.example)의 이름대로 `.dev.vars`에 직접 넣는다.
- **devnet RPC:** 공용 `api.devnet.solana.com`은 Worker가 보내는 요청(`CF-Worker` 머리글)을 HTTP 403으로 막는다. `wrangler dev`도 같다. `.dev.vars`에 Workers 요청을 받는 devnet RPC 주소를 `RPC_URL`로 넣는다(예: Helius devnet). 키가 든 주소라 비밀로 다룬다. 대안으로 `node scripts/dev-rpc-proxy.mjs`(이 컴퓨터에서만 쓰는 중계)를 켜고 `--var RPC_URL:http://127.0.0.1:<포트>`로 띄운다.
- 포트를 바꾸면 상태 폴더도 따로 쓴다: `SOLIVE_STATE=.wrangler/state-4401 npm run db:local`, `node scripts/put-files.mjs --local --persist-to .wrangler/state-4401`.
- `assets-private/`는 저장소에 없다. 음성팩은 `scripts/voicepack.mjs`(ElevenLabs), 그림은 `scripts/products/`(Codex 이미지 생성)로 다시 만들 수 있지만 같은 그림이 나오지는 않는다.

## 시험

```sh
npm test                                  # = node --test test/  (네트워크 없음, 가짜 rpc·가짜 D1)
node --test test/no-secrets.test.mjs      # public/ 과 번들에 .dev.vars 값이 없는지
node scripts/e2e-pay.mjs --direct         # devnet 실거래 1건 (데모 구매자 키, SOL·tUSDC 씀, test/fixtures/paid-tx.json 을 다시 씀)
```

공개 저장소에는 유료 원본(`assets-private/`)과 `.dev.vars`가 없다. 그래서 클론에서는 이 둘을 읽는 시험 8개(`products-files` 6개, `no-secrets` 2개)를 건너뛰고(skip) 나머지는 그대로 돈다.

브라우저 시험(`test/e2e/*.spec.mjs`)은 헤드리스 Chrome과 playwright-core를 쓴다. playwright-core는 이 프로젝트 의존성에 없어서 경로를 준다.

```sh
export PLAYWRIGHT_CORE=<playwright-core 폴더>/index.mjs
export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

npm run build
node --test test/e2e/room.spec.mjs                                   # BASE 없음 → 대역 API로 (유료 호출 없음)
BASE=http://127.0.0.1:4400 node --test --test-timeout=300000 test/e2e/room.spec.mjs   # 실서버
```

- 브라우저 시험은 스크린숏을 `docs/screens/`에 저장한다(README가 링크하는 그림을 덮어쓴다). 저장소 그림을 그대로 두려면 `SHOTS_DIR=<임시 폴더>`를 준다.
- `room.spec`·`collection.spec`는 `BASE`가 없으면 대역 API(`test/e2e/helpers/`)를 띄운다. `BASE`를 주면 그 서버(`wrangler dev`)에 붙는다.
- `landing.spec`·`wizard.spec`은 실서버 전용이다. `BASE`가 없으면 각각 `http://127.0.0.1:4404`, `http://127.0.0.1:4403`에 붙는다. `landing.spec`은 읽기만 하고, `wizard.spec`은 devnet 거래를 만들어 플랫폼 SOL을 쓴다.
- 실서버로 돌리면 DGrid·ElevenLabs 호출과 devnet 거래가 실제로 생긴다(`landing.spec`은 빼고).
- `room.spec`의 `E2E_STORAGE_OUT=<파일>`은 산 브라우저 상태를 남기고, `collection.spec`의 `E2E_STORAGE_STATE=<파일>`이 그것을 쓴다.
- 실제로 돌린 시험과 devnet 서명은 [docs/TEST-RESULTS.md](docs/TEST-RESULTS.md)에 있다.

## 배포

2026-12-07에 아래 순서 그대로 처음 배포했다: https://solive.pokkilab.workers.dev (D1 `solive`, KV `FILES`, secret 7개).
첫 배포에서 랜딩 · 방 · 보관함 · 마법사 e2e가 통과했다(31 통과 · 7 대역 전용 건너뜀). 그 뒤 12-09까지 코드를 여러 번 다시
배포했고(지금 버전 `a60369a2`), 배포본 paid 거래는 6건이다.
실행한 명령과 서명은 [docs/TEST-RESULTS.md](docs/TEST-RESULTS.md) "배포본"에 있다. 코드만 바뀌었으면 5단계만 다시 한다
(시드·유료 원본이 바뀌면 3단계도, 키가 바뀌면 그 secret만 4단계로).

1. 원격 자원: `npx wrangler d1 create solive`, `npx wrangler kv namespace create FILES`. 나온 id를 `wrangler.toml`의 `database_id`와 KV `id`에 넣는다(지금 파일에는 배포본 id가 이미 들어 있다).
2. `wrangler.toml` `[vars]`의 `RPC_URL` 줄을 뺀다. 같은 이름의 secret과 충돌하기 때문이다(이미 뺐다).
3. `npm run db:remote && npm run seed:remote && node scripts/put-files.mjs --remote`
4. Worker secret 7개를 넣는다. 값은 파일에서 stdin으로 넘기고 화면에 찍지 않는다.
   - `PLATFORM_SECRET` 플랫폼 키(수수료 납부·tUSDC 발행·5% 수령)
   - `SESSION_SECRET` 로그인 쿠키 HMAC 키
   - `DGRID_API_KEY` 대화 모델
   - `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` 받아쓰기·목소리
   - `RPC_URL` Workers 요청을 받는 devnet RPC 주소(Helius devnet, 키 포함)
   - `IP_SALT` 하루 방문자 해시의 salt. 무작위 32바이트를 새로 만든다([docs/PRIVACY.md](docs/PRIVACY.md))
   ```sh
   npx wrangler secret put PLATFORM_SECRET    # 이름마다 반복
   ```
5. `npm run deploy` (= `npm run build && wrangler deploy`)
6. 실서버에서 e2e를 다시 돌리고 paid 서명을 TEST-RESULTS.md에 적는다.

`DEMO_BUYER_SECRET`, `CREATOR_ORIGINAL_SECRET`, `CREATOR_VOICE_SECRET`은 로컬 시험용이라 올리지 않는다.

## 비밀 규칙

- 키는 `.dev.vars`·`.env`(git 제외)와 Worker secret에만 둔다. `public/`과 번들에는 없어야 하고 `test/no-secrets.test.mjs`가 확인한다.
- 대화 모델 쪽 코드(`src/worker/chat.js`)에는 결제 서명 키도 지갑 서명 권한도 없다. 상품 카드를 제안할 뿐이고 서명은 사용자 지갑이 한다.

## 문서

| 문서 | 내용 |
|---|---|
| [docs/DESIGN.md](docs/DESIGN.md) | 설계 결정 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 서비스 구조 |
| [docs/PAYMENTS.md](docs/PAYMENTS.md) | 결제·배분·검증·한도·한계 |
| [docs/TEST-RESULTS.md](docs/TEST-RESULTS.md) | 실제로 돌린 시험과 devnet 서명 |
| [docs/DEMO.md](docs/DEMO.md) | 3분 발표 순서 |
| [docs/BUSINESS.md](docs/BUSINESS.md) | 사업화 계획 |
| [docs/REUSE.md](docs/REUSE.md) | 가져온 코드와 새로 만든 범위 |
| [docs/PRIVACY.md](docs/PRIVACY.md) | 저장하는 개인정보 |
| [docs/SUBMISSION.md](docs/SUBMISSION.md) | 해커톤 지원서 초안 |
