#!/usr/bin/env python3
# 火星の標高の原版（EqualTiles・HEALPix NESTED・IAU 2015 の楕円体 3396.19／3376.20 km・等積緯度）を焼く（2026-12-22・Kenji「火星の HEALPix も揃えよう」「月と同じやり方で」）。
# 出力は月・地球の原版と同じ形：<out>/Norder{k}/Dir{d}/Npix{n}.webp（512 px・可逆 WebP・mapbox の符号化・列＝ix・行＝iy）
#   → encode-healpix-dem-step.mjs（hpxd 版 3）→ pack-healpix-pmtiles.mjs。
# 画素の段＝タイルの段 + 9（512 px）。--order 5 ＝画素 order 14（約 212 m＝元の 200 m に合う）。
# 元：USGS Mars MGS MOLA - MEX HRSC Blended DEM Global 200m v2（Fergason, Hare & Laura 2018・Mars_HRSC_MOLA_BlendDEM_Global_200mp_v2.tif・
#   正距円筒・球 3396190 m・惑星中心緯度・東経・int16 の m・高さ＝アレオイド（MOLA の重力の面）から）。
# 緯度の直し：HEALPix の z → 等積緯度 ξ → 測地緯度 φ（healpix.ts と同じ級数）→ 惑星中心緯度 ψ＝atan((b/a)² tan φ)（最大 0.34°≈20 km の差）→ 元を引く。
# 高さはアレオイドからのまま（火星の地図の「標高」＝オリンポス山 約 +21.2 km・ヘラス 約 −8.2 km）。
# 使い方（repo の根から・GDAL の Python が要る）：
#   python3 -I packages/ortho-core/scripts/bake-healpix-mars-dem.py --src Mars_HRSC_MOLA_BlendDEM_Global_200mp_v2.tif --out bake-out/hpx/mars-dem [--faces 0,…,11] [--order 5] [--jobs 7] [--limit N]
#   HPX_AUTHALIC=1 ORTHO_ELLIPSOID=MARS node packages/ortho-core/scripts/encode-healpix-dem-step.mjs --in=bake-out/hpx/mars-dem --out=bake-out/hpx/mars-hpxd --orders=1,3,5 --units=4,2,0
#   HPX_AUTHALIC=1 ORTHO_ELLIPSOID=MARS node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=bake-out/hpx/mars-hpxd --out=bake-out/hpx/mars-hpxd-pm
import argparse, json, os, time
import numpy as np
from multiprocessing import Pool
from osgeo import gdal
gdal.UseExceptions()

A, B = 3396190.0, 3376200.0          # IAU 2015 の火星（ellipsoid.ts の MARS）
W = 512
JRLL = np.array([2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]); JPLL = np.array([1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7])
# φ − ξ＝Σ INV[k]·sin(2(k+1)ξ)（healpix.ts の HPX_AUTH_COEFS.MARS.inv と同じ）
INV = (0.0039363501583690928, 8.9101603421374351e-6, 2.7632438415482466e-8, 9.7434848130265585e-11)

def xyf2ll(x, y, f):
    """面の座標 → (惑星中心緯度, 東経)（度・−180..180）"""
    jr = JRLL[f] - x - y
    nr = np.where(jr < 1, jr, np.where(jr > 3, 4 - jr, 1.0))
    z = np.where(jr < 1, 1 - nr * nr / 3, np.where(jr > 3, nr * nr / 3 - 1, (2 - jr) * 2 / 3))
    t = np.mod(JPLL[f] * nr + x - y, 8)
    phi = np.where(nr < 1e-15, 0, np.pi / 4 * t / np.maximum(nr, 1e-15))
    xi = np.arcsin(np.clip(z, -1, 1))
    g = xi + sum(c * np.sin(2 * (k + 1) * xi) for k, c in enumerate(INV))      # 測地緯度
    psi = np.arctan2((B / A) ** 2 * np.sin(g), np.cos(g))                      # 惑星中心緯度（極でも落ちない形）
    lon = np.degrees(phi); lon = np.where(lon >= 180, lon - 360, lon)
    return np.degrees(psi), lon

def morton(ix, iy):
    r = 0
    for b in range(30): r |= ((ix >> b) & 1) << (2 * b) | ((iy >> b) & 1) << (2 * b + 1)
    return r
def demorton(n):
    ix = iy = 0
    for b in range(30): ix |= ((n >> (2 * b)) & 1) << b; iy |= ((n >> (2 * b + 1)) & 1) << b
    return ix, iy
def tile_rel(order, n): return f"Norder{order}/Dir{n // 10000 * 10000}/Npix{n}.webp"

