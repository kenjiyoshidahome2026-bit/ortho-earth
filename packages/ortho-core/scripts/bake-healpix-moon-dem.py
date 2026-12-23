#!/usr/bin/env python3
# 月の標高の原版（EqualTiles・HEALPix NESTED・球 1737.4 km＝緯度は asin(z)）を焼く。
# 出力は地球の原版（bake-healpix-dem.mjs）と同じ形：<out>/Norder{k}/Dir{d}/Npix{n}.webp（512 px・可逆 WebP・mapbox の符号化・列＝ix・行＝iy）
#   → encode-healpix-dem-step.mjs（hpxd 版 3）→ pack-healpix-pmtiles.mjs。
# 画素の段＝タイルの段 + 9（512 px）。--order 6 ＝画素 order 15（約 54 m）。
# 元（高さ＝DN×0.5 m・基準球 1737.4 km の上）と使う緯度帯（境は 0.25° でなめらかにつなぐ）：
#   |緯度| < 60°   SLDEM2015（LOLA＋かぐや TC・59 m・正距円筒）
#   60〜75°        LOLA 118 m（全球・正距円筒）＝どこでも在る土台
#   75〜80°N       LOLA 北極 30 m（極ステレオ）を 2×2 平均した 60 m
#   80°N〜         LOLA 北極 20 m（極ステレオ）を 2×2 平均した 40 m
#   60〜80°S       Barker 2023 南極 60 m（極ステレオ・float の m）
#   80°S〜         Barker 2023 南極 20 m を 2×2 平均した 40 m
# --data の置き方（元の名前のまま・URL は docs/design/healpix.md §10）：
#   Lunar_LRO_LOLAKaguya_DEMmerge_60N60S_512ppd.tif・Lunar_LRO_LOLA_Global_LDEM_118m_Mar2014.tif
#   north/ldem_80n_20m.{img,lbl}・north/ldem_75n_30m.{img,lbl}・south/LDEM_80S_20MPP_ADJ.TIF・south/LDEM_60S_60MPP_ADJ.TIF
#   極の 4 枚は初回に <data>/work/*.raw（float32・2×2 平均した物）へ直す（gdal_translate・数秒）。
# 使い方（repo の根から・GDAL の Python が要る）：
#   python3 -I packages/ortho-core/scripts/bake-healpix-moon-dem.py --data <dir> --out bake-out/hpx/moon-dem [--faces 0,…,11] [--order 6] [--jobs 7] [--limit N]
#   HPX_AUTHALIC=1 ORTHO_ELLIPSOID=Moon node packages/ortho-core/scripts/encode-healpix-dem-step.mjs --in=bake-out/hpx/moon-dem --out=bake-out/hpx/moon-hpxd --orders=0,2,4,6 --units=6,4,2,0 [--shard=i/4 → --merge=4]
#   HPX_AUTHALIC=1 ORTHO_ELLIPSOID=Moon node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=bake-out/hpx/moon-hpxd --out=bake-out/hpx/moon-hpxd-pm
import argparse, json, os, sys, time
import numpy as np
from multiprocessing import Pool
from osgeo import gdal
gdal.UseExceptions()

R = 1737400.0
W = 512
D2R = np.pi / 180
JRLL = np.array([2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]); JPLL = np.array([1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7])

def xyf2ll(x, y, f):
    jr = JRLL[f] - x - y
    nr = np.where(jr < 1, jr, np.where(jr > 3, 4 - jr, 1.0))
    z = np.where(jr < 1, 1 - nr * nr / 3, np.where(jr > 3, nr * nr / 3 - 1, (2 - jr) * 2 / 3))
    t = np.mod(JPLL[f] * nr + x - y, 8)
    phi = np.where(nr < 1e-15, 0, np.pi / 4 * t / np.maximum(nr, 1e-15))
    lat = np.degrees(np.arcsin(np.clip(z, -1, 1)))
    lon = np.degrees(phi); lon = np.where(lon >= 180, lon - 360, lon)
    return lat, lon

def morton(ix, iy):
    r = 0
    for b in range(30): r |= ((ix >> b) & 1) << (2 * b) | ((iy >> b) & 1) << (2 * b + 1)
    return r
def demorton(n):
    ix = iy = 0
    for b in range(30): ix |= ((n >> (2 * b)) & 1) << b; iy |= ((n >> (2 * b + 1)) & 1) << b
    return ix, iy
def tile_rel(order, n): return f"Norder{order}/Dir{n // 10000 * 10000}/Npix{n}.webp"

