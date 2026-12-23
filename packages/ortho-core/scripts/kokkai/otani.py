# ホテルニューオータニ（2026-12-23）：高い 3 棟は点群の輪郭と高さを測って、そのまま立ち上げる。低い所（宴会場・店・庭の棟）は lidar-buildings.py に回す
#   python3 otani.py <crop.npz（-9090 -8780 -35600 -35270）> <out.glb> <低い所の.npz>
# 測った物＝輪郭・屋上の高さ・円盤と芯の円（縁の点とのずれの中央値 6 cm）。推定＝円盤の下面・上から見えない壁・円盤の下の翼のつながり
import sys,json,math,numpy as np;import geom;from geom import *
from scipy import ndimage as nd;from skimage import measure
from shapely.geometry import Polygon,Point;from shapely.ops import unary_union
import shapely
IN,OUT,LOW=sys.argv[1:4];X0,X1,Y0,Y1=-9090,-8780,-35600,-35270;G=.25;W,H=int((X1-X0)/G),int((Y1-Y0)/G)
d=np.load(IN);p=d["p"];k=((Y1-p[:,1])/G).astype(int).clip(0,H-1)*W+((p[:,0]-X0)/G).astype(int).clip(0,W-1);z=np.full(W*H,np.nan);o=np.argsort(p[:,2]);z[k[o]]=p[o,2];z=z.reshape(H,W)
z=nd.median_filter(z[tuple(nd.distance_transform_edt(~np.isfinite(z),return_indices=True)[1])],3)
Yc,Xc=np.mgrid[0:H,0:W];Xc=X0+(Xc+.5)*G;Yc=Y1-(Yc+.5)*G
def region(m,c,r):m=nd.binary_opening(m&(np.hypot(Xc-c[0],Yc-c[1])<r),iterations=2);l,_=nd.label(m);n=np.bincount(l.ravel());n[0]=0;return m,l,[t for t in np.argsort(-n) if n[t]*G*G>40]
def outline(m,tol=.3):   # 升の塗り → 滑らかな輪郭
    c=max(measure.find_contours(nd.gaussian_filter(nd.binary_fill_holes(m).astype(float),1.),.5),key=len);return Polygon(np.c_[X0+(c[:,1]+.5)*G,Y1-(c[:,0]+.5)*G]).buffer(0).simplify(tol)
med=lambda m,q=50:float(np.percentile(z[nd.binary_erosion(m,iterations=4)],q))
circle=lambda c,r,n=32:Polygon([(c[0]+r*math.cos(2*math.pi*i/n),c[1]+r*math.sin(2*math.pi*i/n)) for i in range(n)])
parts=geom.parts;nodes={};local=lambda pg:[(x-CX,y-CY) for x,y in list(pg.exterior.coords)[:-1]];CX,CY=-8930.,-35440.
def tower(pg,base,top,floors,inset=.35,wall="wall"):   # 壁と平らな屋上だけ
    r=ccw(local(pg));sweep(wall,r,[(0,base-3),(0,top)]);cap("roof",[r],top)
def drum(pg,a,b,under=False,wall="wall"):   # 箱・円柱（under＝下面も）
    r=ccw(local(pg));sweep(wall,r,[(0,a),(0,b)]);cap("roof",[r],b)
    if under:cap("wall",[r],a);parts["wall"][-1]=np.asarray(parts["wall"][-1])[:,::-1]
def new(name):
    global parts
    geom.parts=parts={};nodes[name]=parts
feet=[]
# ザ・メイン：三つ又の翼＋回転ラウンジの円盤＋三角の塔屋
new("ザ・メイン");C=(-8978.72,-35378.31);R=23.99;m,l,ids=region((z>78)&(z<87.9),C,90);arms=[];tops=[]
for t in ids[:3]:
    q=np.array(outline(l==t).minimum_rotated_rectangle.exterior.coords)[:4];a=q.mean(0);u=np.array(C)-a;e=(q[1]-q[0],q[2]-q[1]);L=[np.linalg.norm(v) for v in e];i=int(abs(e[0]@u/L[0])<abs(e[1]@u/L[1]));v=e[i]/L[i];v=v if v@u>0 else -v;w=np.array([-v[1],v[0]]);h=L[1-i]/2;far=a-v*L[i]/2;n=u@v+L[i]/2;arms.append(Polygon([far-w*h,far+w*h,far+w*h+v*n,far-w*h+v*n]));tops.append(med(l==t))
