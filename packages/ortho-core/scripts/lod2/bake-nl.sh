#!/bin/zsh
T=~/gis-hub/tmp/3dbag; WT=~/gis-hub/tmp/bag-wt; GP=$T/src/gpkg/3dbag_nl.gpkg
SRC="3DBAG v2025.09.03 LoD2.2"; ATT="3DBAG by tudelft3d and 3DGI (CC BY 4.0)"
date
$T/tools/stream.sh n0 $T/nl/tiles $T/nl-authalic/tiles $T/nl/log "--id=identificatie" -- $T/tools/nl_chunks.sh $GP 10783975 100000
[ -f $T/nl/log/watchdog.log ] && { echo "WATCHDOG fired"; cat $T/nl/log/watchdog.log; exit 1; }
cd $WT
for v in "" authalic; do
  d=$T/nl${v:+-$v}
  HPX_AUTHALIC=${v:+1} node packages/ortho-core/scripts/mesh3d-equaltiles.mjs --merge-only --out=$d/tiles --id=identificatie --source="$SRC" --attribution="$ATT" 2>&1
  HPX_AUTHALIC=${v:+1} node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=$d/tiles --out=$d/pm --name="EqualTiles 3DBAG v2025.09.03" --verify=500 2>&1 | tr '\r' '\n' | grep -v "枚・.*MB *$"
done
date; echo ALLDONE
