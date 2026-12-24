# OSM 建物の GeoJSONSeq → 外周の輪だけを 1e-6 度の整数で詰めた npz（numpy だけ・木を取り出す時の建物の印に使う）
# python3 bld-pack.py <in.geojsonseq> <out.npz>
import json, sys, numpy as np
xs=[]; ys=[]; ends=[]; n=0
for l in open(sys.argv[1]):
    l=l.strip().lstrip('\x1e')
    if not l: continue
    g=json.loads(l).get('geometry') or {}
    polys=[g['coordinates']] if g.get('type')=='Polygon' else g['coordinates'] if g.get('type')=='MultiPolygon' else []
    for P in polys:
        r=P[0]
        if len(r)<4: continue
        for p in r: xs.append(round(p[0]*1e6)); ys.append(round(p[1]*1e6))
        n+=len(r); ends.append(n)
np.savez_compressed(sys.argv[2],x=np.array(xs,np.int32),y=np.array(ys,np.int32),ends=np.array(ends,np.int64))
print(len(ends),"rings",n,"pts")
