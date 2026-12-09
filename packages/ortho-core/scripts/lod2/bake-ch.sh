#!/bin/zsh
T=~/gis-hub/tmp/3dbag; W=$T/swiss; G=$W/src/gdb/swissBUILDINGS3D_3-0_LV95LN02.gdb; WT=~/gis-hub/tmp/bag-wt
export GDB_GROUND_NULL_ABOVE_BASE=3.0
date
$T/tools/stream.sh s0 $W/ch/tiles $W/ch/tiles-authalic $W/ch/log "--id=UUID --ground=GELAENDEPUNKT" -- $T/tools/gdb_chunks.sh $G Building_solid 2324681 200000
[ -f $W/ch/log/watchdog.log ] && { echo "WATCHDOG fired"; cat $W/ch/log/watchdog.log; exit 1; }
cd $WT
for v in "" authalic; do
  d=$W/ch/tiles${v:+-$v}; pm=$W/ch/pm${v:+-$v}
  HPX_AUTHALIC=${v:+1} node packages/ortho-core/scripts/mesh3d-equaltiles.mjs --merge-only --out=$d --id=UUID --source="swissBUILDINGS3D 3.0 Beta (2023)" --attribution="© swisstopo" 2>&1
  HPX_AUTHALIC=${v:+1} node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=$d --out=$pm --name="EqualTiles swissBUILDINGS3D 3.0" --verify=500 2>&1 | tr '\r' '\n' | grep -v "枚・.*MB *$"
done
date; echo ALLDONE
