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
polys=np.concatenate(polys); bad=~shapely.is_valid(polys); polys[bad]=shapely.make_valid(polys[bad]); print("invalid footprints fixed",int(bad.sum()),flush=True)   # 自己交差の輪は intersects を取りこぼす
tree=STRtree(polys); pts=shapely.points(P[:,0],P[:,1])
hit=np.zeros(len(P),bool); idx=tree.query(pts,predicate='intersects')[0]; hit[np.unique(idx)]=True
# 高い（28 m 超）のに建物の 3 m 以内＝壁の拾い物
tall=np.nonzero(P[:,2]>28)[0]; q=tree.query(pts[tall],predicate='dwithin',distance=3e-5)[0]; hit[tall[np.unique(q)]]=True
# 針葉樹の形は、とても細い木だけ（いちょう並木の刈り込みは広葉樹の形）
P[:,4]=(P[:,4]>0)&((P[:,3]/np.maximum(P[:,2],0.1))<0.3)   # 分けた樹冠（印 0）は広葉樹のまま
print("in buildings",int(hit.sum()),flush=True)
# 点の密度が低い（25 点/m² 未満）＝信号・街灯・標識・架線・柱（Kenji 2026-12-25「道路上も信号等の誤読」）
SPARSE=float(__import__("os").environ.get("SPARSE","25")); lo=(P[:,5]<SPARSE)&~hit; print("sparse",int(lo.sum()),flush=True); hit|=lo
# 地上の線路（OSM・地下と地下鉄は除く・高架の地下鉄は残す）＝架線・柱・高架の拾い物（Kenji 2026-12-25「架線を拾っていませんか」）
# 第 3 引数＝線路の geojsonseq（rail-lines の元）。高架（bridge か layer≥1）は 8 m、地上は 3.5 m（Kenji 12/25「高架の部分の取り除きが甘い」・高架の脇 3.5〜8 m に背の高い誤読が集まっていた）
# 第 4 引数（任意）＝高架の道の geojsonseq（highway・bridge か layer≥1）。幹線 6 m・ほか 4 m・歩道橋や階段 2 m
# 環境変数 BRIDGES（任意）＝地図が描く高架の外形（bridges3d・npz）の内側も外す
def lay(p):
    try: return int(str(p.get('layer','0')).split(';')[0])
    except Exception: return 0
def buf_rail(p): return 8.0 if (lay(p)>=1 or p.get('bridge') not in (None,'no')) else 3.5
BIG={'motorway','trunk','primary','secondary','motorway_link','trunk_link','primary_link','secondary_link'}
FOOT={'footway','steps','path','pedestrian','cycleway','corridor','bridleway','platform'}
def buf_road(p):
    h=p.get('highway'); return 6.0 if h in BIG else 2.0 if h in FOOT else 4.0
def near_lines(fn,bf,name):
    G=[];B=[]
    for l in open(fn):
        f=json.loads(l); g=f['geometry']
        cs=[g['coordinates']] if g['type']=='LineString' else g['coordinates'] if g['type']=='MultiLineString' else []
        for c in cs:
            if len(c)<2: continue
            G.append(shapely.linestrings(np.array(c)[:,:2]*[90400,111000])); B.append(bf(f['properties']))
    G=np.array(G); B=np.array(B); rt=STRtree(G); pts=shapely.points(np.c_[P[:,0]*90400,P[:,1]*111000])
    pi,li=rt.query(pts,predicate='dwithin',distance=float(B.max()))
    ok=shapely.distance(pts[pi],G[li])<B[li]
    rh=np.zeros(len(P),bool); rh[np.unique(pi[ok])]=True; print(name,int((rh&~hit).sum()),flush=True); return rh
if len(sys.argv)>3: hit|=near_lines(sys.argv[3],buf_rail,"near rail")
if len(sys.argv)>4: hit|=near_lines(sys.argv[4],buf_road,"on elevated road")
import os
if os.environ.get('BRIDGES'):
    z=np.load(os.environ['BRIDGES']); x=z['x']/1e6; y=z['y']/1e6; e=z['ends']; s0=np.r_[0,e[:-1]]
    bp=shapely.polygons(shapely.linearrings(np.stack([x,y],1),indices=np.repeat(np.arange(len(e)),e-s0)))
    bp=shapely.make_valid(bp); bt=STRtree(bp)
    bh=np.zeros(len(P),bool); bh[np.unique(bt.query(shapely.points(P[:,0],P[:,1]),predicate='intersects')[0])]=True
    print("on viaduct",int((bh&~hit).sum()),flush=True); hit|=bh

# 道・線路の近くの小さめの針葉樹＝信号・標識・街灯・架線の柱を細い木と読んだ物（Kenji 12/25「道の付近にある小さめの針葉樹は基本要らない」「線路もね」）
# 環境変数 ROADS＝道の geojsonseq（highway の全 way・地下除く）。歩道・小道は公園の中にもあるので数えない。SMALLCON_H 未満・SMALLCON_R 以内
if os.environ.get('ROADS'):
    sh=float(os.environ.get('SMALLCON_H','15')); sr=float(os.environ.get('SMALLCON_R','10'))
    cand=(P[:,4]>0)&(P[:,2]<sh)&~hit
    sub=np.nonzero(cand)[0]; G=[]
    for fn in [os.environ['ROADS']]+sys.argv[3:4]:
        for l in open(fn):
            f=json.loads(l); hw=f['properties'].get('highway')
            if hw in FOOT: continue
            g=f['geometry']; cs=[g['coordinates']] if g['type']=='LineString' else g['coordinates'] if g['type']=='MultiLineString' else []
            for c in cs:
                if len(c)>=2: G.append(shapely.linestrings(np.array(c)[:,:2]*[90400,111000]))
    G=np.array(G); rt=STRtree(G)
    q=rt.query(shapely.points(np.c_[P[sub,0]*90400,P[sub,1]*111000]),predicate='dwithin',distance=sr)[0]
    sc=np.zeros(len(P),bool); sc[sub[np.unique(q)]]=True; print("small conifer near road/rail",int(sc.sum()),"of",len(sub),flush=True); hit|=sc
# 鉄道の敷地（landuse=railway）の中＝高架の上や脇の拾い物（Kenji 12/25「高架の部分の取り除きが甘い？」）
if os.environ.get('RAILAREA'):
    A=[]
    for l in open(os.environ['RAILAREA']): A.append(shapely.from_geojson(json.dumps(json.loads(l)['geometry'])))
    A=shapely.make_valid(np.array(A)); at=STRtree(A)
    ah=np.zeros(len(P),bool); ah[np.unique(at.query(shapely.points(P[:,0],P[:,1]),predicate='intersects')[0])]=True
    print("in rail area",int((ah&~hit).sum()),flush=True); hit|=ah

with open(out,'w') as f:
    for lo,la,h,d,con,_ in P[~hit]:
        p={"natural":"tree","height":f"{h:.1f}","diameter_crown":f"{d:.1f}"}
        if con: p["leaf_type"]="needleleaved"
        f.write(json.dumps({"type":"Feature","geometry":{"type":"Point","coordinates":[lo,la]},"properties":p})+"\n")
print("kept",int((~hit).sum()))
