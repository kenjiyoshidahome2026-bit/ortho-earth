#!/bin/zsh
H=${0:A:h}; WT=${LOD2_REPO:-${H:h:h:h:h}}; T=${LOD2_WORK:-$HOME/gis-hub/tmp/3dbag}   # 台本の置き場・リポジトリの根・作業の置き場（環境変数で変えられる）
W=$T/lu; G=${LU_GDB:-$W/src/gdb/ACT2023v2_Buildings.gdb}
SRC="Luxembourg Base de données nationale des bâtiments 3D 2023 v2 (LOD 2.2)"; ATT="Administration du cadastre et de la topographie, Luxembourg (CC0)"
export GDB_ID=BuildingID GDB_GROUND=ZMin GDB_EPSG=2169
date
$H/stream.sh l0 $W/tiles $W/tiles-authalic $W/log "--id=BuildingID --ground=ZMin" -- $H/gdb_chunks.sh $G ACT2023v2_Buildings3d_Buildings 272748 50000
[ -f $W/log/watchdog.log ] && { echo "WATCHDOG fired"; cat $W/log/watchdog.log; exit 1; }
cd $WT
for v in "" authalic; do
  d=$W/tiles${v:+-$v}; pm=$W/pm${v:+-$v}
  HPX_AUTHALIC=${v:+1} node packages/ortho-core/scripts/mesh3d-equaltiles.mjs --merge-only --out=$d --id=BuildingID --source="$SRC" --attribution="$ATT" 2>&1
  HPX_AUTHALIC=${v:+1} node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=$d --out=$pm --name="EqualTiles Luxembourg 3D buildings 2023" --verify=500 2>&1 | tr '\r' '\n' | grep -v "枚・.*MB *$"
done
date; echo ALLDONE
