# 点群の出どころから、建物のまわりの点だけを切り出す（世界のどこでも：出どころは SOURCES に足すか、LAS／LAZ のファイル・URL を渡す）
#   python3 crop.py --list            出どころの一覧（JSON）
#   python3 crop.py <request.json>    { source: { id } か { files, epsg?, attribution?, license? }, boxes: [[西, 南, 東, 北], …], cache, out, view, frame }
#   python3 crop.py --prune <request.json>   { source: { id }, cache, keep: [[西, 南, 東, 北], …], margin, delete }  keep のどれにも掛からない図郭を控えから消す（delete が真の時だけ）
# 出力：<out>.npz（p＝平面直角の m と標高・cls・ret＝lidar-buildings.py の読む形）・<view>（画面用＝東・北・標高・分類の float32）・<out の隣>.json（epsg・出典・点の数）
import contextlib, sys, json, os, re, zipfile, urllib.request, urllib.error, hashlib
import numpy as np
from pyproj import CRS, Transformer
try:
    import fcntl
except ImportError:
    fcntl = None

HF = "https://huggingface.co/datasets/KenjiYoshida/shizuoka-pointcloud/resolve/main/"


def sheets_jp(zone, boxes, tr, letters=20):
    """国土基本図の図郭（地図情報レベル 500・400 m × 300 m）の名前。zone＝系の番号 2 桁"""
    out = set()
    for b in boxes:
        xs, ys = tr.transform([b[0], b[2], b[0], b[2]], [b[1], b[1], b[3], b[3]])
        for c in range(int((min(xs) + 160000) // 400), int((max(xs) + 160000) // 400) + 1):
            for r in range(int((300000 - max(ys)) // 300), int((300000 - min(ys)) // 300) + 1):
                R, C = r // 100, c // 100
                if 0 <= R < letters and 0 <= C < 8:
                    r5, c5 = r % 100 // 10, c % 100 // 10
                    out.add((zone, chr(65 + R) + chr(65 + C), r5, c5, r % 10, c % 10))
    return sorted(out)


def tokyo(boxes, tr, cache):
    for z, ab, r5, c5, r, c in sheets_jp("09", boxes, tr):
        name = f"{z}{ab}{r5}{c5}{r}{c}"
        yield name, [f"https://gic-tokyo.s3.ap-northeast-1.amazonaws.com/{y}/dig/lp/{name}.zip" for y in ("2024", "2023")]


def shizuoka(boxes, tr, cache):
    ledger = json.load(urllib.request.urlopen(HF + "index.json", timeout=60))["sets"]
    for z, ab, r5, c5, r, c in sheets_jp("08", boxes, tr):
        name = f"{z}{ab}{r5}{c5}{r}{c}"
        yield name, [f"{HF}{s}/{name}.copc.laz" for s in sorted(ledger, reverse=True) if name in ledger[s]]


SOURCES = {
    "tokyo": dict(zone="09", name="東京都デジタルツイン 点群（区部 2024・多摩 2023）", epsg=6677, bbox=[138.93, 35.49, 139.93, 35.91], sheets=tokyo,
                  attribution="東京都デジタルツイン実現プロジェクト 点群（CC BY 4.0）を加工", license="CC-BY-4.0"),
    "shizuoka": dict(zone="08", name="VIRTUAL SHIZUOKA（静岡市の一部・COPC）", epsg=6676, bbox=[138.0, 34.5, 139.2, 35.7], sheets=shizuoka,
                     attribution="VIRTUAL SHIZUOKA 静岡県 点群データ（ODbL 1.0）を加工", license="ODbL-1.0"),  # CC BY 4.0 と ODbL の両方で配られている（registry.opendata.aws/virtual_shizuoka）。OSM と混ぜるので ODbL を採る
}


def say(*a):
    print(*a, flush=True)


def fetch(url, cache):
    """URL → 手元のファイル（LAS／LAZ。zip は中の 1 本を出す）。無ければ None"""
    base = os.path.join(cache, hashlib.sha1(url.encode()).hexdigest()[:12] + "-" + re.sub(r"[^\w.-]", "_", url.split("?")[0].split("/")[-1]))
    zipped = base.lower().endswith(".zip")
    dst = base[:-4] + ".las" if zipped else base
    if os.path.exists(dst):
        return dst
    os.makedirs(cache, exist_ok=True)
    with alone(base + ".lock"):  # 隣の升を別のプロセスが組む時、同じ図郭を 2 度取らない・書きかけを混ぜない
        return dst if os.path.exists(dst) else download(url, base, dst, zipped)


@contextlib.contextmanager
def alone(path):
    """同じ名前の札を持つのは 1 プロセスだけ。落ちれば OS が札を放す（fcntl の無い Windows では待たない）"""
    with open(path, "w") as f:
        if fcntl:
            fcntl.flock(f, fcntl.LOCK_EX)
        yield


def download(url, base, dst, zipped):
    try:
        with urllib.request.urlopen(url, timeout=600) as r, open(base + ".tmp", "wb") as f:
            total = int(r.headers.get("Content-Length") or 0)
            say(f"点群を取る：{url.split('/')[-1]}（{total / 1e6:.0f} MB）")
            while b := r.read(1 << 20):
                f.write(b)
    except urllib.error.HTTPError as e:
        if e.code in (403, 404):  # S3 は無い鍵に 403 を返す
            return None
        raise
    if zipped:
        with zipfile.ZipFile(base + ".tmp") as z:
            names = [n for n in z.namelist() if n.lower().endswith((".las", ".laz"))]
            if len(names) != 1:
                raise SystemExit(f"{url} の中の LAS が {len(names)} 本ある（1 本のはず）")
            dst = base[:-4] + os.path.splitext(names[0])[1].lower()
            with z.open(names[0]) as s, open(dst + ".tmp", "wb") as f:
                while b := s.read(1 << 22):
                    f.write(b)
        os.remove(base + ".tmp")
        os.replace(dst + ".tmp", dst)
    else:
        os.replace(base + ".tmp", dst)
    return dst


def inside(x, y, rects):
    """どれかの枠に入る点。枠が多い時は 1 m の升に塗って引く（縁では最大 1 m 広く取る）"""
    k = np.zeros(len(x), bool)
    if len(rects) <= 8:
        for x0, y0, x1, y1 in rects:
            k |= (x >= x0) & (x < x1) & (y >= y0) & (y < y1)
        return k
    r = np.asarray(rects)
    ox, oy = np.floor(r[:, :2].min(0))
    w, h = (np.ceil(r[:, 2:].max(0)) - (ox, oy)).astype(int)
    if w * h > 400_000_000:  # 枠が遠くに散らばる時は、升がメモリに載らない
        for i in range(0, len(rects), 8):
            k |= inside(x, y, rects[i:i + 8])
        return k
    m = np.zeros((h, w), bool)
    for x0, y0, x1, y1 in rects:
        m[int(y0 - oy):int(np.ceil(y1 - oy)), int(x0 - ox):int(np.ceil(x1 - ox))] = True
    i = np.flatnonzero((x >= ox) & (x < ox + w) & (y >= oy) & (y < oy + h))
    k[i] = m[(y[i] - oy).astype(int), (x[i] - ox).astype(int)]
    return k


def read(path, rects):
    import laspy
    out = []
    lo, hi = np.min([r[:2] for r in rects], 0), np.max([r[2:] for r in rects], 0)
    with laspy.open(path) as f:
        h = f.header
        if h.maxs[0] < lo[0] or h.mins[0] > hi[0] or h.maxs[1] < lo[1] or h.mins[1] > hi[1]:
            return out
        for c in f.chunk_iterator(4_000_000):
            x, y = np.asarray(c.x), np.asarray(c.y)
            k = inside(x, y, rects)
            if not k.any():
                continue
            rn, nr = np.asarray(c.return_number)[k].astype(np.uint8), np.asarray(c.number_of_returns)[k].astype(np.uint8)
            out.append((np.c_[x[k], y[k], np.asarray(c.z)[k]], (np.minimum(rn, 7) | np.minimum(nr, 7) << 3).astype(np.uint8), np.asarray(c.classification)[k].astype(np.uint8)))
    return out


def ground_from_low(p, cls):
    """地面の分類が無い点群：20 m の升ごとの一番低い所から 0.3 m 以内を地面とみなす"""
    k = np.floor(p[:, :2] / 20).astype(np.int64)
    _, i = np.unique(k, axis=0, return_inverse=True)
    i = i.reshape(-1)
    low = np.full(i.max() + 1, np.inf)
    np.minimum.at(low, i, p[:, 2])
    cls = cls.copy()
    cls[p[:, 2] < low[i] + .3] = 2
    return cls


def prune(req):
    """使い終わった点群を控えから消す。自分で取ったファイル（番号-図郭名）だけを見る。場所は LAS の頭の範囲で決める"""
    import laspy
    src = SOURCES[req["source"]["id"]]
    tr = Transformer.from_crs(6668, src["epsg"], always_xy=True)
    m, keep = req.get("margin", 300), []
    for b in req["keep"]:
        xs, ys = tr.transform([b[0], b[2], b[0], b[2]], [b[1], b[1], b[3], b[3]])
        keep.append((min(xs) - m, min(ys) - m, max(xs) + m, max(ys) + m))
    out = dict(deleted=[], bytes=0, kept=0)
    for n in sorted(os.listdir(req["cache"])) if os.path.isdir(req["cache"]) else []:
        q = os.path.join(req["cache"], n)
        if not re.fullmatch(r"[0-9a-f]{12}-" + src["zone"] + r"[A-T][A-H]\d{4}\.(las|laz)", n) or os.path.islink(q):
            continue
        with laspy.open(q) as f:
            h = f.header
        if any(h.mins[0] <= x1 and h.maxs[0] >= x0 and h.mins[1] <= y1 and h.maxs[1] >= y0 for x0, y0, x1, y1 in keep):
            out["kept"] += 1
            continue
        out["deleted"].append(n)
        out["bytes"] += os.path.getsize(q)
        if req.get("delete"):
            os.remove(q)
    print(json.dumps(out))


def main(req):
    src, boxes = req["source"], req["boxes"]
    if "files" in src:
        paths, epsg, att = [], src.get("epsg"), src.get("attribution") or "点群（出典の記入なし）"
        lic = src.get("license") or "unknown"
        for f in src["files"]:
            q = fetch(f, req["cache"]) if re.match(r"https?://", f) else os.path.expanduser(f)
            if not q or not os.path.exists(q):
                raise SystemExit(f"点群が見つからない：{f}")
            paths.append(q)
        if not epsg:
            import laspy
            with laspy.open(paths[0]) as f:
                crs = f.header.parse_crs()
            if crs is None:
                raise SystemExit("点群に座標系が書かれていない。EPSG の番号を入れてください")
            epsg = (crs.sub_crs_list[0] if crs.is_compound else crs).to_epsg()
            if not epsg:
                raise SystemExit("点群の座標系の EPSG が分からない。番号を入れてください")
    else:
        s = SOURCES[src["id"]]
        epsg, att, paths = s["epsg"], s["attribution"], None
        lic = s["license"]
    crs = CRS.from_epsg(int(epsg))
    if not crs.is_projected or any(abs(a.unit_conversion_factor - 1) > 1e-9 for a in crs.axis_info[:2]):
        raise SystemExit(f"EPSG:{epsg} は m の平面座標ではない")
    tr = Transformer.from_crs(6668, crs, always_xy=True)
    if paths is None:
        paths = []
        for name, urls in s["sheets"](boxes, tr, req["cache"]):
            q = next((q for u in urls if (q := fetch(u, req["cache"]))), None)
            if q:
                paths.append(q)
            else:
                say(f"図郭 {name} の点群は無い")
        if not paths:
            raise SystemExit("この場所の点群が見つからない")
    rects = []
    for b in boxes:
        xs, ys = tr.transform([b[0], b[2], b[0], b[2]], [b[1], b[1], b[3], b[3]])
        rects.append((min(xs), min(ys), max(xs), max(ys)))
    got = []
    for i, q in enumerate(paths, 1):
        got += read(q, rects)
        say(f"点群を読んだ {i} / {len(paths)}")
    if not got:
        raise SystemExit("選んだ建物のまわりに点が無い")
    p, ret, cls = (np.concatenate(a) for a in zip(*got))
    if (cls == 2).sum() < .002 * len(cls):
        say("地面の分類が無いので、低い点から地面を決めた")
        cls = ground_from_low(p, cls)
    np.savez(req["out"], p=p, ret=ret, cls=cls)
    fr, step = req["frame"], max(1, len(p) // 400_000)
    lon, lat = tr.transform(p[::step, 0], p[::step, 1], direction="INVERSE")
    np.c_[(lon - fr["lon"]) * fr["mx"], (lat - fr["lat"]) * fr["my"], p[::step, 2], cls[::step]].astype("<f4").tofile(req["view"])
    json.dump(dict(epsg=int(epsg), attribution=att, license=lic, count=len(p)), open(re.sub(r"\.npz$", ".json", req["out"]), "w"), ensure_ascii=False)
    say(f"切り出した点 {len(p):,}")


if sys.argv[1] == "--list":
    print(json.dumps([dict(id=k, name=v["name"], bbox=v["bbox"], attribution=v["attribution"], license=v["license"]) for k, v in SOURCES.items()], ensure_ascii=False))
elif sys.argv[1] == "--prune":
    prune(json.load(open(sys.argv[2], encoding="utf8")))
else:
    main(json.load(open(sys.argv[1], encoding="utf8")))
