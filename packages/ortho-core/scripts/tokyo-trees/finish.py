# 図郭ごとの木 → 建物の足形（OSM・縁 1 m）に掛かる木を外す → GeoJSONSeq（bake-osm-trees.mjs が読む natural=tree・height・diameter_crown・leaf_type）
import json, sys, numpy as np, shapely
from shapely import STRtree
ins=sys.argv[1].split(','); out=sys.argv[2]
P=[]
for fn in ins:
    for l in open(fn):
        r=json.loads(l); P.extend([t+[999.0]*(6-len(t)) for t in r.get('t',[])])   # 6 列目＝点の密度（無い物＝写真の木は 999）
P=np.array(P,dtype=float); print("trees",len(P),flush=True)
polys=[]
for f in ('/tmp/tt/bld-w.npz','/tmp/tt/bld-e.npz','/tmp/tt/gbld-w.npz','/tmp/tt/gbld-e.npz'):   # OSM の足形＋地図が描く建物（地理院＋差し替え・N12 の束から M5 で取り出した外形）
    z=np.load(f); x=z['x']/1e6; y=z['y']/1e6; e=z['ends']; s=np.r_[0,e[:-1]]
    rings=shapely.linearrings(np.stack([x,y],1),indices=np.repeat(np.arange(len(e)),e-s))
    polys.append(shapely.polygons(rings))
polys=np.concatenate(polys); polys=polys[shapely.is_valid(polys)|True]
tree=STRtree(polys); pts=shapely.points(P[:,0],P[:,1])
hit=np.zeros(len(P),bool); idx=tree.query(pts,predicate='intersects')[0]; hit[np.unique(idx)]=True
# 高い（28 m 超）のに建物の 3 m 以内＝壁の拾い物
tall=np.nonzero(P[:,2]>28)[0]; q=tree.query(pts[tall],predicate='dwithin',distance=3e-5)[0]; hit[tall[np.unique(q)]]=True
# 針葉樹の形は、とても細い木だけ（いちょう並木の刈り込みは広葉樹の形）
P[:,4]=(P[:,4]>0)&((P[:,3]/np.maximum(P[:,2],0.1))<0.3)   # 分けた樹冠（印 0）は広葉樹のまま
print("in buildings",int(hit.sum()),flush=True)
# 点の密度が低い（25 点/m² 未満）＝信号・街灯・標識・架線・柱（Kenji 2026-12-25「道路上も信号等の誤読」）
SPARSE=float(__import__("os").environ.get("SPARSE","25")); lo=(P[:,5]<SPARSE)&~hit; print("sparse",int(lo.sum()),flush=True); hit|=lo
# 地上の線路（OSM・地下と地下鉄は除く・高架の地下鉄は残す）の中心 3.5 m 以内＝架線・柱・高架の拾い物（Kenji 2026-12-25「架線を拾っていませんか」）
import pickle
if len(sys.argv)>3:
    RL=pickle.load(open(sys.argv[3],'rb')); rt=STRtree(RL)
    q=rt.query(shapely.points(np.c_[P[:,0]*90400,P[:,1]*111000]),predicate='dwithin',distance=3.5)[0]
    rh=np.zeros(len(P),bool); rh[np.unique(q)]=True; print("near rail",int((rh&~hit).sum()),flush=True); hit|=rh

with open(out,'w') as f:
    for lo,la,h,d,con,_ in P[~hit]:
        p={"natural":"tree","height":f"{h:.1f}","diameter_crown":f"{d:.1f}"}
        if con: p["leaf_type"]="needleleaved"
        f.write(json.dumps({"type":"Feature","geometry":{"type":"Point","coordinates":[lo,la]},"properties":p})+"\n")
print("kept",int((~hit).sum()))
