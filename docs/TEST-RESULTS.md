# Solive 시험 결과

실제로 실행한 것만 적는다. 실행하지 않은 시험이나 devnet 거래는 적지 않는다.

> 요약(2026-12-08, 배포본 버전 `e88044ec`): 단위 시험 434 / 434 통과. 브라우저 시험 47 / 47(대역 서버 로딩 9 · 방 11 · 보관함 18, 배포본 랜딩 9). devnet 거래 서명 38건(로컬 26 · 배포본 12)이고, 그중 배포본 paid 구매가 6건이다. 표는 맨 아래 [요약](#요약)에 있다. 그 아래는 날짜순 작업 기록이라 앞부분에는 막혔던 단계도 그대로 남아 있다.

## Task 2 — devnet 준비 (2026-12-07, 막힘)

- `node --test test/solana-config.test.mjs` → 11개 통과 (devnet 전용 설정, 플랫폼 키 읽기, `.dev.vars`·`wrangler.toml` 쓰기 도우미).
- `node scripts/devnet-setup.mjs --dry-run` → 거래 2건을 만들고 서명까지 했다. 보내지는 않았다.
  - mint 만들기: 명령 2개, 392바이트
  - 토큰 계정 4개 + 데모 구매자 100 tUSDC 발행: 명령 5개, 544바이트
- `node scripts/devnet-setup.mjs` → 키 생성과 `.dev.vars` 기록까지 했다. 공용 devnet RPC의 `requestAirdrop`이 HTTP 410("RPC faucet is closed on this cluster")으로 거절해서 멈췄다(종료 코드 2).
- **devnet 거래 서명 없음. tUSDC mint 없음.**
- 플랫폼 주소(공개): `EuNuPKLVmwy6oFmb1C9gDuKdkiHS3newjmKHkeXdany1`. faucet.solana.com에서 이 주소로 devnet SOL을 받은 뒤 같은 명령을 다시 실행하면 같은 키로 이어서 진행한다.

## Task 3 — 결제 트랜잭션 만들기와 검증 (2026-12-07, devnet 실거래 대기)

- `node --test test/pay.test.mjs test/verify.test.mjs` → 32개 통과 (네트워크 없음, 가짜 rpc; 리뷰 수정 1회차 뒤).
  - 주문 거래: 지급 3행 → transferChecked 3개(7000000 / 2500000 / 500000), 메모 `solive:o1`(SPL Memo v2), 수수료 납부자 = 플랫폼, 플랫폼만 서명.
  - 받는 사람 토큰 계정이 없으면 create-idempotent(플랫폼 부담)를 그만큼만 넣는다. 3개 모두 없어도 1232바이트 안에 들어간다. SOL만 받아 둔 주소(토큰 계정 아님)도 create를 넣는다. 같은 지갑이 두 행이면 create 1개·이체 2개.
  - 서명된 거래 확인: 정상 → ok, 메시지 1바이트 변경 → `message_changed`, 구매자 서명 없음 → `buyer_signature_missing`, 다른 키 서명 → `buyer_signature_invalid`, 플랫폼 서명 제거·변조 → `platform_signature_invalid`.
  - 전송: confirmed / 체인 실패 / preflight 거절(만료 블록해시 구분) / "already processed" / 시간 초과를 대역으로 확인. preflight 거절 뒤에는 같은 서명을 기록까지 찾아보고, 앞서 보낸 같은 거래가 체인에 있으면 failed가 아니라 그 결과(confirmed 등)를 돌려준다. processed 단계의 오류는 확정하지 않는다. preflight 오류 대역은 kit 실제 변환기(`getSolanaErrorFromJsonRpcError`)로 만든다.
  - 온체인 검증: 정상 → ok, 금액 다름 → `amount_mismatch`, 메모 다름 → `memo_mismatch`, 이체 1개 더 → `unexpected_transfer`, `meta.err` → `tx_failed` 외 7가지. 토큰 계정 초기화 안쪽 명령은 ATA create 아래에서만 허용한다. 같은 수령 계정이 두 행이면 금액으로 짝을 맞춘다.
  - 검증 견본 `test/fixtures/paid-tx.json`은 **합성본**이다(실제 devnet 응답 형식을 따라 kit와 일회용 키로 만듦). 출처는 `paid-tx.params.json`의 `source`에 적혀 있다. devnet 실거래가 되면 `e2e-pay --direct`가 실제 응답으로 바꾼다.
- `node scripts/e2e-pay.mjs --direct --dry-run` → 실제 플랫폼·데모 구매자 키와 devnet 블록해시로 주문 거래(687바이트, mint는 임시 주소라 토큰 계정 생성 3개 포함)를 만들고, 데모 구매자가 서명하고, `acceptSignedTx` ok를 확인했다. 보내지 않았다.
- `node scripts/e2e-pay.mjs --direct` → 실행했지만 `seed/addresses.json`에 mint가 없어 거래 전에 멈췄다(종료 코드 2). 플랫폼 SOL 잔액 0.
- Workers 런타임: wrangler 번들(`wrangler deploy --dry-run`, 업로드 없음)을 `workerd test`로 돌려 주문 거래 만들기·구매자 서명·`acceptSignedTx`·`verifyConfirmedTx`·`loadPlatformSigner`가 통과했다. compatibility_date 2026-12-01에서는 nodejs_compat이 기본이라 플래그가 없어도 된다(workerd 안내 문구로 확인).
- **devnet 실거래 확인: SOL 대기로 미실행. 거래 서명 없음.**

## devnet 실거래 (2026-12-07, 사용자가 faucet 으로 플랫폼에 5 SOL 입금 뒤)

- `node scripts/devnet-setup.mjs` → 종료 0. 저장된 키를 그대로 썼다.
  - tUSDC mint `9GpKKBCjU38qbj48tAzmA4zoDcaLhWWqKFu5ddxCqwj9` (decimals 6, mint 권한 = 플랫폼) — https://explorer.solana.com/address/9GpKKBCjU38qbj48tAzmA4zoDcaLhWWqKFu5ddxCqwj9?cluster=devnet
  - mint 만들기: https://explorer.solana.com/tx/3be6Ym2Tp5sQHshCETGuERoF84QsZebUBeg6BMTCFiX3YLXj56o7SNW8wpuusdAjbtJbLoe6Hipy2QTkzziFGAU8?cluster=devnet
  - 토큰 계정 4개 + 데모 구매자 100 tUSDC: https://explorer.solana.com/tx/2z8pnnNdo9sBedZXN6RY9XknSbEPwUJtaiqiMmrk5YFvkFpTiTwrTkwN3nXaa5Yn4qQTK6RtZNHw2Mh73C9zMBYp?cluster=devnet
  - 확인: 데모 구매자 토큰 계정 잔액 100 tUSDC. 플랫폼 SOL 4.9964 남음.
- `node scripts/e2e-pay.mjs --direct` → 주문 `e2e_mxcwsobh` 10 tUSDC 실거래 confirmed.
  - https://explorer.solana.com/tx/2R7NbpW3GjXTSTe76BMHH9iaczZArDWB4QrHLT3XKgYaNMidPNMBJJtst96Srchqr73C56gWB5HjnryZoTGmKDJA?cluster=devnet
  - 한 거래 안에 transferChecked 3개 + SPL Memo v2. 받는 사람 잔액 증가: 원작자 +7.00, 음성 제작자 +2.50, 플랫폼 +0.50 (모두 ok).
  - `verifyConfirmedTx` → ok (slot 530377378).
  - 실제 getTransaction 응답을 `test/fixtures/paid-tx.json`(+ params)으로 저장 — 합성 견본을 실제 응답으로 바꿈.
- `node --test --test-reporter=tap test/verify.test.mjs test/pay.test.mjs` → 실제 견본으로 32개 통과, 실패 0.

## Task 4 — Worker API: 로그인 · 주문 · 받기 · 보관함 (2026-12-07)

- `node --test test/session.test.mjs test/orders.test.mjs test/faucet.test.mjs test/collection.test.mjs` → 40개 통과 (가짜 rpc · 가짜 시계 · `makeD1` · 가짜 KV, 네트워크 없음).
  - 로그인: 맞는 서명 → `sl_sess` 쿠키(HMAC, 7일) · nonce 재사용 401 · 만료 nonce 401 · 쿠키 위조 401 · 다른 사이트 Origin 403.
  - 주문: create → 구매자 서명 → submit → paid(보관함 1행, 배분 7.00 / 2.50 / 0.50, 영수증) · 같은 주문 두 번 → 같은 열린 주문(409 `open_order` + 서명 정보) · 같은 거래 다시 제출 → 같은 결과, 전송 1번 · 만료 뒤 제출 → expired, 새 주문 가능 · 잔액 부족 409 · 보유 409 · 한도 초과 409(`limitKind:'server'`) · 보낸 금액 무시 · 검증 실패 → failed(보관함 없음) · 시간 지난 주문은 다음 주문 때 expired · 전송 시간 초과 → submitted 로 두고 조회 때 체인 확인 → paid · 동시 생성·동시 제출.
  - 받기: 20 tUSDC(create-idempotent + mintToChecked, 플랫폼만 서명) · 같은 지갑 KST 하루 두 번째 429 · 사이트 500번 상한 429 · 거절되면 횟수 돌려줌.
  - 보관함: 보유자만 파일(다른 지갑 403, 비로그인 401) · 캐릭터 소유자는 받을 수 있음 · Explorer 링크.
- 로컬 Worker(`npx wrangler dev --port 4400 --local --persist-to .wrangler/state-4400`, D1 = `npm run db:local` + `npm run seed:local`)에서 `node scripts/e2e-pay.mjs`(서버 경유) 실행 → 종료 0.
  - **공용 devnet RPC 는 Worker 에서 막힌다.** workerd 가 모든 바깥 요청에 붙이는 `CF-Worker` 머리글이 있으면 `api.devnet.solana.com` 이 HTTP 403 "Your IP or provider is blocked from this endpoint" 를 돌려준다(curl 로 같은 머리글만 붙여 재현). 그래서 로컬 확인은 `node scripts/dev-rpc-proxy.mjs`(이 컴퓨터에서 devnet 으로 그대로 넘기는 로컬 전용 중계)를 켜고 `--var RPC_URL:http://127.0.0.1:<port>` 로 돌렸다. 배포된 Worker 는 이 방법을 못 쓴다 — Workers 를 받아 주는 RPC 주소가 필요하다(Task 13 전 결정 필요).
  - 로그인(데모 구매자 `8C2SJ265ozZ92BCwNSh8VJyLeFEvfhCiRFMke7BPWLyg`) → 받기 +20 tUSDC confirmed:
    https://explorer.solana.com/tx/2p87MEfsCSn7CcpjaJEyUfFxMGYYmmyBawBWcJmsmJeqf6A6cT5YkxmLPkWFM1HCijkfZRGBE9162w79sv2vSdkY?cluster=devnet
  - 주문 `ord_cb687d3f041e3df5a36f7cd3` Solumi Winter Voice Pack 10 tUSDC → submit 1.5초 뒤 **paid**:
    https://explorer.solana.com/tx/884C4sW3im9koXqKwnNdJ3ZoDNNYoiLKs8NUVpr3NLyAJAZa3yCZZyfKTViMhV8wJVrTk71C1JyDjsy6sRDV8XS?cluster=devnet
    (slot 530381169, transferChecked 7 / 2.5 / 0.5 + 메모 `solive:ord_cb687d3f041e3df5a36f7cd3`, 받는 사람 잔액 증가 +7.00 / +2.50 / +0.50 모두 ok)
  - 보관함에 그 상품과 같은 서명, 파일 `ko-1.mp3` HTTP 200 audio/mpeg 122505 바이트(로컬 KV). 로컬 D1: orders paid · payouts 3 · payment_receipts 1 · collections 1.
  - 같은 서버에서 거래 없이 더 확인: 파일 비로그인 401 · nonce 재사용 401 · 받기 두 번째 429 `faucet_used` · 보유 상품 주문 409 `owned` · paid 주문 다시 제출 → paid 같은 서명 · 한도 5 → 409 `over_limit`(`limitKind:'server'`) · 다른 사이트 POST 403 · 로그아웃 뒤 /api/me 401.
- `node scripts/e2e-pay.mjs --dry-run`(서버 경유, 거래 없음) → 로그인 → 주문(실제 devnet 블록해시로 workerd 안에서 거래 만듦) → 취소, 종료 0.

## Task 9 실서버 — 솔루미 방 (2026-12-07, Task I9)

- 서버: `npx wrangler dev --port 4401 --ip 127.0.0.1 --local --persist-to <프로젝트>/.wrangler/state-4401` (R30: `.dev.vars` 의 RPC_URL = Helius devnet). 다른 작업이 같은 때 `src/worker/*` 를 고쳐 wrangler 가 다시 읽히면 흐르던 대화가 끊겨서(1회차 A 실패 원인), 마지막 회차는 프로젝트를 scratch 에 그대로 복사해(.dev.vars·node_modules 는 링크) 그 복사본에서 띄웠다. 상태 폴더는 프로젝트의 `.wrangler/state-4401` 그대로.
- `BASE=http://127.0.0.1:4401 E2E_STORAGE_OUT=.wrangler/e2e-state-4401.json node --test --test-timeout=300000 --test-reporter=tap test/e2e/room.spec.mjs` → **tests 9 · pass 8 · fail 0 · skipped 1**(F 는 대역 전용).
  - A(1440×900 ja): 가짜 마이크(test/e2e/fixtures/ja-voicepack.wav) → 실제 Scribe "冬のボイスパックについて教えて。"(0.49초) → 실제 DGrid 일본어 답(첫 바이트 2.07초) + 음성팩 카드 → 실제 ElevenLabs `eleven_v4_turbo` 문장별 목소리(답 첫 문장 1.10초, 서버 로그 기준 — 처음 적은 0.70초는 인사 목소리였다, 리뷰 r1 m-a) + 자막 → 데모 지갑 로그인 → 잔액 부족 → test USDC 받기 → 주문 → 서명 → **paid**.
    - 데모 지갑(공개 주소) `7CJMqkF8UwqNfmYZkqggXH6PWsqSGWMTAzj4BeG7hP2B`
    - 받기 +20 tUSDC (finalized, slot 530404181): https://explorer.solana.com/tx/2eNoNhqk3APi29a9jXycJXetprg8EvXfGGfCQsGYPB2eK4qHnq3xUkWRkRLDQdR9ird6D7WuS9WsWFNsz5KNqMfK?cluster=devnet
    - 주문 `ord_4a8b7981ca0595cbe52b50ed` 솔루미 겨울 보이스팩 10 tUSDC → paid (finalized, slot 530404193): https://explorer.solana.com/tx/5FNjhEerh7jYgDGKhr4rmfL777yEbVB3vtQQLYY1zYnpmH6VHd7B9PE3x1QdcCL4mWxoaeCASYL5ePq4ocsbP1GS?cluster=devnet
    - 결제가 끝난 브라우저 상태(데모 지갑 localStorage + `sl_sess` 쿠키) → `.wrangler/e2e-state-4401.json`(Task 10 용, git 제외 폴더).
  - B: 녹음 중 언어 바꾸기 → 마이크 트랙 ended, 렌더러 1개, 새 인사·stt·tts 없음. L: 하루 한도 = 오늘 paid + 열린 주문(실서버 409 `over_limit`, spentTodayUnits 13,000,000 = paid 10 + 열린 3) — 열린 주문은 취소하고 한도는 되돌림(거래 없음). M: 다른 페이지에서 돌아오면 hello 자세 + 인사 1문장(tts 0.63초, 대화 호출 0). C: 마이크 거부 → 빨간 안내 + 글 입력, 375px 에서 안내가 무대 안. D: 375×812 ko 실제 답 + 카드. E: 그림 1장 캐릭터 숨쉬기 + 자막.
  - 스크린숏(실서버 응답): `docs/screens/room-desktop.png`(1440×900 ja, 확인 카드) · `docs/screens/room-mobile.png`(375×812 ko, 답 + 카드). 그때 찍은 파일이다. 같은 이름 파일은 R3에서 한국어 굿즈 답 + 카드로, 재배포 5에서 상품 줄 칩 → 카드(데스크톱) · 스티커 팩 구매 검토(모바일)로 다시 찍었다. 대화로 카드가 나온 R3 장면은 `docs/screens/room-desktop-chat.png`로 남아 있다.
- devnet 거래는 이 2건뿐. 플랫폼 SOL 4.9926 → 4.9896.
- 실서버 대화 첫 바이트(wrangler 로그, 1·2회차 9번): 7.9 · 5.0 · 3.3 · 2.6 · 2.0 · 2.1 · 4.0 · **24.4** · 2.3초. 24.4초(2회차 D, 375 ko)는 그때 Worker 의 상한(본문까지 합쳐 25초)에 0.6초 남기고 들어왔다. 답이 시작된 뒤 0.2초 안에 끝나서 잘리지 않았을 뿐이다.
- 수정 1회차(리뷰 r1 I1): Worker 대화 시간 제한을 "첫 글 조각까지 30초"와 "조각 사이 15초"로 나눴다(`src/worker/chat.js` CHAT_START_MS·CHAT_IDLE_MS). 방은 첫 조각까지 45초, 조각 사이 30초를 기다린다(`src/web/room/chat.js`). 이제 머리글만 오고 첫 글이 늦어도 방의 시계는 멈추지 않는다. Worker 가 먼저 포기하고 사과 문장을 보낸다. 단위 시험은 시간을 줄여서 확인한다: 늦게 시작한 답은 끝까지 읽고, 멈춘 답은 cut, 첫 글이 안 오면 failed.
  - 실서버 1회 확인(같은 4401 상태, scratch 사본에서 띄움): `POST /api/chat`(ja 「冬のボイスパックについて教えて。」) → 200, 머리글 4.8초, 첫 조각 6.0초, 보이스팩 카드 표시와 mood 표시를 포함한 일본어 답 전체. 서버 `chat:` 오류 줄 0, 다시 읽기 0. DGrid 호출 1회, devnet 거래 0.

## Task 11 — Creator Studio + 등록 마법사, 실판매 (2026-12-07)

- `node --test test/studio.test.mjs` → 11개 통과 (가짜 rpc · 가짜 시계 · `makeD1` · 메모리 KV, 네트워크 없음).
  - 배분 행: 공동 제작자 있음 3행(owner 7000 · co 2500 · platform 500), 없음 2행(owner 9500 · platform 500), `validateSplits` 통과 · 받는 사람 토큰 계정 create-idempotent 거래(플랫폼만 서명) · 다른 지갑 수정 403 `not_owner` · 솔루미 수정 403 `read_only`(시드 주인 지갑도) · 3MB 그림 413(아무것도 저장 안 함) · 하루 4번째 등록 429 `studio_daily_limit`(다음 날 됨) · 쇼케이스는 paid + 영수증 있는 주문만 셈(failed · expired 빠짐) · 등록 캐릭터 대화(자기 세계관·상품 카드만)와 구매 배분 · 업로드 허용 목록(확장자 · 선언 형식 · 첫 바이트, 415) · 잘못된 공동 제작자 주소 400 · 토큰 계정 거래 실패 → 502, 상품·파일 없음, 횟수 돌려줌 · 토큰 계정 거래 상한(지갑 12 · 사이트 100 / KST 하루) 429 · 화면 도우미(몫 표시 70%, 그림·가격 검사).
- 실서버: `npx wrangler dev --port 4403 --local --persist-to .wrangler/state-4403` (`.dev.vars` RPC_URL = Helius devnet), D1 = `SOLIVE_STATE=.wrangler/state-4403 npm run db:local` + `seed:local`, KV = `node scripts/put-files.mjs --local --persist-to .wrangler/state-4403`.
- `npm run build && BASE=http://127.0.0.1:4403 node --test test/e2e/wizard.spec.mjs` → **tests 3 · pass 3 · fail 0** (마지막 6회차, 최종 코드).
  - W(1440×900 ko, 데모 지갑 A `Dj1TvcWXgiSYwwjCN7USSaXmsN4VRtXe87nXEdv2haWm`): 스튜디오 첫 탭 "솔루미 (데모 창작자 · 읽기 전용)"(입력 칸 없음) → 마법사 7단계(3MB 그림은 화면에서 거절, 목소리 단계 권한 안내 + 기본 목소리 1개, 중간에 언어 바꿔도 입력 유지) → 공동 제작자(새 주소 `EaL4DsUS2nMZQgRdmesKuhu8r5JWdhAj6Cb2SK2QVu2o`) 25% → 70 / 25 / 5 → 공개: 데모 지갑 로그인 → 캐릭터 `lumen-a73d7160` 등록 → 상품 `pr_9830b77087ea72b8`(이미지 세트 4 tUSDC, 그림 2장) — 서버가 A와 공동 제작자의 토큰 계정 2개를 만들고 confirmed 뒤 상품을 만듦(4.9초) → 링크 복사 + "검수 전이라 공개 목록에는 안 나와요", 공개 목록에 없음 → A 의 "내 캐릭터"는 판매 전 "아직 거래가 없어요".
    - 받는 사람 토큰 계정 2개: https://explorer.solana.com/tx/3Sw918UmGuXiVgWfN1nG8mNXA1FZCpkkELgj2bRTWNbQz53G7kPwZSbyVmbRweNs4mc7atmUr66jouf515BdmXLU?cluster=devnet
  - B(1440×900 ko, 데모 지갑 B `3q9MZC58T3Vq2zH9KfLzGG7D1PVkbCvJGvJfcAgP3VmB`): 링크 → 방 렌더러 `static`, 올린 그림(`/api/character-image/ch_35c7568bcf31dda7`, image/webp, CSP sandbox, nosniff) → 대화: 실제 DGrid 답이 자기 이름·세계관·말투("루멘", 해요체, "반짝")로 소개 + 자기 상품 카드만 → 확인 카드 2.80 / 1.00 / 0.20 → test USDC 받기 → 서명 → **paid** → 보관함에 상품, 원본 `01.png` 200 image/png.
    - 받기 +20 tUSDC: https://explorer.solana.com/tx/xUDeMHdJroeT1DqKDSvVc2yCZs1vJy432r1ZJMzjGdKoRabcEZo7p7utaXT6Cv8ewvYNnWNWTyLZJ8as5SL5X2j?cluster=devnet
    - 루멘 이미지 세트 4 tUSDC → paid: https://explorer.solana.com/tx/23g5eJVx4sZY6EGWkd1cFZDzRB6GUfpAmQAHhDQqeA4VUn1AG786Xm5jGFJFTwwf45HpiqRAJXftSnMr4KuydAKL?cluster=devnet
    - 이어서 솔루미 프리미엄 배경화면 3 tUSDC → paid(쇼케이스 실거래 확인용): https://explorer.solana.com/tx/2suWyXL9uubRsHnLCjkEZxQQPwDamsvpCASo8RjzWdHB2YEMkeeQa8drKKiHT7ib2LuyNb1YGfxMW36fD2DSwW1w?cluster=devnet
  - S: A 의 "내 캐릭터" — 판매 1 · 4.00, 역할 막대 창작자 2.80 / 공동 제작자 1.00 / 플랫폼 0.20, 거래 `23g5eJVx` + Explorer 링크. 체인 잔액(공용 devnet RPC 읽기): A 2.80 tUSDC, 공동 제작자 1.00 tUSDC. 솔루미 탭 — 이번 배경화면 거래가 맨 위, 역할별 증가가 정확히 원작자 +2.10 / 음성·콘텐츠 제작자 +0.75 / 플랫폼 +0.15, 구매자 지갑 없음, 루멘 판매는 안 섞임(이 상태 폴더 누적 3건 · 9.00). 화면에서 가격 4 → 4.5 저장. 실서버 거절: B 가 A 상품 수정 403 · 솔루미 상품 수정 403 `read_only` · 3MB 등록 413 · 같은 지갑 하루 4번째 등록 429.
  - 스크린숏: `docs/screens/studio-desktop.png`(솔루미 탭, 실거래) · `studio-mobile.png`(375, 내 캐릭터) · `wizard-desktop.png`(배분 단계) · `wizard-mobile.png`(375, 상품·가격 단계).
- 앞선 회차(시험·코드 고치는 중, 모두 성공한 devnet 거래):
  - 1회차(공개 뒤 시험 단정 오류로 멈춤) 토큰 계정: https://explorer.solana.com/tx/DVFToSYsKviWsui1VNCyemHHziRfyujwmPhg2T3FaLKZCAxEkku3qf5Q7fCMv3dmMSFk7MNBZHSYjwtxsziCkPH?cluster=devnet
  - 2회차 토큰 계정 https://explorer.solana.com/tx/54TNkPh5FpdjwvycAi7zgpUKckenHkWg6krUzau3HLLwuhjkPWYRWmUhcAsRRP8KsVcDwzPcfK4mGhP3jr8Uk3Mx?cluster=devnet · 받기 https://explorer.solana.com/tx/8LNrawZeyDSiaDeQyJLuLEEfpb5LvVbbKwJf73oR9AzxoWJnB7Lr2PfhpS9f8Rb59TWST8N1DZrWrCwgK4GyLyW?cluster=devnet · 구매 https://explorer.solana.com/tx/38Zr88uXF7ry3ZJk5Nw9SS5Uvnai6Z8Sg5LjMNPMtsCpPmhYXuH798Cq8tPnncbjSAFDcdEQjhakP5Ht9fgLFjNW?cluster=devnet
  - 3회차 토큰 계정 https://explorer.solana.com/tx/3fxaKHhpkCiF538J9UwP1qNzsXNHoyRahnG36LUL4FNHmE1w7M7YgXj2h16FRBmUboQf9GJaBi7o9XU4hfG3CBJK?cluster=devnet · 받기 https://explorer.solana.com/tx/4bq2rkWjC9WbiBiQVrJkWkWwzbcpox2YeXPdaQ6XSethygi3JMCYCqqvkseWbyq7pb6CJRo2pMWepQMLrCamRu73?cluster=devnet · 구매 https://explorer.solana.com/tx/wg2H9Ly6andf2xewKngy9BB4M8DeC212oBuRewTmmPXTNeHLz82hyRcy6va7h3x3gjb56mpqNM6r81zFZfWJ6Pe?cluster=devnet
  - 4회차(새 상태 폴더라 솔루미 판매 0 → 두 칸 모두 "아직 거래가 없어요" 확인, 3 / 3 통과, 토큰 계정 상한 넣기 전 코드) 토큰 계정 https://explorer.solana.com/tx/7BUUynTmXA99YiHr2GvLh9RxXgLtrCaGdbPdyfvjEePqX9fzoFPLRn8DeRRvcWpnB8wUwVVXc8EAYDu7QxNcYkD?cluster=devnet · 받기 https://explorer.solana.com/tx/4rPzCbqp5y3JmqDrFEa24xr7JjpuGWPDJGi5sVeBVg3b6witP1gJXFzyAEkGaBJ8uKWsqwqPTBqwn7m7PjJdyEAC?cluster=devnet · 구매 https://explorer.solana.com/tx/5Bn7yKXzBBYSr1BRfztNWQPhdyqw7MGnHPXyuVshRBHoJdZPVQ26GpN5z79PbyRJghvYEYUZVSHtwHaPAfgV4LSQ?cluster=devnet · 솔루미 배경화면 https://explorer.solana.com/tx/3iSwdfVVgtsPXUj6JhLfnuU5G43uJ8EBqMM1imSBBvqtB62wXB9ZHYnuwvBtY2U99EMjEzqAs1DGfwUnJSUE5PgJ?cluster=devnet
  - 5회차(S 가 판매 전 화면을 다시 안 불러 멈춤 — 시험 흐름 문제, 6회차에서 고침) 토큰 계정 https://explorer.solana.com/tx/z6Hpzr7QqRifHoWECJ4autWeVQSv1Gvdi2g1x51GmbJZpyyd9LkD6G9mWGgfoa3QyXiGBudrrAd5F8BTiZ6iDiL?cluster=devnet · 받기 https://explorer.solana.com/tx/3YkvQdrWf5zDnqyXzjqR12eBdHFyvpPgR99ALXXiQXR2TWhFxpkPYugoor3uT5fKheBWkN3vtUom7unio8m8tYP7?cluster=devnet · 구매 https://explorer.solana.com/tx/3Rek9ps8nZh12WWL72jU5PxUiwprvLPMkzuFf55WtLQ6gQruobHf29QH5Ayd9FwsBMqaCoP2vyjVwwse6M3ZZfJT?cluster=devnet · 솔루미 배경화면 https://explorer.solana.com/tx/4NFjta5Kz5BzRjW8B8myufqyESzGGS8maikT7U7g7mM9V89g8gmnPagDhvAP8YU48g53yTXHBBiCW9yzr5PqdaC4?cluster=devnet
- 이 작업의 devnet 거래 19건(전부 성공: 1 + 3 + 3 + 4 + 4 + 4). 플랫폼 SOL 4.9964 → 4.9827 (같은 시간 다른 작업의 거래 2건 포함).

## 배포본 — https://solive.pokkilab.workers.dev (2026-12-07, Task 13-deploy)

- Cloudflare: pokkilab 계정(workers.dev 하위 도메인 `pokkilab`). 새로 만든 자원: D1 `solive`(`3232fbf5-fa7f-444f-877b-804184a7e479`, APAC), KV `FILES`(`a3d8c877b54e44a4a145fdf1f6b073a6`), Worker `solive`(workers.dev, 버전 미리보기 주소 끔). 실서버 확인은 버전 `c2868d9f-24ab-49f1-8e1e-6ab02685ce30`에서 했다.
- `npm run db:remote` → `0001_init.sql` 적용. `npm run seed:remote` → 캐릭터 1(솔루미, 공개) · 상품 3 · 배분 9행(7000 / 2500 / 500), 주소는 `seed/addresses.json`의 devnet 주소. `node scripts/put-files.mjs --remote` → 유료 원본 13개(보이스팩 6 · 배경화면 2 · 컬렉션 5).
- Worker secret 7개(`npx wrangler secret list` 이름): `PLATFORM_SECRET` · `DGRID_API_KEY` · `ELEVENLABS_API_KEY` · `ELEVENLABS_VOICE_ID` · `RPC_URL`(Helius devnet) · `SESSION_SECRET` · `IP_SALT`. 값은 파일에서 읽어 `wrangler secret put`의 stdin으로만 넘겼다. `SESSION_SECRET`·`IP_SALT`는 배포용으로 새로 만든 무작위 32바이트다(로컬과 다름, 어디에도 저장하지 않음). `DEMO_BUYER_SECRET`·`CREATOR_*_SECRET`은 올리지 않았다.
- `wrangler.toml`: `[vars]`에서 `RPC_URL`을 뺐다(같은 이름의 secret). `[observability] enabled = false`(판정 R36), `preview_urls = false`.
- `npm run build && npx wrangler deploy` → 정적 파일 33개, 바인딩 DB · FILES · ASSETS · CLUSTER · MINT · PLATFORM_ADDR.

### 실서버 확인

- `GET /api/config` → 200 `{"cluster":"devnet","mint":"9GpK…qwj9","symbol":"tUSDC","decimals":6,"platform":"EuNu…any1","label":"test USDC · devnet"}`. `GET /api/characters?listed=1` → 솔루미 1명.
- 비밀 값 검사(배포본): `public/` 아래 파일 33개 + `/` + API 응답 16개, 모두 50번 요청(로그인 쿠키를 붙인 요청 포함). 응답 본문과 머리글에서 `.dev.vars` 값(8자 이상, 9개 — `test/no-secrets.test.mjs`와 같은 규칙), `SSNS/.env`의 Helius 키, 글자 `api-key`를 찾았다 → **0건**. 값은 출력하지 않았다.
- 파일 응답(데모 지갑 로그인 쿠키): `GET·HEAD /api/files/solumi_winter_voice/ko-1.mp3` → 200 `audio/mpeg`, `content-security-policy: sandbox; default-src 'none'`, `x-content-type-options: nosniff`, `inline`(`?download=1` → `attachment`), `private, max-age=3600`. 사지 않은 배경화면 403, 없는 파일 404, 쿠키 없음 401(이 셋은 JSON 오류라 nosniff만 붙음). 등록 캐릭터 그림 `GET /api/character-image/<id>` → 200 `image/webp`, 같은 CSP · nosniff.
- 배포 Worker(`CF-Worker` 머리글이 붙는 바깥 요청)에서 DGrid · ElevenLabs · Helius가 동작한다: 방 e2e A에서 받아쓰기 1.03초, 대화 첫 바이트 3.97초, 목소리 1.75초(`eleven_v4_turbo`). 받기 · 주문 · 검증 · 토큰 계정 만들기는 모두 secret `RPC_URL`(Helius devnet)로 갔다.
- e2e(모두 `BASE=https://solive.pokkilab.workers.dev`, 스크린숏은 `SHOTS_DIR=` scratch 폴더 — `docs/screens/`는 바꾸지 않음):

  | 명령 | 결과 |
  |---|---|
  | `node --test --test-timeout=180000 test/e2e/landing.spec.mjs` 1회차 | 8 통과 · 1 실패: 마지막 "no page errors"가 `404 /img/products/solumi_winter_voice.jpg` 1건을 잡음(배포 2분 안). 바로 뒤 curl은 200 |
  | 같은 명령 2회차 | **9 / 9 통과** |
  | `E2E_STORAGE_OUT=<scratch>/e2e-state-deployed.json node --test --test-timeout=300000 test/e2e/room.spec.mjs` | **9 통과 · 0 실패 · 1 건너뜀**(F는 대역 전용). A(ja 음성 질문 → 일본어 답 + 카드 → 데모 지갑 → test USDC 받기 → **paid**) · B · L · M · N · C · D · E · no page errors |
  | `E2E_STORAGE_STATE=<scratch>/e2e-state-deployed.json node --test --test-timeout=300000 test/e2e/collection.spec.mjs` | **10 통과 · 0 실패 · 6 건너뜀**(대역 전용). 보이스팩 6트랙이 각자 자기 파일을 재생, Explorer 링크 devnet, 401 · 세션 만료 → 로그인 안내 |
  | `node --test --test-timeout=300000 test/e2e/wizard.spec.mjs` | **3 / 3 통과**. W: 마법사로 '루멘' 등록 + 공동 제작자 25% → 받는 사람 토큰 계정 2개 confirmed 뒤 상품 생성(7.0초). B: 다른 데모 지갑이 링크로 들어가 대화 → 카드 → **paid**(2.80 / 1.00 / 0.20) → 솔루미 배경화면 **paid**. S: Studio 판매 표시, 가격 수정, 거절 403 · 403 · 413 · 429 |

- 콘솔 오류: 네 spec의 "no page errors"가 랜딩 · Explore · 방 · 보관함 · Studio · 마법사에서 통과(landing 1회차의 자산 404 1건 빼고).
- 배포본 devnet 거래(모두 finalized, 공용 devnet RPC `getSignatureStatuses`로 다시 확인, 금액은 체인의 토큰 잔액 변화):

  | 무엇 | 거래 | 확인 |
  |---|---|---|
  | 방 데모 지갑 `A35W2yxhZfwM8WWo4K5kCdxCNLb9nbTWuFU1PcerUz46` test USDC 받기 +20 | https://explorer.solana.com/tx/stF3hySZxf6Gu8cYgMyqVetYx2rD1tZy2ACs84nTgQ5hsYvALKnd8cdtNGib7KdafdNHBBHQAk3Rv6f4uN3WAGU?cluster=devnet | slot 530443172 |
  | **솔루미 겨울 보이스팩 10 tUSDC → paid** (주문 `ord_163f6227ddd0ff6b7c68b430`) | https://explorer.solana.com/tx/3978u1rGnSb5rTjocTEEAkyLr4Zv4cNK6Sc6KKD4spuM4Lq6g99FoXg2wbZSkTR1edsPH322HKxcDPpecgejtR45?cluster=devnet | slot 530443190, 메모 `solive:ord_163f6227ddd0ff6b7c68b430`, +7.00 / +2.50 / +0.50 |
  | 등록 캐릭터 받는 사람 토큰 계정 2개(A `Fa5pC2wvmuWKNcmoXEdRz1ouTSuqBxcVpn3E7AnpXerh` + 공동 제작자 `Hys723YW6PKhn8a8Be6HAefuvsjv88RFsw7ZqEnTapxk`) | https://explorer.solana.com/tx/45YpEVkqFLs6SYruTT8uhabc3wKyoUZzLDS1Qe68GafDJHMF7PrHr9Mwmi7Wf3FEhu7AimNo2LVkdXMJXAvtQUh5?cluster=devnet | slot 530443793 |
  | 구매자 B `8qGykavg7mJihzUxavgeNrAK3vWTw1EGPSagugCoPftU` test USDC 받기 +20 | https://explorer.solana.com/tx/41q3mmuVVSmEabpVXzS4YwakAuFQ6YcMzCMmQCwyY7neVW1HQ9xPZAk8bxv93vMn7JBGT9AH8RPxkqhgrToGMbQx?cluster=devnet | slot 530443903 |
  | **등록 캐릭터 '루멘' 이미지 세트 4 tUSDC → paid** (주문 `ord_339b75dffe53869c92d8cd47`) | https://explorer.solana.com/tx/5EERFTSxnRjY3FY5pHDtPJMr4sSL1hzvj5bFg4mP8jCABm7AUE9e6kdYvUdSh7eKUNh6obHe2W6FeuLYcLgb3A8b?cluster=devnet | slot 530443922, +2.80 / +1.00 / +0.20 |
  | **솔루미 배경화면 3 tUSDC → paid** (주문 `ord_ddb3a31cac1ef85e8c78d813`) | https://explorer.solana.com/tx/2NQFXhZee7qvKPYP4m6Ptqaca5ZCENnyLTR1Sa9i8Uz1jos2m4TZGNPYwK4JBE4Fy9y96sUuiaJ9CQqNyr1mWQKr?cluster=devnet | slot 530443961, +2.10 / +0.75 / +0.15 |

  - 배포본 D1: 위 paid 3건 모두 `payment_receipts` 와 지급 행(payouts)이 있다. 방 e2e L이 만든 배경화면 주문 1건은 보내지 않고 취소했다(체인에 없음 확인).
- 플랫폼 SOL: 4.982671 → **4.979608**(−0.003063). 거래 6건의 플랫폼 계정 변화 합과 같다: 토큰 계정 4개(받기 2 · 받는 사람 2) 각 754,475 lamports + 수수료.
- 판정 R36: `wrangler tail`을 확인 내내 scratch 파일로만 받았다. Worker 실행 192건, `console.*` 로그 0건, 예외 0건, 글자 `api-key` 없음(false), 나온 호스트는 `solive.pokkilab.workers.dev`뿐. 이번 확인 중에는 실패 경로(console.error)가 한 번도 일어나지 않아, 실패 로그에 RPC 주소가 섞이는지는 실제 오류로는 보지 못했다.
  - 보충(로컬 workerd, 배포본 아님): 배포와 같은 `@solana/kit` 운영 빌드(`NODE_ENV=production`)로 가짜 키가 든 RPC 주소에 실패 10가지를 일으켰다(연결 거부 · DNS 실패 · HTTP 401 · 429 · 500 · JSON-RPC 오류 · 깨진 JSON · 연결 끊김 · TLS 실패 · 시간 초과). `orders.js`의 잔액 조회 로그와 같은 형식으로 만든 문구 10건 모두, kit 오류에 붙는 base64 context를 풀어 본 것까지 주소 · `api-key` · 키가 없었다. 배포 엣지의 fetch 오류 문구는 로컬 workerd와 다를 수 있다.
- 배포본에 남은 시험 데이터: 마법사 e2e가 지갑 A로 등록한 캐릭터 3개(루멘 `lumen-cfeba998` + 하루 한도 시험용 "시험 둘" · "시험 셋"). 모두 공개 목록 밖(`listed=0`)이다.

### 재배포 (최종 수정 묶음 뒤)

2026-12-07 21:13 KST. 최종 리뷰의 수정 묶음 세 개를 같은 Worker에 다시 올렸다. D1 · KV · secret은 그대로 두었다.

- 수정 묶음: g1 = F1(등록 상품 가격 상한 100 → 20 tUSDC), g2 = F2 · F3(결제 실패 코드별 문구, 지갑 시간 초과 · 지갑 오류 · 로그인 필요 · 운영 지갑 SOL 부족 문구), g3 = F4 · F5 · F6(목소리 로그에 상대 서버 본문을 남기지 않음, test USDC 받기 방문자당 하루 3번 · 사이트 100번, chat 시간 시험 여유). 받기 상한은 이제 지갑당 1 · 방문자당 3 · 사이트 100이다(앞 Task 4 절의 "사이트 500"은 그때 값).
- 단위: `node --test test/` → **278 / 278 통과**(재배포 전, 첫 실행).
- 새 마이그레이션이 없다: `npx wrangler d1 migrations list solive --remote` → "No migrations to apply". 그래서 `npm run db:remote`는 돌리지 않았다.
- `npm run build && npx wrangler deploy` → 버전 `9b0552ab-7e63-4b6e-a23b-930fc39ea304`. 새로 올라간 정적 파일은 `app.js` 1개다(나머지 32개는 그대로). 배포본 `/app.js`는 로컬 빌드와 바이트가 같다. secret 이름 7개는 그대로다(`npx wrangler secret list`).
- `GET /api/config` → 200, 앞과 같은 값, `cache-control: no-store`, `x-content-type-options: nosniff`.
- 화면 로드: 헤드리스 Chrome(1440×900, ko)으로 `#/` · `#/explore` · `#/room/solumi` · `#/studio` · `#/studio/new` · `#/collection`을 로그아웃 · 로그인 상태에서 한 번씩, 모두 12번 열었다. 페이지 오류 0, 콘솔 오류 0, 실패한 정적 파일 0이다. 로그아웃 보관함의 `GET /api/collection` 401 1건은 로그인 안내 단계다.
- e2e(모두 `BASE=https://solive.pokkilab.workers.dev`, 스크린숏은 scratch 폴더 — `docs/screens/`는 바꾸지 않음):

  | 명령 | 결과 |
  |---|---|
  | `node --test --test-timeout=180000 test/e2e/landing.spec.mjs` | **9 / 9 통과**(배포 약 1분 뒤 시작, 자산 404 없음) |
  | `E2E_STORAGE_OUT=<scratch>/e2e-state-deployed.json node --test --test-timeout=300000 test/e2e/room.spec.mjs` | **8 통과 · 1 실패 · 1 건너뜀**(F는 대역 전용). A(ja 음성 질문 → 일본어 답 + 카드 → 새 데모 지갑 → test USDC 받기 → **paid**) · B · L · M · N · D · E · no page errors 통과. 실패는 C 안의 두 번째 방 열기(375 px)다. `page.goto`가 `load`를 30초 안에 받지 못했다. 그때 이 맥의 load average가 20을 넘었다 |
  | 같은 spec에서 C만 다시(`--test-name-pattern="^(C · microphone denied\|no page errors)"`) | **2 / 2 통과**(C 26초). 마이크 거부 안내, 글 입력, 375 px 안내 위치 모두 맞음 |
  | `E2E_STORAGE_STATE=<scratch>/e2e-state-deployed.json node --test --test-timeout=300000 test/e2e/collection.spec.mjs` | **10 통과 · 0 실패 · 6 건너뜀**(대역 전용). 새 지갑이 산 보이스팩 6트랙 재생, Explorer 링크 devnet, 401 · 세션 만료 → 로그인 안내 |

- 대화 · 목소리(방 e2e A, 배포 Worker): 받아쓰기 1.01초, 대화 첫 바이트 4.80초, 목소리 1.92초(`eleven_v4_turbo`). M의 인사 목소리 1.25초(`eleven_v4_turbo`).
- devnet 거래(모두 finalized, 공용 devnet RPC로 다시 확인):

  | 무엇 | 거래 | 확인 |
  |---|---|---|
  | 방 새 데모 지갑 `CYi6PACVqs5wMnkfvxdye77FwRMyiQ83MGkM2KzLuzL7` test USDC 받기 +20 | https://explorer.solana.com/tx/4guDR2p6cQbcDFiUGSVXnWS8H3eJrQKSReZFk2aJwsZZsHM4R4V4VrKyEur3JurRRBuXxjRWTAQxXjs28np7MKJC?cluster=devnet | slot 530459237 |
  | **솔루미 겨울 보이스팩 10 tUSDC → paid** (주문 `ord_c5c95a9cf2848bbe749e1932`) | https://explorer.solana.com/tx/47qs56X3CeFAGPBTH3aieYAT5J4Xiz8663ocFDCsB91XzSanptnv8dAUmzCK2jd4VUEhZW228cTfaHDJWsthkPkK?cluster=devnet | slot 530459255, 메모 `solive:ord_c5c95a9cf2848bbe749e1932`, +7.00 / +2.50 / +0.50 |

  - 배포본 D1: 이 주문은 paid이고 `payment_receipts` 1행과 지급 행 3개가 있다. 방 e2e L이 만든 배경화면 주문은 보내지 않고 취소했다(cancelled, 체인에 없음 확인).
- 받기 상한(F5)이 배포본에서 돈다: 배포본 D1 `usage`에 오늘 방문자 키(`faucet:v:<해시>`) 1이 생겼다. 사이트 키 `faucet:all`은 3이다(앞 배포 때 2 + 이번 1). 방문자 키는 새 코드에만 있다.
- 비밀 값 검사(배포본, 앞과 같은 방법): `public/` 파일 + `/` + API 응답, 모두 48번 요청(로그인 쿠키 포함)에서 `.dev.vars` 값 · Helius 키 · 글자 `api-key`가 나왔는가 → **false(0건)**. 값은 출력하지 않았다. 파일 응답 머리글(CSP · nosniff · inline/attachment · `private, max-age=3600`, 403 · 404 · 401)은 앞과 같다.
- 판정 R36: `wrangler tail`을 확인 내내 scratch 파일로만 받았다. Worker 실행 144건, `console.*` 로그 0건, 예외 0건, 글자 `api-key` false, Helius false, 나온 호스트는 `solive.pokkilab.workers.dev`뿐이다. 이번에도 실패 경로는 한 번도 일어나지 않았다. 받은 파일은 집계한 뒤 지웠다(요청 쿠키가 들어 있어서).
- 플랫폼 SOL: 4.979608 → **4.978838**(−0.000769 = 받기 1건의 토큰 계정 rent + 수수료 759,475 lamports + 결제 수수료 10,000 lamports).
- 다시 돌리지 않은 것: `wizard.spec`(배포본에 시험 캐릭터가 더 생기고 devnet 토큰 계정 거래가 나간다). 그래서 F1(가격 상한 20)은 배포본 화면에서 직접 누르지 않았고, 단위 시험과 수정 묶음 g1의 대역 화면 확인만 있다. 대역 `room.spec`(`STUB_PORT=4420`)은 재배포 뒤 두 번 돌렸지만 두 번 다 맥 load average가 90~130으로 치솟은 때였다. 1회차 4 / 10(마이크 녹음 끝 감지 · 인사 자세 대기 시간 초과와 그 뒤 연쇄 실패), 2회차 8 / 10(A 결제 · B · L · M · N · D · F · no page errors 통과, C는 마이크 버튼 클릭 30초 초과, E는 방 그림 30초 초과 — 둘 다 단정 실패가 아니라 Playwright 대기 시간 초과)이다. 그래서 요약의 대역 칸은 앞 값을 그대로 두었다. C · E는 배포본에서 통과했다.

### 재배포 2 (후속 묶음 FU 뒤)

2026-12-07 22:31 KST. 후속 묶음 FU를 같은 Worker에 다시 올렸다. D1 · KV · secret은 그대로 두었다. 이번 확인에서는 test USDC 받기 · 결제 · 마법사 등록을 하지 않았다(이 맥 IP의 오늘 받기 횟수와 devnet SOL을 아낌).

- FU가 바꾼 것: 서버 오류 로그에 오류 메시지 · 원인 · 본문을 남기지 않는다(이름 · 코드 · HTTP 상태만, `src/worker/logsafe.js`). 같은 네트워크에서 받기 횟수를 다 쓰면 방 카드에 전용 문구가 나온다. 받기 상한을 `wrangler.toml` `[vars]`의 `FAUCET_PER_VISITOR` · `FAUCET_SITE_PER_DAY`로 바꿀 수 있다. 받기 뒤 제출에서 잔액 거절이 나면 "아직 잔액에 안 보여요" 문구를 붙이지 않는다. 마법사 가격이 0.1 미만이면 하한 문구가 나온다. `/api/files/*`의 오류 JSON에도 파일 응답과 같은 CSP · nosniff가 붙는다.
- 단위: `node --test test/` → **292 / 292 통과**(재배포 2 전, 첫 실행, 17.3초). 파일마다 따로 돌린 합도 292다.
- 새 마이그레이션이 없다: `npx wrangler d1 migrations list solive --remote` → "No migrations to apply". `npm run db:remote`는 돌리지 않았다.
- `npm run build && npx wrangler deploy` → 버전 `ef797244-8c47-49b7-bc2f-99b15141524b`(앞 버전 `9b0552ab…`). 새로 올라간 정적 파일은 `app.js` 1개(319.4kb)이고 나머지 32개는 그대로다. 바인딩에 `FAUCET_PER_VISITOR ("3")` · `FAUCET_SITE_PER_DAY ("100")`가 더해졌다. 배포본 `/app.js`는 로컬 빌드와 바이트가 같고, 새 문구 키(`faucet_used_here` · `check.priceLow`)가 들어 있다. secret 이름 7개는 그대로다.
- `GET /api/config` → 200, 앞과 같은 값, `cache-control: no-store`, `x-content-type-options: nosniff`.
- 화면 로드(로그인 없이): 헤드리스 Chrome(1440×900, ko)으로 `#/` · `#/explore` · `#/room/solumi` · `#/studio` · `#/studio/new` · `#/collection`을 한 번씩 열었다. `body[data-page]`가 각각 landing · explore · room · studio · wizard · collection이고, 페이지 오류 0, 콘솔 오류 0, 실패한 정적 파일 0이다. 보관함의 `GET /api/collection` 401 1건은 로그인 안내 단계다.
- `/api/files/*` 오류 머리글: 쿠키 없이 `GET /api/files/solumi_winter_voice/ko-1.mp3` · `/api/files/anything/at-all.bin` · `/api/files/nope/x.html`과 `HEAD /api/files/anything/at-all.bin` → 모두 401 JSON `login_required`, `content-security-policy: sandbox; default-src 'none'`, `x-content-type-options: nosniff`, `cache-control: no-store`. 데모 지갑 쿠키로 부른 사지 않은 배경화면 403 · 없는 파일 404도 같은 CSP · nosniff를 받았다(재배포 때까지 이 오류들에는 nosniff만 있었다). 다른 API 오류(`GET /api/me` 401)에는 CSP가 없다(바뀌지 않음).
- e2e: `BASE=https://solive.pokkilab.workers.dev SHOTS_DIR=<scratch> node --test --test-timeout=180000 test/e2e/landing.spec.mjs` → **9 / 9 통과**(배포 약 2분 뒤 시작, 자산 404 없음).
- 비밀 값 검사(배포본, 앞과 같은 방법): `public/` 파일 + `/` + API 응답, 모두 52번 요청(로그인 쿠키를 붙인 읽기 요청 포함)에서 `.dev.vars` 값 · Helius 키 · 글자 `api-key`가 나왔는가 → **false(0건)**. 값은 출력하지 않았다.
- 판정 R36: `wrangler tail`을 확인 내내 scratch 파일로만 받았다. 일부러 오류 경로를 불렀다: 없는 주문 조회(쿠키 있음 404 `no_order` 2번, 쿠키 없음 401), 잘못된 주문 id 404, 없는 캐릭터 404, 없는 캐릭터 그림 404, 없는 파일 404, Origin 없는 `POST /api/chat` 403 `bad_origin`, 없는 라우트 404. 잡힌 실행 64건(ok 62 · canceled 2), `console.*` 로그 0건, 예외 0건, 글자 `api-key` false, Helius false, 나온 호스트는 `solive.pokkilab.workers.dev`뿐이다. 받은 파일은 집계한 뒤 지웠다.
  - 이 오류 경로들은 정상 4xx라 `console.error`를 부르지 않는다. RPC 실패 같은 실제 실패 로그는 이번에도 배포본에서 보지 못했다. 로그에 키 · URL이 안 남는 것은 단위 시험(`orders-logs` 5개 · `chat` 1개, 가짜 키)이 확인한다.
  - tail 캡처에는 비밀 값 검사 스크립트의 API 요청 몇 건이 빠졌다(`wrangler tail`은 모든 실행을 보장하지 않는다). 일부러 부른 오류 경로는 모두 잡혔다.
- 플랫폼 SOL: 4.978838 → **4.978838**(변화 없음, 거래 0건).
- 다시 돌리지 않은 것: `room.spec` · `collection.spec` · `wizard.spec`(받기 · 결제 · 등록이 나간다). 그래서 같은 네트워크 받기 문구, 제출 잔액 거절 문구 고침, 가격 하한 문구는 배포본 화면에서 직접 보지 않았다. 근거는 단위 시험(room-checkout 26 · studio 15 · faucet 11), FU의 대역 e2e(복사본, room.spec A · L · F · no page errors 4 / 4, 같은 네트워크 문구 카드 ko · en · ja), 배포본 `/app.js` = 로컬 빌드다. `[vars]` 받기 상한은 배포 출력의 바인딩으로만 확인했고, 받기를 하지 않아 배포본에서 동작은 보지 않았다.

### 재배포 3 (모션 · 언어 · 굿즈)

2026-12-08 00:42 KST. 모션(M) · 언어(L) · 굿즈(G) 작업과 통합 단계(R3)의 고침을 같은 Worker에 올렸다. secret은 그대로 두었다. 원격 D1에는 시드를 다시 넣었고, KV에는 새 상품 원본을 올렸다.

- 바뀐 것
  - 모션(M): 숨이 들숨 40 · 날숨 48 · 멈춤 12 리듬이 됐다. 얕은 숨 4~7번에 한 번 깊은 숨을 쉰다. 쉬는 동안 고개가 조금 흔들리고, 깜박임 간격이 들쭉날쭉해졌으며 표정이 바뀔 때도 깜박인다. 감정마다 고개 몸짓이 다르고, 고개는 스프링처럼 따라온다. 답의 기분 표정은 그 문장이 들리기 0.15초 전에 바뀐다. 이 마지막 연결은 R3가 방(`room.js`)에 붙였다.
  - 언어(L): 방이 받아쓰기에 지금 대화 언어를 힌트(`?hint=`)로 붙인다. Scribe가 셋 밖 언어를 말하거나 자신 없는 다른 언어를 말하면 힌트로 한 번 더 받아 적는다(판정 R38). 답은 늘 ko · en · ja 중 하나다.
  - 굿즈(G): 솔루미 상품이 3종에서 9종이 됐다. 모닝콜 보이스 6 · 생일 축하 보이스 4 · 겨울밤 배경화면 3 · 별빛 일러스트 4 · 스티커 팩 2 · 프로필 아이콘 2 tUSDC가 더해졌다. 배분은 모두 7000 / 2500 / 500이다.
  - R3 고침 1: 답의 마지막 문장이 소리 · 자막 없이 버려지던 기존 버그를 고쳤다. 한 문장 답은 통째로 버려졌다. `send()`가 마지막 문장을 내보내기 전에 답을 놓아 버린 탓이다.
  - R3 고침 2: 보관함 갤러리에서 정사각 그림(스티커 · 아이콘)이 정사각 칸에 들어간다. 전에는 2:3 칸이라 양옆이 잘렸다.
    - 한계: 칸 모양은 그림이 로드된 뒤에 정한다. 그래서 스크롤해서 늦게 로드되는 칸은 2:3에서 1:1로 한 번 바뀐다. 정사각과 2:3이 섞인 세트는 줄 높이가 고르지 않다. 솔루미 상품은 세트마다 모양이 하나라 해당이 없고, 등록 캐릭터가 올린 이미지 세트에서는 생길 수 있다.
- 단위: `node --test test/` → **330 / 330 통과**. 배포 전에 2번 돌렸다(15.8초 · 16.2초).
- 대역 e2e
  - `room.spec`(`STUB_PORT=4421`): **11 / 11**. 새 시험 "한 문장 답이 소리 나고, 표정이 소리 바로 전에 바뀐다"에서 표정이 152ms 먼저 바뀌었다.
    - 1회차는 10 / 11이었다. 새 시험이 인사가 끝나기 전에 입력칸을 눌러, 인사가 그 뒤에 `/api/tts`로 갔다.
    - 대기를 '인사 자세 → 자세 끝 → 말하는 중 아님'으로 고쳤다. 배포 전에는 새 시험과 no page errors만 돌렸고(2 / 2), 전체 11 / 11은 배포 뒤(01:07)에 돌렸다. 코드는 같다.
    - 리뷰 r1(I1)이 같은 실패를 다시 냈다(1회차 10 / 11, 2회차 11 / 11). 원인은 `renderer.gesture()`다. 자세는 1700ms 뒤에 끝나지만 약속은 260ms 더 뒤에 풀리고, 그때서야 `greet()`가 인사를 `speaker.say`에 넘긴다. 그 사이에는 자세도 없고 말하는 중도 아니라서, 그 틈에 누르면 인사가 클릭 뒤에 나갔다.
    - 수정 1회차: 시험이 `speaker.say`에 들어온 줄을 기록하고, 인사 줄이 실제로 넘어간 뒤 조용해질 때까지 기다린다. 시험 파일만 바뀌었다(`room.js` · 빌드 · 배포본 그대로).
      - 거꾸로 확인(scratch 사본): 클릭과 입력 사이에 1.5초를 끼우면 예전 대기는 매번 실패했다. 리뷰와 같은 증상으로, 인사와 '좋아요.'가 둘 다 `/api/tts`로 갔다. 새 대기는 통과했다.
      - 그 뒤 R3 시험만 3 / 3, 전체 **11 / 11 × 2회**(load 4~9). 표정 선행은 152 · 154ms였다.
      - 헤드리스에서는 인사도 클릭 전에 소리로 나간다(`voice: true`, 대역 `/api/tts`라 비용 없음). 아래 영상 절의 `hasBeenActive`와 같은 사정이다.
  - `collection.spec`: **17 / 17**. 정사각 칸 시험이 더해졌다.
  - 거꾸로 확인: 고치기 전 `room.js`로는 새 room 시험이 실패한다('좋아요.'가 `/api/tts`로 가지 않음). `onFace: applyMood`를 빼면 e2e와 단위 시험 1개가 실패한다.
- 원격 데이터
  - `npm run seed:remote` 전에 SQL을 읽었다. `INSERT OR REPLACE`는 창작자 · 솔루미 캐릭터 · 시드 상품 9개 · 그 배분만 쓴다. 주문 · 영수증 · 지급 · 보관함 표는 건드리지 않는다. D1 표에는 외래 키가 없다.
  - 앞뒤를 SELECT로 비교했다.
    - 상품은 4개에서 10개가 됐다(솔루미 3 → 9, 등록 캐릭터 1). 배분은 12행에서 30행이 됐다. 원래 있던 행의 내용은 그대로다.
    - 주문 6 · paid 4 · 지급 12 · 영수증 4 · 보관함 4도 그대로다(주문 표 해시가 같음).
    - 다만 시드가 다시 쓴 솔루미 상품 3개와 솔루미 캐릭터의 `created_at`은 시드 시각으로 바뀌었다(OR REPLACE라서).
  - `node scripts/put-files.mjs --remote`: 이미 있는 파일을 건너뛰는 기능이 없다. 그래서 41개를 모두 올렸다(새 28개, 기존 13개는 같은 바이트로 다시 씀). 표본 4개의 sha256이 로컬과 같다.
- `npm run build && npx wrangler deploy` → 버전 `f9d35c82-b93d-4fc8-bd82-34dfcf048af3`(앞 버전 `ef797244…`).
  - 새로 올라간 정적 파일은 12개다: `app.js` 325.6kb · css 3개 · 새 미리보기 그림 6개 · 소리 2개. 29개는 그대로다.
  - 배포본 `/app.js`(333,435바이트)와 `collection.css`는 로컬 빌드와 바이트가 같다. 새 공개 미리보기 8개는 모두 200이다.
  - 산 사람만 받는 파일은 쿠키 없이 부르면 401이다.
- 화면 로드(로그인 없이, 1440×900 ko): `#/` · `#/explore` · `#/room/solumi` · `#/studio` · `#/studio/new` · `#/collection`.
  - 페이지 오류 · 콘솔 오류 · 실패한 정적 파일이 모두 0이다.
  - 방 위 상품 줄 9개, Studio 굿즈 9개가 보인다.
  - 랜딩에는 "굿즈 9종 2.00–10.00 tUSDC 방에서 모두 보기"가, Explore에는 "외 8종"이 나온다. 꼬리표는 "2D 원화 애니메이션 · Live2D 아님"이다.
- e2e: `BASE=https://solive.pokkilab.workers.dev SHOTS_DIR=<scratch> node --test test/e2e/landing.spec.mjs` → **9 / 9 통과**.
- 대화(배포본, 1440×900 ko 방 하나에서 차례로). 소리는 꺼 두었다(`/api/tts` 0회).

  | 질문 | 요청 lang | 답 언어 | 카드 | 응답 | 첫 바이트 |
  |---|---|---|---|---|---|
  | 굿즈 뭐 있어? | ko | 한국어 | `solumi_collection` | 200 | 23.9초 |
  | Do you have any stickers? | en | 영어 | `solumi_sticker_pack` | 200 | 24.1초 |
  | 冬のボイスパックについて教えて。 | ja | 일본어 | `solumi_winter_voice` | 200 | 24.3초 |

  - 첫 바이트는 브라우저가 `/api/chat`을 보낸 뒤 응답 첫 바이트까지다(Playwright `responseStart`). 세 번 모두 24초 안팎으로, Worker가 첫 글자를 기다리는 한도(`CHAT_START_MS` 30초)까지 6초 남짓 남았다. 앞 배포 절들의 3.97 · 4.80초보다 훨씬 느리다. 같은 시간대의 영상 녹화에서는 답이 질문 뒤 5초 안팎에 왔다. 그래서 그때 DGrid가 느렸던 것으로 본다. 다만 데모 날 같은 일이 생기면 30초를 넘겨 사과 문구가 나올 수 있다.
  - 한국어 답은 겨울밤 배경화면 · 프로필 아이콘 · 스티커 팩 · 보이스팩을 말로 소개했다. 카드는 답마다 1장이라는 서버 규칙 때문에 스페셜 컬렉션 1장만 나왔다. 새 상품 카드는 영어 답(스티커 팩)에서 나왔다. 일본어 답의 카드는 질문한 그 상품(기존 겨울 보이스팩)이다.
- 받아쓰기: macOS `say`(Yuna)로 2.7초짜리 한국어 webm을 만들었다. `POST /api/stt?hint=ko` → 200 `{"text":"굿즈 뭐 있어? 스티커 팩 보여줘.","lang":"ko"}`, 2.3초. 다시 받아 적지 않았다.
- 구매(375×812 ko, 새 데모 지갑 `DQSi62qdRBAnDeTs22HD1xsCTnvqVfQHvk4iY5kMhiMe`)
  - 흐름: 상품 줄의 스티커 팩 → 카드 → 구매 검토. 확인 카드에는 2.00 tUSDC, 원작자 1.40 · 음성·콘텐츠 제작자 0.50 · 플랫폼 0.10, DEVNET이 나왔다.
  - 그다음 데모 지갑 로그인 서명 → test USDC 받기 1회 → 서명 확인 창(받는 사람별 금액, "데모 지갑 · devnet 전용 키로 서명해요") → 서명. 서명 4.9초 뒤 **paid**가 됐다.
  - paid 뒤 "보관함에서 보기" 버튼이 나왔다. 상품 카드에 보유 표시(`.pcard__owned`)가 붙었고, 감사 인사 "고마워요, 보관함에 바로 넣어 뒀어요!"가 나왔다. 화면에 가로 넘침이 없었다.
  - 배포본 D1: 주문 `ord_baa04677235cf44d15f89e78` paid, 영수증 1행(slot 530512668), 지급 3행(1,400,000 / 500,000 / 100,000 단위).
  - 보관함(같은 브라우저 상태, 1440×900 · 375×812)
    - '솔루미 스티커 팩' 1개에 그림 8장이 모두 열렸다: `/api/files/…` 200 × 8, 512×512 PNG.
    - 8칸 모두 정사각(가로세로 비율 1)이고 첫 장이 큰 칸이다. 크게 보기도 512×512이고, `?download=1` 받기 링크가 있다.
    - 구매 내역 행은 2.00 tUSDC · `vwq3…RhRj`, Explorer 링크는 모두 `?cluster=devnet`이다.

  | 무엇 | 거래 | 확인 |
  |---|---|---|
  | 새 데모 지갑 test USDC 받기 +20 | https://explorer.solana.com/tx/5EFUBUsQfk8iff1xyh8FzUdaKi5Z98z4UypscPnWcJQDb2oqEAZ7X3ofR6C5oNZTpNoBTKiAuUetLKgFYoSHBWyR?cluster=devnet | finalized, slot 530512641 |
  | **솔루미 스티커 팩 2 tUSDC → paid** (주문 `ord_baa04677235cf44d15f89e78`) | https://explorer.solana.com/tx/vwq3w1Howj2ui6v7KSPkiPpGoYTySFYHxemtSvJa41u2j2Wp4kfC9vdYXogxCU15ChsrBpJ985HQ7emiRVJRhRj?cluster=devnet | finalized, slot 530512668, 메모 `solive:ord_baa04677235cf44d15f89e78`, +1.40 / +0.50 / +0.10, 구매자 −2 |

- 한 문장 답이 소리 나는지(R3 고침 1, 배포본)
  - 1440×900 ko 방에서 "한 문장으로 짧게 인사해 줘."를 보냈다. 답 원문은 "안녕하세요, 별빛이 흐르는 부티크에 오신 걸 환영해요. [[mood:happy]]" 한 문장이다.
  - `/api/tts`가 바로 그 문장으로 1번 불렸다(200, `eleven_v4_turbo`). 소리 4.32초는 끝까지 재생됐다(`ended`).
  - 표정 happy는 소리 `play()`보다 167ms 먼저 바뀌었다(페이지 안 측정).
- 모션 10초 측정(배포본, M과 같은 방법). 방이 조용해진 뒤 avatar `frame()`을 감싸 기록했다. 소리는 껐다.

  | | 배포본 1280×800 · 10초 | 배포본 375×812 · 10초 | M 로컬 1280×800 · 30초 | M 로컬 375×812 · 12초 |
  |---|---|---|---|---|
  | 프레임 | 60fps, 50ms 넘는 틈 0, 최대 20.6ms | 60fps, 틈 0, 최대 24ms | 60fps, 틈 0, 최대 33.1ms | 60fps, 틈 0, 최대 22.5ms |
  | 숨 한 주기 | 4.40초(깊은 숨 포함) | 4.20초 | 3.83~5.67초 | 3.95 · 5.68초 |
  | 들숨 / 날숨 / 멈춤 | 0.458 / 0.440 / 0.101 | 0.396 / 0.507 / 0.097 | 0.409 / 0.468 / 0.123 | 0.395 / 0.466 / 0.139 |
  | 고개 기울기 범위 | 3.03°(표준편차 0.71) | 2.93°(0.80) | 4.49°(0.88) | 4.37°(1.21) |
  | 한 프레임 최대 고개 변화 | 0.062° | 0.061° | 0.074° | 0.091° |
  | 깜박임 | 3번(간격 3.12 · 3.30초) | 4번(2.35 · 2.65 · 3.42초) | 11번 / 30초 | 5번 / 12초 |

  - 10초에는 숨이 2~3번뿐이라 주기와 비율은 한 주기 값이다. 깊은 숨이 섞이면 달라진다. 값은 M의 범위 안에 있다. 그물망(WebGL)이 켜져 있었고, 페이지 오류는 0이다.
- 영상(R3 녹화): 그때 `docs/screens/solumi-motion.mp4`로 넣었다. 12.0초, 634×784(방 무대), H.264 30fps + AAC, 2.36 MB. **지금 그 이름의 파일은 재배포 5 녹화다**(아래 "재배포 5" 절의 영상 줄: 12.0초, 2.16 MB, 자막이 목소리보다 0.04~0.06초 뒤). 재배포 4 녹화는 그 위에 덮어썼다. 저장소에는 R3 녹화가 없다.
  - 위 한 문장 답을 녹화했다(그 녹화에서 `/api/chat` 1 · `/api/tts` 1).
  - 질문을 보낸 1초 뒤부터다: 생각 → 표정 happy → 자막 → 목소리(6.1~10.4초) → 쉬기.
  - 헤드리스 Chrome의 사정 두 가지
    - 페이지가 처음부터 '클릭된 것'으로 잡힌다(`navigator.userActivation.hasBeenActive`가 열자마자 true). 그래서 소리를 켠 채 열면 인사가 소리 난다. 소리를 끈 채 열고 방의 소리 버튼으로 켰다.
    - 새 브라우저의 첫 소리가 `play()` 뒤 약 1.05초 늦게 났다. 그래서 목소리를 레벨 막대가 움직이기 시작한 프레임(질문 7.09초 뒤)에 맞춰 깔았다. 영상에서는 자막이 목소리보다 약 1초 먼저 나온다. 페이지 안에서 잰 표정 → 소리 간격은 167ms다.
- 스크린숏 갱신(`docs/screens/`, 같은 이름)
  - 방: `room-desktop.png`(한국어 굿즈 답 + 카드), `room-mobile.png`(스티커 팩 구매 검토). 두 파일은 재배포 5에서 다시 찍었다. 재배포 5에서 `room-desktop.png` 장면이 상품 줄 칩 → 카드로 바뀌었다. 대화로 카드가 나온 R3 장면은 `docs/screens/room-desktop-chat.png`로 남겼다(쉬는 자세 = 원화라 캐릭터 모습은 같다).
  - 보관함: `collection-desktop.png` · `collection-mobile.png`(스티커 팩 8장), `collection-desktop-full.png` · `collection-mobile-full.png`.
  - landing.spec이 찍은 `landing-desktop.png` · `landing-mobile.png` · `landing-stage-ja-360.png` · `explore-desktop.png` · `explore-mobile.png`.
- 비밀 값 검사(배포본, 앞과 같은 방법): `public/` 파일 + `/` + API 응답, 모두 59번 요청했다. 이번에 산 지갑 쿠키로 부른 스티커 파일 · 받기 링크 · 사지 않은 상품 403도 들어 있다. `.dev.vars` 값 · Helius 키 · 글자 `api-key`가 나왔는가 → **false(0건)**. 값은 출력하지 않았다.
  - 파일 응답 머리글은 앞과 같다: CSP `sandbox; default-src 'none'` · nosniff · inline / attachment · `private, max-age=3600`.
- 판정 R36: 마지막 확인(오류 경로 7번 + 화면 로드) 동안 `wrangler tail`을 scratch 파일로 받았다.
  - 잡힌 실행 11건(모두 ok), `console.*` 로그 0, 예외 0. 글자 `api-key` false, Helius false, 나온 호스트는 `solive.pokkilab.workers.dev`뿐이다.
  - 받은 파일은 집계한 뒤 지웠다. 대화 · 구매 확인 동안에는 tail을 켜지 않았다.
- 플랫폼 SOL: 4.978838 → **4.978069**(−0.000769). 받기 1건의 토큰 계정 rent + 수수료, 결제 수수료 10,000 lamports다.
- 다시 돌리지 않은 것
  - 배포본 대상 `room.spec` · `collection.spec` · `wizard.spec`. `collection.spec` 실서버판은 "보이스팩 1개"를 산 지갑을 전제로 한다. `wizard.spec`은 배포본에 시험 캐릭터를 더 만든다. 대신 위 대화 · 받아쓰기 · 구매 · 보관함 스크립트로 같은 길을 봤다.
  - `wizard.spec`의 굿즈 9개 기대(R3가 3 → 9로 바꿈)는 돌리지 않았다. 배포본 Studio 화면에서 `.goods__item` 9개를 확인했다.

### 재배포 4 (맞춤 보이스 · 정산 내보내기 · 공개 지표)

2026-12-08 03:26 KST. 맞춤 보이스(F1) · 정산 내보내기와 공개 지표(F3) · 움직임 다듬기(M2)와 통합 단계(R4)의 고침을 같은 Worker에 올렸다. secret은 그대로 두었다. 원격 D1에는 0002 마이그레이션과 시드를 넣었고, KV에는 상품 원본을 다시 올렸다.

- 바뀐 것
  - 맞춤 보이스(F1): 솔루미 "이름 불러 주는 보이스" 5 tUSDC가 생겼다. 사기 전에 이름 · 메시지(생일 축하 · 응원 · 굿나잇) · 언어를 고른다. 결제가 끝나면 정해 둔 문장 9개 중 하나에 이름만 넣어 솔루미 목소리로 만들고, mp3를 보관함에 넣는다. 구매자가 쓴 다른 말은 목소리로 가지 않는다.
  - 하루 상한(판정 R47, R4가 넣음): `wrangler.toml` `[vars]` `NAME_VOICE_PER_DAY = "30"`(KST 하루, paid 기준). 넘으면 결제 전에 429 `name_voice_daily_limit`이고, 방 카드에 전용 문구가 나온다.
  - F1 리뷰 r1 Minor(판정 R48, R4가 고침)
    - 방의 보유 조회는 `?watch=1`로 불러 실패한 목소리를 다시 시작하지 않는다. 실패 재시도는 실패 20초 뒤부터다.
    - 3번을 다 쓰고 멈춘 시도는 failed · 재시도 없음으로 보이고 포기 안내가 붙는다.
    - 결제하지 않고 1시간 넘게 지난 주문의 이름도 지운다(`docs/PRIVACY.md` 22줄을 이 동작에 맞춤).
    - 보관함 트랙 줄에 이름이 보인다. 이름 규칙은 라틴 기호 · IPA를 거른다. 2글자 가나 금칙어는 이름 전체가 같을 때만 막고, 영어 단어 4개(kill · nazi · hitler · idiot)를 더했다.
    - paid 응답에 서버의 `personal`이 들어가고 결제 카드가 그것을 쓴다. 문구: en 생일 문장, ko "굿나잇 메시지". 이름 행이 없는 paid 주문은 failed로 보인다.
  - 정산 내보내기 · 공개 지표(F3): Studio에서 창작자가 자기 지급만 CSV로 받는다(`/api/studio/payouts.csv`). 랜딩에 devnet 지표 띠(결제 수 · 창작자 지급 합 · 최근 거래 링크, `/api/stats`)가 생겼다.
  - 움직임 다듬기(M2): 입 그림 두 겹 · 비친 입을 없앴다. 입 그림은 최소 66ms(ㅁ 50ms) 머문다. 입이 소리보다 조금 먼저 움직이고, 표정 바꿈이 깜박임과 겹치지 않는다.
  - M2 리뷰 r1 Minor(판정 R49, R4가 고침)
    - m3: 같은 모음이 길게 이어지면 소리 골에서 같은 입을 조금 작게(세로 0.85배) 한 번 끼운다. 웃는 얼굴도 같다. 곧 다물 꼬리에서는 끼우지 않는다(0.1초 앞 소리를 봄).
    - m3: 1프레임 ㅁ이 앞 그림 머묾에 묻히지 않는다. ㅁ은 앞 그림을 50ms에서 끊는다.
    - m1 · m2 · m7: 시험을 더하거나 고쳤다. m6: 주석 숫자를 실측으로 고쳤다.
- 단위: `node --test test/` → **389 / 389 통과**(배포 전 마지막, 16.1초, load 4.7~5.2). R3 때는 330이었다. F1 · F3 · M2 · R4가 59개를 더했다.
  - 거꾸로 확인(scratch 사본): R49 고침에 13가지 고장을 하나씩 넣었다(작게 끼우기 끔 · 머묾 전에 끼움 · ㅁ 끊기 끔 · ㅁ 붙잡기 끔 · 화면 쪽 옛 머묾 · 웃는 얼굴 작은 입 안 만듦 · 크기 1배 · 비친 눈꺼풀 · GATE 문턱 하나 · 최소 닫힘 없음 · 0.6초 깜박임 방지 없음 · 앞 소리 무시 · 앞 소리 안 봄). 입 · 움직임 시험(고장 없이 38 / 38)이 13개를 모두 잡았다.
- 대역 e2e: `room.spec` **11 / 11**(R48 고침 뒤 1번, R49 고침 뒤 1번), `collection.spec` **17 / 17**(R48 고침 뒤).
- 원격 데이터(판정 R48 m4 순서: 0002 → 시드 → 빌드 → 배포)
  - `npx wrangler d1 migrations list solive --remote` → 0002 하나. `migrations apply solive --remote`가 성공했고 `personal_orders` 표가 생겼다.
  - `npm run seed:remote` 앞뒤를 SELECT로 비교했다.
    - 상품은 10개에서 11개가 됐다(`solumi_name_voice`). 배분은 30행에서 33행이 됐다.
    - 주문 7 · paid 5 · 지급 15 · 영수증 5 · 보관함 5는 그대로다(주문 표 해시가 같음).
    - 솔루미 캐릭터의 `created_at`은 이번에도 시드 시각으로 바뀌었다(OR REPLACE).
  - `node scripts/put-files.mjs --remote`: 41개 ok. 이름 보이스에는 미리 둔 파일이 없다(주문마다 만든다). 미리듣기와 표지는 정적 파일이라 배포에 실렸다.
- `npm run build && npx wrangler deploy` → 버전 `66e4aac8-28d0-48fe-8e5a-1ae2e130e127`(앞 버전 `f9d35c82…`).
  - 새로 올라간 정적 파일은 7개다: `app.js` 347.9kb · css 4개(landing · room · studio · collection) · 이름 보이스 미리듣기 mp3 · 표지 jpg. 36개는 그대로다.
  - 바인딩에 `NAME_VOICE_PER_DAY ("30")`가 더해졌다. `[observability]`는 꺼져 있다.
  - 배포본 `/app.js`는 로컬 빌드와 바이트가 같다(sha256 앞 16자리 `713ec66f65560212`).
- 화면 로드: 헤드리스 Chrome(1440×900, ko)으로 `#/` · `#/explore` · `#/room/solumi` · `#/studio` · `#/studio/new` · `#/collection`을 로그아웃 · 로그인 상태에서 한 번씩, 모두 12번 열었다.
  - 페이지 오류 · 콘솔 오류 · 실패한 정적 파일이 모두 0이다. 로그아웃 보관함의 401 1건은 로그인 안내 단계다.
  - 방 상품 줄 10개, Studio 굿즈 10개가 보인다. 랜딩에는 "굿즈 10종 2.00–10.00 tUSDC"가, Explore에는 "외 9종"이 나온다.
- e2e: `BASE=https://solive.pokkilab.workers.dev SHOTS_DIR=<scratch> node --test --test-timeout=180000 test/e2e/landing.spec.mjs` → **9 / 9 통과**(42초).
- `GET /api/stats` → 200, `cache-control: public, max-age=60`.
  - 키는 cluster · paidOrders · volumeUnits · creatorPayoutUnits · creators · products · latest뿐이다.
  - 응답에 주문 id · 구매자 지갑 · 시드 주소가 0건이다. latest에는 거래 서명 · Explorer 링크 · 시각만 있다.
  - 구매 전 값: 결제 5건, 거래액 29.00, 창작자 지급 27.55 tUSDC, 창작자 4, 상품 11.
- **맞춤 보이스 실제 구매**(1440×900 ko, 새 데모 지갑 `EqvMqS9P57SH4GCtVUL8hGzKwCniTGkJhSTeeXae1BBX`)
  - 흐름: 상품 줄의 이름 보이스 → 카드 → 이름 "민지" · 생일 축하 · 한국어 → 검토 → 데모 지갑 로그인 서명 → test USDC 받기 1회 → 서명 확인 창(5.00 tUSDC, 원작자 3.50 · 음성·콘텐츠 제작자 1.25 · 플랫폼 0.25, devnet) → 서명. 서명 3.6초 뒤 **paid**가 됐다.
  - 첫 `POST /api/orders` 409는 잔액이 없어 받기로 넘어가는 정해진 단계다. 받기 뒤 주문 201 · 제출 200이다. 화면에 가로 넘침이 없었다.
  - paid 카드에 "민지에게 — 생일 축하 메시지"와 "보관함에서 보기" 버튼이 나왔다.
  - 배포본 D1: 주문 `ord_e0c284b1d63c198f4497cc94` paid, 이름 행 ready · 시도 1번, 결제 6.49초 뒤 목소리가 다 만들어졌다.
  - 보관함(같은 지갑, 1280×800): 처음 열 때 이미 ready였다. 제목 "민지에게 — 생일 축하 메시지", 트랙 줄 "민지 님"(잘리지 않음).
    - mp3 11.44초 · 44.1kHz 모노 128kbps · 183,945바이트, `private, max-age=3600`. 재생됐다. 쿠키 없이 부르면 401이다.
  - 받아쓰기로 확인(ElevenLabs Scribe `scribe_v3` 1회): 언어 kor(확률 1). 받아쓴 글이 정해 둔 문장과 같고, "민지"가 0.16초와 5.76초에 들린다.

  | 무엇 | 거래 | 확인 |
  |---|---|---|
  | 새 데모 지갑 test USDC 받기 +20 | https://explorer.solana.com/tx/3DkMbXHDuv8qTS1Dpic8zD1Tex16Z9YXC99nRtn5WAaVBruPpit6tPxAppW3rrbT1Gc7Fc3jxXozn7zPzkoiL4zm?cluster=devnet | finalized, slot 530552444 |
  | **솔루미 이름 불러 주는 보이스 5 tUSDC → paid** (주문 `ord_e0c284b1d63c198f4497cc94`) | https://explorer.solana.com/tx/4EJ82hCk5p7Jgw9y96B1Rpx5byJjMqzq7JJhUeKWEnT9VBLGKGwxnV8FWaGoAgfKRkg6EAcswECCzmTRkDmT6GBz?cluster=devnet | finalized, slot 530552464, 메모 `solive:ord_e0c284b1d63c198f4497cc94`, +3.50 / +1.25 / +0.25, 구매자 −5, 수수료 10,000 lamports는 플랫폼이 냄 |

  - 이 맥 IP의 오늘 받기는 이번 1회로 3번 중 2번째다.
- **창작자 정산 CSV**(솔루미 원작자 지갑 `ExXSYpxfU1ZQ7TxBqxAbgpQM8836K1x9nhGkF5w6K6Ru` — 시드 주소와 같음)
  - 비밀 키는 스크립트 안에서만 읽어 데모 지갑 자리에 넣었다. 값은 출력하지 않았다.
  - Studio 로그인 → "정산 내보내기(CSV)" → 200 `text/csv; charset=utf-8`, `attachment; filename="solive-payouts-20261208.csv"`, `no-store`.
  - 내용: BOM + CRLF, 열 13개, 5행. 역할은 원작자(original)뿐이고 받는 지갑도 이 지갑뿐이다.
  - 방금 거래의 행이 있다: `2026-12-08T03:28:27+09:00` · `solumi_name_voice` · 5.000000 · original · 7000 · **3.500000**, `tx_signature` = `4EJ82hCk…`(위 표의 맞춤 보이스 거래, 블록 시각 03:28:27 KST와 같다), Explorer 링크 devnet.
  - 쿠키 없이 부르면 401이다.
- 랜딩 지표 띠(구매 뒤)
  - ko 1440 · en 1280: 첫 화면 안에 보인다. "devnet에서 지금까지 · 결제 6건 · 창작자 지급 32.30 tUSDC · 최근 거래↗"이고, 링크는 방금 거래(`4EJ8…`)다. `target=_blank` · `rel="noopener noreferrer"`, 가로 넘침 없음.
  - ja 375: 띠가 첫 화면 아래(812 px 화면에서 867~950 px)에 있다. 스크롤하면 보인다.
- 스크린숏(`docs/screens/`, 새 파일)
  - `name-voice-card-desktop.png`: 맞춤 보이스 카드(이름 칸 · 생일 축하 · 한국어).
  - `collection-name-voice-desktop.png`: 보관함 플레이어 재생 중, 트랙 "민지 님".
  - `studio-payout-export-desktop.png`: Studio 정산 내보내기와 방금 거래.
  - `landing-stats-desktop.png`: 랜딩 지표 띠.
- 움직임 다시 재기(배포본, M2와 같은 도구 · 방법). 대화 · 목소리는 가짜(`/api/chat` · `/api/tts`를 페이지에서 바꿔 끼움)로 하고 이미 있는 mp3로 말하게 했다. 유료 호출은 0이다. rt = 실제 시계 56초(문장 7개), det = 가짜 시계 11.9초(문장 3개).

  | | M2 전 (rt) | M2 후 (rt) | 재배포 4 (rt) | det: M2 전 / M2 후 / 재배포 4 |
  |---|---|---|---|---|
  | 입 두 겹 프레임 | 76.5% | 0 | **0** | 77.5% / 0 / 0 |
  | 비친 입 | 79.3% | 0 | **0** | 80% / 0 / 0 |
  | 입 머묾 최소 / p10 / p50 / p90 (ms) | 15.7 / 50 / 115.7 / 201.7 | 66 / 66.6 / 83.9 / 200.4 | 50 / 66.6 / 83.3 / 167.1 | 최소 16 / 80 / 64 |
  | 66ms 안 된 머묾(ㅁ 빼고) | 19 | 0 | 2 | 10 / 0 / 1 |
  | 300ms 넘게 열린 입 | 9(최대 684.5ms) | 10(최대 649.3ms) | **3**(최대 382.4ms) | 3(688) / 3(704) / 1(400) |
  | 같은 모음 골에 작게 끼움 | — | — | 12 | — / — / 4 |
  | 입 열림 − 소리 p10 / p50 / p90 (ms) | 1.3 / 11.9 / 28.2 | −35 / −17.5 / +6.6 | −35.6 / −18.1 / +14 | p50 10 / −14 / −13 |
  | 입 닫힘 − 소리 p10 / p50 / p90 (ms) | −18.2 / −13.7 / −6.3 | −38.3 / −26.3 / +5.8 | −38.4 / −29.5 / +13.1 | p50 −14 / −30 / −31 |
  | 눈 두 겹 · 비친 눈꺼풀 · A→B→A | 13 · 146 · 0 | 0 · 0 · 0 | **0 · 0 · 0** | 4 · 30 · 0 / 0 · 0 · 0 / 0 · 0 · 0 |
  | 프레임 | 59.9fps, p95 18.4ms | 59.9fps, p95 18.4ms | 59.88fps, p95 18.4ms(50ms 넘는 틈 2, 최대 102.5ms) | 가짜 시계 |
  | 깜박임 / 분 | 31 | 28.9 | 26.8 | 30.3 / 35.4 / 30.3 |
  | 한 프레임 최대 고개 변화 | 0.117° | 0.135° | 0.104° | 0.094° / 0.088° / 0.085° |
  | 튐(얼굴 밖 프레임 차이 p50 / p95 / 최대) | — | — | — | 1.84 / 3.98 / 5.07 → 1.275 / 3.177 / 3.846 → 1.188 / 3.306 / 4.157 |

  - 300ms 넘는 열린 입은 rt 10줄에서 3줄로 줄었다. 남은 3줄은 모두 기본 얼굴의 큰 a(362 · 366 · 382ms)다. 그 동안 소리가 −11~−19 dB로 크게 이어져 골이 없었다. 웃는 얼굴 a의 0.64~0.65초 멈춤은 없어졌다.
  - 66ms 안 된 머묾 2개(det 1개)는 모두 "rest 50ms → ㅁ"이다. ㅁ이 앞 그림을 50ms에서 끊는 규칙(R49 m3) 그대로다.
  - 열림 p90이 M2 후보다 늦다(rt +6.6 → +14ms, det +2 → +31ms). det에서 늦은 열림 두 번을 프레임별로 봤다.
    - 0.77초: rest → ㅁ(64ms 보임) → a라서 47ms 늦었다. 전에는 묻혔을 ㅁ이 이제 보이고, 그 머묾만큼 열림이 밀린 것이다.
    - 2.29초: a → rest(80ms 머묾) → a라서 31ms 늦었다. M2의 66ms 머묾 규칙 그대로다.
    - p50은 그대로 소리보다 먼저다.
  - 튐은 det 프레임(얼굴 안 빼고)의 이웃 프레임 차이다. 최대(4.157)는 205번 프레임부터 매끄럽게 오른 몸짓의 꼭대기다. 튀는 점은 36번 프레임(1152ms) 하나로 M2 때와 같은 곳이다.
- 영상: `docs/screens/solumi-motion.mp4`를 배포본으로 다시 녹화했다. 12.0초, 634×784(방 무대), H.264 30fps + AAC, 2.35 MB. 이 녹화는 재배포 5 녹화로 바뀌었다(아래 "재배포 5" 절).
  - 1440×900 ko 방에서 "한 문장으로 짧게 인사해 줘."를 보냈다. 답은 "안녕하세요, 오늘도 별빛 부티크에 와 주셔서 고마워요."(기분 happy) 한 문장이다. 유료 호출은 `/api/chat` 1 · `/api/tts` 1(`eleven_v4_turbo`, 69,006바이트)이다.
  - 질문을 보낸 0.72초 뒤부터 12초다: 생각 → 표정 happy(소리 160ms 전) → 자막 → 목소리(6.16~10.4초) → 쉬기.
  - R3 영상은 자막이 목소리보다 약 1초 먼저 나왔다. 헤드리스 새 브라우저의 첫 소리가 늦어서였다. 이번에는 녹화 전에 무음 WAV를 두 번 재생해 오디오를 깨웠다(첫 재생 1018ms 늦음, 두 번째 22ms).
  - 답 소리는 `play()` 44ms 뒤 `playing`, 57ms 뒤 실제로 나기 시작했다(`currentTime`이 움직임). 자막은 그보다 56ms 먼저 붙었다(방이 `play()` 때 자막을 붙임). 목소리는 페이지 시계로 잰 소리 시작 + 화면 지연 37ms 자리에 깔았다.
  - mp4 안에서 다시 확인: 자막 6.133초(6.267초까지 밝아짐), 목소리가 들리기 시작 6.209초, 레벨 막대 6.233초. 자막이 들리는 목소리보다 약 0.08초 먼저다. 목소리 파일 앞 50~75ms가 조용한 몫이 크다.
  - 얼굴 띠: `docs/screens/solumi-talk-strip.png`(1852×853, 1.96 MB). 영상 6.0~10.5초를 12fps 54칸으로 늘어놓았다(시각 표시 포함). 지금 파일은 재배포 5 띠다.
- 비밀 값 검사(배포본, 앞과 같은 방법): `public/` 파일 + `/` + API 응답, 모두 59번 요청했다(이번 구매 지갑 쿠키로 부른 보관함 · 이름 보이스 파일 · CSV 포함). `.dev.vars` 값 11개 · Helius 키 · 글자 `api-key`가 나왔는가 → **false(0건)**. 값은 출력하지 않았다.
- 판정 R36: 확인 끝에 `wrangler tail`을 scratch 파일로 받으며 쿠키 없는 요청 13번(오류 경로 · `/api/stats` · CSV 401 · `/`)을 불렀다. 잡힌 실행 5건(모두 ok), `console.*` 로그 0, 예외 0, 글자 `api-key` false, Helius false, 나온 호스트는 `solive.pokkilab.workers.dev`뿐이다. 받은 파일은 집계한 뒤 지웠다. 구매 · 목소리 만들기 동안에는 tail을 켜지 않았다.
- 플랫폼 SOL: 4.977299 → **4.976530**(−0.000769). 받기 1건의 토큰 계정 rent + 수수료, 결제 수수료 10,000 lamports다. 영상 녹화 · 움직임 재기는 SOL을 쓰지 않았다.
- 다시 돌리지 않은 것
  - 배포본 대상 `room.spec` · `collection.spec` · `wizard.spec`. 대신 위 구매 · 보관함 · CSV 스크립트로 같은 길을 봤다.
  - `wizard.spec`의 Studio 굿즈 수 기대는 고정 9에서 시드에서 센 수로 바꿨고(문법만 확인), 배포본 Studio 화면에서 `.goods__item` 10개를 확인했다.

### 재배포 5 (버튜버 부품 방식)

2026-12-08 13:10 KST. 버튜버 부품 방식(VB)과 FX 고침을 같은 Worker에 올렸다. secret은 그대로 두었다. 결제는 하지 않았다(맞춤 보이스 결제는 재배포 4에서 확인함).

- 바뀐 것
  - VB: 솔루미 방을 부품(레이어) 방식으로 그린다. 방 그림은 움직이지 않고 몸 · 머리 · 머리카락 부품만 움직인다. 부품은 아틀라스 한 장 `img/solumi/upper_body.webp`(1,956,456바이트, 판 `e7b1c817`)에 있다. 솔루미는 이제 그물망(WebGL)을 쓰지 않는다. 아틀라스가 오기 전에는 정지 그림이 보이고, 오면 220ms 동안 섞어 넘어간다.
  - FX(판정 R51 ②④ · R52 m1~m4 · m7)
    - 자막은 오디오가 실제로 소리를 내기 시작할 때 붙는다. 전에는 `play()` 때 붙었다.
    - 맞춤 보이스 설명 문구가 선택지 이름(굿나잇)과 맞는다. 시드가 캐릭터에도 고정 `created_at`을 넣는다.
    - 공개 문서에 하루 상한(429 `name_voice_daily_limit`, `NAME_VOICE_PER_DAY`)을 적었다. 보관함 "다시 만들기" 대기 시간과 이름 행 없는 paid 주문 안내를 고쳤다.
  - R5: `docs/ARCHITECTURE.md` 하루 상한 문단을 고쳤다. 이름 보이스 줄은 `usage` 표가 아니라 `orders`에서 오늘(KST) paid가 된 주문 수를 센다(`personal.js` `checkDailyCap`).
- 단위: `node --test test/` → **419 / 419 통과**(배포 전, 18.6초, load 15~16). 재배포 4 때는 389였다. FX가 14개, VB가 16개(`avatar-torso`)를 더했다. 빌드 뒤 `no-secrets` 4 / 4.
- 대역 e2e(배포 뒤 같은 코드, `STUB_PORT=4561`·`4562`, `SHOTS_DIR=` scratch): `room.spec` **11 / 11**(76초, mesh false · 자막은 `play()` 114ms 뒤 소리와 함께 · 표정 선행 151ms), `collection.spec` **18 / 18**(23초, 첫 회차 통과 — R52 m6 가끔 실패는 이번에 나오지 않음).
- 원격 데이터
  - `npx wrangler d1 migrations list solive --remote` → 새 마이그레이션이 없어 apply는 건너뛰었다.
  - `npm run seed:remote`(SQL 44문, 바뀐 행 수 74) 앞뒤를 SELECT로 비교했다. 값이 실제로 바뀐 행은 둘이다.
    - `solumi_name_voice` 설명: ko "생일 축하·응원·굿나잇 중 하나를…", en "Choose Birthday, Cheer-up or Goodnight…"로 바뀌었다. ja는 전부터 "お誕生日・応援・おやすみ"였다.
    - 솔루미 `created_at`: 1796666887000(재배포 4 시드 시각) → **1796050800000**(2026-12-01 00:00 KST). 이제 시드를 다시 넣어도 바뀌지 않는다.
    - 주문 8 · paid 6 · 지급 18 · 영수증 6 · 보관함 6 · 사용자 7 · 메시지 46 · 대화 2는 그대로다(주문 표 해시가 같음). 상품 11 · 캐릭터 4이고, 목록에 나오는 캐릭터는 솔루미뿐이다.
  - `put-files`는 돌리지 않았다. 상품 파일 목록(`files_json`)이 시드 앞뒤로 같고, 재배포 4 뒤 바뀐 상품 원본이 없다.
- `npm run build && npx wrangler deploy` → 버전 `4bccabf7-d592-4bd8-95ed-7bee61d153c7`(앞 버전 `66e4aac8…`).
  - 새로 올라간 정적 파일은 3개다: `app.js` · `img/solumi/manifest.json` · `img/solumi/upper_body.webp`. 41개는 그대로다. 바인딩은 재배포 4와 같다(`NAME_VOICE_PER_DAY ("30")`).
  - 배포본 `/app.js`는 로컬 빌드와 바이트가 같다(366,939바이트, sha256 앞 16자리 `e9b6a3780d59602e`).
  - `/img/solumi/upper_body.webp` → 200 `image/webp` 1,956,456바이트, `/img/solumi/manifest.json` → 200 7,423바이트. 둘 다 로컬 파일과 바이트가 같다. 아틀라스 머리글은 `public, max-age=0, must-revalidate`다.
- 화면 로드: 헤드리스 Chrome(1440×900, ko, 로그아웃)으로 `#/` · `#/explore` · `#/room/solumi` · `#/studio` · `#/studio/new` · `#/collection`을 한 번씩 열었다. 브라우저에서 `/api/tts` · `/api/chat` · `/api/stt` · `/api/orders`를 막아 두었다(R52 비용 주의).
  - 페이지 오류 · 콘솔 오류 · 실패한 정적 파일이 모두 0이다. 로그아웃 보관함의 401 1건은 로그인 안내 단계다.
  - 방 상품 줄 10개, Studio 굿즈 10개가 보인다. 랜딩에는 "굿즈 10종 2.00–10.00 tUSDC"가, Explore에는 "외 9종"이 나온다.
  - 방의 그리기 경로(`window.__roomDebug.renderer`): kind `frames`, mesh false, **torsoRig true**, puppet false, 아틀라스 판 `e7b1c817`, fixedRoom true. 층 순서는 room · backHairLeft · backHairRight · torso · head · leftHair · rightHair · torsoFront다.
  - 랜딩 첫 화면의 무대도 방과 같은 엔진이다. 1440×900 ko · 360×740 ja(DPR 2)로 따로 열었다. 둘 다 아틀라스 200, 무대가 움직이고(1.5초 간격 두 장이 다름), 그리기 kind `frames` · mesh false, 꼬리표 "솔루미 · 2D 원화 애니메이션 · Live2D 아님"(ja "ソルミ · 2Dイラストアニメーション · Live2Dではありません"), 가로 넘침 0, 오류 0이다.
- 맞춤 보이스 카드 문구: ko · en · ja에서 "자세히"를 열어 읽었다. 설명이 선택지 이름과 같다. 고르는 칸은 생일 축하 · 응원 · 굿나잇 / Birthday · Cheer-up · Goodnight / お誕生日 · 応援 · おやすみ다. 이 확인에서 인사 TTS 3번을 브라우저에서 막았다.
- 비밀 값 검사(배포본, 앞과 같은 방법, 쿠키 없음): `public/` 파일 + `/` + API 응답, 모두 60번 요청했다(200 48 · 307 1 · 401 11). `.dev.vars` 값 11개 · Helius 키 · 글자 `api-key`가 나왔는가 → **false(0건)**. 값은 출력하지 않았다.
- 판정 R36: `wrangler tail`을 scratch 파일로 받으며 쿠키 없는 요청 13번(오류 경로 · `/api/stats` · CSV 401 · `/` · `/api/config`)을 불렀다. 잡힌 실행 11건(모두 ok), `console.*` 로그 0, 예외 0, 글자 `api-key` false, Helius false, 나온 호스트는 `solive.pokkilab.workers.dev`뿐이다. 받은 파일은 집계한 뒤 지웠다.
- 첫 화면 → 첫 리그 프레임(VB 리뷰 r1 Minor 11). 헤드리스 Chrome 1440×900, 캐시 없음, 대화 · 소리 요청은 막았다. 시각은 페이지를 연 때부터다.

  | 망 | 첫 그림(정지 그림) | 아틀라스 받기 끝 | 첫 리그 프레임 | 첫 그림 → 리그 |
  |---|---|---|---|---|
  | 보통 1 | 2.71초 | 2.38초 | 2.71초 | 0(첫 그림부터 리그) |
  | 보통 2 | 2.58초 | 2.29초 | 2.58초 | 0 |
  | Chrome Fast 3G(지연 562.5ms, 받기 180,000 B/s) | 27.26초 | 34.32초 | 34.48초 | **7.22초** |

  - 페이지 전체는 요청 35개 안팎, 약 5.67 MB다. 아틀라스 1.96 MB가 가장 크다.
  - 보통 망에서는 아틀라스가 정지 그림(idle.jpg, 2.44~2.54초)보다 먼저 왔다. 그래서 처음 보이는 그림이 이미 리그다. 첫 글자(FCP)는 0.82~1.03초다.
  - Fast 3G에서는 정지 그림이 27.3초에 보이고, 리그는 그 7.2초 뒤에 켜진다. 아틀라스가 도착하고 리그가 켜지기까지는 159ms다. 고치지는 않았다(R5 보고서 "판단:").
- 움직임 다시 재기(배포본, VB와 같은 도구 · 방법). 대화 · 목소리는 가짜(`/api/chat` · `/api/tts`를 페이지에서 바꿔 끼움)로 하고 m2 mp3로 말하게 했다. 유료 호출은 0이다. det = 가짜 시계 11.9초(372장), rt = 실제 시계 68.8초, 포즈 실행 = 인사 · 감사 · 듣기.

  | | VB 끝 | 재배포 5 | 기준 |
  |---|---|---|---|
  | det 창문 bg-window · clear(원화 x ≥ 852) · low: 위상 최대 / 차 p99 / 최대 | 0.0 / 0 / 0(fix2-det) | **0.0 / 0 / 0**(세 구역, 차 난 프레임 0) | 0.0 / ≤1 / ≤3 |
  | rt bg-window-clear · low(위상 202장 + 매 프레임) | 0.0 / 0 / 0 | **0.0 / 0 / 0**(쉬기 1185 · 말하기 2195 · 듣기 477 · 듣기 뒤 181프레임) | 같음 |
  | rt bg-window(V-A 구역 그대로) 듣기 · 듣기 뒤 | 위상 0.0, 차 최대 89 · p99 6 | 위상 0.0, 차 최대 75 · p99 1(460프레임) | 머리카락이 덮음(VB 판단 4) |
  | 포즈 실행 bg-window-clear · low | 0 | **0**(인사 · 감사 · 듣기) | 0 |
  | 쉬는 프레임 rest0 vs 원화 idle.jpg | 평균 0.074 · p99 1 · 최대 2 · 2 넘는 픽셀 0 | **같음**. 29자세 모두 VB fix2 프레임과 픽셀까지 같다 | 최대 ≤ 2 |
  | 페이지 쉬기 vs 정지 그림(DPR 1 / 2) | 평균 0.071 · p99 1 · 최대 2 | 평균 0.073 / 0.074 · p99 1 · 최대 2(레벨 막대 칸 뺌) | — |
  | 화면 전체 그대로(det) | 20.81% | 21.03%(방만 보면 98.39%, 12px 여유 100%) | — |
  | 입 두 겹 · 비침(rt / det) | 0 · 0 / 0 · 0 | **0 · 0 / 0 · 0** | 0 |
  | 눈 두 겹 · 깜박임 겹침 · A→B→A | 0 · 0 · 0 | **0 · 0 · 0** | 0 |
  | 입 머묾 min · p10 · p50 · p90(rt, ms) | 50 · 66.5 · 83.3 · 183.4 | 50.1 · 66.6 · 82.6 · 182 | ≥ 66(ㅁ 50) |
  | 66ms 안 된 머묾(ㅁ 빼고, rt) | 5 | 3 | — |
  | 입−소리 0~40ms 먼저, 열림 · 닫힘(rt, 사건 42 · 45) | 76.2 · 84.4%(같은 코드 다른 회 78.0 · 90.9 / 81.0 · 93.3) | **76.2 · 86.7%** | M2 후 86 · 89 |
  | 열림 p90 · 닫힘 p90(rt, ms) | +33.2 · −8.8 | +20.1 · +8.3 | — |
  | 같은 비율 det(사건 14~15) | 64.3 · 73.3%(fix2-det, 같은 빌드 64~80%) | 71.4 · 73.3% | — |
  | 프레임(rt) | 59.85fps · p95 18.5ms · 50ms 넘는 틈 1 | 58.7fps · p95 22.3ms · 틈 3(load 7.8~8.7) | 60 |
  | 깜박임 / 분(rt) | 36.6 | 27.9 | — |

  - 움직임 범위(숨 · 몸 · 고개 · 머리카락 끝)도 VB after-rt와 같은 범위 안이다. 휨 상한에 닿은 프레임은 0이다.
  - 열림 · 닫힘 비율은 VB 때의 회차 흔들림(±5%p) 안이다. `tk-mouth.js`는 VB 전과 같다. M2 목표 86 · 89는 이 하네스에서 VB 전 그물망도 꾸준히 넘지 못했다(VB 걱정 4).
- 자막 − 소리(판정 R52 m1, FX 고침의 배포본 재측정)
  - 녹화(아래 영상, 실제 대화 · 목소리): 자막이 붙을 때 오디오 위치는 0.1115초였다. 목소리 파일의 첫 소리는 −60 dB 0.068초 · −50 dB 0.0895초다. 자막이 소리보다 **22~44ms 뒤**다.
  - mp4 안: 자막 6.933초, 소리 −60 dB 6.874초 · −50 dB 6.890초, 레벨 막대 6.867초. 자막이 **0.044~0.059초 뒤**다. ±0.1초 안이라 통과다.
  - 무료 재기(가짜 대화 · m2 mp3, 실제 오디오 3회): 바로 소리가 나는 클립은 자막이 19.5~23ms 뒤다. 천천히 커지는 클립은 −50 dB 첫 소리보다 11~19ms 뒤, −60 dB보다는 131~139ms 뒤다. 방은 −50 dB 창의 끝을 첫 소리로 본다.
  - 표정 → 소리는 144 · 145.5 · 227.7ms다(얼굴 먼저 150ms 규칙). 표정 → 자막은 367~561ms다.
  - 인사: 새 브라우저의 첫 소리는 `play()` 805ms 뒤에야 `playing`이었다. 자막은 그 소리를 기다렸다가 붙었다.
- 영상: `docs/screens/solumi-motion.mp4`를 배포본으로 다시 녹화했다. 12.0초, 634×784(방 무대), H.264 30fps + AAC, 2.16 MB.
  - 1440×900 ko 방에서 "한 문장으로 짧게 인사해 줘."를 보냈다. 답은 "안녕하세요, 별빛 부티크에 오신 걸 환영해요." 한 문장이고 기분 태그는 없었다. 유료 호출은 `/api/chat` 1 · `/api/tts` 1(`eleven_v4_turbo`, 58,557바이트, 3.6초)이다. 질문 전에 나간 인사 TTS는 0번이다.
  - 질문을 보내기 약 1초 전부터 12초다: 생각 → 목소리(6.87~10.40초) · 자막(0.04~0.06초 뒤) → 쉬기.
  - 녹화 전에 무음 WAV를 두 번 재생해 오디오를 깨웠다(492ms · 25ms). 답 소리는 `play()` 11ms 뒤 `playing`, 29ms 뒤 `currentTime`이 움직였다. 자막은 `play()` 221ms 뒤 붙었다.
  - 목소리는 `currentTime` 표본으로 찾은 소리 0 위치(질문 5.79초 뒤)에 화면 지연 48ms를 더한 자리에 깔았다. `currentTime`이 처음 움직인 때는 실제 0 위치보다 30~80ms 이르다.
  - 얼굴 띠: `docs/screens/solumi-talk-strip.png`(1852×692, 1.74 MB). 영상 6.5~10.5초를 12fps 48칸으로 늘어놓았다. 머리 글에는 시각만 있고 파일 경로는 없다(R52 m5).
- 배경 고정 비교 클립(새 파일): `docs/screens/solumi-layers-compare.mp4`. 1416×732, 11.9초, H.264, 소리 없음, 2.39 MB.
  - 왼쪽은 VB 전 그물망 녹화(VB 증거, 가짜 시계 12초), 오른쪽은 배포본의 같은 12초(위 det)다. 무대는 0.8배이고, 창문 칸을 1.6배로 키워 아래에 붙였다.
  - 왼쪽은 머리를 따라 창문이 흔들리고, 오른쪽은 창문이 그대로다. 화면 언어는 VB 증거와 같은 ja다.
- 스크린숏(`docs/screens/`, 같은 이름, 배포본)
  - `room-desktop.png`: 1440×900 ko, 상품 줄에서 연 겨울 보이스팩 카드(자세히 펼침).
  - `room-mobile.png`: 375×812 ko, 스티커 팩 구매 검토.
  - 둘 다 torso 경로이고, 가로 넘침 · 오류 · 나간 유료 요청이 0이다.
- 플랫폼 SOL · 받기 · 결제: 이번에는 쓰지 않았다(devnet 거래 0).
- 다시 돌리지 않은 것
  - 배포본 대상 `room.spec` · `collection.spec` · `wizard.spec`. 앞 절과 같은 이유이고, 이번에는 결제가 없다. 대신 위 화면 로드 · 카드 · 측정 스크립트로 봤다.
  - 배포본 대상 `landing.spec`. Explore에서 방으로 들어가 인사 TTS가 나간다(R52 비용 주의). 랜딩 · Explore는 위 화면 로드와 랜딩 무대 확인으로 봤다.
  - 로그인한 상태의 화면 로드. 재배포 4의 구매 지갑 상태는 지워 두었다.

### 재배포 6 (느린 망 첫 화면 · 로딩 화면)

2026-12-08 15:00 KST. Task NET(느린 망 첫 화면, 로딩 화면 0→100%, 미니어처 솔루미)을 같은 Worker에 올렸다. secret · 시드 · 마이그레이션 · `put-files`는 건드리지 않았다(바뀐 데이터 없음). 결제 · devnet 거래는 하지 않았다.

- 바뀐 것
  - 첫 그림은 쉬는 컷(`idle.jpg`) 하나만 기다린다. 전에는 입 · 눈 컷 9장(1.92 MB)까지 다 받은 뒤에 그렸다.
  - 입 · 눈은 패치 시트 한 장(`img/solumi/patches.webp`, 무손실 WebP 655×1569, 625,550바이트, 판 `7d729bfb`)에서 자른다. `scripts/build-patch-sheet.mjs`가 만들고 `manifest.json`에 `patchSheet`를 적는다. 시트 길과 컷 길의 패치는 픽셀까지 같다(아래 시험).
  - 아틀라스: 빠른 망(4g · 모름)이면 쉬는 컷과 함께 낮은 우선순위로 받고, 로딩 화면이 리그를 최대 1.2초 기다린다. 느린 망(2g · 3g)이면 입 · 눈 시트 다음에 받는다. 데이터 절약이면 받지 않는다(전과 같음).
  - 첫 프레임 뒤로 미룬 요청: 대화 얼굴 아이콘(`face-128.png`, 32 KB)은 첫 프레임 뒤, 상품 줄 그림 10장(약 1.17 MB, `fetchpriority=low`)과 흐린 방 배경(`room.jpg`, 229 KB)은 입 · 눈 시트가 온 뒤(최대 15초)다.
  - 로딩 화면: 방 주소로 열면 `index.html`이 `app.js`보다 먼저 미니어처 솔루미(`img/solumi/mini.webp`, 23,952바이트, data URI)와 "솔루미 부르는 중" · 막대 · 숫자를 띄운다. `app.js`가 오면 방이 이어받는다. 숫자는 받은 바이트로 세고 줄지 않는다. 100%는 첫 프레임을 그린 순간이고, 0.25초 흐려진 뒤 DOM에서 빠진다. 다른 캐릭터는 그림 없이 "방을 준비하는 중"과 진행률만 보인다.
  - 랜딩 무대도 빠른 망이면 리그를 최대 1.2초 기다렸다가 그린다(전처럼 첫 그림부터 리그).
- 단위: `node --test test/` → **429 / 429 통과**(16.1초). 새 시험 10개: `patch-sheet` 4(시트 최신 · 파일 · 칸 그리기 · 시트 길 = 컷 길 그리기), `loading` 6(진행률 줄지 않음 · 100은 끝에서만 · `index.html` 부트 화면 · 문구).
- 대역 e2e(`STUB_PORT=4505`, `SHOTS_DIR=` scratch): `loading.spec` **6 / 6**(새 파일, 12.2초), `room.spec` **11 / 11**(62.9초), `collection.spec` **18 / 18**(21.8초).
  - `loading.spec`: `app.js`를 1.5초 붙잡아도 부트 화면(미니어처 · 0%)이 먼저 뜬다. 값은 0 25 28 32 65 99 100으로 줄지 않는다. 100은 첫 프레임이 그려진 뒤에만 나온다. 화면은 250ms 흐려진 뒤 DOM에서 빠진다. 얼굴 jpg 요청은 0이다.
  - 패치 픽셀: 시트 길과 컷 길(manifest에서 `patchSheet`를 뺀 쪽)의 패치 캔버스 35개(입 · DIP 작은 입 · 반응 입 · 눈 · 깜박임 · 대화 눈)가 SHA-256까지 같다.
  - 앱 안 이동(랜딩 → 방), 다른 캐릭터(그림 없음), 없는 캐릭터(화면 사라지고 문제 카드), 375 · 1440 가운데 정렬, 동작 줄이기(흔들림 없음), Fast 3G 미니어처 2.12초도 본다.
  - `landing.spec`은 이때 돌리지 않았다. `wrangler dev`(포트 4404, D1)가 있어야 하는데 이번 작업에서 쓸 수 있는 포트가 아니다. 대신 배포본 화면 로드로 랜딩 무대를 봤다. 리뷰 r1과 아래 고침 회차에서 배포본 앞 읽기 전용 중계(127.0.0.1:4506, GET만)로 돌려 9 / 9다.
- `npm run build && npx wrangler deploy` → 버전 `7aa51c26-d38f-4029-8371-37819e16bc8f`(앞 버전 `4bccabf7…`).
  - 새로 올라간 정적 파일은 5개다: `app.js` · `index.html` · `img/solumi/manifest.json` · `img/solumi/mini.webp` · `img/solumi/patches.webp`. 41개는 그대로다.
  - 배포본 `/app.js`(373,823바이트, sha256 앞 16자리 `8e3285f3002156c6`) · `/`(= `index.html`, 38,671바이트) · `manifest.json` · `patches.webp` · `mini.webp`는 로컬과 바이트가 같다. 원화 jpg와 아틀라스(1,956,456바이트)도 그대로다. 그림 응답에는 `content-length`가 있다(진행률의 분모).
- 화면 로드: 헤드리스 Chrome(1440×900, ko, 로그아웃)으로 `#/` · `#/explore` · `#/room/solumi` · `#/studio` · `#/studio/new` · `#/collection`을 한 번씩 열었다. `/api/tts` · `/api/chat` · `/api/stt` · `/api/orders`는 막았다. 페이지 오류 · 콘솔 오류 · 실패한 정적 파일 · 남은 로딩 화면 · 가로 넘침이 모두 0이다. 랜딩과 방의 그리기 kind는 `frames`다.
- 첫 화면 시간(배포본, 같은 도구로 앞 버전과 새 버전을 2회씩). 헤드리스 Chrome 1280×800 ko, 새 컨텍스트, 캐시 끔, 대화 · 소리 요청은 막음. 시각은 페이지를 연 때부터다. 첫 그림 = `.room[data-renderer]`(R5와 같은 기준).

  | 망 | 버전 | 미니어처 | 첫 그림 | 100% | 로딩 화면 빠짐 | 입 · 눈 시트 끝 | 아틀라스 끝 | 첫 리그 프레임 | 바이트 / 요청 |
  |---|---|---|---|---|---|---|---|---|---|
  | 보통 | 앞(`4bccabf7`) | — | 2.53 · 2.47초 | — | — | — | 2.32 · 2.27초 | 2.53 · 2.47초 | 5.67 MB / 36 |
  | 보통 | **새(`7aa51c26`)** | **0.63 · 0.72초** | **2.48 · 2.40초** | 2.52 · 2.51초 | 2.76 · 2.77초 | 2.35 · 2.19초 | 2.42 · 2.33초 | **2.48 · 2.40초**(첫 그림부터 리그) | **4.41 MB / 28** |
  | Fast 3G | 앞 | — | 27.13 · 24.78초 | — | — | — | 34.27 · 34.37초 | 34.47 · 34.56초 | 5.67 MB / 36 |
  | Fast 3G | **새** | **1.71 · 1.69초** | **5.48 · 5.39초** | 5.50 · 5.41초 | 5.74 · 5.66초 | 9.71 · 9.61초 | 29.00 · 28.85초 | 29.17 · 28.99초 | **4.41 MB / 28** |

  - 목표: Fast 3G 첫 그림 ≤ 8초(통과), 미니어처 ≤ 2.5초(통과), 보통 망 첫 그림 ≤ 3.0초(통과).
  - Fast 3G에서 첫 그림 → 리그는 23.6~23.7초다(앞 버전 7.3~9.8초 — 그때는 첫 그림 자체가 24.8~27.1초였다). 그동안 정지 그림에 입 · 눈(9.6초부터)이 산다. 리그가 켜질 때는 VB의 220ms 섞기로 넘어간다.
  - 리그가 늦는 까닭은 아틀라스 크기만이 아니다. 느린 길에서는 입 · 눈 시트가 끝나는 순간(9.6초) 상품 줄 그림 10장 + `room.jpg`(약 1.38 MB)와 아틀라스가 함께 풀려 줄을 나눈다. 상품 그림을 막고 재면 아틀라스 끝 21.4초 · 첫 리그 21.7초다(리뷰 r1 측정). 상품을 리그 뒤로 미루면 리그가 약 7초 빨라지는 대신 상품 그림이 약 10초 늦어진다(지금 마지막 상품 그림 19.9초). 이때는 상품 줄을 먼저 두었다. 아래 "재배포 6c"에서 아틀라스 먼저로 바꿨다(R61/R63: 아틀라스 먼저 — 컨트롤러가 NET 리뷰 r3 뒤 받아들임).
  - 진행률은 4회 모두 줄지 않았다(57~72단계). 첫 값 0(부트 화면), `app.js` 뒤 25, 캐릭터 28, 그림 목록 32, 그 뒤 바이트, 마지막 100이다.
- 움직임 다시 재기(VB 도구, 유료 0 — 대화 · 목소리는 페이지 안 가짜와 m2 mp3)
  - det(가짜 시계 11.9초, 372장): 대역 서버 빌드와 배포본 모두 bg-window · clear · low 위상 최대 0.0 · 차 p99 0 · 최대 0, 차 난 프레임 0이다.
  - 입 두 겹 · 비침 0 · 0, 눈 두 겹 · 깜박임 겹침 · A→B→A 0 · 0 · 0이다. 입 머묾 min 64ms(det 16ms 걸음)다.
  - 쉬는 프레임: 페이지 쉬기 vs 정지 그림이 평균 0.07 · p99 1 · 최대 2(레벨 막대 칸 뺌, DPR 1 · 2 같음)다. 스크린숏 4장(DPR 1 · 2)의 캐릭터가 VB 끝 `restpage`와 픽셀까지 같다. DPR 1 리그 1장만 무대 아래 레벨 막대 한 줄(1,052픽셀)이 다르다. VB 때는 막대가 납작했고, 이번에는 인사 자막 구간에 찍혀 막대가 움직이고 있었다. 29자세 프레임도 VB fix2 `final-poses-gpu`와 다른 픽셀 0이다(대역 서버 빌드).
- 스크린숏 · 영상(`docs/screens/`, 배포본, Fast 3G 흉내) — 아래 고침 회차에서 버전 `10acbaae`로 다시 찍어 바꿨다.
  - 처음 찍은 영상(8.6초, 화면 캡처 스트림)에는 100%와 흐려짐이 없었다. 99% 다음 장면이 267ms 뒤의 방이었다(캡처 스트림이 그 사이 장면을 받지 못함, 리뷰 r1). 그래서 "0% → 100% → 방"이라고 쓴 것은 틀렸다. 지금 파일은 아래 고침 회차 것이다.
- 다시 돌리지 않은 것: 배포본 대상 결제 e2e(결제 없음, 위 화면 로드 · 측정으로 봄).

#### 재배포 6 고침 (NET 리뷰 r1, 버전 `10acbaae`)

2026-12-08 16:13 KST. 리뷰 r1의 Important 1 · Minor 1~6 · nit를 고쳐 같은 Worker에 다시 올렸다. `npm run build && npx wrangler deploy`만 했다(올린 파일 `app.js` · `index.html`). secret · 시드 · 마이그레이션 · `put-files` · 결제 · devnet 거래는 0이다. 고치는 동안 중간 판 두 개(`e2a0fcbe` · `b0ab7987`)가 잠깐 올라갔다. 최종은 `10acbaae-2d1b-43ff-a129-92b646d6d49e`다. 배포본 `/`(sha256 앞 16자리 `8fc568f1357b81d7`) · `/app.js`(`9c44eb0c0dfac99b`) · `manifest.json` · `mini.webp`가 로컬과 바이트가 같다.

- 바뀐 것
  - 방 안에서 언어를 바꾸면(unmount → mount, 같은 방문) 로딩 화면을 띄우지 않는다. 상품 줄 · 대화 얼굴 · 흐린 방 배경도 미루지 않고 바로 다시 그린다(NET 전과 같음). 배포본에서 ko → EN → JP로 최종 판 4번(보통 망 · Fast 3G), 중간 판 `e2a0fcbe` 6번 바꿔 로딩 화면은 0번이다(리뷰 r1 때 4 / 4번 0.3~1.5초 가림). 바꾼 뒤 상품 줄 그림 10장 · 대화 얼굴은 새 방이 그려지는 때(0.71초, 캐릭터 API 뒤) 이미 다 그려져 있다.
  - 로딩 화면 시한: 단계 · 그림 목록 · 받은 바이트 소식이 15초 없으면 100% 없이 흐려져 빠진다. 방(머리줄 · 입력창)은 그대로 쓸 수 있다. 배포본에서 `idle.jpg`가 답하지 않게 하면 65%에서 멈췄다가 17~22초 사이에 빠지고, 머리줄 · 입력창이 눌린다(전에는 27초 넘게 덮음).
  - 빠른 망 리그 기다림을 일찍 끝냄: 첫 그림 뒤 0.3초 동안 아틀라스 + 입 · 눈 시트가 들어오는 속도를 보고, 남은 바이트가 1.2초 기다림 안(여유 1.5배)에 못 오면 기다리지 않는다. 그때 로딩 화면의 계획도 쉬는 컷 하나로 바꿔(진행률은 줄지 않음) 99 → 첫 그림 100이다. 아틀라스 혼자의 속도로 재면 보통 망에서도 "늦음"으로 잘못 판정했다(중간 판 `e2a0fcbe` 보통 망 2회 중 1회) — 시트가 줄을 먼저 쓰는 동안 아틀라스(낮은 우선순위)는 거의 안 들어오기 때문이다. 그래서 두 파일을 합한 줄 속도로 본다. `navigator.connection.downlink`는 쓰지 않았다 — 헤드리스 새 창에서 망을 막지 않아도 1.45~1.65 Mbps로 나와 보통 망을 느린 망으로 가를 수 없었다.
  - 로딩 막대 transition 0.2초 → 0.1초(숫자를 덜 뒤처짐). Fast 3G 속도(초당 약 50%)에서는 아직 막대가 숫자보다 약 5%p 뒤다.
- 단위: `node --test test/` → **434 / 434 통과**(16.0초). 새 시험 5개(`loading`): 언어 바꾸기(화면 없음 · 계속 셈) · 조용한 화면은 부트 화면을 가져가지 않음 · 소식이 없으면 100 없이 빠짐 · 이어받은 부트 화면도 같음 · 리그 기다림 판정(`atlasInTime`, 보통 망 · 좁은 4g · 경계 값).
- 대역 e2e(`STUB_PORT=4505`·`4506`, `SHOTS_DIR=` scratch): `loading.spec` **8 / 8**(36~38초), `room.spec` **11 / 11**(65.8초), `collection.spec` **18 / 18**(22.1초).
  - `loading.spec`에 더한 것: C 방 안 언어 바꾸기(그림 목록을 0.7초 붙잡아도 화면 0, 첫 프레임 전에 그림 11장이 이미 `src`, 방 배경 있음), G 좁은 4g(100ms · 1.5 Mbps — `effectiveType` 4g): 기다림이 `late`로 끝나고 첫 그림이 `idle.jpg` 0.24~0.34초 뒤(전에는 1.2초 뒤), H 쉬는 컷이 답하지 않음: 15.4초 뒤 65%에서 빠지고 머리줄 · 입력창을 누를 수 있음. F는 한 번 2.5초를 넘으면 한 번 더 잰다(머리 글에 이유 — 대역 서버는 HTTP/1.1 · index.html 비압축이라 배포본보다 약 0.4초 늦다). 이번 F는 2.14~2.17초로 첫 번째에 통과했다.
  - 새 C · G · H는 고치기 전 빌드(같은 시험 파일)에서 셋 다 실패한다: 언어 바꾸기에 화면 1번 · 그림 11장 묶임, 기다림 1.2초를 다 씀, 30초가 지나도 화면이 남음.
  - 대역 서버가 정적 파일에 `content-length`를 붙인다(배포본 그림 응답과 같게). 전에는 chunked라 진행률 분모가 없었다.
- `landing.spec`(배포본 앞 읽기 전용 중계 127.0.0.1:4506, GET만 넘김): **9 / 9**, 막힌 요청 0.
- 첫 화면 시간(최종 버전, 같은 도구, 각 2회 + 고치는 동안의 같은 코드 경로 판 `b0ab7987` 각 2~8회). 첫 그림 = `.room[data-renderer]`.

  | 망 | 버전 | 미니어처 | 첫 그림 | 100% | 로딩 화면 빠짐 | 입 · 눈 시트 끝 | 아틀라스 끝 | 첫 리그 프레임 | 바이트 / 요청 |
  |---|---|---|---|---|---|---|---|---|---|
  | 보통 | `10acbaae` | 0.95 · 0.74초 | **2.35 · 2.20초** | 2.35 · 2.29초 | 2.62 · 2.55초 | 2.81 · 2.02초 | 3.35 · 2.14초 | 3.57 · **2.20초** | 4.41 MB / 28 |
  | 보통 | `b0ab7987` 8회 | 0.62~0.95초 | 2.32~2.90초 | 2.32~2.94초 | 2.58~3.21초 | 2.17~2.90초 | 2.33~3.44초 | 7회 첫 그림 = 리그 | 4.41 MB / 28 |
  | Fast 3G | `10acbaae` | **1.72 · 1.70초** | **5.44 · 5.37초** | 5.45 · 5.37초 | 5.71 · 5.63초 | 9.67 · 9.60초 | 28.94 · 28.87초 | 29.15 · 29.04초 | 4.41 MB / 28 |
  | 좁은 4g | `10acbaae` | 0.86 · 0.88초 | **5.06 · 5.00초** | 5.07 · 5.00초 | 5.33 · 5.26초 | 11.76 · 11.74초 | 25.02 · 25.05초 | 25.18 · 25.17초 | 4.41 MB / 28 |

  - 좁은 4g(100ms · 1.5 Mbps)는 리뷰 r1이 `7aa51c26`에서 첫 그림 5.80 · 5.89초(1.2초 기다림을 다 씀)로 잰 망이다. 지금은 기다림이 `late`로 일찍 끝나 5.0~5.1초다(4회). 아틀라스가 쉬는 컷과 줄을 나누는 비용(리뷰 r1: 막으면 쉬는 컷 3.88초)은 그대로 남는다.
  - 보통 망 10회 중 2회(`10acbaae` 1회, `b0ab7987` 1회)는 그림 목록을 받은 때 `effectiveType`이 4g가 아니어서 느린 길로 갔다. 첫 그림은 정지 그림(2.32 · 2.35초)이고 리그가 1.2~1.4초 뒤에 붙는다. 쉬는 프레임 = 원화(최대 차 2)라 바뀜이 보이지 않는다. 일찍 끝내기를 잘못 판정한 회차는 0이다.
  - `b0ab7987` 보통 망에서 첫 그림 2.76 · 2.90초가 나온 2회는 그때 망 자체가 느렸다(HTML 끝 0.48초 · 쉬는 컷 0.44~0.46초 · 아틀라스 0.93~0.97초 — 빠른 회차는 0.34 · 0.29 · 0.75초). 또 1회는 첫 그림(2.44초) 뒤 첫 프레임을 그리는 데 0.42초 걸려 100%가 2.85초였다(부하 4~5, 다른 회차는 0.02~0.06초). 같은 판 나머지 4회는 첫 그림 2.39~2.46초다.
  - 진행률은 18회 모두 줄지 않았고, 100은 모두 첫 프레임이 그려진 때다. 막은 것은 회마다 인사 `/api/tts` 1번이다(chat · stt 0).
- 움직임 다시 재기(VB 도구, 유료 0): 최종 배포본 det(372장, 62.5fps)에서 bg-window · clear · low 위상 최대 0.0 · 차 최대 0 · 차 난 프레임 0, 입 두 겹 · 비침 0 · 0, 눈 두 겹 · 깜박임 잔상 · A→B→A 0 · 0 · 0, 입 머묾 min 64ms · 그림 바뀜 63번이다. 쉬는 프레임(대역 서버 `restpage` → `restcmp`): 리그 vs 정지 DPR 1 · 2 모두 평균 0.06 · p99 1 · 최대 2, 2 초과 0(2회). 첫 회 DPR 1 한 장은 이름판(글자판) 테두리가 찍힌 때가 달라 2 초과 688픽셀이 나왔다. 캐릭터 픽셀이 아니고, 다시 찍은 2회와 고치기 전 빌드 2회는 모두 0이다.
- 스크린숏 · 영상(`docs/screens/`, 최종 배포본, Fast 3G 흉내, 바꿈)
  - `loading-desktop.png`: 1440×900 ko, 43%.
  - `loading-mobile.png`: 375×812 DPR 2(750×1624) ko, 44%.
  - `loading-to-room.mp4`: 1440×900, 7.9초, H.264 30fps, 소리 없음, 406,128바이트. 화면 캡처를 연달아 찍어(최대 틈 82ms, 시각은 벽시계) 30fps로 맞췄다. 0% → … → 98% → 100%와 흐려짐(0.25초, 원본 8장 · 영상 2~3장) → 방(인사 자막)이다.

#### 재배포 6c (NET 리뷰 r2, 버전 `e88044ec`)

2026-12-08 19:43 KST. 리뷰 r2의 Important 1(아틀라스 먼저)과 nit 1(막대가 숫자보다 늦음)을 고쳐 같은 Worker에 다시 올렸다. 근거는 R61/R63: 아틀라스 먼저(컨트롤러가 NET 리뷰 r3 뒤 받아들임)다 — 18:11 결정(R62, 상품 먼저 그대로)이 지시서에 붙기 전에 이 판을 만들어 배포했고, 컨트롤러가 리뷰 r3 뒤(20:13) 이 판을 받아들였다. `npm run build && npx wrangler deploy`만 했다(올린 파일 `app.js` · `index.html`, 44개는 그대로). secret · 시드 · 마이그레이션 · `put-files` · 결제 · devnet 거래는 0이다. 버전은 `e88044ec-e704-4f5b-b4c6-7d5e4a6ee284`다. 배포본 `/`(38,607바이트, sha256 앞 16자리 `3d78562e80786009`) · `/app.js`(374,995바이트, `3a159b0b10337812`) · `manifest.json` · `mini.webp` · `patches.webp`가 로컬과 바이트가 같다.

- 바뀐 것
  - 상품 줄 그림 10장과 흐린 방 배경(`room.jpg`)은 입 · 눈 시트에 더해 아틀라스까지 온 뒤에 받는다. 그래서 느린 망의 줄은 쉬는 컷 → 패치 시트 → 아틀라스 → 상품 그림 · 방 배경 순서다. 리그를 그리지 않는 경우(동작 줄이기, 데이터 절약 — 아틀라스 없음)와 리그가 이미 붙은 경우(보통 망)에는 아틀라스를 기다리지 않는다. 기다림 상한은 첫 프레임 뒤 30초다(아틀라스를 기다리지 않으면 전처럼 15초).
  - 로딩 막대의 transition을 없앴다. 진행률이 1%p 안팎으로 잘게 오르므로 막대도 끊기지 않고, 숫자와 같은 프레임에 같은 값을 보인다. 새 캡처에서 숫자 41% · 42%일 때 막대가 41.2% · 41.9%다(전에는 43%일 때 약 38%).
- 단위: `node --test test/` → **434 / 434 통과**(19.4초). 기존 `index.html` 시험에 "막대에 transition 없음"을 더했다.
- 대역 e2e(`STUB_PORT=4505`·`4506`, `SHOTS_DIR=` scratch): `loading.spec` **9 / 9**(37.5초), `room.spec` **11 / 11**(70.0초), `collection.spec` **18 / 18**(65.4초).
  - 새 I: `navigator.connection`을 3g로 두고(망은 막지 않음) 열면, 패치 시트는 쉬는 컷 뒤, 아틀라스는 시트 뒤, 상품 그림 · 방 배경 11개는 아틀라스가 끝난 뒤에 요청된다. 고치기 전 빌드(같은 시험 파일, 4506)에서는 실패한다: 첫 상품 그림 요청 11.58초가 아틀라스 끝 12.12초보다 먼저였고, 상품 그림이 다 왔을 때 리그가 아직 없었다.
  - 시험 I 고침(NET 수정 3회차, 리뷰 r3 Important 2, 2026-12-08 20시대, 배포 없음): 위 9 / 9는 다시 해도 늘 나오지 않았다(리뷰 r3: 부하 2~8에서 I가 6번 중 4번 실패). 깨진 단언은 "상품 그림이 다 왔을 때 리그가 이미 켜져 있다"였다. 상품은 `torsoReady`(아틀라스를 받아 `adoptTorso`를 부른 때)를 기다리는데, 리그는 그 뒤 데우기 단계와 조용한 프레임(말 · 깜박임 · 표정 바꿔 끼우기 없음, 아틀라스 뒤 최대 15초)에 켜진다. 그래서 순서 단언은 그대로 두고, 리그는 상품 그림 뒤 16초 안에 "결국 켜짐"으로 기다린다. 고친 뒤 부하 3~5에서 I만 10번 · 전체 1번, **11 / 11 통과**다. 상품 그림이 다 온 순간 리그가 아직 없던 회차가 11번 중 6번이었다(옛 단언이면 실패). 리그는 그 뒤 2~54ms에 켜졌다. 같은 빌드(`public/app.js` 바이트가 배포본 `e88044ec`와 같음)로 `loading.spec` **9 / 9**(33.6초), `room.spec` 1회째 10 / 11(N "마이크 녹음 상태" 10초 대기 초과 — NET이 바꾸지 않은 시험, 혼자 3번 · 전체 2회째 **11 / 11**), `collection.spec` **18 / 18**(21.4초).
  - 이 맥의 부하가 아주 컸다(1분 평균 20~165, 스왑 거의 가득). 그때 돌린 회차는 시간 초과로 깨졌다: loading F(미니어처 2.89 · 3.42초), room 1회째 9 / 11(R3 · C 시간 초과), 2회째 5 / 10(A · B 시간 초과와 그 뒤를 잇는 L · M, C 하나가 58분). 부하가 9 안팎으로 내려간 뒤 위 숫자로 모두 통과했다(F 2.12 · 2.39초).
- 첫 화면 시간(배포본 `e88044ec`, 같은 도구, 각 2회). 첫 그림 = `.room[data-renderer]`. "상품 · 방 배경"은 첫 요청과 마지막 응답이다. 앞 버전 `10acbaae` 값은 위 "재배포 6 고침" 표와 같은 실행 기록에서 읽었다.

  | 망 | 버전 | 미니어처 | 첫 그림 | 100% | 입 · 눈 시트 끝 | 아틀라스 끝 | 첫 리그 프레임 | 상품 · 방 배경 | 바이트 / 요청 |
  |---|---|---|---|---|---|---|---|---|---|
  | 보통 | `e88044ec` | 0.68 · 0.67초 | **2.61 · 2.46초** | 2.62 · 2.48초 | 2.45 · 2.24초 | 2.56 · 2.41초 | **2.61 · 2.46초**(첫 그림 = 리그) | 2.62 → 3.13 · 2.48 → 2.69초 | 4.41 MB / 28 |
  | Fast 3G | `10acbaae` | 1.72 · 1.70초 | 5.44 · 5.37초 | 5.45 · 5.37초 | 9.67 · 9.60초 | 28.94 · 28.87초 | 29.15 · 29.04초 | 9.75 → 20.02 · 9.67 → 19.93초 | 4.41 MB / 28 |
  | Fast 3G | **`e88044ec`** | **1.83 · 1.72초** | **5.46 · 5.44초** | 5.47 · 5.44초 | 9.70 · 9.67초 | **21.19 · 21.19초** | **21.61 · 21.39초** | 21.38 → 29.72 · 21.34 → 29.66초 | 4.41 MB / 28 |
  | 좁은 4g | `10acbaae` | 0.86 · 0.88초 | 5.06 · 5.00초 | 5.07 · 5.00초 | 11.76 · 11.74초 | 25.02 · 25.05초 | 25.18 · 25.17초 | 11.83 → 20.64 · 11.82 → 20.64초 | 4.41 MB / 28 |
  | 좁은 4g | **`e88044ec`** | 0.84 · 0.88초 | **5.02 · 5.00초** | 5.02 · 5.01초 | 11.73 · 11.70초 | **17.64 · 17.62초** | **17.74 · 17.73초** | 17.71 → 25.31 · 17.71 → 25.30초 | 4.41 MB / 28 |

  - 목표 셋(Fast 3G 첫 그림 ≤ 8초, 미니어처 ≤ 2.5초, 보통 망 첫 그림 ≤ 3.0초)은 그대로 안이다. 첫 그림까지는 바뀐 것이 없다.
  - Fast 3G: 첫 리그가 약 7.6초 빨라졌고(29.1 → 21.5초), 상품 그림 · 방 배경은 약 9.7초 늦게 다 왔다(20.0 → 29.7초). 좁은 4g: 리그 약 7.4초 빨라짐(25.2 → 17.7초), 상품 · 방 배경 약 4.7초 늦음(20.6 → 25.3초). 보통 망은 첫 프레임이 이미 리그라 상품을 바로 받는다(바뀜 없음).
  - 진행률은 6회 모두 줄지 않았고(20~72단계), 100은 모두 첫 프레임이 그려진 때다. 막은 것은 회마다 인사 `/api/tts` 1번이다(chat · stt 0). 페이지 오류 0.
- 언어 바꾸기(배포본, 리뷰 도구 `langswitch.mjs`, 보통 망 ko → EN → JP): 로딩 화면 0번.
- 움직임 다시 재기(VB det, 배포본 `e88044ec`, 유료 0 — 망에서 `/api/(tts|chat|stt)`를 막았고 걸린 요청 0, 대화 · 목소리는 페이지 안 가짜와 m2 mp3): 743행 · 372장 · 62.5fps · dt 최대 16ms. bg-window · clear · low 위상 최대 0.0 · 차 최대 0 · 차 난 프레임 0, 입 두 겹 · 비침 0 · 0, 머묾 min 64ms · 그림 바뀜 63번, 눈 두 겹 · 깜박임 잔상 · A→B→A 0 · 0 · 0.
- 스크린숏 · 영상(`docs/screens/`, `e88044ec`, Fast 3G 흉내, 바꿈)
  - `loading-desktop.png`: 1440×900 ko, 41%(막대 41.2%).
  - `loading-mobile.png`: 375×812 DPR 2(750×1624) ko, 42%(막대 41.9%).
  - `loading-to-room.mp4`: 1440×900, 8.0초, H.264 30fps, 소리 없음, 328,028바이트. 화면 캡처를 연달아 찍어(최대 틈 86ms) 30fps로 맞췄다. 0% → 28% → 59% → 100%(3.83초)와 흐려짐(0.25초, 원본 7장) → 방(인사 자막)이다. 끝 장면에서 상품 칩 그림은 아직 비어 있다(아틀라스 뒤에 받음).

## 요약

2026-12-08 19시대(느린 망 첫 화면 · 로딩 화면 Task NET 뒤 재배포 6과 그 고침 두 번, 버전 `e88044ec`) 기준. 실행한 것만 적었다. "—"는 그 종류의 시험이 없거나 돌리지 않았다는 뜻이다.

- 단위: `node --test test/` → **434 / 434 통과**(재배포 6c 전 마지막, 19.4초). 재배포 5 때는 419였고, Task NET이 15개(patch-sheet 4 · loading 11)를 더했다. 아래 표의 단위 수는 지금 파일 기준이다. 나중 작업, 수정 묶음 g1~g3, 후속 묶음 FU, 모션 M · 언어 L · 굿즈 G · 통합 R3, 맞춤 보이스 F1 · 정산 · 지표 F3 · 움직임 M2 · 통합 R4, 고침 묶음 FX · 부품 방식 VB가 더한 시험 156개가 들어 있다. 첫 배포 때는 263 / 263, 재배포 때는 278 / 278, 재배포 2 때는 292 / 292, 재배포 3 때는 330 / 330, 재배포 4 때는 389 / 389, 재배포 5 때는 419 / 419였다.
- 대역 e2e: Task 13-deploy가 다시 돌림(`STUB_PORT=4420`·`4421`, `SHOTS_DIR=` scratch, 수정 묶음 전 코드). R3가 재배포 3 앞뒤로 room · collection을 다시 돌림(`STUB_PORT=4421`). 배포 전에는 collection 17 / 17과 room의 새 시험 · no page errors 2 / 2, 배포 뒤에는 room 전체 11 / 11이다(코드는 같다). R3 수정 1회차가 room 전체를 2번 더 돌림(`STUB_PORT=4441`, 11 / 11 × 2). R4가 재배포 4 전에 room 11 / 11 × 2(R48 고침 뒤 · R49 고침 뒤)와 collection 17 / 17을 돌림. R5가 재배포 5 뒤 같은 코드로 room 11 / 11 · collection 18 / 18을 돌림(`STUB_PORT=4561`·`4562`). NET이 재배포 6 전 최종 빌드로 loading 6 / 6 · room 11 / 11 · collection 18 / 18을 돌림(`STUB_PORT=4505`). 재배포 6 고침 전 최종 빌드로 loading 8 / 8 · room 11 / 11 · collection 18 / 18(`STUB_PORT=4505`·`4506`). 재배포 6c 전 최종 빌드로 loading 9 / 9 · room 11 / 11 · collection 18 / 18(같은 포트, 부하가 내려간 뒤). NET 수정 3회차가 시험 I(리그 "결국 켜짐")를 고친 뒤 같은 빌드로 loading 9 / 9(I만 10번 더 10 / 10) · room 11 / 11(1회째 N 대기 초과, 2회째 통과) · collection 18 / 18(배포 없음). 로컬 실서버 e2e: 각 작업이 `wrangler dev`(로컬 D1 · KV, `.dev.vars` RPC_URL)로 돌린 마지막 결과. 배포본 e2e: 위 "배포본" · "재배포" · "재배포 2" · "재배포 3" · "재배포 4" · "재배포 5" · "재배포 6"(첫 배포 / 재배포 / 재배포 2 / 재배포 3 / 재배포 4 / 재배포 5 / 재배포 6 순).

| 작업 | 단위 시험 | 대역 e2e | 로컬 실서버 e2e | 배포본 e2e | devnet 서명 |
|---|---|---|---|---|---|
| Task 1 뼈대 | 57 (catalog 13 · money 11 · seed 29 · no-secrets 4) | — | — | — | — |
| Task 2 · 3 devnet 준비 · 결제 | 46 (solana-config 14 · pay 19 · verify 13) | — | `scripts/e2e-pay.mjs --direct` 1회 confirmed | — | 3 (mint · 토큰 계정 + 100 발행 · 직접 구매 `2R7N`) |
| Task 4 Worker API | 57 (orders 22 · orders-logs 5 · session 11 · collection 8 · faucet 11) | — | `scripts/e2e-pay.mjs`(서버 경유) 1회 paid | — | 2 (받기 · 보이스팩 paid `884C`) |
| Task 5 대화 · 목소리 (+ L 언어) | 51 (chat 28 · voice 23) | — | I9가 `/api/chat` 직접 1회 | 방 e2e 안에서 확인 / 재배포 3 대화 ko · en · ja 3회 + 받아쓰기(힌트 ko) 1회 / 재배포 4 영상 녹화 대화 1 · 목소리 1 / 재배포 5 영상 녹화 대화 1 · 목소리 1 | — |
| Task 7 상품 콘텐츠 (+ G 굿즈) | 11 (products-files) | — | — | — | — |
| Task 8 화면 뼈대 · 지갑 | 28 (i18n 8 · wallet-demo 20) | — | — | — | — |
| Task 9 · I9 방 | 62 (room-parse 27 · room-checkout 26 · speech-subtitle 9) | room.spec **10 / 10**(수정 g2가 자기 복사본에서 수정 뒤 10 / 10, FU가 자기 복사본에서 A · L · F · no page errors 4 / 4) / R3 **11 / 11**(한 문장 답 소리 · 표정 선행 시험 추가) / R4 **11 / 11** × 2 / R5 **11 / 11**(자막은 소리와 함께 — FX 시험) | room.spec 8 통과 · 1 건너뜀(I9), A · N 3 / 3(I10) | room.spec **9 통과 · 1 건너뜀** / 재배포 8 통과 · 1 실패(C 페이지 열기 30초 초과) · 1 건너뜀 → C 다시 **2 / 2** / 재배포 2 안 돌림(받기 · 결제 아낌) / 재배포 3 안 돌림(스크립트로 스티커 팩 구매 **paid** · 한 문장 답 소리 확인) / 재배포 4 안 돌림(스크립트로 맞춤 보이스 구매 **paid**) / 재배포 5 안 돌림(결제 없음, 방 화면 로드 · 그리기 경로 · 카드 문구 확인) | 로컬 2 (`2eNo` 받기 · `5FNj` paid), 배포본 8 (`stF3` 받기 · `3978` paid / 재배포 `4guD` 받기 · `47qs` paid / 재배포 3 `5EFU` 받기 · `vwq3` 스티커 팩 paid / 재배포 4 `3DkM` 받기 · `4EJ8` 맞춤 보이스 paid) |
| Task 10 · I10 보관함 | — | collection.spec **16 / 16** / R3 **17 / 17**(정사각 칸 시험 추가) / R4 **17 / 17** / R5 **18 / 18**(FX "다시 만들기" 대기 시험 추가, 첫 회차 통과) | 10 통과 · 6 건너뜀(I10) | **10 통과 · 6 건너뜀** / 재배포 **10 통과 · 6 건너뜀** / 재배포 2 안 돌림 / 재배포 3 안 돌림(스크립트로 스티커 팩 8장 열림 · 정사각 칸 확인) / 재배포 4 안 돌림(스크립트로 이름 보이스 mp3 재생 · Scribe 1회) / 재배포 5 안 돌림(로그아웃 화면 로드만) | — |
| Task 11 Studio · 마법사 (+ F3 정산 내보내기) | 20 (studio) | — | wizard.spec 3 / 3(6회차) | wizard.spec **3 / 3** / 재배포 · 재배포 2 · 재배포 3 · 재배포 4 · 재배포 5 안 돌림(재배포 4는 스크립트로 정산 CSV 확인) | 로컬 19, 배포본 4 (`45Yp` 토큰 계정 · `41q3` 받기 · `5EER` 루멘 paid · `2NQF` 배경화면 paid) |
| Task 12 랜딩 · Explore | — | — | landing.spec 9 / 9(수정 1회차) | landing.spec 1회차 8 / 9(자산 404 1건), 2회차 **9 / 9** / 재배포 **9 / 9** / 재배포 2 **9 / 9** / 재배포 3 **9 / 9** / 재배포 4 **9 / 9** / 재배포 5 안 돌림(방에 들어가 인사 TTS가 나감, 화면 로드와 랜딩 무대 ko 1440 · ja 360으로 봄) | — |
| Task M · M2 · VB 모션 · 입 · 부품 방식 | 54 (avatar-motion 22 · avatar-mouth 16 · avatar-torso 16) | (room.spec R3 시험이 표정 선행을 봄) | M이 로컬 `wrangler dev`에서 30초 · 12초 측정, M2 · VB가 대역 서버 사본에서 전 · 후 측정 | 재배포 3 10초 측정(데스크톱 · 375) / 재배포 4 M2 다시 재기(rt 56초 · det 11.9초) + 영상 다시 녹화 / 재배포 5 VB 다시 재기(배경 0 · 쉬는 프레임 · 29자세 · rt 68.8초 · det 11.9초) + 첫 리그 프레임 3회 + 영상 · 비교 클립 | — |
| Task F1 맞춤 보이스 (+ R47 · R48 · FX) | 28 (personal) | F1 복사본 room 11 / 11 · collection 17 / 17 | F1 복사본 `wrangler dev`에서 "민지" 1회 paid · 재생 | 재배포 4 구매 1회 **paid** · 보관함 재생 · Scribe / 재배포 5 카드 문구 ko · en · ja | (위 방 줄의 `3DkM` · `4EJ8`) |
| Task F3 공개 지표 | 5 (stats) | — | F3 복사본 `wrangler dev` landing.spec 9 / 9 | 재배포 4 `/api/stats` · 랜딩 띠 ko · en · ja | — |
| Task NET 느린 망 첫 화면 · 로딩 화면 | 15 (patch-sheet 4 · loading 11) | loading.spec **9 / 9**(새 파일) · room **11 / 11** · collection **18 / 18** | — | 재배포 6 화면 로드 6번 오류 0 + 첫 화면 시간 앞 · 새 버전 각 4회 + VB det 1 + 스크린숏 2 · 영상 1 / 고침: landing 9 / 9(읽기 전용 중계) + 첫 화면 시간 18회 + 언어 바꾸기 6번 + 멈춤 1 + VB det 1 + 스크린숏 2 · 영상 1 / 6c: 첫 화면 시간 6회 + 언어 바꾸기 2번 + VB det 1 + 스크린숏 2 · 영상 1 | — |
| 합계 | **434** | 26 / 26 (+ FU 복사본 room 4 / 4) / R3 28 / 28 / R4 39 / 39 / R5 29 / 29 / NET 38 / 38 | — | 첫 배포 31 통과 · 7 건너뜀(마지막 회차) / 재배포 27 통과 · 1 실패(다시 돌려 통과) · 7 건너뜀(wizard 빼고) / 재배포 2 landing 9 / 9 + 화면 로드 6번 오류 0 / 재배포 3 landing 9 / 9 + 화면 로드 6번 오류 0 + 대화 3 · 받아쓰기 1 · 구매 1 · 한 문장 답 1 / 재배포 4 landing 9 / 9 + 화면 로드 12번 오류 0 + 맞춤 보이스 구매 1 · 보관함 재생 1 · 정산 CSV 1 · 움직임 재기 2 · 영상 1 / 재배포 5 화면 로드 6번 오류 0 + 카드 문구 3언어 + 움직임 재기 4 + 첫 리그 프레임 3 + 영상 1 · 비교 클립 1 / 재배포 6 화면 로드 6번 오류 0 + 첫 화면 시간 8회 + 움직임 재기 1 + 스크린숏 2 · 영상 1 / 재배포 6 고침 landing 9 / 9 + 첫 화면 시간 18회 + 언어 바꾸기 6번 + 멈춤 1 + 움직임 재기 1 + 스크린숏 2 · 영상 1 / 재배포 6c 첫 화면 시간 6회 + 언어 바꾸기 2번 + 움직임 재기 1 + 스크린숏 2 · 영상 1 | 로컬 26 · 배포본 12 (배포본 paid 6) |

목소리 모델 비교(Task I9 §4, 12-07, 같은 목소리 ID로 `/with-timestamps` 실제 호출 언어당 2회, 12회 모두 200 + 글자 시각 있음). 이 결과로 `eleven_v4_turbo`를 첫 자리에 두었다.

| 언어 | eleven_v4_turbo 응답 (1회 / 2회) | eleven_v3 응답 (1회 / 2회) | mp3 길이 v4_turbo / v3 | 다시 받아쓴 유사도 v4_turbo / v3 |
|---|---|---|---|---|
| ko | 4135ms(첫 호출) / 1320ms | 3558 / 3520ms | 10.24 · 10.16초 / 8.8 · 9.04초 | 0.933 / 0.822 |
| en | 930 / 976ms | 3154 / 2636ms | 9.04초 / 7.44 · 7.6초 | 1.0 / 0.965 |
| ja | 1283 / 1179ms | 3997 / 3276ms | 10.96 · 10.48초 / 10.24 · 8.8초 | 0.833 / 0.729 |

- 유사도가 깎인 곳은 주로 "tUSDC" 읽기와 숫자 · 한자 표기다(v3는 "tUSDC"를 ko 「시트 USB-C」, ja 「タストスト」로 읽음). 목소리 결은 귀로 비교하지 않았다.
- 실서버에서 받은 목소리도 모두 `eleven_v4_turbo`였다: 로컬 0.5~1.4초(I9), 배포본 1.26~1.75초.

## 제출 전 검수 (2026-12-09)

배포본 버전 `e88044ec`와 공개 저장소 커밋 `6e7f394`로 다시 확인했다. 위 요약 숫자는 12-08 기준 그대로 두었다.

- 공개 저장소를 새로 클론(로그인 없이 https): `npm ci` → `npm test` **434개 중 426 통과 · 0 실패 · 8 건너뜀**(유료 원본 `assets-private/`와 `.dev.vars`가 없어 건너뜀) → `npm run build` 됨.
- 로컬 Worker(`wrangler dev --local`, RPC 중계) + `node scripts/e2e-pay.mjs`(서버 경유, 겨울 보이스팩): 받기 [QjKL…D1T4o](https://explorer.solana.com/tx/QjKLUj6F6BJgF64Lqr7PcifL8o2mHpht5XhNj3uo4bkM4u8mSkVLXLB7AJQp6ejckGJXSJyKZL5dyXoEFFD1T4o?cluster=devnet) → 제출 1.5초 뒤 **paid** [3xPt…8Nkv](https://explorer.solana.com/tx/3xPtjR15esD2VPAGyDpjgNZwMjiqF1waeHgybxYP7rCaFiQkUVribgG2oRk8X2ZsmZ5968v9RuGGGu9v7NkY8Nkv?cluster=devnet). 받는 쪽 잔액 +7.00 / +2.50 / +0.50, 보관함 6파일 · 영수증 확인, `ko-1.mp3` 200.
- 배포본 `landing.spec` **9 / 9**(읽기 전용). 이때 찍은 `landing-desktop.png` · `landing-mobile.png` · `landing-stage-ja-360.png` · `explore-desktop.png` · `explore-mobile.png`로 `docs/screens/`를 바꿨다(굿즈 10종 · "외 9종"이 보인다).
- 배포본 헤드리스 확인: 로딩 화면 0→100%(데스크톱 · 390px), 모든 경로 ko · en · ja에서 가로 넘침 · 깨진 그림 없음, 대화 3회(ko · en · ja)가 같은 언어로 답하고 상품 카드 · 목소리(200)가 나옴.
- 재배포 7(2026-12-09, 버전 `a60369a2-593c-447b-87b8-ce6fe08d85ae`): 이 검수에서 고친 `index.html`(og · twitter 태그를 절대 주소로)과 `css/room.css`(빈 오류 말풍선 숨김) 2개만 올렸다(44개는 그대로). `npm run build && wrangler deploy`만 했고 secret · 시드 · 마이그레이션 · `put-files` · 결제 · devnet 거래는 0이다. 배포본 `/` · `/css/room.css` · `/app.js` · `/img/brand/og.png`가 로컬과 바이트가 같다. 배포본 `landing.spec` **9 / 9**(읽기 전용).
