# 해커톤 지원서 초안

2026 부산 블록체인 해커톤 Track 02 Solana Venture. 제출 양식이 아직 정해지지 않아 길이별로 써 둔다.
글자 수는 공백을 포함해 2026-12-07에 잰 값이다(문장을 고치면 다시 잰다). 거래 숫자(수수료·시간)는 devnet 측정값이고, 근거는 [TEST-RESULTS.md](TEST-RESULTS.md)·[PAYMENTS.md](PAYMENTS.md)에 있다.

## 한 줄 소개

- ko: 캐릭터가 팬과 대화하며 디지털 굿즈를 팔고, 결제 한 번이 Solana 거래 하나로 창작자들에게 나뉘는 플랫폼  (61자)
- en: Characters talk with fans and sell digital goods; each payment is split among the creators in one Solana transaction.  (117 chars)

## 150자

**ko** · 105자 / 150

Solive는 캐릭터 IP를 대화하고 파는 AI 캐릭터로 바꾼다. 팬이 한·영·일로 말을 걸다 상품을 사면, Solana 거래 하나가 원작자 70%, 제작자 25%, 플랫폼 5%로 나눈다.

**en** · 148 chars / 150

Solive turns a character IP into an AI character that talks and sells. One Solana transaction splits each sale: 70% creator, 25% voice, 5% platform.

## 300자

**ko** · 228자 / 300

Solive는 캐릭터 IP를 팬과 대화하고 디지털 굿즈를 파는 AI 캐릭터로 바꾸는 플랫폼이다. 팬은 캐릭터 방에서 한·영·일로 말로 대화하고, 대화 중에 나온 상품 카드로 산다. 결제는 Solana devnet 거래 하나 안에서 원작자 70%, 음성·콘텐츠 제작자 25%, 플랫폼 5%로 나뉜다. 서버가 체인에서 다시 확인한 뒤에만 구매가 끝난다. 창작자는 마법사로 자기 캐릭터를 올려 같은 방식으로 판다.

**en** · 279 chars / 300

Solive turns a character IP into an AI character that talks with fans and sells digital goods. Fans speak Korean, English or Japanese and buy from cards in the chat. One Solana devnet transaction splits each payment 70/25/5 among the original creator, voice creator and platform.

## 600자

**ko** · 428자 / 600

좋은 캐릭터가 있어도 중소 창작자가 해외 팬을 만나고, 직접 팔고, 함께 만든 사람과 수익을 나누기는 어렵다. Solive는 캐릭터 IP를 대화하고 파는 AI 캐릭터로 바꾼다. 첫 캐릭터 솔루미는 2D 원화 애니메이션으로 움직이고(Live2D 아님), 팬과 한·영·일로 말로 대화하다 그 캐릭터의 상품만 카드로 보여 준다. 팬이 지갑에서 승인하면 서버가 만든 Solana 거래 하나가 원작자 70%, 음성·콘텐츠 제작자 25%, 플랫폼 5%로 바로 나눈다. 서버는 체인에서 거래를 다시 읽어 토큰·금액·받는 사람·메모를 확인한 뒤에만 구매 완료를 띄운다. 산 지갑만 보관함에서 원본 파일을 받는다. 창작자는 Creator Studio에서 정산 내역과 거래 링크를 보고, 등록 마법사로 새 캐릭터를 올려 같은 방식으로 판다. 지금은 devnet 시험 토큰으로만 돈다.

**en** · 589 chars / 600

Small creators struggle to reach fans abroad, sell directly and share revenue. Solive turns a character IP into an AI character that talks and sells. Our first character, Solumi, is 2D illustrated animation (not Live2D). She talks by voice in Korean, English or Japanese and shows her own products as cards. When a fan approves in the wallet, one Solana transaction splits the payment 70/25/5 among the original creator, voice creator and platform. The server checks it on chain before showing "purchased". Creators see payouts in the Studio and add new characters. Devnet test token only.

## 문제

- 중소 창작자와 콘텐츠 기업은 해외 팬과 직접 대화할 창구가 적다.
- 디지털 굿즈를 직접 팔려면 결제·전달·정산을 따로 갖춰야 한다.
- 여러 사람이 함께 만든 IP는 수익을 나누고 그 기록을 서로 확인하기 어렵다.

## 해결

- 캐릭터 방: 받아쓰기 → 대화 모델 → 목소리. 캐릭터는 사용자가 쓴 언어(한·영·일)로 답하고, 그 캐릭터의 판매 중 상품만 카드로 낸다.
- 결제: 확인 카드에 받는 사람별 금액이 먼저 나온다. 사용자가 지갑에서 승인한다.
- 보관함: 산 지갑만 원본 파일을 받는다. 영수증은 Explorer 링크다.
- Creator Studio와 등록 마법사: 캐릭터·상품·가격·공동 제작자 몫을 정하고 판매와 정산을 본다.

## Solana를 쓰는 방식

- 토큰: Solive가 devnet에 만든 SPL 시험 토큰 `test USDC · devnet`(소수점 6자리).
- 거래: 서버가 만들고 플랫폼이 수수료를 낸다. 받는 사람마다 `transferChecked` 하나, 마지막에 SPL Memo `solive:<주문 id>`. 구매자 지갑은 서명만 한다.
- 배분: 정산 프로그램 없이 한 거래 안의 이체 여러 개로 나눈다. 이체는 모두 되거나 모두 안 된다.
- 검증: 서버가 `getTransaction`으로 다시 읽어 토큰·출발 계정·받는 계정·금액·구매자 서명·메모를 확인한다. 맞지 않으면 paid가 아니다.
- 측정: 받는 사람 3명 + 메모 거래 하나의 수수료 10000 lamports(서버 없이 직접 보낸 시험 거래 2R7N, 주문과 같은 구조). 로컬 Worker로 보낸 주문이 제출 1.5초 뒤 paid.
- 구현하지 않은 것: 메인넷 결제, 온체인 구매 한도(한도는 서버·화면 한도다), NFT.

## 링크

- 데모: https://solive.pokkilab.workers.dev (devnet. 배포본 결제 예: 솔루미 보이스팩 10 tUSDC → paid [3978…tR45](https://explorer.solana.com/tx/3978u1rGnSb5rTjocTEEAkyLr4Zv4cNK6Sc6KKD4spuM4Lq6g99FoXg2wbZSkTR1edsPH322HKxcDPpecgejtR45?cluster=devnet))
- 데모 영상: 사용자가 넣는다.
- 소스 저장소: 공개 여부는 사용자가 정한다.
- devnet 거래 예: [884C…V8XS](https://explorer.solana.com/tx/884C4sW3im9koXqKwnNdJ3ZoDNNYoiLKs8NUVpr3NLyAJAZa3yCZZyfKTViMhV8wJVrTk71C1JyDjsy6sRDV8XS?cluster=devnet) (로컬 Worker를 거친 솔루미 겨울 보이스팩 주문, 10 tUSDC → 7.00 / 2.50 / 0.50)

## 팀

사용자가 채운다(이름, 역할, 연락처).