def bilinear(a, px, py, nodata=-32768):
    """a[行, 列] を (px, py)（画素の中心＝整数）で双一次に。無い所（nodata・外）は NaN"""
    H, Wd = a.shape
    x0 = np.floor(px).astype(np.int64); y0 = np.floor(py).astype(np.int64)
    fx = (px - x0).astype(np.float32); fy = (py - y0).astype(np.float32)
    ok = (x0 >= 0) & (y0 >= 0) & (x0 + 1 < Wd) & (y0 + 1 < H)
    x0c = np.clip(x0, 0, Wd - 2); y0c = np.clip(y0, 0, H - 2)
    v00 = a[y0c, x0c].astype(np.float32); v01 = a[y0c, x0c + 1].astype(np.float32)
    v10 = a[y0c + 1, x0c].astype(np.float32); v11 = a[y0c + 1, x0c + 1].astype(np.float32)
    bad = (v00 == nodata) | (v01 == nodata) | (v10 == nodata) | (v11 == nodata) | ~ok
    out = v00 * (1 - fy) * (1 - fx) + v01 * (1 - fy) * fx + v10 * fy * (1 - fx) + v11 * fy * fx
    out[bad] = np.nan
    return out

# 極の元を float32 の生の格子へ（2×2 平均・無い＝nodata のまま）。名前・元・縮小率
PREP = (("n80_40m", "north/ldem_80n_20m.lbl", 50), ("n75_60m", "north/ldem_75n_30m.lbl", 50),
        ("s80_40m", "south/LDEM_80S_20MPP_ADJ.TIF", 50), ("s60_60m", "south/LDEM_60S_60MPP_ADJ.TIF", 100))
def prep(data):
    os.makedirs(os.path.join(data, "work"), exist_ok=True)
    for name, src, pct in PREP:
        dst = os.path.join(data, "work", name + ".raw")
        if os.path.exists(dst): continue
        print(f"[moon-dem] prep {src} -> work/{name}.raw", flush=True)
        gdal.Translate(dst, os.path.join(data, src), format="ENVI", outputType=gdal.GDT_Float32, resampleAlg="average", widthPct=pct, heightPct=pct)

G = {}
def init(data):
    G["sl"] = gdal.Open(os.path.join(data, "Lunar_LRO_LOLAKaguya_DEMmerge_60N60S_512ppd.tif"))
    G["lo"] = gdal.Open(os.path.join(data, "Lunar_LRO_LOLA_Global_LDEM_118m_Mar2014.tif"))
    G["n80"] = np.memmap(os.path.join(data, "work/n80_40m.raw"), np.float32, "r", shape=(15200, 15200))
    G["n75"] = np.memmap(os.path.join(data, "work/n75_60m.raw"), np.float32, "r", shape=(15248, 15248))
    G["s80"] = np.memmap(os.path.join(data, "work/s80_40m.raw"), np.float32, "r", shape=(15200, 15200))
    G["s60"] = np.memmap(os.path.join(data, "work/s60_60m.raw"), np.float32, "r", shape=(31040, 31040))

def sample_eqc(ds, lat, lon, lat_top, ppd):
    """正距円筒（西端 −180°・上端 lat_top・ppd 画素/度）の窓を読んで双一次。日付変更線をまたぐ窓は 2 つ読んで継ぐ"""
    Wd, H = ds.RasterXSize, ds.RasterYSize
    px = (lon + 180) * ppd - 0.5; py = (lat_top - lat) * ppd - 0.5
    if px.max() - px.min() > Wd / 2: px = np.where(px < Wd / 2, px + Wd, px)
    c0 = int(np.floor(px.min())) - 1; c1 = int(np.floor(px.max())) + 3
    r0 = max(0, int(np.floor(py.min())) - 1); r1 = min(H, int(np.floor(py.max())) + 3)
    if r1 <= r0: return np.full(lat.shape, np.nan, np.float32)
    b = ds.GetRasterBand(1)
    def cols(a0, a1):   # 列 a0..a1（Wd をまたいでよい・負もよい）
        parts, c = [], a0
        while c < a1:
            cm = c % Wd; n = min(a1 - c, Wd - cm)
            parts.append(b.ReadAsArray(cm, r0, n, r1 - r0)); c += n
        return np.hstack(parts)
    a = cols(c0, c1)
    return bilinear(a, px - c0, py - r0) * 0.5

def sample_ps(arr, lat, lon, origin, pix, scale=0.5, south=False):
    """極ステレオ（球・中心 90°N／90°S・縮尺 1 は極）の配列（左上 (−origin, origin)・画素 pix m）を双一次。高さ＝値×scale"""
    if south:
        r = 2 * R * np.tan(np.pi / 4 + lat * D2R / 2); x = r * np.sin(lon * D2R); y = r * np.cos(lon * D2R)
    else:
        r = 2 * R * np.tan(np.pi / 4 - lat * D2R / 2); x = r * np.sin(lon * D2R); y = -r * np.cos(lon * D2R)
    px = (x + origin) / pix - 0.5; py = (origin - y) / pix - 0.5
    H = arr.shape[0]
    if px.max() < -1 or py.max() < -1 or px.min() > H or py.min() > H: return np.full(lat.shape, np.nan, np.float32)
    c0 = max(0, int(np.floor(px.min())) - 1); c1 = min(H, int(np.floor(px.max())) + 3)
    r0 = max(0, int(np.floor(py.min())) - 1); r1 = min(H, int(np.floor(py.max())) + 3)
    if c1 <= c0 or r1 <= r0: return np.full(lat.shape, np.nan, np.float32)
    a = np.asarray(arr[r0:r1, c0:c1])
    return bilinear(a, px - c0, py - r0) * scale

