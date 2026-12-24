# 日本武道館と科学技術館（2026-12-24）。点群から測って組む
#   python3 kitanomaru.py <crop.npz（-7740 -7080 -34300 -33850）> <out.glb>
# 測った物＝軒の 8 つの角・屋根の高さ（角と辺の中央 × 輪 6）・頂・低い棟の輪郭と高さ。科学技術館の角は 0.4 m 格子の高さの絵から読んだ（±0.5 m）。推定＝軒の下の壁の位置（軒から 1 割内）・軒の厚み 1.2 m
import sys,json,math,numpy as np;import geom;from geom import *
from scipy import ndimage as nd;from skimage import measure;from shapely.geometry import Polygon
IN,OUT=sys.argv[1:3];X0,X1,Y0,Y1=-7620,-7480,-34080,-33940;G=.25;W,H=int((X1-X0)/G),int((Y1-Y0)/G)
p=np.load(IN)["p"];p=p[(p[:,0]>X0)&(p[:,0]<X1)&(p[:,1]>Y0)&(p[:,1]<Y1)];k=((Y1-p[:,1])/G).astype(int).clip(0,H-1)*W+((p[:,0]-X0)/G).astype(int).clip(0,W-1);z=np.full(W*H,np.nan);o=np.argsort(p[:,2]);z[k[o]]=p[o,2];z=z.reshape(H,W)
z=nd.median_filter(z[tuple(nd.distance_transform_edt(~np.isfinite(z),return_indices=True)[1])],5)
S=lambda q:z[((Y1-q[:,1])/G).astype(int).clip(0,H-1),((q[:,0]-X0)/G).astype(int).clip(0,W-1)]
Yc,Xc=np.mgrid[0:H,0:W];Xc=X0+(Xc+.5)*G;Yc=Y1-(Yc+.5)*G
A=np.array([-7554.45,-34015.1])   # 頂の宝珠の真ん中
E8=np.array([(-7546.1,-34068.7),(-7585.5,-34059.1),(-7607.7,-34024.1),(-7598.4,-33984.1),(-7562.9,-33961.8),(-7523.6,-33971.1),(-7501.,-34006.9),(-7510.6,-34046.4)])[::-1]   # z>36 の輪郭の角（反時計回りに）
B=np.empty((16,2));B[::2]=E8;B[1::2]=(E8+np.roll(E8,-1,0))/2;ME_=np.array([1,1.])
F=[.075,.2,.4,.65,.85,.985];R=[A+(B-A)*f for f in F];hz=[]
for r in R:
    h=S(r);c,m=np.median(h[::2]),np.median(h[1::2]);hz.append(np.where(np.arange(16)%2==0,c,m))   # 8 回対称の中央値
CX,CY=A;nodes={"日本武道館":{}};geom.parts=nodes["日本武道館"];V=[np.c_[r-A,h] for r,h in zip(R,hz)];N=16
print("輪の高さ（角・辺）",[(round(h[0],1),round(h[1],1)) for h in hz],"頂",round(float(z.max()),1))
sg=1 if area([tuple(q) for q in B])>0 else -1
def strip(m,a,b):   # a が内・上、b が外・下
    for i in range(N):
        j=(i+1)%N;quad(m,a[i],b[i],b[j],a[j]) if sg>0 else quad(m,a[j],b[j],b[i],a[i])
for a,b in zip(V[:-1],V[1:]):strip("roof",a,b)
e=V[-1].copy();e[:,2]-=1.2;strip("wall",V[-1],e);w=np.c_[(B-A)*.9,e[:,2]];strip("wall",e,w);g=w.copy();g[:,2]=20.;strip("wall",w,g)
q=[(4.0*math.cos(math.pi*i/4),4.0*math.sin(math.pi*i/4)) for i in range(8)];t0=V[0][0][2]-.4;t1=float(np.percentile(z[np.hypot(Xc-A[0],Yc-A[1])<1.5],50));sweep("wall",[(x*.7,y*.7) for x,y in q],[(0,t0),(0,t1-1.)]);
for i in range(8):a,b=q[i],q[(i+1)%8];tri("roof",[[(a[0]*.7,a[1]*.7,t1-1.),(b[0]*.7,b[1]*.7,t1-1.),(0,0,float(z.max()))]])
cap("roof",[[tuple(v[:2]) for v in V[0]][::sg]],V[0][:,2].min())
m=nd.binary_opening((z>28)&(z<35)&(Xc<-7560)&(Yc>-33990),iterations=8);l,_=nd.label(m);n=np.bincount(l.ravel());n[0]=0
if n.max()*G*G>60:
    m=l==n.argmax();c=max(measure.find_contours(nd.gaussian_filter(m.astype(float),1),.5),key=len);P=Polygon(np.c_[X0+(c[:,1]+.5)*G,Y1-(c[:,0]+.5)*G]).simplify(1.);h=float(np.median(z[m]));r=ccw([(x-CX,y-CY) for x,y in list(P.exterior.coords)[:-1]]);sweep("wall",r,[(0,20.),(0,h)]);cap("roof",[r],h);print("北西の低い棟",round(P.area),round(h,1),len(r))
