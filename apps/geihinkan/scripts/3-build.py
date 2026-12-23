# 迎賓館赤坂離宮の本館＝東京都の航空レーザ点群（2024・09LD1786）を測って glTF に組む。座標は建物の軸（s＝東・v＝北・h＝地面から）。
# 実測＝屋根の面・軒の輪郭・高さ・丸屋根・塔・屋根の上の物。推定＝車寄せと渡り廊下の柱、軒の断面の細部、色
import sys,json,struct,numpy as np
D=sys.argv[1];sys.path.insert(0,sys.argv[2])
b=np.load(D+"/work/b.npz");u,v,h,rgb=b["u"],b["v"],b["h"],b["rgb"].astype(float);c0=float(np.load(D+"/work/axis.npy"));s=u-c0;a=abs(s);ANG=float(b["a"]);GR=float(b["gr"])
# ── 輪郭（軒の先・s≧0 の半分）。H＝一段高い軒
DC=(57.95,.55);DR=4.25
arc=lambda cx,cy,r,a0,a1,n:[(cx+r*np.cos(np.radians(t)),cy+r*np.sin(np.radians(t))) for t in np.linspace(a0,a1,n)]
half=[(0,-43.35,1),(5.55,-43.35,1),(5.55,-42.85,1),(9.85,-42.85,1),(9.85,-41.95,0),(34.9,-41.95,0),(34.9,-43.0,0),(45.75,-43.0,0),(45.75,-31.1,1),(47.0,-31.1,1),(47.0,-24.2,1),(40.6,-24.2,0),(40.6,-.5,0),(59.05,-.5,0),(59.05,29.5,0),(60.0,29.5,0),(60.0,35.2,0),(57.1,35.2,0),(57.1,39.75,0),(44.45,39.75,0),(44.45,35.2,0),(41.5,35.2,0),(41.5,29.1,0)]
half+=[(x,y,0) for x,y in arc(29.6,29.1,12.8,-2,-88,18)]+[(29.1,16.35,1),(29.1,17.4,1),(23.1,17.4,1),(23.1,16.35,0),(10.2,16.35,1),(10.2,18.45,1),(6.3,18.45,1),(6.3,19.7,1),(0,19.7,1)]
outer=[(x,y,t) for x,y,t in half]+[(-x,y,None) for x,y,t in half[-2:0:-1]]
E=[p[2] for p in half[:-1]];types=E+E[::-1]   # 辺ごと（中心の点は両側で共有）
outer=[(p[0],p[1]) for p in outer];assert len(outer)==len(types),(len(outer),len(types))
court=[(6.4,-17.75),(6.4,3.0),(23.4,3.0),(23.4,-17.75)]
hole=[(45.95,12.4),(38.3,12.4)]+arc(29.6,29.1,18.2,-61.5,-31,10)+[(45.95,19.73)]
mir=lambda P:[(-x,y) for x,y in P][::-1]
def cw(P):   # 外周＝反時計回り・穴＝時計回り（建物が左手）
    A=sum(P[i][0]*P[(i+1)%len(P)][1]-P[(i+1)%len(P)][0]*P[i][1] for i in range(len(P)));return A
rings=[(outer,types)]+[(P if cw(P)<0 else P[::-1],[0]*len(P)) for P in (court,mir(court),hole,mir(hole))]
assert cw(outer)>0
def dist(X,Y,P):
    P=np.array(P);Q=np.roll(P,-1,0);best=np.full(X.shape,1e9);ins=np.zeros(X.shape,bool)
    for (x0,y0),(x1,y1) in zip(P,Q):
        dx,dy=x1-x0,y1-y0;t=np.clip(((X-x0)*dx+(Y-y0)*dy)/(dx*dx+dy*dy),0,1);best=np.minimum(best,np.hypot(X-x0-t*dx,Y-y0-t*dy))
        if y0!=y1:k=((y0>Y)!=(y1>Y))&(X<(x1-x0)*(Y-y0)/(y1-y0)+x0);ins^=k
    return best,ins
