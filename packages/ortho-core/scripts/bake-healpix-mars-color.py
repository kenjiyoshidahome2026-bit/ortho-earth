#!/usr/bin/env python3
# 火星の色（USGS Mars Viking MDIM2.1 Colorized Global Mosaic 232m・Mars_Viking_MDIM21_ClrMosaic_global_232m.tif・正距円筒・球 3396190 m・惑星中心緯度・東経・3 帯 8 bit）を
# EqualTiles（HEALPix NESTED・IAU 2015 の楕円体・等積緯度）の WebP タイルの山に焼く（2026-12-22・月の bake-healpix-moon-color.py と同じ番地・向き・出力の形）。
# 緯度の直し（z → 等積緯度 → 測地緯度 → 惑星中心緯度）は bake-healpix-mars-dem.py と同じ。
# 画素の段＝タイルの段 + 8（256 px）。--max-order 6 ＝画素 order 14（約 212 m＝元の 232 m に合う）。粗い段は子の 2×2 の平均。
# 元は 12 GB ＝全部は読まない：タイル Norder 2 の塊（16×16 枚＝4096² 画素）ごとに窓を読む（1 塊 約 200 MB）。Norder 1・0 は Norder 2 の平均から。
# 使い方（repo の根から・GDAL の Python が要る）：
#   python3 -I packages/ortho-core/scripts/bake-healpix-mars-color.py --src Mars_Viking_MDIM21_ClrMosaic_global_232m.tif --out bake-out/hpx/mars-color [--max-order 6] [--jobs 7] [--faces 0,…,11]
#   HPX_AUTHALIC=1 ORTHO_ELLIPSOID=MARS node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=bake-out/hpx/mars-color --out=bake-out/hpx/mars-color-pm
import argparse, importlib.util, json, os, time
import numpy as np
from multiprocessing import Pool
from osgeo import gdal
gdal.UseExceptions()
_spec = importlib.util.spec_from_file_location("marsdem", os.path.join(os.path.dirname(os.path.abspath(__file__)), "bake-healpix-mars-dem.py"))
md = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(md)
W = 256
BLOCK = 2      # 塊の段（タイル Norder 2）

G = {}
def init(src):
    G.update(md.open_src(src)); G["bands"] = [G["ds"].GetRasterBand(i + 1) for i in range(3)]

def sample_rgb(lat, lon):
    """3 帯を双一次（窓は 1 回だけ決める）。無い所は NaN"""
    s = G; Wd, H = s["W"], s["H"]
    px = (lon * s["k"] - s["x0"]) / s["dx"] - 0.5; py = (lat * s["k"] - s["y0"]) / s["dy"] - 0.5
    if px.max() - px.min() > Wd / 2: px = np.where(px < Wd / 2, px + Wd, px)
    c0 = int(np.floor(px.min())) - 1; c1 = int(np.floor(px.max())) + 3
    r0 = max(0, int(np.floor(py.min())) - 1); r1 = min(H, int(np.floor(py.max())) + 3)
    py = np.clip(py - r0, 0, r1 - r0 - 1.000001); px = px - c0
    out = np.empty((3,) + lat.shape, np.float32)
    for i, b in enumerate(s["bands"]):
        parts, c = [], c0
        while c < c1:
            cm = c % Wd; n = min(c1 - c, Wd - cm); parts.append(b.ReadAsArray(cm, r0, n, r1 - r0)); c += n
        out[i] = md.bilinear(np.hstack(parts), px, py, s["nodata"])
    return out

def save(out, rel, rgb, q):
    p = os.path.join(out, rel); os.makedirs(os.path.dirname(p), exist_ok=True)
    m = gdal.GetDriverByName("MEM").Create("", W, W, 3, gdal.GDT_Byte)
    for b in range(3): m.GetRasterBand(b + 1).WriteArray(np.clip(np.rint(rgb[b]), 0, 255).astype(np.uint8))
    tmp = p + ".tmp.webp"
    gdal.GetDriverByName("WEBP").CreateCopy(tmp, m, options=[f"QUALITY={q}"])
    if os.path.exists(tmp + ".aux.xml"): os.remove(tmp + ".aux.xml")
    os.replace(tmp, p)

def fill_nan(a):
    """無い画素（元の継ぎ目など・まれ）は塊の帯ごとの平均で埋める"""
    if not np.isnan(a).any(): return a
    m = np.nanmean(a, axis=(1, 2), keepdims=True)
    return np.where(np.isnan(a), np.nan_to_num(m, nan=0.0), a)

