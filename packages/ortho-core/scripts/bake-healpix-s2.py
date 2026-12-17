#!/usr/bin/env python3
# Sentinel-2 の衛星画像（ESA WorldCover 2021 の S2 年間中央値合成・CC BY 4.0）を EqualTiles（HEALPix NESTED・等積緯度）の
# WebP タイルの山に焼く（2026-12-16・Kenji「２で、海の部分は Norder11 でとって引き伸ばします。面０の PMTiles を作ってみませんか」「Webp 0.8」）。
#
#   元：s3://esa-worldcover-s2/rgbnir/2021/（1°四方の COG・uint16 反射率×10000・R,G,B,NIR・nodata 0・海は nodata）
#       s3://esa-worldcover/v200/2021/map/（3°四方の土地被覆図・10 m・80＝水・70＝雪と氷・0＝無し）＝空の画素が海か陸の穴かを見分ける
#   出力：<out>/Norder{k}/Dir{d}/Npix{n}.webp（256 px・列＝面の ix・行＝面の iy・行 0 が南＝SPEC 5 節）＋ tiles.txt ＋ index.json
#         → pack-healpix-pmtiles.mjs（HPX_AUTHALIC=1）で face{f}.pmtiles に束ねる。
#   決まり：陸を含むタイルは N12 まで、水だけのタイルは N11 まで（読む側で引き伸ばす）。海（空＋水）は透明。
#           陸の穴（合成が空・被覆図は陸）：雪と氷は雪の色、それ以外は周りの色で埋める（--fill=none で透明のまま）。
#           親は子の 2×2 平均（透明度で重み）。N8 の区画（4096×4096 画素）ごとに N12〜N8 を作り、N7〜N0 は後の --phase=up で N8 から作る。
#   途中で止まっても続きから：済んだ N5 の区画を <out>/done.txt に足す。
#
# 使い方：
#   python3 packages/ortho-core/scripts/bake-healpix-s2.py --face=0 --out=bake-out/hpx/s2-2021 --jobs=10           # N12〜N8（重い）
#   python3 packages/ortho-core/scripts/bake-healpix-s2.py --face=0 --out=bake-out/hpx/s2-2021 --phase=up           # N7〜N0 ＋ tiles.txt・index.json
#   … --box=lon0,lat0,lon1,lat1  で範囲を絞った試し焼き
#   途中で止める：touch <out>/STOP（走っている区画を焼き終えて終わる・落とし途中の元は .part の続きから）→ 同じコマンドで続きから
import argparse, io, json, math, os, re, sys, time, urllib.parse, urllib.request
from concurrent.futures import ProcessPoolExecutor, as_completed

for k, v in {"GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif", "GDAL_HTTP_MULTIRANGE": "YES",
             "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES", "GDAL_CACHEMAX": "1536", "VSI_CACHE": "TRUE", "VSI_CACHE_SIZE": "268435456",
             "GDAL_HTTP_MAX_RETRY": "8", "GDAL_HTTP_RETRY_DELAY": "2"}.items():
    os.environ.setdefault(k, v)
import numpy as np
from PIL import Image
import rasterio
from rasterio.windows import Window

S2_BUCKET = "https://esa-worldcover-s2.s3.eu-central-1.amazonaws.com/"
MAP_BUCKET = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/"
RES = 12000                      # 元の 1 度あたりの画素（0.3 秒角）
# タイルの幅 W（256／512・環境変数 S2_TILE で子プロセスへ）。標本化は画素の段 20（6.2 m）で固定し、2×2 平均で下ろす。
# 段 MAXO＝標本化の画素がちょうどタイル幅になる段（256 なら 12・512 なら 11）。UNIT＝作業の区画（N8 の 1 セル＝4096 画素四方）
PXO = 20
W = int(os.environ.get("S2_TILE", "256")); LOGW = W.bit_length() - 1
MAXO, UNIT = PXO - LOGW, 8
# 書き出す最も細かい段（Kenji 2026-12-17 カード「全部 N11 止まり」＝Sentinel-2 の 10 m は N11 の 12.4 m でほぼ元の細かさ。
# N12 は引き伸ばしだけ＝読む側で引き伸ばす）。標本化は N12 のまま（前に焼いた区画と同じ作り＝継ぎ目を出さない）。子プロセスへは環境変数で渡す
WMAX = int(os.environ.get("S2_WRITE_MAX", str(19 - LOGW)))   # 既定＝画素 12.4 m の段（256 なら N11・512 なら N10）
LAT_TOP, LAT_BOT = 82.8, -60.0   # 元の範囲（北緯 82.75° まで・南緯 60° まで）
ATTR = "ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium"

