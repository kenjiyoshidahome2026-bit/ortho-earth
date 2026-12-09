#!/bin/zsh
# 1 本の流れ：<入力のコマンド> | tee → geodetic の焼き ＋ authalic の焼き。見張り＝どれかが LIMIT_MB を超えたら全部止める
# 使い方：stream.sh <tag> <outG> <outA> <logdir> <baker の追加引数> -- <入力のコマンド…>
tag=$1; outG=$2; outA=$3; logd=$4; bargs=$5; shift 6
WT=${LOD2_REPO:-${0:A:h:h:h:h:h}}; LIMIT_MB=${LIMIT_MB:-10000}; mkdir -p $logd; fifo=$logd/fifo-$tag; rm -f $fifo; mkfifo $fifo
cd $WT
B=packages/ortho-core/scripts/mesh3d-equaltiles.mjs
( cat $fifo | HPX_AUTHALIC=1 NODE_OPTIONS=--max-old-space-size=8192 node $B --in=- --out=$outA ${=bargs} --tag=$tag --flush=50000 --no-merge > $logd/$tag-authalic.log 2>&1 ) & pa=$!   # node に FIFO を直に渡すと終わりを見落として止まった＝cat を挟む
( "$@" 2> $logd/$tag-input.err | tee $fifo | NODE_OPTIONS=--max-old-space-size=8192 node $B --in=- --out=$outG ${=bargs} --tag=$tag --flush=50000 --no-merge > $logd/$tag-geodetic.log 2>&1 ) & pg=$!
( while kill -0 $pg 2>/dev/null || kill -0 $pa 2>/dev/null; do
    ps -Ao pid,ppid,rss,command | awk -v lim=$((LIMIT_MB*1024)) '/ogr2ogr|mesh3d-equaltiles|gdb_tin_geojsonl|csvwkt2geojsonl/ && !/awk/ && $3>lim {print $1, $3}' | while read p r; do echo "$(date) WATCHDOG: pid $p rss $((r/1024)) MB > $LIMIT_MB MB → kill" >> $logd/watchdog.log; pkill -f "tag=$tag " ; kill $p; done
    sleep 2
  done ) &
wait $pg; wait $pa
rm -f $fifo
echo "$(date) stream $tag done: $(tail -n 1 $logd/$tag-geodetic.log | cut -c1-200)"
