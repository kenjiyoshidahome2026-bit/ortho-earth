#!/usr/bin/env python3
# 河津七滝ループ橋の 3D モデル（glTF 2.0・.glb・2026-12-23）。静岡県 VIRTUAL SHIZUOKA 2019 の車載（MMS）点群 08OF4060 を測った寸法から部材を組む。
#   使い方：python3 build-bridge.py <axis.npz> <colors.json か -> <out.glb>（隣に out.json＝錨と一番低い点の標高＝頁が置く時に使う）
#   --lite＝地図に載せる軽い版（EqualTiles の bridges3d＝bridge-mlt.mjs の元）：手すり・遮音壁・配管・横桁・地面を省き、断面を粗くし、地図の粗い地形から浮かないよう橋脚を 8 m 深く埋める。両端は地図の地面に届くまで延ばす（bridge-ends.npz）
#   axis.npz＝中心線（1 m おき・C：平面直角 VIII 系の (138.93883, 34.79174) からの東・北 m と標高、T：向き、cr：横断勾配）。
#   座標＝錨（138.93883, 34.79174, 標高 0）の東北上（平面直角の北→真北の回転と縮尺を直した後）・m。glTF は Y 上＝(東, 上, −北)。
#   断面の l＝進行方向（上り）の左が正（環では内側）、h＝その場の中心の路面からの高さ。
import sys, json, struct, math
import numpy as np
LITE = "--lite" in sys.argv; DEEP = 8. if LITE else 0.; SKIP = ("rail", "noise", "drain", "cross", "stringer", "approach_rail", "approach_barrier", "approach_cross", "road_surface", "approach_road", "ground")
A = np.load(sys.argv[1]); C, T, cr = A["C"], A["T"], A["cr"]; NS = len(C)
COL = {"road": "6b6b6b", "concrete": "a9a69c", "steel": "5d6f66", "barrier": "b9c4c6", "rail": "8d9492", "pier_steel": "5d6f66", "pier_concrete": "a19d92", "footing": "8f8b80", "ground": "d6d6d0"}
if sys.argv[2] != "-": COL.update(json.load(open(sys.argv[2])))
# ---- 平面直角 VIII 系（JGD2011）→ 錨の東北上：正変換の数値微分の逆
D = math.pi / 180; LON, LAT = 138.93883, 34.79174
def jpc8(lon, lat):
    a = 6378137; f = 1 / 298.257222101; e2 = f * (2 - f); p = lat * D; N = a / math.sqrt(1 - e2 * math.sin(p) ** 2); t = math.tan(p) ** 2; c = e2 / (1 - e2) * math.cos(p) ** 2; q = (lon - 138.5) * D * math.cos(p)
    M = lambda p: a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64) * p - (3 * e2 / 8 + 3 * e2 ** 2 / 32) * math.sin(2 * p) + 15 * e2 ** 2 / 256 * math.sin(4 * p))
    return .9999 * N * (q + (1 - t + c) * q ** 3 / 6), .9999 * (M(p) - M(36 * D) + N * math.tan(p) * (q * q / 2 + (5 - t + 9 * c) * q ** 4 / 24))
_e2 = 0.00669438002290; _w = 1 - _e2 * math.sin(LAT * D) ** 2; ME = 6378137 / math.sqrt(_w) * math.cos(LAT * D) * D; MN = 6378137 * (1 - _e2) / _w ** 1.5 * D; h = 1e-4
J = np.array([(np.subtract(jpc8(LON + h, LAT), jpc8(LON - h, LAT))) / (2 * h * ME), (np.subtract(jpc8(LON, LAT + h), jpc8(LON, LAT - h))) / (2 * h * MN)]).T
TOENU = np.linalg.inv(J)
def gl(P):
    P = np.asarray(P, float); q = P[..., :2] @ TOENU.T; return np.stack([q[..., 0], P[..., 2], -q[..., 1]], -1)
# ---- メッシュの入れ物：部材の名前 → 三角形（角は立て、長手は滑らか）
parts = {}
def tris(name, mat, p, n=None):   # p: (k,3,3) 平面直角の系
    p = gl(p)
    if n is None: n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]); L = np.linalg.norm(n, axis=1); k = L > 1e-9; p = p[k]; n = np.repeat((n[k] / L[k, None])[:, None], 3, 1)
    parts.setdefault((name, mat), []).append((p, n))
def at(s): i = int(np.clip(math.floor(s), 0, NS - 2)); f = s - i; return C[i] * (1 - f) + C[i + 1] * f, T[i] * (1 - f) + T[i + 1] * f
def place(s, lh):
    c, t = at(s); t = t / np.linalg.norm(t); n = np.array([-t[1], t[0]]); lh = np.asarray(lh, float); return np.c_[c[:2] + lh[:, :1] * n, c[2] + lh[:, 1]]
