# 가져온 코드와 새로 만든 범위

Solive는 새 폴더에서 만들었다. 다른 프로젝트의 파일은 복사만 했고 원본은 고치지 않았다. 여기 있는 복사본은 Solive 것이라 고쳐 써도 된다.

> 해커톤의 기존 작업 재사용 규칙에 비춰 판단할 수 있도록, 가져온 것과 새로 만든 것을 나눠 적었다.

| 출처 | 무엇 |
|---|---|
| Pokki Lounge 아바타 엔진 (`td-wt-aki/public/js/`) | 캐릭터 엔진 `tk-*.js` 6개 |
| Pokki Lounge 캐릭터 '타카키' 자연 모션 (`td-wt-takaki` 커밋 `f4c9de6`·`d4bf941`) | 숨 리듬 `breath-cycle.js`, 엔진에 얹은 모션 부분(1-1절) |
| 라운지 캐릭터 '아키' 그림 파이프라인 (`agent-id-lounge/character/`) | 그림 생성 스크립트·지시문 틀·`build-assets.mjs` |
| TAP Lounge × HSK 데모 사이트 (`tap-lounge-hsk/site/`) | 대화 스트림 함수, 하루 상한·방문자 해시, esbuild 설정 |

## 1. 캐릭터 엔진 — `src/web/avatar/tk-*.js`

원본은 `td-wt-aki/public/js/`(2026-12-07)다. 파일 단위로 복사했다. 여섯 파일 사이의 import는 원래 상대 경로(`./tk-*.js`)라 바꾸지 않았다. `tk-avatar.js`·`tk-visemes.js` 머리 주석에 따르면 이 두 파일은 그 전에 타카키 앱에서 라운지로 옮겨진 것이다.
`src/web/avatar/renderer.js`(새로 씀)가 이 엔진을 방의 렌더러 인터페이스(`createRenderer`) 뒤에 둔다.

| 파일 | sha256 앞 12자 원본 / 처음 복사본 | 바꾼 곳 |
|---|---|---|
| `tk-avatar.js` | `3af65ba4e9d8` / `b84d6dc01113` | 2줄(아래), 그 뒤 1-1절 모션 · 1-2절 입·눈 |
| `tk-visemes.js` | `40aff97c1b91` / 같음 | 없음 |
| `tk-head-turn.js` | `b1748ba71f59` / 같음 | 없음 |
| `tk-torso.js` | `9fed5eb2b246` / 같음 | 1-3절 행렬·층 순서·다발 띠 |
| `tk-gaze.js` | `ac831c40434b` / 같음 | 1-1절 고개 스프링 · 1-2절 고개 몫 |
| `tk-puppet.js` | `e7d41d4b09ac` / 같음 | 1-1절 웃음 갸웃 1줄 · 1-2절 쉬는 흔들림 |

`tk-avatar.js`에서 처음 바꾼 2줄:

1. 1번째 줄에 출처 주석(어디서 복사했는지, 무엇을 바꿨는지, 이 문서 위치).
2. `PUPPET_ART`: `new Set(['/img/aki/'])` → `new Set(['/img/aki/', '/img/solumi/'])`. 솔루미 그림 묶음(`public/img/solumi/`, `manifest.puppet`)도 WebGL 그물망(고개·머리카락 움직임)을 쓰게 했다. 처음 복사 때의 기록이다 — Task VB(12-08)에서 솔루미를 이 목록에서 다시 빼고 부품 경로로 바꿨다(1-3절). 지금 목록은 원본과 같은 `['/img/aki/']`다.

같은 여섯 파일의 두 번째 복사본이 `scripts/character/preview/js/`에 있다(그림을 만들 때 미리 보는 용도). 바꾼 곳은 `tk-avatar.js`의 같은 두 줄뿐이고 나머지 다섯은 원본과 바이트가 같다. 1-1절의 모션은 이 미리 보기 복사본에는 넣지 않았다.

가져오지 않은 것: 라운지의 대화·목소리·페이지 코드, 라운지 캐릭터(타카키 등)의 그림. 방의 말하기 순서(`src/web/room/speech.js`), 마이크(`mic.js`), 대화 스트림 읽기(`chat.js`), 결제 카드(`checkout.js`), 상품 카드(`cards.js`)는 Solive용으로 새로 썼다.

### 1-1. 타카키 자연 모션 (2026-12-07)

