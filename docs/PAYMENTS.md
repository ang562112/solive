# 결제와 수익 배분

Solive의 결제는 Solana devnet에서만 돈다. 토큰은 Solive가 만든 SPL 시험 토큰 `test USDC · devnet`(tUSDC, 소수점 6자리)이다.
mint는 [`9GpKKBCjU38qbj48tAzmA4zoDcaLhWWqKFu5ddxCqwj9`](https://explorer.solana.com/address/9GpKKBCjU38qbj48tAzmA4zoDcaLhWWqKFu5ddxCqwj9?cluster=devnet)이고 발행 권한은 플랫폼 키에 있다.
정산 프로그램(Anchor 등)은 쓰지 않는다. 표준 토큰 프로그램의 이체 여러 개를 한 거래에 넣어 나눈다.

코드: 거래 만들기·서명 확인·전송 `src/worker/solana/pay.js`, 체인 검증 `src/worker/solana/verify.js`, 주문 `src/worker/orders.js`.

## 한 거래 안에서 나누기

서버가 주문마다 거래(version 0) 하나를 만든다. 명령 순서는 이렇다.

1. 받는 사람 토큰 계정이 없으면 `create-idempotent`를 그 수만큼 넣는다. rent와 수수료는 플랫폼이 낸다.
2. 지급 행마다 `transferChecked` 하나: 구매자 토큰 계정 → 받는 사람 토큰 계정, mint = tUSDC, decimals 6, 권한자 = 구매자.
3. SPL Memo v2(`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`)에 `solive:<주문 id>`. Explorer와 RPC가 이 프로그램의 메모 글자를 보여 준다.

- 수수료 납부자는 플랫폼이다. 서버가 플랫폼 서명만 먼저 하고(부분 서명) 구매자 지갑에 넘긴다. 구매자 지갑은 자기 서명만 더한다.
- 한 거래라서 이체는 모두 되거나 모두 안 된다. 원작자만 받고 플랫폼은 못 받는 상태는 생기지 않는다.
- 금액은 D1 가격(`products.price_units`)과 배분 비율(`revenue_splits`)로만 계산한다. 요청에 금액이 와도 쓰지 않는다.
  - `splitUnits`가 정수 units로 나누고 나머지 units는 첫 행에 더한다.
  - 0 units가 되는 행은 거래에 넣지 않는다.
- 배분 규칙은 `validateSplits`(`src/shared/catalog.js`)가 확인한다. 합이 10000 bps여야 하고, 플랫폼 행(`cr_platform`)은 500 bps로 꼭 하나 있어야 한다.

| 상품 | 원작자 70% | 음성·콘텐츠 제작자 25% | 플랫폼 5% | 근거 |
|---|---|---|---|---|
| 솔루미 겨울 보이스팩 10 tUSDC | 7.00 | 2.50 | 0.50 | 로컬 Worker를 거친 devnet 구매 884C (아래 표) |
| 솔루미 스페셜 컬렉션 5 tUSDC | 3.50 | 1.25 | 0.25 | 계산값 (거래 기록 없음) |
| 솔루미 프리미엄 배경화면 3 tUSDC | 2.10 | 0.75 | 0.15 | devnet 거래 2suW (아래 표) |

등록 캐릭터는 창작자 본인 + 공동 제작자(선택) + 플랫폼 5%다. 공동 제작자가 없으면 95 / 5다.
솔루미의 받는 지갑 3개는 실제 인물이 아니라 데모 시험 지갑이다.

**실제 거래 하나** ([2R7N…KDJA](https://explorer.solana.com/tx/2R7NbpW3GjXTSTe76BMHH9iaczZArDWB4QrHLT3XKgYaNMidPNMBJJtst96Srchqr73C56gWB5HjnryZoTGmKDJA?cluster=devnet), 10 tUSDC). 상품 주문이 아니라 서버 없이 직접 보낸 시험 거래다(`node scripts/e2e-pay.mjs --direct`, 메모 `solive:e2e_mxcwsobh`). 거래는 주문과 같은 함수(`buildOrderTx`)로 만들었다. 아래는 devnet이 돌려준 응답(`test/fixtures/paid-tx.json`)을 읽은 값이다.

- 명령: `transferChecked` 3개(7000000 / 2500000 / 500000 units) + 메모 1개
- 서명 2개(플랫폼 + 구매자)
- 수수료 10000 lamports, 계산량 8605 CU
- 받는 사람 잔액 증가: +7.00 / +2.50 / +0.50

## 흐름

```
화면                         Worker                                   devnet
 │ POST /api/orders {productId}
 │ ───────────────────────────► 막을 조건 확인(아래 "한도")
 │                               금액·배분 = D1 값
 │                               잔액 확인 ─────────────────────────► getAccountInfo
 │                               거래 만들기 + 플랫폼 서명 ─────────► getLatestBlockhash
 │                               주문 저장(created, 메시지 해시, 75초)
 │ ◄─────────────────────────── txB64 · 받는 사람별 금액 · 만료 시각
 │ 확인 카드(상품·합계·받는 사람별 금액·DEVNET·한도 꼬리표·취소)
 │ 지갑 signTransaction (서명만)
 │ POST /api/orders/:id/submit {txB64}
 │ ───────────────────────────► ① 서명된 거래 확인(보내기 전)
 │                               created → submitted (원자 전환)
 │                               ② 한 번 보내고 확인 기다림(최대 30초) ─► sendTransaction · getSignatureStatuses
 │                               ③ 다시 읽어 검증 ─────────────────────► getTransaction(jsonParsed)
 │                               paid: 영수증·지급·보관함을 한 번에 기록
 │ ◄─────────────────────────── paid + Explorer 링크  → 이때 처음으로 "구매 완료"
```

30초 안에 확인이 안 되면 서버는 `202 submitted`를 준다. 화면은 다시 결제하지 않고 `GET /api/orders/:id`를 몇 초 간격으로 불러 결과를 기다린다.

## 서버가 확인하는 것

### ① 보내기 전: 지갑이 돌려준 거래 (`acceptSignedTx`)

| 코드 | 뜻 | 주문 |
|---|---|---|
| `message_changed` | 메시지 바이트의 sha256이 주문에 저장한 해시와 다르다(거래가 아닌 바이트 포함) | failed |
| `buyer_signature_missing` | 구매자 서명이 없다 | failed |
| `buyer_signature_invalid` | 구매자 서명이 메시지와 맞지 않는다 | failed |
| `platform_signature_invalid` | 플랫폼 서명이 빠졌거나 바뀌었다 | failed |

이 단계에서 걸린 거래는 보내지 않는다. `message_changed`·`platform_signature_invalid`면 화면에 "거래 내용이 바뀌어 결제하지 않았어요. 다시 결제해 주세요."가 나온다.

### ② 보내기 (`submitAndConfirm`)

| 결과 | 주문 |
|---|---|
| `confirmed` | ③ 검증으로 간다 |
| 체인에서 실패(`tx_error`) | failed |
| preflight 거절: 블록해시 없음(`blockhash_not_found`) | expired. 새 주문으로 다시 산다 |
| preflight 거절: 구매자 이체에서 잔액 부족 | failed `insufficient` |
| preflight 거절: 받는 사람 계정 만들기나 수수료에서 SOL 부족 | failed `platform_low_sol` (구매자 잘못이 아니다, 서버 로그에 남김) |
| preflight 거절: 그 밖 | failed `preflight_failed` |
| 30초 안에 결과 없음(`timeout`) | submitted 그대로. "안 보냄"이 아니다 |

- preflight 거절이 와도 바로 실패로 두지 않는다. 같은 서명을 기록까지 찾아보고, 앞서 보낸 같은 거래가 체인에 있으면 그 결과를 따른다.
- "already processed"는 실패가 아니다. 상태를 계속 본다.
- 오류 상태는 `confirmed` 이상에서만 확정한다.
- 방 화면의 실패 카드는 실패 코드별 문구를 쓴다. "다시 결제"는 아무것도 나가지 않은 코드(①에서 걸림, preflight 거절, 체인 실패)에만 준다. ③ 검증 불일치나 화면이 모르는 코드는 돈이 이미 나갔을 수 있어 닫기만 준다. `platform_low_sol`은 Solive 쪽 문제로 알린다(한계 5). 제출 뒤 `insufficient`는 받기 안내로 간다.

### ③ 보낸 뒤: 체인에서 다시 읽은 거래 (`verifyConfirmedTx`)

`getTransaction(jsonParsed)` 결과에서 아래를 모두 확인해야 paid다. 하나라도 어긋나면 주문은 failed이고 보관함에 넣지 않는다.

| 코드 | 걸리는 경우 |
|---|---|
| `not_found` | 응답에 거래 메타·메시지가 없다 |
| `tx_failed` | 체인 실행 결과에 오류가 있다 |
| `buyer_not_signer` | 구매자가 서명자가 아니다 |
| `memo_mismatch` | SPL Memo v2 메모가 정확히 1개 `solive:<주문 id>`가 아니다 |
| `mint_mismatch` | 이체 토큰이 tUSDC mint가 아니다 |
| `source_mismatch` | 출발 계정이 구매자의 tUSDC 토큰 계정이 아니다 |
| `authority_mismatch` | 이체 권한자가 구매자가 아니다 |
| `amount_mismatch` | 도착 계정은 맞는데 금액이 다르다 |
| `transfer_missing` | 기대한 지급 행 중 빠진 것이 있다 |
| `unexpected_transfer` | 기대하지 않은 토큰 이동이 있다(이체 하나 더, 모르는 도착 계정, 발행·소각 등) |
| `unexpected_token_instruction` | 그 밖의 토큰 명령이 있다. 계정 초기화 명령은 토큰 계정 만들기 안쪽에서만 허용한다 |

기대한 지급 행(받는 계정·금액)은 주문에 저장한 거래에서 읽는다. 그 거래의 메시지 해시는 주문을 만들 때 고정된다.
paid가 되면 `payment_receipts`(slot·시각·확인 내용), `payouts`(받는 사람별 금액·도착 계정), `collections`를 한 번에 기록한다.
이름 보이스(`solumi_name_voice`, 주문 제작)는 그 뒤에 목소리 만들기를 백그라운드로 시작한다(`personal.js`, waitUntil). 목소리가 늦거나 실패해도 결제 기록은 그대로다. 보관함이 다시 시도한다(주문당 3번까지).
정산: 창작자는 Creator Studio "정산 내보내기(CSV)"로 이 `payouts` 행 중 자기 지갑이 받은 행을 받는다. 행마다 거래 서명과 Explorer 링크가 있어 체인 기록과 한 줄씩 맞춰 볼 수 있다(`GET /api/studio/payouts.csv`, ARCHITECTURE.md).

## 주문 상태

```
created ──① 통과, 원자 전환──► submitted ──③ 통과──────────────► paid
   │                              ├──③ 실패 / 체인 실패 / preflight 거절──► failed
   │                              └──블록해시 만료 확인──────────► expired
   ├──① 실패────────────────────► failed
   ├──75초 지남, 체인에 없음─────► expired
   ├──75초 지남, 체인에 있음─────► submitted → 위와 같은 길
   └──취소───────────────────────► cancelled
```

- `created`의 수명은 만들고 75초다. 거래의 블록해시 수명(`lastValidBlockHeight`)도 함께 저장한다.
- `submitted`의 결과를 못 봤으면(시간 초과, 응답 유실) 다음 조회 때 블록 높이를 먼저 읽고 서명 상태를 기록까지 찾는다.
  - 상태가 있으면 그대로 따른다(confirmed → ③ 검증).
  - 상태가 없고 블록 높이가 `lastValidBlockHeight`를 넘었을 때만 expired로 둔다. 그 전에는 submitted로 둔다.

## 두 번 결제를 막는 장치

같은 지갑·같은 상품의 열린 주문(`created`·`submitted`)은 하나뿐이다. D1 부분 유일 인덱스 `orders_one_open`이 막는다.
두 탭이 동시에 주문을 만들면 진 쪽은 이긴 주문을 받는다. 두 번째 요청에는 409 `open_order`와 함께 그 주문의 거래·금액·받는 사람이 간다. 그래서 다른 탭에서 사거나, 지갑 창에서 취소한 뒤 다시 확인을 눌러도 같은 주문에 서명한다.

제출은 한 번만 나간다. `created → submitted`가 UPDATE 한 줄이라, 확인 버튼을 두 번 눌러도 거래는 한 번 보낸다. 같은 서명을 다시 내면 다시 보내지 않고 같은 결과를 돌려준다.

30초 안에 확인이 안 돼도 "안 보냄"으로 보지 않는다. 30초는 블록해시 수명보다 짧아서, 거래가 아직 들어갈 수 있다. 주문은 submitted로 두고, 화면은 다시 결제 버튼 없이 상태 조회만 한다.

75초가 지난 `created` 주문은 expired로 두기 전에 그 서명을 기록까지 한 번 찾는다. 늦은 제출, 주문 조회, 같은 지갑의 다음 주문 만들기 세 곳에서 한다. 찾으면 submitted로 옮겨 정상 흐름을 탄다.
새 주문을 만들 때는 이 정리를 먼저 하고 보유 여부를 본다. 정리하다 paid가 되면 409 `owned`가 나가고 두 번째 주문은 생기지 않는다.

## 한도가 강제하는 것과 못 하는 것

하루 구매 한도는 **서버·화면 한도(온체인 강제 아님)**다. 화면의 확인 카드에도 이 꼬리표가 붙는다.

서버가 주문 거래를 만들기 전에 막는 것:

| 조건 | 응답 |
|---|---|
| 없는 상품, 판매 중이 아닌 상품 | 404 `no_product` |
| 이미 가진 상품(디지털 상품은 1회 구매. 주문 제작 이름 보이스는 주문마다 새로 만들어서 다시 살 수 있다) | 409 `owned` |
| 이름 보이스에 `personal {name, occasion, lang}`이 없거나 틀림 / 다른 상품에 `personal`을 보냄 | 400 `personal_required` · `name_invalid`(+`reason`) · `personal_invalid`(+`field`) / `personal_not_allowed` |
| 같은 지갑·상품의 열린 주문 | 409 `open_order` + 그 주문 |
| 이름 보이스: 오늘(KST 0시 이후) paid가 된 이름 보이스 주문(모든 지갑 합)이 하루 상한 `NAME_VOICE_PER_DAY`(기본 30) 이상 | 429 `name_voice_daily_limit` + `perDay` · `nextAt`(다음 KST 0시) |
| 오늘(KST 0시 이후) 만든 주문 중 paid 금액 + 열린 주문 금액 + 이번 금액 > 하루 한도 | 409 `over_limit`, `limitKind: 'server'` |
| tUSDC 잔액 < 가격 | 409 `insufficient` + 받기 안내 |
| 배분 규칙 위반 | 500 `split_invalid` |
| 플랫폼 지갑이 사려 함 | 409 `platform_wallet` |
| 로그인 쿠키 없음 | 401 `login_required` |
| 서버에 tUSDC mint 설정이 없음(배포 설정 문제) | 503 `not_configured` |
| devnet RPC가 잔액 조회나 블록해시에 답하지 않음 | 502 `rpc_unavailable` (주문은 만들지 않는다) |

못 하는 것:

- 한도는 체인 위의 권한이 아니다. 구매자 지갑은 Solive 밖에서 같은 tUSDC를 얼마든지 옮길 수 있다. 한도는 "Solive 서버가 그 이상은 주문 거래를 만들어 주지 않는다"는 뜻이다.
- 한도는 지갑마다 따로 센다. 지갑을 여러 개 쓰면 지갑마다 한도가 있다.
- 한도 확인과 주문 저장은 DB 트랜잭션 하나로 묶여 있지 않다. 같은 지갑이 다른 상품 두 개를 동시에 주문하면 둘 다 확인을 통과할 수 있다(코드를 읽고 판단한 것, 시험하지 않음).
- 한도를 바꾸는 화면이 없다. 기본값은 20 tUSDC이고 `PUT /api/me/limit`(0 초과 1000 tUSDC 이하)으로만 바꾼다.
- 이름 보이스 하루 상한도 서버 한도다. 이미 만들어 둔 서명 전 주문(위 `open_order`)은 상한 확인보다 먼저 돌려주므로 상한에 걸린 뒤에도 결제할 수 있고, 두 주문이 동시에 들어오면 하나 넘을 수 있다. paid가 된 주문의 목소리는 수와 상관없이 만든다.

체인이 보장하는 것:

- 한 거래 안의 이체는 모두 되거나 모두 안 된다(배분의 원자성).
- 구매자가 서명한 뒤에는 금액·받는 사람을 아무도 바꿀 수 없다. 바꾸면 서명이 깨진다.
- 이체 3개와 메모는 Explorer에서 누구나 볼 수 있다.

## 한계

1. **스스로 방송하는 지갑.** 보낸 거래가 `blockhash_not_found`로 거절되면 주문을 바로 expired로 둔다. 블록 높이로 다시 확인하지 않는다. 지금은 안전하다. 우리 지갑 계층은 `solana:signTransaction`만 쓰고, 서버가 보내지 않은 같은 바이트가 다른 길로 나가지 않기 때문이다. 서명하면서 직접 체인에 보내는 지갑을 받게 되면 이 자리에서 블록 높이 확인이 필요하다.
2. **화면이 가진 거래 바이트.** `created` 주문의 거래(플랫폼 서명 포함)는 화면에 있다. 누군가 그것을 서명해 Solive를 거치지 않고 직접 보낼 수 있다.
   - 75초가 지난 주문은 expired로 두기 전에 체인을 한 번 본다.
   - 그래도 남는 경우가 있다. 취소한 주문은 체인을 보지 않는다. 한 번 본 뒤에 블록해시 수명 안에서 늦게 들어간 거래도 놓친다. 이때 돈은 나갔는데 보관함에는 없다.
   - 고치려면 expired·cancelled 주문을 `lastValidBlockHeight`가 지날 때까지 한 번 더 보는 정리 작업이 필요하다. 만들지 않았다.
3. **preflight 거절 분류.** 잔액 부족(`insufficient`)과 플랫폼 SOL 부족(`platform_low_sol`)을 나누는 코드는 kit의 실제 오류 변환기로 만든 대역으로만 확인했다. 실제 노드가 그 경우에 주는 응답은 보지 못했다.
4. **실패 뒤 바로 새 주문.** preflight 거절(블록해시가 아직 살아 있음)이나 검증 실패 뒤에는 사용자가 바로 새 주문을 낼 수 있다. 실패한 주문의 바이트를 서버가 다시 보내는 길은 없다. 그런데 그 서명된 바이트가 블록해시 수명 안에 다른 길로 체인에 들어가면, 새 주문의 결제와 합쳐 같은 상품에 두 번 돈이 나간다. 앞의 결제는 주문이 failed라 보관함에 반영되지 않는다. 우리 화면과 지갑 계층은 그 바이트를 보내지 않는다(한계 1·2와 같은 조건).
5. **플랫폼 SOL.** 플랫폼이 모든 수수료와 받는 사람 토큰 계정 rent를 낸다. 자동 충전은 없다. 바닥나면 주문은 `platform_low_sol`, 받기는 `faucet_failed`가 된다. 방 화면은 `platform_low_sol`을 "Solive 쪽 문제(운영 지갑 SOL 부족)로 결제를 보내지 못했어요. test USDC는 나가지 않았어요. 잠시 뒤 다시 해 주세요."로 알리고, "다시 결제" 없이 닫기만 준다.
   - Task I9: 거래 2건(받기 + 구매)에 4.9926 → 4.9896 SOL.
   - Task 11: 이 작업의 거래 19건과 같은 시간 다른 작업의 거래 2건 동안 4.9964 → 4.9827 SOL.
6. **mint 권한.** tUSDC 발행 권한은 플랫폼 키에 있다. 그 키를 가진 사람은 tUSDC를 얼마든지 만들 수 있다. 시험 토큰이라 받아들인 설계다.
7. **환불.** devnet 시험 결제라 실제 환불 거래는 없다. 보관함의 전달 실패 안내에 환불 정책 문구가 있고, 원본 파일은 다시 받기로 다시 받는다.
8. **실제 확장 지갑.** Phantom 같은 실제 Wallet Standard 지갑으로는 결제를 시험하지 않았다. 데모 지갑과 가짜 Standard 지갑으로만 확인했다.

## devnet 서명

전체 기록은 [TEST-RESULTS.md](TEST-RESULTS.md)에 있다. 아래는 로컬 실행과 배포본(https://solive.pokkilab.workers.dev)의 거래다. 모두 devnet Explorer 링크다.

| 무엇 | 거래 |
|---|---|
| tUSDC mint 만들기 | [3be6…GAU8](https://explorer.solana.com/tx/3be6Ym2Tp5sQHshCETGuERoF84QsZebUBeg6BMTCFiX3YLXj56o7SNW8wpuusdAjbtJbLoe6Hipy2QTkzziFGAU8?cluster=devnet) |
| 서버 없이 직접 구매 10 tUSDC (7.00 / 2.50 / 0.50) | [2R7N…KDJA](https://explorer.solana.com/tx/2R7NbpW3GjXTSTe76BMHH9iaczZArDWB4QrHLT3XKgYaNMidPNMBJJtst96Srchqr73C56gWB5HjnryZoTGmKDJA?cluster=devnet) |
| 로컬 Worker 경유 보이스팩 10 tUSDC → paid | [884C…V8XS](https://explorer.solana.com/tx/884C4sW3im9koXqKwnNdJ3ZoDNNYoiLKs8NUVpr3NLyAJAZa3yCZZyfKTViMhV8wJVrTk71C1JyDjsy6sRDV8XS?cluster=devnet) |
| 방 화면 데모 지갑 test USDC 받기 +20 | [2eNo…qMfK](https://explorer.solana.com/tx/2eNoNhqk3APi29a9jXycJXetprg8EvXfGGfCQsGYPB2eK4qHnq3xUkWRkRLDQdR9ird6D7WuS9WsWFNsz5KNqMfK?cluster=devnet) |
| 방 화면 데모 지갑 보이스팩 10 tUSDC → paid | [5FNj…P1GS](https://explorer.solana.com/tx/5FNjhEerh7jYgDGKhr4rmfL777yEbVB3vtQQLYY1zYnpmH6VHd7B9PE3x1QdcCL4mWxoaeCASYL5ePq4ocsbP1GS?cluster=devnet) |
| 등록 캐릭터 받는 사람 토큰 계정 2개 | [3Sw9…mXLU](https://explorer.solana.com/tx/3Sw918UmGuXiVgWfN1nG8mNXA1FZCpkkELgj2bRTWNbQz53G7kPwZSbyVmbRweNs4mc7atmUr66jouf515BdmXLU?cluster=devnet) |
| 등록 캐릭터 '루멘' 이미지 세트 4 tUSDC → paid (2.80 / 1.00 / 0.20) | [23g5…dAKL](https://explorer.solana.com/tx/23g5eJVx4sZY6EGWkd1cFZDzRB6GUfpAmQAHhDQqeA4VUn1AG786Xm5jGFJFTwwf45HpiqRAJXftSnMr4KuydAKL?cluster=devnet) |
| 솔루미 배경화면 3 tUSDC → paid (2.10 / 0.75 / 0.15) | [2suW…wW1w](https://explorer.solana.com/tx/2suWyXL9uubRsHnLCjkEZxQQPwDamsvpCASo8RjzWdHB2YEMkeeQa8drKKiHT7ib2LuyNb1YGfxMW36fD2DSwW1w?cluster=devnet) |
| **배포본** 방 화면 데모 지갑 보이스팩 10 tUSDC → paid (7.00 / 2.50 / 0.50) | [3978…tR45](https://explorer.solana.com/tx/3978u1rGnSb5rTjocTEEAkyLr4Zv4cNK6Sc6KKD4spuM4Lq6g99FoXg2wbZSkTR1edsPH322HKxcDPpecgejtR45?cluster=devnet) |
| **배포본** 등록 캐릭터 '루멘' 이미지 세트 4 tUSDC → paid (2.80 / 1.00 / 0.20) | [5EER…3A8b](https://explorer.solana.com/tx/5EERFTSxnRjY3FY5pHDtPJMr4sSL1hzvj5bFg4mP8jCABm7AUE9e6kdYvUdSh7eKUNh6obHe2W6FeuLYcLgb3A8b?cluster=devnet) |
| **배포본** 솔루미 배경화면 3 tUSDC → paid (2.10 / 0.75 / 0.15) | [2NQF…WQKr](https://explorer.solana.com/tx/2NQFXhZee7qvKPYP4m6Ptqaca5ZCENnyLTR1Sa9i8Uz1jos2m4TZGNPYwK4JBE4Fy9y96sUuiaJ9CQqNyr1mWQKr?cluster=devnet) |
