#!/usr/bin/env python3
# 金星の色（v3・2026-12-25 公開）の WebP タイルの山を焼く。レーダーの明るさ × 標高の色。
#   bake-healpix-planet-color.py（同じフォルダ・番地・向き・塊・粗い段・WebP の作り方はそちら）を読み込み、金星だけ色の付け方を変えたもの。
#   1) Magellan SAR LeftLook 225 m を画素 order K+9（K=6 で約 190 m）で読む。穴は --src2 RightLook 225 m → C3-MDIR 2025 m の順に埋め、それでも無ければ fill_nan
#   2) その格子でザラザラ（スペックル）を Lee フィルタで落とす（加法形・窓 5×5＝--lee-r 2・雑音の分散 --noise 150・1 回）＝クレーター・尾根の縁は残る
#   3) 2×2 平均で K 段（約 380 m）へ
#   4) 色＝標高（Magellan Global Topography 4641 m を 5×5 の中央値で点状の穴・とげを消した写し）：低地＝暗い茶橙 → 橙 → 高地＝淡い黄。明るさ＝レーダー。輝度だけ肩を丸める
#   段は N0..N6（--max-order 6）・256 px・WebP q85（--quality 85）
#
# 2026-12-25 に公開した束（HF KenjiYoshida/equaltiles-venus-color・R2 GIS/hpx/venus-color）を作った手順（V＝USGS Astrogeology から落とした元の置き場）：
#   0) 標高の下ごしらえ：bake-healpix-planet-dem.py --body venus が作る穴埋めの写し（<Topography>.filled.tif）を 5×5 の中央値に通す
#      python3 -I packages/ortho-core/scripts/bake-healpix-venus-dem-median.py $V/Venus_Magellan_Topography_Global_4641m_v02.tif.filled.tif dem-clean-med5.tif
#   1) 面ごとに焼く（面 0〜11・1 面 3 分前後）：
#      python3 -I packages/ortho-core/scripts/bake-healpix-venus-color.py \
#        --src  $V/Venus_Magellan_LeftLook_mosaic_global_225m.tif \
#        --src2 $V/Venus_Magellan_RightLook_mosaic_global_225m.tif \
#        --src2 $V/Venus_Magellan_C3-MDIR_Global_Mosaic_2025m.tif \
#        --dem  dem-clean-med5.tif --out color/f$f --faces $f --jobs 4
#      （他は既定のまま：--max-order 6 --quality 85 --lee-r 2 --lee-pass 1 --noise 150 --lo 40 --hi 235 --base 0.12 --gain 0.9 --gamma 1.1）
#   2) 束ねる（面ごと・repo の根から）。束ねる前に各 index.json の "trial" を外し、source / attribution を書き込んだ：
#      HPX_AUTHALIC=1 ORTHO_ELLIPSOID=VENUS node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=color/f$f --out=color-pm/f$f
#      → 12 面の faceN.pmtiles を 1 か所に集め、面ごとの index.json の faces を 1 つの index.json にまとめる（65,532 枚・約 260 MB）
#   調整用：--test 面,塊 で 1 塊だけ読み、Lee 無し／有りの灰色・標高・RGB を npz に書く
import argparse, importlib.util, json, os, time
import numpy as np
from multiprocessing import Pool
from osgeo import gdal
gdal.UseExceptions()
HERE = os.path.dirname(os.path.abspath(__file__))
def _load(name, fn):
    sp = importlib.util.spec_from_file_location(name, os.path.join(HERE, fn)); m = importlib.util.module_from_spec(sp); sp.loader.exec_module(m); return m
pc = _load("planetcolor", "bake-healpix-planet-color.py")   # opn, tint, tint_at, fill_nan, save, sample_rgb
md = pc.md
W = 256

