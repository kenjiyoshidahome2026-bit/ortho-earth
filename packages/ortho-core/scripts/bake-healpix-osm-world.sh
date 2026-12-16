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
W=bake-out/osm/world; O=bake-out/hpx/world; LAND=${HPX_LAND:-bake-out/osm/land/land-polygons-split-4326/land_polygons.shp}
FACES=faces; EXPORT=export.json; GEOM=linestring,polygon; EXTRA=(); NAME="EqualTiles OSM face"
if [ "${PLUS:-0}" = 1 ]; then O=bake-out/hpx/world-plus; FACES=faces-plus; EXPORT=export-plus.json; GEOM=point,polygon; EXTRA=(--only=landuse,places); NAME="EqualTiles OSM plus (landuse, places) face"; fi
# 置き場を環境変数で替える（2026-12-08・等積緯度の版を別の置き場へ焼く＝今の束に触らない）。絶対パスでも repo の根からの相対でもよい：
#   HPX_FACES_DIR＝面ごとの PBF（face{f}.osm.pbf）の置き場（既定 $W/faces か $W/faces-plus）
#   HPX_OUT＝ログ・タイルの山・束（pm/）の置き場（既定 bake-out/hpx/world か world-plus）
#   HPX_EXPORT＝osmium export の設定（既定 $W/export.json か export-plus.json）・HPX_LAND＝陸の多角形の .shp・HPX_NAME＝束の名前の頭
#   HPX_EXTRA＝焼き手へ足す引数（空白区切り・例 "--whole=buildings"）
#     基図（主の束）は必ず HPX_EXTRA に "--ground-dem=<標高の置き場> --ground-order=9" を渡す（2026-12-17）＝トンネルの坑口の地面の高さ（属性 tun）。無いと坑口が付かない（焼き手が知らせる）
#   別の worktree から回す時は、元データ（HPX_LAND など）を絶対パスで渡す（既定は repo の根からの相対＝その worktree の中を探す）
# HPX_AUTHALIC=1（等積緯度）の時は HPX_FACES_DIR と HPX_OUT が要る＝geodetic の面の窓・geodetic の置き場と混ぜない
FD=${HPX_FACES_DIR:-$W/$FACES}; EX=${HPX_EXPORT:-$W/$EXPORT}; NAME=${HPX_NAME:-$NAME}; EXTRA+=(${=HPX_EXTRA:-})
if [ "${HPX_AUTHALIC:-0}" = 1 ] && { [ -z "${HPX_FACES_DIR:-}" ] || [ -z "${HPX_OUT:-}" ]; }; then echo "HPX_AUTHALIC=1 には HPX_FACES_DIR と HPX_OUT が要る（今の置き場に書かない）"; exit 1; fi
O=${HPX_OUT:-$O}
mkdir -p $O/pm
for f in "$@"; do
	L=$O/face$f.log
	if [ -f $O/pm/face$f.pmtiles ]; then echo "面 $f：済み"; continue; fi
	date "+%F %T 面 $f 始め" > $L
	if [ ! -f $FD/face$f.osm.pbf ]; then echo "面 $f：PBF が無い（$FD/face$f.osm.pbf）"; continue; fi
	FIFO=$O/face$f.fifo   # 管は出力の置き場に作る（面の PBF の置き場を汚さない・PLUS と主を並べても名前がぶつからない）
	rm -rf $O/tiles-f$f $O/tiles-f$f-tmp $O/pm-f$f $FIFO; mkfifo $FIFO
	(osmium export $FD/face$f.osm.pbf -c $EX -f geojsonseq --geometry-types=$GEOM -o - --no-progress > $FIFO 2>> $L; echo "osmium exit $?" >> $L) &
	node packages/ortho-core/scripts/bake-healpix-osm.mjs --mixed=$FIFO --face=$f --land=$LAND --out=$O/tiles-f$f --jobs=${JOBS:-12} "${EXTRA[@]}" >> $L 2>&1; rc=$?
	wait; rm -f $FIFO
	echo "bake exit $rc" >> $L
	if [ $rc -ne 0 ] || ! grep -q "osmium exit 0" $L; then echo "面 $f：焼きが止まった（$L）"; continue; fi
	UV_THREADPOOL_SIZE=${PACK_THREADS:-12} node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=$O/tiles-f$f --out=$O/pm-f$f --name="$NAME $f" --verify=2000 >> $L 2>&1; rc=$?
	echo "pack exit $rc" >> $L
	if [ $rc -ne 0 ]; then echo "面 $f：束ねが止まった（$L）"; continue; fi
	mv $O/pm-f$f/index.json $O/pm/index-face$f.json && mv $O/pm-f$f/face$f.pmtiles $O/pm/face$f.pmtiles && rm -rf $O/tiles-f$f $O/pm-f$f
	date "+%F %T 面 $f 終わり" >> $L
	echo "面 $f：$(ls -la $O/pm/face$f.pmtiles | awk '{print $5}') バイト"
done
