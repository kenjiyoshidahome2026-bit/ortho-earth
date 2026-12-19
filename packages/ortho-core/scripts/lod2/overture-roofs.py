#!/usr/bin/env python3
"""Overture の建物のうち、屋根の形（roof_shape）が四角錐・円錐・ドーム・玉ねぎの棟を、s3db-world.mjs が読む GeoJSONSeq に書く（2026-12-19・Kenji「ピラミッドが四角のまま」）。

建物の束（Overture の足形の層 buildings）は高さだけを持ち、roof_shape を捨てている＝ギザのピラミッドが高さ 139 m の箱になる。
そこで屋根の形の付いた棟だけを S3DB の部位（building:part=yes）として書き出し、名所の S3DB と同じ道でメッシュの束にして統合する：
  python3 overture-roofs.py --box=31.0,29.8,31.3,30.1 --out=roofs.geojsonl [--shapes=pyramidal,cone,dome,onion] [--min-height=5] [--release=2026-11-18.0]
  node packages/ortho-core/scripts/lod2/s3db-world.mjs --in=roofs.geojsonl --out=tri --split=1
  node packages/ortho-core/scripts/mesh3d-equaltiles.mjs --in=tri/tri-0.geojsonl --out=mesh --id=id   →  pack-healpix-pmtiles.mjs  →  merge-lod2-incremental.mjs --at=…
Overture の building は部位（building_part）を含まない＝名所の S3DB（OSM の building:part）とは別の棟。
棟は「外接矩形の中心が箱の中」で数える（overture-buildings.py と同じ）。
"""
import sys, os, json, time, collections
from urllib.parse import urlparse
import pyarrow.dataset as ds, pyarrow.compute as pc, pyarrow.fs as pafs
import shapely

def opt(k, d=None):
    for a in sys.argv[1:]:
        if a.startswith(f"--{k}="): return a[len(k) + 3:]
    return d

box = [float(v) for v in opt("box", "-180,-90,180,90").split(",")]
out = opt("out"); release = opt("release", "2026-11-18.0"); shapes = opt("shapes", "pyramidal,cone,dome,onion").split(",")
min_h = float(opt("min-height", "0"))   # これより低い棟は外す（m・高さの無い棟は 3 m とみなす＝s3db-world の既定）。紅海の浜の日傘（玉ねぎ形・2 m）など
if not out: print("--out= が要ります", file=sys.stderr); sys.exit(2)
kw = dict(anonymous=True, region="us-west-2")
proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
if proxy:
    u = urlparse(proxy); kw["proxy_options"] = {"scheme": u.scheme, "host": u.hostname, "port": u.port, **({"username": u.username, "password": u.password} if u.username else {})}
d = ds.dataset(f"overturemaps-us-west-2/release/{release}/theme=buildings/type=building/", filesystem=pafs.S3FileSystem(**kw), format="parquet")
w, s, e, n = box
flt = (pc.field("bbox", "xmax") >= w) & (pc.field("bbox", "xmin") <= e) & (pc.field("bbox", "ymax") >= s) & (pc.field("bbox", "ymin") <= n) & pc.field("roof_shape").isin(shapes)
cols = ["geometry", "height", "num_floors", "min_height", "min_floor", "roof_shape", "roof_height", "roof_direction", "roof_orientation", "bbox", "sources"]
t0 = time.time(); rows = 0; by = collections.Counter()
with (sys.stdout if out == "-" else open(out, "w")) as f:
    for b in d.scanner(columns=cols, filter=flt, batch_size=65536).to_batches():
        if not b.num_rows: continue
        gj = shapely.to_geojson(shapely.set_precision(shapely.from_wkb(b.column("geometry").to_numpy(zero_copy_only=False)), 1e-7))
        for i, r in enumerate(b.to_pylist()):
            bb = r["bbox"]; cx, cy = (bb["xmin"] + bb["xmax"]) / 2, (bb["ymin"] + bb["ymax"]) / 2
            if not (w <= cx < e and s <= cy < n) or gj[i] is None or ('"Polygon"' not in gj[i] and '"MultiPolygon"' not in gj[i]): continue
            h = r["height"] or ((r["num_floors"] or 0) * 3) or 3
            if h < min_h: continue
            p = {"building:part": "yes", "roof:shape": r["roof_shape"]}
            if r["height"]: p["height"] = round(r["height"], 2)
            elif r["num_floors"]: p["building:levels"] = r["num_floors"]
            if r["min_height"]: p["min_height"] = round(r["min_height"], 2)
            elif r["min_floor"]: p["building:min_level"] = r["min_floor"]
            if r["roof_height"]: p["roof:height"] = round(r["roof_height"], 2)
            if r["roof_direction"] is not None: p["roof:direction"] = round(r["roof_direction"], 1)
            if r["roof_orientation"]: p["roof:orientation"] = r["roof_orientation"]
            p["source"] = (r["sources"][0]["dataset"] if r["sources"] else "?") or "?"
            by[r["roof_shape"]] += 1; rows += 1
            f.write('{"type":"Feature","properties":' + json.dumps(p, ensure_ascii=False) + ',"geometry":' + gj[i] + "}\n")
print(json.dumps({"release": release, "box": box, "buildings": rows, "byShape": dict(by), "seconds": round(time.time() - t0)}, ensure_ascii=False), file=sys.stderr)