def sweep(name, mat, prof, s0, s1, step=2., caps=True, edges=None):   # prof(s) → 閉じた多角形（時計回り＝外が左）
    if LITE:
        if name.startswith(SKIP): return
        step = max(step, 4.); prof = LITEPROF.get(name, prof); edges = None
    S = np.linspace(s0, s1, max(2, int(round((s1 - s0) / step)) + 1)); V = np.array([place(s, prof(s)) for s in S]); m = V.shape[1]
    q = np.asarray(prof(S[0]), float); area = sum(q[i][0] * q[(i + 1) % m][1] - q[(i + 1) % m][0] * q[i][1] for i in range(m))
    G = gl(V); k = len(S)
    for e in (range(m) if edges is None else edges):
        a, b = G[:, e], G[:, (e + 1) % m]
        if np.linalg.norm(b - a, axis=1).max() < 1e-4: continue
        d = np.gradient(a + b, axis=0); n = np.cross(b - a, d); n /= np.maximum(np.linalg.norm(n, axis=1), 1e-9)[:, None]
        if area < 0: n = -n
        A0, B0, A1, B1 = a[:-1], b[:-1], a[1:], b[1:]; t1 = np.stack([A0, B0, B1], 1); t2 = np.stack([A0, B1, A1], 1); n1 = np.stack([n[:-1], n[:-1], n[1:]], 1); n2 = np.stack([n[:-1], n[1:], n[1:]], 1)
        P = np.concatenate([t1, t2]); Q = np.concatenate([n1, n2]); w = np.einsum("ij,ij->i", np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]), Q[:, 0]) < 0; P[w] = P[w][:, [0, 2, 1]]; Q[w] = Q[w][:, [0, 2, 1]]
        parts.setdefault((name, mat), []).append((P, Q))
    if caps:
        for s, sg in ((s0, -1), (s1, 1)):
            pl = np.asarray(prof(s), float); v = place(s, pl); I = ear(pl); _, t = at(s); nn = np.array([t[0], t[1], 0]) * sg; X = v[np.array(I)]; w = np.einsum("ij,j->i", np.cross(X[:, 1] - X[:, 0], X[:, 2] - X[:, 0]), nn) < 0; X[w] = X[w][:, [0, 2, 1]]; tris(name, mat, X)