라운지 캐릭터 타카키(`td-wt-takaki`, 브랜치 feat/takaki-voice)에 넣은 자연 모션을 솔루미 엔진으로 옮겼다. 원본은 커밋에서 읽었다(`git show f4c9de6:…`, `git show d4bf941:…`). 타카키 쪽 작업 트리는 건드리지 않았다.
이때 솔루미는 그림 한 장을 WebGL 그물망으로 휘었다(`tk-puppet.js`, Task VB 전). 그래서 아키 복사본의 그물망 지원은 그대로 두고 움직임 값을 내는 부분만 얹었다. 그물망은 이 값에 원래대로 1.35배(`manifest.puppet.gain`)를 곱해 썼다. 지금 솔루미는 같은 움직임 값을 부품 아틀라스에 쓴다(1-3절).

| Solive 파일 | 원본(타카키 커밋:경로) | 옮긴 것 |
|---|---|---|
| `src/web/avatar/breath-cycle.js` (새 파일) | `d4bf941:public/js/breath-cycle.js` (sha256 `ac3645c53945`) | 그대로 복사(1번째 줄 출처 주석만 더함). 들숨 40 · 날숨 48 · 멈춤 12, 얕은 숨 4~7번에 한 번 깊은 숨, 말할 때 얕게 |
| `src/web/avatar/tk-avatar.js` | `f4c9de6`·`d4bf941:public/js/tk-avatar.js` | 숨을 `BreathCycle`로(예전 사인파 두 개), 쉬는 고개 미세 흔들림(합쳐 0.3° 안), 깜박임(표정 바뀔 때 · 시선 옮길 때 35% · 간격 1.8~6.4초), `EXPR_VARIANTS` 감정별 고개 몸짓(처음 0번, 그다음은 바로 전과 다른 것), 끄덕임 모양 `nodShape`(내려갈 때 0.31초 · 올라올 때 0.43초), 끄덕임 크기 0.66~0.94, 고개 기울기 스프링 |
| `src/web/avatar/tk-gaze.js` | `d4bf941:public/js/tk-gaze.js` | 고개가 눈을 따라가는 감쇠 스프링(`HEAD`·`springStep`) |
| `src/web/avatar/tk-puppet.js` | (Solive에서 고침) | 그물망의 웃음 갸웃을 몸짓 0번일 때만(1·2번은 위 변형이 대신) |
| `src/web/room/speech.js` | `f4c9de6:public/js/tk-audio.js` `FACE_LEAD` · `tk-voice.js` `leadFace`의 생각 | 답의 기분(`[[mood:…]]`)을 문장이 들리기 0.15초 먼저 얼굴에 준다(`face(mood)` → `onFace`). 코드는 Solive 말하기 순서에 맞춰 새로 썼다 |

옮기지 않은 것: 손 들어 보여 주기(팔 `tk-arm.js`, 홀로그램, `present*` 자세, `look`·`release`, 끄덕임을 줄이는 `nodGain`, `tk-torso.js`의 `bodyMatrix` — 이것은 Task VB가 솔루미용으로 새로 썼다, 1-3절), 차트 쪽 고개 돌리기(`d4bf941`의 `tk-head-turn.js` 섞는 구간 · `MORPH_TURN_MS`, `fdc9921`) — 솔루미는 차트 곁눈질과 촬영 고개 컷이 없다. 메시 아바타(`?avatar=mesh`)도 범위 밖이다.

### 1-2. 입·눈 두 겹 없애기 (2026-12-08, Task M2 — Solive에서 새로 씀)

입은 투명도로 벌리지 않고 그림 한 장을 골라 그 프레임에 바꿔 끼운다(`src/web/avatar/tk-mouth.js` 새 파일: 다문 입 / 작은 입 i·e·u / 큰 입 a·o, 한 장 66ms 이상 · ㅁ 50ms, 크게/작게 문턱 둘, 소리 40ms 앞 읽기). 예전 측정: 말하는 프레임의 77%에서 입 두 장이 함께 보였다 → 0%.
깜박임은 감은 그림을 0.11초 그대로 보이고, 표정의 눈은 그 감긴 동안 바꾼다(못 가리면 40ms). 보이는 표정은 0.7초 안에 다시 바뀌지 않는다(`tk-avatar.js` `updateFace`). 깜박임 겹침 프레임 4.3% → 0%.
고개는 시선의 38%만 따라가고(`tk-gaze.js` `HEAD_SHARE`), 쉬는 그물망 흔들림(`tk-puppet.js` idleA)은 절반으로 줄였다. 그림 파일과 manifest는 바꾸지 않았다. 시험: `test/avatar-mouth.test.mjs`.

