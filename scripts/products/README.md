# 솔루미 상품 실물 콘텐츠 (Task 7, 2026-12-07)

상품 3개의 유료 원본(13개 파일)과 공개 미리보기 4개. 원본은 `assets-private/`(git 제외, R12)에만 있고 KV `FILES` 에 `files/<productId>/<name>` 로 올린다.

## 만드는 순서

| 단계 | 명령 | 결과 |
|---|---|---|
| 1. 음성 6개 | `node scripts/voicepack.mjs` | `assets-private/solumi_winter_voice/{ko,en,ja}-{1,2}.mp3` + 길이 표 + 미리듣기 |
| 2. 그림 7장 | `scripts/products/gen.sh wallpaper-desktop wallpaper-phone voice-cover collection-01 collection-02 collection-03 collection-04` | `assets-private/_raw/<id>.png` |
| 3. 메시지 카드 | `node scripts/products/message-card.mjs` | `assets-private/solumi_collection/message.png` 1200×1600 |
| 4. 원본·미리보기 | `~/.hermes/hermes-agent/venv/bin/python -I scripts/products/build-images.py` | 배경화면 2장, 컬렉션 01~04, `public/img/products/*.jpg` |
| 5. KV | `node scripts/put-files.mjs --local` (배포 때만 `--remote`) | `files/<productId>/<name>` 13개 |
| 6. 확인 | `node --test test/products-files.test.mjs` | 원본·미리보기·KV 계획 |

- 음성: ElevenLabs `eleven_v3`(안정도 0.5), 목소리 = `ELEVENLABS_VOICE_ID`. 이미 있는 파일은 건너뛴다(`--force` 로 다시). 키 값은 출력하지 않는다.
- 그림: Codex image_gen(구독, 0원), 3장씩 동시, 한 장 약 1분. 참고 그림 = 대기 컷 원본 `scripts/character/raw/idle.png` + 원화 `docs/ref/solumi-fullbody.webp`. 프롬프트 = `prompts/common.txt` + `prompts/<id>.txt`.
- `put-files.mjs --local` 은 `.wrangler/state-4400`(4400 `wrangler dev` 저장소)에 쓴다. 다른 포트 저장소는 `--persist-to .wrangler/state-4401`. 파일이 하나라도 없으면 아무것도 올리지 않는다. 값마다 메타데이터 `{"contentType": ...}` 를 붙인다.

## 해상도: 생성 해상도 → 업스케일

| 파일 | 생성 해상도 | 처리 | 최종 |
|---|---|---|---|
| `desktop-2560x1440.jpg` | 1672×941 | 16:9 로 자름(1672×940) → **Lanczos ×1.53** | 2560×1440 |
| `phone-1440x3120.jpg` | 841×1870 | 9:19.5 로 위아래 자름(841×1822) → **Lanczos ×1.71** | 1440×3120 |
| `01~04.jpg` | 1024×1536 | 업스케일 없음 | 1024×1536 |
| `message.png` | HTML → 헤드리스 Chrome | — | 1200×1600 |

배경화면은 생성 해상도를 키운 것이라 원래 그린 2560·3120 픽셀만큼 세밀하지 않다. JPEG 품질 92, 4:4:4.

## 미리보기 (public/img/products/)

| 파일 | 내용 | 시드 |
|---|---|---|
| `solumi_winter_voice-preview.mp3` | `ko-1` 을 모노 64 kbps + 끝 0.4초 페이드로 다시 인코딩(무료 미리듣기 1개) | 음성팩 `preview_url` |
| `solumi_winter_voice.jpg` | 음성팩 카드 그림 640×640 (`voice-cover`, 판매 원본 아님) | — |
| `solumi_wallpaper.jpg` | 두 장을 820·560 높이로 줄여 한 장에 + "SOLIVE PREVIEW" 워터마크, 1200×675 | 배경화면 `preview_url` |
| `solumi_collection.jpg` | 다섯 장을 300×450 으로 줄여 흐리게(가우스 7) 부채꼴로, 1200×675 | 컬렉션 `preview_url` |

- **카드 그림 규칙:** 모든 상품의 카드 그림은 `/img/products/<productId>.jpg` 다. 배경화면·컬렉션은 이 그림이 곧 `preview_url` 이고, 음성팩만 `preview_url` 이 소리(mp3)다.
- 미리보기 이름은 원본 이름과 겹치지 않고 바이트도 다르다(시험이 확인).