def blend(h, v, w):
    ok = ~np.isnan(v) & (w > 0)
    h[ok] = np.where(np.isnan(h[ok]), v[ok], h[ok] * (1 - w[ok]) + v[ok] * w[ok])   # 土台が無い所（極の真上など）は元をそのまま
    return h

def bake_tile(args):
    order, f, n, out = args
    rel = tile_rel(order, f * 4 ** order + n); p = os.path.join(out, rel)
    if os.path.exists(p): return rel, 0, 0
    ix, iy = demorton(n); m = 1 << order
    c = (np.arange(W) + 0.5) / W
    X, Y = np.meshgrid((ix + c) / m, (iy + c) / m)          # [行＝iy の軸, 列＝ix の軸]
    lat, lon = xyf2ll(X, Y, f)
    al = np.abs(lat)
    h = sample_eqc(G["lo"], lat, lon, 90.0, 256.0)           # 土台（全球）
    if lat.max() > 74.5:
        h = blend(h, sample_ps(G["n75"], lat, lon, 457440.0, 60.0), np.clip((lat - 75) / 0.25, 0, 1))
    if lat.max() > 79.5:
        h = blend(h, sample_ps(G["n80"], lat, lon, 304000.0, 40.0), np.clip((lat - 80) / 0.25, 0, 1))
    if lat.min() < -59.5:
        h = blend(h, sample_ps(G["s60"], lat, lon, 931200.0, 60.0, 1.0, True), np.clip((-lat - 59.75) / 0.25, 0, 1))
    if lat.min() < -79.5:
        h = blend(h, sample_ps(G["s80"], lat, lon, 304000.0, 40.0, 1.0, True), np.clip((-lat - 80) / 0.25, 0, 1))
    if al.min() < 60.5:
        h = blend(h, sample_eqc(G["sl"], lat, lon, 60.0, 512.0), np.clip((60 - al) / 0.25, 0, 1))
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
    return rel, nan, float(np.nanmin(h)) if nan < h.size else 0.0

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True); ap.add_argument("--out", required=True)
    ap.add_argument("--faces", default="0,1,2,3"); ap.add_argument("--order", type=int, default=6)
    ap.add_argument("--jobs", type=int, default=7); ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args()
    data = os.path.expanduser(a.data); out = os.path.expanduser(a.out); os.makedirs(out, exist_ok=True)
    prep(data)
    faces = [int(x) for x in a.faces.split(",")]
    jobs = [(a.order, f, n, out) for f in faces for n in range(4 ** a.order)]
    if a.limit: jobs = jobs[:: max(1, len(jobs) // a.limit)][: a.limit]
    t0 = time.time(); done = nanpx = 0
    with Pool(a.jobs, initializer=init, initargs=(data,)) as pool:
        for rel, nan, _ in pool.imap_unordered(bake_tile, jobs, chunksize=4):
            done += 1; nanpx += nan
            if done % 256 == 0 or done == len(jobs):
                el = time.time() - t0
                print(f"[moon-dem] {done}/{len(jobs)} {el:.0f}s eta {el / done * (len(jobs) - done):.0f}s nan_px {nanpx}", flush=True)
    tiles = sorted(os.path.relpath(os.path.join(d, x), out) for d, _, fs in os.walk(out) for x in fs if x.endswith(".webp"))
    with open(os.path.join(out, "tiles.txt"), "w") as fh: fh.write("\n".join(tiles) + "\n")
    json.dump({"made": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "lat": "authalic", "ellipsoid": "Moon",
               "source": "Moon elevation (m above the 1737.4 km sphere): SLDEM2015 (|lat|<60), LOLA LDEM 118 m (60-75N), LOLA polar 30 m / 20 m (75N- / 80N-), Barker et al. 2023 south polar 60 m / 20 m (60S- / 80S-)",
               "attribution": "NASA LRO LOLA Team; JAXA SELENE/Kaguya Team (SLDEM2015, Barker et al. 2016); Barker et al. 2023 (PSJ 4:183)", "license": "public domain (NASA) / JAXA terms",
               "kind": "raster-dem", "format": "webp", "encoding": "mapbox", "zeroIsNoData": False, "width": W, "minOrder": a.order, "maxOrder": a.order, "pixelOrder": a.order + 9,
               "faces": sorted({int(t.split("Npix")[1][:-5]) // 4 ** a.order for t in tiles}), "tiles": len(tiles), "tileList": "tiles.txt"}, open(os.path.join(out, "index.json"), "w"), ensure_ascii=False)
    print(f"[moon-dem] {len(tiles)} tiles, {time.time() - t0:.0f}s", flush=True)

if __name__ == "__main__": main()
