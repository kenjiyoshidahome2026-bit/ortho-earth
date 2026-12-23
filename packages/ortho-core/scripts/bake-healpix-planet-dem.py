#!/usr/bin/env python3
# 惑星（火星・水星・金星）の標高の原版（EqualTiles・HEALPix NESTED・天体の楕円体／球・等積緯度）を焼く（2026-12-22・Kenji「火星の HEALPix も揃えよう」「月と同じやり方で」
#   「データが小さいので、HF/R2共に焼いて」）。--body で天体を選ぶ（下の BODIES）。月は bake-healpix-moon-dem.py（元が多い）。
# 出力は月・地球の原版と同じ形：<out>/Norder{k}/Dir{d}/Npix{n}.webp（512 px・可逆 WebP・mapbox の符号化・列＝ix・行＝iy）
#   → encode-healpix-dem-step.mjs（hpxd 版 3）→ pack-healpix-pmtiles.mjs（面ごとに回して上げる＝bake-healpix-planet-faces.sh）。
# 画素の段＝タイルの段 + 9（512 px）。
#   火星 --order 5＝画素 order 14（約 212 m）：USGS MOLA＋HRSC Blended DEM 200 m v2（Fergason, Hare & Laura 2018・int16 m・高さ＝MOLA のアレオイドから）
#   水星 --order 3＝画素 order 12（約 610 m）：USGS MESSENGER Global DEM 665 m v2（半径 2439.4 km の球から）
#   金星 --order 2＝画素 order 11（約 3.0 km）：USGS Magellan Global Topography 4641 m v02（半径 6051.0 km から＝IAU の 6051.8 km の球へ −800 m）
# 元は正距円筒（球・惑星中心緯度・東経）。緯度の直し：HEALPix の z → 等積緯度 ξ → 測地緯度 φ（healpix.ts と同じ級数）→ 惑星中心緯度 ψ＝atan((b/a)² tan φ)
#   （火星で最大 0.34°≈20 km の差。球の天体では ψ＝ξ）→ 元を引く。
# 使い方（repo の根から・GDAL の Python が要る）：
#   python3 -I packages/ortho-core/scripts/bake-healpix-planet-dem.py --body mars --src <元.tif> --out <原版> [--faces 0,…,11] [--order 5] [--jobs 7] [--limit N]
#   HPX_AUTHALIC=1 ORTHO_ELLIPSOID=MARS node packages/ortho-core/scripts/encode-healpix-dem-step.mjs --in=<原版> --out=<hpxd> --orders=1,3,5 --units=4,2,0
#   HPX_AUTHALIC=1 ORTHO_ELLIPSOID=MARS node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=<hpxd> --out=<束>
import argparse, json, os, time
import numpy as np
from multiprocessing import Pool
from osgeo import gdal
gdal.UseExceptions()

W = 512
JRLL = np.array([2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]); JPLL = np.array([1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7])
# 天体（ellipsoid.ts と同じ a・b・名前）。inv＝φ − ξ＝Σ inv[k]·sin(2(k+1)ξ)（healpix.ts の HPX_AUTH_COEFS と同じ）。hadd＝元の高さに足す m（基準面の違い）
BODIES = {
    "mars": dict(name="MARS", a=3396190.0, b=3376200.0, hadd=0.0, order=5,
                 inv=(0.0039363501583690928, 8.9101603421374351e-6, 2.7632438415482466e-8, 9.7434848130265585e-11),
                 source="Mars elevation (m above the MOLA areoid): USGS Mars MGS MOLA - MEX HRSC Blended DEM Global 200m v2",
                 attribution="NASA/GSFC MGS MOLA Science Team; ESA/DLR/FU Berlin Mars Express HRSC; Fergason, Hare & Laura 2018 (USGS Astrogeology)",
                 license="MOLA: CC0 / HRSC: CC BY-SA 3.0 IGO"),
    "mercury": dict(name="MERCURY", a=2439400.0, b=2439400.0, hadd=0.0, order=3, inv=(0, 0, 0, 0),
                 source="Mercury elevation (m above the 2439.4 km sphere): USGS Mercury MESSENGER Global DEM 665m v2",
                 attribution="NASA/JHUAPL/Carnegie Institution of Washington MESSENGER; USGS Astrogeology (Becker et al. 2016)", license="public domain (NASA/USGS)"),
    "venus": dict(name="VENUS", a=6051800.0, b=6051800.0, hadd=6051000.0 - 6051800.0, order=2, inv=(0, 0, 0, 0), fill=True,
                 source="Venus elevation (m above the 6051.8 km IAU sphere; source radius 6051.0 km + DN, shifted by -800 m): USGS Venus Magellan Global Topography 4641m v02",
                 attribution="NASA/JPL Magellan; USGS Astrogeology", license="public domain (NASA/USGS)"),
}
A = B = 0.0; INV = (0, 0, 0, 0); BODY = {}
def setbody(name):
    """天体を決める（worker でも呼ぶ＝macOS の spawn では大域が初めに戻る）"""
    global A, B, INV, BODY
    BODY = BODIES[name]; A, B, INV = BODY["a"], BODY["b"], BODY["inv"]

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
    proj = srs is None or srs.IsProjected()
    pp = (lambda n: srs.GetProjParm(n, 0.0)) if srs and proj else (lambda n: 0.0)
    if abs(pp("standard_parallel_1")) > 1e-9 or abs(pp("latitude_of_origin")) > 1e-9: raise SystemExit(f"{src}: 標準緯線・原点の緯度が 0 でない")
    if gt[2] or gt[4]: raise SystemExit(f"{src}: 回転した格子")
    k = (np.pi / 180 * R) if proj else 1.0       # 度 → 投影の単位（m）
    # 中央経線（水星の DEM は 180°＝並びが 0〜360°E）・偽東距／偽北距も見る
    return dict(ds=ds, band=b, x0=gt[0], dx=gt[1], y0=gt[3], dy=gt[5], k=k, W=ds.RasterXSize, H=ds.RasterYSize,
                lon0=pp("central_meridian"), fe=pp("false_easting"), fn=pp("false_northing"),
                nodata=b.GetNoDataValue(), scale=b.GetScale() or 1.0, offset=b.GetOffset() or 0.0, R=R)

