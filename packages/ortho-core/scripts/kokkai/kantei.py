# 首相官邸・公邸・衆議院第二別館・国会記者会館（点群も航空写真も白抜き）：足形（地理院）＋公表の階数・高さから組む（2026-12-24）
#   python3 kantei.py <今の束の建物の JSON> <out.glb>
# 実測ではない。公表＝官邸 35 m・地上 5 階・正面玄関は 3 階（高台の側）・2 階から屋上まで通る中庭／記者会館 地上 4 階／公邸 2 階建て（旧官邸としては地上 3 階）
#   ／第二別館は階数の公表が見つからず、「9 階」に部屋がある事だけ。推定＝階の高さ・塔屋・官邸の中庭の位置と大きさ・公邸の 3 階の範囲
import sys,json,math,numpy as np;import geom;from geom import *
from shapely.geometry import Polygon,LineString,Point;from shapely.ops import split
NOW,OUT=sys.argv[1:3];LON,LAT=139.7440,35.6730;ME,MN=scale(LAT);T="2002-1570"
FL=85/21   # offices.py と同じ 1 階分
now={b["i"]:b for b in json.load(open(NOW)) if b["layer"]=="buildings" and b["tile"]==T};nodes={};rows=[]
def poly(b):
    P=np.array(b["p"]);P=np.c_[(P[:,0]-LON)*ME,(P[:,1]-LAT)*MN];e=[0]+[t//2 for t in b["ends"]];R=[clean([tuple(q) for q in P[i:j-1]]) for i,j in zip(e[:-1],e[1:])];return Polygon(R[0],[r for r in R[1:] if len(r)>2]).buffer(0)
def rings(p):return [list(p.exterior.coords)[:-1]]+[list(r.coords)[:-1] for r in p.interiors]
def box(p,z0,z1,wall="wall",roof="roof",under=False):   # 足形 p を z0 から z1 まで立てて屋根を張る
    R=[ccw(clean(r),i==0) for i,r in enumerate(rings(p))]
    for i,r in enumerate(R):sweep(wall,r,[(0,z0),(0,z1)],i==0)
    cap(roof,R,z1)
    if under:cap(roof,R,z0,False)
def rect(p,fl,fw):   # 足形の中央に、長い向きに沿った長方形（足形に対する割合）
    m=np.array(p.minimum_rotated_rectangle.exterior.coords);d,f=m[1]-m[0],m[2]-m[1]
    if np.hypot(*d)<np.hypot(*f):d,f=f,d
    c=m[:4].mean(0);return Polygon([tuple(c+d*fl*a/2+f*fw*b/2) for a,b in((-1,-1),(1,-1),(1,1),(-1,1))])
def start(name,i):
    b=now[i];p=poly(b);geom.parts=nodes[name]={};return p,b["props"]["ground"],b["props"]["height"]
def end(name,p,h,H,note):rows.append((name,round(p.area),"m2",h,"→",round(H,1),note))
# 国会記者会館・第二別館：平らな屋根＋塔屋
for name,i,fl,pent in(("国会記者会館",239,4,3.),("衆議院第二別館",242,9,4.)):
    p,g,h=start(name,i);H=fl*FL;box(p,g-3,g+H);q=rect(p,.3,.3).intersection(p.buffer(-5));box(q,g+H-.1,g+H+pent);end(name,p,h,H,f"{fl} 階")
# 首相官邸：西（低い側）の地面から 35 m。高台より下＝足形いっぱい、上＝軒の下へ引いた壁、上に薄い大屋根、中央に中庭
p,g,h=start("首相官邸",263);low,high=12.5,21.;top=low+35;court=rect(p,.3,.2)   # 12.5＝西隣の建物の地面・21＝東の正面玄関の側の地面（どちらも今の束の値）
box(p.difference(court),low-3,high+1);box(p.buffer(-4,join_style=2).difference(court),high+.9,top-1.4);box(p.difference(court),top-1.5,top,under=True)
cap("roof",[ccw(rings(court)[0])],low+7);end("首相官邸",p,h,top-g,"低い側から 35 m")
# 首相公邸：全体 2 階、二つの中庭を囲む本体だけ 3 階
p,g,h=start("首相公邸",236);box(p,g-3,g+2*FL)
hull=[Polygon(r) for r in p.interiors];c=hull[0].union(hull[1]).minimum_rotated_rectangle.buffer(7,join_style=2);core=c.intersection(p.buffer(-3,join_style=2));core=max(getattr(core,"geoms",[core]),key=lambda t:t.area)
box(core,g+2*FL-.1,g+3*FL);end("首相公邸",p,h,3*FL,"2 階＋中央 3 階")
for r in rows:print(*r)
lo=write(OUT,nodes,dict(wall=(205,203,198),roof=(130,130,128)),LON,LAT,"国土地理院 基盤地図情報の足形・首相官邸ほかの公表の階数と高さから推定",dict(estimated="floor heights, penthouses, courtyard, and the floors of the House of Representatives Second Annex"))
json.dump(dict(anchor=[LON,LAT],base=lo),open(OUT.replace(".glb",".json"),"w"));json.dump([[T,"buildings",i] for i in(239,242,263,236)],open(OUT.replace(".glb",".replaced.json"),"w"))
