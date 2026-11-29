#!/bin/zsh
# 全球の OSM を HEALPix の面ごとの PMTiles に焼く（2026-11-29・EqualTiles）。1 面ずつ「形にする → 切る・詰める → 束ねる → タイルの山を消す」。
# 前段（1 度だけ・手で）:
#   osmium tags-filter planet.osm.pbf w/highway w/railway w/waterway wr/building wr/natural=water wr/landuse=reservoir,basin wr/waterway=riverbank -o bake-out/osm/world/planet-f.osm.pbf
#   cp packages/ortho-core/scripts/healpix-world/export.json bake-out/osm/world/ && python3 packages/ortho-core/scripts/healpix-world/make-faces.py bake-out/osm/world
#   (cd bake-out/osm/world && osmium extract -c faces.json -s smart -d faces planet-f.osm.pbf)   # 12 面の形（菱形＋少しの余白）で切る
#   陸＝osmdata.openstreetmap.de の land-polygons-split-4326 → bake-out/osm/land/
# 追加の束（PLUS=1・緑 landuse と地名・駅の点 places だけ・主の束は焼き直さない・2026-11-30）の前段:
#   osmium tags-filter planet.osm.pbf wr/leisure=park,garden,playground,golf_course wr/landuse=forest,grass,meadow,recreation_ground,village_green,cemetery wr/natural=wood,grassland,scrub,heath n/place n/railway=station -o bake-out/osm/world/planet-plus.osm.pbf
#   cp packages/ortho-core/scripts/healpix-world/export-plus.json bake-out/osm/world/
#   (cd bake-out/osm/world && osmium extract -c faces.json -s smart -d faces-plus planet-plus.osm.pbf)   # 主の束と同じ 12 面の形
#   出力：bake-out/hpx/world-plus/pm/face{f}.pmtiles ＋ index-face{f}.json → R2 の GIS/hpx/osm-world-plus/（unmap-equaltiles の ?plus= の既定）
# なぜ面ごとに切り出すか：形にする（osmium export）には点の座標の索引が要る。全球を 1 本で流すと索引（115 GB）が記憶に収まらずディスク待ちになる。面 1 つなら記憶に載る。
#   GDAL の ogr2ogr も同じ理由で大きい PBF では遅い（ヨーロッパで日本の 1/5 の速さ）。
# 出力：bake-out/hpx/world/pm/face{f}.pmtiles ＋ index-face{f}.json。公開＝Hugging Face の KenjiYoshida/equaltiles-osm（2026-11-29・planet 2026-11-23・12 面で 45.2 GB）
# 使い方（repo の根から）: packages/ortho-core/scripts/bake-healpix-osm-world.sh 0 3 4   # 焼く面の番号。済んだ面（pm/face{f}.pmtiles が在る）は飛ばす
#   JOBS=8 … で働き手の数（2 本並べて回す時に分ける）
set -u
cd "$(dirname "$0")/../../.."
W=bake-out/osm/world; O=bake-out/hpx/world; LAND=bake-out/osm/land/land-polygons-split-4326/land_polygons.shp
FACES=faces; EXPORT=export.json; GEOM=linestring,polygon; EXTRA=(); NAME="EqualTiles OSM face"
if [ "${PLUS:-0}" = 1 ]; then O=bake-out/hpx/world-plus; FACES=faces-plus; EXPORT=export-plus.json; GEOM=point,polygon; EXTRA=(--only=landuse,places); NAME="EqualTiles OSM plus (landuse, places) face"; fi
mkdir -p $O/pm
for f in "$@"; do
	L=$O/face$f.log
	if [ -f $O/pm/face$f.pmtiles ]; then echo "面 $f：済み"; continue; fi
	date "+%F %T 面 $f 始め" > $L
	rm -rf $O/tiles-f$f $O/tiles-f$f-tmp $O/pm-f$f $W/face$f.fifo; mkfifo $W/face$f.fifo
	(osmium export $W/$FACES/face$f.osm.pbf -c $W/$EXPORT -f geojsonseq --geometry-types=$GEOM -o - --no-progress > $W/face$f.fifo 2>> $L; echo "osmium exit $?" >> $L) &
	node packages/ortho-core/scripts/bake-healpix-osm.mjs --mixed=$W/face$f.fifo --face=$f --land=$LAND --out=$O/tiles-f$f --jobs=${JOBS:-12} "${EXTRA[@]}" >> $L 2>&1; rc=$?
	wait; rm -f $W/face$f.fifo
	echo "bake exit $rc" >> $L
	if [ $rc -ne 0 ] || ! grep -q "osmium exit 0" $L; then echo "面 $f：焼きが止まった（$L）"; continue; fi
	UV_THREADPOOL_SIZE=12 node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=$O/tiles-f$f --out=$O/pm-f$f --name="$NAME $f" --verify=2000 >> $L 2>&1; rc=$?
	echo "pack exit $rc" >> $L
	if [ $rc -ne 0 ]; then echo "面 $f：束ねが止まった（$L）"; continue; fi
	mv $O/pm-f$f/index.json $O/pm/index-face$f.json && mv $O/pm-f$f/face$f.pmtiles $O/pm/face$f.pmtiles && rm -rf $O/tiles-f$f $O/pm-f$f
	date "+%F %T 面 $f 終わり" >> $L
	echo "面 $f：$(ls -la $O/pm/face$f.pmtiles | awk '{print $5}') バイト"
done
