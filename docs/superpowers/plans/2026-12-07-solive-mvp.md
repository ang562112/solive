# Solive MVP 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 솔루미와 음성 대화하고, 대화 속 상품을 devnet tUSDC로 사고, 수익이 70/25/5로 한 트랜잭션에 배분되며, 누구나 캐릭터를 등록해 실제로 팔 수 있는 Solive MVP를 12/9 예선 전에 공개 배포한다.

**Architecture:**
- 서버는 Cloudflare Worker 하나다. D1에 데이터, KV에 구매 원본 파일, 정적 화면은 assets에 둔다.
- 화면은 순수 JS ES 모듈이고 esbuild로 묶는다.
- 결제는 서버가 트랜잭션을 만들어 플랫폼이 수수료만 먼저 서명한다. 구매자 지갑이 서명하고, 서버가 메시지가 같은지 확인한 뒤 보낸다. 그다음 체인에서 다시 읽어 검증한다.
- 캐릭터는 라운지 tk-avatar 엔진 복사본을 렌더러 인터페이스 뒤에 둔다.

**Tech Stack:**

| 분야 | 사용 |
|---|---|
| 서버 | Cloudflare Workers, D1, KV, wrangler 4.x |
| 솔라나 | `@solana/kit` 8.x, `@solana-program/token` 0.18, `@solana-program/memo` 0.16, `@wallet-standard/app` 1.x |
| 빌드 | esbuild 0.28 |
| 대화 모델 | DGrid `anthropic/claude-haiku-5.5` (Anthropic messages 형식, 스트리밍) |
| 음성 | ElevenLabs Scribe(받아쓰기) + TTS with-timestamps(목소리 = 타카키 voice id) |
| 시험 | `node --test` (Node 26). D1 대역은 `node:sqlite`로 만든다 |

**Spec:** [`solive/docs/DESIGN.md`](../../DESIGN.md) (원문 사양 `ref/SPEC-prompt.md`, `ref/SPEC-demo.md` — 로컬 보관, 공개 저장소에는 넣지 않음)

## Global Constraints

- **이름:** 서비스 이름은 **Solive**, 슬로건 "Bring Characters to Life.", 캐릭터는 **솔루미 / Solumi / ソルミ**다. 화면·문서 어디에도 원문의 가칭 서비스·캐릭터 이름을 쓰지 않는다.
- **색:** 배경 `#10101C`, 면 `#1C1B2B`, 주색 `#A78BFA`, 보조 `#7765C5`, 금색 `#D8B878`, 글자 `#F5F3FF`. 거래소나 관리자 대시보드처럼 보이면 안 된다. 같은 크기 카드를 늘어놓거나 긴 설명문을 쓰지 않는다.
- **로고:** 별 모양 마크 + "Solive" 글자. 솔라나 로고는 네트워크 표시(`DEVNET`)와 캐릭터 장식에만 쓴다.
- **네트워크와 토큰:** devnet만 쓴다. 메인넷 결제 코드는 없다. 토큰은 Solive가 만든 SPL 토큰이고, 화면 이름은 항상 `test USDC · devnet`(약칭 tUSDC), decimals 6이다.
- **배분:** 원작자 7000 bps, 음성·콘텐츠 제작자 2500 bps, 플랫폼 500 bps. 10 tUSDC면 7.00 / 2.50 / 0.50이다. 플랫폼 몫 500 bps는 모든 상품에 고정이다.
- **가격:** Winter Voice Pack 10, Premium Wallpaper 3, Special Collection 5 (tUSDC).
- **꼬리표(문구 고정):**
  - 캐릭터 무대: "2D 원화 애니메이션 · Live2D 아님" (영어 "2D illustrated animation · not Live2D", 일본어 "2Dイラストアニメーション · Live2Dではありません")
  - 구매 한도: "서버·화면 한도 (온체인 강제 아님)"
  - 상품 카드: "Digital · 다운로드 콘텐츠"
- **AI의 권한:** AI 쪽 코드(`src/worker/chat.js`)에는 결제 서명 키도 지갑 서명 권한도 없다. 상품 카드는 `[[card:<productId>]]` 표시로만 제안한다.
- **구매 완료 표시:** 서버의 `paid` 응답(온체인 검증 통과) 뒤에만 띄운다.
- **비밀:** 키는 `.dev.vars`·`.env`(git 제외)와 Worker secret에만 둔다. `public/`과 번들에 키 문자열이 없어야 한다. 시험 `test/no-secrets.test.mjs`로 확인한다.
- **건드리지 않을 것:** `tap-lounge-hsk`, `td-wt-*` 폴더는 읽기만 한다. 4209·4310 포트는 쓰지 않는다. 로컬 개발 포트는 **4400**(wrangler dev)이다.
- **git:** 사용자가 시킬 때만 커밋·푸시한다. 각 Task 끝은 "체크포인트"(시험 통과 확인)다.
- **언어:** UI는 한·영·일 3개 언어이고, 기본은 브라우저 언어다. 캐릭터는 사용자가 말한 언어로 답한다.
- **보여 줄 것과 남길 것:** 화면에 경로나 내부 id를 노출하지 않는다. 문서에는 구현된 것과 안 된 것을 정확히 적는다.

## Review Focus

시험이 직접 다루지 않지만 실제 사용자가 가장 먼저 부딪칠 상황이다. 각 줄의 시험은 맡은 Task에 넣는다.

1. **지갑 창을 60초 넘게 열어 둠** (블록해시 만료)
   - 기대 동작: 주문이 `expired`가 되고 "다시 결제"를 누르면 새 주문을 만든다. 돈이 두 번 나가지 않는다.
   - 시험: Task 4 `submit after expiry → expired, new order allowed`.
2. **확인 버튼 두 번 클릭, 탭 두 개**
   - 기대 동작: 같은 지갑·같은 상품의 열린 주문은 하나뿐이다. 두 번째 요청은 같은 주문을 돌려준다. 같은 서명을 다시 내면 같은 결과를 돌려준다.
   - 시험: Task 4 `duplicate create returns same open order`, `resubmit same tx is idempotent`.
3. **tUSDC 잔액 부족, 또는 아직 받기를 안 함**
   - 기대 동작: 트랜잭션을 만들기 전에 서버가 잔액을 확인하고 `insufficient`와 받기 안내를 돌려준다.
   - 시험: Task 4 `insufficient balance → 409 insufficient`.
4. **모델이 다른 캐릭터의 상품 id나 없는 id를 냄, 표시 형식이 깨짐**
   - 기대 동작: 이 캐릭터의 활성 상품 id만 카드가 되고 나머지는 지워진다. 표시가 쪼개져 와도(`[[ca` + `rd:x]]`) 맞게 처리된다.
   - 시험: Task 5 `card filter keeps only this character's ids across chunk splits`.
