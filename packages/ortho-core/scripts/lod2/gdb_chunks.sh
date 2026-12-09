#!/bin/zsh
# 読み手を区切り（既定 20 万棟）ごとに別プロセスで順に走らせる＝読み手のメモリ（100 万棟で 10 GB まで伸びた）を区切りごとに返す
G=$1; L=$2; MAX=$3; STEP=${4:-200000}
for ((a=1; a<=MAX; a+=STEP)); do b=$((a+STEP-1)); ((b>MAX)) && b=$MAX; python3 -I ~/gis-hub/tmp/3dbag/tools/gdb_tin_geojsonl.py $G $L $a $b || exit 1; done
