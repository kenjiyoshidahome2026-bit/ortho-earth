# 図郭ごとの木 → 建物の足形（OSM・縁 1 m）に掛かる木を外す → GeoJSONSeq（bake-osm-trees.mjs が読む natural=tree・height・diameter_crown・leaf_type）
import json, sys, numpy as np, shapely
from shapely import STRtree
ins=sys.argv[1].split(','); out=sys.argv[2]
P=[]
for fn in ins:
    for l in open(fn):
        r=json.loads(l); P.extend(r.get('t',[]))
P=np.array(P,dtype=float); print("trees",len(P),flush=True)
polys=[]
for f in ('/tmp/tt/bld-w.npz','/tmp/tt/bld-e.npz'):
    z=np.load(f); x=z['x']/1e6; y=z['y']/1e6; e=z['ends']; s=np.r_[0,e[:-1]]
    rings=shapely.linearrings(np.stack([x,y],1),indices=np.repeat(np.arange(len(e)),e-s))
    polys.append(shapely.polygons(rings))
polys=np.concatenate(polys); polys=polys[shapely.is_valid(polys)|True]
tree=STRtree(polys); pts=shapely.points(P[:,0],P[:,1])
hit=np.zeros(len(P),bool); idx=tree.query(pts,predicate='dwithin',distance=1.2e-5)[0]; hit[np.unique(idx)]=True
print("in buildings",int(hit.sum()),flush=True)
with open(out,'w') as f:
    for lo,la,h,d,con in P[~hit]:
        p={"natural":"tree","height":f"{h:.1f}","diameter_crown":f"{d:.1f}"}
        if con: p["leaf_type"]="needleleaved"
        f.write(json.dumps({"type":"Feature","geometry":{"type":"Point","coordinates":[lo,la]},"properties":p})+"\n")
print("kept",int((~hit).sum()))
