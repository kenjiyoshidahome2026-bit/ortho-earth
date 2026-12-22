#!/usr/bin/env python3
# 惑星（火星・水星・金星）の色の WebP タイルの山を焼く（2026-12-22・月の bake-healpix-moon-color.py と同じ番地・向き・出力の形）。--body で天体（bake-healpix-planet-dem.py の BODIES）。
#   火星：USGS Viking MDIM2.1 Colorized 232 m（3 帯・影は焼き込み）→ --max-order 6（画素 order 14・約 212 m）
#   水星：USGS MESSENGER MDIS Enhanced Color 665 m（3 帯）→ --max-order 4（画素 order 12・約 610 m）
#   金星：USGS Magellan SAR LeftLook 225 m（白黒のレーダー＝1 帯は灰色の 3 帯に）→ --max-order 7（画素 order 15・約 190 m）・穴は --src2 RightLook 225 m → C3-MDIR 2025 m の順に埋める
# 元は正距円筒（球・惑星中心緯度・東経）。緯度の直し（z → 等積緯度 → 測地緯度 → 惑星中心緯度）は標高の焼き器と同じ。
# 画素の段＝タイルの段 + 8（256 px）。粗い段は子の 2×2 の平均。
# 元は大きい（10 GB 級）＝全部は読まない：塊（タイル Norder max(2, K−4) の 1 枚＝一辺 4096 画素まで）ごとに窓を読む。塊より粗い段は塊の平均から。
# 無い画素（nodata）は --src2 があればそこから（明るさ・色合いは極の輪＝|緯度| 50° より上で主の元に合わせた倍率を全体に 1 つ＝白黒の予備も着色）、それでも無ければ周りからなめらかに埋める（fill_nan）。
#   水星：--src2 MDIS Basemap BDR 166 m（白黒）で極の穴を埋める（Kenji 2026-12-22「穴は埋めましょう」）。
# 使い方（repo の根から・GDAL の Python が要る）：
#   python3 -I packages/ortho-core/scripts/bake-healpix-planet-color.py --body mars --src <元.tif> --out <山> [--src2 <予備.tif> …（何本でも・順に）] [--max-order 6] [--jobs 7] [--faces 0,…,11]
#   HPX_AUTHALIC=1 ORTHO_ELLIPSOID=MARS node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=<山> --out=<束>
import argparse, importlib.util, json, os, time
import warnings
import numpy as np
from multiprocessing import Pool
from osgeo import gdal
gdal.UseExceptions()
_spec = importlib.util.spec_from_file_location("planetdem", os.path.join(os.path.dirname(os.path.abspath(__file__)), "bake-healpix-planet-dem.py"))
md = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(md)
W = 256
BLOCK = 2      # 塊の段（main で max(2, K−4) に決める）
# 天体ごとの色の既定（段・出典）
COLOR = {
    "mars": dict(order=6, source="USGS Mars Viking MDIM2.1 Colorized Global Mosaic 232m", attribution="NASA/JPL Viking Orbiter; USGS Astrogeology MDIM 2.1; colorization NASA Ames", license="public domain (NASA/USGS)"),
    "mercury": dict(order=4, source="USGS Mercury MESSENGER MDIS Basemap Enhanced Color Mosaic Global 665m", attribution="NASA/JHUAPL/Carnegie Institution of Washington MESSENGER MDIS; USGS Astrogeology", license="public domain (NASA/USGS)"),
    "venus": dict(order=7, source="USGS Venus Magellan SAR global mosaic (radar backscatter, greyscale; gaps from C3-MDIR 2025m)", attribution="NASA/JPL Magellan; USGS Astrogeology", license="public domain (NASA/USGS)"),
}

G = {}
def opn(src):
    s = md.open_src(src); n = s["ds"].RasterCount
    s["bands"] = [s["ds"].GetRasterBand(i + 1 if n >= 3 else 1) for i in range(3)]   # 1 帯（レーダー）＝灰色の 3 帯
    return s
def init(src, src2, body, block, ratios):
    global BLOCK
    md.setbody(body); BLOCK = block; G["s"] = opn(src); G["s2"] = [opn(x) for x in src2]; G["k"] = ratios

def lowres(s, n=1440):
    """元を粗く（横 n 画素）読んだ写し（GDAL が間引く）。sample_rgb にそのまま渡せる形"""
    m = round(n * s["H"] / s["W"]); f = s["W"] / n
    a = np.stack([b.ReadAsArray(buf_xsize=n, buf_ysize=m) for b in s["bands"]]).astype(np.float32)
    if s["nodata"] is not None: a[:, (a == s["nodata"]).any(0)] = np.nan
    return dict(s, a=a, W=n, H=m, dx=s["dx"] * f, dy=s["dy"] * s["H"] / m)

GRID = 0.25   # 倍率の地図の刻み（度）＝緯度経度の格子 720×1440