5. **마이크가 막힌 브라우저** (Claude 앱 안 창, 권한 거부)
   - 기대 동작: 빨간 안내를 보여 주고 글 입력으로 계속 대화할 수 있다.
   - 시험: Task 9 `mic denied → text input stays usable` (헤드리스 Chrome에서 권한 거부로 확인).

---

## 파일 구조

```
solive/
  package.json · wrangler.toml · build.mjs · .gitignore · .env.example · README.md
  migrations/0001_init.sql
  seed/solumi.json            캐릭터·창작자·상품·배분 시드 (주소는 devnet-setup 결과로 채움)
  scripts/
    devnet-setup.mjs          devnet 키·airdrop·tUSDC 발행·ATA → .dev.vars, seed/addresses.json
    seed-sql.mjs              seed JSON → D1용 SQL (로컬·원격 공용)
    put-files.mjs             상품 원본 파일 → KV (로컬·원격)
    e2e-pay.mjs               데모 구매자 키로 실제 devnet 구매 1회 (서버 경유)
    voicepack.mjs             ElevenLabs로 음성팩 대사 만들기
    character/                Codex 지시문·gen.sh·build-assets.mjs(아키 파이프라인 복사)
  src/shared/   money.js · catalog.js · i18n.js
  src/worker/   index.js · http.js · db.js · usage.js · session.js · chat.js · voice.js
                orders.js · faucet.js · collection.js · studio.js
                solana/ config.js · pay.js · verify.js
  src/web/      main.js · api.js · router.js · ui.js
                wallet/ index.js · standard.js · demo.js
                avatar/ renderer.js + 라운지 엔진 복사본(tk-*.js)
                pages/ landing.js · explore.js · room.js · collection.js · studio.js · wizard.js
                room/ chat.js · cards.js · checkout.js · mic.js · speech.js
  public/       index.html · styles.css · img/ (brand, solumi, products 미리보기)
  assets-private/  상품 원본 (KV로 올림, 배포 assets에 포함 안 함)
  test/         *.test.mjs · helpers/d1.mjs · helpers/fetch.mjs
  docs/         DESIGN.md · ARCHITECTURE.md · PAYMENTS.md · REUSE.md · TEST-RESULTS.md · DEMO.md · BUSINESS.md
```

---

### Task 1: 뼈대 · D1 스키마 · 돈 계산 · 시드

**Files:**
- Create: `package.json`, `wrangler.toml`, `build.mjs`, `.gitignore`, `.env.example`, `migrations/0001_init.sql`, `src/shared/money.js`, `src/shared/catalog.js`, `seed/solumi.json`, `scripts/seed-sql.mjs`, `test/helpers/d1.mjs`, `test/money.test.mjs`, `test/catalog.test.mjs`, `test/no-secrets.test.mjs`

**Interfaces:**
- Produces:
  - `money.js`
    - `DECIMALS = 6`
    - `toUnits(text: string|number) → number` (정수 units, `"10"` → `10000000`)
    - `formatUnits(units: number) → string` (`7000000` → `"7.00"`)
    - `splitUnits(total: number, rows: {key: string, bps: number}[]) → {key, units}[]`: 각 행은 내림하고, 남는 units는 첫 행에 더한다. bps 합이 10000이 아니면 throw.
  - `catalog.js`
    - `PLATFORM_BPS = 500`
    - `validateSplits(rows: {creatorId, role, bps}[]) → string|null` (오류 메시지 또는 null)
    - `KINDS = ['voice_pack','wallpaper','collection','image_set']`
  - `test/helpers/d1.mjs`: `makeD1() → D1Database 대역` (`prepare/bind/first/all/run/batch`, `node:sqlite` 메모리 DB에 `migrations/*.sql` 적용)
  - D1 표 (`0001_init.sql`):
    - `users(wallet PK, daily_limit_units INT DEFAULT 20000000, created_at)`
    - `creators(id PK, name, wallet, role)`
    - `characters(id PK, slug UNIQUE, owner_wallet, name_ko, name_en, name_ja, tagline, world, personality, speech_style, voice_key, renderer TEXT CHECK IN ('frames','static'), image_key, listed INT, created_at)`
    - `products(id PK, character_id, kind, title_ko/en/ja, desc_ko/en/ja, price_units INT, preview_url, files_json, active INT, created_at)`
    - `revenue_splits(product_id, creator_id, role, bps, PK(product_id, creator_id))`
    - `conversations(id PK, character_id, visitor, wallet, created_at)`
    - `messages(id PK AUTOINCREMENT, conversation_id, role, text, lang, created_at)`
    - `orders(id PK, wallet, product_id, amount_units, status CHECK IN ('created','submitted','paid','failed','expired','cancelled'), msg_hash, tx_b64, signature UNIQUE, expires_at, error, created_at, updated_at)`
    - `payment_receipts(order_id PK, signature, slot, block_time, verified_json)`
    - `payouts(order_id, creator_id, role, wallet, ata, amount_units, PK(order_id, creator_id))`
    - `collections(wallet, product_id, order_id, created_at, PK(wallet, product_id))`
    - `nonces(nonce PK, wallet, expires_at)`
    - `usage(day, k, n, PK(day,k))` (HSK 데모와 같음)
  - `seed/solumi.json` 형태: `{ creators:[{id, name, wallet:"${CREATOR_WALLET}", role:"original"}, …], characters:[…], products:[…], splits:[…] }`. `${…}` 자리는 `scripts/seed-sql.mjs`가 `seed/addresses.json`으로 채운다.
  - `scripts/seed-sql.mjs [--out file]`: SQL 문(INSERT OR REPLACE)을 출력한다.
  - 시드 id(이후 모든 Task가 쓰는 이름): 캐릭터 `solumi`(slug `solumi`, `renderer='frames'`, `listed=1`), 상품 `solumi_winter_voice`(voice_pack, 10) · `solumi_wallpaper`(wallpaper, 3) · `solumi_collection`(collection, 5), 창작자 `cr_original`(role original) · `cr_voice`(role voice) · `cr_platform`(role platform).

