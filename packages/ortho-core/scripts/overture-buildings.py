#!/usr/bin/env python3
"""Overture の建物を経緯度の箱で取り、焼き手（bake-healpix-osm.mjs --polys=）が読む GeoJSONSeq に書く（2026-12-06・中国の建物を Overture で埋める試し）。

Overture の建物は OSM の棟を含み、機械抽出（Microsoft・Google・Zenodo など）を重ならないように足した物＝OSM と混ぜ直さない。
属性は焼き手の建物の分類（building＝yes）と高さ（height・building:levels＝num_floors・min_height）だけ。出どころ（sources[0].dataset）は数えて標準エラーへ出す（タイルには入れない）。
許諾は行ごと（sources.license）：OSM・Microsoft＝ODbL-1.0、Zenodo＝CC-BY-4.0 など。

  pip install pyarrow shapely
  python3 packages/ortho-core/scripts/overture-buildings.py --box=110.35,31.38,116.65,36.37 --out=bake-out/overture/henan.geojsonl [--release=2026-11-18.0] [--source=OpenStreetMap]
  … --within=cn-land.geojson   # 国の範囲（GeoJSON の Feature か geometry）：棟の外接矩形の中心がこの中の物だけ（箱は範囲を細切れにする用）
  箱の縁と範囲の縁は「外接矩形の中心」で決める＝隣の箱と二重にならない（焼き手が入れ先を決める重心とは別・入れ先は焼き手）

Overture → MLT の通し（2026-12-07・全球 25.4 億棟を焼いた手順）：
  1. 東経 2° の帯ごとにこの台本で取る（12 本並べる・帯は zstd などで縮めて置く）
  2. mkfifo all.fifo; (zstdcat 帯*.geojsonl.zst > all.fifo) &
     node packages/ortho-core/scripts/bake-healpix-osm.mjs --mixed=all.fifo --only=buildings --whole=buildings --min-order=12 --out=tiles
     （FIFO は同期読み・進みが 10 分止まれば知らせる・100 万枚を超える一覧は tiles/tiles.txt）
  3. node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=tiles --out=pm-mlt --mlt --verify=2000
     （面ごとに MVT の束→ Rust の mlt convert --profile web --verify → MLT の束・tile type 6）
  小さい範囲は帯に分けず 1 本の管で：python3 … --box=… --out=- [--report=数.json] | node …/bake-healpix-osm.mjs --mixed=- --only=buildings --whole=buildings --min-order=12 --out=tiles
  --out=<名前>.zst は zstd で縮めて書く（1. の帯）。--within の時は、読む箱を範囲と箱の重なりまで縮める。
  4. pm-mlt/index.json の source・attribution を Overture に書き換える（焼き手の既定は OSM と書く）
"""
import sys, os, json, time, collections
from urllib.parse import urlparse
import pyarrow.dataset as ds, pyarrow.compute as pc, pyarrow.fs as pafs
import shapely
import numpy as np

def opt(k, d=None):
    for a in sys.argv[1:]:
        if a.startswith(f"--{k}="): return a[len(k) + 3:]
    return d

box = [float(v) for v in opt("box").split(",")]
out = opt("out"); release = opt("release", "2026-11-18.0"); only_src = opt("source")   # --source=OpenStreetMap：その出どころの棟だけ（比べる用）
within = None
if opt("within"):
    j = json.load(open(opt("within"))); within = shapely.from_geojson(json.dumps(j.get("geometry", j))); shapely.prepare(within)
kw = dict(anonymous=True, region="us-west-2")
proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
if proxy:
    u = urlparse(proxy); kw["proxy_options"] = {"scheme": u.scheme, "host": u.hostname, "port": u.port, **({"username": u.username, "password": u.password} if u.username else {})}
fs = pafs.S3FileSystem(**kw)
d = ds.dataset(f"overturemaps-us-west-2/release/{release}/theme=buildings/type=building/", filesystem=fs, format="parquet")
w, s, e, n = box
qw, qs, qe, qn = box   # 読む箱：範囲（--within）と箱の重なりの外接矩形まで縮める（中国の西の帯で北インドを丸ごと読まない・結果は同じ＝中心は範囲の中だけ）
if within is not None:
    c = shapely.intersection(within, shapely.box(w, s, e, n))
    if shapely.is_empty(c): qw, qs, qe, qn = w, s, w, s
    else: qw, qs, qe, qn = shapely.bounds(c)
    print(f"  読む箱 {qw:.3f},{qs:.3f},{qe:.3f},{qn:.3f}", file=sys.stderr, flush=True)