def boxblur(a, r):
    """格子 (…, 緯度, 経度) を半径 r 画素の箱で 3 回ならす（経度は回り込み・緯度は端を伸ばす）＝ほぼガウス"""
    for _ in range(3):
        p = np.concatenate([a[..., -r:], a, a[..., :r]], -1); c = np.cumsum(p, -1, dtype=np.float64)
        c = np.concatenate([np.zeros(c.shape[:-1] + (1,)), c], -1); a = ((c[..., 2 * r + 1:] - c[..., :-2 * r - 1]) / (2 * r + 1)).astype(np.float32)
        p = np.concatenate([np.repeat(a[..., :1, :], r, -2), a, np.repeat(a[..., -1:, :], r, -2)], -2); c = np.cumsum(p, -2, dtype=np.float64)
        c = np.concatenate([np.zeros(c.shape[:-2] + (1,) + c.shape[-1:]), c], -2); a = ((c[..., 2 * r + 1:, :] - c[..., :-2 * r - 1, :]) / (2 * r + 1)).astype(np.float32)
    return a

def tint(s, s2s, radius_deg=2.0):
    """予備の元ごとの倍率の地図（帯×緯度×経度・GRID 度刻み）。
    その場所の近く（半径 radius_deg 度）で、それまでに埋まった物と予備の元の両方がある所の平均の比。両方が無い所は周りから押し広げる。
    全体で 1 つの倍率だと、場所により明るさが合わず、極にくさび形の区画が出た（2026-12-22 金星）。塊ごとの倍率は四角が見えた（水星の南極）＝なめらかな地図にする"""
    a = lowres(s)
    lat, lon = np.meshgrid(np.arange(90 - GRID / 2, -90, -GRID), np.arange(-180 + GRID / 2, 180, GRID), indexing="ij")
    comp = np.stack([md.bilinear(a["a"][i], *md.pixxy(a, lat, lon), None) for i in range(3)])
    r = max(1, round(radius_deg / GRID / 1.7)); maps = []
    for s2 in s2s:
        b = lowres(s2); vb = np.stack([md.bilinear(b["a"][i], *md.pixxy(b, lat, lon), None) for i in range(3)])
        ok = (~np.isnan(comp).any(0) & ~np.isnan(vb).any(0)).astype(np.float32)
        with np.errstate(invalid="ignore", divide="ignore"):
            k = boxblur(np.nan_to_num(comp) * ok, r) / boxblur(np.nan_to_num(vb) * ok, r)
            w = boxblur(ok, r)
        k[:, w < 0.05] = np.nan; k[~np.isfinite(k)] = np.nan
        k = np.clip(boxblur(fill_nan(k), r), 0.2, 5.0).astype(np.float32)
        maps.append(k)
        miss = np.isnan(comp[0]); comp[:, miss] = (vb * k)[:, miss]
    return maps

def tint_at(k, lat, lon):
    """倍率の地図 k を緯度経度で双一次に読む（経度は回り込み）"""
    y = np.clip((90 - GRID / 2 - lat) / GRID, 0, k.shape[1] - 1.000001); x = ((lon + 180 - GRID / 2) / GRID) % k.shape[2]
    y0 = np.floor(y).astype(int); x0 = np.floor(x).astype(int); fy = (y - y0)[None]; fx = (x - x0)[None]; x1 = (x0 + 1) % k.shape[2]
    return (k[:, y0, x0] * (1 - fx) + k[:, y0, x1] * fx) * (1 - fy) + (k[:, y0 + 1, x0] * (1 - fx) + k[:, y0 + 1, x1] * fx) * fy

def sample_rgb(s, lat, lon):
    """3 帯を双一次（窓は 1 回だけ決める）。無い所は NaN"""
    Wd, H = s["W"], s["H"]
    px, py = md.pixxy(s, lat, lon)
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
    """無い画素（両方の元に無い所＝金星の極など）は周りからなめらかに埋める（押し上げ・引き下ろし＝粗い段の平均を細かい段へ戻す）。
    平らな一色にしない（2026-12-22 Kenji「穴は埋めましょう」）。塊じゅう無ければ 0"""
    if not np.isnan(a).any(): return a
    lv = [a]
    while lv[-1].shape[1] > 1 and np.isnan(lv[-1]).any():
        c = lv[-1]; h = c.shape[1] // 2; w = c.shape[2] // 2
        q = c[:, :h * 2, :w * 2].reshape(c.shape[0], h, 2, w, 2)
        with np.errstate(invalid="ignore"), warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning); m = np.nanmean(q, axis=(2, 4))
        lv.append(m)
    out = np.nan_to_num(lv[-1], nan=0.0)
    for c in reversed(lv[:-1]):
        up = np.repeat(np.repeat(out, 2, axis=1), 2, axis=2)
        up = np.pad(up, ((0, 0), (0, c.shape[1] - up.shape[1]), (0, c.shape[2] - up.shape[2])), mode="edge")
        hole = np.isnan(c); out = np.where(hole, up, c)
        for _ in range(4):   # 穴の中だけ 4 近傍の平均でならす（段の継ぎ目の段差を消す）
            p_ = np.pad(out, ((0, 0), (1, 1), (1, 1)), mode="edge")
            out = np.where(hole, (p_[:, :-2, 1:-1] + p_[:, 2:, 1:-1] + p_[:, 1:-1, :-2] + p_[:, 1:-1, 2:]) / 4, out)
    return out