# ── 屋根の格子（左右を重ねた中央値・0.25 m）
G=.25;I,J=248,340;V0=-44.
x=(a/G).astype(int);y=((v-V0)/G).astype(int);ok=(x<I)&(y>=0)&(y<J)&(h>12.5)&(h<23.2);K=y[ok]*I+x[ok];Hh=h[ok];o=np.lexsort((Hh,K));K,Hh=K[o],Hh[o];st=np.flatnonzero(np.r_[True,K[1:]!=K[:-1]]);n=np.diff(np.r_[st,len(K)])
Z=np.full(I*J,np.nan);Z[K[st]]=Hh[st+n//2];Z=Z.reshape(J,I)
X,Y=np.meshgrid((np.arange(I)+.5)*G,V0+(np.arange(J)+.5)*G)
di,ino=dist(X,Y,rings[0][0]);inn=ino.copy();d=di
for P,_ in rings[1:]:
    q,i_=dist(X,Y,P);d=np.minimum(d,q);inn&=~i_
dome=np.hypot(X-DC[0],Y-DC[1])<DR+.1;tow=(abs(X-26.1)<2.75)&(abs(Y-14.55)<2.8)
core=inn&(d>1.75)&~dome&~tow
W=np.where(core,Z,np.nan)
# 煙突・飾り・天窓を屋根から外す：4 方向の線（2.75 m）で開いた面の一番高い物より 0.3 m 以上出た所＝細い突起（斜面・稜線・段は残る）
def opened(W,dy,dx,n=5):
    lo=np.where(np.isnan(W),99,W);pad=np.pad(lo,n,constant_values=99);r=lambda P,k:P[n+k*dy:n+k*dy+J,n+k*dx:n+k*dx+I]
    # 中心線（列 0 の左）は鏡
    pad[:,:n]=pad[:,n:2*n][:,::-1];e=np.min([r(pad,k) for k in range(-n,n+1)],0);e=np.where(np.isnan(W),-99,e);q=np.pad(e,n,constant_values=-99);q[:,:n]=q[:,n:2*n][:,::-1];return np.max([r(q,k) for k in range(-n,n+1)],0)
bg=np.max([opened(W,*q) for q in((0,1),(1,0),(1,1),(1,-1))],0);spike=core&(W-bg>.3)
sp=spike.copy()
for ax,q in((0,1),(0,-1),(1,1),(1,-1)):sp|=np.roll(spike,q,ax)
W=np.where(sp&core,np.minimum(W,bg),W);print("spike cells",spike.sum())
def fill(W,m):   # 近い升から埋める
    W=W.copy()
    for _ in range(60):
        bad=m&np.isnan(W)
        if not bad.any():break
        N=np.stack([np.roll(W,1,0),np.roll(W,-1,0),np.roll(W,1,1),np.roll(W,-1,1)]);N[:,:,:]=N
        with np.errstate(all="ignore"):
            import warnings;warnings.simplefilter("ignore");f=np.nanmin(N,0)
        W=np.where(bad,f,W)
    return W
field=inn&(d>.9);W=fill(W,field);meas=core&~np.isnan(Z)
# 向きを選ぶ中央値：棟に沿う向きでは高さが変わらない＝ばらつきの一番小さい向きの中央値（稜線と段は残る）
P_=np.pad
for it in range(3):
    c=[]
    for ds in ([(0,k) for k in range(-4,5)],[(k,0) for k in range(-4,5)],[(k,k) for k in range(-3,4)],[(k,-k) for k in range(-3,4)],[(0,k) for k in range(0,6)],[(0,-k) for k in range(0,6)],[(k,0) for k in range(0,6)],[(-k,0) for k in range(0,6)]):
        S_=np.stack([np.roll(W,q,(0,1)) for q in ds]);m=np.nanmedian(S_,0);sp=np.nanmean(abs(S_-m),0)+np.where(np.isnan(S_).any(0),.05,0)+abs(m-W)*.5;c.append((sp,m))
    sp=np.stack([q[0] for q in c]);m=np.stack([q[1] for q in c]);i=np.nanargmin(np.where(np.isnan(sp),9,sp),0);W=np.where(field,np.take_along_axis(m,i[None],0)[0],np.nan)
r=(W-Z)[meas];print("roof grid residual: median",np.median(abs(r)).round(3),"p90",np.percentile(abs(r),90).round(3),"cells",field.sum())
np.savez(D+"/work/roof.npz",W=W,X=X,Y=Y)
# ── 色（点の色の中央値）
gm=np.median(rgb[(h>14.9)&(h<17.5)&(a>47)&(a<54)&(v>13)&(v<28)],0);pm=np.median(rgb[(abs(v+41)<.3)&(h>15.8)&(h<16.1)&(a>12)&(a<34)],0);print("roof rgb",gm,"parapet rgb",pm)
parts={}
def tri(name,P,N=None):
    P=np.asarray(P,float).reshape(-1,3,3)
    if N is None:n_=np.cross(P[:,1]-P[:,0],P[:,2]-P[:,0]);l=np.linalg.norm(n_,axis=1);k=l>1e-9;P=P[k];n_=n_[k]/l[k][:,None];N=np.repeat(n_[:,None],3,1)
    parts.setdefault(name,[]).append((P,np.asarray(N,float)))
def quad(name,a_,b_,c_,d_):tri(name,[[a_,b_,c_],[a_,c_,d_]])
# ── 屋根の面：升ごとの四隅の高さ（段が 0.45 m を超える所は壁）
def corner(W,field):
    A=np.full((J+1,I+1,4),np.nan)   # 角ごとに 4 升（左下 右下 左上 右上 の升から見た高さ）
    Pw=np.pad(np.where(field,W,np.nan),1,constant_values=np.nan)
    A[:,:,0]=Pw[:-1,:-1];A[:,:,1]=Pw[:-1,1:];A[:,:,2]=Pw[1:,:-1];A[:,:,3]=Pw[1:,1:];A[:,0,0]=A[:,0,1];A[:,0,2]=A[:,0,3];return A   # 中心線は鏡の升
A=corner(W,field);T=.38;s_=np.sort(A,2);C=np.empty_like(A)
for k in range(4):   # その升の高さから段なしに届く升だけの平均
    ref=A[:,:,k:k+1];C[:,:,k]=np.nanmean(np.where(abs(A-ref)<T,A,np.nan),2)
cz=np.stack([C[:-1,:-1,3],C[:-1,1:,2],C[1:,1:,0],C[1:,:-1,1]],2)   # 升の 左下 右下 右上 左上
jj,ii=np.nonzero(field);x0,x1,y0,y1=ii*G,(ii+1)*G,V0+jj*G,V0+(jj+1)*G;z_=cz[jj,ii]
V4=np.stack([np.c_[x0,y0,z_[:,0]],np.c_[x1,y0,z_[:,1]],np.c_[x1,y1,z_[:,2]],np.c_[x0,y1,z_[:,3]]],1)
dg=abs(z_[:,0]-z_[:,2])<=abs(z_[:,1]-z_[:,3]);t1=np.where(dg[:,None],[0,1,2],[0,1,3]);t2=np.where(dg[:,None],[0,2,3],[1,2,3]);nq=np.arange(len(V4))[:,None]
TT=np.concatenate([V4[nq,t1],V4[nq,t2]])
def smooth(T3):   # 似た向きの面どうしだけ法線をならす（棟は折れたまま）
    n_=np.cross(T3[:,1]-T3[:,0],T3[:,2]-T3[:,0]);nn=n_/np.linalg.norm(n_,axis=1)[:,None];key=np.round(T3.reshape(-1,3)*200).astype(np.int64);_,inv=np.unique(key,axis=0,return_inverse=True);inv=inv.ravel();o=np.argsort(inv,kind="stable");fn=np.repeat(nn,3,0);out=np.empty_like(fn);e=np.flatnonzero(np.r_[True,np.diff(inv[o])>0,True])
    for i0,i1 in zip(e[:-1],e[1:]):
        g=o[i0:i1];M=fn[g]@fn[g].T;w=np.where(M>.94,1.,0.)@fn[g];out[g]=w/np.linalg.norm(w,axis=1)[:,None]
    return out.reshape(-1,3,3)
NN=smooth(TT)
def both(name,P,N):
    tri(name,P,N);M=np.array([-1,1,1]);tri(name,(P*M)[:,[0,2,1]],(N*M)[:,[0,2,1]])
both("roof",TT,NN)
F=np.pad(np.where(field,W,np.nan),1,constant_values=np.nan);side=[]
def step(p,q,za,zb,wa,wb):   # 高い側 za・低い側 wa（辺の両端）
    side.append([[*p,wa],[*q,wb],[*q,zb]]);side.append([[*p,wa],[*q,zb],[*p,za]])
for j,i in zip(jj,ii):
    for (dj,di_),(p,q),(ca,cb),(oa,ob) in (((0,1),((i+1,j),(i+1,j+1)),(1,2),(0,3)),((0,-1),((i,j+1),(i,j)),(3,0),(2,1)),((1,0),((i+1,j+1),(i,j+1)),(2,3),(1,0)),((-1,0),((i,j),(i+1,j)),(0,1),(3,2))):
        J2,I2=j+dj,i+di_
        if I2<0:continue
        za,zb=cz[j,i,ca],cz[j,i,cb]
        if 0<=J2<J and I2<I and field[J2,I2]:
            wa,wb=cz[J2,I2,oa],cz[J2,I2,ob]
            if za-wa<1e-3 and zb-wb<1e-3:continue
            wa,wb=min(za,wa),min(zb,wb)
        else:wa,wb=za-2.2,zb-2.2
        P=lambda c:(c[0]*G,V0+c[1]*G);step(P(p),P(q),za,zb,wa,wb)
SD=np.array(side);n_=np.cross(SD[:,1]-SD[:,0],SD[:,2]-SD[:,0]);l=np.linalg.norm(n_,axis=1);SD=SD[l>1e-9];n_=n_[l>1e-9]/l[l>1e-9][:,None];both("roof_side",SD,np.repeat(n_[:,None],3,1))
# ── 壁・蛇腹・手すり壁＝断面を輪郭に沿って掃く。(軒の先から内へ m, 高さ)
base=[(.22,-3),(.22,2.15),(.05,2.2),(.05,2.45),(.45,2.65),(.45,6.55),(.2,6.75),(.02,6.95),(.02,7.2),(.5,7.45),(.55,8.05),(.42,8.12),(.42,8.32),(.75,8.36)]
std=base+[(.75,13.3),(.6,13.45),(.45,13.9),(.05,14.2),(0,14.55),(.65,14.72),(.72,15.65),(.5,15.7),(.5,15.95),(1.5,15.95),(1.5,15.75),(1.4,15.7),(1.4,13.9)]
high=base+[(.75,13.3),(.6,13.45),(.55,13.8),(.5,14.3),(.55,15.),(.3,15.3),(.05,15.65),(0,16.0),(.6,16.15),(.65,17.5),(.45,17.55),(.45,17.85),(1.5,17.85),(1.5,17.65),(1.4,17.6),(1.4,13.9)]
def offset(P,d):
    P=np.array(P,float);Q=np.roll(P,-1,0)-P;t=Q/np.linalg.norm(Q,axis=1)[:,None];n=np.c_[-t[:,1],t[:,0]];n0=np.roll(n,1,0);k=1+(n0*n).sum(1);return P+(n0+n)/k[:,None]*d
wallmat=lambda z0,z1:"stone"
for P,ty in rings:
    m=len(P);O={d_:offset(P,d_) for d_ in {q[0] for q in std+high}};curved=np.array([np.linalg.norm(np.subtract(P[(i+1)%m],P[i]))<1.6 for i in range(m)])
    for i in range(m):
        pr=high if ty[i] else std;j=(i+1)%m
        for (d0,z0),(d1,z1) in zip(pr[:-1],pr[1:]):
            quad("stone",[*O[d0][i],z0],[*O[d0][j],z0],[*O[d1][j],z1],[*O[d1][i],z1])
        for e_,o_ in((i,(i-1)%m),(j,j)):   # 高さの違う軒が出会う所＝高い側の切り口を塞ぐ
            if ty[i] and not ty[o_]:
                tp=[(d_,z) for d_,z in high if z>=13.3]
                for k in range(1,len(tp)-1):
                    q=[[*O[tp[w][0]][e_],tp[w][1]] for w in(0,k,k+1)];tri("stone",[q]);tri("stone",[q[::-1]])
# ── 丸い物：点から半径ごとの高さを測って回す
def radial(cx,cy,R,step_,z0):
    r=np.hypot(a-cx,v-cy);out=[]
    for q in np.arange(0,R,step_):
        k=(r>=q)&(r<q+step_)&(h>z0);out.append((q+step_/2,float(np.median(h[k])) if k.sum()>3 else np.nan))
    return out
def revolve(name,cx,cy,prof,n=48):
    t=np.linspace(0,2*np.pi,n+1);f=[];nr=[]
    for (r0,z0),(r1,z1) in zip(prof[:-1],prof[1:]):
        L=np.hypot(r1-r0,z1-z0)
        if L<1e-6:continue
        nz,nx=(r1-r0)/L*-1,(z1-z0)/L
        for i in range(n):
            q=lambda r,z,t_:[cx+r*np.cos(t_),cy+r*np.sin(t_),z];w=lambda t_:[-nx*np.cos(t_)*-1,-nx*np.sin(t_)*-1,nz]
            A0,B0,B1,A1=q(r0,z0,t[i]),q(r0,z0,t[i+1]),q(r1,z1,t[i+1]),q(r1,z1,t[i]);w0,w1=w(t[i]),w(t[i+1])
            f+=[[A0,B0,B1],[A0,B1,A1]];nr+=[[w0,w1,w1],[w0,w1,w0]]
    f=np.array(f);nr=np.array(nr);l=np.linalg.norm(np.cross(f[:,1]-f[:,0],f[:,2]-f[:,0]),axis=1)>1e-9;both(name,f[l],nr[l])
rd=radial(*DC,5,.25,13);print("dome",[(round(p,2),round(q,2)) for p,q in rd]);rt=radial(26.1,14.2,2.6,.2,15);print("tower",[(round(p,2),round(q,2)) for p,q in rt])
json.dump(dict(dome=rd,tower=rt),open(D+"/work/radial.json","w"))
from collections import deque
import math
# ── 角の丸屋根と塔（半径ごとの高さは点から）
med=lambda L,r0,r1:[(r,z) for r,z in L if r0<=r<=r1 and z==z]
dm=[(r,z) for r,z in med(rd,.3,3.2)][::-1]
drum=[(3.95,-3),(3.95,2.15),(4.15,2.2),(4.15,2.45),(3.75,2.65),(3.75,6.55),(4.0,6.75),(4.2,6.95),(4.2,7.2),(3.7,7.45),(3.65,8.3),(3.45,8.36),(3.45,13.3),(3.6,13.45),(3.8,13.9),(4.2,14.2),(4.25,14.6),(3.6,14.8),(3.55,15.75),(3.35,15.8)]
revolve("stone",*DC,drum);revolve("dome",*DC,[(3.35,15.8)]+[(3.3,16.4)]+dm+[(0,21.95)])
def box(nm,x0,x1,y0,y1,z0,z1,taper=0,m=True):
    A=[(x0,y0),(x1,y0),(x1,y1),(x0,y1)];cx,cy=(x0+x1)/2,(y0+y1)/2;B=[(cx+(x-cx)*(1-taper),cy+(y-cy)*(1-taper)) for x,y in A];T=[]
    for i in range(4):
        j=(i+1)%4;T+=[[[*A[i],z0],[*A[j],z0],[*B[j],z1]],[[*A[i],z0],[*B[j],z1],[*B[i],z1]]]
    T+=[[[*B[0],z1],[*B[1],z1],[*B[2],z1]],[[*B[0],z1],[*B[2],z1],[*B[3],z1]]];T+=[[[*A[0],z0],[*A[2],z0],[*A[1],z0]],[[*A[0],z0],[*A[3],z0],[*A[2],z0]]]
    if m:tri(nm,T);T=[[[-x,y,z] for x,y,z in t][::-1] for t in T]
    tri(nm,T)
box("stone",23.45,28.75,11.55,17.0,12.5,18.0);box("stone",23.25,28.95,11.35,17.2,18.0,18.45)
revolve("dome",26.1,14.2,[(1.55,18.4),(1.5,19.0)]+[(r,z) for r,z in rt if r<=1.35][::-1]+[(0,20.86)],32)
# ── 屋根の上の物＝屋根から 0.45 m 以上飛び出た塊を、測った範囲と高さの箱に
Xs=np.concatenate([-X[:,::-1],X],1);Ys=np.concatenate([Y]*2,1);Wf=np.concatenate([W[:,::-1],W],1);ds=np.concatenate([d[:,::-1],d],1);g=G;II=I*2
xi=((s+I*g)/g).astype(int);yi=((v-V0)/g).astype(int);kk=(xi>=0)&(xi<II)&(yi>=0)&(yi<J)&(h<23.2)&(h>13)
top=np.full(J*II,-9.);np.maximum.at(top,yi[kk]*II+xi[kk],h[kk]);top=top.reshape(J,II);ax_=abs(Xs)
no=(np.hypot(ax_-DC[0],Ys-DC[1])<DR+.9)|((abs(ax_-26.1)<3.4)&(abs(Ys-14.3)<3.5));ex=np.where(~np.isnan(Wf)&(ds>1.9)&~no,top-Wf,0);M=ex>.4;seen=np.zeros_like(M);nobj=0
for y0,x0 in zip(*np.nonzero(M)):
    if seen[y0,x0]:continue
    Q=deque([(y0,x0)]);seen[y0,x0]=1;c=[]
    while Q:
        yy,xx=Q.popleft();c.append((yy,xx))
        for dy in(-1,0,1):
            for dx in(-1,0,1):
                Y_,X_=yy+dy,xx+dx
                if 0<=Y_<J and 0<=X_<II and M[Y_,X_] and not seen[Y_,X_]:seen[Y_,X_]=1;Q.append((Y_,X_))
    c=np.array(c)
    x0_,x1_,y0_,y1_=(c[:,1].min()-I)*g,(c[:,1].max()+1-I)*g,V0+c[:,0].min()*g,V0+(c[:,0].max()+1)*g
    if len(c)<4 or max(x1_-x0_,y1_-y0_)>4.5:
        if len(c)>=4:print("skip",[round(float(q),1) for q in (x0_,x1_,y0_,y1_)],len(c))
        continue
    zt=float(np.percentile(top[c[:,0],c[:,1]],75));zb=float(np.nanmin(Wf[c[:,0],c[:,1]]))-.6;box("ornament",x0_,x1_,y0_,y1_,zb,zt,.12 if len(c)<12 else .05,m=False);nobj+=1
print("rooftop objects",nobj)
# ── 車寄せ（北の正面）・東の渡り廊下・脇の玄関。柱の位置と太さは推定
def porch(x0,x1,y0,y1,z,par,posts,nm="stone",m=False):
    box(nm,x0,x1,y0,y1,z-1.1,z,m=m);t=.45
    if par:
        for q in((x0,x1,y0,y0+t),(x0,x1,y1-t,y1),(x0,x0+t,y0,y1),(x1-t,x1,y0,y1)):box(nm,*q,z,par,m=m)
    for px,py in posts:box("estimated",px-.45,px+.45,py-.45,py+.45,-1,z-1.1,m=m)
porch(-6.0,6.0,19.4,25.2,7.5,8.25,[(x,y) for x in(-5.3,-1.9,1.9,5.3) for y in(24.5,)]+[(-5.3,21.8),(5.3,21.8)])
porch(55.6,60.4,-25.2,-3.2,7.28,8.25,[(x,y) for x in(56.2,59.8) for y in np.arange(-24,-4,3.3)])
porch(46.6,61.0,-30.6,-25.0,7.28,8.25,[(x,y) for x in(50,53.5,57,60.3) for y in(-30.,-25.6)])
porch(60.0,64.3,7.4,12.0,7.4,8.3,[(63.7,8),(63.7,11.4)]);box("stone",-64.3,-59.9,7.4,12.0,-2,6.0,m=False);box("stone",-58.4,-46.5,-30.2,-25.6,-2,2.6,m=False)
# ── 座標：平面直角 IX 系 → 経緯度・真北
f=1/298.257222101;A_=6378137.;n_=f/(2-f);e2=f*(2-f);R_=math.radians
def tm(lon,lat):
    p=R_(lat);l=R_(lon-(139+50/60));al=[n_/2-2*n_**2/3+5*n_**3/16,13*n_**2/48-3*n_**3/5,61*n_**3/240];se=math.sqrt(e2);t=math.sinh(math.atanh(math.sin(p))-se*math.atanh(se*math.sin(p)));xi_=math.atan2(t,math.cos(l));eta=math.atanh(math.sin(l)/math.sqrt(1+t*t))
    B=.9999*A_/(1+n_)*(1+n_**2/4+n_**4/64);bt=[-1.5*n_+9/16*n_**3,15/16*n_**2,-35/48*n_**3];p0=R_(36);S0=.9999*A_/(1+n_)*(p0*(1+n_**2/4)+sum(bt[j]*math.sin(2*(j+1)*p0) for j in range(3)))
    return np.array([B*(eta+sum(al[j]*math.cos(2*(j+1)*xi_)*math.sinh(2*(j+1)*eta) for j in range(3))),B*(xi_+sum(al[j]*math.sin(2*(j+1)*xi_)*math.cosh(2*(j+1)*eta) for j in range(3)))-S0])
ca,sa=np.cos(np.radians(ANG)),np.sin(np.radians(ANG));pj=lambda x,y:np.stack([-9464+(x+c0)*ca-y*sa,-35462+(x+c0)*sa+y*ca],-1)
tgt=pj(0,0);LL=np.array([139.7286,35.68])
def jac(LL):e=1e-6;return np.stack([(tm(LL[0]+e,LL[1])-tm(*LL))/e,(tm(LL[0],LL[1]+e)-tm(*LL))/e],1)
for _ in range(8):LL=LL+np.linalg.solve(jac(LL),tgt-tm(*LL))
LON,LAT=np.round(LL,7);w_=math.sqrt(1-e2*math.sin(R_(LAT))**2);ME=R_(1)*A_/w_*math.cos(R_(LAT));MN=R_(1)*A_*(1-e2)/w_**3;TO=np.diag([ME,MN])@np.linalg.inv(jac([LON,LAT]));o_=tm(LON,LAT)
def enu(x,y):return (pj(x,y)-o_)@TO.T
print("anchor",LON,LAT,"ground",round(GR,2),"check tm",tm(139.7286,35.68))
# ── glb
COL=dict(roof=gm,roof_side=gm,dome=gm,stone=(202,196,184),ornament=(150,165,158),estimated=(190,184,172));lin=lambda q:q/12.92 if q<=.04045 else((q+.055)/1.055)**2.4
gm_=np.array([128,170,156.]);COL.update(roof=gm_,roof_side=gm_*.95,dome=gm_*.97)
binb=b"";acc=[];bv=[];ms=[];nd=[];mats=list(COL);nt=0;lo=1e9
def add(q,ct,ty,tg,mm=False):
    global binb
    bv.append(dict(buffer=0,byteOffset=len(binb),byteLength=q.nbytes,target=tg));binb+=q.tobytes();d_=dict(bufferView=len(bv)-1,componentType=ct,count=len(q),type=ty)
    if mm:d_["min"]=[float(t) for t in q.min(0)];d_["max"]=[float(t) for t in q.max(0)]
    acc.append(d_);return len(acc)-1
allT={}
for nm,L in parts.items():
    P=np.concatenate([p for p,_ in L]).reshape(-1,3);N=np.concatenate([q for _,q in L]).reshape(-1,3);allT[nm]=P.reshape(-1,3,3)
    e=enu(P[:,0],P[:,1]);r_=TO@np.array([[ca,-sa],[sa,ca]]);r_=r_/np.sqrt(np.linalg.det(r_));ne=N[:,:2]@r_.T
    Pg=np.c_[e[:,0],P[:,2]+GR,-e[:,1]].astype("<f4");Ng=np.c_[ne[:,0],N[:,2],-ne[:,1]].astype("<f4");lo=min(lo,float(Pg[:,1].min()))
    key=np.round(np.c_[Pg*1000,Ng*300]).astype(np.int64);_,fi,inv=np.unique(key,axis=0,return_index=True,return_inverse=True);nt+=len(P)//3
    ms.append(dict(name=nm,primitives=[dict(attributes=dict(POSITION=add(Pg[fi],5126,"VEC3",34962,True),NORMAL=add(Ng[fi],5126,"VEC3",34962)),indices=add(inv.reshape(-1).astype("<u4"),5125,"SCALAR",34963),material=mats.index(nm))]));nd.append(dict(name=nm,mesh=len(ms)-1))
Jx=dict(asset=dict(version="2.0",generator="ortho-earth geihinkan",copyright="東京都デジタルツイン実現プロジェクト 区部点群 2024 (CC BY 4.0) を加工",extras=dict(estimated="porch and colonnade posts, cornice profile between measured heights, colours")),scene=0,scenes=[dict(nodes=list(range(len(nd))))],nodes=nd,meshes=ms,materials=[dict(name=m,doubleSided=False,pbrMetallicRoughness=dict(baseColorFactor=[*(round(lin(float(q)/255),4) for q in COL[m]),1],metallicFactor=0,roughnessFactor=.85)) for m in mats],accessors=acc,bufferViews=bv,buffers=[dict(byteLength=len(binb))])
j_=json.dumps(Jx,ensure_ascii=False,separators=(",",":")).encode();j_+=b" "*(-len(j_)%4);open(D+"/work/geihinkan.glb","wb").write(struct.pack("<4sII",b"glTF",2,28+len(j_)+len(binb))+struct.pack("<I4s",len(j_),b"JSON")+j_+struct.pack("<I4s",len(binb),b"BIN\0")+binb)
cut=[[round(LON+q[0]/ME,7),round(LAT+q[1]/MN,7)] for q in enu(*np.array([(-65,-46),(65,-46),(65,41),(-65,41)],float).T)]
json.dump(dict(anchor=[float(LON),float(LAT)],base=round(lo,3),ground=round(GR,2),cut=cut),open(D+"/work/geihinkan.json","w"));print(nt,"triangles",len(binb),"bytes",{k:len(q) for k,q in allT.items()})
np.savez(D+"/work/tris.npz",**allT)
