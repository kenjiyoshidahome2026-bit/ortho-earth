#!/usr/bin/env python3
# 地理院の写真（全国最新写真（シームレス）・z18）を EqualTiles（HEALPix NESTED・等積緯度）の WebP タイルの山に焼く（2026-12-22・試し焼き）。
#
#   元：Smart Maps が地理院 seamlessphoto を PMTiles にした物（Source Cooperative・CC BY 4.0 国土地理院）
#       https://data.source.coop/smartmaps/japan-seamlessphoto/pmtiles/z18.pmtiles（z18 だけ・JPEG 256 px・約 2,816 万枚・425 GB）
#       → 区画ごとに `pmtiles extract --bbox` で手元に切り出した物（--src）を読む。
#   出力：<out>/Norder{k}/Dir{d}/Npix{n}.webp（256 px・列＝面の ix・行＝面の iy＝bake-healpix-s2.py と同じ向き＝SPEC 5 節）＋ tiles.txt ＋ index.json
#         → pack-healpix-pmtiles.mjs（HPX_AUTHALIC=1）で束ねる。
#   決まり：最も細かい段は N16（画素 0.39 m）。海（OSM の陸の多角形の外）と元の無い所は透明。全部透明のタイルは作らない。
#           N12 の区画（N16 のタイル 16×16 枚＝4096 画素四方）ごとに N16〜N12 を作り、N11〜N0 は --phase=up で N12 から作る。親は子の 2×2 平均（透明度で重み）。
#   元の標本化：N16 の画素の中心の経緯度 → Web メルカトル z18 の画素 → 双一次（元の無い画素は重みから外す）。
#
# 使い方：
#   python3 bake-healpix-gsiphoto.py --src=shinjuku.pmtiles --land=land-japan.gpkg --out=out/shinjuku --box=139.68,35.67,139.72,35.71 --jobs=16
#   python3 bake-healpix-gsiphoto.py --out=out/shinjuku --phase=up
import argparse, gzip, io, json, math, os, re, subprocess, sys, tempfile, time
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.argv_saved = sys.argv; sys.argv = [sys.argv[0]]
import importlib.util
_spec = importlib.util.spec_from_file_location("s2bake", os.path.join(HERE, "bake-healpix-s2.py")); B = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(B)
sys.argv = sys.argv_saved

W = 256; MAXO = 16; PXO = MAXO + 8; UNIT = 12
ZS = 18; GPX = 256 << ZS          # 元の z18 の全球の画素の幅
ATTR = "国土地理院 全国最新写真（シームレス）（CC BY 4.0）を加工して作成／PMTiles 化：Smart Maps（Source Cooperative smartmaps/japan-seamlessphoto）"

# ---- 経緯度 → HEALPix（面・面の中の x, y ∈ [0,1)）。緯度は等積緯度に直してから（厳密式）。逆は B.xyf2ll（係数の級数）
E2 = 0.00669437999014; E = math.sqrt(E2)
def _q(s): return (1 - E2) * (s / (1 - E2 * s * s) - np.log((1 - E * s) / (1 + E * s)) / (2 * E))
QP = float(_q(np.float64(1.0 - 1e-15)))
def ll2xyf(lat, lon):
    lat = np.asarray(lat, np.float64); lon = np.asarray(lon, np.float64)
    z = np.clip(_q(np.sin(np.radians(lat))) / QP, -1, 1)
    tt = np.mod(np.radians(lon), 2 * np.pi) / (np.pi / 2)
    za = np.abs(z)
    # 赤道帯
    a = 0.5 + tt - 0.75 * z; b = 0.5 + tt + 0.75 * z
    ifp = np.floor(a); ifm = np.floor(b)
    fe = np.where(ifp == ifm, np.mod(ifp, 4) + 4, np.where(ifp < ifm, np.mod(ifp, 4), np.mod(ifm, 4) + 8))
    xe = b - ifm; ye = 1 - (a - ifp)
    # 極帯
    ntt = np.minimum(3, np.floor(tt)); tp = tt - ntt; tmp = np.sqrt(3 * (1 - za))
    jp = tp * tmp; jm = (1 - tp) * tmp
    fpn = np.where(z >= 0, ntt, ntt + 8)
    xp = np.where(z >= 0, 1 - jm, jp); yp = np.where(z >= 0, 1 - jp, jm)
    pol = za > 2 / 3
    return np.where(pol, xp, xe), np.where(pol, yp, ye), np.where(pol, fpn, fe).astype(np.int64)

