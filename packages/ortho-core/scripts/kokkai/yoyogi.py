# 国立代々木競技場 第一・第二体育館（2026-12-24）：吊り屋根は点群の高さから誤差で決まる三角網（tin.py）、柱と太い吊り綱は測って組む
#   python3 yoyogi.py <crop.npz（-12660 -11800 -37380 -36660）> <now.json> <out.glb>
# 測った物＝屋根の輪郭と高さ、柱の位置・頂、吊り綱の両端とたわみ。推定＝屋根の縁の下の壁（縁から地面へまっすぐ下ろす）
import sys,json,math,numpy as np;import geom;from geom import *;from tin import *;import shapely.ops
from pyproj import Transformer
IN,NOW,OUT=sys.argv[1:4];X0,X1,Y0,Y1=-12250,-11920,-37050,-36780;G=.4;d=np.load(IN);z,g=field(d["p"],d["cls"],X0,X1,Y0,Y1,G);H,W=z.shape
CX,CY=-12060.,-36870.;nodes={};px=lambda *P:[(X0+x*.2,Y1-y*.2) for x,y in P]   # 見当の点は 0.2 m の絵の座標で読んだ
yy,xx=np.mgrid[0:H,0:W];XX=X0+(xx+.5)*G;YY=Y1-(yy+.5)*G;gat=lambda x,y:float(g[int((Y1-y)/G),int((x-X0)/G)])
def new(n):geom.parts={};nodes[n]=geom.parts
def box(R,z0,z1):R=ccw(R);sweep("wall",R,[(0,z0),(0,z1)]);cap("roof",[R],z1)
def rect(a,b,w):   # 芯 a→b・幅 w の矩形
    a,b=np.array(a),np.array(b);u=(b-a)/np.linalg.norm(b-a);n=np.array([-u[1],u[0]])*w/2;return [tuple(q) for q in(a-n,b-n,b+n,a+n)]
def tube(A,B,r):   # 四角い断面の綱
    A,B=np.array(A,float),np.array(B,float);w=(B-A)/np.linalg.norm(B-A);s=np.cross(w,[0,0,1.]);s/=np.linalg.norm(s);u=np.cross(s,w);c=[(-s-u)*r,(s-u)*r,(s+u)*r,(-s+u)*r]
    for i in range(4):quad("roof",A+c[i],A+c[(i+1)%4],B+c[(i+1)%4],B+c[i])
def roof(name,rough,masts,err,thr):   # thr＝屋根とみなす地面からの高さ（端の低い所と、付属の屋根が並ぶ所で変える）
    m=nd.binary_opening((z-g>thr)&shapely.contains_xy(Polygon(rough).buffer(.6),XX,YY),iterations=2);L,n=nd.label(m);k=np.argmax(nd.sum(m,L,range(1,n+1)))+1;P=outline(nd.binary_fill_holes(L==k),X0,Y1,G,.6)
    zz=z.copy()   # 柱の所は、まわりの屋根の高さに落としてから網にする
    for q,top in masts:
        a=shapely.contains_xy(Polygon(q).buffer(1.6),XX,YY);i=nd.distance_transform_edt(a,return_indices=True)[1];zz[a]=z[tuple(i)][a]
    V,Z,S,nR,e=tin(P,zz,X0,Y1,G,err,step=8.);new(name);C=np.c_[V-(CX,CY),Z];tri("roof",C[S]);R=C[:nR];area2=sum(R[i-1][0]*R[i][1]-R[i][0]*R[i-1][1] for i in range(nR));R=R if area2>0 else R[::-1]
    lo=[min(gat(*(q[:2]+(CX,CY))),q[2]-.5) for q in R]
    for i in range(nR):j=(i+1)%nR;quad("wall",(*R[i][:2],lo[i]),(*R[j][:2],lo[j]),R[j],R[i])
    for q,top in masts:
        q=[(x-CX,y-CY) for x,y in q];c=np.mean(q,0)+(CX,CY);box(q,max(gat(*c),30.),top)
    print(name,"輪郭",nR,"点",len(V),"屋根",len(S),"面積",round(P.area),"差 中央・95%・最大",[round(v,2) for v in e]);return P