- [ ] **Step 1: 실패하는 시험을 쓴다**
  - `test/money.test.mjs`
    - `splitUnits(10000000, [{key:'o',bps:7000},{key:'v',bps:2500},{key:'p',bps:500}])` → `[{key:'o',units:7000000},{key:'v',units:2500000},{key:'p',units:500000}]`
    - `splitUnits(3000000, 같은 행)` → 합이 3000000이고 `formatUnits`가 `"2.10"`, `"0.75"`, `"0.15"`
    - `splitUnits(1, [{key:'a',bps:3333},{key:'b',bps:3333},{key:'c',bps:3334}])` → 합이 1
    - bps 합이 9999면 throw
    - `toUnits("10")` = `10000000`, `toUnits("0.5")` = `500000`
    - `toUnits("1.0000001")`는 throw (소수 6자리 초과)
  - `test/catalog.test.mjs`
    - 플랫폼 행이 없거나 500이 아니면 오류
    - 합이 10000이 아니면 오류
    - 음수 bps면 오류
    - 같은 creatorId가 두 번이면 오류
  - `test/no-secrets.test.mjs`: `public/` 아래 모든 파일과 `public/app.js`에 `.dev.vars`의 각 값이 들어 있지 않다. `.dev.vars`가 없으면 skip.
  - `test/seed.test.mjs`: `makeD1()`에 시드 SQL을 넣으면 솔루미 1명, 상품 3개, 상품마다 bps 합 10000이 나온다. 가격은 10000000 / 3000000 / 5000000이다.
- [ ] **Step 2:** `node --test test/` 실행 → FAIL (모듈 없음)
- [ ] **Step 3:** 위 Interfaces대로 구현한다.
  - `wrangler.toml` 설정값
    - `name = "solive"`, `main = "src/worker/index.js"`, `compatibility_date = "2026-12-01"`
    - `[assets] directory="./public" binding="ASSETS" run_worker_first=["/api/*"]`
    - `[[d1_databases]] binding="DB" database_name="solive"`
    - `[[kv_namespaces]] binding="FILES"`
    - `[vars] CLUSTER="devnet" RPC_URL="https://api.devnet.solana.com"`
    - `MINT`·`PLATFORM_ADDR` 등 주소는 `[vars]`에 넣는다(Task 2가 채움). 비밀은 secret으로만 둔다.
  - `package.json`
    - `scripts`: `test`, `build` (node build.mjs), `dev` (`wrangler dev --port 4400 --local`), `db:local`, `db:remote`, `seed:local`, `seed:remote`, `deploy`
    - `build.mjs`는 `src/web/main.js` → `public/app.js`로 묶는다. 설정은 HSK 데모 `tap-lounge-hsk/site/build.mjs`와 같다.
- [ ] **Step 4:** `npm install && node --test test/` → 이 Task 시험 모두 PASS
- [ ] **Step 5: 체크포인트** — 시험 통과 출력을 남긴다 (커밋 안 함)

### Task 2: devnet 준비 스크립트 (실제 devnet 실행)

**Files:**
- Create: `scripts/devnet-setup.mjs`, `src/worker/solana/config.js`, `test/solana-config.test.mjs`