## 음성팩 대사

| 파일 | 주제 | 대사 | 길이 |
|---|---|---|---|
| ko-1 | 겨울 인사 | 안녕하세요, 솔루미예요. 오늘 밤엔 창밖에 작은 별이 눈처럼 내려요. 따뜻하게 입고 왔어요? | 7.60초 |
| ko-2 | 잘 자 | 오늘 하루도 수고 많았어요. 밖은 추워도 이불 속은 따뜻하죠? 좋은 꿈 꾸고, 잘 자요. | 7.68초 |
| en-1 | 응원 | Was today a cold one? Come warm up by the window with me for a bit. I'm cheering for you, really. | 6.40초 |
| en-2 | 겨울 인사 | Hi there, Solumi here! Look outside, the stars are falling like snow tonight. Stay warm, okay? | 6.56초 |
| ja-1 | 応援 | 寒い中、今日もがんばりましたね。少しだけ、ここで休んでいってください。ちゃんと応援していますよ。 | 7.28초 |
| ja-2 | おやすみ | 今日もおつかれさまでした。窓の外では、小さな星が雪みたいに降っています。あったかくして、おやすみなさい。 | 8.24초 |

Scribe 로 받아써 확인: 대사는 모두 맞게 읽혔고, 이름 "Solumi/솔루미"만 받아쓰기가 "Salome/솔로미"로 적었다(사람 귀로 확인 필요).

## 컬렉션 그림

| 파일 | 장면 |
|---|---|
| 01 | 부티크 선반에 별 병을 올리며 뒤돌아 웃음 |
| 02 | 눈 내린 옥상, 망토 차림으로 떨어지는 별을 두 손에 받음 |
| 03 | 창가에서 눈 감고 노래, 별빛 음표 |
| 04 | 담요·별 쿠션·코코아, 졸린 미소 |
| message | 솔루미 얼굴 + 한·영·일 메시지 + 서명 + Solive 로고 |

---

# 추가 상품 6개 (Task G, 2026-12-07)

새 종류는 없다. 음성팩 2(voice_pack) · 배경화면 1(wallpaper) · 컬렉션 3(collection)이라 보관함 화면은 그대로 보인다. 배분은 기존과 같이 원작자 7000 · 음성/콘텐츠 2500 · 플랫폼 500 bps(`cr_original`·`cr_voice`·`cr_platform`).

| 상품 | 가격 | 원본(assets-private/<id>/) | 카드 그림·미리보기(public/img/products/) |
|---|---|---|---|
| `solumi_morning_voice` 모닝콜 보이스 | 6 | `{ko,en,ja}-{1,2}.mp3` 6개 | `<id>.jpg` 표지 640 + `<id>-preview.mp3`(ko-2 전체) |
| `solumi_birthday_voice` 생일 축하 보이스 | 4 | `{ko,en,ja}-1.mp3` 3개 | `<id>.jpg` 표지 640 + `<id>-preview.mp3`(ko-1 앞부분 3.27초) |
| `solumi_sticker_pack` 스티커 팩 | 2 | `sticker-0N-<표정>.png` 8장, 512×512 RGBA | `<id>.jpg` 8장 흐리게 + 배지 |
| `solumi_icon_set` 프로필 아이콘 | 2 | `icon-0N-<표정>-<색>.jpg` 6장, 1024×1024 | `<id>.jpg` 6장 원으로 흐리게 + 배지 |
| `solumi_holiday_wallpaper` 겨울밤 배경화면 | 3 | `desktop-2560x1440.jpg` · `phone-1440x3120.jpg` | `<id>.jpg` 작게 + 워터마크 |
| `solumi_starlight_art` 별빛 일러스트 | 4 | `01~03.jpg` 1024×1536 | `<id>.jpg` 3장 흐리게 부채꼴 + 배지 |

## 만드는 순서