def merc(lat, lon):
    """経緯度 → z18 の全球の画素（画素の中心が整数＋0.5 の格子＝左上の角が 0）"""
    gx = (lon + 180) / 360 * GPX
    gy = (0.5 - np.arcsinh(np.tan(np.radians(lat))) / (2 * np.pi)) * GPX
    return gx, gy

# ---- PMTiles v3 を読む（手元のファイル・Range 読みと同じ作り）
def _uv(b, p):
    r = s = 0
    while True:
        c = b[p]; p += 1; r |= (c & 0x7f) << s; s += 7
        if c < 0x80: return r, p

def _dir(buf):
    p = 0; n, p = _uv(buf, p); ids = []; last = 0
    for _ in range(n): d, p = _uv(buf, p); last += d; ids.append(last)
    rl = []
    for _ in range(n): v, p = _uv(buf, p); rl.append(v)
    ln = []
    for _ in range(n): v, p = _uv(buf, p); ln.append(v)
    off = []
    for i in range(n):
        v, p = _uv(buf, p)
        off.append(off[-1] + ln[i - 1] if v == 0 and i > 0 else v - 1)
    return list(zip(ids, rl, ln, off))

def zxy2id(z, x, y):
    acc = ((1 << (2 * z)) - 1) // 3
    n = 1 << z; d = 0; s = n >> 1; rx = ry = 0
    while s > 0:
        rx = 1 if (x & s) else 0; ry = 1 if (y & s) else 0
        d += s * s * ((3 * rx) ^ ry)
        if ry == 0:
            if rx == 1: x = s - 1 - x; y = s - 1 - y
            x, y = y, x
        s >>= 1
    return acc + d

class PM:
    def __init__(self, path):
        self.f = open(path, "rb"); h = self.f.read(127)
        u = lambda o: int.from_bytes(h[o:o + 8], "little")
        self.root = (u(8), u(16)); self.leaf0 = u(40); self.data0 = u(56); self.comp = h[97]
        self.cache = {}
        self.rootdir = self._load(*self.root)
    def _read(self, o, n): self.f.seek(o); return self.f.read(n)
    def _load(self, o, n):
        b = self._read(o, n)
        return _dir(gzip.decompress(b) if self.comp == 2 else b)
    def get(self, z, x, y):
        tid = zxy2id(z, x, y); d = self.rootdir
        for _ in range(4):
            lo, hi = 0, len(d) - 1; e = None
            while lo <= hi:
                m = (lo + hi) // 2
                if d[m][0] <= tid: e = d[m]; lo = m + 1
                else: hi = m - 1
            if e is None: return None
            eid, rl, ln, off = e
            if rl == 0:
                k = off
                d = self.cache.get(k)
                if d is None:
                    if len(self.cache) > 256: self.cache.clear()
                    d = self.cache[k] = self._load(self.leaf0 + off, ln)
                continue
            if tid < eid + rl: return self._read(self.data0 + off, ln)
            return None
        return None

# ---- 陸の面（OSM の陸の多角形）を区画の経緯度の箱で塗る
def land_raster(land, lo0, la0, lo1, la1, nx, ny, tmpdir):
    fd, tmp = tempfile.mkstemp(suffix=".tif", dir=tmpdir); os.close(fd)
    subprocess.run(["gdal_rasterize", "-q", "-burn", "255", "-ot", "Byte", "-init", "0", "-te", repr(lo0), repr(la0), repr(lo1), repr(la1),
                    "-ts", str(nx), str(ny), "-co", "COMPRESS=NONE", "-l", "land", land, tmp], check=True)
    a = np.asarray(Image.open(tmp)); os.remove(tmp); return a   # 無圧縮の GeoTIFF は PIL で読める（GDAL の Python は要らない）

def tile_rel(order, n): return f"Norder{order}/Dir{n // 10000 * 10000}/Npix{n}.webp"