# 標高（元 DN＝半径 6051.0 km からの m）→ 色（0..1）
PAL_H = np.array([-1500, 0, 700, 1800, 3200, 5500, 9000], np.float32)
PAL_C = np.array([[0.30, 0.13, 0.05], [0.50, 0.24, 0.08], [0.70, 0.38, 0.12], [0.85, 0.54, 0.20],
                  [0.90, 0.64, 0.30], [0.93, 0.72, 0.40], [0.95, 0.79, 0.52]], np.float32)
def palette(h):
    return np.stack([np.interp(h, PAL_H, PAL_C[:, i]).astype(np.float32) for i in range(3)])

def boxmean(a, r):
    """2 次元の箱の平均（半径 r・端は折り返し）"""
    p = np.pad(a, r, mode="reflect").astype(np.float64)
    c = np.cumsum(np.cumsum(p, 0), 1); c = np.pad(c, ((1, 0), (1, 0)))
    k = 2 * r + 1; H, Wd = a.shape
    s = c[k:k + H, k:k + Wd] - c[:H, k:k + Wd] - c[k:k + H, :Wd] + c[:H, :Wd]
    return (s / (k * k)).astype(np.float32)

def lee(x, r, noise):
    m = boxmean(x, r); v = np.maximum(boxmean(x * x, r) - m * m, 0)
    k = np.clip((v - noise) / np.maximum(v, 1e-6), 0, 1)
    return m + k * (x - m)

G = {}
def init(src, src2, dem, body, block, ratios, cfg):
    md.setbody(body); pc.BLOCK = block; G["s"] = pc.opn(src); G["s2"] = [pc.opn(x) for x in src2]; G["k"] = ratios
    G["dem"] = md.open_src(dem); G["block"] = block; G["cfg"] = cfg

def sample1(s, lat, lon):
    """1 帯（灰色）だけ双一次（sample_rgb の 1 帯版）"""
    Wd, H = s["W"], s["H"]; px, py = md.pixxy(s, lat, lon)
    if px.max() - px.min() > Wd / 2: px = np.where(px < Wd / 2, px + Wd, px)
    c0 = int(np.floor(px.min())) - 1; c1 = int(np.floor(px.max())) + 3
    r0 = max(0, int(np.floor(py.min())) - 1); r1 = min(H, int(np.floor(py.max())) + 3)
    py = np.clip(py - r0, 0, r1 - r0 - 1.000001); px = px - c0
    parts, c = [], c0
    b = s["bands"][0]
    while c < c1:
        cm = c % Wd; n = min(c1 - c, Wd - cm); parts.append(b.ReadAsArray(cm, r0, n, r1 - r0)); c += n
    return md.bilinear(np.hstack(parts), px, py, s["nodata"])

def sample_dem(s, lat, lon):
    Wd, H = s["W"], s["H"]; px, py = md.pixxy(s, lat, lon)
    a = s["band"].ReadAsArray().astype(np.float32) if "full" not in s else s["full"]
    s["full"] = a
    px = np.mod(px, Wd); py = np.clip(py, 0, H - 1.000001)
    x0 = np.floor(px).astype(np.int64); y0 = np.floor(py).astype(np.int64); fx = px - x0; fy = py - y0
    x1 = (x0 + 1) % Wd; y1 = np.minimum(y0 + 1, H - 1)
    return ((a[y0, x0] * (1 - fx) + a[y0, x1] * fx) * (1 - fy) + (a[y1, x0] * (1 - fx) + a[y1, x1] * fx) * fy).astype(np.float32)

def colourise(g, h, cfg):
    """g＝ザラザラを落としたレーダー（DN 0..255）・h＝標高（m）→ RGB（0..255）。
    明るさ＝レーダー（lo..hi を 0..1・base を足す）× 色（標高）→ 輝度だけ肩を丸める（マクスウェル山＝明るいレーダー×高い標高で白飛びした）"""
    t = np.clip((g - cfg["lo"]) / (cfg["hi"] - cfg["lo"]), 0, 1) ** cfg["gamma"]
    v = palette(h) * ((cfg["base"] + (1 - cfg["base"]) * t) * cfg["gain"] / 0.62)
    Y = 0.3 * v[0] + 0.59 * v[1] + 0.11 * v[2]
    Yp = (1 - np.exp(-1.2 * Y)) / (1 - np.exp(-1.2)) * 0.95
    return np.clip(255 * v * (Yp / np.maximum(Y, 1e-4)), 0, 255)