### 1-3. 솔루미 부품(torso) 경로 — 배경 고정 (2026-12-08, Task VB)

솔루미를 그물망(`PUPPET_ART`)에서 빼고 타카키식 부품 아틀라스로 그린다(`public/img/solumi/upper_body.webp` + `manifest.torsoRig`). 방(room) 층은 변환 없이 그려서 창문이 0 px 움직인다(VB 전 그물망: 12초 재생에서 최대 17.4 px). 그물망 코드(`tk-puppet.js`)는 복사본에 그대로 남아 있지만, 지금 Solive에서 쓰는 캐릭터는 없다(등록 캐릭터는 그림 1장 `static`).
`tk-torso.js`: 피벗·원화 크기·px 배율을 manifest(`pivots`·`size`·`gain`)에서 읽는다(없으면 타카키 값, 타카키 호출은 한 자리도 안 바뀜). `order`대로 그리고, 머리카락 다발은 띠 16개로 위는 머리·아래는 몸통 행렬을 섞은 뒤 `hairCurves`로 휜다. 표정 패치는 head 층의 불투명한 안쪽에만 그린다(반투명 턱선·머리끝은 head 층 그대로 — 쉬는 자세 = 원화, 최대 차 2). 고개 기울기·머리 이동·다발 끝에는 `limits` 상한(실제 범위 × 1.5)이 있다. 아틀라스는 V-A 판(`e9547ac3`)에서 앞 다발 밑에 숨은 torso 채움의 자주 점·다발 틈의 외딴 점만 지운 판이다(`e7b1c817`, 쉬는 합성 차 ≤ 0.5).
인사·감사는 원화 전체를 바꾸는 컷 대신 리그 안 몸짓(끄덕·숙임 + 웃는 표정, 손 없음)으로 한다(`torsoRig.gestures`). 동작 줄이기와 아틀라스를 받기 전에는 쉬는 그림 한 장 + 표정 패치다. 아틀라스가 말하는 도중에 오면 말이 끝난 조용한 프레임에 리그로 넘어간다(`adoptTorso`, 섞는 220ms 동안 굳은 입·눈이 비치지 않게, 최대 15초 기다림). 아틀라스는 `createImageBitmap`으로 받아 메인 스레드 밖에서 디코드하고, 넘어가기 전 프레임들에 head 가면·GPU 올리기를 한 단계씩 해 둔다(`TorsoRig.warm`). 섞기 시계는 첫 리그 프레임을 그린 뒤부터 센다(맥 헤드리스 Chrome에서 첫 리그 프레임 앞 rAF 틈 130~200 ms → 7~32 ms, 섞기 프레임 1~7장 → 13~14장). 시험: `test/avatar-torso.test.mjs`.

## 2. 그림 파이프라인 — `scripts/character/`

라운지 캐릭터 '아키'를 만든 방식(`agent-id-lounge/character/`)을 옮겨 솔루미용으로 고쳤다.

| 파일 | 원본 | 바꾼 것 |
|---|---|---|
| `scripts/character/src/gen.sh` | `agent-id-lounge/character/src/gen.sh` | 참고 그림 여러 장, 컷 이름별 지시문 선택, 방 배경 컷 |
| `scripts/character/src/common-new.txt` · `common-edit.txt` | 같은 폴더의 같은 이름 | 솔루미 원화 디자인(머리·눈·머리핀·의상)으로 다시 씀 |
| `scripts/character/build-assets.mjs` | `agent-id-lounge/character/build-assets.mjs` | 손바닥 홀로그램 자세 제거, 원본 크기 확인, 구도 자르기, 웃음·놀람 반응 표정의 입 마스크 |

그림 자체는 새로 만들었다. 사용자가 준 원화(저장소에는 넣지 않음)를 참고로 Codex 이미지 생성으로 14컷과 방 배경을 그렸다. 라운지 캐릭터 그림은 쓰지 않았다. 솔루미가 움직일 때 쓰는 부품 아틀라스(`public/img/solumi/upper_body.webp`)는 그중 대기 컷을 층으로 나눈 것이다(1-3절).
`scripts/products/gen.sh`(상품 그림)는 위 `gen.sh`와 같은 방식으로 새로 쓴 파일이다.

## 3. 대화 스트림과 하루 상한 — `src/worker/chat.js`, `src/worker/usage.js`