# ---- HEALPix（面内の座標 → 経緯度・等積緯度）。係数は packages/ortho-core/src/healpix.ts の HPX_AUTH_INV と同じ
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

# ---- 元の一覧（S3 の一覧を一度だけ取って置き場に控える）
def list_keys(bucket, prefix, pat):
    out, tok = [], None
    while True:
        u = bucket + "?list-type=2&prefix=" + prefix + ("&continuation-token=" + urllib.parse.quote(tok) if tok else "")
        x = urllib.request.urlopen(u, timeout=60).read().decode()
        out += re.findall(pat, x)
        m = re.search(r"<NextContinuationToken>([^<]+)", x)
        if not m: return out
        tok = m.group(1)

def load_index(out):
    p = os.path.join(out, "sources.json")
    if os.path.exists(p): return json.load(open(p))
    s2 = list_keys(S2_BUCKET, "rgbnir/2021/", r"<Key>(rgbnir/2021/[^<]+_S2RGBNIR\.tif)</Key>")
    mp = list_keys(MAP_BUCKET, "v200/2021/map/", r"<Key>(v200/2021/map/[^<]+_Map\.tif)</Key>")
    d = {"s2": {k.split("_")[-2]: k for k in s2}, "map": {k.split("_")[-2]: k for k in mp}}
    json.dump(d, open(p, "w")); return d

def cname(la, lo):
    lo = (lo + 180) % 360 - 180
    return f"{'N' if la >= 0 else 'S'}{abs(la):02d}{'E' if lo >= 0 else 'W'}{abs(lo):03d}"

# ---- 色：反射率 → sRGB（見本 samples-webp80.png と同じ曲線）
_x = np.arange(65536, dtype=np.float64) / 10000.0
LUT = np.round(255 * np.clip(_x / (_x + 0.2) * 1.2, 0, 1) ** (1 / 1.5)).astype(np.uint8)
SNOW = np.array([236, 239, 243], np.float32)

_src_cache = {}
CACHE = None   # 元のファイルを丸ごと落としておく置き場（--prefetch）
def ds(url):
    d = _src_cache.get(url)
    if d is None:
        if len(_src_cache) > 64:
            for v in _src_cache.values(): v.close()
            _src_cache.clear()
        d = _src_cache[url] = rasterio.open(url)
    return d

def read_mosaic(idx, kind, row0, col0, h, w, cell):
    """全球の画素の格子（左上＝北 90°・西 180°・1/12000 度）の [row0,row0+h)×[col0,col0+w) を元のタイルから組む。cell＝1（S2）か 3（被覆図）度"""
    bands = 3 if kind == "s2" else 1
    arr = np.zeros((bands, h, w), np.uint16 if kind == "s2" else np.uint8)
    la_hi = 90 - row0 / RES; la_lo = 90 - (row0 + h) / RES
    lo_lo = col0 / RES - 180; lo_hi = (col0 + w) / RES - 180
    for la in range(int(math.floor(la_lo / cell) * cell), int(math.ceil(la_hi)), cell):
        for lo in range(int(math.floor(lo_lo / cell) * cell), int(math.ceil(lo_hi)), cell):
            key = idx[kind].get(cname(la, lo))
            if not key: continue
            tr, tc = int(round((90 - (la + cell)) * RES)), int(round((lo + 180) * RES))   # 元のタイルの左上（全球の画素）
            r0, r1 = max(row0, tr), min(row0 + h, tr + cell * RES); c0, c1 = max(col0, tc), min(col0 + w, tc + cell * RES)
            if r0 >= r1 or c0 >= c1: continue
            loc = os.path.join(CACHE, os.path.basename(key)) if CACHE else None
            d = ds(loc if loc and os.path.exists(loc) else "/vsicurl/" + (S2_BUCKET if kind == "s2" else MAP_BUCKET) + key)
            a = d.read(list(range(1, bands + 1)), window=Window(c0 - tc, r0 - tr, c1 - c0, r1 - r0))
            arr[:, r0 - row0:r1 - row0, c0 - col0:c1 - col0] = a
    return arr

