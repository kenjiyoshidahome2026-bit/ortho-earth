# 衆議院議長公邸・参議院議長公邸（点群も航空写真も白抜き）：足形（地理院）＋公表の 2 階建て・銅板葺の切妻屋根から組む（2026-12-25）
#   python3 gicho.py <今の束の建物の JSON> <out.glb>
# 実測ではない。公表＝衆議院：地上 2 階・切妻屋根、参議院：切妻屋根（階数は見つからず、衆議院と同じ 2 階とした）
#   推定＝階の高さ 3.5 m・屋根の勾配 0.35・どの翼にどの向きの棟が乗るか（足形の形から。平らな所はつなぎの部分）
import sys,json,math,numpy as np;import geom;from geom import *
from pyproj import Transformer
from shapely.geometry import Polygon
NOW,OUT=sys.argv[1:3];LON,LAT=139.7390,35.6777;ME,MN=scale(LAT);T="2002-1570";EAVE,PITCH=7.,.35
inv=Transformer.from_crs(6677,6668,always_xy=True).transform
now={b["i"]:b for b in json.load(open(NOW)) if b["layer"]=="buildings" and b["tile"]==T};nodes={}
enu=lambda lo,la:((lo-LON)*ME,(la-LAT)*MN)
def rings(b):
    P=np.array(b["p"]);e=[0]+[t//2 for t in b["ends"]];return [clean([enu(*q) for q in P[i:j-1]]) for i,j in zip(e[:-1],e[1:])]
def gable(z,F,a,u0,u1,v0,v1):   # 長方形（足形の向き a 度・平面直角 IX 系の点 F から）に、長い向きの棟
    c,s=math.cos(math.radians(a)),math.sin(math.radians(a));P=lambda u,v:enu(*inv(F[0]+u*c-v*s,F[1]+u*s+v*c))
    if u1-u0>=v1-v0:w=(v1-v0)/2;A,B,C,D,R0,R1=P(u0,v0),P(u1,v0),P(u1,v1),P(u0,v1),P(u0,v0+w),P(u1,v0+w)
    else:w=(u1-u0)/2;A,B,C,D,R0,R1=P(u1,v0),P(u1,v1),P(u0,v1),P(u0,v0),P(u0+w,v0),P(u0+w,v1)
    e,r=z+EAVE,z+EAVE+w*PITCH;t=lambda p,h:(*p,h)
    quad("roof",t(A,e),t(B,e),t(R1,r),t(R0,r));quad("roof",t(C,e),t(D,e),t(R0,r),t(R1,r));tri("wall",[[t(B,e),t(C,e),t(R1,r)],[t(D,e),t(A,e),t(R0,r)]])
F=(-8600,-35740)
for name,i,a,G in(("衆議院議長公邸",18,-.68,[(-56,-15.9,-17,6),(-17,7.6,-13,2),(-27.8,-17.8,-5.5,18),(-18.9,24.2,-41.6,-19.5),(8.2,24.2,-61,-30)]),
                  ("参議院議長公邸",30,-1.39,[(69,110,5,27.7),(52.8,70,9,24),(71.1,81.1,16,39.9),(110,134.6,.8,17.3)])):
    b=now[i];g=b["props"]["ground"];geom.parts=nodes[name]={};R=[ccw(r,k==0) for k,r in enumerate(rings(b))]
    for k,r in enumerate(R):sweep("wall",r,[(0,g-3),(0,g+EAVE)],k==0)
    cap("roof",R,g+EAVE)
    for q in G:gable(g,F,a,*q)
    print(name,round(Polygon(R[0],R[1:]).area),"m2",b["props"]["height"],"→ 棟",round(EAVE+max(min(q[1]-q[0],q[3]-q[2]) for q in G)/2*PITCH,1),"m")
lo=write(OUT,nodes,dict(wall=(205,203,198),roof=(120,150,135)),LON,LAT,"国土地理院 基盤地図情報の足形・公表の階数と屋根の形から推定",dict(estimated="storey height, roof pitch, which wing carries which ridge, and the floor count of the House of Councillors residence"))
json.dump(dict(anchor=[LON,LAT],base=lo),open(OUT.replace(".glb",".json"),"w"));json.dump([[T,"buildings",i] for i in(18,30)],open(OUT.replace(".glb",".replaced.json"),"w"))