| 단계 | 명령 | 결과 |
|---|---|---|
| 1. 음성 9개 | `node scripts/voicepack.mjs --pack solumi_morning_voice` · `--pack solumi_birthday_voice` | 원본 + 길이 표 + 미리듣기. `--pack` 없이 돌리면 겨울 팩 미리듣기도 다시 만든다 |
| 2. 그림 7장 | `PAR=2 scripts/products/gen.sh winter-desktop winter-phone starlight-01 starlight-02 starlight-03 morning-cover birthday-cover` | `assets-private/_raw/<id>.png` |
| 3. 원본·미리보기 | `~/.hermes/hermes-agent/venv/bin/python -I scripts/products/build-images.py holiday starlight stickers icons voice-covers` | 위 표. 묶음 이름 없이 돌리면 Task 7 의 `winter` 묶음까지 전부(같은 바이트로 다시 나온다) |
| 4. KV | `node scripts/put-files.mjs --local --persist-to <state>` (배포 때만 `--remote`) | 9개 상품 41개 파일(새 28개) |
| 5. 확인 | `node --test test/products-files.test.mjs test/seed.test.mjs` | |

- 그림 7장은 모두 첫 장을 골랐다(얼굴·머리핀·귀걸이·리본 브로치·소매가 원화와 같다). 겨울밤 두 장은 컬렉션 02 처럼 남색 망토를 앞이 열리게 걸쳤다.
- 스티커·아이콘은 **새로 그리지 않았다.** 방에서 쓰는 표정 컷 원본 `scripts/character/raw/<표정>.png`(1254 정사각)을 잘라 만든다. 크로마키를 쓰지 않으므로 보라 머리나 민트 머리핀이 지워질 일이 없다. 대신 배경(부티크)은 원형 안에 그대로 남는다.
  - 스티커: 원형 사진 + 강조색 테 + 흰 테두리 + 그림자 + 흰 테를 두른 장식(별·하트·느낌표·물음표·달·음표). 바깥은 완전 투명(시험이 네 귀퉁이·네 변 가운데 알파 0 을 본다). 도형은 4배로 그려 줄인다.
  - 아이콘: 색 배경(위가 조금 밝은 그라데이션 + 작은 별) 가운데 표정 컷 원 + 금색 테. 원형으로 잘리는 프로필 칸에서도 색 띠가 남는다.

| 스티커 | 표정 컷 | 장식 | 아이콘 | 표정 컷 | 배경 |
|---|---|---|---|---|---|
| 01 hello | hello | 별 3 | 01 smile | idle | 라벤더 |
| 02 happy | happy | 별 2 + 하트 | 02 happy | happy | 금색 |
| 03 thanks | thanks | 하트 3 | 03 hello | hello | 하늘 |
| 04 wow | surprised | 느낌표 + 선 | 04 thanks | thanks | 분홍 |
| 05 hmm | thinking | 물음표 + 별 | 05 wow | surprised | 민트 |
| 06 sleepy | blink | 달 + z | 06 hmm | thinking | 남색 |
| 07 smile | idle | 별 2 | | | |
| 08 sing | speaking_a | 음표 + 별 | | | |

## 새 음성팩 대사

| 상품 | 파일 | 주제 | 대사 | 길이 |
|---|---|---|---|---|
| 모닝콜 | ko-1 | 깨우기 | 좋은 아침이에요, 솔루미예요. 일어날 시간이에요! 창밖에 아직 별 하나가 남아 있어요. | 7.36초(수정 2회차에 다시 만듦) |
| 모닝콜 | ko-2 | 응원 | 오늘도 바쁜 하루죠? 너무 서두르지 말고, 물 한 잔 마시고 천천히 가요. 잘 다녀와요! | 7.28초 |
| 모닝콜 | en-1 | 깨우기 | Good morning, it's Solumi! Time to get up. There's still one little star left outside your window. | 5.68초 |
| 모닝콜 | en-2 | 응원 | Big day today? Take it one step at a time, and don't skip breakfast. See you tonight! | 5.68초 |
| 모닝콜 | ja-1 | 깨우기 | おはようございます、ソルミです。そろそろ起きる時間ですよ。窓の外に、まだ星がひとつ残っています。 | 8.56초 |
| 모닝콜 | ja-2 | 응원 | 今日も忙しい一日ですね。あわてずに、お水を一杯飲んでから出かけてください。いってらっしゃい！ | 6.56초 |
| 생일 | ko-1 | 축하 | 생일 축하해요! 오늘 밤 부티크에서 제일 밝은 별은 당신 거예요. 태어나 줘서 고마워요. | 7.52초 |
| 생일 | en-1 | 축하 | Happy birthday! Tonight, the brightest star in my boutique is yours. I'm so glad you were born. | 6.64초 |
| 생일 | ja-1 | 축하 | お誕生日おめでとうございます！今夜いちばん明るい星は、あなたのものです。生まれてきてくれて、ありがとう。 | 9.44초 |