**Interfaces:**
- Produces:
  - `config.js`
    - `readSolanaConfig(env) → { cluster, rpcUrl, mint, decimals:6, platform: {address}, explorerTx(sig) → string }`
    - `explorerTx` = `https://explorer.solana.com/tx/${sig}?cluster=devnet`
  - `loadPlatformSigner(env) → Promise<KeyPairSigner>`: `env.PLATFORM_SECRET`(64바이트 base58)에서 만든다.
  - `.dev.vars` 키(값은 비밀): `PLATFORM_SECRET`, `SESSION_SECRET`, `DGRID_API_KEY`, `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `DEMO_BUYER_SECRET`(e2e용, 배포 안 함)
  - `seed/addresses.json`: `{ mint, platform, creatorOriginal, creatorVoice, demoBuyer }`. 공개 주소만 둔다.
- [ ] **Step 1: 실패하는 시험** `test/solana-config.test.mjs`: `readSolanaConfig({CLUSTER:'devnet', MINT:'<주소>', …}).explorerTx('abc')` === `'https://explorer.solana.com/tx/abc?cluster=devnet'`. CLUSTER가 `mainnet-beta`면 throw (devnet 전용).
- [ ] **Step 2:** 실행 → FAIL
- [ ] **Step 3:** `config.js`를 구현한다. `devnet-setup.mjs`가 할 일:
  - 이미 있는 키는 재사용한다 (`.dev.vars`를 읽음).
  - 없으면 플랫폼·원작자·제작자·데모 구매자 키를 만든다.
  - 플랫폼에 `requestAirdrop` 1 SOL을 요청하고, 실패하면 재시도 3번을 한다. 그래도 실패하면 faucet.solana.com 안내를 출력하고 멈춘다.
  - tUSDC mint를 만든다 (decimals 6, 발행 권한 = 플랫폼).
  - 세 수령자 ATA를 만든다.
  - 데모 구매자 ATA를 만들고 100 tUSDC를 발행한다.
  - `.dev.vars`(비밀)와 `seed/addresses.json`(공개)을 쓰고, `wrangler.toml [vars]`의 `MINT`·`PLATFORM_ADDR`를 고친다.
  - 거래 서명마다 Explorer 링크를 출력한다.
  - `DGRID_API_KEY`·`ELEVENLABS_*`는 `SSNS/.env`에서 복사한다 (값은 출력하지 않음).
- [ ] **Step 4:** `node scripts/devnet-setup.mjs` 실행 → mint 주소와 Explorer 링크가 출력된다. `getTokenAccountBalance(demoBuyerAta)` = 100 tUSDC를 확인한다. 시험 PASS.
- [ ] **Step 5: 체크포인트** — mint 주소·서명을 `docs/TEST-RESULTS.md`에 기록한다.

### Task 3: 결제 트랜잭션 만들기와 검증 (`solana/pay.js`, `solana/verify.js`)

**Files:**
- Create: `src/worker/solana/pay.js`, `src/worker/solana/verify.js`, `test/pay.test.mjs`, `test/verify.test.mjs`

**Interfaces:**
- Consumes: Task 1 `splitUnits`, Task 2 `readSolanaConfig`·`loadPlatformSigner`
- Produces:
  - `buildOrderTx({ rpc, cfg, platformSigner, buyer: Address, orderId: string, payouts: {wallet: Address, units: number}[], blockhash?: {blockhash, lastValidBlockHeight} }) → Promise<{ txB64: string, msgHash: string, lastValidBlockHeight: bigint }>`
    - 명령: 받는 사람 ATA가 없을 때만 `getCreateAssociatedTokenIdempotentInstruction`(payer = 플랫폼) → 지급 행마다 `getTransferCheckedInstruction`(source = 구매자 ATA, authority = 구매자 noop signer, decimals 6) → `getAddMemoInstruction({ memo: 'solive:' + orderId })`
    - 수수료 납부자 = 플랫폼. 플랫폼만 부분 서명한다.
    - `msgHash` = 메시지 바이트의 sha256 hex
  - `acceptSignedTx({ txB64Signed, msgHash, buyer }) → { ok:true, wire: string } | { ok:false, reason: 'message_changed'|'buyer_signature_missing'|'buyer_signature_invalid' }`
  - `verifyConfirmedTx(txJsonParsed, { orderId, mint, buyer, buyerAta, expected: {ata, units}[] }) → { ok:true, slot, blockTime } | { ok:false, reason }`
    - 검사 항목: `meta.err` null, 메모 = `solive:<orderId>`
    - `transferChecked` 명령 집합이 기대 집합과 정확히 같아야 한다: mint, source = buyerAta, destination, `tokenAmount.amount`, authority = buyer.
    - 그 밖의 토큰 이체가 있으면 실패다.
  - `submitAndConfirm({ rpc, wire, timeoutMs = 30000 }) → { signature, status: 'confirmed'|'failed'|'timeout', err? }`
- [ ] **Step 1: 실패하는 시험**
  - `test/pay.test.mjs` (네트워크 없음, 가짜 rpc: `getAccountInfo`·`getLatestBlockhash` 대역)
    - 3 지급 → 디코딩한 메시지에 transferChecked 3개, 금액 7000000/2500000/500000, 메모 `solive:o1`, feePayer = 플랫폼
    - ATA 하나가 없다고 대역이 답하면 create-idempotent가 1개 들어간다
    - 구매자가 서명한 tx는 `acceptSignedTx` → ok
    - 메시지 1바이트를 바꾼 tx는 `message_changed`
    - 구매자 서명 없음은 `buyer_signature_missing`
  - `test/verify.test.mjs` (고정된 jsonParsed 응답 견본, devnet에서 한 번 받아 `test/fixtures/paid-tx.json`으로 저장)
    - 정상 → ok
    - 금액 하나 다름 → `amount_mismatch`
    - 메모 다름 → `memo_mismatch`
    - 이체 1개 더 있음 → `unexpected_transfer`
    - `meta.err` 있음 → `tx_failed`
- [ ] **Step 2:** 실행 → FAIL
- [ ] **Step 3:** 구현한다. kit의 `createNoopSigner`, `partiallySignTransactionMessageWithSigners`, `getBase64EncodedWireTransaction`, `getTransactionDecoder`, `verifySignature`를 쓴다. 정확한 이름은 설치된 `node_modules/@solana/kit` 타입 선언으로 확인한다.
- [ ] **Step 4:** 시험 PASS. 그다음 실제 devnet 확인을 한다: `node scripts/e2e-pay.mjs --direct`(Worker 없이 `buildOrderTx` → 데모 구매자 서명 → `submitAndConfirm` → `getTransaction` → `verifyConfirmedTx`). 서명과 Explorer 링크가 출력되고 세 수령자 잔액이 늘어난 것을 확인한다. 응답 JSON을 `test/fixtures/paid-tx.json`으로 저장한다.
- [ ] **Step 5: 체크포인트** — 서명을 `docs/TEST-RESULTS.md`에 기록한다.

### Task 4: Worker 라우터 · 로그인 · 주문 · 받기 · 보관함

**Files:**
- Create: `src/worker/index.js`, `http.js`, `db.js`, `usage.js`, `session.js`, `orders.js`, `faucet.js`, `collection.js`, `test/session.test.mjs`, `test/orders.test.mjs`, `test/faucet.test.mjs`, `test/collection.test.mjs`

**Interfaces:**
- Consumes: Task 1 D1 표·`makeD1`, Task 3 `buildOrderTx`·`acceptSignedTx`·`submitAndConfirm`·`verifyConfirmedTx`
- Produces (HTTP, 모두 JSON):
  - 공통 규칙
    - POST는 `Origin`이 같은 사이트일 때만 받는다 (HSK 데모 규칙).
    - 세션 쿠키 `sl_sess` = `base64url(wallet.exp).hmac` (HMAC-SHA256, `SESSION_SECRET`, 7일)
  - `GET /api/config` → `{cluster, mint, symbol:'tUSDC', decimals:6, platform}`
  - 로그인
    - `POST /api/auth/nonce {wallet}` → `{message}`. SIWS 형식이고 nonce는 5분 동안 유효하다.
    - `POST /api/auth/verify {wallet, message, signature(base64)}` → 쿠키 설정, `{wallet}`
    - `POST /api/auth/logout`
  - `GET /api/me` → `{wallet, dailyLimitUnits, spentTodayUnits}`, `PUT /api/me/limit {dailyLimitUnits}` (0 < x ≤ 1000000000)
  - `POST /api/faucet` → 세션 지갑 ATA를 만들고(없으면) 20 tUSDC를 발행한다. 지갑당 KST 하루 1번이고, 사이트 전체 하루 상한은 500번이다. → `{signature, explorer}`
  - 주문
    - `POST /api/orders {productId}` → `{order:{id, status, amountUnits, expiresAt}, txB64, payouts:[{role, name, wallet, units}]}`
    - 오류 응답 (`{error, code}`): `404 no_product`, `409 owned`, `409 insufficient`, `409 over_limit`, `409 open_order`. `open_order`는 기존 주문과 tx를 함께 돌려준다.
    - `POST /api/orders/:id/submit {txB64}` → `{status:'paid', signature, explorer}` 또는 `{status:'failed'|'expired', code}`
    - `GET /api/orders/:id`, `POST /api/orders/:id/cancel`
  - 보관함
    - `GET /api/collection` → `[{product, orderId, signature, explorer, paidAt, files:[{name, url}]}]`
    - `GET /api/files/:productId/:name` → KV 내용. 보유자나 그 상품 캐릭터의 소유자만 받고, 아니면 403이다.
  - `db.js`가 내보내는 함수: `getCharacterBySlug`, `listProducts`, `getProduct`, `getSplits`, `createOrder`, `markOrder`, `recordPaid` (영수증 + payouts + collections를 한 batch로)
- [ ] **Step 1: 실패하는 시험** (`makeD1()` + 가짜 rpc + 가짜 platform signer)
  - `session`
    - 맞는 서명 → 쿠키 발급
    - nonce 재사용 → 401
    - 만료 nonce → 401
    - 쿠키 위조 → 401
  - `orders`
    - `create → submit(구매자 서명) → paid`이고 `collections`에 1행, `payouts` 3행(7.00/2.50/0.50)이 생긴다
    - `duplicate create returns same open order`
    - `resubmit same tx is idempotent` (두 번째도 paid, 같은 signature, `sendTransaction` 대역 호출은 1번)
    - `submit after expiry → expired, new order allowed`
    - `insufficient balance → 409 insufficient`
    - `owned → 409`
    - `over_limit`: 한도 5 tUSDC인데 10짜리 → 409. 응답 문구에 "온체인 강제 아님" 표기 키(`limitKind:'server'`)가 있다.
    - `client-sent amount ignored`: body에 `amountUnits:1`을 넣어도 주문 금액은 D1 가격이다
    - `verify fails → failed`이고 collections 없음
  - `faucet`: 같은 지갑 하루 두 번째 → 429
  - `collection`
    - 보유자만 파일을 받는다 (다른 지갑 403, 비로그인 401)
    - 응답에 `explorer` 링크가 있다
- [ ] **Step 2:** 실행 → FAIL
- [ ] **Step 3:** 구현한다.
  - 상태 바꾸기는 `UPDATE orders SET status='submitted' … WHERE id=? AND status='created'`로 원자적으로 한다. 바뀐 행이 0이면 현재 상태를 돌려준다.
  - 만료는 `lastValidBlockHeight`와 `expires_at`(만든 시각 + 75초) 중 먼저 오는 것이다.
- [ ] **Step 4:** 시험 PASS. `npm run build && npx wrangler dev --port 4400 --local`에서 `node scripts/e2e-pay.mjs`(서버 경유: nonce → 로그인 → 받기 → 주문 → 서명 → submit)를 실행한다. paid와 Explorer 링크가 나오는지 확인한다.
- [ ] **Step 5: 체크포인트** — 서명을 `docs/TEST-RESULTS.md`에 기록한다.

### Task 5: 대화 · 받아쓰기 · 목소리 (`chat.js`, `voice.js`)

**Files:**
- Create: `src/worker/chat.js`, `src/worker/voice.js`, `test/chat.test.mjs`, `test/voice.test.mjs`
- Modify: `src/worker/index.js` (라우트 추가)

**Interfaces:**
- Consumes: Task 4 `db.js`, `usage.js`
- Produces:
  - `POST /api/chat {characterSlug, messages:[{role,text}], lang?}` → `text/plain` 스트림. 한도는 방문자당 하루 40, 사이트 전체 2000.
    - 스트림 안의 표시는 `[[card:<productId>]]`, `[[mood:happy|surprised|thanks|thinking]]`만 남는다.
  - `buildSystem(character, products, lang) → string`
    - 캐릭터 설정을 넣는다.
    - 상품 목록을 넣는다: id, 3개 언어 제목, 가격(`formatUnits` + " tUSDC"), kind, 짧은 설명.
    - 규칙을 넣는다.
      - 목록에 없는 상품이나 가격은 말하지 않는다.
      - 카드는 답 하나에 최대 1개다.
      - 사용자 언어로 답한다.
      - 3문장 이하로, 목소리로 말하기 좋은 문장을 쓴다.
      - 구매를 조르지 않고, 사지 않아도 즐겁게 대화한다.
      - 맺음말 권유나 격언을 쓰지 않는다.
  - `cardFilter(allowedIds: Set<string>) → TransformStream<string,string>`: 쪼개져 온 표시도 모아서 판단한다. 허용 id나 허용 mood가 아니면 지운다. 표시가 `]]` 없이 80자를 넘으면 글자로 흘려보낸다.
  - 대화 기록: `/api/chat`은 사용자 말과 캐릭터 답(표시 지운 글)을 `conversations`·`messages`에 남긴다. 방문자 키는 `usage`와 같은 하루 해시, 로그인했으면 지갑이다. 호감도·관계 점수는 만들지 않는다(결제와 무관하다는 원칙을 지키는 가장 단순한 방법, README에 명시).
  - `POST /api/stt` (body: `audio/webm` 또는 `audio/mp4`, 최대 1.5MB) → `{text, lang:'ko'|'en'|'ja'|…}`. ElevenLabs `/v1/speech-to-text`를 multipart로 부르고 `model_id`는 Scribe 최신(구현 때 문서로 확인)이다. 한도는 방문자당 하루 40.
  - `POST /api/tts {characterSlug, text(≤400자), lang}` → `{audioB64 (mp3), alignment:{characters, character_start_times_seconds, character_end_times_seconds}}`
    - ElevenLabs `/v1/text-to-speech/{voiceId}/with-timestamps`를 부른다.
    - 모델은 `eleven_v3`를 먼저 시도하고, 실패하면 `eleven_flash_v2_5`를 쓴다. 실제로 됐는지 구현 때 확인한다.
    - voiceId = `ELEVENLABS_VOICE_ID`(타카키 목소리). 등록 캐릭터의 `voice_key`는 `'default'`만 허용한다.
    - 한도는 방문자당 하루 60, 사이트 전체 3000.
- [ ] **Step 1: 실패하는 시험**
  - `chat.test.mjs`
    - `card filter keeps only this character's ids across chunk splits`: 입력 조각 `['안녕 [[ca','rd:p_voice]] 그리고 [[card:other]] [[mood:hap','py]]']` → `'안녕 [[card:p_voice]] 그리고  [[mood:happy]]'`
    - `buildSystem`에 상품 3개의 id와 "10.00 tUSDC"가 들어 있고, 비활성 상품은 없다
    - DGrid 대역이 500을 돌려주면 사과 문장 스트림이 나온다
    - 한도를 넘으면 429
  - `voice.test.mjs`
    - tts 대역이 v3로 400을 돌려주면 flash로 재시도한다
    - 결과에 alignment가 있다
    - 401자면 413
    - stt 대역 응답 `language_code:'jpn'` → `lang:'ja'`
