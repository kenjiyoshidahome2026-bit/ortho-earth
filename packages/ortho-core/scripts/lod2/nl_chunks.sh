#!/bin/zsh
# オランダ全国の lod22_3d を fid の区切り（既定 10 万行）ごとに別の ogr2ogr で順に読む（ogr2ogr は行を読むほどメモリが増える＝区切りごとに返す）。
# CSV/WKT で出して csvwkt2geojsonl.mjs が GeoJSONSeq に直す。座標＝RD → ETRS89（RDNAPTRANS の格子 rdtrans2018）・z（NAP）はそのまま
GP=$1; MAX=$2; STEP=${3:-100000}; T=~/gis-hub/tmp/3dbag
P="+proj=pipeline +step +inv +proj=sterea +lat_0=52.1561605555556 +lon_0=5.38763888888889 +k=0.9999079 +x_0=155000 +y_0=463000 +ellps=bessel +step +proj=hgridshift +grids=nl_nsgi_rdtrans2018.tif +step +proj=unitconvert +xy_in=rad +xy_out=deg +step +proj=axisswap +order=2,1"
for ((a=1; a<=MAX; a+=STEP)); do b=$((a+STEP-1))
  ogr2ogr -f CSV /vsistdout/ $GP lod22_3d -select identificatie -where "fid BETWEEN $a AND $b" -lco GEOMETRY=AS_WKT -s_srs EPSG:28992 -t_srs EPSG:4326 -ct "$P" | node $T/tools/csvwkt2geojsonl.mjs identificatie || exit 1
  echo "[nl_chunks] fid $a..$b $(date +%T)" >&2
done