def pixxy(s, lat, lon):
    """(緯度, 経度)（度）→ 元の画素の座標（画素の中心＝整数）。経度は ±180 を回す（窓読みが Wd で回る）"""
    d = np.mod(lon - s["lon0"] + 180.0, 360.0) - 180.0
    px = (d * s["k"] + s["fe"] - s["x0"]) / s["dx"] - 0.5; py = (lat * s["k"] + s["fn"] - s["y0"]) / s["dy"] - 0.5
    return px, py

def filled(src, nodata):
    """穴（nodata）を周りから埋めた写し（金星の Magellan の穴＝極を中心に 2.6%）。<src>.filled.tif に 1 回だけ作る"""
    dst = src + ".filled.tif"
    if os.path.exists(dst): return dst
    print(f"[planet-dem] fill nodata -> {os.path.basename(dst)}", flush=True)
    ds = gdal.Translate(dst + ".tmp.tif", src, format="GTiff", creationOptions=["TILED=YES", "COMPRESS=DEFLATE", "BIGTIFF=IF_SAFER"])
    b = ds.GetRasterBand(1)
    gdal.FillNodata(targetBand=b, maskBand=None, maxSearchDist=max(ds.RasterXSize, ds.RasterYSize), smoothingIterations=2)
    b.FlushCache(); ds = None
    os.replace(dst + ".tmp.tif", dst)
    return dst

def init(src, body): setbody(body); G.update(open_src(src))

def sample(lat, lon):
    """元（正距円筒）の窓を読んで双一次。経度 ±180 をまたぐ窓は 2 つ読んで継ぐ"""
    s = G; Wd, H = s["W"], s["H"]
    px, py = pixxy(s, lat, lon)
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
    return bilinear(a, px - c0, py, s["nodata"]) * s["scale"] + s["offset"] + BODY["hadd"]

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
    ap.add_argument("--body", required=True, choices=sorted(BODIES)); ap.add_argument("--src", required=True); ap.add_argument("--out", required=True)
    ap.add_argument("--faces", default="0,1,2,3,4,5,6,7,8,9,10,11"); ap.add_argument("--order", type=int, default=0)
    ap.add_argument("--jobs", type=int, default=7); ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args()
    setbody(a.body); a.order = a.order or BODY["order"]
    src = os.path.expanduser(a.src); out = os.path.expanduser(a.out); os.makedirs(out, exist_ok=True)
    if BODY.get("fill"): src = filled(src, open_src(src)["nodata"])   # 穴を埋めた写しから焼く（目録の source に書く）
    s = open_src(src)
    print(f"[{a.body}-dem] order {a.order} src {s['W']}x{s['H']} R={s['R']} nodata={s['nodata']} scale={s['scale']} offset={s['offset']}", flush=True)
    faces = [int(x) for x in a.faces.split(",")]
    jobs = [(a.order, f, n, out) for f in faces for n in range(4 ** a.order)]
    if a.limit: jobs = jobs[:: max(1, len(jobs) // a.limit)][: a.limit]
    t0 = time.time(); done = nanpx = 0; lo, hi = np.inf, -np.inf
    with Pool(a.jobs, initializer=init, initargs=(src, a.body)) as pool:
        for rel, nan, mn, mx in pool.imap_unordered(bake_tile, jobs, chunksize=4):
            done += 1; nanpx += nan
            if not np.isnan(mn): lo = min(lo, mn); hi = max(hi, mx)
            if done % 256 == 0 or done == len(jobs):
                el = time.time() - t0
                print(f"[{a.body}-dem] {done}/{len(jobs)} {el:.0f}s eta {el / done * (len(jobs) - done):.0f}s nan_px {nanpx} range {lo:.0f}..{hi:.0f} m", flush=True)
    tiles = sorted(os.path.relpath(os.path.join(d, x), out) for d, _, fs in os.walk(out) for x in fs if x.endswith(".webp"))
    with open(os.path.join(out, "tiles.txt"), "w") as fh: fh.write("\n".join(tiles) + "\n")
    json.dump({"made": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "lat": "authalic", "ellipsoid": BODY["name"],
               "source": BODY["source"] + ("; nodata gaps filled by inverse-distance interpolation (GDAL FillNodata)" if BODY.get("fill") else ""), "attribution": BODY["attribution"], "license": BODY["license"],
               "kind": "raster-dem", "format": "webp", "encoding": "mapbox", "zeroIsNoData": False, "width": W, "minOrder": a.order, "maxOrder": a.order, "pixelOrder": a.order + 9,
               "faces": sorted({int(t.split("Npix")[1][:-5]) // 4 ** a.order for t in tiles}), "tiles": len(tiles), "tileList": "tiles.txt"}, open(os.path.join(out, "index.json"), "w"), ensure_ascii=False)
    print(f"[{a.body}-dem] {len(tiles)} tiles, {time.time() - t0:.0f}s", flush=True)

if __name__ == "__main__": main()
