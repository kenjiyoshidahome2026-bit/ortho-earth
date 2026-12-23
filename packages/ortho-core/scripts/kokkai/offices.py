# 点群が白抜きの庁舎：今の束の足形（地理院）はそのまま、高さを公表の階数・高さに直し、階の帯・手すり壁・塔屋を足す（2026-12-23）
#   python3 offices.py <今の束の建物の JSON> <out.glb>
# 実測ではない。高さ＝公表値があればその値、無ければ公表の階数 × 1 階分（FL）。階の帯（窓の列の引っ込み）・手すり壁・塔屋は推定
import sys,json,math,numpy as np;import geom;from geom import *
from shapely.geometry import Polygon,LineString,Point;from shapely.ops import split
from shapely.affinity import rotate
NOW,OUT=sys.argv[1:3];LON,LAT=139.7500,35.6740;ME,MN=scale(LAT)
FL=85/21   # 6 号館 A 棟＝「高層建物の軒高を 85 m に抑えた」・21 階（国土交通省 官庁営繕の頁）
T0,T1="2002-1570","2002-1569"
# (升, 番号): 名前, 地上階数, 軒の高さ m（None＝階数×FL）, 塔屋
B={(T0,240):("参議院議員会館",12,73.05,2.),(T0,275):("衆議院第二議員会館",12,72.15,2.),(T0,282):("衆議院第一議員会館",12,70.76,2.),   # 公表の最高 75.05・74.152・72.758 m（敷地の低い側の地面から）。軒は第一議員会館の公表の差 2 m
 (T0,273):("外務省",8,None,3.5),(T0,274):("中央合同庁舎第3号館",11,None,4),(T0,278):("中央合同庁舎第2号館",21,None,5),(T0,266):("財務省",5,None,0),(T0,277):("中央合同庁舎第4号館",12,None,4),
 (T0,280):("中央合同庁舎第8号館",15,60.,0),(T0,281):("内閣府",6,None,3),   # 8 号館＝国会議事堂の中央塔（65.45 m）より低い、とだけ公表
 (T0,268):("最高裁判所 南",5,None,0),(T0,269):("最高裁判所",5,None,0),
 (T1,169):("中央合同庁舎第1号館",8,None,3.5),(T1,170):("経済産業省 別館",11,None,4),(T1,171):("経済産業省 本館",18,None,4),(T1,172):("中央合同庁舎第6号館 B・C棟",20,None,4),(T1,173):("中央合同庁舎第6号館 A棟",21,85.,5)}