def bilinear(a, px, py, nodata):
    """a[行, 列] を (px, py)（画素の中心＝整数）で双一次。無い所（nodata・外）は NaN"""
    H, Wd = a.shape
    x0 = np.floor(px).astype(np.int64); y0 = np.floor(py).astype(np.int64)
    fx = (px - x0).astype(np.float32); fy = (py - y0).astype(np.float32)
    ok = (x0 >= 0) & (y0 >= 0) & (x0 + 1 < Wd) & (y0 + 1 < H)
    x0c = np.clip(x0, 0, Wd - 2); y0c = np.clip(y0, 0, H - 2)
    v00 = a[y0c, x0c].astype(np.float32); v01 = a[y0c, x0c + 1].astype(np.float32)
    v10 = a[y0c + 1, x0c].astype(np.float32); v11 = a[y0c + 1, x0c + 1].astype(np.float32)
    bad = ~ok
    if nodata is not None: bad |= (v00 == nodata) | (v01 == nodata) | (v10 == nodata) | (v11 == nodata)
    out = v00 * (1 - fy) * (1 - fx) + v01 * (1 - fy) * fx + v10 * fy * (1 - fx) + v11 * fy * fx
    out[bad] = np.nan
    return out

G = {}
def open_src(src):
    """元を開いて、正距円筒（球・標準緯線 0）の画素の換算を決める。違う形なら止める"""
    ds = gdal.Open(src); b = ds.GetRasterBand(1)
    gt = ds.GetGeoTransform(); srs = ds.GetSpatialRef()
    R = srs.GetSemiMajor() if srs else A
    if srs and abs(srs.GetSemiMinor() - R) > 1: raise SystemExit(f"{src}: 元が球でない（{R}／{srs.GetSemiMinor()}）")
    if srs and srs.IsProjected() and abs(srs.GetProjParm("standard_parallel_1", 0.0)) > 1e-9: raise SystemExit(f"{src}: 標準緯線が 0 でない")
    if gt[2] or gt[4]: raise SystemExit(f"{src}: 回転した格子")
    k = (np.pi / 180 * R) if (srs is None or srs.IsProjected()) else 1.0       # 度 → 投影の単位（m）
    return dict(ds=ds, band=b, x0=gt[0], dx=gt[1], y0=gt[3], dy=gt[5], k=k, W=ds.RasterXSize, H=ds.RasterYSize,
                nodata=b.GetNoDataValue(), scale=b.GetScale() or 1.0, offset=b.GetOffset() or 0.0, R=R)

def init(src): G.update(open_src(src))

def sample(lat, lon):
    """元（正距円筒）の窓を読んで双一次。経度 ±180 をまたぐ窓は 2 つ読んで継ぐ"""
    s = G; Wd, H = s["W"], s["H"]
    px = (lon * s["k"] - s["x0"]) / s["dx"] - 0.5; py = (lat * s["k"] - s["y0"]) / s["dy"] - 0.5
    if px.max() - px.min() > Wd / 2: px = np.where(px < Wd / 2, px + Wd, px)
    c0 = int(np.floor(px.min())) - 1; c1 = int(np.floor(px.max())) + 3
    r0 = max(0, int(np.floor(py.min())) - 1); r1 = min(H, int(np.floor(py.max())) + 3)
    if r1 <= r0: return np.full(lat.shape, np.nan, np.float32)
    def cols(a0, a1):
        parts, c = [], a0
        while c < a1:
            cm = c % Wd; n = min(a1 - c, Wd - cm)
            p = s["band"].ReadAsArray(cm, r0, n, r1 - r0)
            # 元の最後の列（経度 180° の際）は 3/4 の行が nodata（2026-12-22 M5 で実測）＝両隣（最後から 2 列目・最初の列）の平均で埋める
            if cm + n == Wd and s["nodata"] is not None:
                last = p[:, -1].astype(np.float32); bad = p[:, -1] == s["nodata"]
                if bad.any():
                    l2 = s["band"].ReadAsArray(Wd - 2, r0, 1, r1 - r0)[:, 0].astype(np.float32); f0 = s["band"].ReadAsArray(0, r0, 1, r1 - r0)[:, 0].astype(np.float32)
                    ok2, ok0 = l2 != s["nodata"], f0 != s["nodata"]
                    fill = np.where(ok2 & ok0, (l2 + f0) / 2, np.where(ok2, l2, np.where(ok0, f0, s["nodata"])))
                    p = p.copy(); p[bad, -1] = np.rint(fill[bad]).astype(p.dtype)
            parts.append(p); c += n
        return np.hstack(parts)
    a = cols(c0, c1)
    # 極の際：元の最上・最下の行の外（半画素）は端の行を延ばす
    py = np.clip(py - r0, 0, a.shape[0] - 1.000001)
    return bilinear(a, px - c0, py, s["nodata"]) * s["scale"] + s["offset"]