def bake_block(args):
    """塊（タイル Norder BLOCK の 1 枚）の中の Norder BLOCK..K のタイルを焼き、塊の平均（W×W）を返す"""
    K, f, nb, out, q = args
    ib, jb = md.demorton(nb); span = 1 << (K - BLOCK); n = span * W      # 塊の一辺の画素
    c = (np.arange(n) + 0.5) / n
    X, Y = np.meshgrid((ib + c) / (1 << BLOCK), (jb + c) / (1 << BLOCK))
    lat, lon = md.xyf2ll(X, Y, f)
    lvl = sample_rgb(G["s"], lat, lon)
    for s2, k in zip(G["s2"], G["k"]):   # 予備の元を順に（金星＝RightLook 225 m → C3-MDIR 2025 m）・明るさと色合いはその場所の倍率の地図 k（tint）
        if not np.isnan(lvl[0]).any(): break
        miss = np.isnan(lvl[0]); v2 = sample_rgb(s2, lat, lon) * tint_at(k, lat, lon)
        lvl[:, miss] = v2[:, miss]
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
    ap.add_argument("--body", required=True, choices=sorted(COLOR)); ap.add_argument("--src", required=True); ap.add_argument("--out", required=True)
    ap.add_argument("--src2", action="append", default=[]); ap.add_argument("--max-order", type=int, default=0); ap.add_argument("--quality", type=int, default=85)
    ap.add_argument("--jobs", type=int, default=7); ap.add_argument("--faces", default="0,1,2,3,4,5,6,7,8,9,10,11")
    a = ap.parse_args()
    faces = [int(x) for x in a.faces.split(",")]
    global BLOCK
    md.setbody(a.body); C = COLOR[a.body]
    src = os.path.expanduser(a.src); out = os.path.expanduser(a.out); os.makedirs(out, exist_ok=True)
    src2 = [os.path.expanduser(x) for x in a.src2]
    K = a.max_order or C["order"]; BLOCK = max(2, K - 4)
    if K < 2: raise SystemExit("--max-order は 2 以上")
    s = md.open_src(src)
    print(f"[{a.body}-color] order {K} block {BLOCK} src {s['W']}x{s['H']} bands {s['ds'].RasterCount} R={s['R']} lon0={s['lon0']} nodata={s['nodata']}{' src2 ' + ','.join(os.path.basename(x) for x in src2) if src2 else ''}", flush=True)
    t0 = time.time(); tiles = []; nanpx = 0
    blocks = {}   # (面, 塊の番号) → Norder BLOCK の画素
    jobs = [(K, f, nb, out, a.quality) for f in faces for nb in range(4 ** BLOCK)]
    s = opn(src); s2s = [opn(x) for x in src2]   # 開いた物を持っておく（帯は元の dataset が生きている間だけ使える）
    ratios = tint(s, s2s)
    for x, k in zip(src2, ratios): print(f"[{a.body}-color] tint {os.path.basename(x)} × " + ", ".join(f"{np.percentile(k[i], 5):.3f}–{np.median(k[i]):.3f}–{np.percentile(k[i], 95):.3f}" for i in range(3)) + " (5%–median–95%)", flush=True)
    with Pool(a.jobs, initializer=init, initargs=(src, src2, a.body, BLOCK, ratios)) as pool:
        for i, (f, nb, lvl, rels, nan) in enumerate(pool.imap_unordered(bake_block, jobs)):
            blocks[(f, nb)] = lvl; tiles += rels; nanpx += nan
            el = time.time() - t0
            print(f"[{a.body}-color] block {i + 1}/{len(jobs)} {el:.0f}s eta {el / (i + 1) * (len(jobs) - i - 1):.0f}s nan_px {nanpx}", flush=True)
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
    json.dump({"made": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "lat": "authalic", "ellipsoid": md.BODY["name"],
               "source": C["source"], "attribution": C["attribution"], "license": C["license"],
               "kind": "raster", "format": "webp", "width": W, "quality": a.quality, "minOrder": 0, "maxOrder": K, "pixelOrder": K + 8,
               "orders": orders, "faces": faces, "bytes": by, "tiles": len(tiles), "tileList": "tiles.txt"},
              open(os.path.join(out, "index.json"), "w"), ensure_ascii=False)
    print(f"[{a.body}-color] {len(tiles)} tiles {by / 1e6:.1f} MB {time.time() - t0:.0f}s", flush=True)

if __name__ == "__main__": main()
