#!/usr/bin/env python3
# 夜の街の灯（NASA Black Marble 2016・経緯度の GeoTIFF）を EqualTiles（HEALPix NESTED・等積緯度）の WebP タイルの山に焼く（2026-12-18）。
# Kenji「夜の層は N3 ぐらいまででいい」「基本 z<3 以下しか使う気がありません」「Black Marble で十分かも」。
#
#   元：NASA Earth Observatory「Earth at Night (Black Marble) 2016」の 3 km 版（13500×6750・経緯度の格子・全球）
#       色版  BlackMarble_2016_3km_geo.tif（imagerecords/144000/144898/）
#       灰色版 BlackMarble_2016_3km_gray_geo.tif（imagerecords/144000/144897/）＝色を描く側で付ける時の元
#   出力：<out>/Norder{k}/Dir{d}/Npix{n}.webp（256 px・列＝面の ix・行＝面の iy・行 0 が南＝SPEC 5 節）＋ tiles.txt ＋ index.json
#         → pack-healpix-pmtiles.mjs（HPX_AUTHALIC=1）で face{f}.pmtiles に束ねる。
#   作り：最も細かい段（既定 N3・1 画素 約 3 km）を元から双一次で標本化し、粗い段は子の 2×2 の冪平均（--pool-power・既定 3＝点の灯を薄めない）。海も含め全タイル不透明。
#
# 使い方：
#   python3 packages/ortho-core/scripts/bake-healpix-nightlights.py --src=BlackMarble_2016_3km_geo.tif --out=bake-out/hpx/nightlights-2016
#   … --max-order=3 --quality=85 --gray（灰色 1 帯の元を 3 帯に広げて書く）
import argparse, json, os, time
import numpy as np
from PIL import Image
import rasterio

W = 256
# ---- HEALPix（面内の座標 → 経緯度・等積緯度）。bake-healpix-s2.py・packages/ortho-core/src/healpix.ts の HPX_AUTH_INV と同じ
JRLL = np.array([2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]); JPLL = np.array([1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7])
AUTH_INV = (0.0022392089963541137, 0.000002883197804937909, 5.086220665351937e-9, 1.0201876552175052e-11)

def xyf2ll(x, y, f):
    jr = JRLL[f] - x - y
    nr = np.where(jr < 1, jr, np.where(jr > 3, 4 - jr, 1.0))
    z = np.where(jr < 1, 1 - nr * nr / 3, np.where(jr > 3, nr * nr / 3 - 1, (2 - jr) * 2 / 3))
    t = np.mod(JPLL[f] * nr + x - y, 8)
    phi = np.where(nr < 1e-15, 0, np.pi / 4 * t / np.maximum(nr, 1e-15))
    xi = np.arcsin(np.clip(z, -1, 1))
    lat = xi + AUTH_INV[0] * np.sin(2 * xi) + AUTH_INV[1] * np.sin(4 * xi) + AUTH_INV[2] * np.sin(6 * xi) + AUTH_INV[3] * np.sin(8 * xi)
    lon = np.degrees(phi); lon = np.where(lon >= 180, lon - 360, lon)
    return np.degrees(lat), lon

def morton(ix, iy):
    r = 0
    for b in range(30):
        r |= ((ix >> b) & 1) << (2 * b) | ((iy >> b) & 1) << (2 * b + 1)
    return r

def npix(order, f, ix, iy): return f * 4 ** order + morton(ix, iy)
def tile_rel(order, n): return f"Norder{order}/Dir{n // 10000 * 10000}/Npix{n}.webp"

def load(src, gray):
    with rasterio.open(src) as d:
        a = d.read()
        t = d.transform
    if a.shape[0] >= 3 and not gray: a = a[:3]
    else: a = np.repeat(a[:1], 3, 0)
    # 格子：左上 (t.c, t.f)・画素の幅 t.a（度）・高さ -t.e。経度は ±180 をまたいで 1 列ずつ足して継ぎ目なく補う
    img = np.moveaxis(a, 0, -1).astype(np.float32)
    img = np.concatenate([img[:, -1:], img, img[:, :1]], 1)
    return img, t