def ear(p):   # 耳切り
    p = [tuple(map(float, q)) for q in p]; I = list(range(len(p))); cr2 = lambda a, b, c: (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    sg = 1 if sum(p[i][0] * p[(i + 1) % len(p)][1] - p[(i + 1) % len(p)][0] * p[i][1] for i in I) > 0 else -1; out = []
    while len(I) > 3:
        for k in range(len(I)):
            a, b, c = p[I[k - 1]], p[I[k]], p[I[(k + 1) % len(I)]]
            if sg * cr2(a, b, c) <= 0: continue
            if any(sg * cr2(a, b, p[j]) >= 0 and sg * cr2(b, c, p[j]) >= 0 and sg * cr2(c, a, p[j]) >= 0 for j in I if p[j] not in (a, b, c)): continue
            out.append((I[k - 1], I[k], I[(k + 1) % len(I)])); I.pop(k); break
        else: I.pop(int(np.argmin([abs(cr2(p[I[k - 1]], p[I[k]], p[I[(k + 1) % len(I)]])) for k in range(len(I))])))
    return out + [tuple(I)]
def prism(name, mat, fr, poly, axis, lo, hi):   # fr＝支点の枠（c, t, n）。poly＝(u, z) の多角形・axis "s"＝u は横（l）で s 方向へ押し出す／"l"＝u は長手で l 方向へ押し出す
    c, t, n = fr; U, W = (n, t) if axis == "s" else (t, n); f = lambda u, z, w: np.array([c[0] + U[0] * u + W[0] * w, c[1] + U[1] * u + W[1] * w, z]); I = ear(poly); m = len(poly); X = []
    ctr = None; a = [f(u, z, lo) for u, z in poly]; b = [f(u, z, hi) for u, z in poly]; Wv = np.array([W[0], W[1], 0])
    def put(q, nn):
        q = np.array(q); X.append(q if np.dot(np.cross(q[1] - q[0], q[2] - q[0]), nn) > 0 else q[[0, 2, 1]])
    for i, j, k in I: put([a[i], a[j], a[k]], -Wv); put([b[i], b[j], b[k]], Wv)
    sg = 1 if sum(poly[i][0] * poly[(i + 1) % m][1] - poly[(i + 1) % m][0] * poly[i][1] for i in range(m)) > 0 else -1
    for i in range(m):
        j = (i + 1) % m; du, dz = poly[j][0] - poly[i][0], poly[j][1] - poly[i][1]; nn = np.array([U[0] * dz, U[1] * dz, -du]) * sg; put([a[i], a[j], b[j]], nn); put([a[i], b[j], b[i]], nn)
    tris(name, mat, np.array(X))
box = lambda a, b, c, d: [(a, c), (b, c), (b, d), (a, d)]
# ---- 断面（点群を全区間で重ねた図から読んだ値）。環 → 出口は横断勾配（−0.06 → +0.02）で混ぜる
mixw = lambda s: float(np.clip((np.interp(s, np.arange(NS), cr) + .06) / .08, 0, 1)) if s > 400 else 0.
lerp = lambda a, b: (lambda s: (1 - mixw(s)) * np.array(a) + mixw(s) * np.array(b))
SLAB = lerp([(-5.21, 1.0), (-5.03, 1.0), (-5.03, .54), (-4.69, .54), (-4.69, .27), (4.37, -.257), (4.37, 0), (4.71, 0), (4.71, .457), (4.93, .457), (4.93, -.5), (3.7, -.571), (2.086, -.543), (1.31, -.31), (.36, -.243), (-.07, -.3), (-.76, -.17), (-2.1, -.1), (-2.39, -.17), (-4.03, -.214), (-5.21, 0)],
            [(-4.45, .25), (-4.4, .25), (-4.35, .25), (-3.75, .22), (-3.75, -.05), (3.78, .07), (3.78, .32), (4.0, .33), (4.2, .33), (4.45, .33), (4.45, -.17), (3.15, -.33), (1.4, -.3), (1.0, -.22), (.3, -.2), (0, -.25), (-.5, -.22), (-.95, -.26), (-1.49, -.38), (-3.2, -.4), (-4.45, -.3)])
END = NS - 1
LITEPROF = {} if not LITE else {   # 粗い断面（地覆・桁の箱だけ）
    "deck_slab": lerp([(-5.21, 1.0), (-4.69, 1.0), (-4.69, .27), (4.37, -.257), (4.37, .457), (4.93, .457), (4.93, -.5), (2.1, -.55), (-5.21, -.2)], [(-4.45, .25), (-3.75, .25), (-3.75, -.05), (3.78, .07), (3.78, .33), (4.45, .33), (4.45, -.17), (3.1, -.35), (-4.45, -.35)]),
    "girder_outer": lerp(box(-4.1, -2.29, -2.243, -.19), box(-3.22, -1.36, -2.45, -.35)), "girder_inner": lerp(box(2.0, 3.79, -2.243, -.5), box(1.4, 3.27, -2.38, -.3))}
sweep("deck_slab", "concrete", SLAB, 0, END, edges=[i for i in range(21) if i != 4]); sweep("road_surface", "road", SLAB, 0, END, edges=[4], caps=False)
G1 = lerp([(-4.03, -.21), (-2.39, -.17), (-2.39, -2.2), (-2.29, -2.2), (-2.29, -2.243), (-4.1, -2.243), (-4.1, -2.2), (-4.03, -2.2)], [(-3.12, -.4), (-1.49, -.38), (-1.49, -2.41), (-1.36, -2.41), (-1.36, -2.45), (-3.22, -2.45), (-3.22, -2.41), (-3.12, -2.41)])
G2 = lerp([(2.086, -.54), (3.7, -.57), (3.7, -2.2), (3.79, -2.2), (3.79, -2.243), (2.0, -2.243), (2.0, -2.2), (2.086, -2.2)], [(1.5, -.3), (3.15, -.33), (3.15, -2.34), (3.27, -2.34), (3.27, -2.38), (1.4, -2.38), (1.4, -2.34), (1.5, -2.34)])
sweep("girder_outer", "steel", G1, 0, END); sweep("girder_inner", "steel", G2, 0, END)
sweep("stringer", "steel", lerp([(-.13, -1.17), (.05, -1.17), (.05, -1.12), (-.03, -1.12), (-.03, -.3), (-.07, -.3), (-.07, -1.12), (-.13, -1.12)], [(-.1, -1.2), (.08, -1.2), (.08, -1.15), (0, -1.15), (0, -.25), (-.04, -.25), (-.04, -1.15), (-.1, -1.15)]), 0, 492)
SUP = [37.95, 78.95, 119.95, 161.15, 202.05, 243.15, 284.25, 325.25, 366.25, 407.4, 448.55, 490.3, 540.7]
xs = [SUP[0] - 41.05 * k / 8 for k in range(1, 8) if SUP[0] - 41.05 * k / 8 > .5]
for a, b in zip(SUP, SUP[1:] + [581.8]): xs += [a + (b - a) * k / 8 for k in range(8) if a + (b - a) * k / 8 < END - .5]
for s in xs:
    sweep("cross_frames", "steel", lerp([(-2.39, -.2), (2.086, -.55), (2.086, -1.98), (-2.39, -1.69)], [(-1.49, -.4), (1.5, -.33), (1.5, -1.95), (-1.49, -2.1)]), s - .02, s + .02, 1)
wall = lambda l0, l1, z0, z1, m0, m1, y0, y1: lerp([(l0, z0), (l1, z0), (l1, z1), (l0, z1)], [(m0, y0), (m1, y0), (m1, y1), (m0, y1)])
for a, b in ((19.3, 243.3), (265.7, 451.7)): sweep("noise_barrier_outer", "barrier", wall(-5.24, -5.16, 1.0, 2.29, -4.45, -4.37, .25, 1.6), a, b)
for a, b in ((34.3, 119.3), (198.3, 242.7), (280, 366), (442.7, 490)): sweep("noise_barrier_inner", "barrier", wall(4.86, 4.94, .457, 1.757, 4.4, 4.48, .33, 2.1), a, b)
circ = lambda l, z, r: [(l + r * math.cos(k * math.pi / 4), z + r * math.sin(k * math.pi / 4)) for k in range(8)]
sweep("rail_outer", "rail", lerp(circ(-5.12, 1.26, .07), circ(-4.05, 1.0, .06)), 0, END); sweep("rail_inner", "rail", lerp(circ(4.82, .757, .07), circ(4.07, 1.08, .06)), 0, END)
sweep("rail_outer", "rail", lambda s: circ(-4.05, .65, .06), 491, END); sweep("rail_inner", "rail", lambda s: circ(4.07, .75, .06), 491, END)
for s in np.arange(1, END, 2.):
    m = mixw(s)
    for nm, r0, r1 in (("rail_outer", (-5.12, 1.0, 1.26), (-4.12, .23, 1.0)), ("rail_inner", (4.82, .457, .757), (4.14, .33, 1.08))):
        l, a, b = [(1 - m) * u + m * v for u, v in zip(r0, r1)]; sweep(nm, "rail", lambda _: box(l - .04, l + .04, a, b), s - .04, s + .04, 1)
sweep("drain_pipe", "rail", lerp(circ(4.3, -1.74, .13), circ(3.5, -1.74, .13)), 0, 488)
# ---- 橋脚（環＝鋼の門形・S1〜S3 は下の段の梁の下から A 形に開く）
def frame(s): c, t = at(s); t = t / np.linalg.norm(t); return c, t, np.array([-t[1], t[0]])
LO, LI = (-8.19, -6.17), (5.81, 7.83)
# so / si＝外・内の柱の長手の面（測った値）、lo / li＝横の面
RING = [dict(s=37.95, up=284.25, base=(192.6, 193.4), so=(-1.31, 1.27), si=(-1.21, 1.28)),
        dict(s=78.95, up=325.25, base=(190.6, 190.6), A=1, so=(-1.31, 1.25), si=(-1.21, 1.21)),
        dict(s=119.95, up=366.25, base=(187.6, 187.6), A=1, so=(-1.2, 1.36), si=(-1.33, 1.13)),
        dict(s=161.15, up=407.4, base=(191.9, 192.8), A=1, so=(-1.47, 1.08), si=(-1.32, 1.18)),
        dict(s=202.05, up=448.55, base=(210.9, 212.1), so=(-1.31, 1.23), si=(-1.26, 1.2), lo=(-7.66, -6.17)),
        dict(s=243.15, up=None, base=(212.2, 210.2), so=(-1.31, 1.24), si=(-1.28, 1.25))]
for i, p in enumerate(RING):
    fr = frame(p["s"]); zl = fr[0][2]; zt = at(p["up"])[0][2] if p["up"] else zl; nm = f"pier_{i + 1}"
    for (a, b), z0, dt, (u0, u1) in ((p.get("lo", LO), p["base"][0] - (0 if p.get("A") else DEEP), -2.05, p["so"]), (LI, p["base"][1] - (0 if p.get("A") else DEEP), -2.65, p["si"])):
        mid = (u0 + u1) / 2; hw = (u1 - u0) / 2
        top = zt + dt
        if p.get("A"):
            zb = zl - 4.85; ap = zb - 3.33; o = lambda z: hw + .2455 * (zb - z); q = lambda z: .26 * (ap - z)
            prism(nm, "pier_steel", fr, [(mid + u, z) for u, z in ((-hw, top), (-hw, zb), (-o(z0), z0), (-q(z0), z0), (0, ap), (q(z0), z0), (o(z0), z0), (hw, zb), (hw, top))], "l", a, b)
            for sg in (1, -1): m = mid + sg * (o(z0) + q(z0)) / 2; prism(f"footing_{i + 1}", "footing", fr, box(m - 2.1, m + 2.1, z0 - 2.5 - DEEP, z0), "l", a - .8, b + .8)
        else: prism(nm, "pier_steel", fr, box(u0, u1, z0, top), "l", a, b)
    for z in ([zl, zt] if p["up"] else [zl]):
        prism(nm, "pier_steel", fr, [(-6.17, z - 2.72), (-6.17, z - 5.7), (-4.8, z - 4.71), (4.45, z - 4.71), (5.81, z - 5.7), (5.81, z - 2.72)], "s", (p["so"][0] + p["si"][0]) / 2, (p["so"][1] + p["si"][1]) / 2)
for s in SUP:
    m = mixw(s)
    for l in ((1 - m) * -3.2 + m * -2.3, (1 - m) * 2.9 + m * 2.33): sweep("bearings", "steel", lambda _: box(l - .4, l + .4, -2.8 if s < 480 else -3.05, -2.24 if s < 480 else -2.4), s - .4, s + .4, 1)
# ---- 出口側（コンクリートの門形）
for i, (s, zt, zf, zc, zb) in enumerate(((490.3, -3.0, -4.52, -5.0, -18.5), (540.7, -3.12, -4.6, -5.1, -15.6))):
    fr = frame(s); z = at(489 if i == 0 else 540)[0][2]; nm = f"pier_{i + 7}"
    prism(nm, "pier_concrete", fr, [(-4.85, z + zt), (-4.85, z + zc), (-2.55, z + zc), (-1.36, z + zf), (1.32, z + zf), (2.45, z + zc), (4.75, z + zc), (4.75, z + zt)], "s", -1.65, 1.65)
    for a, b in ((-5.05, -2.55), (2.45, 5.0)): prism(nm, "pier_concrete", fr, box(a, b, z + zb, z + zc), "s", -1.25, 1.25)
    prism(f"footing_{i + 7}", "footing", fr, box(-5.7, 5.7, z + zb - 1.5 - DEEP, z + zb), "s", -1.9, 1.9)
# ---- 南東の取り付け（bridge-approach.npz＝中心線 1 m おき・上りの向き・路面の左右の幅 W）：s 0〜249 は橋（端は図郭の外へ続く）、249〜318 は地面の上の道、318 で環の橋へ
import os
HERE = os.path.dirname(os.path.abspath(__file__)); B = np.load(HERE + "/bridge-approach.npz"); RINGAXIS = (C, T, cr, NS); C, T, cr, NS = B["C"], B["T"], B["cr"], len(B["C"]); JOINT, AE = 249, NS - 1
def smooth(v, w): p = np.r_[np.full(w, v[0]), v, np.full(w, v[-1])]; k = np.hanning(2 * w + 1); return np.convolve(p, k / k.sum(), "valid")
W = np.array([smooth(np.array([np.median(c[max(0, i - 4):i + 5]) for i in range(NS)]), 5) for c in B["W"].T]); W[:, :JOINT - 6] = np.clip(W[:, :JOINT - 6], 3.7, 4.3); ix = np.arange(NS)
val = lambda v, s: float(np.interp(s, ix, v)); edge = lambda s: (min(val(W[0], s), 4.3), min(val(W[1], s), 4.3))   # 左（+l）・右（−l）
def slab_a(s):
    L, R = edge(s); k = val(cr, s); return [(-R - .57, -k * R + .33), (-R, -k * R + .3), (-R, -k * R), (L, k * L), (L, k * L + .3), (L + .57, k * L + .33), (L + .57, k * L - .2), (3.2, k * 3.2 - .38), (-3.2, -k * 3.2 - .38), (-R - .57, -k * R - .2)]
sweep("approach_slab", "concrete", slab_a, 0, JOINT, edges=[i for i in range(10) if i != 2]); sweep("approach_road", "road", slab_a, 0, JOINT, edges=[2], caps=False)
for nm, a, b in (("approach_girder_right", -3.2, -1.5), ("approach_girder_left", 1.5, 3.2)): sweep(nm, "steel", (lambda a, b: lambda s: box(a, b, -2.35, val(cr, s) * (a + b) / 2 - .34))(a, b), 0, JOINT)
for s in np.arange(5, JOINT, 5.): sweep("approach_cross_frames", "steel", lambda _: box(-1.5, 1.5, -2., -.45), s - .02, s + .02, 1)
for sg, nm, bars in ((1, "left", [(87.5, 212.5)]), (-1, "right", [(38, 92)])):
    e = lambda s, sg=sg: (edge(s)[0] if sg > 0 else edge(s)[1]); y = lambda s, sg=sg: sg * val(cr, s) * e(s)
    for z in (.8, .97): sweep("approach_rail_" + nm, "rail", lambda s, z=z: circ(sg * (e(s) + .25), y(s) + z, .06), 0, JOINT)
    for s in np.arange(1, JOINT, 2.): sweep("approach_rail_" + nm, "rail", lambda _: box(sg * (e(s) + .27) - .04, sg * (e(s) + .27) + .04, y(s) + .3, y(s) + 1.), s - .04, s + .04, 1)
    for a, b in bars: sweep("approach_barrier_" + nm, "barrier", lambda s: box(sg * (e(s) + .5) - .04, sg * (e(s) + .5) + .04, y(s) + .33, y(s) + 2.0), a, b)
# 地面の格子（真の東北上・標高）
GR = np.load(HERE + "/bridge-ground.npz"); gz, gd, gx0, gy0, gh = GR["z"].astype(float), GR["d"].astype(float), float(GR["x0"]), float(GR["y0"]), float(GR["step"])
def ground(p):
    e = TOENU @ np.asarray(p[:2]); u, v = (e[0] - gx0) / gh, (e[1] - gy0) / gh; i, j = int(u), int(v); a, b = u - i, v - j; return gz[j, i] * (1 - a) * (1 - b) + gz[j, i + 1] * a * (1 - b) + gz[j + 1, i] * (1 - a) * b + gz[j + 1, i + 1] * a * b
for i, s in enumerate((40, 76.7, 113.3, 158.7, 204)):   # 支点の位置は航空点群の梁の端・柱の形は出口側に倣った推定
    fr = frame(s); z = fr[0][2]; nm = f"approach_pier_{i + 1}"; c, t, n = fr
    prism(nm, "pier_concrete", fr, [(-4.85, z - 2.7), (-4.85, z - 4.7), (-2.55, z - 4.7), (-1.36, z - 4.2), (1.36, z - 4.2), (2.55, z - 4.7), (4.85, z - 4.7), (4.85, z - 2.7)], "s", -1.4, 1.4)
    for a, b in ((-5, -2.55), (2.55, 5)):
        zb = min(ground(c[:2] + n * l + t * w) for l in (a, b) for w in (-1.5, 1.5)) - .5 - DEEP; prism(nm, "pier_concrete", fr, box(a, b, zb, z - 4.7), "s", -1.2, 1.2)
    for l in (-2.35, 2.35): prism(nm, "steel", fr, box(l - .4, l + .4, z - 2.75, z - 2.35), "s", -.4, .4)
fr = frame(JOINT + .8); c, t, n = fr; prism("approach_abutment", "pier_concrete", fr, box(-5, 5, min(ground(c[:2] + n * l) for l in (-5, 0, 5)) - 2, c[2] - .45), "s", -.8, .8)
def strip(s):   # 地面の上の道（両端は橋の幅へ寄せる）
    u = min(1, (AE - s) / 8, (s - JOINT) / 4 + .3); L, R = u * val(W[0], s) + (1 - u) * 4.37, u * val(W[1], s) + (1 - u) * 4.69; k = val(cr, s); return [(-R, -k * R), (L, k * L), (L, k * L - .5), (-R, -k * R - .5)]
sweep("road_at_grade", "road", strip, JOINT, AE, step=1.)
# 地面を道の下へ押さえる（道は 0.5 m 厚の帯＝地面が路面から顔を出さないように）
ex = gx0 + gh * np.arange(gz.shape[1]); ey = gy0 + gh * np.arange(gz.shape[0]); EX, EY = np.meshgrid(ex, ey); capz = np.full(gz.shape, np.inf)
for s in np.arange(JOINT - 3, AE + .1, .5):
    c, t = at(s); e = TOENU @ c[:2]; t = TOENU @ t; t = t / np.linalg.norm(t); a = (EX - e[0]) * t[0] + (EY - e[1]) * t[1]; l = -(EX - e[0]) * t[1] + (EY - e[1]) * t[0]; L, R = val(W[0], s) + 1.6, val(W[1], s) + 1.6; k = (abs(a) < .6) & (l < L) & (l > -R); capz[k] = np.minimum(capz[k], c[2] + val(cr, s) * l[k] - .15)
# ---- 軽い版だけ：図郭の外の続き（bridge-ends.npz＝隣の図郭 08OF4050・4070・4071 の車載点群から測った中心線）。地図の地面と同じ高さになる所まで延ばす
if LITE:
    X = np.load(HERE + "/bridge-ends.npz"); EN = {k: [X[f"{k}_{q}"].astype(float) for q in "CTr"] for k in ("nw", "se", "far")}
    # 継ぎ目の向きをそろえる：別々に測った線の端の接線が 2° ほど違う＝幅 4.45 m の縁で 10 数 cm のくさび形の隙間になった（2026-12-23 Kenji「何か道が切れています」）
    _t = EN["se"][1][0] + EN["far"][1][-1]; EN["se"][1][0] = EN["far"][1][-1] = _t / np.linalg.norm(_t); EN["far"][0][-1] = EN["se"][0][0]; EN["far"][2][-1] = EN["se"][2][0]
    def use(k): global C, T, cr, NS, ix; C, T, cr = EN[k]; NS = len(C); ix = np.arange(NS); return NS - 1
    dk = lambda b: lambda s: [(-4.45, .33), (-3.95, .33), (-3.95, -3.95 * val(cr, s)), (3.95, 3.95 * val(cr, s)), (3.95, .33), (4.45, .33), (4.45, -b), (-4.45, -b)]
    e = use("nw"); sweep("ext_nw_deck", "concrete", dk(.35), 0, 66); sweep("ext_nw_girder", "steel", lambda s: box(-3.2, 3.2, -2.4, -.3), 0, 60); sweep("ext_nw_road", "road", dk(6.), 66, e)   # 66 m までが橋（高欄と接合の位置）・先は地面の上
    fr = frame(17.); z = fr[0][2]; prism("ext_nw_pier", "pier_concrete", fr, box(-4.8, 4.8, z - 4.6, z - 2.4), "s", -1.4, 1.4)   # 柱は車載点群に写っている（s 17）・太さは隣の橋脚に倣う
    for a, b in ((-5, -2.5), (2.5, 5)): prism("ext_nw_pier", "pier_concrete", fr, box(a, b, z - 24, z - 4.6), "s", -1.2, 1.2)
    e = use("se"); sweep("ext_se_deck", "concrete", dk(.35), 0, e); sweep("ext_se_girder", "steel", lambda s: box(-3.2, 3.2, -2.35, -.3), 0, e)
    for s in (e - 5., e - 45.):   # 位置も形も推定（取り付け橋の間隔 37〜45 m に倣う）
        fr = frame(s); z = fr[0][2]; prism("ext_se_pier", "pier_concrete", fr, box(-4.8, 4.8, z - 4.6, z - 2.35), "s", -1.4, 1.4)
        for a, b in ((-5, -2.5), (2.5, 5)): prism("ext_se_pier", "pier_concrete", fr, box(a, b, z - 28, z - 4.6), "s", -1.2, 1.2)
    # 地面の上の道：地図の地形はここで 5〜18 m 低い（実際は斜面の中ほどの道）＝路面は測った高さのまま、下を盛土のように塞ぐ
    e = use("far"); dep = lambda s: float(np.interp(s, [0, 60, 180, 280, e], [5, 9, 11, 18, 24])); sweep("ext_se_road", "road", lambda s: dk(dep(s))(s), 0, e)
C, T, cr, NS = RINGAXIS
for A_, s0, s1, lo in ((RINGAXIS, 0, 577, 3.), (((B["C"], B["T"], B["cr"], len(B["C"]))), 0, JOINT - 6, 3.)):   # 桁の下は 3 m 空ける（航空の点が床を地面と取り違えた升の保険）
    for i in range(s0, s1, 1):
        if A_ is RINGAXIS and (i < 6 or i > 570): continue
        e = TOENU @ A_[0][i][:2]; k = np.hypot(EX - e[0], EY - e[1]) < 5.5; capz[k] = np.minimum(capz[k], A_[0][i][2] - lo)
low = np.isfinite(gz) & (gz > capz); print("ground cells held down:", int(low.sum()), "max", round(float((gz - capz)[low].max()), 2) if low.any() else 0); gz = np.where(low, capz, gz)
gz = gz - np.where(gd > 43, .25, 0)   # 縁＝地図の地形と重なる帯は少し下げる
gy, gx = np.gradient(gz, gh); Ng = np.stack([-gx, np.ones_like(gz), gy], -1); Ng = np.where(np.isfinite(Ng), Ng, np.array([0, 1., 0])); Ng /= np.linalg.norm(Ng, axis=-1)[..., None]; Pg = np.stack([EX, gz, -EY], -1)
q = np.isfinite(gz); q = q[:-1, :-1] & q[1:, :-1] & q[:-1, 1:] & q[1:, 1:]; j, i = np.nonzero(q); ti = [((j, i), (j, i + 1), (j + 1, i + 1)), ((j, i), (j + 1, i + 1), (j + 1, i))]
for t3 in ti: parts.setdefault(("ground", "ground"), []).append((np.stack([Pg[a] for a in t3], 1), np.stack([Ng[a] for a in t3], 1)))
# 縁のすそ＝表示中の地形は拡大率で粗くなり縁の高さが合わない。モデル側が高い所を 8 m 下まで塞ぐ（低い所は下の受け皿が塞ぐ）
Q = np.pad(q, 1); sk = []
for (dj, di), (a, b) in {(0, -1): ((0, 0), (1, 0)), (0, 1): ((1, 1), (0, 1)), (-1, 0): ((0, 1), (0, 0)), (1, 0): ((1, 0), (1, 1))}.items():
    j, i = np.nonzero(q & ~Q[1 + dj:Q.shape[0] - 1 + dj, 1 + di:Q.shape[1] - 1 + di]); A, B_ = (j + a[0], i + a[1]), (j + b[0], i + b[1]); D = np.array([0, -8., 0])
    for t3, n3 in (((Pg[A], Pg[A] + D, Pg[B_]), (Ng[A], Ng[A], Ng[B_])), ((Pg[B_], Pg[A] + D, Pg[B_] + D), (Ng[B_], Ng[A], Ng[B_]))): sk += [(np.stack(t3, 1), np.stack(n3, 1)), (np.stack(t3[::-1], 1), np.stack(n3[::-1], 1))]
parts.setdefault(("ground_skirt", "ground"), []).extend(sk)
# 受け皿＝地図の地形より 5 m 以上（南東の端だけ 2.5 m）低い面を穴の外 50 m まで敷く（地図側が高い縁の隙間から空が見えないように。普段は地形の下で見えない）
uz = GR["uz"].astype(float); us = float(GR["ustep"]); UX, UY = np.meshgrid(float(GR["ux0"]) + us * np.arange(uz.shape[1]), float(GR["uy0"]) + us * np.arange(uz.shape[0])); Pu = np.stack([UX, uz, -UY], -1); Nu = np.zeros_like(Pu); Nu[..., 1] = 1
q = np.isfinite(uz); q = q[:-1, :-1] & q[1:, :-1] & q[:-1, 1:] & q[1:, 1:]; j, i = np.nonzero(q)
for t3 in (((j, i), (j, i + 1), (j + 1, i + 1)), ((j, i), (j + 1, i + 1), (j + 1, i))): parts.setdefault(("ground_tray", "ground"), []).append((np.stack([Pu[a] for a in t3], 1), np.stack([Nu[a] for a in t3], 1)))
if LITE: parts = {k: v for k, v in parts.items() if not k[0].startswith("ground")}
# ---- glb
mats = sorted({m for _, m in parts}); lin = lambda v: (v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4); binb = b""; acc = []; bv = []; meshes = []; nodes = []
def add(a, ct, ty, tgt, mm=False):
    global binb
    bv.append(dict(buffer=0, byteOffset=len(binb), byteLength=a.nbytes, target=tgt)); binb += a.tobytes(); binb += b"\0" * (-len(binb) % 4); d = dict(bufferView=len(bv) - 1, componentType=ct, count=len(a), type=ty)
    if mm: d["min"] = [float(v) for v in a.min(0)]; d["max"] = [float(v) for v in a.max(0)]
    acc.append(d); return len(acc) - 1
nt = 0
for (nm, m), L in parts.items():
    P = np.concatenate([p for p, _ in L]).reshape(-1, 3).astype("<f4"); N = np.concatenate([n for _, n in L]).reshape(-1, 3).astype("<f4"); key = np.round(np.c_[P * 2000, N * 500]).astype(np.int64); _, fi, inv = np.unique(key, axis=0, return_index=True, return_inverse=True); nt += len(P) // 3
    meshes.append(dict(name=nm, primitives=[dict(attributes=dict(POSITION=add(P[fi], 5126, "VEC3", 34962, True), NORMAL=add(N[fi], 5126, "VEC3", 34962)), indices=add(inv.reshape(-1).astype("<u4"), 5125, "SCALAR", 34963), material=mats.index(m))])); nodes.append(dict(name=nm, mesh=len(meshes) - 1))
J = dict(asset=dict(version="2.0", generator="ortho-earth apps/kawazu/scripts/build-bridge.py", copyright="Model measured from 静岡県 VIRTUAL SHIZUOKA 2019 (CC BY 4.0), processed", extras=dict(estimated="approach girders and pier shapes, footing depth, cross-frame spacing, hidden faces between girder and slab, bearings", anchor=[LON, LAT, 0], height="orthometric (JGD2011)")), scene=0, scenes=[dict(nodes=list(range(len(nodes))))], nodes=nodes, meshes=meshes,
         materials=[dict(name=m, doubleSided=False, pbrMetallicRoughness=dict(baseColorFactor=[*(round(lin(int(COL[m][i:i + 2], 16) / 255), 4) for i in (0, 2, 4)), 1], metallicFactor=0, roughnessFactor=.85)) for m in mats], accessors=acc, bufferViews=bv, buffers=[dict(byteLength=len(binb))])
j = json.dumps(J, ensure_ascii=False, separators=(",", ":")).encode(); j += b" " * (-len(j) % 4)
open(sys.argv[3], "wb").write(struct.pack("<4sII", b"glTF", 2, 28 + len(j) + len(binb)) + struct.pack("<I4s", len(j), b"JSON") + j + struct.pack("<I4s", len(binb), b"BIN\0") + binb)
print(f"{nt} triangles, {len(meshes)} parts, {28 + len(j) + len(binb)} bytes; grid convergence {math.degrees(math.atan2(-TOENU[1, 0], TOENU[0, 0])):.4f} deg, scale {np.linalg.det(TOENU) ** .5:.6f}")
base = min(float(p[..., 1].min()) for L in parts.values() for p, _ in L)   # 一番低い点の標高＝map.gadget.model（lift: false）の altitude
# road＝モデルが描く道の中心線（経緯度・南東の端 → 北西の端・2 m おき）＝地図の側が同じ所の道路の線を消すため（目録の roadCover）。両端は 10 m 短く＝線が橋の下へ 3 m ほど潜って、すき間が出ない
road = {} if not LITE else dict(road=[[round(LON + float(q[0]) / ME, 7), round(LAT + float(q[1]) / MN, 7)] for q in np.concatenate([a[::2, :2] for a in (EN["far"][0], EN["se"][0], B["C"], RINGAXIS[0], EN["nw"][0])])[5:-5] @ TOENU.T])
json.dump(dict(anchor=[LON, LAT], base=round(base, 3), **road, cut=json.load(open(HERE + "/bridge-outline.json"))), open(sys.argv[3].rsplit(".", 1)[0] + ".json", "w"))