- [ ] **Step 2:** 실행 → FAIL
- [ ] **Step 3:** 구현한다. 스트리밍과 사용량 코드는 `tap-lounge-hsk/site/src/chat.js`(`sseText`, `replyStream`, `countMessage`, `visitorNet`)를 복사해 고친다. 복사한 내용은 `docs/REUSE.md`에 적는다.
- [ ] **Step 4:** 시험 PASS. 그다음 실제 키로 로컬 확인을 한다: `curl`로 일본어 질문 "冬のボイスパックについて教えて" → 일본어 답 + `[[card:solumi_winter_voice]]`. tts → mp3 재생과 alignment 길이를 확인한다.
- [ ] **Step 5: 체크포인트**

### Task 6: 솔루미 그림·움직임 묶음 (미디어, 다른 Task와 병렬)

**Files:**
- Create: `scripts/character/` (아키 `agent-id-lounge/character/src/gen.sh`·`common-*.txt`·`build-assets.mjs`를 복사해 솔루미용으로 고침), `public/img/solumi/*.jpg|png` + `manifest.json`, `public/img/solumi/room.jpg`, `public/img/brand/star.svg`, `public/img/brand/og.png`
- Source: `docs/ref/solumi-fullbody.webp`

**Interfaces:**
- Produces: `public/img/solumi/manifest.json`. 아키 manifest와 같은 형식이다: `v`, `size`, `base`, `regions`, `puppet`, `frames`, `reactionVisemes`.
  - 컷: `idle`, `speaking_a/i/u/e/o/m`, `blink`, `happy`, `surprised`, `listening`, `thinking`, `hello`, `thanks`
  - `thanks` = 두 손을 가슴 앞에 모으고 고개를 살짝 숙인 감사 인사 (구매 완료용)
