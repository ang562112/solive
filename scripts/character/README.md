# 솔루미 그림·움직임 묶음 (Task 6, 2026-12-07)

원화 `docs/ref/solumi-fullbody.webp` 에서 만든 상반신 컷 14장 + manifest. 아키(`agent-id-lounge/character/`)와 같은 방식이고, Task 6 때 엔진은 라운지 `tk-avatar.js` + `tk-puppet.js`(그물망 휨)였다.

> 움직임은 Task VB(2026-12-08)부터 대기 컷을 층으로 나눈 부품 아틀라스(`public/img/solumi/upper_body.webp` + manifest `torsoRig`, `src/web/avatar/tk-torso.js`, [docs/REUSE.md](../../docs/REUSE.md) 1-3절)다. 방 층은 움직이지 않고 몸통·머리·옆머리 다발만 움직인다. 아래 그물망·포즈 설명은 Task 6 당시 기록이다(컷 그림과 만드는 순서는 지금도 같다).

## 만드는 순서

| 단계 | 명령 | 결과 |
|---|---|---|
| 1. 대기 컷 후보 3장 | `REF="docs/ref/solumi-fullbody.webp scripts/character/ref/solumi-upper.png" scripts/character/src/gen.sh idle-a idle-b idle-c` | `raw/idle-{a,b,c}.png` (1254 정사각) → `idle-a` 를 골라 `raw/idle.png` 로 복사 |
| 2. 고친 컷 13장 + 방 | `scripts/character/src/gen.sh speaking_a speaking_i speaking_u speaking_e speaking_o speaking_m blink happy surprised listening thinking hello thanks room-a room-b` | `raw/<이름>.png` (방은 1672×941) |
| 3. 웹용 | `node scripts/character/build-assets.mjs` | `public/img/solumi/*.jpg` 1024 + `manifest.json` + `face.png`·`face-128.png` |
| 4. 방·OG | `node scripts/character/make-brand.mjs` | `public/img/solumi/room.jpg` 1920×1080, `public/img/brand/og.png` 1200×630 |
| 5. 확인 | `node scripts/character/preview/capture.mjs` · `node --test scripts/character/assets.test.mjs` | `docs/screens/solumi-*.png`, 패치 픽셀 비교 결과(JSON) |

