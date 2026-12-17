#!/usr/bin/env python3
# Sentinel-2 の EqualTiles（bake-healpix-s2.py の出力）で、人のいない平らな所の N11 タイルだけ WebP の質を下げる（2026-12-17・Kenji
# 「N10に落とさず、５０％を使うのは？」「標高差がある程度ある地域も外したい」「進めて」）。
#
#   質 80 のまま：N11 タイルかその隣 8 枚に、ESA WorldCover の市街地（50）か畑（40）がある所／親の N10 タイル（約 3 km 四方）の
#                 標高差が --relief（既定 150 m）以上の所
#   質 --q（既定 50）：それ以外の N11（森・草地・砂漠・氷・湿地などの平らな所）。N10 以下は質 80 のまま。
#   被覆：WorldCover 2021 の 3° の COG の縮小版（約 150 m・最も近い画素）をタイルあたり 4×4 点で引く。
#   標高：AWS の Terrain Tiles（terrarium・z8・約 300〜600 m）を N10 タイルあたり 6×6 点で引いて max−min。
#
#   --phase=mask    ：<out>/q50.txt（質を下げる N11 の相対パス）と数を書く
#   --phase=apply   ：<out> を <dst> に APFS の複製（cp -c）で写し、q50.txt のタイルだけ <dst> で質を下げて書き直す（<out> は触らない）
#   使い方：python3 s2-quality-mask.py --face=1 --out=face1 --phase=mask ; … --phase=apply --dst=face1-q
import argparse, io, json, math, os, sys, time, subprocess, urllib.request
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.argv_saved = sys.argv; sys.argv = [sys.argv[0]]
import importlib.util
_spec = importlib.util.spec_from_file_location("bake", os.path.join(HERE, "bake-healpix-s2.py")); B = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(B)
sys.argv = sys.argv_saved
O = 11; N = 1 << O
LAND_KEEP = (40, 50)

def demorton(m):
    x = np.zeros_like(m); y = np.zeros_like(m)
    for b in range(O):
        x |= ((m >> (2 * b)) & 1) << b; y |= ((m >> (2 * b + 1)) & 1) << b
    return x, y

def tile_ll(f, ix, iy, k):
    """タイル（段 O の格子 ix, iy）の中の k×k 点の経緯度（[タイル, k*k]）"""
    u = (np.arange(k) + 0.5) / k
    X = (ix[:, None, None] + u[None, None, :]) / N; Y = (iy[:, None, None] + u[None, :, None]) / N
    X, Y = np.broadcast_arrays(X, Y)
    la, lo = B.xyf2ll(X.reshape(len(ix), -1), Y.reshape(len(ix), -1), f)
    return la, lo

def landcover(idx, la, lo):
    """WorldCover の縮小版（3° を 2250 画素）から最も近い画素の分類（la, lo は 1 次元）"""
    import rasterio
    from rasterio.enums import Resampling
    out = np.zeros(la.shape, np.uint8)
    ca = (np.floor(la / 3) * 3).astype(int); co = (np.floor(lo / 3) * 3).astype(int)
    key = ca * 1000 + co; order = np.argsort(key, kind="stable"); ks = key[order]
    cuts = np.flatnonzero(np.diff(ks)) + 1; starts = np.r_[0, cuts]; ends = np.r_[cuts, len(ks)]
    def one(i):
        sel = order[starts[i]:ends[i]]; a, o = int(ca[sel[0]]), int(co[sel[0]])
        k = idx["map"].get(B.cname(a, o))
        if not k: return sel, None
        for t in range(5):
            try:
                with rasterio.open("/vsicurl/" + B.MAP_BUCKET + k) as d:
                    arr = d.read(1, out_shape=(2250, 2250), resampling=Resampling.nearest); break
            except Exception:
                if t == 4: raise
                time.sleep(5 * (t + 1))
        r = np.clip(((a + 3 - la[sel]) / 3 * 2250).astype(int), 0, 2249); c = np.clip(((lo[sel] - o) / 3 * 2250).astype(int), 0, 2249)
        return sel, arr[r, c]
    with ThreadPoolExecutor(8) as ex:
        for sel, v in ex.map(one, range(len(starts))):
            if v is not None: out[sel] = v
    return out