# 科学技術館：五角の芯と 5 本の腕・腕の間の低い屋根・玄関の棟。角は (-7320,-34160) から東・南へ 0.1 m 単位
from shapely.ops import unary_union
nodes["科学技術館"]=geom.parts={};U=lambda *q:Polygon([(-7320+x/10,-34160-y/10) for x,y in q])
core=[(587,428),(708,462),(712,592),(590,635),(512,533)]
arms=unary_union([a.buffer(.05,join_style=2) for a in(U(*core),U((342,232),(243,368),(385,460),(385,475),(348,533),(385,590),(512,533),(587,428)),U((655,125),(820,170),(750,405),(708,462),(587,428),(600,370)),U((708,462),(745,437),(1022,437),(1022,612),(752,612),(712,592)),U((712,592),(752,632),(832,885),(675,938),(612,775),(545,795),(495,745),(590,635)),U((512,533),(590,635),(495,745),(407,808),(290,662),(385,590)))]).buffer(0)
gate=U((100,605),(205,542),(495,935),(400,1010));low=unary_union([U((342,232),(165,535),(205,542),(495,935),(520,995),(690,950),(832,885),(1022,612),(1022,437),(1000,410),(820,170),(655,125)),gate]).buffer(.05,join_style=2)
P3=np.load(IN)["p"]
def height(pg):
    b=pg.bounds;q=P3[(P3[:,0]>b[0])&(P3[:,0]<b[2])&(P3[:,1]>b[1])&(P3[:,1]<b[3])];return float(np.median(q[shapely.contains_xy(pg.buffer(-1),q[:,0],q[:,1]),2]))
import shapely
def box(pg,a,h):
    for g in getattr(pg,"geoms",[pg]):
        R=[ccw(clean([(x-CX,y-CY) for x,y in list(r.coords)[:-1]]),i==0) for i,r in enumerate([g.exterior,*g.interiors])]
        for r in R:sweep("wall",r,[(0,a),(0,h)])
        cap("roof",R,h)
wedge=U((362,235),(385,185),(512,125),(565,105),(655,140),(600,370),(540,375));up=U((195,710),(275,645),(415,828),(335,893));top_=U((640,475),(683,525),(640,558),(592,515))
hl=height(low.difference(arms.buffer(1)).difference(gate.buffer(1)).difference(wedge.buffer(1)));ha=height(arms.difference(U(*core).buffer(1)));H_=dict(low=hl,arms=ha,wedge=height(wedge),gate=height(gate.difference(up.buffer(1))),up=height(up),core=height(U(*core).difference(top_.buffer(1))),top=height(top_));print("科学技術館",{k:round(v,1) for k,v in H_.items()})
box(low,19.,H_["low"]);box(arms,H_["low"]-.1,H_["arms"]);box(wedge,19.,H_["wedge"]);box(gate,19.,H_["gate"]);box(up,H_["gate"]-.1,H_["up"]);box(U(*core),H_["arms"]-.1,H_["core"]);box(top_,H_["core"]-.1,H_["top"])
from pyproj import Transformer
tr=Transformer.from_crs(6677,6668,always_xy=True);LON,LAT=[round(t,7) for t in tr.transform(CX,CY)];ME,MN=scale(LAT)
def enu(u,v):
    if np.abs(u).max()<=1.0001 and np.abs(v).max()<=1.0001:q=np.asarray(tr.transform(CX+u*50,CY+v*50));return (q[0]-LON)*ME/50,(q[1]-LAT)*MN/50
    q=tr.transform(CX+u,CY+v);return (q[0]-LON)*ME,(q[1]-LAT)*MN
lo=write(OUT,nodes,dict(wall=(205,203,196),roof=(150,178,172)),LON,LAT,"東京都デジタルツイン実現プロジェクト 区部点群 2024 (CC BY 4.0) を加工",dict(estimated="walls under the eaves"),enu)
json.dump(dict(anchor=[LON,LAT],base=lo),open(OUT.replace(".glb",".json"),"w"))