def bake_block(args):
    """塊（タイル Norder BLOCK の 1 枚）の中の Norder BLOCK..K のタイルを焼き、塊の平均（W×W）を返す"""
    K, f, nb, out, q = args
    ib, jb = md.demorton(nb); span = 1 << (K - BLOCK); n = span * W      # 塊の一辺の画素
    c = (np.arange(n) + 0.5) / n
    X, Y = np.meshgrid((ib + c) / (1 << BLOCK), (jb + c) / (1 << BLOCK))
    lat, lon = md.xyf2ll(X, Y, f)
    lvl = sample_rgb(lat, lon)
    nan = int(np.isnan(lvl[0]).sum()); lvl = fill_nan(lvl)
    rels = []
    for order in range(K, BLOCK - 1, -1):
        m = 1 << (order - BLOCK)
        for iy in range(m):
            for ix in range(m):
                gx, gy = ib * m + ix, jb * m + iy
                rel = md.tile_rel(order, f * 4 ** order + md.morton(gx, gy))
                save(out, rel, lvl[:, iy * W:(iy + 1) * W, ix * W:(ix + 1) * W], q); rels.append(rel)
        if order > BLOCK: hh = lvl.shape[1] // 2; lvl = lvl.reshape(3, hh, 2, hh, 2).mean((2, 4))
    return f, nb, lvl, rels, nan

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True); ap.add_argument("--out", required=True)
    ap.add_argument("--max-order", type=int, default=6); ap.add_argument("--quality", type=int, default=85)
    ap.add_argument("--jobs", type=int, default=7); ap.add_argument("--faces", default="0,1,2,3,4,5,6,7,8,9,10,11")
    a = ap.parse_args()
    faces = [int(x) for x in a.faces.split(",")]
    src = os.path.expanduser(a.src); out = os.path.expanduser(a.out); os.makedirs(out, exist_ok=True)
    K = a.max_order
    if K < BLOCK: raise SystemExit(f"--max-order は {BLOCK} 以上")
    s = md.open_src(src)
    print(f"[mars-color] src {s['W']}x{s['H']} bands {s['ds'].RasterCount} R={s['R']} nodata={s['nodata']}", flush=True)
    t0 = time.time(); tiles = []; nanpx = 0
    blocks = {}   # (面, 塊の番号) → Norder BLOCK の画素
    jobs = [(K, f, nb, out, a.quality) for f in faces for nb in range(4 ** BLOCK)]
    with Pool(a.jobs, initializer=init, initargs=(src,)) as pool:
        for i, (f, nb, lvl, rels, nan) in enumerate(pool.imap_unordered(bake_block, jobs)):
            blocks[(f, nb)] = lvl; tiles += rels; nanpx += nan
            el = time.time() - t0
            print(f"[mars-color] block {i + 1}/{len(jobs)} {el:.0f}s eta {el / (i + 1) * (len(jobs) - i - 1):.0f}s nan_px {nanpx}", flush=True)
    for f in faces:   # Norder BLOCK−1..0 は塊の平均を並べて
        m = 1 << BLOCK; face = np.empty((3, m * W, m * W), np.float32)
        for nb in range(4 ** BLOCK):
            ix, iy = md.demorton(nb); face[:, iy * W:(iy + 1) * W, ix * W:(ix + 1) * W] = blocks[(f, nb)]
        for order in range(BLOCK - 1, -1, -1):
            hh = face.shape[1] // 2; face = face.reshape(3, hh, 2, hh, 2).mean((2, 4)); mm = 1 << order
            for iy in range(mm):
                for ix in range(mm):
                    rel = md.tile_rel(order, f * 4 ** order + md.morton(ix, iy))
                    save(out, rel, face[:, iy * W:(iy + 1) * W, ix * W:(ix + 1) * W], a.quality); tiles.append(rel)
    tiles.sort()
    with open(os.path.join(out, "tiles.txt"), "w") as fh: fh.write("\n".join(tiles) + "\n")
    orders = {}
    for r in tiles: k = int(r.split("/")[0][6:]); orders[k] = orders.get(k, 0) + 1
    by = sum(os.path.getsize(os.path.join(out, r)) for r in tiles)
    json.dump({"made": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "lat": "authalic", "ellipsoid": "MARS",
               "source": "EqualTiles Mars colour from USGS Mars Viking MDIM2.1 Colorized Global Mosaic 232m (planetocentric source resampled to IAU 2015 ellipsoid authalic latitude)",
               "attribution": "NASA/JPL Viking Orbiter; USGS Astrogeology MDIM 2.1; colorization NASA Ames", "license": "public domain (NASA/USGS)",
               "kind": "raster", "format": "webp", "width": W, "quality": a.quality, "minOrder": 0, "maxOrder": K, "pixelOrder": K + 8,
               "orders": orders, "faces": faces, "bytes": by, "tiles": len(tiles), "tileList": "tiles.txt"},
              open(os.path.join(out, "index.json"), "w"), ensure_ascii=False)
    print(f"[mars-color] {len(tiles)} tiles {by / 1e6:.1f} MB {time.time() - t0:.0f}s", flush=True)

if __name__ == "__main__": main()