TT = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/8/{x}/{y}.png"
def relief(la, lo, cache):
    """Terrain Tiles z8 から各点の標高（la, lo は 1 次元・メルカトルの範囲外は nan）"""
    z = 8; n = 1 << z
    lat = np.clip(la, -85.05, 85.05)
    xf = (lo + 180) / 360 * n; yf = (1 - np.log(np.tan(np.radians(lat)) + 1 / np.cos(np.radians(lat))) / np.pi) / 2 * n
    tx = np.clip(xf.astype(int), 0, n - 1); ty = np.clip(yf.astype(int), 0, n - 1)
    px = np.clip(((xf - tx) * 256).astype(int), 0, 255); py = np.clip(((yf - ty) * 256).astype(int), 0, 255)
    key = tx * n + ty; uk = np.unique(key)
    def get(kk):
        if kk in cache: return kk, cache[kk]
        x, y = divmod(int(kk), n)
        p = os.path.join(cache["_dir"], f"{x}-{y}.png")
        if not os.path.exists(p):
            for t in range(5):
                try: urllib.request.urlretrieve(TT.format(x=x, y=y), p + ".tmp"); os.replace(p + ".tmp", p); break
                except Exception:
                    if t == 4: raise
                    time.sleep(3 * (t + 1))
        a = np.asarray(Image.open(p).convert("RGB"), np.float32)
        return kk, a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    with ThreadPoolExecutor(16) as ex:
        for kk, h in ex.map(get, [k for k in uk if k not in cache]): cache[kk] = h
    out = np.empty(la.shape, np.float32)
    for kk in uk:
        m = key == kk; out[m] = cache[kk][py[m], px[m]]
    return out

