# 重なりの組ごとに、点群で「いま建っている所」を数える（どの足形がいまの建物に合うかを決める材料）
#   python3 evidence.py <points.npz> <request.json>    { epsg, groups: [{ members: [[輪, …], …], prints: [[輪, …], …] }], out }（輪は経緯度・各要素は多角形 1 つか、離れた多角形の列）
# 出力：[{ cells: { "棟の印|足形の印": [高い, 低い, 点なし], … }, prints: [{ roof, ground }, …] }, …]
#   印＝その升を含む棟・足形の番号をカンマでつないだ物。升は 0.5 m。高い＝地面から 2 m より上。木の枝（反射が 1 つでない点）しか無い升は「点なし」に数える
import sys, json
import numpy as np
from PIL import Image, ImageDraw
from pyproj import Transformer
from scipy.spatial import cKDTree

G = .5
npz = np.load(sys.argv[1])
req = json.load(open(sys.argv[2], encoding="utf8"))
p, cls, ret = npz["p"], npz["cls"], npz["ret"]
tr = Transformer.from_crs(6668, int(req["epsg"]), always_xy=True)
g = p[cls == 2]
k = np.unique(np.floor(g[:, :2] / 2).astype(np.int64), axis=0, return_index=True)[1] if len(g) else []   # 地面は 2 m に 1 点で足りる
gt, gz = (cKDTree(g[k][:, :2]), g[k][:, 2]) if len(g) else (None, None)
sel = (cls != 2) & ((ret >> 3) <= 1)
top, low = p[sel], p[cls == 2]
S = 20
def index(q):
    key = np.floor(q[:, :2] / S).astype(np.int64)
    d = {}
    if len(q):
        o = np.lexsort((key[:, 1], key[:, 0]))
        c = np.flatnonzero(np.r_[True, (np.diff(key[o], axis=0) != 0).any(1)])
        for a, b in zip(c, np.r_[c[1:], len(o)]):
            d[tuple(key[o[a]])] = o[a:b]
    return d
IT, IL = index(top), index(low)
def pick(q, ix, x0, y0, x1, y1):
    a = [ix[i, j] for i in range(int(x0 // S), int(x1 // S) + 1) for j in range(int(y0 // S), int(y1 // S) + 1) if (i, j) in ix]
    q = q[np.concatenate(a)] if a else q[:0]
    return q[(q[:, 0] >= x0) & (q[:, 0] < x1) & (q[:, 1] >= y0) & (q[:, 1] < y1)]
def polys(rs):   # 多角形 1 つ（輪の列）か、多角形の列
    return [rs] if rs and isinstance(rs[0][0][0], (int, float)) else rs
out = []
for grp in req["groups"]:
    sh = [[[np.c_[tr.transform(*np.array(r).T)] for r in q] for q in polys(s)] for s in grp["members"] + grp["prints"]]
    xy = np.concatenate([q[0] for s in sh for q in s])
    x0, y0 = np.floor(xy.min(0)) - 1
    W, H = (np.ceil((xy.max(0) + 1 - (x0, y0)) / G)).astype(int)
    masks = []
    for s in sh:
        im = Image.new("1", (int(W), int(H)))
        dr = ImageDraw.Draw(im)
        for q in s:
            for i, r in enumerate(q):
                dr.polygon([tuple(t) for t in (r - (x0, y0)) / G - .5], fill=0 if i else 1)
        masks.append(np.asarray(im).copy())
    x1, y1 = x0 + W * G, y0 + H * G
    t, l = pick(top, IT, x0, y0, x1, y1), pick(low, IL, x0, y0, x1, y1)
    z = np.full(W * H, -np.inf)
    np.maximum.at(z, ((t[:, 1] - y0) / G).astype(int) * W + ((t[:, 0] - x0) / G).astype(int), t[:, 2])
    seen = np.isfinite(z)
    lz = np.zeros(W * H, bool)
    lz[((l[:, 1] - y0) / G).astype(int) * W + ((l[:, 0] - x0) / G).astype(int)] = True
    Y, X = np.mgrid[0:H, 0:W]
    gr = gz[gt.query(np.c_[(X.ravel() + .5) * G + x0, (Y.ravel() + .5) * G + y0])[1]] if gt else np.full(W * H, np.nan)
    hi = seen & (z - gr > 2)
    lo = ~hi & (seen | lz)
    n = len(grp["members"])
    M = np.array([m.ravel() for m in masks])
    cells = {}
    inside = np.flatnonzero(M.any(0))
    u, inv = np.unique(M[:, inside], axis=1, return_inverse=True)
    inv = inv.reshape(-1)
    for c in range(u.shape[1]):
        i = inside[inv == c]
        on = np.flatnonzero(u[:, c])
        cells[",".join(str(a) for a in on if a < n) + "|" + ",".join(str(a - n) for a in on if a >= n)] = [int(hi[i].sum()), int(lo[i].sum()), int((~hi[i] & ~lo[i]).sum())]
    pr = []
    for m in M[n:]:
        i = m & hi
        pr.append(dict(roof=float(np.median(z[i])), ground=float(np.min(gr[m]))) if i.any() else None)
    out.append(dict(cells=cells, prints=pr))
json.dump(out, open(req["out"], "w"))