def block_pixels(K, f, nb, block, cfg):
    ib, jb = md.demorton(nb); span = 1 << (K - block); n = span * W; n2 = 2 * n
    c = (np.arange(n2) + 0.5) / n2
    X, Y = np.meshgrid((ib + c) / (1 << block), (jb + c) / (1 << block))
    lat, lon = md.xyf2ll(X, Y, f); del X, Y
    g = sample1(G["s"], lat, lon)
    for s2, k in zip(G["s2"], G["k"]):
        if not np.isnan(g).any(): break
        miss = np.isnan(g); v2 = sample1(s2, lat, lon) * pc.tint_at(k[:1], lat, lon)[0]
        g[miss] = v2[miss]
    nan = int(np.isnan(g).sum()); g = pc.fill_nan(g[None])[0]
    if cfg["lee_r"] > 0:
        for _ in range(cfg["lee_pass"]): g = lee(g, cfg["lee_r"], cfg["noise"])
    g = g.reshape(n, 2, n, 2).mean((1, 3))
    lat = lat[::2, ::2]; lon = lon[::2, ::2]     # 2×2 の左上＝半画素ずれ＝標高 4.6 km なので構わない
    h = sample_dem(G["dem"], lat, lon)
    return colourise(g, h, cfg), nan, g, h

def bake_block(args):
    K, f, nb, out, q = args; block = G["block"]
    ib, jb = md.demorton(nb)
    lvl, nan, _, _ = block_pixels(K, f, nb, block, G["cfg"])
    rels = []
    for order in range(K, block - 1, -1):
        m = 1 << (order - block)
        for iy in range(m):
            for ix in range(m):
                gx, gy = ib * m + ix, jb * m + iy
                rel = md.tile_rel(order, f * 4 ** order + md.morton(gx, gy))
                pc.save(out, rel, lvl[:, iy * W:(iy + 1) * W, ix * W:(ix + 1) * W], q); rels.append(rel)
        if order > block: hh = lvl.shape[1] // 2; lvl = lvl.reshape(3, hh, 2, hh, 2).mean((2, 4))
    return f, nb, lvl, rels, nan