flt = (pc.field("bbox", "xmax") >= qw) & (pc.field("bbox", "xmin") <= qe) & (pc.field("bbox", "ymax") >= qs) & (pc.field("bbox", "ymin") <= qn)
cols = {"geometry": pc.field("geometry"), "height": pc.field("height"), "num_floors": pc.field("num_floors"), "min_height": pc.field("min_height"), "sources": pc.field("sources"),
        "cx": (pc.field("bbox", "xmin") + pc.field("bbox", "xmax")) / 2, "cy": (pc.field("bbox", "ymin") + pc.field("bbox", "ymax")) / 2}
t0 = time.time(); rows = 0; src = collections.Counter(); hsrc = collections.Counter(); nh = 0
if out != "-": os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
zproc = None
if out.endswith(".zst"):   # 全球：帯を zstd で書く（geojsonl のままだと全球で約 570 GB）。圧縮は別プロセス＝この口の速さは落ちない
    import subprocess
    zproc = subprocess.Popen(["zstd", "-1", "-q", "-f", "-o", out], stdin=subprocess.PIPE, text=True)
with (zproc.stdin if zproc else sys.stdout if out == "-" else open(out, "w")) as f:
    for b in d.scanner(columns=cols, filter=flt, batch_size=65536).to_batches():
        if not b.num_rows: continue
        cx = b.column("cx").to_numpy(zero_copy_only=False); cy = b.column("cy").to_numpy(zero_copy_only=False)
        inside = shapely.contains_xy(within, cx, cy) if within is not None else np.ones(b.num_rows, bool)
        geoms = shapely.from_wkb(b.column("geometry").to_numpy(zero_copy_only=False))
        gj = shapely.to_geojson(shapely.set_precision(geoms, 1e-7))
        hs = b.column("height").to_pylist(); fl = b.column("num_floors").to_pylist(); mh = b.column("min_height").to_pylist(); ss = b.column("sources").to_pylist()
        buf = []
        for i in range(b.num_rows):
            if not (w <= cx[i] < e and s <= cy[i] < n and inside[i]): continue   # 箱の縁の棟は中心が入る側だけ（隣の箱と二重にしない）
            if gj[i] is None or '"Polygon"' not in gj[i] and '"MultiPolygon"' not in gj[i]: continue
            p = {"building": "yes"}
            if hs[i]: p["height"] = round(hs[i], 1)
            elif fl[i]: p["building:levels"] = fl[i]
            if mh[i]: p["min_height"] = round(mh[i], 1)
            ds0 = (ss[i][0]["dataset"] if ss[i] else "?") or "?"
            if only_src and ds0 != only_src: continue
            src[ds0] += 1
            if hs[i] or fl[i]: nh += 1; hsrc[ds0] += 1
            buf.append('{"type":"Feature","properties":' + json.dumps(p) + ',"geometry":' + gj[i] + "}\n"); rows += 1
        f.write("".join(buf))
        if b.num_rows: print(f"  {rows:,} 棟 {time.time() - t0:.0f} 秒", file=sys.stderr, flush=True)
rep = {"release": release, "box": box, "within": opt("within"), "buildings": rows, "withHeight": nh, "bySource": dict(src.most_common()), "withHeightBySource": dict(hsrc.most_common()), "seconds": round(time.time() - t0)}
if zproc and zproc.wait() != 0: print("zstd 失敗", file=sys.stderr); sys.exit(1)
print(json.dumps(rep, ensure_ascii=False), file=sys.stderr if out == "-" else sys.stdout)
rp = opt("report", None if out == "-" else out + ".json")   # 数えた結果（棟数・出どころ別）の置き場。--out=- の時は --report= を付けた時だけ書く
if rp: open(rp, "w").write(json.dumps(rep, ensure_ascii=False, indent=1))
