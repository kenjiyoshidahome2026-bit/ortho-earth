#!/bin/zsh
H=${0:A:h}; WT=${LOD2_REPO:-${H:h:h:h:h}}; T=${LOD2_WORK:-$HOME/gis-hub/tmp/3dbag}   # 台本の置き場・リポジトリの根・作業の置き場（環境変数で変えられる）
W=$T/swiss; G=${CH_GDB:-$W/src/gdb/swissBUILDINGS3D_3-0_LV95LN02.gdb}
export GDB_GROUND_NULL_ABOVE_BASE=3.0   # 地面の欄が空の棟は形の底＋3.0 m（形は地面の下へ中央値 3.5 m 伸びる・2026-12-09）
date
$H/stream.sh s0 $W/ch/tiles $W/ch/tiles-authalic $W/ch/log "--id=UUID --ground=GELAENDEPUNKT" -- $H/gdb_chunks.sh $G Building_solid 2324681 200000
[ -f $W/ch/log/watchdog.log ] && { echo "WATCHDOG fired"; cat $W/ch/log/watchdog.log; exit 1; }
cd $WT
for v in "" authalic; do
  d=$W/ch/tiles${v:+-$v}; pm=$W/ch/pm${v:+-$v}
  HPX_AUTHALIC=${v:+1} node packages/ortho-core/scripts/mesh3d-equaltiles.mjs --merge-only --out=$d --id=UUID --source="swissBUILDINGS3D 3.0 Beta (2023)" --attribution="© swisstopo" 2>&1
  HPX_AUTHALIC=${v:+1} node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=$d --out=$pm --name="EqualTiles swissBUILDINGS3D 3.0" --verify=500 2>&1 | tr '\r' '\n' | grep -v "枚・.*MB *$"
done
date; echo ALLDONE