def pull_push(rgb, ok):
    """ok で無い画素を周りの色で埋める（ピラミッドで下げて上げる）"""
    levels = [(rgb * ok[..., None], ok.astype(np.float32))]
    while True:
        c, wgt = levels[-1]
        if (wgt > 0).all() or min(wgt.shape) < 2: break
        h2, w2 = wgt.shape[0] // 2 * 2, wgt.shape[1] // 2 * 2
        c2 = c[:h2, :w2].reshape(h2 // 2, 2, w2 // 2, 2, 3).sum((1, 3)); w2_ = wgt[:h2, :w2].reshape(h2 // 2, 2, w2 // 2, 2).sum((1, 3))
        levels.append((c2, w2_))
    fill = levels[-1][0] / np.maximum(levels[-1][1], 1e-6)[..., None]
    for c, wgt in reversed(levels[:-1]):
        up = np.repeat(np.repeat(fill, 2, 0), 2, 1)
        up = np.pad(up, ((0, wgt.shape[0] - up.shape[0]), (0, wgt.shape[1] - up.shape[1]), (0, 0)), mode="edge")
        own = c / np.maximum(wgt, 1e-6)[..., None]
        fill = np.where((wgt > 0)[..., None], own, up)
    return fill

def save_webp(path, rgb, alpha, q):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    if alpha is not None and (alpha < 255).any():
        Image.fromarray(np.dstack([rgb, alpha])).save(tmp, "WEBP", quality=q, method=4, exact=False)
    else:
        Image.fromarray(rgb).save(tmp, "WEBP", quality=q, method=4)
    os.replace(tmp, path)

def unit_lonlat(f, ux, uy, n, K, S=16):
    """区画の全画素の中心の緯度・経度。16 画素おきに厳密に出して間を双一次で補う（誤差 0.03 画素未満・速さ 8 倍）"""
    # 面の端（ix・iy が最大の側）に接する区画は、16 画素おきの格子の最後の点が面の外に出る。面 0 の経度 0° の辺などでは
    # 面の外の式が跳ぶ（経度が 8〜200° ずれる）ので、補わずに全画素を厳密に出す（2026-12-17・面 0 の 0/5/255 で落ちた）
    if (ux + 1) * n >= (1 << K) or (uy + 1) * n >= (1 << K): S = 1
    m = n // S
    xs = (ux * n + np.arange(m + 1) * S + 0.5) / (1 << K); ys = (uy * n + np.arange(m + 1) * S + 0.5) / (1 << K)
    X, Y = np.meshgrid(xs, ys); la, lo = xyf2ll(X, Y, f)
    c = lo[m // 2, m // 2]; lo = (lo - c + 180) % 360 - 180 + c
    t = np.arange(S) / S
    def up(a):
        r = (a[:-1, None, :] * (1 - t)[None, :, None] + a[1:, None, :] * t[None, :, None]).reshape(m * S, m + 1)
        return (r[:, :-1, None] * (1 - t)[None, None, :] + r[:, 1:, None] * t[None, None, :]).reshape(m * S, m * S)
    return up(la), up(lo)

def bake_unit(idx, f, ux, uy, out, q, fill):
    """N8 の区画 1 つ → N12〜N8 のタイル。返り値＝書いたタイルの相対パスの列"""
    n = (1 << (MAXO - UNIT)) * W; K = PXO
    lat, lon = unit_lonlat(f, ux, uy, n, K)      # [行＝iy, 列＝ix]・経度は区画の中で続けた値（日付変更線をまたいでも）
    inr = (lat < LAT_TOP) & (lat > LAT_BOT)
    if not inr.any(): return []
    la_v, lo_v = lat[inr], lon[inr]
    gr = (90 - lat) * RES - 0.5; gc = (lon + 180) * RES - 0.5   # 全球の画素の格子での位置（画素の中心が整数）
    row0 = int(math.floor((90 - la_v.max()) * RES)) - 2; row1 = int(math.ceil((90 - la_v.min()) * RES)) + 2
    col0 = int(math.floor((lo_v.min() + 180) * RES)) - 2; col1 = int(math.ceil((lo_v.max() + 180) * RES)) + 2
    h, w = row1 - row0, col1 - col0
    if h * w > 400_000_000: raise RuntimeError(f"区画が大きすぎる {f}/{ux}/{uy} {h}x{w}")
    lc = read_mosaic(idx, "map", row0, col0, h, w, 3)[0]
    if not lc.any(): return []                     # 被覆図も無い＝外洋
    comp = read_mosaic(idx, "s2", row0, col0, h, w, 1)
    py, px = gr - row0, gc - col0; del gr, gc, lat, lon
    y0 = np.clip(np.floor(py).astype(np.int32), 0, h - 2); x0 = np.clip(np.floor(px).astype(np.int32), 0, w - 2)
    fy = (py - y0).astype(np.float32); fx = (px - x0).astype(np.float32); del py, px
    # 被覆図（最も近い画素）
    lcs = lc[np.clip(np.rint(y0 + fy).astype(np.int32), 0, h - 1), np.clip(np.rint(x0 + fx).astype(np.int32), 0, w - 1)]
    lcs[~inr] = 0
    # 合成（双一次・空の画素は重みから外す）。色は元の格子で先に LUT にかける（uint8 で集める方が速い）
    okf = (comp[0] > 0).ravel().astype(np.float32)
    rgbf = [LUT[comp[b]].ravel() for b in range(3)]; del comp
    i00 = (y0.astype(np.int64) * w + x0).ravel(); fy = fy.ravel(); fx = fx.ravel(); del y0, x0
    acc = np.zeros((3, n * n), np.float32); wsum = np.zeros(n * n, np.float32)
    for dy, dx in ((0, 0), (0, 1), (1, 0), (1, 1)):
        ii = i00 + (dy * w + dx)
        wt = (fy if dy else 1 - fy) * (fx if dx else 1 - fx) * okf.take(ii)
        for b in range(3): acc[b] += wt * rgbf[b].take(ii)
        wsum += wt
    del rgbf, okf, i00, fy, fx, ii, wt
    wsum = wsum.reshape(n, n)
    acc = np.moveaxis(acc.reshape(3, n, n), 0, -1)
    has = (wsum > 1e-4) & inr
    rgb = acc / np.maximum(wsum, 1e-6)[..., None]; del acc
    land = (lcs != 0) & (lcs != 80)
    hole = land & ~has
    if fill and hole.any():
        snow = hole & (lcs == 70)
        if snow.any():
            ref = has & (lcs == 70)
            col = np.median(rgb[ref], 0) if ref.sum() > 2000 else SNOW
            rgb[snow] = np.maximum(col, 200)
        rest = hole & ~snow
        if rest.any():
            ok = has | snow
            if ok.any(): rgb[rest] = pull_push(rgb, ok)[rest]
        has = has | hole
    alpha = np.where(has, 255, 0).astype(np.float32)
    if not has.any(): return []
    written = []
    # WMAX より細かい段は作るが書かない。WMAX が MAXO（12）の時だけ、N12 は陸を含むタイルだけ書く（水だけは N11 まで）
    lvl_rgb, lvl_a, lvl_land = rgb, alpha, land
    for order in range(MAXO, UNIT - 1, -1):
        m = lvl_a.shape[0] // W; base = 1 << (order - UNIT)
        for tj in range(m):
            for ti in range(m):
                sl = (slice(tj * W, (tj + 1) * W), slice(ti * W, (ti + 1) * W))
                if order > WMAX: break
                a = lvl_a[sl]
                if not (a > 0).any(): continue
                if order + LOGW > 19 and not lvl_land[sl].any(): continue   # 12.4 m より細かい段は陸を含むタイルだけ（水だけは 12.4 m の段まで）
                c = np.clip(np.rint(lvl_rgb[sl]), 0, 255).astype(np.uint8)
                nn = npix(order, f, ux * base + ti, uy * base + tj)
                rel = tile_rel(order, nn)
                save_webp(os.path.join(out, rel), c, np.clip(np.rint(a), 0, 255).astype(np.uint8), q)
                written.append(rel)
        if order == UNIT: break
        # 2×2 平均（透明度で重み）
        hh = lvl_a.shape[0] // 2
        a4 = lvl_a.reshape(hh, 2, hh, 2)
        cs = (lvl_rgb * lvl_a[..., None]).reshape(hh, 2, hh, 2, 3).sum((1, 3))
        asum = a4.sum((1, 3))
        lvl_rgb = cs / np.maximum(asum, 1e-6)[..., None]; lvl_a = asum / 4
        lvl_land = lvl_land.reshape(hh, 2, hh, 2).any((1, 3))
    return written

def unit_box_hit(f, ux, uy, box):
    if box is None: return True
    n = 1 << UNIT; t = np.linspace(0, 1, 9)
    X, Y = np.meshgrid((ux + t) / n, (uy + t) / n)
    la, lo = xyf2ll(X, Y, f)
    return ((lo >= box[0]) & (lo <= box[2]) & (la >= box[1]) & (la <= box[3])).any()

def run_block(args):
    """N5 の区画 1 つ（N8 の区画 8×8）を焼く"""
    global CACHE
    idx, f, bx, by, out, q, fill, box, CACHE = args
    t0 = time.time(); rels = []
    s = 1 << (UNIT - 5)
    for k in range(s * s):   # 区画の中は番号（Z）順＝隣どうしで元の読みを使い回す
        ux = bx * s + sum(((k >> (2 * b)) & 1) << b for b in range(3)); uy = by * s + sum(((k >> (2 * b + 1)) & 1) << b for b in range(3))
        if not unit_box_hit(f, ux, uy, box): continue
        for attempt in range(3):
            try: rels += bake_unit(idx, f, ux, uy, out, q, fill); break
            except Exception as e:
                if attempt == 2: raise
                print(f"[s2] retry {f}/{ux}/{uy}: {e}", flush=True); time.sleep(10)
    return (bx, by, rels, time.time() - t0)

def block_hit(idx, f, bx, by, box):
    """N5 の区画に元（被覆図）が当たるか"""
    n = 1 << 5; t = np.linspace(0, 1, 17)
    X, Y = np.meshgrid((bx + t) / n, (by + t) / n)
    la, lo = xyf2ll(X, Y, f)
    if box is not None and not ((lo >= box[0] - 1) & (lo <= box[2] + 1) & (la >= box[1] - 1) & (la <= box[3] + 1)).any(): return False
    m = (la < LAT_TOP + 2) & (la > LAT_BOT - 2)
    if not m.any(): return False
    cells = {cname(int(math.floor(a / 3) * 3), int(math.floor(b / 3) * 3)) for a, b in zip(la[m], lo[m])}
    lat_lo, lat_hi = la[m].min(), la[m].max()
    # 区画が大きい極の近くは角だけでは漏れる＝角の範囲の 3°升を全部見る
    lo_lo, lo_hi = lo[m].min(), lo[m].max()
    if lo_hi - lo_lo < 60:
        for a in range(int(math.floor(lat_lo / 3) * 3), int(math.ceil(lat_hi)), 3):
            for b in range(int(math.floor(lo_lo / 3) * 3), int(math.ceil(lo_hi)), 3): cells.add(cname(a, b))
    return any(c in idx["map"] for c in cells)

def block_files(idx, f, bx, by, box=None):
    """N5 の区画が読む元のファイル（S2 の 1°・被覆図の 3°）＝区画の中の N8 の区画ごとの経緯度の箱に掛かる升"""
    keys = set(); s8 = 1 << (UNIT - 5); t = np.linspace(0, 1, 9)
    for j in range(s8):
        for i in range(s8):
            ux, uy = bx * s8 + i, by * s8 + j
            if not unit_box_hit(f, ux, uy, box): continue
            X, Y = np.meshgrid((ux + t) / (1 << UNIT), (uy + t) / (1 << UNIT)); la, lo = xyf2ll(X, Y, f)
            m = (la < LAT_TOP) & (la > LAT_BOT)
            if not m.any(): continue
            c = lo[4, 4]; lo = (lo - c + 180) % 360 - 180 + c
            la0, la1, lo0, lo1 = la[m].min() - 0.002, min(la[m].max(), LAT_TOP) + 0.002, lo[m].min() - 0.002, lo[m].max() + 0.002
            for cell, kind in ((1, "s2"), (3, "map")):
                for a in range(int(math.floor(la0 / cell) * cell), int(math.ceil(la1)), cell):
                    for b in range(int(math.floor(lo0 / cell) * cell), int(math.ceil(lo1)), cell):
                        k = idx[kind].get(cname(a, b))
                        if k: keys.add((S2_BUCKET if kind == "s2" else MAP_BUCKET) + k)
    return keys

def zorder(bx, by): return morton(bx, by)

def fetch(url, dest):
    import subprocess
    tmp = dest + ".part"
    for attempt in range(5):
        # -C -：途中まで落ちた .part の続きから（回線の切り替え・止めて再開でも初めからやり直さない）。3 回目からは初めから
        if attempt >= 2 and os.path.exists(tmp): os.remove(tmp)
        r = subprocess.run(["curl", "-sS", "-f", "-C", "-", "--retry", "8", "--retry-all-errors", "--retry-delay", "5", "-o", tmp, url])
        if r.returncode == 0: os.replace(tmp, dest); return os.path.getsize(dest)
        time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"download failed {url}")

T_START = time.time()   # これより前の STOP は前の回の残り

def phase_down(a):
    out = a.out; os.makedirs(out, exist_ok=True)
    idx = load_index(out)
    done_p = os.path.join(out, "done.txt"); done = set()
    if os.path.exists(done_p):
        for l in open(done_p):
            if l.strip(): done.add(l.split()[0])
    box = tuple(map(float, a.box.split(","))) if a.box else None
    allb = sorted([(bx, by) for by in range(32) for bx in range(32) if block_hit(idx, a.face, bx, by, box)], key=lambda b: zorder(*b))
    if a.part:   # 機械を分けて焼く：Z 順に並べた区画を n 等分した i 番目（続きの区画＝元のファイルの重なりが少ない）
        pi, pn = map(int, a.part.split("/")); L = len(allb); allb = allb[pi * L // pn:(pi + 1) * L // pn]
    blocks = [b for b in allb if f"{a.face}/{b[0]}/{b[1]}" not in done]
    print(f"[s2] face {a.face}: N5 blocks to bake {len(blocks)} (done {len(done)})", flush=True)
    cache = os.path.abspath(a.prefetch) if a.prefetch else None
    need = {b: (block_files(idx, a.face, *b, box) if cache else set()) for b in blocks}
    ref = {}
    for b in blocks:
        for u in need[b]: ref[u] = ref.get(u, 0) + 1
    if cache:
        os.makedirs(cache, exist_ok=True)
        keep = {os.path.basename(u) for u in ref}   # 止めて再開した時：もう使わない落とし済みを片付ける（使う物と .part は残して続きから）
        for x in os.listdir(cache):
            if x.removesuffix(".part") not in keep: os.remove(os.path.join(cache, x))
        print(f"[s2] prefetch: {len(ref)} source files", flush=True)
    # 途中で止める：<out>/STOP を置くと、新しい区画と新しい落としを始めず、走っている区画を焼き終えてから終わる（同じコマンドで続きから）
    stop_p = os.path.join(out, "STOP")
    if os.path.exists(stop_p) and os.path.getmtime(stop_p) < T_START: os.remove(stop_p); print("[s2] removed an old STOP file", flush=True)
    stopping = False
    from concurrent.futures import ThreadPoolExecutor
    dl = ThreadPoolExecutor(a.downloads) if cache else None
    dfut = {}; got_bytes = 0
    def local(u): return os.path.join(cache, os.path.basename(u))
    def want(u):
        if u not in dfut:
            dfut[u] = dl.submit(lambda: os.path.getsize(local(u)) if os.path.exists(local(u)) else fetch(u, local(u)))
    t0 = time.time(); nb = 0; nxt = 0; running = {}
    with ProcessPoolExecutor(a.jobs, max_tasks_per_child=1) as ex, open(done_p, "a") as dlog, open(os.path.join(out, f"tiles-down-{a.face}.txt"), "a") as tl:
        while nb < len(blocks):
            if not stopping and os.path.exists(stop_p):
                stopping = True
                if dl:
                    for fu in dfut.values(): fu.cancel()   # まだ始まっていない落としは取り消す（落としている最中の物は .part の続きで再開）
                print(f"[s2] STOP: finishing {len(running)} running blocks, then exit", flush=True)
            if stopping and not running: break
            # 先読み：走っている区画＋次の区画のファイルを、未使用の落とし済みが上限を超えない範囲で頼む
            k = nxt
            while cache and not stopping and k < len(blocks) and k < nxt + a.lookahead:
                for u in need[blocks[k]]: want(u)
                k += 1
            # 揃った区画から走らせる（順番どおり・同時 jobs 個まで）
            while not stopping and nxt < len(blocks) and len(running) < a.jobs:
                b = blocks[nxt]
                if cache and not all(u in dfut and dfut[u].done() for u in need[b]): break
                if cache:
                    bad = [u for u in need[b] if dfut[u].exception() is not None]
                    if bad:   # 落とせなかった（回線断など）＝止まらずに落とし直す（2026-12-18 回線断で面2 が止まった）
                        for u in bad: print(f"[s2] download failed, retrying in 60 s: {os.path.basename(u)}", flush=True); del dfut[u]
                        time.sleep(60)
                        for u in bad: want(u)
                        break
                running[ex.submit(run_block, (idx, a.face, b[0], b[1], out, a.quality, a.fill != "none", box, cache))] = b; nxt += 1
            if not running: time.sleep(1); continue
            fin = [fu for fu in running if fu.done()]
            if not fin: time.sleep(1); continue
            for fu in fin:
                b = running.pop(fu); bx, by, rels, dt = fu.result()
                if rels: tl.write("\n".join(rels) + "\n"); tl.flush()
                dlog.write(f"{a.face}/{bx}/{by} {len(rels)} {dt:.0f}\n"); dlog.flush(); nb += 1
                for u in need[b]:
                    ref[u] -= 1
                    if ref[u] == 0 and os.path.exists(local(u)): os.remove(local(u))
                el = time.time() - t0
                dsz = sum(os.path.getsize(os.path.join(cache, x)) for x in os.listdir(cache)) / 1e9 if cache else 0
                print(f"[s2] {nb}/{len(blocks)} block {bx},{by} tiles {len(rels)} {dt:.0f}s  elapsed {el/60:.1f} min  eta {el/nb*(len(blocks)-nb)/60:.0f} min  cache {dsz:.1f} GB", flush=True)
    if dl: dl.shutdown(cancel_futures=True)
    if stopping:
        os.remove(stop_p) if os.path.exists(stop_p) else None
        print(f"[s2] stopped: {nb}/{len(blocks)} blocks this run. Run the same command to continue.", flush=True)

def phase_up(a):
    """N8 のタイルから N7〜N0 を作り、tiles.txt と index.json を書く"""
    out, f = a.out, a.face
    tiles = set()
    for p in os.listdir(out):
        if p.startswith("tiles-down-"):
            tiles |= {l.strip() for l in open(os.path.join(out, p)) if l.strip()}
    finer = [r for r in tiles if int(r.split("/")[0][6:]) > WMAX]   # 前に N12 まで書いた区画の N12＝束に入れない（消すのは --delete-finer の時だけ・人の住む所を細かくする時に使える）
    if a.delete_finer:
        for r in finer:
            try: os.remove(os.path.join(out, r))
            except FileNotFoundError: pass
    if finer: print(f"[s2] up: {'removed' if a.delete_finer else 'left out (kept on disk)'} {len(finer)} tiles finer than Norder{WMAX}", flush=True)
    tiles -= set(finer)
    have = {}
    for rel in tiles:
        m = re.match(r"Norder(\d+)/Dir\d+/Npix(\d+)\.webp", rel)
        if int(m.group(1)) == UNIT: have[int(m.group(2))] = rel
    cur = have
    for order in range(UNIT - 1, -1, -1):
        parents = {}
        for nn in cur: parents.setdefault(nn // 4, []).append(nn)
        nxt = {}
        for pn, kids in parents.items():
            rgb = np.zeros((2 * W, 2 * W, 3), np.float32); al = np.zeros((2 * W, 2 * W), np.float32)
            for kn in kids:
                ch = kn & 3; cx, cy = ch & 1, ch >> 1
                im = np.asarray(Image.open(os.path.join(out, tile_rel(order + 1, kn))).convert("RGBA"), np.float32)
                rgb[cy * W:(cy + 1) * W, cx * W:(cx + 1) * W] = im[..., :3]; al[cy * W:(cy + 1) * W, cx * W:(cx + 1) * W] = im[..., 3]
            cs = (rgb * al[..., None]).reshape(W, 2, W, 2, 3).sum((1, 3)); asum = al.reshape(W, 2, W, 2).sum((1, 3))
            c = np.clip(np.rint(cs / np.maximum(asum, 1e-6)[..., None]), 0, 255).astype(np.uint8)
            rel = tile_rel(order, pn)
            save_webp(os.path.join(out, rel), c, np.clip(np.rint(asum / 4), 0, 255).astype(np.uint8), a.quality)
            nxt[pn] = rel; tiles.add(rel)
        print(f"[s2] up: Norder{order} {len(nxt)} tiles", flush=True)
        cur = nxt
    tl = sorted(tiles)
    with open(os.path.join(out, "tiles.txt"), "w") as fh: fh.write("\n".join(tl) + "\n")
    orders = {}
    for rel in tl:
        k = int(rel.split("/")[0][6:]); orders[k] = orders.get(k, 0) + 1
    by = sum(os.path.getsize(os.path.join(out, r)) for r in tl)
    json.dump({"made": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "lat": "authalic",
               "source": "EqualTiles imagery from ESA WorldCover 2021 Sentinel-2 RGB composite", "attribution": ATTR,
               "license": "CC-BY-4.0", "kind": "raster", "format": "webp", "width": W, "pixelOrder": WMAX + LOGW, "quality": a.quality,
               "minOrder": 0, "maxOrder": WMAX, "landMaxOrder": WMAX, "waterMaxOrder": WMAX if WMAX < MAXO else MAXO - 1,
               "orders": orders, "bytes": by, "tiles": len(tl), "tileList": "tiles.txt"},
              open(os.path.join(out, "index.json"), "w"), ensure_ascii=False)
    print(f"[s2] index.json: {len(tl)} tiles {by/1e9:.2f} GB", flush=True)

def phase_convert512(a):
    """256 px で焼いた山（--from）を 512 px の山（--out）に組み直す：512 の段 k＝256 の段 k+1 の 2×2。焼き直し無し（WebP の再圧縮 1 回）"""
    src, out = a.src, a.out
    rels = set()
    for p in os.listdir(src):
        if p.startswith("tiles-down-"): rels |= {l.strip() for l in open(os.path.join(src, p)) if l.strip()}
    by_parent = {}
    for r in rels:
        o = int(r.split("/")[0][6:]); n = int(re.search(r"Npix(\d+)", r).group(1))
        if UNIT + 1 <= o <= WMAX + 1: by_parent.setdefault((o - 1, n // 4), []).append((n & 3, r))
    os.makedirs(out, exist_ok=True)
    made = []
    for i, ((o, pn), kids) in enumerate(sorted(by_parent.items())):
        rgba = np.zeros((512, 512, 4), np.uint8)
        if o == WMAX and len(kids) < 4:   # 子（N12・256）は水だけの所を書いていない＝その 1/4 は元の山の同じ段（256）を 2 倍に引き伸ばして埋める
            same = os.path.join(src, tile_rel(o, pn))
            if os.path.exists(same):
                rgba[:] = np.asarray(Image.open(same).convert("RGBA").resize((512, 512), Image.BILINEAR))
        for ch, r in kids:
            cx, cy = ch & 1, ch >> 1
            rgba[cy * 256:(cy + 1) * 256, cx * 256:(cx + 1) * 256] = np.asarray(Image.open(os.path.join(src, r)).convert("RGBA"))
        rel = tile_rel(o, pn)
        save_webp(os.path.join(out, rel), np.ascontiguousarray(rgba[..., :3]), rgba[..., 3], a.quality)
        made.append(rel)
        if i % 20000 == 0: print(f"[s2] convert512 {i}/{len(by_parent)}", flush=True)
    with open(os.path.join(out, f"tiles-down-{a.face}.txt"), "a") as fh: fh.write("\n".join(made) + "\n")
    if os.path.exists(os.path.join(src, "done.txt")):
        import shutil; shutil.copy(os.path.join(src, "done.txt"), os.path.join(out, "done.txt"))
    if os.path.exists(os.path.join(src, "sources.json")):
        import shutil; shutil.copy(os.path.join(src, "sources.json"), os.path.join(out, "sources.json"))
    print(f"[s2] convert512: {len(made)} tiles of 512 px from {len(rels)} of 256 px (done.txt copied)", flush=True)

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--face", type=int, default=0); ap.add_argument("--out", required=True)
    ap.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 2) - 2)); ap.add_argument("--quality", type=int, default=80)
    ap.add_argument("--fill", default="neighbors", choices=["neighbors", "none"]); ap.add_argument("--box", default=None)
    ap.add_argument("--phase", default="down", choices=["down", "up", "convert512"])
    ap.add_argument("--tile", type=int, default=None, help="タイルの幅 256／512（既定 256）"); ap.add_argument("--src", default=None, help="convert512 の元（256 px の山）")
    ap.add_argument("--delete-finer", action="store_true", help="--phase=up で max-order より細かい段のファイルを消す（既定は残す）")
    ap.add_argument("--max-order", type=int, default=None, help="書き出す最も細かい段（既定 11・12 まで）")
    ap.add_argument("--part", default=None, help="i/n：区画を n 等分した i 番目だけ焼く（0 から）")
    ap.add_argument("--prefetch", default=None, help="元のファイルを丸ごと落とす置き場（使い終わったら消す）")
    ap.add_argument("--downloads", type=int, default=12); ap.add_argument("--lookahead", type=int, default=24)
    a = ap.parse_args()
    if a.phase == "convert512": a.tile = 512
    if a.tile and a.tile != W:   # 幅は定数の組み立てに効く＝環境変数を付けて自分を起こし直す（子プロセスにも届く）
        os.environ["S2_TILE"] = str(a.tile)
        if a.max_order is not None: os.environ["S2_WRITE_MAX"] = str(a.max_order)
        os.execv(sys.executable, [sys.executable] + sys.argv)
    if a.max_order is not None:
        os.environ["S2_WRITE_MAX"] = str(a.max_order); WMAX = a.max_order
    {"down": phase_down, "up": phase_up, "convert512": phase_convert512}[a.phase](a)