def bake_tile(args):
    order, f, n, out = args
    rel = tile_rel(order, f * 4 ** order + n); p = os.path.join(out, rel)
    if os.path.exists(p): return rel, 0, np.nan, np.nan
    ix, iy = demorton(n); m = 1 << order
    c = (np.arange(W) + 0.5) / W
    X, Y = np.meshgrid((ix + c) / m, (iy + c) / m)          # [行＝iy の軸, 列＝ix の軸]
    lat, lon = xyf2ll(X, Y, f)
    h = sample(lat, lon)
    nan = int(np.isnan(h).sum())
    v = np.rint((np.nan_to_num(h, nan=0.0) + 10000) * 10).astype(np.int64)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    md = gdal.GetDriverByName("MEM").Create("", W, W, 4, gdal.GDT_Byte)
    md.GetRasterBand(1).WriteArray((v >> 16).astype(np.uint8)); md.GetRasterBand(2).WriteArray(((v >> 8) & 255).astype(np.uint8))
    md.GetRasterBand(3).WriteArray((v & 255).astype(np.uint8)); md.GetRasterBand(4).WriteArray(np.where(np.isnan(h), 0, 255).astype(np.uint8))
    tmp = p + ".tmp.webp"
    gdal.GetDriverByName("WEBP").CreateCopy(tmp, md, options=["LOSSLESS=TRUE"])
    if os.path.exists(tmp + ".aux.xml"): os.remove(tmp + ".aux.xml")
    os.replace(tmp, p)
    return rel, nan, float(np.nanmin(h)) if nan < h.size else np.nan, float(np.nanmax(h)) if nan < h.size else np.nan

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True); ap.add_argument("--out", required=True)
    ap.add_argument("--faces", default="0,1,2,3,4,5,6,7,8,9,10,11"); ap.add_argument("--order", type=int, default=5)
    ap.add_argument("--jobs", type=int, default=7); ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args()
    src = os.path.expanduser(a.src); out = os.path.expanduser(a.out); os.makedirs(out, exist_ok=True)
    s = open_src(src)
    print(f"[mars-dem] src {s['W']}x{s['H']} R={s['R']} nodata={s['nodata']} scale={s['scale']} offset={s['offset']}", flush=True)
    faces = [int(x) for x in a.faces.split(",")]
    jobs = [(a.order, f, n, out) for f in faces for n in range(4 ** a.order)]
    if a.limit: jobs = jobs[:: max(1, len(jobs) // a.limit)][: a.limit]
    t0 = time.time(); done = nanpx = 0; lo, hi = np.inf, -np.inf
    with Pool(a.jobs, initializer=init, initargs=(src,)) as pool:
        for rel, nan, mn, mx in pool.imap_unordered(bake_tile, jobs, chunksize=4):
            done += 1; nanpx += nan
            if not np.isnan(mn): lo = min(lo, mn); hi = max(hi, mx)
            if done % 256 == 0 or done == len(jobs):
                el = time.time() - t0
                print(f"[mars-dem] {done}/{len(jobs)} {el:.0f}s eta {el / done * (len(jobs) - done):.0f}s nan_px {nanpx} range {lo:.0f}..{hi:.0f} m", flush=True)
    tiles = sorted(os.path.relpath(os.path.join(d, x), out) for d, _, fs in os.walk(out) for x in fs if x.endswith(".webp"))
    with open(os.path.join(out, "tiles.txt"), "w") as fh: fh.write("\n".join(tiles) + "\n")
    json.dump({"made": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "lat": "authalic", "ellipsoid": "MARS",
               "source": "Mars elevation (m above the MOLA areoid): USGS Mars MGS MOLA - MEX HRSC Blended DEM Global 200m v2 (planetocentric source resampled to IAU 2015 ellipsoid authalic latitude)",
               "attribution": "NASA/GSFC MGS MOLA Science Team; ESA/DLR/FU Berlin Mars Express HRSC; Fergason, Hare & Laura 2018 (USGS Astrogeology)", "license": "MOLA: CC0 / HRSC: CC BY-SA 3.0 IGO",
               "kind": "dem", "format": "webp", "encoding": "mapbox", "zeroIsNoData": False, "width": W, "minOrder": a.order, "maxOrder": a.order, "pixelOrder": a.order + 9,
               "faces": sorted({int(t.split("Npix")[1][:-5]) // 4 ** a.order for t in tiles}), "tiles": len(tiles), "tileList": "tiles.txt"}, open(os.path.join(out, "index.json"), "w"), ensure_ascii=False)
    print(f"[mars-dem] {len(tiles)} tiles, {time.time() - t0:.0f}s", flush=True)

if __name__ == "__main__": main()