원본은 `tap-lounge-hsk/site/src/chat.js`(sha256 앞 12자 `903c4f23d011`, 2026-12-07에 읽음)다. 함수 단위로 복사했다.

| 함수 | 복사본 | 바꾼 것 |
|---|---|---|
| `sseText` | `src/worker/chat.js` | 끝나면 읽기를 취소한다(방문자가 떠나면 모델 응답을 놓아 준다). 스트림 오류 종류를 로그에 남긴다 |
| `replyStream` | `src/worker/chat.js` | 바이트 대신 글자를 내보낸다(그 사이에 `cardFilter`를 둔다). 언어·끝난 방식을 받는다. 사과 문장은 Solive의 한·영·일 표다. 첫 글자 전에 끊기면 사과로 답하고 횟수를 돌려준다 |
| `readMessages` | `src/worker/chat.js` | Solive 본문 형식(`{role, text}`). 지갑·시세·주문 카드는 없다. 이전 답의 표시를 지운다. 새 사용자 말만 500자 넘으면 413이다 |
| `countMessage` | `src/worker/usage.js` `countDaily` | 아무 키·아무 상한에 쓰도록 일반화했다. 거절된 사용은 세지 않는다 |
| `visitorNet` + 방문자 해시 | `src/worker/usage.js` `visitorNet`, `visitorKey` | 그대로 옮겼다. 대화·목소리가 `visitorKey(cf-connecting-ip, {day, salt: IP_SALT})`로 부른다 |

가져오지 않은 것: HSK 에이전트 프롬프트(`AGENT`, `buildSystem`), 시세·지갑 읽기, 주문 꼬리표.
`buildSystem`(D1의 캐릭터·상품으로 만듦), `cardFilter`, 대화 기록, `src/worker/voice.js` 전체(ElevenLabs 받아쓰기·목소리)는 Solive용으로 새로 썼다.

## 4. 빌드 설정과 규칙

- `build.mjs`: HSK 데모의 `tap-lounge-hsk/site/build.mjs`와 같은 esbuild 설정(esm, es2022, minify, 법적 주석 없음)이다. 입구·출구 경로를 바꾸고, 공백·한글 폴더에서도 되도록 `fileURLToPath`를 쓴다.
- 같은 출처에서 온 쓰기만 받는 규칙(`src/worker/http.js` `sameOrigin`)과 `usage` 표 모양은 HSK 데모와 같다. 코드는 Solive에서 새로 썼다.

## 5. 가져온 것이 아닌 자산

- 목소리: 라운지 캐릭터에 쓰던 ElevenLabs 목소리 ID를 솔루미 목소리로 쓴다(사용자 지시, [DESIGN.md](DESIGN.md) §6). ElevenLabs 목소리 칸이 차 있어 새 목소리는 만들지 않았다.
- 음성팩 3종(대사 15개)은 그 목소리로 새로 만들었다(`scripts/voicepack.mjs`). 이름 보이스는 주문마다 그 목소리로 새로 만든다.
- 배경화면·컬렉션 그림은 Codex 이미지 생성으로 새로 그렸다(`scripts/products/`).
- 별 로고(`public/img/brand/star.svg`)는 손으로 쓴 SVG다.

## 새로 만든 범위

위 표에 없는 코드는 모두 Solive를 위해 새로 썼다.

- **결제:** 거래 만들기·서명 확인·전송(`src/worker/solana/pay.js`), 체인 검증(`verify.js`), devnet 설정(`config.js`), 주문 상태 기계(`src/worker/orders.js`), 받기(`faucet.js`).
- **서버:** 로그인·세션(`session.js`), 보관함·파일(`collection.js`), Creator Studio·등록 마법사 서버(`studio.js`), D1 접근(`db.js`), 라우터(`index.js`), D1 스키마(`migrations/`), 시드(`seed/`).
- **화면:** 앱 틀·머리줄(`src/web/main.js`), 라우터, 화면 도우미, API 클라이언트, 지갑(데모 지갑·Wallet Standard·허브), 6개 페이지, 방 부품, 렌더러 인터페이스, 3개 언어 문구, 페이지 CSS.
- **스크립트:** `devnet-setup`, `seed-sql`, `put-files`, `e2e-pay`, `dev-rpc-proxy`, `voicepack`, `scripts/products/*`, `scripts/character/make-brand.mjs`.
- **시험:** `test/` 단위 시험과 `test/e2e/` 브라우저 시험, 대역 API.