Y=unary_union(arms+[circle(C,14)]).simplify(.2);wt=float(np.median(tops));tower(Y,28.,wt,16);feet.append(Y)
dk=med((z>87.9)&(z<94)&(np.hypot(Xc-C[0],Yc-C[1])<R-1));drum(circle(C,R),wt-.3,dk,True)
m,l,ids=region(z>97,C,24);tri_=outline(l==ids[0],.6);tt=med(l==ids[0],80);r=ccw(local(tri_));sweep("wall",r,[(0,dk-.1),(0,tt)]);cap("roof",[r],tt)
print("メイン 翼",[round(t,1) for t in tops],"円盤",round(dk,1),"塔屋",round(tt,1),"輪郭の角",len(Y.exterior.coords))
# ガーデンタワー：丸い三つ又＋円柱の芯
new("ガーデンタワー");C2=(-8899.73,-35526.31);m,l,ids=region(z>140,C2,40);Y=outline(m,.4);wt=med((z>141)&(z<147)&m);tower(Y,16.,wt,39);co=med((z>150)&(np.hypot(Xc-C2[0],Yc-C2[1])<12));drum(circle(C2,13.08),wt-.1,co);feet.append(Y);print("タワー",round(wt,1),"芯",round(co,1),"角",len(Y.exterior.coords))
# ガーデンコート：四角い塔・段・八角の頂
new("ガーデンコート");C3=(-8844.5,-35561.);m,l,ids=region(z>125,C3,45);l=l==ids[0];S=outline(l,.4);a,b,c=med(l&(z<132)&(z>129)) if (l&(z<132)&(z>129)).sum()>800 else 130.6,136.,146.
tower(S,14.,130.6,29);S2=outline(l&(z>133.5),.4);b=float(np.median(z[l&(z>134)&(z<137)]));drum(S2,130.5,b);S3=outline(l&(z>141),.5);c=float(np.median(z[l&(z>145)]));drum(S3,b-.1,c);feet.append(S);print("コート",130.6,round(b,1),round(c,1),"面積",[round(q.area) for q in(S,S2,S3)])
# 書き出し：平面直角 IX 系 → 経緯度 → 錨の東北上の m
from pyproj import Transformer
tr=Transformer.from_crs(6677,6668,always_xy=True);LON,LAT=[round(t,7) for t in tr.transform(CX,CY)];ME,MN=scale(LAT)
def enu(u,v):
    if np.abs(u).max()<=1.0001 and np.abs(v).max()<=1.0001:q=np.asarray(tr.transform(CX+u*50,CY+v*50));return (q[0]-LON)*ME/50,(q[1]-LAT)*MN/50   # 法線
    q=tr.transform(CX+u,CY+v);return (q[0]-LON)*ME,(q[1]-LAT)*MN
lo=write(OUT,nodes,dict(wall=(200,198,192),roof=(140,140,136)),LON,LAT,"東京都デジタルツイン実現プロジェクト 区部点群 2024 (CC BY 4.0) を加工",dict(estimated="the underside of the round lounge, walls hidden from above"),enu)
json.dump(dict(anchor=[LON,LAT],base=lo),open(OUT.replace(".glb",".json"),"w"))
# 低い所。塔の点は、本館では宴会場の屋根の高さに落とし、ほかの 2 棟では抜く
q=p.copy();ret=d["ret"].copy();cls=d["cls"];keep=np.ones(len(q),bool)
t=shapely.contains_xy(feet[0].union(circle(C,R)).buffer(.6),q[:,0],q[:,1])&(q[:,2]>60);inn=shapely.contains_xy(feet[0].buffer(-.6),q[:,0],q[:,1]);keep&=~(t&~inn);q[t&inn,2]=40.;ret[t&inn]=9
cls=cls.copy()
for f,h in zip(feet[1:],(20.,18.)):m=shapely.contains_xy(f.buffer(.8),q[:,0],q[:,1])&(cls!=2);q[m,2]=h;ret[m]=9;cls[m]=1   # 塔の足元は低い台（塔の中に隠れる）
np.savez(LOW,p=q[keep],ret=ret[keep],cls=cls[keep],rgb=d["rgb"][keep]);print("低い所の点",keep.sum())
