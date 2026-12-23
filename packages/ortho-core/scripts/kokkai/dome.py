# 東京ドーム・文京シビックセンター・東京ドームホテル（2026-12-24）：ドームの膜と高い 2 棟は点群から測って組む。低い所と周りの棟は lidar-buildings.py に回す
#   python3 dome.py <crop.npz（-7700 -6900 -33000 -32330）> <out.glb> <低い所の.npz>
# 測った物＝ドームの縁と膜の高さ（方位 48 × 輪 5）・塔の輪郭と屋上の高さ。推定＝上から見えない壁
import sys,json,math,numpy as np;import geom;from geom import *
from scipy import ndimage as nd;from skimage import measure
from shapely.geometry import Polygon;import shapely
IN,OUT,LOW=sys.argv[1:4];X0,X1,Y0,Y1=-7700,-6900,-33000,-32330;G=.5;W,H=int((X1-X0)/G),int((Y1-Y0)/G)
d=np.load(IN);p=d["p"];k=((Y1-p[:,1])/G).astype(int).clip(0,H-1)*W+((p[:,0]-X0)/G).astype(int).clip(0,W-1);z=np.full(W*H,np.nan);o=np.argsort(p[:,2]);z[k[o]]=p[o,2];z=z.reshape(H,W)
z=nd.median_filter(z[tuple(nd.distance_transform_edt(~np.isfinite(z),return_indices=True)[1])],3)
Yc,Xc=np.mgrid[0:H,0:W];Xc=X0+(Xc+.5)*G;Yc=Y1-(Yc+.5)*G
CX,CY=-7300.,-32650.;nodes={};local=lambda pg:[(x-CX,y-CY) for x,y in list(pg.exterior.coords)[:-1]]
def new(n):geom.parts={};nodes[n]=geom.parts
def region(m,box):   # 箱の中で一番大きいつながりの輪郭
    m=nd.binary_opening(m&(Xc>box[0])&(Xc<box[1])&(Yc>box[2])&(Yc<box[3]),iterations=5);l,_=nd.label(m);n=np.bincount(l.ravel());n[0]=0;m=l==n.argmax()
    c=max(measure.find_contours(nd.gaussian_filter(nd.binary_fill_holes(m).astype(float),1.),.5),key=len);return Polygon(np.c_[X0+(c[:,1]+.5)*G,Y1-(c[:,0]+.5)*G]).buffer(0).simplify(.8),m
med=lambda m,q=50:float(np.percentile(z[nd.binary_erosion(m,iterations=2)],q))
def drum(pg,a,b):r=ccw(local(pg));sweep("wall",r,[(0,a),(0,b)]);cap("roof",[r],b)
# ドーム：中心から 48 方位。縁＝なめらかな膜と軒の斜面が途切れる所（1 m で 8 m 以上落ちるか、隣の建物で上がるか、広場の高さ 17 m を切る所）
new("東京ドーム");C=(-7370.,-32665.);zs=nd.median_filter(z,5);S=lambda x,y,a=zs:a[((Y1-y)/G).astype(int).clip(0,H-1),((x-X0)/G).astype(int).clip(0,W-1)]
N=48;th=np.arange(N)*2*math.pi/N;R=[]
def edge(drop):   # 縁の半径（まわりの中央値から 3 m 以上外れた方位は中央値に）
    R=[]
    for t in th:
        r=np.arange(88,130,.25);v=S(C[0]+r*math.cos(t),C[1]+r*math.sin(t));e=np.flatnonzero((abs(v[:-4]-v[4:])>drop)|(v[4:]-v[:-4]>1.)|(v[:-4]<17));R.append(r[e[0]] if len(e) else np.nan)
    R=np.array(R);M=np.array([np.nanmedian(np.take(R,range(i-2,i+3),mode="wrap")) for i in range(N)]);return np.where(abs(R-M)<3,R,M)-.3
