#!/usr/bin/env python3
"""都市・国の LoD2（CityJSONSeq の tar・CityGML・屋根と壁の区別の無い GML）→ GeoJSONSeq（1 行＝1 棟・MultiPolygonZ・経緯度 WGS84・z＝標高 m）。2027-01-01
mesh3d-equaltiles.mjs --in=- --id=id --ground=ground に流す。座標の変換は pyproj（PROJ）。cgml2geojsonl.py が持たない座標系のためのもの。
  python3 city2geojsonl.py --format=cityjson|citygml|generic --epsg=3794 [--swap] [--dz=0] [--shard=i/N] 入力 … > out.geojsonl
    cityjson … *.city.jsonl.gz を束ねた tar。一番細かい LoD 2.x の Solid・MultiSurface だけ。地面は属性 rf_h_ground
    citygml  … Building の下の boundedBy の面（lod2・lod3 とも）。BuildingPart は親の棟にまとめる。.zip は中の .gml を読む
               boundedBy の無い棟（箱型の lod1Solid だけなど）は出さず、数だけ知らせる
    generic  … GenericCityObject 1 つ＝1 棟（リガ）
  --swap＝座標が北・東の順／--dz＝高さに足す m（高さの基準の差）／--shard＝入力を N に分けた i 番目（大きいファイルから順に配る）
"""
import sys, os, io, json, gzip, tarfile, zipfile, collections
import xml.etree.ElementTree as ET
import numpy as np
from pyproj.transformer import TransformerGroup

def transformer(epsg):
	g = TransformerGroup(epsg, 4326, always_xy=True)
	if not g.transformers: sys.exit(f"EPSG:{epsg} の変換がありません")
	return min(g.transformers, key=lambda t: t.accuracy if t.accuracy is not None and t.accuracy >= 0 else 99)

class Out:
	"""棟を溜めて、座標をまとめて変換して書く"""
	def __init__(s, w, tr, swap, dz): s.w, s.tr, s.swap, s.dz, s.b, s.n, s.c = w, tr, swap, dz, [], 0, collections.Counter(); s.seen = set()
	def add(s, id_, polys, ground=None):
		polys = [[r for r in p if len(r) >= 3] for p in polys if p and len(p[0]) >= 3]
		if not polys: s.c["形なし"] += 1; return
		if id_ in s.seen: s.c["同じ id（2 度目から出さない）"] += 1; return   # 区画ごとに取ると、境の棟が両方に入る
		s.seen.add(id_)
		s.b.append((id_, polys, ground)); s.n += sum(len(r) for p in polys for r in p); s.c["棟"] += 1; s.c["面"] += len(polys)
		if s.n > 300000: s.flush()
	def flush(s):
		if not s.b: return
		a = np.array([v for _, ps, _ in s.b for p in ps for r in p for v in r], dtype=float)
		x, y = (a[:, 1], a[:, 0]) if s.swap else (a[:, 0], a[:, 1])
		lo, la = s.tr.transform(x, y)
		if not (np.isfinite(lo).all() and np.isfinite(la).all()): sys.exit("変換できない座標があります")
		P = list(zip(np.round(lo, 8).tolist(), np.round(la, 8).tolist(), np.round(a[:, 2] + s.dz, 3).tolist())); i = 0
		for id_, ps, g in s.b:
			co = []
			for p in ps:
				q = []
				for r in p: q.append(P[i:i + len(r)]); i += len(r)
				co.append(q)
			pr = {"id": id_}
			if g is not None: pr["ground"] = round(g + s.dz, 3)
			s.w.write(json.dumps({"type": "Feature", "properties": pr, "geometry": {"type": "MultiPolygon", "coordinates": co}}, separators=(",", ":")) + "\n")
		s.b, s.n = [], 0

