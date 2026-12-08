#!/bin/zsh
# 상품 그림 만들기(Codex image_gen, 구독 · 0원): scripts/products/gen.sh <id> ...
# scripts/character/src/gen.sh(Task 6)와 같은 방식.
#   프롬프트 = prompts/common.txt + prompts/<id>.txt (id 끝의 -b·-c 같은 후보 꼬리는 떼고 찾는다: collection-02-b → collection-02.txt)
#   참고 그림 = $REF (공백으로 여러 장, 기본 = 솔루미 대기 컷 원본 + 원화 설계도) — 상대 경로는 solive 폴더 기준
#   결과 = assets-private/_raw/<id>.png (유료 원본의 재료라 git 에 안 들어가는 폴더), 한 번에 $PAR(기본 3)장, 한 장 약 1분
#   기록은 $LOGS(기본 임시 폴더)/log-<id>.txt
#
#   scripts/products/gen.sh wallpaper-desktop wallpaper-phone voice-cover collection-01 collection-02 collection-03 collection-04
W=${0:A:h}
ROOT=${W:h:h}
RAW=$ROOT/assets-private/_raw
LOGS=${LOGS:-${TMPDIR:-/tmp}/solive-products-gen}
mkdir -p $RAW $LOGS
refs=()
for r in ${=REF:-scripts/character/raw/idle.png docs/ref/solumi-fullbody.webp}; do
  [[ $r = /* ]] || r=$ROOT/$r
  [ -f $r ] || { echo "참고 그림 없음: $r" >&2; exit 1; }
  refs+=$r
done
one() {
  local id=$1
  local pf=$W/prompts/$id.txt
  [ -f $pf ] || pf=$W/prompts/${id%-[a-z]}.txt
  [ -f $pf ] || { echo "[$(date +%H:%M:%S)] $id 지시문 없음"; return; }
  local prompt="$(cat $W/prompts/common.txt)

$(cat $pf)"
  echo "[$(date +%H:%M:%S)] $id start"
  # 작업 폴더는 prompts(읽기 전용 샌드박스) — 프로젝트 파일을 건드리지 않게
  (cd $W/prompts && /Users/pokki/.local/bin/codex exec --skip-git-repo-check -c service_tier="default" "$prompt" -i $refs < /dev/null > $LOGS/log-$id.txt 2>&1)
  local sid=$(grep -m1 '^session id:' $LOGS/log-$id.txt | awk '{print $3}')
  local img=$(ls -t ~/.codex/generated_images/$sid/*.png 2>/dev/null | head -1)
  if [ -n "$sid" ] && [ -n "$img" ]; then cp "$img" $RAW/$id.png; echo "[$(date +%H:%M:%S)] $id -> _raw/$id.png $(sips -g pixelWidth -g pixelHeight $RAW/$id.png | tail -2 | tr '\n' ' ')"
  else echo "[$(date +%H:%M:%S)] $id NO IMAGE (see $LOGS/log-$id.txt)"; fi
}
n=0
for id in "$@"; do
  one $id &
  n=$((n + 1))
  if [ $((n % ${PAR:-3})) -eq 0 ]; then wait; fi
done
wait