def low(a,n):f=np.fft.rfft(a);f[n+1:]=0;return np.fft.irfft(f,len(a))   # 方位に沿ってならす
R=edge(8.);Rm=edge(4.);Rm=low(np.where(R-Rm>4,Rm,R-6),6)-.5   # Rm＝膜の縁（1 m で 4 m 落ちる所）・R＝その外の軒の斜面の縁
F=[.35,.6,.82,1.];rr=[Rm*f for f in F]+[R];ring=[np.c_[C[0]+r*np.cos(th),C[1]+r*np.sin(th)] for r in rr];zz=nd.median_filter(z,9)
hz=[low(S(q[:,0],q[:,1],zz),6) for q in ring[:-1]]+[S(C[0]+(R-.6)*np.cos(th),C[1]+(R-.6)*np.sin(th))];hz[-1]=np.minimum(hz[-1],hz[-2]-.5)
top=[*(np.array(C)-(CX,CY)),float(S(np.array([C[0]]),np.array([C[1]]))[0])];V=[np.c_[q-(CX,CY),h] for q,h in zip(ring,hz)]
for i in range(N):
    j=(i+1)%N;tri("roof",[[top,V[0][i],V[0][j]]])
    for a,b in zip(V[:-1],V[1:]):quad("roof",a[i],b[i],b[j],a[j])
    a,b=V[-1][i],V[-1][j];quad("wall",[a[0],a[1],5.],[b[0],b[1],5.],b,a)
FD=Polygon(ring[-1]);print("ドーム 頂",round(top[2],1),"縁の高さ",hz[-1].round(1).min(),hz[-1].round(1).max(),"広さ",round(FD.area))
# 測りとの差：膜の上の点と三角形の面
from scipy.interpolate import LinearNDInterpolator
A=np.concatenate([[top]]+V);I=LinearNDInterpolator(A[:,:2],A[:,2]);m=shapely.contains_xy(FD.buffer(-3),Xc,Yc);m[::3]=0;m[:,::3]=0;q=z[m]-I(Xc[m]-CX,Yc[m]-CY);print("膜の差 中央",np.nanmedian(abs(q)).round(2),"p90",np.nanpercentile(abs(q),90).round(2))
# 文京シビックセンター：塔の 3 つの段
new("文京シビックセンター");b=(-7364.5,-7318,-32426,-32360);A1,m1=region(z>112,b);A2,m2=region(z>125,b);A3,m3=region(z>146.5,b);h=(117.4,med(m2&(z<140),30),med(m3));h=(med(m1&(z<121)),*h[1:]);drum(A1,20,h[0]);drum(A2,h[0]-.1,h[1]);drum(A3,h[1]-.1,h[2]);print("シビック",[round(t,1) for t in h],[round(q.area) for q in(A1,A2,A3)],[len(q.exterior.coords) for q in(A1,A2,A3)])
# 東京ドームホテル：塔 1 つ
new("東京ドームホテル");HT,m1=region(z>120,(-7280,-7170,-32900,-32840));t=med(m1);drum(HT,12,t);print("ホテル",round(t,1),round(HT.area),len(HT.exterior.coords))
from pyproj import Transformer
tr=Transformer.from_crs(6677,6668,always_xy=True);LON,LAT=[round(t,7) for t in tr.transform(CX,CY)];ME,MN=scale(LAT)
def enu(u,v):
    if np.abs(u).max()<=1.0001 and np.abs(v).max()<=1.0001:q=np.asarray(tr.transform(CX+u*50,CY+v*50));return (q[0]-LON)*ME/50,(q[1]-LAT)*MN/50
    q=tr.transform(CX+u,CY+v);return (q[0]-LON)*ME,(q[1]-LAT)*MN
lo=write(OUT,nodes,dict(wall=(200,198,192),roof=(225,226,226)),LON,LAT,"東京都デジタルツイン実現プロジェクト 区部点群 2024 (CC BY 4.0) を加工",dict(estimated="walls hidden from above"),enu)
json.dump(dict(anchor=[LON,LAT],base=lo),open(OUT.replace(".glb",".json"),"w"));json.dump([list(map(list,q.exterior.coords)) for q in(FD,A1,HT)],open(OUT.replace(".glb",".feet.json"),"w"))
# 低い所：塔の点は足元の低い屋根の高さへ落とす
q=p.copy();ret=d["ret"].copy();keep=np.ones(len(q),bool)
for f,cut,low in((A1,60,22.),(HT,60,14.)):
    a=shapely.contains_xy(f.buffer(6),q[:,0],q[:,1])&(q[:,2]>cut);i=shapely.contains_xy(f.buffer(-.6),q[:,0],q[:,1]);keep&=~(a&~i);q[a&i,2]=low;ret[a&i]=9
np.savez(LOW,p=q[keep],ret=ret[keep],cls=d["cls"][keep],rgb=d["rgb"][keep]);print("低い所の点",keep.sum())