def cityjson_member(raw, out):
	L = raw.splitlines(); h = json.loads(L[0]); sc, tr = h["transform"]["scale"], h["transform"]["translate"]
	for l in L[1:]:
		f = json.loads(l); V = [[v[k] * sc[k] + tr[k] for k in range(3)] for v in f["vertices"]]; polys, ground = [], None
		for o in f["CityObjects"].values():
			g = o.get("attributes", {}).get("rf_h_ground")
			if g is not None: ground = g
			gs = [q for q in o.get("geometry", []) if str(q.get("lod", "")).startswith("2")]
			if not gs: continue
			q = max(gs, key=lambda q: str(q["lod"]))
			sh = [s for solid in q["boundaries"] for s in solid] if q["type"] == "MultiSolid" else q["boundaries"] if q["type"] == "Solid" else [q["boundaries"]]
			polys += [[[V[i] for i in r] for r in s] for shell in sh for s in shell]
		out.add(f["id"], polys, ground)

SURF = {"WallSurface", "RoofSurface", "GroundSurface", "ClosureSurface", "OuterCeilingSurface", "OuterFloorSurface"}
loc = lambda t: t.rsplit("}", 1)[-1]
def polys_of(el):
	res = []
	for poly in el.iter():
		if loc(poly.tag) != "Polygon": continue
		p = []
		for side in poly:
			if loc(side.tag) not in ("exterior", "interior"): continue
			v = []
			for c in side.iter():
				if loc(c.tag) in ("posList", "pos") and c.text: v += map(float, c.text.split())
			p.append([v[i:i + 3] for i in range(0, len(v) - 2, 3)])
		if p: res.append(p)
	return res

def gml(src, out, generic):
	depth, cur, polys = 0, None, []; unit = "GenericCityObject" if generic else "Building"; n = 0; base = os.path.basename(getattr(src, "name", "x"))
	path = []; inst = 0
	for ev, el in ET.iterparse(src, events=("start", "end")):
		t = loc(el.tag)
		if ev == "start":
			path.append(el)
			if t == unit:
				if depth == 0: n += 1; cur = next((v for k, v in el.attrib.items() if loc(k) == "id"), None) or f"{base}#{n}"; polys = []
				depth += 1
			continue
		path.pop()
		if t == unit:
			depth -= 1
			if generic: polys = polys_of(el)
			if depth == 0:
				if polys: out.add(cur, polys)
				else: out.c["LoD2 の面が無い棟"] += 1
				el.clear()
				if path: path[-1].remove(el) if el in list(path[-1]) else None
		elif not generic and depth and t in SURF: polys += polys_of(el); el.clear()
		elif t in ("cityObjectMember", "featureMember", "member") and depth == 0:
			el.clear()
			if path: path[-1].clear()

def main():
	o = {"swap": False, "dz": "0", "shard": "0/1"}; files = []
	for a in sys.argv[1:]:
		if a == "--swap": o["swap"] = True
		elif a.startswith("--"): k, v = a[2:].split("=", 1); o[k] = v
		else: files.append(a)
	i, N = map(int, o["shard"].split("/")); tr = transformer(int(o["epsg"])); out = Out(sys.stdout, tr, o["swap"], float(o["dz"]))
	print(f"[city] {tr.description}（±{tr.accuracy} m）", file=sys.stderr)
	if o["format"] == "cityjson":
		for f in files:
			with tarfile.open(f) as t:
				ms = sorted((m for m in t if m.name.endswith("jsonl.gz")), key=lambda m: -m.size)
				if o.get("only"): ms = [m for m in ms if any(s in m.name for s in o["only"].split(","))]
				for m in ms[i::N]: cityjson_member(gzip.decompress(t.extractfile(m).read()).decode(), out)
	else:
		for f in sorted(files, key=lambda f: -os.path.getsize(f))[i::N]:
			if zipfile.is_zipfile(f):
				with zipfile.ZipFile(f) as z:
					for n in z.namelist():
						if n.lower().endswith(".gml"): gml(z.open(n), out, o["format"] == "generic")
			else:
				with open(f, "rb") as s: gml(s, out, o["format"] == "generic")
	out.flush(); print("[city] " + "・".join(f"{k} {v}" for k, v in out.c.items()), file=sys.stderr)
main()