- `gen.sh`: Codex image_gen(구독, 0원), 3장씩 동시, 한 장 약 1분. `idle*` 은 `common-new.txt`(원화를 보고 새로 그림), `room*` 은 `room.txt` 만, 나머지는 `common-edit.txt`(대기 컷을 고침) + `<이름>.txt`. 기록은 `$LOGS`(기본 임시 폴더).
- `ref/solumi-upper.png` = 원화 상반신 확대: `ffmpeg -i docs/ref/solumi-fullbody.webp -vf "crop=560:560:232:20,scale=1120:1120:flags=lanczos" scripts/character/ref/solumi-upper.png`. 얼굴을 원화에 더 가깝게 그리라고 원화와 같이 넣는다.
- 고른 컷: 대기 `idle-a`(원화처럼 앞머리 한 가닥이 왼눈을 지나고, 코르셋까지 디자인이 다 나옴), 방 `room-b`(선반·창문·램프, 가운데가 비고 어두움). 나머지는 고르고 남은 후보다.
- 로고 `public/img/brand/star.svg` 는 손으로 쓴 SVG(4각 별 금색 #D8B878 + 라벤더 반짝임 + "Solive" 글자, 글꼴은 Cormorant Garamond → Hoefler Text → Baskerville → Georgia 순).

## 구도 자르기

지시문은 "눈 37% · 입 50%" 였지만 그림 모델은 눈 31.7% · 입 41% 로 그렸다(아키도 지시와 달리 40%·51% 로 나왔다).
`build-assets.mjs` 의 `CROP` 이 모든 컷을 같은 정사각(원본 1254 의 (142, 24) 부터 1006)으로 잘라 눈 37.2% · 입 48.6% 로 맞춘다. 정수리는 그림 안에 남는다.
`raw/` 는 자르지 않은 원본이라 코르셋까지 보인다 — 상품 그림(Task 7)의 참고 그림으로는 `raw/idle.png` 가 낫다.

## 컷과 역할 (manifest.frames)

| 컷 | 역할 | 쓰는 법 |
|---|---|---|
| `idle` | base | 바탕. 아틀라스를 받기 전·동작 줄이기에서는 이 한 장에 입·눈 패치를 얹는다. 움직임(숨·고개·머리카락)은 부품 아틀라스가 한다(Task 6 때는 이 그림을 그물망으로 휘었다) |
| `speaking_a/i/u/e/o/m` | viseme | 입 패치(여섯 입모양의 달라진 곳을 합친 마스크 하나) |
| `blink` | eyes | 눈꺼풀 패치(눈마다 타원 하나 — `regions.lids`) |
| `happy`, `surprised` | pose + `speakingExpression` | 반응 표정: 손 없이 눈·눈썹·입만 바꾼 컷. 말하는 얼굴에 바로 얹는다. 웃을 때 '아·에', 놀랐을 때 '오·우'는 그 표정의 입(`reactionVisemes`) |
| `listening`, `thinking` | pose | 화면에서 쓰지 않음(리그 안 기울임·시선) — 배경 고정 묶음(`torsoRig.fixedRoom`)이라 받지도 않는다. 듣기는 몸을 기울이고, 생각은 고개를 갸웃하고 시선을 옮긴다 |
| `hello` | pose | 화면에서 쓰지 않음(리그 안 몸짓) — 그림은 입장 인사(손 흔들기)지만, 화면에서는 손 없이 끄덕 + 웃는 얼굴(`torsoRig.gestures`) |
| `thanks` | pose | 화면에서 쓰지 않음(리그 안 몸짓) — 그림은 두 손을 가슴 앞에 모으고 눈웃음·고개 16px 숙임이지만, 화면에서는 손 없이 숙임 + 웃는 얼굴 + 눈 감기 |

- 입·눈·반응 컷은 "대기 컷과 정말 달라진 곳"만 남기고 나머지는 대기 컷 픽셀이다(앞머리 일렁임 방지). 얼굴이 대기 컷과 1px(절반 해상도) 넘게 어긋나면 `build-assets.mjs` 가 멈춘다 — 그 컷을 다시 그린다.
- 반응 표정의 입 마스크는 여섯 입모양 마스크와 합친다(놀란 '오' 입 양옆에 대기 컷 입꼬리 선이 남던 것을 고침).
- `manifest.puppet`: 대기 컷을 격자로 잰 그물망 설정(목 축·턱·어깨·얼굴 범위·옆머리 범위·눈동자 자리·터치 잣대). 솔루미는 더듬이·흔들리는 리본이 없어 `ahoge`·`ribbon` 무게가 0 이 되게 둔다. 그림을 다시 그리면 다시 잰다. 지금 엔진은 이 중 `eyes`(눈동자 자리)·`marks`(얼굴 잣대)만 읽는다 — 그물망 값은 Task 6 기록이다.

## 엔진에 붙일 때 (Task 9)

- 지금 `src/web/avatar/tk-avatar.js` 는 솔루미를 그물망 목록(`PUPPET_ART = new Set(['/img/aki/'])`)에 넣지 않는다. 솔루미는 `TORSO_ART`·manifest `torsoRig` 로 부품 아틀라스 경로를 탄다 — 숨·무게 이동·고개 기울기·끄덕·옆머리 휨, 방은 고정(Task VB). 아틀라스를 못 받으면(saveData·실패) 대기 컷 한 장 + 입·눈 패치다(몸·고개는 움직이지 않는다).
- Task 6 때는 `PUPPET_ART` 에 `/img/solumi/` 를 넣어 WebGL 그물망으로 휘었다. 미리보기 복사본(`preview/js/tk-avatar.js`)은 그때 그대로(그 한 줄만 바꾼 판)라 지금도 그물망으로 움직인다.
- (Task 6 때) `tk-puppet.js` 의 `gesture()` 에는 `thanks` 몸짓이 없다(그림 자체가 숙인 자세라 크로스페이드만 한다).

## 미리보기

- `node scripts/character/preview/serve.mjs` → 찍힌 주소 `/?debug` (빈 포트를 고른다). 버튼으로 포즈·표정·입모양, `window.__stageAvatar`·`window.__preview`.
- `capture.mjs` 는 시선·흔들림을 멈추고 2D 원본 캔버스를 대기 상태와 픽셀로 비교한다: 정해진 타원 밖에서 바뀐 픽셀 수(`outside`)와 페더 띠의 최대 차이(`ringMax`) — 둘 다 작아야 패치가 튀지 않는다.