def sample(img, t, lat, lon):
    h = img.shape[0]
    py = (t.f - lat) / -t.e - 0.5
    px = (lon - t.c) / t.a - 0.5 + 1           # +1＝左に足した 1 列
    py = np.clip(py, 0, h - 1.001); px = np.clip(px, 0, img.shape[1] - 1.001)
    y0 = np.floor(py).astype(np.int64); x0 = np.floor(px).astype(np.int64)
    fy = (py - y0)[..., None]; fx = (px - x0)[..., None]
    return (img[y0, x0] * (1 - fy) * (1 - fx) + img[y0, x0 + 1] * (1 - fy) * fx
            + img[y0 + 1, x0] * fy * (1 - fx) + img[y0 + 1, x0 + 1] * fy * fx)

def save(out, rel, rgb, q):
    p = os.path.join(out, rel); os.makedirs(os.path.dirname(p), exist_ok=True)
    Image.fromarray(np.clip(np.rint(rgb), 0, 255).astype(np.uint8)).save(p, "WEBP", quality=q, method=6)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True); ap.add_argument("--out", required=True)
    ap.add_argument("--max-order", type=int, default=3); ap.add_argument("--quality", type=int, default=85)
    ap.add_argument("--gray", action="store_true")
    # 粗い段の作り方：子の 2×2 の冪平均（p=1 は普通の平均）。点の灯がただの平均で薄まって消えるので既定 3（2026-12-18 デモで確かめた）
    ap.add_argument("--pool-power", type=float, default=3.0)
    a = ap.parse_args()
    img, t = load(a.src, a.gray)
    K = a.max_order; n = (1 << K) * W
    tiles = []
    c = (np.arange(n) + 0.5) / n
    X, Y = np.meshgrid(c, c)                  # [行＝iy, 列＝ix]
    for f in range(12):
        lat, lon = xyf2ll(X, Y, f)
        lvl = sample(img, t, lat, lon)
        for order in range(K, -1, -1):
            m = 1 << order
            for iy in range(m):
                for ix in range(m):
                    rel = tile_rel(order, npix(order, f, ix, iy))
                    save(a.out, rel, lvl[iy * W:(iy + 1) * W, ix * W:(ix + 1) * W], a.quality); tiles.append(rel)
            if order: hh = lvl.shape[0] // 2; lvl = (np.maximum(lvl, 0) ** a.pool_power).reshape(hh, 2, hh, 2, 3).mean((1, 3)) ** (1 / a.pool_power)
        print(f"[night] face {f} done", flush=True)
    tiles.sort()
    with open(os.path.join(a.out, "tiles.txt"), "w") as fh: fh.write("\n".join(tiles) + "\n")
    orders = {}
    for r in tiles: k = int(r.split("/")[0][6:]); orders[k] = orders.get(k, 0) + 1
    by = sum(os.path.getsize(os.path.join(a.out, r)) for r in tiles)
    json.dump({"made": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "lat": "authalic",
               "source": f"EqualTiles night lights from NASA Black Marble 2016 ({'grayscale' if a.gray else 'color'}, 3 km)",
               "attribution": "NASA Earth Observatory / Black Marble 2016 (Suomi NPP VIIRS)", "license": "public domain (NASA)",
               "kind": "raster", "format": "webp", "width": W, "quality": a.quality, "minOrder": 0, "maxOrder": K,
               "orders": orders, "bytes": by, "tiles": len(tiles), "tileList": "tiles.txt"},
              open(os.path.join(a.out, "index.json"), "w"), ensure_ascii=False)
    print(f"[night] {len(tiles)} tiles {by / 1e6:.1f} MB", flush=True)

if __name__ == "__main__": main()