- [ ] **Step 1:** 바탕 지시문(`common-new.txt`)을 쓴다.
  - 원화의 디자인을 그대로 따른다: 보라 장발, 별 귀걸이, 솔라나 모양 머리핀·리본 장식, 흰 셔츠, 네이비·금 코르셋 치마, 연보라 소매.
  - 구도: 정사각 상반신. 눈은 위에서 37%, 입은 50%.
  - 배경: 흐린 다크 인디고 부티크 방 (라벤더 보케, 선반과 창문은 초점 밖).
- [ ] **Step 2:** `REF=docs/ref/solumi-fullbody.webp ./gen.sh idle-a idle-b idle-c` → 하나를 골라 `raw/idle.png`로 쓴다. 고르는 기준은 원화와 얼굴이 가장 닮고 고개가 정면에 가까운 컷이다.
- [ ] **Step 3:** `./gen.sh speaking_a speaking_i speaking_u speaking_e speaking_o speaking_m blink happy surprised listening thinking hello thanks`
- [ ] **Step 4:** `node scripts/character/build-assets.mjs` → `public/img/solumi/`. 이어서 헤드리스 Chrome 미리보기(`?debug`)로 깜빡임·립싱크·표정이 패치에서 튀지 않는지 컷별로 캡처해 확인한다.
- [ ] **Step 5:** 방 배경 1장(16:9), 별 로고 SVG(손으로 그린 4각 별 + Solive 글자), OG 이미지를 만든다. **체크포인트**

### Task 7: 상품 실물 콘텐츠 (미디어, 병렬)

**Files:**
- Create: `scripts/voicepack.mjs`, `assets-private/solumi_winter_voice/*.mp3` (6개: 한 2 · 영 2 · 일 2), `assets-private/solumi_wallpaper/{desktop-2560x1440.jpg, phone-1440x3120.jpg}`, `assets-private/solumi_collection/{01..04}.jpg + message.png`
- Create: `public/img/products/*` 미리보기
  - 음성 미리듣기 1개
  - 배경화면 저해상도 + "SOLIVE PREVIEW" 워터마크
  - 컬렉션 썸네일 흐림
- Create: `scripts/put-files.mjs` (`--local|--remote`), `test/products-files.test.mjs`

**Interfaces:**
- Produces: `seed/solumi.json`의 `files_json`과 맞는 KV 키 `files/<productId>/<name>`, `preview_url` 경로
- [ ] **Step 1:** 시험 `products-files.test.mjs`
  - 시드의 모든 `files_json` 항목에 해당하는 파일이 `assets-private/`에 있다
  - 모든 `preview_url`이 `public/`에 있다
  - 원본 파일 이름이 `public/`에 없다
- [ ] **Step 2:** 음성팩 대사 6개를 쓴다 (겨울 인사·응원·잘 자 / 3개 언어, 솔루미 말투). `voicepack.mjs`로 생성하고 길이를 측정한다 (각 3~12초).
- [ ] **Step 3:** 배경화면 2장과 컬렉션 4장을 Codex image_gen으로 만든다. 솔루미 대기 컷을 참고 그림으로 쓴다. 배경화면은 Lanczos로 목표 크기까지 키운다. 문서에 "생성 해상도 → 업스케일"이라고 적는다.
- [ ] **Step 4:** 미리보기를 만들고(ffmpeg/sips) 시험 PASS
- [ ] **Step 5: 체크포인트**

### Task 8: 화면 뼈대 · 디자인 · 지갑 · API 클라이언트

**Files:**
- Create: `public/index.html`, `public/styles.css`, `src/web/main.js`, `router.js`, `api.js`, `ui.js`, `src/shared/i18n.js`, `src/web/wallet/index.js`, `standard.js`, `demo.js`, `test/i18n.test.mjs`, `test/wallet-demo.test.mjs`

**Interfaces:**
- Consumes: Task 4 HTTP API
- Produces:
  - `router.js`: `route(path → page module)`. 해시 주소는 `#/`, `#/explore`, `#/room/:slug`, `#/collection`, `#/studio`, `#/studio/new`이다. 각 페이지 모듈은 `mount(el, ctx) → unmount()`를 가진다.
  - `api.js`: `api.get/post/put(path, body)`. 오류는 `{code, message}`로 throw한다.
  - `ui.js`: `toast`, `sheet`(모달), `fmt(units)`, `t(key)`
  - `i18n.js`: `STRINGS = {ko, en, ja}` (3개 언어 키 집합이 같아야 함), `pickLang(navigatorLangs) → 'ko'|'en'|'ja'`
  - `wallet/index.js`
    - `wallets() → [{id, name, icon, kind:'standard'|'demo'}]`
    - `connect(id) → {address}`, `signTransaction(txB64) → txB64`, `signMessage(text) → base64`, `disconnect()`
    - `login()`: nonce → signMessage → verify
  - `demo.js`
    - devnet 전용 Ed25519 키를 `localStorage['solive.demoWallet']`에 둔다
    - `forget()`
    - 서명 전에 항상 `ui.sheet` 확인(상품·금액·받는 사람)을 거친다
  - `standard.js`: `@wallet-standard/app`의 `getWallets()`에서 `solana:signTransaction`·`solana:signMessage`를 가진 지갑을 고른다. 연결 시 체인은 `solana:devnet`이다.
  - 머리줄: 별 로고 · Explore · My Collection · Creator Studio · 언어(EN/JP/KR) · `● DEVNET · DEMO` · 지갑 버튼
- [ ] **Step 1: 실패하는 시험**
  - `i18n.test.mjs`
    - ko/en/ja 키 집합이 같다
    - `pickLang(['ja-JP'])` = `'ja'`, `pickLang(['fr'])` = `'en'`
  - `wallet-demo.test.mjs`
    - 데모 지갑이 서명한 tx가 Task 3 `acceptSignedTx`를 통과한다
    - `forget()` 뒤 localStorage가 비어 있다 (localStorage 대역)
- [ ] **Step 2:** 실행 → FAIL
- [ ] **Step 3:** 구현한다. CSS는 색 변수 6개(Global Constraints), 둥근 모서리 18px, 유리 질감 면(`backdrop-filter`)을 쓴다. 제목은 세리프 계열이고 본문은 시스템 산세리프다. 모바일 기준은 375px이다.
- [ ] **Step 4:** 시험 PASS. `npm run build`가 성공하고 `test/no-secrets.test.mjs`도 PASS한다.
- [ ] **Step 5: 체크포인트**

### Task 9: 캐릭터 룸 (핵심 화면)

**Files:**
- Create: `src/web/pages/room.js`, `src/web/room/chat.js`, `cards.js`, `checkout.js`, `mic.js`, `speech.js`, `src/web/avatar/renderer.js`, `src/web/avatar/tk-*.js`(복사), `test/room-parse.test.mjs`, `test/e2e/room.spec.mjs`(헤드리스 Chrome 스크립트)