def phase_mask(a):
    out = a.out; f = a.face; t0 = time.time()
    idx = B.load_index(out)
    rels = [l.strip() for l in open(os.path.join(out, f"tiles-down-{f}.txt")) if l.startswith(f"Norder{O}/")]
    rels = sorted(set(rels))
    nn = np.array([int(r.rsplit("Npix", 1)[1][:-5]) for r in rels], np.int64) - f * 4 ** O
    ix, iy = demorton(nn)
    print(f"[q] face {f}: {len(rels)} N{O} tiles", flush=True)
    # 1) 被覆：タイルごとに市街地・畑が有るか
    keep = np.zeros((N, N), bool); have = np.zeros((N, N), bool); have[iy, ix] = True
    CH = 200_000
    for s in range(0, len(rels), CH):
        la, lo = tile_ll(f, ix[s:s + CH], iy[s:s + CH], 4)
        lc = landcover(idx, la.ravel(), lo.ravel()).reshape(la.shape)
        hit = np.isin(lc, LAND_KEEP).any(1)
        keep[iy[s:s + CH][hit], ix[s:s + CH][hit]] = True
        print(f"[q]   landcover {min(s + CH, len(rels))}/{len(rels)}  {time.time() - t0:.0f}s", flush=True)
    k0 = keep.copy()   # 隣 8 枚へ広げる
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dx or dy: keep |= np.roll(np.roll(k0, dy, 0), dx, 1)
    n_land = int((keep & have).sum()); kdil = keep.copy()
    # 2) 標高差：まだ 50 候補の N11 の親 N10 ごとに
    cand = have & ~keep
    py10, px10 = np.nonzero(cand.reshape(N // 2, 2, N // 2, 2).any((1, 3)))
    cache = {"_dir": a.tt_cache}; os.makedirs(a.tt_cache, exist_ok=True)
    steep = np.zeros((N // 2, N // 2), bool)
    for s in range(0, len(px10), CH):
        bx, by = px10[s:s + CH], py10[s:s + CH]
        u = (np.arange(6) + 0.5) / 6
        X = (bx[:, None, None] + u[None, None, :]) / (N // 2); Y = (by[:, None, None] + u[None, :, None]) / (N // 2)
        X, Y = np.broadcast_arrays(X, Y)
        la, lo = B.xyf2ll(X.reshape(len(bx), -1), Y.reshape(len(bx), -1), f)
        h = relief(la.ravel(), lo.ravel(), cache).reshape(la.shape)
        st = (h.max(1) - h.min(1)) >= a.relief
        steep[by[st], bx[st]] = True
        print(f"[q]   relief {min(s + CH, len(px10))}/{len(px10)} N10  terrain tiles {len(cache) - 1}  {time.time() - t0:.0f}s", flush=True)
    keep |= np.repeat(np.repeat(steep, 2, 0), 2, 1)
    low = have & ~keep
    sel = low[iy, ix]
    q50 = [r for r, s_ in zip(rels, sel) if s_]
    with open(os.path.join(out, "q50.txt"), "w") as fh: fh.write("\n".join(q50) + ("\n" if q50 else ""))
    by = sum(os.path.getsize(os.path.join(out, r)) for r in q50)
    st = {"face": f, "n11": len(rels), "keep_landcover": n_land, "keep_relief": int((have & ~kdil & np.repeat(np.repeat(steep, 2, 0), 2, 1)).sum()),
          "q50": len(q50), "q50_share": len(q50) / max(1, len(rels)), "q50_bytes_q80": by, "relief_m": a.relief, "q": a.q}
    json.dump(st, open(os.path.join(out, "q50-stats.json"), "w"))
    print(f"[q] face {f}: q{a.q} for {len(q50)}/{len(rels)} N{O} tiles ({len(q50)/max(1,len(rels)):.0%}) = {by/1e9:.2f} GB at q80  {time.time() - t0:.0f}s", flush=True)

def _requal(args):
    p, q = args
    im = Image.open(p); im.load()
    tmp = p + ".tmp"
    if im.mode == "RGBA": im.save(tmp, "WEBP", quality=q, method=4, exact=False)
    else: im.convert("RGB").save(tmp, "WEBP", quality=q, method=4)
    os.replace(tmp, p)   # p は複製側（cp -c の写し）＝書き直すと元とは別のブロックになる
    return os.path.getsize(p)

def phase_apply(a):
    src, dst = os.path.abspath(a.out), os.path.abspath(a.dst)
    if os.path.exists(dst): raise SystemExit(f"{dst} が既にある")
    t0 = time.time()
    subprocess.run(["cp", "-Rc", src, dst], check=True)
    rels = [l.strip() for l in open(os.path.join(src, "q50.txt")) if l.strip()]
    jobs = [(os.path.join(dst, r), a.q) for r in rels]
    if a.q_keep < 80:   # 予算（全球 100 GB）に収めるため、残す側の N11 も質を下げる
        low = set(rels)
        rest = sorted({l.strip() for l in open(os.path.join(src, f"tiles-down-{a.face}.txt")) if l.startswith(f"Norder{O}/")} - low)
        jobs += [(os.path.join(dst, r), a.q_keep) for r in rest]
    with ProcessPoolExecutor(a.jobs) as ex:
        tot = sum(ex.map(_requal, jobs, chunksize=256))
    ij = os.path.join(dst, "index.json")
    if os.path.exists(ij):
        d = json.load(open(ij)); d["quality"] = f"{a.q} for empty flat Norder{O} tiles (q50.txt), {a.q_keep} for other Norder{O} tiles, 80 for Norder 0-{O - 1}"; json.dump(d, open(ij, "w"), ensure_ascii=False)
    print(f"[q] apply: {len(jobs)} tiles rewritten at q{a.q} = {tot/1e9:.2f} GB  {time.time() - t0:.0f}s  → {dst}", flush=True)

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--face", type=int, required=True); ap.add_argument("--out", required=True)
    ap.add_argument("--phase", choices=["mask", "apply"], required=True); ap.add_argument("--dst", default=None)
    ap.add_argument("--relief", type=float, default=300); ap.add_argument("--q", type=int, default=50); ap.add_argument("--q-keep", type=int, default=80)
    ap.add_argument("--jobs", type=int, default=6); ap.add_argument("--tt-cache", default=os.path.expanduser("~/gis-hub/s2/terrain-z8"))
    a = ap.parse_args()
    phase_mask(a) if a.phase == "mask" else phase_apply(a)
