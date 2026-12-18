#!/usr/bin/env python3
"""CityGML（ドイツ各州の LoD2・CityGML 1.0/2.0）→ GeoJSONSeq（1 行＝1 面・PolygonZ・経緯度 WGS84・z＝標高 m・属性 id）。2026-12-13
mesh3d-equaltiles.mjs --in=- --id=id に流す。同じ棟（BuildingPart は親の Building の id）の面は続けて出す。
面は bldg:boundedBy の下の gml:Polygon だけを採る（lod2Solid の surfaceMember は同じ面への xlink＝二重にしない）。
座標系は srsName から：ETRS89 / UTM 32 か 33（EPSG:25832・25833・urn:adv:crs:ETRS89_UTM32…）。UTM の逆算は Krüger の級数（mm より細かい）・ETRS89≒WGS84。
  python3 cgml2geojsonl.py tile.gml [tile2.gml …] > out.geojsonl    （'-' で標準入力）
"""
import sys, math, json, re
import xml.etree.ElementTree as ET

GML = "{http://www.opengis.net/gml}"
A, F = 6378137.0, 1 / 298.257222101   # GRS80
N_ = F / (2 - F); A_ = A / (1 + N_) * (1 + N_ ** 2 / 4 + N_ ** 4 / 64)
BETA = [N_ / 2 - 2 * N_ ** 2 / 3 + 37 * N_ ** 3 / 96, N_ ** 2 / 48 + N_ ** 3 / 15, 17 * N_ ** 3 / 480]
DELTA = [2 * N_ - 2 * N_ ** 2 / 3 - 2 * N_ ** 3, 7 * N_ ** 2 / 3 - 8 * N_ ** 3 / 5, 56 * N_ ** 3 / 15]

# ランベルト正角円錐（2 標準緯線・GRS80）：("lcc", φ1, φ2, φ0, λ0, 東の偽原点, 北の偽原点)（2026-12-14 ニューヨーク EPSG:32118）
E2 = F * (2 - F); E1 = math.sqrt(E2)
def _m(p): return math.cos(p) / math.sqrt(1 - E2 * math.sin(p) ** 2)
def _t(p): s = math.sin(p); return math.tan(math.pi / 4 - p / 2) / ((1 - E1 * s) / (1 + E1 * s)) ** (E1 / 2)
def lcc_inv(e, n, z):
	p1, p2, p0, l0 = (math.radians(v) for v in z[1:5]); fe, fn = z[5], z[6]
	m1, m2, t1, t2, t0 = _m(p1), _m(p2), _t(p1), _t(p2), _t(p0)
	nn = (math.log(m1) - math.log(m2)) / (math.log(t1) - math.log(t2)); ff = m1 / (nn * t1 ** nn)
	r0 = A * ff * t0 ** nn; dx = e - fe; dy = r0 - (n - fn)
	r = math.copysign(math.hypot(dx, dy), nn); t = (r / (A * ff)) ** (1 / nn); th = math.atan2(dx, dy) if nn > 0 else math.atan2(-dx, -dy)
	lat = math.pi / 2 - 2 * math.atan(t)
	for _ in range(8):
		s = math.sin(lat); lat = math.pi / 2 - 2 * math.atan(t * ((1 - E1 * s) / (1 + E1 * s)) ** (E1 / 2))
	return math.degrees(th / nn + l0), math.degrees(lat)

def utm_inv(e, n, zone):
	if isinstance(zone, tuple) and zone[0] == "lcc": return lcc_inv(e, n, zone)
	lon0, k0, fe, fn = zone if isinstance(zone, tuple) else (zone * 6 - 183, 0.9996, 500000, 0)
	xi = (n - fn) / (k0 * A_); eta = (e - fe) / (k0 * A_)
	xp, ep = xi, eta
	for j, b in enumerate(BETA, 1):
		xp -= b * math.sin(2 * j * xi) * math.cosh(2 * j * eta); ep -= b * math.cos(2 * j * xi) * math.sinh(2 * j * eta)
	chi = math.asin(math.sin(xp) / math.cosh(ep))
	lat = chi + sum(d * math.sin(2 * j * chi) for j, d in enumerate(DELTA, 1))
	lon = math.radians(lon0) + math.atan2(math.sinh(ep), math.cos(xp))
	return math.degrees(lon), math.degrees(lat)

# UTM 以外の横メルカトル（GRS80・東 北の順）：中央経線・縮尺・東の偽原点・北の偽原点（2026-12-14 ポーランドとヘルシンキ）
TM = {"32118": ("lcc", 41 + 2 / 60, 40 + 40 / 60, 40 + 10 / 60, -74, 300000, 0), "2180": (19, 0.9993, 500000, -5300000), "3067": (27, 0.9996, 500000, 0), "3879": (25, 1.0, 25500000, 0)}
def zone_of(srs):
	for k, v in TM.items():
		if re.search(rf"EPSG:?:*{k}\b|EPSG{k}\b|EPSG::{k}\b|crs:EPSG::{k}\b", srs or ""): return v
	m = re.search(r"UTM[_ ]?(3[23])|258(3[23])", srs or "")
	return int(m.group(1) or m.group(2)) if m else None

def rings(poly, dim, zone):
	out = []
	for tag in ("exterior", "interior"):
		for r in poly.findall(f"{GML}{tag}"):
			pl = r.find(f".//{GML}posList")
			if pl is not None and pl.text: v = [float(x) for x in pl.text.split()]
			else: v = [float(x) for p in r.iter(f"{GML}pos") for x in p.text.split()]
			d = int(pl.get("srsDimension", dim)) if pl is not None else dim
			if len(v) < 3 * d: continue
			ring = []
			for i in range(0, len(v) - d + 1, d):
				lo, la = utm_inv(v[i], v[i + 1], zone); ring.append([round(lo, 8), round(la, 8), round(v[i + 2], 3)])
			if len(ring) >= 3: out.append(ring)
	return out

def run(src, w):
	zone = None; n = 0; stack = []; cur = None
	for ev, el in ET.iterparse(src, events=("start", "end")):
		tag = el.tag.rsplit("}", 1)[-1]
		if ev == "start":
			if zone is None and el.get("srsName"): zone = zone_of(el.get("srsName"))
			if tag == "Building": stack.append(el.get(f"{GML}id") or f"b{len(stack)}"); cur = stack[0]
			continue
		if tag == "Polygon" and cur is not None:
			# boundedBy の下の面だけ（Solid の中の Polygon は xlink でない時だけ・NRW 等は xlink）
			pass
		if tag in ("WallSurface", "RoofSurface", "GroundSurface", "ClosureSurface", "OuterCeilingSurface", "OuterFloorSurface") and cur is not None:
			if zone is None: zone = 32
			for poly in el.iter(f"{GML}Polygon"):
				rs = rings(poly, 3, zone)
				if rs: w.write(json.dumps({"type": "Feature", "properties": {"id": cur}, "geometry": {"type": "Polygon", "coordinates": rs}}, separators=(",", ":")) + "\n"); n += 1
			el.clear()
		elif tag == "Building":
			stack.pop(); cur = stack[0] if stack else None
			if not stack: el.clear()
	return n

if __name__ == "__main__":
	tot = 0
	for a in sys.argv[1:] or ["-"]:
		tot += run(sys.stdin.buffer if a == "-" else a, sys.stdout)
	print(f"[cgml] {tot} 面", file=sys.stderr)