def main():
    ap = argparse.ArgumentParser(description="金星の色（レーダー × 標高）の WebP タイルの山を焼く")
    ap.add_argument("--src", required=True); ap.add_argument("--src2", action="append", default=[]); ap.add_argument("--dem", required=True)
    ap.add_argument("--out", required=True); ap.add_argument("--max-order", type=int, default=6); ap.add_argument("--quality", type=int, default=85)
    ap.add_argument("--jobs", type=int, default=7); ap.add_argument("--faces", default="0")
    ap.add_argument("--lee-r", type=int, default=2); ap.add_argument("--lee-pass", type=int, default=1); ap.add_argument("--noise", type=float, default=150.0)
    ap.add_argument("--lo", type=float, default=40); ap.add_argument("--hi", type=float, default=235); ap.add_argument("--base", type=float, default=0.12)
    ap.add_argument("--gain", type=float, default=0.9); ap.add_argument("--gamma", type=float, default=1.1)
    ap.add_argument("--test", default="", help="面,塊 の 1 塊だけ読んで npz を書く（調整用）")
    a = ap.parse_args()
    cfg = dict(lee_r=a.lee_r, lee_pass=a.lee_pass, noise=a.noise, lo=a.lo, hi=a.hi, base=a.base, gain=a.gain, gamma=a.gamma)
    md.setbody("venus"); K = a.max_order; block = max(2, K - 4)
    out = os.path.expanduser(a.out); os.makedirs(out, exist_ok=True)
    s = pc.opn(a.src); s2s = [pc.opn(x) for x in a.src2]
    t0 = time.time(); ratios = pc.tint(s, s2s)
    print(f"[venus-color2] order {K} block {block} cfg {cfg} tint {time.time() - t0:.0f}s", flush=True)
    if a.test:
        f, nb = [int(x) for x in a.test.split(",")]
        init(a.src, a.src2, a.dem, "venus", block, ratios, dict(cfg, lee_r=0))
        rgb0, _, g0, h = block_pixels(K, f, nb, block, G["cfg"])
        G["cfg"] = cfg; rgb1, _, g1, _ = block_pixels(K, f, nb, block, cfg)
        np.savez(os.path.join(out, f"test-{f}-{nb}.npz"), g0=g0, g1=g1, h=h, rgb0=rgb0.astype(np.uint8), rgb1=rgb1.astype(np.uint8))
        print(f"test done {time.time() - t0:.0f}s g0 pct {np.percentile(g0, [5, 50, 95])} h pct {np.percentile(h, [5, 50, 95])}")
        return
    faces = [int(x) for x in a.faces.split(",")]
    jobs = [(K, f, nb, out, a.quality) for f in faces for nb in range(4 ** block)]
    blocks = {}; tiles = []; nanpx = 0
    with Pool(a.jobs, initializer=init, initargs=(a.src, a.src2, a.dem, "venus", block, ratios, cfg)) as pool:
        for i, (f, nb, lvl, rels, nan) in enumerate(pool.imap_unordered(bake_block, jobs)):
            blocks[(f, nb)] = lvl; tiles += rels; nanpx += nan
            el = time.time() - t0
            print(f"[venus-color2] block {i + 1}/{len(jobs)} {el:.0f}s nan_px {nanpx}", flush=True)
    for f in faces:
        m = 1 << block; face = np.empty((3, m * W, m * W), np.float32)
        for nb in range(4 ** block):
            ix, iy = md.demorton(nb); face[:, iy * W:(iy + 1) * W, ix * W:(ix + 1) * W] = blocks[(f, nb)]
        for order in range(block - 1, -1, -1):
            hh = face.shape[1] // 2; face = face.reshape(3, hh, 2, hh, 2).mean((2, 4)); mm = 1 << order
            for iy in range(mm):
                for ix in range(mm):
                    rel = md.tile_rel(order, f * 4 ** order + md.morton(ix, iy))
                    pc.save(out, rel, face[:, iy * W:(iy + 1) * W, ix * W:(ix + 1) * W], a.quality); tiles.append(rel)
    tiles.sort()
    with open(os.path.join(out, "tiles.txt"), "w") as fh: fh.write("\n".join(tiles) + "\n")
    orders = {}
    for r in tiles: k = int(r.split("/")[0][6:]); orders[k] = orders.get(k, 0) + 1
    by = sum(os.path.getsize(os.path.join(out, r)) for r in tiles)
    json.dump({"made": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "lat": "authalic", "ellipsoid": "VENUS", "trial": True, "cfg": cfg,
               "source": "USGS Venus Magellan SAR (despeckled, Lee) coloured by USGS Magellan Global Topography 4641m",
               "kind": "raster", "format": "webp", "width": W, "quality": a.quality, "minOrder": 0, "maxOrder": K, "pixelOrder": K + 8,
               "orders": orders, "faces": faces, "bytes": by, "tiles": len(tiles), "tileList": "tiles.txt"},
              open(os.path.join(out, "index.json"), "w"), ensure_ascii=False)
    print(f"[venus-color2] {len(tiles)} tiles {by / 1e6:.1f} MB {time.time() - t0:.0f}s", flush=True)

if __name__ == "__main__": main()
