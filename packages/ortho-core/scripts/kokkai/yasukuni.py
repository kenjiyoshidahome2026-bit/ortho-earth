# 靖国神社の鳥居 4 基と大村益次郎像（2026-12-24）。建物は lidar-buildings.py
#   python3 yasukuni.py <crop.npz（-8400 -7500 -34150 -33600）> <out.glb>
# 測った物＝笠木の位置・長さ・太さ・上端の高さ、像の全高と台座の太さ（点群）、第一・第二鳥居の柱の位置（航空写真の台石と影）、南門・中門の貫の高さ（点群）
# 推定＝第一・第二の貫の高さ（上端の 0.75）、南門・中門の柱の位置、柱と貫の太さ、像そのものの形（細い柱で代える）
import sys,json,math,numpy as np;import geom;from geom import *
from pyproj import Transformer
IN,OUT=sys.argv[1:3];d=np.load(IN);p=d["p"];cls=d["cls"];CX,CY=-7950.,-33870.;nodes={}
def new(n):geom.parts={};nodes[n]=geom.parts
def tube(A,B,r0,r1,n=8,ends=(True,True)):   # A→B の n 角柱
    A,B=np.array(A,float),np.array(B,float);w=(B-A)/np.linalg.norm(B-A);a=np.cross(w,[0,0,1.] if abs(w[2])<.9 else [1.,0,0]);a/=np.linalg.norm(a);b=np.cross(w,a)
    c=[(math.cos(t),math.sin(t)) for t in (np.arange(n)+.5)*2*math.pi/n];P=[A+(x*a+y*b)*r0 for x,y in c];Q=[B+(x*a+y*b)*r1 for x,y in c]
    for i in range(n):quad("wall",P[i],P[(i+1)%n],Q[(i+1)%n],Q[i])
    if ends[0]:tri("wall",[[P[0],P[i+1],P[i]] for i in range(1,n-1)])
    if ends[1]:tri("roof",[[Q[0],Q[i],Q[i+1]] for i in range(1,n-1)])
def torii(name,a,b,off,half,pillar,r,rp,nuki=None):   # a,b＝笠木の両端の見当・off＝芯のずれ・half＝笠木の半分・pillar＝柱の芯までの距離
    a,b=np.array(a),np.array(b);c=(a+b)/2;u=(b-a)/np.linalg.norm(b-a);n=np.array([-u[1],u[0]]);c=c+u*off[0]+n*off[1];q=p[:,:2]-c;s=q@u;w=q@n
    g=float(np.median(p[(abs(s)<half)&(abs(w)<6)&(cls==2),2]));m=(abs(s)<half*.6)&(abs(w)<r+.3)&(p[:,2]>g+4);h=p[m,2]-g;top=float(np.percentile(h[h>np.median(h[h>h.max()-3])-1],95))
    L=lambda t,z:(*(c+u*t-(CX,CY)),g+z);zk=top-r;zn=nuki or top*.75;new(name)
    tube(L(-half,zk),L(half,zk),r,r)
    for t in(-pillar,pillar):tube(L(t,-.3),L(t,zk-r*.6),rp,rp*.86,ends=(False,False))
    k=rp*.42;f=n*k
    x0,x1=-pillar+rp*.6,pillar-rp*.6;A,B=[c+u*t-(CX,CY) for t in(x0,x1)];zb,zt=g+zn-rp*.7,g+zn+rp*.7   # 貫＝両端は柱の中
    for e in(1,-1):
        P=[(*(A-e*f),zb),(*(B-e*f),zb),(*(B-e*f),zt),(*(A-e*f),zt)];quad("wall",*(P if e>0 else P[::-1]))
    quad("roof",(*(A-f),zt),(*(B-f),zt),(*(B+f),zt),(*(A+f),zt));quad("wall",(*(A+f),zb),(*(B+f),zb),(*(B-f),zb),(*(A-f),zb))
    print(name,"地面",round(g,2),"上端",round(top,2),"貫",round(zn,2))
torii("第一鳥居",(-7751.4,-33806.4),(-7742.4,-33839),(0,0),17.05,9.7,1.15,1.25)
torii("第二鳥居",(-8032.4,-33890.6),(-8027.2,-33908.4),(0,.1),9.35,6.2,.65,.62)
torii("南門の鳥居",(-7863,-33887),(-7854,-33883),(0,.2),5.1,3.4,.4,.4,8.6)
torii("中門鳥居",(-8131.6,-33919),(-8128.4,-33933),(.3,-.6),6.4,4.,.4,.45,7.3)
# 像：高さごとの半径（点群の 10〜90%）
c=np.array([-7869.8,-33856.4]);k=np.hypot(*(p[:,:2]-c).T)<8;g=float(np.percentile(p[k,2],5));H=float(p[k,2].max()-g);x=c-(CX,CY);new("大村益次郎像")
prof=[(0-.3,5.4),(1.2,5.2),(1.6,2.6),(3.2,2.1),(4.8,1.4),(5.2,1.),(8.2,.9),(8.8,1.05),(9.2,.55),(H,.35)]
for (z0,r0),(z1,r1) in zip(prof,prof[1:]):
    n=8;P=[[(x[0]+r*math.cos((i+.5)*math.pi/4),x[1]+r*math.sin((i+.5)*math.pi/4),g+z) for i in range(n)] for z,r in((z0,r0),(z1,r1))]
    for i in range(n):j=(i+1)%n;quad("wall",P[0][i],P[0][j],P[1][j],P[1][i])
cap("roof",[[(q[0],q[1]) for q in P[1]]],g+H);print("像",round(H,2))
tr=Transformer.from_crs(6677,6668,always_xy=True);LON,LAT=[round(t,7) for t in tr.transform(CX,CY)];ME,MN=scale(LAT)
def enu(u,v):
    if np.abs(u).max()<=1.0001 and np.abs(v).max()<=1.0001:q=np.asarray(tr.transform(CX+u*50,CY+v*50));return (q[0]-LON)*ME/50,(q[1]-LAT)*MN/50
    q=tr.transform(CX+u,CY+v);return (q[0]-LON)*ME,(q[1]-LAT)*MN
lo=write(OUT,nodes,dict(wall=(150,140,128),roof=(160,150,138)),LON,LAT,"東京都デジタルツイン実現プロジェクト 区部点群 2024 (CC BY 4.0) を加工",dict(estimated="tie beams of the first and second torii, posts of the two small torii, statue figure"),enu)
json.dump(dict(anchor=[LON,LAT],base=lo),open(OUT.replace(".glb",".json"),"w"))
