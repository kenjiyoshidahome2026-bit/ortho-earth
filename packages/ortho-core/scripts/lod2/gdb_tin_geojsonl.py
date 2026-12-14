# swissBUILDINGS3D の Building_solid（TIN／MultiPolygon・LV95＋LN02）→ GeoJSONSeq（経度・緯度 ETRS89・z はそのまま）を標準出力へ。
# ogr2ogr の -nlt MULTIPOLYGONZ は TIN の変換でメモリを漏らす（2 万棟で 6 GB 超）・-nlt なしの座標変換は 60 棟/秒と遅い ＝ WKB を自分で読む。
#   python3 -I gdb_tin_geojsonl.py <gdb> <layer> <fid0> <fid1> [id の列=UUID] [地面の列=GELAENDEPUNKT]
import sys, json, struct
import numpy as np
from osgeo import ogr, osr
ogr.UseExceptions()
gdb, layer, f0, f1 = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
import os
idk = sys.argv[5] if len(sys.argv) > 5 else os.environ.get("GDB_ID", "UUID"); gk = sys.argv[6] if len(sys.argv) > 6 else os.environ.get("GDB_GROUND", "GELAENDEPUNKT")   # 国ごと：GDB_ID・GDB_GROUND・GDB_EPSG（水平の元の座標系）
ds = ogr.Open(gdb); L = ds.GetLayerByName(layer)
src = osr.SpatialReference(); src.ImportFromEPSG(int(os.environ.get("GDB_EPSG", "2056"))); dst = osr.SpatialReference(); dst.ImportFromEPSG(4258)
src.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER); dst.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
ct = osr.CoordinateTransformation(src, dst)
TRI = np.dtype([("bo", "u1"), ("t", "<u4"), ("nr", "<u4"), ("np", "<u4"), ("p", "<f8", (4, 3))])   # TIN の中の三角形 1 枚＝109 バイト
assert TRI.itemsize == 109
FALLBACK = float(os.environ["GDB_GROUND_NULL_ABOVE_BASE"]) if os.environ.get("GDB_GROUND_NULL_ABOVE_BASE") else None
out = sys.stdout; n = other = empty = filled = 0
for fid in range(f0, f1 + 1):   # 番号で直に引く（範囲の絞り込みは表の終わりまでなめて遅い）
    ft = L.GetFeature(fid)
    if ft is None: continue
    g = ft.GetGeometryRef()
    if g is None: empty += 1; continue
    props = {idk: ft.GetField(idk), gk: ft.GetField(gk)}
    wkb = bytes(g.ExportToIsoWkb()); polys = None
    if len(wkb) >= 9 and wkb[0] == 1:
        typ, cnt = struct.unpack_from("<II", wkb, 1)
        if typ == 1016 and len(wkb) == 9 + cnt * 109:   # TIN Z
            a = np.frombuffer(wkb, dtype=TRI, count=cnt, offset=9)
            if cnt and (a["t"] == 1017).all() and (a["nr"] == 1).all() and (a["np"] == 4).all():
                p = a["p"].reshape(-1, 3)
                q = np.array(ct.TransformPoints(p[:, :2]))   # z は変えない（水平だけ）
                r = np.empty_like(p); r[:, 0] = np.round(q[:, 0], 8); r[:, 1] = np.round(q[:, 1], 8); r[:, 2] = np.round(p[:, 2], 3)
                polys = r.reshape(cnt, 1, 4, 3).tolist()
    if polys is None:   # TIN でない物（MultiPolygon など）は OGR に任せる
        g2 = ogr.ForceToMultiPolygon(g.Clone()) if g.GetGeometryType() not in (ogr.wkbMultiPolygon25D, ogr.wkbPolygon25D, ogr.wkbMultiPolygon, ogr.wkbPolygon) else g.Clone()
        zs = None
        j = json.loads(g2.ExportToJson())
        cs = j["coordinates"] if j["type"] == "MultiPolygon" else [j["coordinates"]] if j["type"] == "Polygon" else []
        polys = []
        for P in cs:
            rings = []
            for R in P:
                A = np.array(R, dtype="f8")
                if A.ndim != 2 or A.shape[1] < 3: continue
                q = np.array(ct.TransformPoints(A[:, :2]))
                rings.append(np.column_stack([np.round(q[:, 0], 8), np.round(q[:, 1], 8), np.round(A[:, 2], 3)]).tolist())
            if rings: polys.append(rings)
        other += 1
    if not polys: empty += 1; continue
    if props[gk] is None and FALLBACK is not None:   # 地面の値が欠けた棟：形の底＋FALLBACK m を地面にする（swissBUILDINGS3D は 75% が欠け・底は地面の約 3.5 m 下）
        props[gk] = round(min(pt[2] for P in polys for R in P for pt in R) + FALLBACK, 3); filled += 1
    out.write('{"type":"Feature","properties":' + json.dumps(props) + ',"geometry":{"type":"MultiPolygon","coordinates":' + json.dumps(polys, separators=(",", ":")) + "}}\n")
    n += 1
print(f"[gdb_tin] fid {f0}..{f1}: {n} rows ({other} not TIN, {empty} empty, {filled} ground filled)", file=sys.stderr)
