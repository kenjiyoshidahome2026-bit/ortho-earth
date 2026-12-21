#!/usr/bin/env python3
# HEALPix の 12 面の形（経緯度の多角形・少しの余白つき）を osmium extract の設定に書き出す（2026-11-29・全球の EqualTiles）。
# 使い方: python3 packages/ortho-core/scripts/healpix-world/make-faces.py bake-out/osm/world   # → face{0..11}.geojson ＋ faces.json
# 赤道帯の面（4〜7）は菱形＝縁は (経度, sin 緯度) で直線。極の面（0〜3・8〜11）は極まで届く形＝下の縁だけ菱形の 2 辺。経度 ±180 で割る。
import json, math, sys, os
# 緯度の版（healpix.ts と同じ）：HPX_AUTHALIC=1＝z は等積緯度の sin＝測地緯度へ戻して書く（逆の級数は healpix.ts の HPX_AUTH_INV）
AUTH = os.environ.get("HPX_AUTHALIC") == "1"
# 地図の楕円体（healpix.ts・ellipsoid.ts と同じ）：既定 WGS84・ORTHO_ELLIPSOID=GRS80 で GRS80（差は地面で 0.07 mm）・MOON＝月の球（係数 0）
INV = {"WGS84": [0.0022392089963541137, 0.000002883197804937909, 5.086220665351937e-9, 1.0201876552175052e-11],
       "GRS80": [0.0022392090073499824, 2.883197833177681e-6, 5.086220814938956e-9, 1.0201812520745118e-11],
       "MOON": [0.0, 0.0, 0.0, 0.0]}[(os.environ.get("ORTHO_ELLIPSOID") or "WGS84").upper().replace(" ", "")]
def lat_of_z(z):
    x = math.asin(max(-1, min(1, z)))
    return math.degrees(x + sum(c * math.sin(2 * (k + 1) * x) for k, c in enumerate(INV)) if AUTH else x)
W = sys.argv[1] if len(sys.argv) > 1 else "."
LAT0 = lat_of_z(2 / 3); N = 256; B = 0.05
def curve(lonA, lonB, zA, zB):
    return [(lonA + (lonB - lonA) * i / N, lat_of_z(zA + (zB - zA) * i / N)) for i in range(N + 1)]
def face(f):
    k = f & 3
    if 4 <= f < 8:
        c = k * 90; s = 1 + 0.003
        pts = curve(c, c + 45, 2 / 3, 0) + curve(c + 45, c, 0, -2 / 3)[1:] + curve(c, c - 45, -2 / 3, 0)[1:] + curve(c - 45, c, 0, 2 / 3)[1:]
        return [(c + (x - c) * s, y * s) for x, y in pts]
    sg = 1 if f < 4 else -1; L = k * 90
    low = curve(L, L + 45, 2 / 3, 0) + curve(L + 45, L + 90, 0, 2 / 3)[1:]
    low = [(x, y - B) for x, y in low]
    pts = [(L - B, 90), (L - B, LAT0)] + low + [(L + 90 + B, LAT0), (L + 90 + B, 90), (L - B, 90)]
    return [(x, sg * y) for x, y in pts]
def clipx(pts, a, b):
    def half(p, keep, x0):
        out = []
        for i in range(len(p)):
            P, Q = p[i], p[(i + 1) % len(p)]; pi, qi = keep(P[0]), keep(Q[0])
            if pi: out.append(P)
            if pi != qi:
                t = (x0 - P[0]) / (Q[0] - P[0]); out.append((x0, P[1] + t * (Q[1] - P[1])))
        return out
    return half(half(pts, lambda x: x >= a, a), lambda x: x <= b, b)
exts = []
for f in range(12):
    p = face(f)
    if p[0] == p[-1]: p = p[:-1]
    polys = []
    for sh in (-360, 0, 360):
        q = clipx([(x + sh, y) for x, y in p], -180, 180)
        if len(q) >= 3:
            q = [(round(x, 6), round(max(-90, min(90, y)), 6)) for x, y in q]; q.append(q[0]); polys.append([q])
    json.dump({"type": "Feature", "properties": {"face": f}, "geometry": {"type": "MultiPolygon", "coordinates": polys}}, open(os.path.join(W, f"face{f}.geojson"), "w"))
    exts.append({"output": f"face{f}.osm.pbf", "polygon": {"file_name": f"face{f}.geojson", "file_type": "geojson"}})
json.dump({"directory": ".", "extracts": exts}, open(os.path.join(W, "faces.json"), "w"), indent=1)