_PM = {}
def pm_of(src):
    p = _PM.get(src)
    if p is None: p = _PM[src] = PM(src)
    return p

def precheck(pm, land, f, ux, uy, tmpdir):
    """区画の 17×17 点の粗い格子で、元のタイルが 1 枚でも在るか・陸が掛かるかを先に見る（全国の区画の大半は海か元の外＝ここで抜ける）"""
    k = 1 << UNIT; t = np.linspace(0, 1, 17)
    X, Y = np.meshgrid((ux + t) / k, (uy + t) / k); la, lo = B.xyf2ll(X, Y, f)
    gx, gy = merc(la, lo)
    tx0, tx1, ty0, ty1 = int(gx.min() // 256) - 1, int(gx.max() // 256) + 1, int(gy.min() // 256) - 1, int(gy.max() // 256) + 1
    if not any(pm.get(ZS, tx, ty) is not None for ty in range(ty0, ty1 + 1) for tx in range(tx0, tx1 + 1)): return False
    pad = 3e-4
    c = land_raster(land, float(lo.min()) - pad, float(la.min()) - pad, float(lo.max()) + pad, float(la.max()) + pad, 256, 256, tmpdir)
    if c.any(): return True
    # 粗い格子（約 7 m）で陸が無くても、細い陸（防波堤・小島）が無いか gdal の -at（触れた画素を全部）で確かめる
    fd, tmp = tempfile.mkstemp(suffix=".tif", dir=tmpdir); os.close(fd)
    subprocess.run(["gdal_rasterize", "-q", "-at", "-burn", "255", "-ot", "Byte", "-init", "0", "-te", repr(float(lo.min()) - pad), repr(float(la.min()) - pad),
                    repr(float(lo.max()) + pad), repr(float(la.max()) + pad), "-ts", "256", "256", "-l", "land", land, tmp], check=True)
    a = np.asarray(Image.open(tmp)); os.remove(tmp)
    return bool(a.any())

def bake_unit(args):
    src, land, f, ux, uy, out, q, tmpdir = args
    T = {"lonlat": 0.0, "read": 0.0, "decode": 0.0, "land": 0.0, "sample": 0.0, "webp": 0.0, "pyramid": 0.0}
    t = time.perf_counter()
    if not precheck(pm_of(src), land, f, ux, uy, tmpdir):
        T["land"] = time.perf_counter() - t; return (f, ux, uy, [], T, 0, 0, 0)
    t = time.perf_counter()
    n = W << (MAXO - UNIT)                              # 4096
    lat, lon = B.unit_lonlat(f, ux, uy, n, PXO)        # [iy, ix]
    gx, gy = merc(lat, lon)
    T["lonlat"] = time.perf_counter() - t
    # 要る元のタイル
    tx0 = int(math.floor(gx.min() / 256)); tx1 = int(math.floor(gx.max() / 256)); ty0 = int(math.floor(gy.min() / 256)); ty1 = int(math.floor(gy.max() / 256))
    pm = pm_of(src)
    nx, ny = tx1 - tx0 + 1, ty1 - ty0 + 1
    mos = np.zeros((ny * 256, nx * 256, 3), np.uint8); ok = np.zeros((ny * 256, nx * 256), np.uint8)
    got = 0; tb = 0
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            t = time.perf_counter(); b = pm.get(ZS, tx, ty); T["read"] += time.perf_counter() - t
            if b is None: continue
            t = time.perf_counter()
            im = np.asarray(Image.open(io.BytesIO(b)).convert("RGB"))
            T["decode"] += time.perf_counter() - t
            r, c = (ty - ty0) * 256, (tx - tx0) * 256
            mos[r:r + 256, c:c + 256] = im; ok[r:r + 256, c:c + 256] = 1; got += 1; tb += len(b)
    if got == 0: return (f, ux, uy, [], T, 0, 0, 0)
    # 陸：区画の経緯度の箱を約 0.3 m で塗る（全部陸／全部海の時は早く抜ける）
    t = time.perf_counter()
    la0, la1, lo0, lo1 = float(lat.min()), float(lat.max()), float(lon.min()), float(lon.max())
    pad = 2e-5; la0 -= pad; la1 += pad; lo0 -= pad; lo1 += pad
    c = land_raster(land, lo0, la0, lo1, la1, 64, 64, tmpdir)
    if not c.any():
        # 粗い格子で陸が一点も無い＝全部海（陸の細い所を取りこぼさないよう細かい格子でも確かめる）
        mx = max(8, int((lo1 - lo0) * 300000 * math.cos(math.radians(la0)))); my = max(8, int((la1 - la0) * 300000))
        landa = land_raster(land, lo0, la0, lo1, la1, mx, my, tmpdir)
        if not landa.any(): T["land"] = time.perf_counter() - t; return (f, ux, uy, [], T, got, tb, 0)
    elif c.all():
        landa = None   # 全部陸
    else:
        mx = int((lo1 - lo0) * 300000 * math.cos(math.radians(la0))); my = int((la1 - la0) * 300000)
        landa = land_raster(land, lo0, la0, lo1, la1, mx, my, tmpdir)
    T["land"] = time.perf_counter() - t
    t = time.perf_counter()
    # 双一次（元の無い画素は重みから外す）
    h, w = mos.shape[:2]
    py = gy - ty0 * 256 - 0.5; px = gx - tx0 * 256 - 0.5
    y0 = np.clip(np.floor(py).astype(np.int32), 0, h - 2); x0 = np.clip(np.floor(px).astype(np.int32), 0, w - 2)
    fy = (py - y0).astype(np.float32).ravel(); fx = (px - x0).astype(np.float32).ravel(); del py, px
    i00 = (y0.astype(np.int64) * w + x0).ravel(); del y0, x0
    okf = ok.ravel().astype(np.float32); mf = [mos[..., b].ravel() for b in range(3)]
    acc = np.zeros((3, n * n), np.float32); wsum = np.zeros(n * n, np.float32)
    for dy, dx in ((0, 0), (0, 1), (1, 0), (1, 1)):
        ii = i00 + (dy * w + dx)
        wt = (fy if dy else 1 - fy) * (fx if dx else 1 - fx) * okf.take(ii)
        for b in range(3): acc[b] += wt * mf[b].take(ii)
        wsum += wt
    del i00, fy, fx, ii, wt, mf
    wsum = wsum.reshape(n, n)
    rgb = np.moveaxis(acc.reshape(3, n, n), 0, -1) / np.maximum(wsum, 1e-6)[..., None]; del acc
    alpha = np.clip(wsum, 0, 1) * 255
    if landa is not None:   # 陸の面を双一次で引く（縁は半透明＝ギザギザを出さない）
        lh, lw = landa.shape
        ly = (la1 - lat) / (la1 - la0) * lh - 0.5; lx = (lon - lo0) / (lo1 - lo0) * lw - 0.5
        ly0 = np.clip(np.floor(ly).astype(np.int32), 0, lh - 2); lx0 = np.clip(np.floor(lx).astype(np.int32), 0, lw - 2)
        fly = np.clip(ly - ly0, 0, 1).astype(np.float32); flx = np.clip(lx - lx0, 0, 1).astype(np.float32)
        L = landa.astype(np.float32)
        lv = (L[ly0, lx0] * (1 - fly) * (1 - flx) + L[ly0, lx0 + 1] * (1 - fly) * flx + L[ly0 + 1, lx0] * fly * (1 - flx) + L[ly0 + 1, lx0 + 1] * fly * flx)
        alpha = alpha * (lv / 255)
    del lat, lon, gx, gy
    T["sample"] = time.perf_counter() - t
    written = []; kb = 0
    lvl_rgb, lvl_a = rgb, alpha
    for order in range(MAXO, UNIT - 1, -1):
        m = lvl_a.shape[0] // W; base = 1 << (order - UNIT)
        for tj in range(m):
            for ti in range(m):
                sl = (slice(tj * W, (tj + 1) * W), slice(ti * W, (ti + 1) * W))
                a = lvl_a[sl]
                if not (a >= 1).any(): continue
                cc = np.clip(np.rint(lvl_rgb[sl]), 0, 255).astype(np.uint8)
                nn = B.npix(order, f, ux * base + ti, uy * base + tj)
                rel = tile_rel(order, nn)
                t = time.perf_counter()
                B.save_webp(os.path.join(out, rel), cc, np.clip(np.rint(a), 0, 255).astype(np.uint8), q)
                T["webp"] += time.perf_counter() - t
                if order == MAXO: kb += os.path.getsize(os.path.join(out, rel))
                written.append(rel)
        if order == UNIT: break
        t = time.perf_counter()
        hh = lvl_a.shape[0] // 2
        cs = (lvl_rgb * lvl_a[..., None]).reshape(hh, 2, hh, 2, 3).sum((1, 3)); asum = lvl_a.reshape(hh, 2, hh, 2).sum((1, 3))
        lvl_rgb = cs / np.maximum(asum, 1e-6)[..., None]; lvl_a = asum / 4
        T["pyramid"] += time.perf_counter() - t
    return (f, ux, uy, written, T, got, tb, kb)

def units_in_box(box):
    lo0, la0, lo1, la1 = box
    # N12 の区画（約 1.6 km）より十分細かい格子で箱を掃く
    st = 0.002
    LA, LO = np.meshgrid(np.arange(la0, la1 + st, st), np.arange(lo0, lo1 + st, st), indexing="ij")
    x, y, f = ll2xyf(LA.ravel(), LO.ravel())
    k = 1 << UNIT
    s = {(int(ff), int(min(k - 1, xx * k)), int(min(k - 1, yy * k))) for ff, xx, yy in zip(f, x, y)}
    return sorted(s, key=lambda u: (u[0], B.morton(u[1], u[2])))

def phase_down(a):
    out = a.out; os.makedirs(out, exist_ok=True)
    if a.cell:   # 段 o の 1 セル（"o/面/ix/iy"）の中の N12 の区画を全部
        o, f, cx, cy = map(int, a.cell.split("/")); s = 1 << (UNIT - o)
        units = sorted([(f, cx * s + i, cy * s + j) for j in range(s) for i in range(s)], key=lambda u: B.morton(u[1], u[2]))
    else:
        units = units_in_box(tuple(map(float, a.box.split(","))))
    print(f"[gsi] N{UNIT} units {len(units)} jobs {a.jobs}", flush=True)
    tmpdir = os.path.join(out, "tmp"); os.makedirs(tmpdir, exist_ok=True)
    done_p = os.path.join(out, "done-units.txt")
    done = {l.strip() for l in open(done_p)} if os.path.exists(done_p) else set()
    units = [u for u in units if f"{u[0]}/{u[1]}/{u[2]}" not in done]
    print(f"[gsi] to bake {len(units)} (done {len(done)})", flush=True)
    tot = {}; n16 = 0; kb16 = 0; got = 0; srcb = 0; t0 = time.time(); allrels = []
    jobs = [(os.path.abspath(a.src), os.path.abspath(a.land), f, ux, uy, out, a.quality, tmpdir) for f, ux, uy in units]
    with ProcessPoolExecutor(a.jobs) as ex, open(os.path.join(out, "tiles-down.txt"), "a") as tl, open(done_p, "a") as dl:
        for i, r in enumerate(ex.map(bake_unit, jobs, chunksize=8)):
            f, ux, uy, rels, T = r[:5]
            if len(r) > 5: got += r[5]; srcb += r[6]
            if len(r) > 7: kb16 += r[7]
            for k, v in T.items(): tot[k] = tot.get(k, 0) + v
            n16 += sum(1 for x in rels if x.startswith(f"Norder{MAXO}/"))
            allrels += rels
            if rels: tl.write("\n".join(rels) + "\n"); tl.flush()
            dl.write(f"{f}/{ux}/{uy}\n")
            if (i + 1) % 2000 == 0 or i + 1 == len(jobs):
                dl.flush(); el = time.time() - t0
                print(f"[gsi] {i + 1}/{len(jobs)}  N16 {n16}  {el:.0f}s  eta {el / (i + 1) * (len(jobs) - i - 1) / 60:.0f} min", flush=True)
    wall = time.time() - t0
    st = {"units": len(units), "jobs": a.jobs, "wall_s": wall, "n16_tiles": n16, "n16_bytes": kb16, "tiles_all_orders_down": len(allrels),
          "src_tiles_read": got, "src_bytes_read": srcb, "cpu_s_by_stage": tot,
          "ms_per_n16_by_stage": {k: v * 1000 / max(n16, 1) for k, v in tot.items()},
          "ms_per_n16_cpu": sum(tot.values()) * 1000 / max(n16, 1), "ms_per_n16_wall": wall * 1000 / max(n16, 1),
          "kb_per_n16": kb16 / 1024 / max(n16, 1)}
    json.dump(st, open(os.path.join(out, "stats-down.json"), "w"), indent=1)
    print(json.dumps(st, indent=1), flush=True)

def _up_one(args):
    out, order, pn, kids, q = args
    rgb = np.zeros((2 * W, 2 * W, 3), np.float32); al = np.zeros((2 * W, 2 * W), np.float32)
    for kn in kids:
        ch = kn & 3; cx, cy = ch & 1, ch >> 1
        im = np.asarray(Image.open(os.path.join(out, tile_rel(order + 1, kn))).convert("RGBA"), np.float32)
        rgb[cy * W:(cy + 1) * W, cx * W:(cx + 1) * W] = im[..., :3]; al[cy * W:(cy + 1) * W, cx * W:(cx + 1) * W] = im[..., 3]
    cs = (rgb * al[..., None]).reshape(W, 2, W, 2, 3).sum((1, 3)); asum = al.reshape(W, 2, W, 2).sum((1, 3))
    c = np.clip(np.rint(cs / np.maximum(asum, 1e-6)[..., None]), 0, 255).astype(np.uint8)
    rel = tile_rel(order, pn)
    B.save_webp(os.path.join(out, rel), c, np.clip(np.rint(asum / 4), 0, 255).astype(np.uint8), q)
    return pn, rel

def phase_up(a):
    out = a.out
    tp = os.path.join(out, "tiles-down.txt")
    tiles = {l.strip() for l in open(tp) if l.strip()} if os.path.exists(tp) else set()
    cur = {int(re.search(r"Npix(\d+)", r).group(1)) for r in tiles if r.startswith(f"Norder{UNIT}/")}
    with ProcessPoolExecutor(a.jobs) as ex:
        for order in range(UNIT - 1, a.top - 1, -1):
            parents = {}
            for nn in cur: parents.setdefault(nn // 4, []).append(nn)
            res = list(ex.map(_up_one, [(out, order, pn, kids, a.quality) for pn, kids in parents.items()], chunksize=16))
            for pn, rel in res: tiles.add(rel)
            cur = {pn for pn, _ in res}
            print(f"[gsi] up: Norder{order} {len(cur)} tiles", flush=True)
    tl = sorted(tiles)
    with open(os.path.join(out, "tiles.txt"), "w") as fh: fh.write("\n".join(tl) + "\n")
    orders = {}; byo = {}
    for rel in tl:
        k = int(rel.split("/")[0][6:]); orders[k] = orders.get(k, 0) + 1; byo[k] = byo.get(k, 0) + os.path.getsize(os.path.join(out, rel))
    json.dump({"made": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "lat": "authalic",
               "source": "EqualTiles imagery from GSI seamlessphoto (z18)", "attribution": ATTR, "license": "CC-BY-4.0",
               "kind": "raster", "format": "webp", "width": W, "pixelOrder": PXO, "quality": a.quality, "minOrder": a.top, "maxOrder": MAXO,
               "orders": orders, "bytesByOrder": byo, "bytes": sum(byo.values()), "tiles": len(tl), "tileList": "tiles.txt"},
              open(os.path.join(out, "index.json"), "w"), ensure_ascii=False, indent=1)
    print(f"[gsi] index.json: {len(tl)} tiles {sum(byo.values())/1e6:.1f} MB", flush=True)

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--src"); ap.add_argument("--land"); ap.add_argument("--out", required=True); ap.add_argument("--box"); ap.add_argument("--cell", help="o/面/ix/iy：段 o の 1 セルを丸ごと")
    ap.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 2) - 2)); ap.add_argument("--quality", type=int, default=80)
    ap.add_argument("--phase", default="down", choices=["down", "up"]); ap.add_argument("--top", type=int, default=0, help="--phase=up で作る最も粗い段")
    a = ap.parse_args()
    {"down": phase_down, "up": phase_up}[a.phase](a)
