# 国会議事堂 本館を OSM の形（relation 3361370 の building:part 16）と公表の寸法から組んで glTF にする（2026-12-23）。
# 点群・航空写真は配布元で白く抜かれている（東京都 区部点群 09LD1799 ほか）＝形は推定。地面の高さだけ周りの道の点群（class 2）から。
# 公表（衆議院 施設案内）：正面 206.36 m・奥行 88.63 m・建物の高さ 20.91 m・中央塔 65.45 m・地上 3 階（一部 4 階・塔屋付）
# 座標は建物の軸：u＝東（正面へ）・v＝北（長手）・h＝1 階の床から上。
#   python3 build.py <parts.geojson> <out.glb>
import sys,json,math,numpy as np;from geom import *
PARTS,OUT=sys.argv[1],sys.argv[2]
LON,LAT,A=139.74487,35.67589,math.radians(12.5);FLOOR=28.2   # 床＝裏（西）の道の高さ（点群 class 2 の中央値 28.2 m）
ME,MN=scale(LAT)
def loc(lon,lat):x=(lon-LON)*ME;y=(lat-LAT)*MN;return (x*math.cos(A)+y*math.sin(A),-x*math.sin(A)+y*math.cos(A))
def enu(u,v):return (u*math.cos(A)-v*math.sin(A),u*math.sin(A)+v*math.cos(A))
F={f["properties"]["osm_id"]:[[[loc(*p) for p in r[:-1]] for r in poly] for poly in f["geometry"]["coordinates"]] for f in json.load(open(PARTS))["features"]}
# ── 1. 本体（3 階・20.91 m）：外形と中庭 4 つ
body=F["relation/4657358"][0];outer=ccw(clean(body[0]));holes=[ccw(clean(r),False) for r in body[1:]]
H0=20.91
prof=[(0,-4),(0,.9),(-.25,1.0),(-.25,1.3),(0,1.35),(0,6.3),(-.3,6.45),(-.3,6.9),(-.05,7.0),(-.05,17.9),(-.2,18.1),(-.25,18.6),(-.85,19.0),(-.95,19.4),(-.2,19.5),(-.2,20.91),(.45,20.91),(.45,20.3)]
for r in [outer]+holes:sweep("stone",r,prof)
cap("roof",[offset(outer,.45).tolist()]+[offset(r,.45).tolist() for r in holes],20.3)
# 付柱（2・3 階）：長い外壁に約 4.3 m おき（推定）
for r in [outer]:
    n=len(r)
    for i in range(n):
        a,b=np.array(r[i]),np.array(r[(i+1)%n]);L=np.linalg.norm(b-a)
        if L<8:continue
        t=(b-a)/L;nn=np.array([t[1],-t[0]]);k=int(L//4.3)
        for s in (np.arange(k)+.5)*L/k:
            c=a+t*s
            P=[c-t*.55,c+t*.55,c+t*.55+nn*.35,c-t*.55+nn*.35]
            for q in range(4):quad("stone",[*P[q],7.0],[*P[(q+1)%4],7.0],[*P[(q+1)%4],17.9],[*P[q],17.9])
# ── 2. 一段高い所（OSM の height）：議場の上・中央広間のまわり・裏の角
for oid,H in (("relation/4657355",24.0),("relation/4657362",28.0),("relation/4657357",25.0),("relation/4657363",27.0),("relation/4657365",27.0),("relation/4657366",26.0),("relation/4657364",23.0),("relation/4657360",23.0),("relation/4657354",22.0),("relation/4657361",21.0)):
    for poly in F[oid]:block("stone",poly,H,19.5)
# 議場の天窓（切妻・29 m・棟は長い辺の向き）
for poly in F["relation/4657356"]:
    o=ccw(clean(poly[0]));P=np.array(o);c=P.mean(0);ax=P[1]-P[0] if np.linalg.norm(P[1]-P[0])>np.linalg.norm(P[2]-P[1]) else P[2]-P[1];ax/=np.linalg.norm(ax)
    sweep("stone",o,[(0,24.4),(0,25.4)])
    s=(P-c)@ax;tt=(P-c)@np.array([-ax[1],ax[0]]);r0,r1=c+ax*s.min(),c+ax*s.max();Wd=(tt.max()-tt.min())/2;nx=np.array([-ax[1],ax[0]])
    L0,L1,R0,R1=r0-nx*Wd,r1-nx*Wd,r0+nx*Wd,r1+nx*Wd
    quad("glass",[*L0,25.4],[*L1,25.4],[*r1,29.0],[*r0,29.0]);quad("glass",[*R1,25.4],[*R0,25.4],[*r0,29.0],[*r1,29.0])
    tri("stone",[[[*L0,25.4],[*r0,29.0],[*R0,25.4]],[[*R1,25.4],[*r1,29.0],[*L1,25.4]]])
# 正面の破風（寄棟 22 m）
P=np.array(ccw(clean(F["way/331852178"][0][0])));block("stone",[P.tolist()],21.0,19.5,False)
# 衆参の玄関の車寄せ（8 m・柱で受ける・推定）
for poly in F["relation/4657359"]:
    o=np.array(ccw(clean(poly[0])));u0,v0=o.min(0);u1,v1=o.max(0)
    block("stone",[[(u0,v0),(u1,v0),(u1,v1),(u0,v1)]],8.0,6.6,False)
    for uu in (u0+.8,u1-.8):
        for vv in np.linspace(v0+.8,v1-.8,4):
            if abs(uu-(u0+.8))<1e-6 and u0<40:continue   # 本体に付く側は柱なし
            block("stone",[[(uu-.45,vv-.45),(uu+.45,vv-.45),(uu+.45,vv+.45),(uu-.45,vv+.45)]],6.6,0,False)
# ── 3. 中央塔：胴（47 m・上に列柱の吹き放ち）＋ 段の四角錐（65.45 m）
cu,cv=18.75,.95;S0=11.4   # 胴の半幅（OSM 22.9×22.3 m）
sq=lambda s,cu=cu,cv=cv:[(cu-s,cv-s),(cu+s,cv-s),(cu+s,cv+s),(cu-s,cv+s)]
sweep("stone",sq(S0),[(0,27.5),(0,35.6),(-.35,35.8),(-.35,36.3),(0,36.4)])
cap("stone",[sq(S0)],36.4)
sweep("stone",sq(S0-2.2),[(0,36.4),(0,44.6)])   # 列柱の奥の壁
for k in range(4):   # 角の柱型と各面 4 本の柱（推定）
    ang=k*math.pi/2;cs,sn=math.cos(ang),math.sin(ang);rot=lambda x,y:(cu+x*cs-y*sn,cv+x*sn+y*cs)
    block("stone",[[rot(x,y) for x,y in ((S0-3.2,S0-3.2),(S0,S0-3.2),(S0,S0),(S0-3.2,S0))]],44.6,36.4,False)
    for y in np.linspace(-(S0-4.6),S0-4.6,4):
        x=S0-.8;n=12;ring=[rot(x+.75*math.cos(t),y+.75*math.sin(t)) for t in np.linspace(0,2*math.pi,n,endpoint=False)];sweep("stone",ring,[(0,36.4),(0,44.6)])
sweep("stone",sq(S0),[(0,44.6),(0,46.0),(-.5,46.3),(-.5,46.8),(0,47.0)]);cap("stone",[sq(S0)],47.0,False);cap("stone",[sq(S0)],44.6,False)
steps=[(9.05,47.0)];h=47.0;s=9.05
for i in range(9):h+=1.55;s-=.78;steps+=[(steps[-1][0],h),(s,h)]   # 9 段（推定）・段ごとに 0.78 m 引っ込む
prof=[(S0-r,z) for r,z in [(S0,47.0)]+steps]
sweep("stone",sq(S0),prof)
top=steps[-1][0];hz=steps[-1][1]
o=sq(top);cap("stone",[o],hz)
# 頂部の小さな四角錐（〜65.45 m）
for i in range(4):a,b=o[i],o[(i+1)%4];tri("stone",[[[*a,hz],[*b,hz],[cu,cv,65.45]]])
# ── glb（錨は OSM の重心付近・東北上の m・glTF は y 上・-z 北）
lo=write(OUT,{"kokkai":parts},dict(stone=(214,205,190),roof=(120,118,112),glass=(70,85,95)),LON,LAT,"© OpenStreetMap contributors (ODbL 1.0)・衆議院 施設案内の寸法から推定",
  dict(estimated="all shapes except the OSM outline and part heights; the point cloud of the site is withheld"),enu,FLOOR)
cut=[[round(LON+x/ME,7),round(LAT+y/MN,7)] for x,y in (enu(u,v) for u,v in ((-50,-108),(58,-108),(58,108),(-50,108)))]
json.dump(dict(anchor=[LON,LAT],base=round(lo,3),ground=FLOOR,cut=cut),open(OUT.replace(".glb",".json"),"w"))
