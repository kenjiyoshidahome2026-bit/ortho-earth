#!/bin/zsh
H=${0:A:h}; WT=${LOD2_REPO:-${H:h:h:h:h}}; T=${LOD2_WORK:-$HOME/gis-hub/tmp/3dbag}   # 台本の置き場・リポジトリの根・作業の置き場（環境変数で変えられる）
W=$T/ee; G=${EE_GDB:-$W/src/gdb/hooned_lod2-eesti.gdb}
SRC="Estonia LOD2 Buildings (downloaded 2026-12-09)"; ATT="Building 3D model data: Republic of Estonia Land and Spatial Development Board 2026"
export GDB_ID=etak_id GDB_GROUND=z_min GDB_EPSG=3301
date
$H/stream.sh e0 $W/tiles $W/tiles-authalic $W/log "--id=etak_id --ground=z_min" -- $H/gdb_chunks.sh $G hooned_lod2 856360 50000
[ -f $W/log/watchdog.log ] && { echo "WATCHDOG fired"; cat $W/log/watchdog.log; exit 1; }
cd $WT
for v in "" authalic; do
  d=$W/tiles${v:+-$v}; pm=$W/pm${v:+-$v}
  HPX_AUTHALIC=${v:+1} node packages/ortho-core/scripts/mesh3d-equaltiles.mjs --merge-only --out=$d --id=etak_id --source="$SRC" --attribution="$ATT" 2>&1
  HPX_AUTHALIC=${v:+1} node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=$d --out=$pm --name="EqualTiles Estonia LOD2 Buildings" --verify=500 2>&1 | tr '\r' '\n' | grep -v "枚・.*MB *$"
done
date; echo ALLDONE