N1=px((405,492),(455,443),(525,370),(585,310),(650,250),(700,210),(760,178),(830,143),(900,124),(960,118),(1020,120),(1080,132),(1130,152),(1180,190),(1220,228),(1250,268),(1275,320),(1292,385),(1300,402),(1500,352),(1530,335),(1515,360),(1490,385),(1430,440),(1370,500),(1300,565),(1230,625),(1160,680),(1100,705),(1040,720),(980,726),(920,722),(850,703),(790,670),(740,628),(700,580),(670,530),(652,480),(645,452),(640,440),(440,488),(430,515))
# 柱：頂 77.6・71 m の段は一番高い所だけ
MW=[(px((641,438),(668,429),(671,437),(643,447)),77.6)];ME=[(px((1271,403),(1299,396),(1301,404),(1273,411)),77.6)]
F1=roof("代々木第一体育館",N1,MW+ME,.45,np.where((XX>X0+720*.2)&(XX<X0+1230*.2),7.5,2.5))
# 吊り綱：柱の頂の少し下（65.5 m）から控えの台（41.8 m）へ。2 本ずつ・点群の高さに合わせて 3 つに折る
def zc(x,y):i,j=int((Y1-y)/G),int((x-X0)/G);return float(z[i-1:i+2,j-1:j+2].max())
for (a,b),off in(((( 656,434),(436,494)),6.5),(((1286,405),(1500,347)),6.)):
    a,b=np.array(px(a,b));u=(b-a)/np.linalg.norm(b-a);n=np.array([-u[1],u[0]])*off*.2
    for s in(-1,1):
        T=[0,.35,.7,1.];Q=[a+(b-a)*t+n*s for t in T];h=[max(zc(*(q+n*s*k)) for k in(-.3,0,.3)) for q in Q];h[0]=65.3
        for i in range(3):tube((*(Q[i]-(CX,CY)),h[i]-.4),(*(Q[i+1]-(CX,CY)),h[i+1]-.4),.4)
N2=px((62,1085),(75,1020),(105,975),(150,935),(200,915),(240,911),(300,922),(350,952),(385,995),(405,1040),(412,1062),(440,1072),(520,1035),(595,995),(640,975),(650,988),(560,1070),(480,1140),(420,1190),(360,1228),(300,1250),(240,1258),(180,1245),(130,1215),(90,1165),(70,1120))
F2=roof("代々木第二体育館",N2,[(px((394,1061),(440,1057),(441,1071),(396,1076)),80.)],.4,2.5)
# 今の束の第一（番号 23）の足形のうち、屋根の外の低い所は箱で残す
t=Transformer.from_crs(6668,6677,always_xy=True);A=None
for b in json.load(open(NOW)):
    if b["tile"]=="1999-1572" and b["layer"]=="buildings3d" and b["i"]==23:
        q=np.array(b["p"]);q=np.c_[t.transform(q[:,0],q[:,1])];A=shapely.ops.unary_union([Polygon(q[k]).buffer(.05) for k in np.array(b["tris"]).reshape(-1,3) if Polygon(q[k]).area>.05])
k=0
for q in getattr(A.difference(F1.buffer(.4)).buffer(-1.5).buffer(1.5),"geoms",[]):
    if q.area<40:continue
    h=z[shapely.contains_xy(q.buffer(-.8),XX,YY)];gg=g[shapely.contains_xy(q,XX,YY)]
    if len(h)<20 or np.median(h)-np.median(gg)<2:continue
    q=q.simplify(.5);k+=1;new(f"第一の付属 {k}");box([(x-CX,y-CY) for x,y in list(q.exterior.coords)[:-1]],float(np.percentile(gg,10)),float(np.median(h)));print("付属",round(q.area),round(float(np.median(h)-np.median(gg)),1))
tr=Transformer.from_crs(6677,6668,always_xy=True);LON,LAT=[round(v,7) for v in tr.transform(CX,CY)];ME_,MN=scale(LAT)
def enu(u,v):
    if np.abs(u).max()<=1.0001 and np.abs(v).max()<=1.0001:q=np.asarray(tr.transform(CX+u*50,CY+v*50));return (q[0]-LON)*ME_/50,(q[1]-LAT)*MN/50
    q=tr.transform(CX+u,CY+v);return (q[0]-LON)*ME_,(q[1]-LAT)*MN
lo=write(OUT,nodes,dict(wall=(190,188,182),roof=(176,182,184)),LON,LAT,"東京都デジタルツイン実現プロジェクト 区部点群 2024 (CC BY 4.0) を加工",dict(estimated="walls under the roof edge"),enu)
json.dump(dict(anchor=[LON,LAT],base=lo),open(OUT.replace(".glb",".json"),"w"))