**Interfaces:**
- Consumes:
  - Task 5 `/api/chat|stt|tts`
  - Task 4 `/api/orders*`, `/api/faucet`
  - Task 6 manifest
  - Task 8 wallet·ui
- Produces:
  - `renderer.js`: `createRenderer(stageEl, {renderer:'frames'|'static', base, imageUrl}) → {load(), start(), setPose(p|null), setExpression(e), setSpeech({audioEl, alignment}|null), kind}`
    - `'frames'`는 tk-avatar다. `'static'`은 그림 1장 + 숨 쉬기(아래 기준 1.2% 세로 늘림, 4.2초) + 자막만 한다.
    - 무대에 고정 꼬리표 문구를 붙인다.
  - `speech.js`: 답 스트림을 문장 단위로 끊는다(`。.!?！？\n`). 문장마다 `/api/tts`를 순서대로 받아 이어 재생하고, 재생 중 문장은 자막으로 보여 준다.
  - `parseReply(text) → {text, cards:[id], moods:[m]}`: 표시는 지우고 카드와 기분을 꺼낸다.
  - `mic.js`
    - 누르면 `getUserMedia`로 `MediaRecorder`를 시작한다.
    - RMS 기준 0.9초 조용하면 멈추고, 최대 15초다.
    - 녹음은 `/api/stt`로 보낸다.
    - 거부되면 빨간 안내를 띄우고 글 입력은 계속 쓸 수 있게 둔다.
  - 흐름
    - 입장하면 `hello` 포즈 + 언어별 인사 1문장 (모델 호출 없이 고정 문구 3개 언어).
    - 카드 → "미리듣기·자세히" → "구매 검토" → `checkout.js` 확인 카드가 대화창 안에 뜬다.
      - 카드 내용: 가격, 받는 사람별 금액, devnet 표시, 한도 꼬리표, 취소 버튼
    - 지갑이 없으면 지갑 고르기 sheet를 띄운다 (Phantom 등 / 데모 지갑).
    - 잔액이 없으면 "test USDC 받기"를 누르게 한다.
    - 서명 → submit 사이에는 "체인에서 확인 중…" 상태를 보여 준다.
    - paid가 오면 `thanks` 포즈 + 감사 1문장 + "보관함에서 보기" + Explorer 링크.
    - 결제 중에도 채팅 입력은 막지 않는다.
- [ ] **Step 1: 실패하는 시험**
  - `room-parse.test.mjs`: `parseReply('좋아! [[mood:happy]] 여기 [[card:solumi_winter_voice]]')` → `{text:'좋아! 여기', cards:['solumi_winter_voice'], moods:['happy']}`
  - 문장 분리: 일본어 `'こんにちは。冬のパックだよ！'` → 2문장
- [ ] **Step 2:** 실행 → FAIL
- [ ] **Step 3:** 구현한다. 엔진 파일은 `td-wt-aki/public/js/`에서 복사한다: `tk-avatar.js`, `tk-visemes.js`, `tk-head-turn.js`, `tk-torso.js`, `tk-gaze.js`, `tk-puppet.js`와 이들이 import하는 파일. import 경로만 고치고, 복사 목록을 `docs/REUSE.md`에 적는다.
- [ ] **Step 4:** 시험 PASS. 그다음 로컬 4400에서 헤드리스 Chrome(`--use-angle=metal`, 가짜 마이크 `--use-file-for-fake-audio-capture=<일본어 wav>`)으로 확인한다.
  - 일본어 음성 → 일본어 답과 음성팩 카드
  - 데모 지갑 결제 → paid와 Explorer 링크
  - 마이크 거부 → 글 입력 가능
  - 데스크톱 1440×900과 모바일 375×812 스크린숏을 `docs/screens/`에 저장한다
- [ ] **Step 5: 체크포인트**

### Task 10: My Collection

**Files:**
- Create: `src/web/pages/collection.js`, `test/e2e/collection.spec.mjs`

**Interfaces:**
- Consumes: Task 4 `/api/collection`, `/api/files/*`
- [ ] **Step 1:** e2e 시험 시나리오를 쓴다. Task 9 e2e로 산 상태에서 보관함에 음성팩 1개가 있고, 6개 트랙이 재생되며, Explorer 링크가 devnet 주소여야 한다. 비로그인 상태에서는 로그인 안내가 떠야 한다.
- [ ] **Step 2:** 구현한다.
  - 상품 종류별 보기: 음성팩은 트랙 목록과 재생, 배경화면은 미리보기와 다운로드 버튼 2개, 컬렉션은 갤러리
  - 구매 내역 표: 날짜, 상품, 금액, 영수증 링크
  - 전달 실패(파일 404)면 "다시 받기"와 환불 정책 문구를 보여 준다
- [ ] **Step 3:** e2e 실행 → PASS. 스크린숏을 `docs/screens/`에 저장한다. **체크포인트**

### Task 11: Creator Studio + 등록 마법사 (판매까지 진짜)

**Files:**
- Create: `src/worker/studio.js`, `src/web/pages/studio.js`, `src/web/pages/wizard.js`, `test/studio.test.mjs`, `test/e2e/wizard.spec.mjs`

**Interfaces:**
- Consumes: Task 4 세션·db·orders, Task 3 ATA 생성, Task 1 `validateSplits`
- Produces (HTTP):
  - `GET /api/studio/showcase/solumi` → 공개 읽기 전용
    - 상품별 판매 수·매출
    - 역할별 정산 합계
    - 최근 거래 20건 (서명, Explorer 링크, payouts)
    - devnet 실거래만 넣는다
  - `GET /api/studio/mine` → 세션 지갑이 소유한 캐릭터와 상품, 판매·정산 내역
  - `POST /api/studio/characters` (multipart)
    - 받는 값: `image`(png/jpeg/webp ≤2MB), `name_ko|en|ja`(최소 1개), `world`, `personality`, `speech_style`, `voice_key='default'`
    - 결과: `{id, slug, url:'#/room/<slug>'}`, `listed=0`, `renderer='static'`
    - 지갑당 하루 3개
  - `POST /api/studio/characters/:id/products` (multipart)
    - 받는 값: `kind='image_set'`, 제목, 설명, `price` (0.1~100 tUSDC), `files[]` (≤4개, 각 ≤2MB), `coCreator?{name, wallet, bps}`
    - 배분: 소유자 = 9500 − 공동 제작자 bps, 플랫폼 = 500 (`validateSplits` 통과)
    - 공동 제작자 주소가 유효한 base58 주소가 아니면 400
    - 수령자 ATA 생성(create-idempotent)은 서버가 플랫폼 키로 보내 `confirmed`까지 기다린다
  - `PUT /api/studio/products/:id {price?, active?, splits?}` → 소유자만. 솔루미 상품은 403(읽기 전용)
  - 등록 캐릭터의 대화는 Task 5 그대로다. 상품 카드도 그 캐릭터의 상품만 나온다.
  - 등록 캐릭터의 구매는 Task 4 그대로다.