now={(b["tile"],b["i"]):b for b in json.load(open(NOW)) if b["layer"]=="buildings"};nodes={};done=[];rows=[]
def poly(b):
    P=np.array(b["p"]);P=np.c_[(P[:,0]-LON)*ME,(P[:,1]-LAT)*MN];e=[0]+[t//2 for t in b["ends"]];R=[clean([tuple(q) for q in P[i:j-1]]) for i,j in zip(e[:-1],e[1:])];return Polygon(R[0],[r for r in R[1:] if len(r)>2]).buffer(0)
def rings(p):return [list(p.exterior.coords)[:-1]]+[list(r.coords)[:-1] for r in p.interiors]
def office(p,g,floors,H,pent):
    R=rings(p);fh=H/floors;pr=[(0,g-3)]   # 階ごとに：腰壁 → 0.35 m 引っ込んだ窓の列
    for k in range(floors):z=g+k*fh;pr+=[(0,z+fh*.38),(.35,z+fh*.38),(.35,z+fh*.88),(0,z+fh*.88)]
    pr+=[(0,g+H+1.1),(.4,g+H+1.1),(.4,g+H)]
    for i,r in enumerate(R):sweep("wall",r,pr,i==0)
    cap("roof",[offset(ccw(r,i==0),.4).tolist() for i,r in enumerate(R)],g+H)
    if pent:   # 塔屋：屋上の長い向きに沿った箱
        q=max((t for t in [p.buffer(-5)] for t in getattr(t,"geoms",[t])),key=lambda t:t.area);c=q.representative_point() if not q.contains(q.centroid) else q.centroid;m=np.array(q.minimum_rotated_rectangle.exterior.coords);d=m[1]-m[0];f=m[2]-m[1]
        if np.hypot(*d)<np.hypot(*f):d,f=f,d
        a=math.atan2(d[1],d[0]);L,W=np.hypot(*d)*.22,np.hypot(*f)*.22;bx=Polygon([(c.x+x*math.cos(a)-y*math.sin(a),c.y+x*math.sin(a)+y*math.cos(a)) for x,y in((-L,-W),(L,-W),(L,W),(-L,W))]).intersection(q)
        if bx.geom_type=="Polygon" and bx.area>30:sweep("wall",rings(bx)[0],[(0,g+H-.1),(0,g+H+pent)]);cap("roof",[ccw(rings(bx)[0])],g+H+pent)
for k,(name,floors,H,pent) in B.items():
    b=now[k];p=poly(b);g=b["props"]["ground"];H=H or round(floors*FL,1);geom.parts=globals()["parts"]={}
    if k==(T0,282):   # 足形 1 つ＝高層棟（公表の基準階 4,087 m²）と低層棟：入り隅を通る線で分ける
        R=np.array(rings(p)[0]);d_=np.roll(R,-1,0)-R;L=np.hypot(*d_.T);i=int(L.argmax());a,t=R[i],d_[i]/L[i];n=np.array([-t[1],t[0]]);e=a if max((R-a)@t)-0<L[i]+1 and 0 else None
        best=None
        for v in R:   # 高層棟の面積が公表値に一番近くなる切り方
            for G_ in split(p,LineString([v-n*300,v+n*300])).geoms:
                er=abs(G_.area-4087.4)
                if best is None or er<best[0]:best=(er,G_)
        hi=best[1];lo=p.difference(hi.buffer(.01));print("第一議員会館 高層棟",round(hi.area),"低層棟",round(lo.area))
        for q in getattr(lo,"geoms",[lo]):
            if q.area>50:office(Polygon(clean(rings(q)[0])),g,3,12.,0)
        p=Polygon(clean(rings(hi)[0]))
    office(p,g,floors,H,pent);nodes[name]=geom.parts;done.append([*k[:1],"buildings",k[1]]);rows.append((name,b["props"]["height"],round(H,1),floors,round(p.area)))
# 赤れんが棟（法務省・3 階）：煉瓦の壁と寄棟の屋根（高さは推定）
b=now[(T1,176)];p=poly(b);g=b["props"]["ground"];geom.parts=globals()["parts"]={};H=14.
r=ccw(clean(rings(p)[0]));sweep("brick",r,[(0,g-2),(0,g+.8),(-.15,g+.9),(-.15,g+1.1),(.0,g+1.2),(0,g+4.6),(-.15,g+4.7),(-.15,g+5.),(0,g+5.1),(0,g+9.2),(-.15,g+9.3),(-.15,g+9.6),(0,g+9.7),(0,g+H-.8),(-.5,g+H-.3),(-.5,g+H)]);q=Polygon(r).buffer(.5,join_style=2)
W_=0
while not q.buffer(-(W_+.5),join_style=2).is_empty:W_+=.5
S=.8;xs=[tuple(t) for t in rings(q)[0]];z=0;prev=q   # 屋根＝外形を内へ寄せながら上げる（傾き約 40 度）
from shapely import constrained_delaunay_triangles as cdt
lv=[0,1.5,3.,4.5,6.,7.5];lv=[t for t in lv if not q.buffer(-t,join_style=2).is_empty]+[None]
for t0,t1 in zip(lv[:-1],lv[1:]):
    A=q.buffer(-t0,join_style=2);C=q.buffer(-t1,join_style=2) if t1 is not None else None;ring=A.difference(C) if C is not None else A
    on=lambda x,y:C is not None and C.boundary.distance(Point(x,y))<1e-6
    for T in cdt(ring).geoms:tri("slate",[[(x,y,g+H+S*(t1 if on(x,y) else t0)) for x,y in ccw(list(T.exterior.coords)[:-1])]])
nodes["法務省旧本館 赤れんが棟"]=geom.parts;done.append([T1,"buildings",176]);rows.append(("赤れんが棟",b["props"]["height"],H,3,round(p.area)))
for r in rows:print(*r)
lo=write(OUT,nodes,dict(wall=(205,203,198),roof=(130,130,128),brick=(150,80,62),slate=(70,74,80)),LON,LAT,"国土地理院 基盤地図情報の足形・国土交通省 官庁営繕ほかの公表の階数と高さから推定",dict(estimated="floor bands, parapets, penthouses and every height without a published value"))
json.dump(dict(anchor=[LON,LAT],base=lo),open(OUT.replace(".glb",".json"),"w"));json.dump(done,open(OUT.replace(".glb",".replaced.json"),"w"))