Scribe(scribe_v3, 언어 힌트 없음)로 받아써 확인: 9개 모두 언어를 맞게 잡았고(ko·ja 1.00, en 0.79~0.96) 대사도 글자대로 읽혔다. 이름만 "솔룸이에요"(ko, 발음상 같음)·"Halomi"(en)·"ソレミ"(ja)로 적혔다 — 겨울 팩과 같은 고유명사 받아쓰기 문제로 보이지만 사람 귀로 확인이 필요하다. 모닝콜 en-1 첫 판은 "star"가 "slime"으로 적혀 한 번 다시 만들었다(두 번째 판은 맞음). 생일 en-1 은 "were born"이 "are born"으로 적혔다(확률 0.79, 다시 만들지 않음).

무료 미리듣기 (수정 1회차): `PACKS` 의 `previewFrom`·`previewCutAfter` 가 정한다.

- 모닝콜은 **ko-2**(응원) 전체 7.28초. 첫 판 ko-1 은 이름을 말하는데, 로컬 whisper 가 "썰룸이에요 … 청각계에"로, Scribe 가 "솔룸이에요"로 서로 다르게 들었다. 공개 견본은 두 엔진 모두 글자대로 받아 적은 줄로 바꿨다. ko-1 은 수정 2회차에 다시 만들었다(아래).
- 생일은 ko-1 의 **앞부분 3.27초**("생일 축하해요! 오늘 밤 부티크에서…"). 팩이 3줄뿐이라 한국어 축하를 통째로 주지 않는다. `previewCutAfter: 2.5` = 2.5초 뒤 첫 쉼(-35 dB, 0.15초 이상)에서 끊고 0.2초 페이드. 쉼은 ffmpeg silencedetect 로 찾으므로 줄을 다시 만들어도 단어 가운데서 끊기지 않는다. 쉼이 없으면 줄 전체를 쓴다.
- 다시 만들기(API 호출 없음): `node scripts/voicepack.mjs --pack solumi_morning_voice --measure` · `--pack solumi_birthday_voice --measure`.

모닝콜 ko-1 다시 만들기 (수정 2회차): 유료 팩 안의 이름 줄이 받아쓰기에서 흔들려서 세 번 더 만들고, 두 엔진(로컬 whisper large-v3-turbo · Scribe scribe_v3, 둘 다 언어 힌트 없음)이 모두 글자대로 받아 적은 판을 넣었다.

| 판 | whisper | Scribe | 결과 |
|---|---|---|---|
| 1 (첫 판) | 썰룸이에요 · 청각계에 · 별 | 솔룸이에요 · 창밖에 · 별 | 두 엔진이 이름과 "창밖에"를 다르게 들음 |
| 2 | 솔로미에요 · 창밖에 · 덜 | 솔로미예요 · 창밖에 · 별 | 이름 모음이 다름 |
| 3 | 솔룸이에요 · 창밖에 · 덜 | 솔룸이에요 · 창밖에 · 달 | "별"이 다르게 들림 |
| **4 (지금 ko-1, 7.36초)** | 솔룸이에요 · 창밖에 · 별 | 솔룸이에요 · 창밖에 · 별 | 두 엔진 모두 대사대로 |

- "솔룸이에요"는 연음으로 [솔루미에요]와 같은 소리다. 기준으로 겨울 ko-1(같은 "솔루미예요")을 돌리면 whisper 는 "솔루미에요", Scribe 는 "솔룸이에요"로 적는다. 그래서 Scribe 의 "솔룸이"는 이름을 맞게 들은 것으로 본다.
- 첫 판은 `assets-private/_raw/voice-takes/morning-ko-1-take1.mp3` 에 남겼다(git 제외, 업로드 대상 아님). 사람 귀로 들어 첫 판이 낫다면 그 파일을 `assets-private/solumi_morning_voice/ko-1.mp3` 로 복사하면 된다. 공개 미리듣기는 ko-2 라 바뀌지 않는다.
- 다시 만든 명령: `node scripts/voicepack.mjs --pack solumi_morning_voice --only ko-1 --force` × 3 (ElevenLabs 144자). 받아쓰기 확인: Scribe 4번(2·3·4판 + 겨울 ko-1 기준), whisper 는 로컬이라 0원.
