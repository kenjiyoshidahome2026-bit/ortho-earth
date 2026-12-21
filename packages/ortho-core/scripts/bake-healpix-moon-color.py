#!/usr/bin/env python3
# 月の色（NASA SVS CGI Moon Kit 2025・lroc_color_16bit_srgb.tif・27360×13680・正距円筒・中心＝経度 0°）を
# EqualTiles（HEALPix NESTED）の WebP タイルの山に焼く。地球の bake-healpix-nightlights.py と同じ番地・向き・出力の形。
# 月は球（IAU 1737.4 km）＝緯度は asin(z) そのまま（等積緯度の級数は掛けない＝目録の lat は "geodetic"＝球ではこれが真の等積）。
# 画素の段＝タイルの段 + 8（256 px）。--max-order 4 ＝画素 order 12（約 434 m）。粗い段は子の 2×2 の平均。
# 元：https://svs.gsfc.nasa.gov/4720（lroc_color_16bit_srgb.tif・2.6 GB）。GDAL の Python が要る。
# 使い方（repo の根から）：
#   python3 -I packages/ortho-core/scripts/bake-healpix-moon-color.py --src lroc_color_16bit_srgb.tif --out bake-out/hpx/moon-color
#   HPX_AUTHALIC=1 ORTHO_ELLIPSOID=Moon node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=bake-out/hpx/moon-color --out=bake-out/hpx/moon-color-pm
import argparse, json, os, time
import numpy as np
from osgeo import gdal
gdal.UseExceptions()
W = 256
JRLL = np.array([2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]); JPLL = np.array([1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7])

def xyf2ll(x, y, f):
    jr = JRLL[f] - x - y
    nr = np.where(jr < 1, jr, np.where(jr > 3, 4 - jr, 1.0))
    z = np.where(jr < 1, 1 - nr * nr / 3, np.where(jr > 3, nr * nr / 3 - 1, (2 - jr) * 2 / 3))
    t = np.mod(JPLL[f] * nr + x - y, 8)
    phi = np.where(nr < 1e-15, 0, np.pi / 4 * t / np.maximum(nr, 1e-15))
    lat = np.arcsin(np.clip(z, -1, 1))
    lon = np.degrees(phi); lon = np.where(lon >= 180, lon - 360, lon)
    return np.degrees(lat), lon

def morton(ix, iy):
    r = 0
    for b in range(30): r |= ((ix >> b) & 1) << (2 * b) | ((iy >> b) & 1) << (2 * b + 1)
    return r
def npix(order, f, ix, iy): return f * 4 ** order + morton(ix, iy)
def tile_rel(order, n): return f"Norder{order}/Dir{n // 10000 * 10000}/Npix{n}.webp"

def sample(img, lat, lon):
    H, Wd = img.shape[1], img.shape[2]
    py = np.clip((90 - lat) / 180 * H - 0.5, 0, H - 1.001)
    px = ((lon + 180) / 360 * Wd - 0.5) % Wd
    y0 = np.floor(py).astype(np.int64); x0 = np.floor(px).astype(np.int64); x1 = (x0 + 1) % Wd
    fy = (py - y0).astype(np.float32); fx = (px - x0).astype(np.float32)
    out = np.empty((3,) + lat.shape, np.float32)
    for b in range(3):
        a = img[b]
        out[b] = (a[y0, x0] * (1 - fy) * (1 - fx) + a[y0, x1] * (1 - fy) * fx + a[y0 + 1, x0] * fy * (1 - fx) + a[y0 + 1, x1] * fy * fx) / 257.0
    return out

def save(out, rel, rgb, q):
    p = os.path.join(out, rel); os.makedirs(os.path.dirname(p), exist_ok=True)
    m = gdal.GetDriverByName("MEM").Create("", W, W, 3, gdal.GDT_Byte)
    for b in range(3): m.GetRasterBand(b + 1).WriteArray(np.clip(np.rint(rgb[b]), 0, 255).astype(np.uint8))
    gdal.GetDriverByName("WEBP").CreateCopy(p, m, options=[f"QUALITY={q}"])
    if os.path.exists(p + ".aux.xml"): os.remove(p + ".aux.xml")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True); ap.add_argument("--out", required=True)
    ap.add_argument("--max-order", type=int, default=4); ap.add_argument("--quality", type=int, default=85)
    a = ap.parse_args()
    t0 = time.time()
    img = gdal.Open(a.src).ReadAsArray()        # (3, H, W) uint16
    print(f"[moon] read {img.shape} {time.time()-t0:.0f}s", flush=True)
    K = a.max_order; n = (1 << K) * W; tiles = []
    c = (np.arange(n) + 0.5) / n
    X, Y = np.meshgrid(c, c)
    for f in range(12):
        lat, lon = xyf2ll(X, Y, f)
        lvl = sample(img, lat, lon)
        for order in range(K, -1, -1):
            m = 1 << order
            for iy in range(m):
                for ix in range(m):
                    rel = tile_rel(order, npix(order, f, ix, iy))
                    save(a.out, rel, lvl[:, iy * W:(iy + 1) * W, ix * W:(ix + 1) * W], a.quality); tiles.append(rel)
            if order: hh = lvl.shape[1] // 2; lvl = lvl.reshape(3, hh, 2, hh, 2).mean((2, 4))
        print(f"[moon] face {f} done {time.time()-t0:.0f}s", flush=True)
    tiles.sort()
    with open(os.path.join(a.out, "tiles.txt"), "w") as fh: fh.write("\n".join(tiles) + "\n")
    orders = {}
    for r in tiles: k = int(r.split("/")[0][6:]); orders[k] = orders.get(k, 0) + 1
    by = sum(os.path.getsize(os.path.join(a.out, r)) for r in tiles)
    json.dump({"made": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "lat": "authalic", "ellipsoid": "Moon",
               "source": "EqualTiles Moon colour from NASA SVS CGI Moon Kit 2025 (lroc_color_16bit_srgb, 27360x13680, sRGB)",
               "attribution": "NASA's Scientific Visualization Studio, CGI Moon Kit; LROC: NASA/GSFC/Arizona State University", "license": "public domain (NASA)",
               "kind": "raster", "format": "webp", "width": W, "quality": a.quality, "minOrder": 0, "maxOrder": K, "pixelOrder": K + 8,
               "orders": orders, "bytes": by, "tiles": len(tiles), "tileList": "tiles.txt"},
              open(os.path.join(a.out, "index.json"), "w"), ensure_ascii=False)
    print(f"[moon] {len(tiles)} tiles {by / 1e6:.1f} MB {time.time()-t0:.0f}s", flush=True)

if __name__ == "__main__": main()