- [ ] **Step 1: 실패하는 시험** `studio.test.mjs`
  - 등록 → 상품 추가 → `splits` 행이 3개(소유자 7000·공동 2500·플랫폼 500) 또는 2개(소유자 9500·플랫폼 500)
  - 다른 지갑의 수정은 403
  - 솔루미 수정은 403
  - 3MB 이미지는 413
  - 하루 4번째 등록은 429
  - showcase에 paid 주문만 집계된다 (failed·expired 제외)
- [ ] **Step 2:** 실행 → FAIL
- [ ] **Step 3:** 구현한다.
  - Studio 화면: 탭 "솔루미 (데모 창작자 · 읽기 전용)"과 "내 캐릭터"
    - 매출: 역할별 막대(도형)와 금액
    - 거래 목록: 서명 앞 8자리 + Explorer 링크
    - 숫자는 devnet 실거래만이고, 표본이 0이면 "아직 거래가 없어요"라고 쓴다
  - 마법사 7단계: 이미지 → 이름·세계관 → 성격·말투 → 목소리 → 상품·가격 → 배분 → 공개
    - 목소리 단계에는 "사용 권한이 확보된 목소리만" 안내와 기본 목소리 1개를 둔다
    - 공개 단계는 링크 복사이고 "검수 전이라 공개 목록에는 안 나와요" 문구를 붙인다
- [ ] **Step 4:** 시험 PASS. e2e로 확인한다: 데모 지갑 A가 등록·상품 추가 → 데모 지갑 B로 그 링크에서 대화 → 카드 → 구매 → paid → A의 Studio에 매출과 Explorer 링크가 뜬다. devnet 서명을 `docs/TEST-RESULTS.md`에 기록한다.
- [ ] **Step 5: 체크포인트**

### Task 12: 랜딩 · Explore

**Files:**
- Create: `src/web/pages/landing.js`, `src/web/pages/explore.js`, `test/e2e/landing.spec.mjs`

**Interfaces:**
- Consumes: Task 9 `createRenderer` (랜딩 미리보기), `GET /api/characters?listed=1` (Task 4 `index.js`에 라우트 추가)
- [ ] **Step 1:** e2e를 쓴다. 랜딩에서 솔루미 캔버스가 움직이는지(두 프레임 픽셀 차이 > 0) 확인한다. Start Exploring은 `#/explore`, Create Your Character는 `#/studio/new`로 가야 한다. Explore 카테고리 필터(전체·애니메이션·버튜버·게임·웹툰·오리지널)를 누르면 목록이 바뀌어야 한다.
- [ ] **Step 2:** 구현한다.
  - 랜딩 순서: 첫 화면(움직이는 솔루미 + 슬로건 + 두 버튼) → 팬에게(대화·구매·보관) → 창작자에게(등록·가격·자동 배분, 70/25/5 예시) → 인기 캐릭터 → 머리줄과 같은 내비게이션
  - 문구는 한 줄씩 짧게 쓴다
  - Explore: 카드에 세계관 한 줄, 인기 상품 1개, "스토어 입장" 버튼
- [ ] **Step 3:** e2e PASS. 데스크톱과 모바일 스크린숏을 남긴다. **체크포인트**

### Task 13: 배포 · 실서버 검증 · 문서

**Files:**
- Create: `README.md`, `docs/ARCHITECTURE.md`, `docs/PAYMENTS.md`, `docs/REUSE.md`, `docs/TEST-RESULTS.md`, `docs/DEMO.md`, `docs/BUSINESS.md`, `.env.example`
- Modify: `wrangler.toml` (database_id, kv id)

- [ ] **Step 1:** 원격 자원을 만든다: `npx wrangler d1 create solive`, `npx wrangler kv namespace create FILES`. id를 `wrangler.toml`에 넣고, `npm run db:remote && npm run seed:remote && node scripts/put-files.mjs --remote`를 실행한다.
- [ ] **Step 2:** secret 5개(`PLATFORM_SECRET`, `SESSION_SECRET`, `DGRID_API_KEY`, `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`)를 `wrangler secret put`으로 넣는다. 값은 출력하지 않는다. 이어서 `npm run build && npx wrangler deploy`를 실행한다.
- [ ] **Step 3:** 실서버 `https://solive.pokkilab.workers.dev`에서 e2e를 다시 돌린다 (Task 9·10·11 스크립트에 `BASE=` 지정). paid 서명 2건 이상(솔루미 상품 1, 등록 캐릭터 상품 1)을 확인한다. 응답 헤더와 번들에 비밀이 없는지도 확인한다.
- [ ] **Step 4:** 문서를 쓴다.
  - `PAYMENTS.md`: 원자적 배분 구조, 검증 항목 표, 한도가 강제하는 것과 못 하는 것(온체인 아님), 실패와 중복 처리
  - `REUSE.md`: 복사한 파일 목록과 출처, 새로 만든 범위
  - `TEST-RESULTS.md`: 실제로 돌린 명령, 통과 수, devnet 서명과 Explorer 링크. 실행하지 않은 시험은 적지 않는다
  - `DEMO.md`: SPEC-demo의 3분 순서를 솔루미로 옮긴다
  - `BUSINESS.md`: 기관별 설득 표, 부산 실증 → 글로벌, 수익 모델 (플랫폼 5% + B2B 전환)
  - `README.md`: 실행·배포 방법, 구현된 것과 안 된 것 표 (예: Live2D 아님, 온체인 한도 아님, 등록 캐릭터는 정지 그림, 메인넷 없음, 검수 도구 없음)
- [ ] **Step 5:** `node --test test/` 전체 실행 결과와 실서버 e2e 결과를 `TEST-RESULTS.md`에 반영한다. **체크포인트**

---

## 실행 순서 (병렬)

```
Task 1 (뼈대) ──► Task 2 (devnet) ──► Task 3 (결제) ──► Task 4 (주문 API) ──┬► Task 9 (룸) ─► Task 10 ─┐
                                    Task 5 (대화·음성, Task 4 db 뒤) ───────┤   Task 11 (Studio·마법사) ├► Task 13
Task 6 (솔루미 그림) ─ 처음부터 백그라운드 ───────────────────────────────────┤   Task 12 (랜딩·Explore) ─┘
Task 7 (상품 콘텐츠) ─ Task 6 대기 컷 뒤 ──────────────────────────────────────┘
Task 8 (화면 뼈대·지갑) ─ Task 1 뒤 바로
```
