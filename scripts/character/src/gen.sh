#!/bin/zsh
# 솔루미 프레임 만들기(Codex image_gen, 구독 · 0원): scripts/character/src/gen.sh <id> ...
# 아키 agent-id-lounge/character/src/gen.sh 를 옮겨 고친 것.
#   프롬프트 = $COMMON + <id>.txt (없으면 <id 앞부분>.txt, 예: idle-b → idle.txt)
#   COMMON 기본값: idle* = common-new.txt(원화를 보고 새로 그림), room* = 없음(room.txt 만), 나머지 = common-edit.txt(대기 컷을 고침)
#   참고 그림 = $REF (공백으로 여러 장, 기본 = ../raw/idle.png) — 상대 경로는 solive 폴더 기준
#   결과 = ../raw/<id>.png, 한 번에 $PAR(기본 3)장, 한 장 약 1분. 기록은 $LOGS(기본 임시 폴더)/log-<id>.txt
#
#   REF="docs/ref/solumi-fullbody.webp scripts/character/ref/solumi-upper.png" scripts/character/src/gen.sh idle-a idle-b idle-c
#   scripts/character/src/gen.sh speaking_a speaking_i ...        (raw/idle.png 를 고른 뒤)
W=${0:A:h}
ROOT=${W:h:h:h}
RAW=${W:h}/raw
LOGS=${LOGS:-${TMPDIR:-/tmp}/solumi-gen}
mkdir -p $RAW $LOGS
refs=()
for r in ${=REF:-$RAW/idle.png}; do
  [[ $r = /* ]] || r=$ROOT/$r
  [ -f $r ] || { echo "참고 그림 없음: $r" >&2; exit 1; }
  refs+=$r
done
one() {
  local id=$1
  local pf=$W/$id.txt
  [ -f $pf ] || pf=$W/${id%-*}.txt
  [ -f $pf ] || { echo "[$(date +%H:%M:%S)] $id 지시문 없음"; return; }
  local common=$COMMON
  if [ -z "$common" ]; then
    case $id in idle*) common=$W/common-new.txt ;; room*) common=/dev/null ;; *) common=$W/common-edit.txt ;; esac
  fi
  local prompt="$(cat $common)

$(cat $pf)"
  echo "[$(date +%H:%M:%S)] $id start"
  # 작업 폴더는 src(읽기 전용 샌드박스) — 프로젝트 파일을 건드리지 않게
  (cd $W && /Users/pokki/.local/bin/codex exec --skip-git-repo-check -c service_tier="default" "$prompt" -i $refs < /dev/null > $LOGS/log-$id.txt 2>&1)
  local sid=$(grep -m1 '^session id:' $LOGS/log-$id.txt | awk '{print $3}')
  local img=$(ls -t ~/.codex/generated_images/$sid/*.png 2>/dev/null | head -1)
  if [ -n "$sid" ] && [ -n "$img" ]; then cp "$img" $RAW/$id.png; echo "[$(date +%H:%M:%S)] $id -> raw/$id.png $(sips -g pixelWidth -g pixelHeight $RAW/$id.png | tail -2 | tr '\n' ' ')"
  else echo "[$(date +%H:%M:%S)] $id NO IMAGE (see $LOGS/log-$id.txt)"; fi
}
n=0
for id in "$@"; do
  one $id &
  n=$((n + 1))
  if [ $((n % ${PAR:-3})) -eq 0 ]; then wait; fi
done
wait
