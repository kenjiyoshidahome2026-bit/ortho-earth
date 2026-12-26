# 航空レーザ点群 → 建物の屋根の面と壁 → glTF（建物 1 棟＝節 1 つ）。東京都 区部点群（LAS fmt 3・平面直角 IX 系）用（2026-12-23）
#   python3 lidar-buildings.py <crop.npz> <out.glb> [--min=20] [--name=]
# 1. 建物の軸にそろえた 0.25 m の格子に高さを置く。地面＝class 2 の補間
# 2. 平らさ（5×5 升の平面の当てはめの残差）で建物と木を分け、傾きの似た升を育てて屋根の面にする
#    --around=<同じ形の JSON>：--footprints が一部の棟だけの時、周りの全部の足形
#    足形の外から木の枝がかぶさった所は屋根にしない（半分より多くかぶる棟は前の形のまま）。--skip=升:層:番号,… の棟も触らない（工事中など）
#    --force=1 なら、もう段のある棟も組み直す
#    --low=<割合>：中庭や壊した跡で低い所の広い足形は、高い所がこの割合以上あれば高い所だけを組む。--edge=<m>：点群の端からこの幅より近い棟は組まない（既定 6・白抜きの隣は 0）
#    --jobs=<数>：棟を並べて組む数（既定 4）。1＝並べない（fork の無い Windows や、fork すると止まる macOS の numpy で使う）
#    組めなかった棟と訳は <out>.skipped.json（[[升, 層, 番号, 訳], …]）。1 棟も組めなければ GLB は書かない
#    --crs=<EPSG>：点群の平面直角座標（既定 6677＝東京。静岡は 6676）。--copyright=<点群の出典>
#    --footprints=<今の束の建物の JSON> を渡すと、その足形の中だけを組む（壁は足形の線・点の足りない棟と、もう段や傾きのある棟は触らない）
# 3. 升の高さを面の式に置き換え、段は縦の壁、外周は地面までの壁にする。軒の出は分けない（壁は軒の先に立つ）
# 4. 棟（つながり）ごとに自分の軸で組む。木＝多重反射の多い面は捨てる。縁の 0.5 m までのぎざぎざは直線にそろえる
# 出来た升の細かい三角形は glb-equaltiles.mjs がタイルの格子の誤差で減らす
import sys,json,struct,math,numpy as np
from scipy import ndimage as nd
from scipy.interpolate import griddata
IN,OUT=sys.argv[1:3];opt=dict(a[2:].split("=",1) for a in sys.argv[3:]);AMIN=float(opt.get("min",20));NAME=opt.get("name","building");G=float(opt.get("grid",.25));PMIN=float(opt.get("patch",12));STEP=float(opt.get("step",1.))   # 屋根の面の最小の広さ（m²）・これより低い段は 1 つの面に（他の LoD2 と同じ細かさ・2026-12-23 Kenji）
import warnings;warnings.simplefilter("ignore")
d=np.load(IN);p=d["p"];cls=d["cls"];multi=((d["ret"]>>3)&7)>1;O=np.floor(p.min(0));q=p-O
GR=None;STAT=[]
def grid(a,q,cls,multi):   # 角 a（度）に回した格子の高さと地面
    c,s=math.cos(math.radians(a)),math.sin(math.radians(a));u=q[:,0]*c+q[:,1]*s;v=-q[:,0]*s+q[:,1]*c;u0,v0=u.min(),v.min();W,H=int((u.max()-u0)/G)+1,int((v.max()-v0)/G)+1
    k=((v-v0)/G).astype(int)*W+((u-u0)/G).astype(int);o=np.lexsort((q[:,2],k));ks=k[o];zs=q[o,2];st=np.flatnonzero(np.r_[True,ks[1:]!=ks[:-1]]);n=np.diff(np.r_[st,len(ks)])
    top=zs[st+n-1];z=np.full(W*H,np.nan)
    c_=np.add.reduceat((zs>np.repeat(top,n)-.35).astype(int),st);e_=st+n-c_;med=(zs[e_+(c_-1)//2]+zs[e_+c_//2])/2;z[ks[st]]=med   # 一番高い点から 35 cm の中の中央値（升ごとに高さ順に並んでいる）
    mu=np.zeros(W*H);mu[ks[st]]=np.add.reduceat(multi[o].astype(float),st)/n
    if GR:   # 棟ごとの番では、最初に作った全体の地面から引く
        g0,U,V=GR;Y,X=np.mgrid[0:H,0:W];X=(X+.5)*G+u0;Y=(Y+.5)*G+v0;return z.reshape(H,W),g0[((X*s+Y*c-V)/G).astype(int).clip(0,g0.shape[0]-1),((X*c-Y*s-U)/G).astype(int).clip(0,g0.shape[1]-1)],u0,v0,mu.reshape(H,W)
    g=cls==2;S=4;gk=((v[g]-v0)/(G*S)).astype(int)*(W//S+1)+((u[g]-u0)/(G*S)).astype(int);o=np.lexsort((q[g,2],gk));gs=gk[o];gz=q[g,2][o];st=np.flatnonzero(np.r_[True,gs[1:]!=gs[:-1]]);n=np.diff(np.r_[st,len(gs)]);gz=gz[st+n//2];gy,gx=np.divmod(gs[st],W//S+1)
    YY,XX=np.mgrid[0:H,0:W];gr=griddata((gx*S+S/2,gy*S+S/2),gz,(XX,YY),"nearest");gr=nd.gaussian_filter(gr,4)
    return z.reshape(H,W),gr,u0,v0,mu.reshape(H,W)
def fit(z):   # 5×5 の平面：傾き・残差
    m=np.isfinite(z);n=nd.uniform_filter(m.astype(float),5);zz=np.where(m,z,0);f=lambda a:nd.uniform_filter(a,5)
    H,W=z.shape;Y,X=np.mgrid[0:H,0:W].astype(float);X*=G;Y*=G
    with np.errstate(all="ignore"):
        ex,ey,ez=f(X*m)/n,f(Y*m)/n,f(zz)/n;xx=f(X*X*m)/n-ex*ex;yy=f(Y*Y*m)/n-ey*ey;xy=f(X*Y*m)/n-ex*ey;xz=f(X*zz)/n-ex*ez;yz=f(Y*zz)/n-ey*ez;zz_=f(zz*zz)/n-ez*ez
        D=xx*yy-xy*xy;a=(xz*yy-yz*xy)/D;b=(yz*xx-xz*xy)/D;r=np.sqrt(np.maximum(zz_-a*xz-b*yz,0))
    r[n<.45]=9;return a,b,r
def mask0(z,g):
    a,b,r=fit(z);k=(np.nan_to_num(z,nan=-99)-g>2.2)&(r<.07)&(np.hypot(a,b)<1.6);k=nd.binary_opening(k,np.ones((3,3)));return k,a,b,r
def straight(B,lam=8,J=3):   # 縁を直線に：行ごとの塗りの端を、変わり目 1 つに lam 升の罰をつけた階段（中央値）でならす
    for _ in range(2):
        for ax in(0,1):
            M=B if ax==0 else B.T;H,W=M.shape;D=np.diff(np.pad(M,((0,0),(1,1))).astype(int),axis=1);new=np.zeros((H,W+1),int)
            for sg in(1,-1):
                ch=[];act=[]
                for y in range(H):
                    nx=[]
                    for x in np.flatnonzero(D[y]==sg):
                        c=next((c for c in act if abs(c[1][-1]-x)<=J and c not in nx),None)
                        if c is None:c=[y,[]];ch.append(c)
                        c[1].append(int(x));nx.append(c)
                    act=nx
                for y0,v in ch:
                    v=np.array(v);cand=np.arange(v.min(),v.max()+1);cost=np.zeros(len(cand));bk=np.zeros((len(v),len(cand)),int)
                    for i,x in enumerate(v):
                        j=int(cost.argmin());sw=cost[j]+lam<cost;bk[i]=np.where(sw,j,np.arange(len(cand)));cost=np.where(sw,cost[j]+lam,cost)+abs(cand-x)
                    j=int(cost.argmin())
                    for i in range(len(v)-1,-1,-1):new[y0+i,cand[j]]+=sg;j=bk[i,j]
            M=np.cumsum(new,1)[:,:W]>0;B=M if ax==0 else M.T
    return B
def axis(z,g,mu):   # 棟の軸：勾配のある屋根は傾きの向き、平らな屋根は縁の向きのそろい具合
    k,a,b,r=mask0(z,g);k&=nd.uniform_filter(mu,5)<.35;s=np.hypot(a,b);m=k&(s>.12)&(r<.05)
    if m.sum()>.3*k.sum():return math.degrees(np.angle(np.exp(4j*np.arctan2(b[m],a[m])).sum())/4)
    e=k&~nd.binary_erosion(k);y,x=np.nonzero(e);return math.degrees(max(((sum((np.histogram(w,np.arange(-900,1800,1.))[0].astype(float)**2).sum() for w in (x*math.cos(t)+y*math.sin(t),-x*math.sin(t)+y*math.cos(t))),t) for t in np.radians(np.arange(-45,45,.25))))[1])
def world(P,ANG,u0,v0):
    u,v=P[...,0]*G+u0,P[...,1]*G+v0;c,s=math.cos(math.radians(ANG)),math.sin(math.radians(ANG));return np.stack([u*c-v*s+O[0],u*s+v*c+O[1],P[...,2]+O[2]],-1)
def build(q,cls,multi,keep,foot=None):   # 1 つのつながり → [(屋根, 壁)]（平面直角の座標）
    z,g,*_,mu=grid(0,q,cls,multi);ANG=foot.angle if foot else float(opt["angle"]) if "angle" in opt else axis(z,g,mu)
    z,g,u0,v0,mu=grid(ANG,q,cls,multi);k,a,b,r=mask0(z,g);k&=nd.uniform_filter(mu,5)<.45;H,W=z.shape
    # 面を育てる：残差の小さい所から、平面からのずれ 0.12 m 以内の隣へ
    lbl=np.zeros((H,W),int);planes=[None];rng=[(0,0)];zf=np.nan_to_num(z,nan=-99.);from collections import deque
    for i in np.argsort(np.where(k,r,9).ravel()):
        y,x=divmod(int(i),W)
        if not k[y,x]:break
        if lbl[y,x] or r[y,x]>.05:continue
        pl=np.array([a[y,x],b[y,x],z[y,x]-a[y,x]*x*G-b[y,x]*y*G]);reg=[(y,x)];lbl[y,x]=-1;Q=deque(reg);nx=60
        while Q:
            yy,xx=Q.popleft()
            for dy,dx in((0,1),(0,-1),(1,0),(-1,0)):
                Y,X=yy+dy,xx+dx
                if 0<=Y<H and 0<=X<W and lbl[Y,X]==0 and np.isfinite(z[Y,X]) and z[Y,X]-g[Y,X]>1.8 and abs(z[Y,X]-pl[0]*X*G-pl[1]*Y*G-pl[2])<.12 and (r[Y,X]>.07 or np.hypot(a[Y,X]-pl[0],b[Y,X]-pl[1])<.2):
                    lbl[Y,X]=-1;reg.append((Y,X));Q.append((Y,X))
            if len(reg)>nx:R=np.array(reg);pl=np.linalg.lstsq(np.c_[R[:,1]*G,R[:,0]*G,np.ones(len(R))],z[R[:,0],R[:,1]],rcond=None)[0];nx=len(reg)*1.6
        R=np.array(reg)
        if len(reg)*G*G<PMIN or mu[R[:,0],R[:,1]].mean()>.3:lbl[R[:,0],R[:,1]]=-2;continue
        pl=np.linalg.lstsq(np.c_[R[:,1]*G,R[:,0]*G,np.ones(len(R))],z[R[:,0],R[:,1]],rcond=None)[0]
        planes.append(pl);lbl[R[:,0],R[:,1]]=len(planes)-1;zr=z[R[:,0],R[:,1]];rng.append((zr.min()-.3,zr.max()+.3))
    lbl[lbl<0]=0
    # 小さい隙間を近い面で埋め、ぎざぎざを多数決でならす
    if foot:
        FM=foot.mask(ANG,u0,v0,W,H);good=(lbl>0)&FM;hi_=np.isfinite(z)&(z-g>2);Fi=nd.binary_erosion(FM,iterations=2);why=None
        if FM.sum()*G*G<AMIN:why="小さい"
        elif nd.binary_opening(FM,np.ones((9,9))).sum()<.4*FM.sum():why="細い"
        elif mu[Fi&np.isfinite(z)].mean()>.6 and np.median((z-g)[Fi&np.isfinite(z)])<35:why="木"   # 35 m より高い物は、反射が多重でも木ではない
        elif (hi_&Fi).sum()<.75*(np.isfinite(z)&Fi).sum() or (np.isfinite(z)&Fi).sum()<.3*Fi.sum():why="低い・点が無い"
        if why=="低い・点が無い" and "low" in opt:   # 中庭・壊した跡など低い所が広い足形：高い所だけを組む（--low=0.3＝高い所が足形の 3 割以上ある棟だけ）
            up=nd.binary_opening(nd.binary_closing(hi_|(~np.isfinite(z)&FM),np.ones((5,5))),np.ones((9,9)))&FM
            c,_=nd.label(up);up&=np.bincount(c.ravel())[c]*G*G>=60   # 離れた小さいかけら（工事の柵・車・遊具）は組まない
            if up.sum()>=float(opt["low"])*FM.sum() and (hi_&up).sum()>.6*up.sum() and nd.binary_opening(up,np.ones((21,21))).sum()>.8*up.sum():FM=up;why=None   # 幅 5 m の所が 8 割より少ない形は、木や工事の跡
        if why:STAT.append(why);return []
        lbl=np.where(nd.binary_dilation(FM,iterations=2),lbl,0)
        # 平らな面にならなかった所（屋上の機械など）：ならした高さの似た升をまとめて水平の箱に（2 m² より小さい物・幅 1.25 m より細い物は隣の面へ）
        nz=~np.isfinite(z);i_=nd.distance_transform_edt(nz,return_indices=True)[1];zm=nd.median_filter(z[tuple(i_)],7);rest=FM&(lbl==0)&(zm-g>2)
        tree=np.zeros((H,W),bool);parts=[];dF=nd.distance_transform_edt(~FM)*G;rough=~k&np.isfinite(z)
        Yo,Xo=np.mgrid[0:H,0:W];co,so=math.cos(math.radians(ANG)),math.sin(math.radians(ANG));uo,vo=(Xo+.5)*G+u0,(Yo+.5)*G+v0;free=~ALLF[((uo*so+vo*co)/G).astype(int).clip(0,ALLF.shape[0]-1),((uo*co-vo*so)/G).astype(int).clip(0,ALLF.shape[1]-1)]   # どの建物の足形にも入らない所
        def crown(m,h,A):return m.sum()*G*G<A and h-np.median(g[m])<30   # 木の冠の大きさと高さの上限
        def outside(m,h):   # どの足形にも入らない外まで同じ高さのでこぼこが続く＝かぶさった木（屋上の機械は足形の縁で終わる）
            s=tuple(slice(max(w.start-14,0),w.stop+14) for w in nd.find_objects(m.astype(int))[0]);o=nd.binary_dilation(m[s],iterations=12)&(dF[s]>1)&(dF[s]<3)&free[s];n=o.sum()
            return n*G*G>1.5 and (o&rough[s]&(z[s]>h-4)&(z[s]-g[s]>2)).sum()>.35*n
        while rest.any():
            v=np.sort(zm[rest]);m=rest&(abs(zm-v[len(v)//2])<STEP);c,n=nd.label(m);k_=np.bincount(c[nd.binary_opening(m,np.ones((5,5)))],minlength=n+1)*np.minimum(np.bincount(c.ravel())*G*G/PMIN,1).astype(int);k_[0]=0
            for t in np.flatnonzero(k_):
                parts.append((c==t,float(np.median(zm[c==t]))))
            rest&=~m
        far=[]
        for m,h in parts:
            if crown(m,h,300) and outside(m,h):tree|=m
            else:far.append((m,h))
        near=nd.binary_dilation(tree,iterations=3);t=[crown(m,h,100) and (near&m).any() and mu[m].mean()>.35 for m,h in far]   # 木に続く、多重反射の多い所も木（足形の奥へ入った枝）
        for w,(m,_) in zip(t,far):
            if w:tree|=m
        far=[x for w,x in zip(t,far) if not w]
        for m,h in far:planes.append(np.array([0,0,h]));rng.append((-1e9,1e9));lbl[m]=len(planes)-1
        # 足形の縁に沿った、幅 2 m より細く、内側より 4 m 以上高い所＝隣の高い建物の壁が足形へはみ出した物。内側の面で埋める
        zf=np.where(FM,np.where(np.isfinite(zm),zm,g),-99.);hi2=FM&(zf-nd.grey_opening(zf,(9,9))>4);c,n_=nd.label(hi2,np.ones((3,3)))
        if n_:
            e_=np.zeros(n_+1,bool);e_[np.unique(c[hi2&(dF<.6)])]=True;e_[0]=False;sl=e_[c];sl=nd.binary_dilation(sl,iterations=4)&(sl|~FM);lbl[sl]=0
        if tree.sum()>.5*FM.sum() or not (FM&(lbl>0)).any():STAT.append("木がかぶる");return []
    B=lbl>0;Bc=nd.binary_opening(nd.binary_closing(B,np.ones((7,7))),np.ones((5,5)));Bc=nd.binary_fill_holes(Bc)&(nd.binary_dilation(B,iterations=6));Bc=FM if foot else straight(Bc);_,(iy,ix)=nd.distance_transform_edt(~B,return_indices=True);L=np.where(Bc,lbl[iy,ix],0)
    for _ in range(3):
        ids=np.unique(L);best=np.zeros((H,W));out=L.copy()
        for t in ids:
            ys,xs=nd.find_objects((L==t).astype(int))[0];s=(slice(max(ys.start-4,0),ys.stop+4),slice(max(xs.start-4,0),xs.stop+4));c=nd.uniform_filter((L[s]==t).astype(float),7);m=c>best[s]+1e-9;best[s]=np.where(m,c,best[s]);out[s]=np.where(m,t,out[s])
        L=np.where(Bc,np.where(out>0,out,L),0)
    ar=np.bincount(L.ravel(),minlength=len(planes));cz=[None if t==0 or not ar[t] else np.median((planes[t][0]*np.nonzero(L==t)[1]+planes[t][1]*np.nonzero(L==t)[0])*G+planes[t][2]) for t in range(len(planes))]
    fl=[t for t in range(1,len(planes)) if ar[t] and np.hypot(*planes[t][:2])<.06];mp=np.arange(len(planes))
    for t in sorted(fl,key=lambda t:-ar[t]):
        if mp[t]!=t:continue
        near=set(np.unique(L[nd.binary_dilation(np.isin(L,np.flatnonzero(mp==t)),iterations=2)]))
        for w in fl:
            if w!=t and mp[w]==w and ar[w]<=ar[t] and w in near and abs(cz[w]-cz[t])<STEP:mp[w]=t
    for t in fl:
        if mp[t]==t:planes[t]=np.array([0,0,cz[t]]);rng[t]=(-1e9,1e9)
    L=mp[L]
    Yc,Xc=np.mgrid[0:H,0:W];PL=np.array([[0,0,0]]+[list(t) for t in planes[1:]]);RG=np.array(rng);zc=lambda dx,dy:PL[L,0]*(Xc+dx)*G+PL[L,1]*(Yc+dy)*G+PL[L,2]
    CC=np.stack([zc(-.0,-.0),zc(1,0),zc(1,1),zc(0,1)],-1)   # 升の角（左下 右下 右上 左上）の高さ。面の式は升の中心で合わせた＝半升ずらす
    CC-=((PL[L,0]+PL[L,1])*G/2)[...,None];CC=np.clip(CC,RG[L,0][...,None],RG[L,1][...,None])   # 面の式を、点のあった高さの外へ伸ばさない（細いとげ）
    # 角ごとに 0.3 m 以内の高さをそろえる＝面どうしのつなぎ目を閉じる
    T=.2;A=np.full((H+1,W+1,4),np.nan);M=L>0;ZZ=np.where(M[...,None],CC,np.nan);A[1:,1:,0]=ZZ[...,2];A[1:,:-1,1]=ZZ[...,3];A[:-1,:-1,2]=ZZ[...,0];A[:-1,1:,3]=ZZ[...,1]
    C=np.stack([np.nanmean(np.where(abs(A-A[...,i:i+1])<T,A,np.nan),-1) for i in range(4)],-1);CC=np.stack([C[:-1,:-1,2],C[:-1,1:,3],C[1:,1:,0],C[1:,:-1,1]],-1)
    KX,KY=np.meshgrid(np.arange(W+1.),np.arange(H+1.))   # 格子の角。足形があれば、外周の角を足形の線の上へ寄せる＝斜めの壁が階段にならない
    if foot:
        Mp=np.pad(M,1);s4=Mp[:-1,:-1].astype(int)+Mp[1:,:-1]+Mp[:-1,1:]+Mp[1:,1:];ey,ex=np.nonzero((s4>0)&(s4<4));nx,ny=foot.snap(ex*1.,ey*1.,ANG,u0,v0);KX[ey,ex]=nx;KY[ey,ex]=ny
        for i,(dy,dx) in enumerate(((0,0),(0,1),(1,1),(1,0))):CC[...,i]+=PL[L,0]*(KX[Yc+dy,Xc+dx]-(Xc+dx))*G+PL[L,1]*(KY[Yc+dy,Xc+dx]-(Yc+dy))*G
        CC=np.clip(CC,RG[L,0][...,None],RG[L,1][...,None])
    bl,nb=nd.label(M);sizes=np.bincount(bl.ravel());out={}
    for t in range(1,nb+1):
        if sizes[t]*G*G<(2 if foot else AMIN):continue
        m=bl==t
        if not foot and (M&m&keep(L.shape,ANG,u0,v0)).sum()<.3*m.sum():continue
        ys,xs=np.nonzero(m);gnd=float(np.percentile(g[m],10))-.5;roof=[];wall=[]
        for y,x in zip(ys,xs):
            c=CC[y,x];P=[(KX[j,i],KY[j,i]) for i,j in((x,y),(x+1,y),(x+1,y+1),(x,y+1))];V=[(*P[i],c[i]) for i in range(4)]
            roof+=[(V[0],V[1],V[2]),(V[0],V[2],V[3])] if abs(c[0]-c[2])<=abs(c[1]-c[3]) else [(V[0],V[1],V[3]),(V[1],V[2],V[3])]
            for dy,dx,i,j,oi,oj in((-1,0,0,1,3,2),(0,1,1,2,0,3),(1,0,2,3,1,0),(0,-1,3,0,2,1)):
                Y,X=y+dy,x+dx
                if 0<=Y<H and 0<=X<W and m[Y,X]:
                    w0,w1=CC[Y,X,oi],CC[Y,X,oj]
                    if c[i]-w0<1e-3 and c[j]-w1<1e-3:continue
                    w0,w1=min(w0,c[i]),min(w1,c[j])
                else:w0=w1=gnd
                wall+=[((*P[i],w0),(*P[j],w1),(*P[j],c[j])),((*P[i],w0),(*P[j],c[j]),(*P[i],c[i]))]
        out[t]=(np.array(roof),np.array(wall))
    if not out:return []
    res=np.abs(np.nan_to_num(z,nan=0)-zc(0,0))[M&np.isfinite(z)];STAT.append((float(np.median(res)),float(np.percentile(res,90)),len(res)));opt.get("v") and print("  axis",round(ANG,1),"planes",len(np.unique(L))-1,"area",[round(sizes[t]*G*G) for t in out],"residual median",np.median(res).round(3) if len(res) else "-","p90",np.percentile(res,90).round(3) if len(res) else "-")
    return [tuple(world(o.astype(float),ANG,u0,v0) for o in pr) for pr in out.values()]

class Foot:
    """今の束の 1 棟（足形の面と線・平面直角の座標から O を引いた物）"""
    def __init__(f,b,tr):
        P=np.array(b["p"]);x,y=tr.transform(P[:,0],P[:,1]);f.xy=np.c_[x,y]-O[:2];f.b=b;T=b.get("tris")
        if T:
            f.T=np.array(T).reshape(-1,3);Q=f.xy[f.T];e1=Q[:,1]-Q[:,0];e2_=Q[:,2]-Q[:,0];ar=np.abs(e1[:,0]*e2_[:,1]-e1[:,1]*e2_[:,0])/2;f.rings=None;f.top=Q[ar>.02];w=Q[ar<=.02+.02*np.linalg.norm(Q[:,1]-Q[:,0],axis=1)];w=w if len(w) else Q;f.seg=np.concatenate([w[:,[0,1]],w[:,[1,2]],w[:,[2,0]]]);z=np.array(b["z"]);f.flat=len(np.unique(np.round(z[f.T[ar>.02]].ravel()*5)))<=2
        else:
            e=[0]+[t//2 for t in b["ends"]];f.rings=[f.xy[i:j] for i,j in zip(e[:-1],e[1:])];f.seg=np.concatenate([np.stack([r[:-1],r[1:]],1) for r in f.rings]);f.flat=True
        d_=f.seg[:,1]-f.seg[:,0];l=np.hypot(*d_.T);f.seg=f.seg[l>.05];d_=d_[l>.05];l=l[l>.05];h=(np.degrees(np.arctan2(d_[:,1],d_[:,0]))%90);H_=np.bincount((h*2).astype(int)%180,l,180);k=H_+np.roll(H_,1)+np.roll(H_,-1);c=k.argmax()/2+.25;dh=(h-c+45)%90-45;m=abs(dh)<1.2;f.angle=float(c+(dh[m]*l[m]).sum()/l[m].sum()) if m.any() else c
        f.angle=(f.angle+45)%90-45;f.lo=f.xy.min(0);f.hi=f.xy.max(0)
    def uv(f,P,ANG,u0,v0):c,s=math.cos(math.radians(ANG)),math.sin(math.radians(ANG));return np.stack([(P[...,0]*c+P[...,1]*s-u0)/G,(-P[...,0]*s+P[...,1]*c-v0)/G],-1)
    def mask(f,ANG,u0,v0,W,H):
        from PIL import Image,ImageDraw
        S=4;im=Image.new("1",(W*S,H*S));dr=ImageDraw.Draw(im)
        if f.rings is None:
            for t in f.uv(f.top,ANG,u0,v0)*S:dr.polygon([tuple(q) for q in t],fill=1)
        else:
            for i,r in enumerate(f.rings):dr.polygon([tuple(q) for q in f.uv(r,ANG,u0,v0)*S],fill=int(i==0))
        return np.asarray(im)[S//2::S,S//2::S].copy()
    def snap(f,x,y,ANG,u0,v0,R=1.2):
        s=f.uv(f.seg,ANG,u0,v0);a=s[:,0];d_=s[:,1]-a;P=np.stack([x,y],-1);best=np.full(len(x),R);out=P.copy()
        V=np.unique(np.round(s.reshape(-1,2),2),axis=0)
        for i in range(len(s)):
            t=(((P-a[i])@d_[i])/(d_[i]@d_[i])).clip(0,1);q=a[i]+t[:,None]*d_[i];e=np.hypot(*(P-q).T);m=e<best-1e-6;best[m]=e[m];out[m]=q[m]
        for v in V:   # 足形の角は、一番近い格子の角がそこへ
            e=np.hypot(*(P-v).T);i=e.argmin() if len(e) else -1
            if i>=0 and e[i]<.75:out[i]=v
        return out[:,0],out[:,1]
def one(f):
    I=np.concatenate([IDX[ST[i]:ST[i+1]] for y in range(int((f.lo[1]-6)//10),int((f.hi[1]+6)//10)+1) for i in [y*NX+int((f.lo[0]-6)//10)] for i in range(i,i+int((f.hi[0]+6)//10)-int((f.lo[0]-6)//10)+1)]);x=q[I];I=I[((x[:,:2]>f.lo-6)&(x[:,:2]<f.hi+6)).all(1)];STAT.clear()
    if len(I)<200:return [],0
    try:return build(q[I],cls[I],multi[I],None,f),(STAT[-1] if STAT else 0)
    except Exception as e:print("棟",f.b["tile"],f.b["layer"],f.b["i"],repr(e));return [],0
FEAT=None
if "footprints" in opt:
    from pyproj import Transformer as TR_;from multiprocessing import Pool
    trf=TR_.from_crs(6668,int(opt.get("crs",6677)),always_xy=True);hi=q.max(0);FEAT=[];SKIP=set(opt.get("skip","").split(","));EDGE=float(opt.get("edge",6))
    from PIL import Image,ImageDraw
    AI=Image.new("1",(int(hi[0]/G)+1,int(hi[1]/G)+1));AD=ImageDraw.Draw(AI)   # 全部の建物の足形（木の見分けに使う）
    def burn(f):
        for r in (f.top if f.rings is None else f.rings[:1]):
            if len(r)>2:AD.polygon([tuple(t) for t in r/G],fill=1)
    for b in json.load(open(opt["footprints"])):
        if b["layer"] not in("buildings","buildings3d"):continue
        f=Foot(b,trf);burn(f)
        if f'{b["tile"]}:{b["layer"]}:{b["i"]}' in SKIP:continue
        if (f.lo>EDGE).all() and (f.hi<hi[:2]-EDGE).all():FEAT.append(f)
    for b in json.load(open(opt["around"])) if "around" in opt else []:
        if b["layer"] in("buildings","buildings3d"):burn(Foot(b,trf))
    ALLF=nd.binary_dilation(np.asarray(AI),iterations=4)   # 1 m の軒の出
    nflat=sum(not f.flat for f in FEAT);FEAT=[f for f in FEAT if f.flat or 'force' in opt];NX=int(hi[0]//10)+2;c=(q[:,1]//10).astype(int)*NX+(q[:,0]//10).astype(int);IDX=np.argsort(c,kind="stable");ST=np.searchsorted(c[IDX],np.arange(NX*(int(hi[1]//10)+3)))
    JOBS=int(opt.get("jobs",4))
    if len(FEAT)<3 or JOBS<2:R=[one(f) for f in FEAT]
    else:
        with Pool(JOBS) as po:R=po.map(one,FEAT,chunksize=4)
    done=[(f,r,s) for f,(r,s) in zip(FEAT,R) if r];out=[(np.concatenate([o[0] for o in r]),np.concatenate([o[1] for o in r])) for _,r,_ in done]
    json.dump([[f.b["tile"],f.b["layer"],f.b["i"],str(s) if s else "点が足りない"] for f,(r,s) in zip(FEAT,R) if not r],open(OUT.replace(".glb",".skipped.json"),"w"),ensure_ascii=False)
    if not done:
        json.dump([],open(OUT.replace(".glb",".replaced.json"),"w"));print("buildings 0");sys.exit(0)
    from collections import Counter;print("組まなかった訳",Counter(str(s) for r,s in R if not r));st=np.array([s for *_,s in done]);print("足形",len(FEAT)+nflat,"もう形のある棟",nflat,"組めた棟",len(done),"点の足りない棟",len(FEAT)-len(done),"残差 中央値の中央値",np.median(st[:,0]).round(3),"p90 の中央値",np.median(st[:,1]).round(3))
    json.dump([[f.b["tile"],f.b["layer"],f.b["i"]] for f,*_ in done],open(OUT.replace(".glb",".replaced.json"),"w"))
else:
    z0,g0,U0,V0,m0=grid(0,q,cls,multi);GR=(g0,U0,V0);k,*_=mask0(z0,g0);k&=nd.uniform_filter(m0,5)<.45;K0=nd.binary_opening(nd.binary_closing(k,np.ones((5,5))),np.ones((5,5)));lab,n=nd.label(K0);out=[]
    cu=((q[:,0]-U0)/G).astype(int);cv=((q[:,1]-V0)/G).astype(int)
    for i,sl in enumerate(nd.find_objects(lab),1):
        m=lab==i
        if m.sum()*G*G<AMIN:continue
        near=nd.binary_dilation(m,iterations=28);pick=near[cv,cu]
        def keep(shape,ANG,u0,v0,m=nd.binary_dilation(m,iterations=2)):   # このつながりの物だけ（隣の棟は隣の番で組む）
            Y,X=np.mgrid[0:shape[0],0:shape[1]];P=world(np.stack([X+.5,Y+.5,X*0.],-1),ANG,u0,v0)-O;x=((P[...,0]-U0)/G).astype(int);y=((P[...,1]-V0)/G).astype(int);ok=(x>=0)&(y>=0)&(x<m.shape[1])&(y<m.shape[0]);return ok&m[y.clip(0,m.shape[0]-1),x.clip(0,m.shape[1]-1)]
        out+=build(q[pick],cls[pick],multi[pick],keep)
print("buildings",len(out))
# 座標：平面直角 IX 系 → 経緯度 → 錨の東北上の m
from pyproj import Transformer
tr=Transformer.from_crs(int(opt.get("crs",6677)),6668,always_xy=True)
allP=np.concatenate([np.concatenate(o).reshape(-1,3) for o in out]);x,y=allP[:,0],allP[:,1];LON,LAT=[round(float(t),7) for t in tr.transform(x.mean(),y.mean())]
D=math.pi/180;e2=0.00669438002290;w=1-e2*math.sin(LAT*D)**2;ME=6378137/math.sqrt(w)*math.cos(LAT*D)*D;MN=6378137*(1-e2)/w**1.5*D
binb=b"";acc=[];bv=[];ms=[];nodes=[];lo=1e9
def add(q,ct,ty,tg,mm=False):
    global binb
    bv.append(dict(buffer=0,byteOffset=len(binb),byteLength=q.nbytes,target=tg));binb+=q.tobytes();d_=dict(bufferView=len(bv)-1,componentType=ct,count=len(q),type=ty)
    if mm:d_["min"]=[float(t) for t in q.min(0)];d_["max"]=[float(t) for t in q.max(0)]
    acc.append(d_);return len(acc)-1
for t,o in enumerate(out,1):
    pr=[]
    for mi,T3 in enumerate(o):
        if not len(T3):continue
        x,y,h=T3.reshape(-1,3).T;ln,lt=tr.transform(x,y);P=np.c_[(ln-LON)*ME,h,-(lt-LAT)*MN];Q=P.reshape(-1,3,3);n=np.cross(Q[:,1]-Q[:,0],Q[:,2]-Q[:,0]);n/=np.linalg.norm(n,axis=1)[:,None]+1e-12;N=np.repeat(n,3,0).astype("<f4");P=P.astype("<f4");lo=min(lo,float(P[:,1].min()))
        _,fi,inv=np.unique(np.round(np.c_[P*1000,N*100]).astype(np.int64),axis=0,return_index=True,return_inverse=True);pr.append(dict(attributes=dict(POSITION=add(P[fi],5126,"VEC3",34962,True),NORMAL=add(N[fi],5126,"VEC3",34962)),indices=add(inv.reshape(-1).astype("<u4"),5125,"SCALAR",34963),material=mi))
    ms.append(dict(name=f"{NAME}-{t}",primitives=pr));nodes.append(dict(name=f"{NAME}-{t}",mesh=len(ms)-1))
J=dict(asset=dict(version="2.0",generator="ortho-earth lidar-buildings",copyright=opt.get("copyright","東京都デジタルツイン実現プロジェクト 区部点群 2024 (CC BY 4.0) を加工")),scene=0,scenes=[dict(nodes=list(range(len(nodes))))],nodes=nodes,meshes=ms,materials=[dict(name=n,pbrMetallicRoughness=dict(baseColorFactor=c,metallicFactor=0,roughnessFactor=.9)) for n,c in(("roof",[.35,.4,.4,1]),("wall",[.6,.57,.52,1]))],accessors=acc,bufferViews=bv,buffers=[dict(byteLength=len(binb))])
j=json.dumps(J,ensure_ascii=False,separators=(",",":")).encode();j+=b" "*(-len(j)%4);open(OUT,"wb").write(struct.pack("<4sII",b"glTF",2,28+len(j)+len(binb))+struct.pack("<I4s",len(j),b"JSON")+j+struct.pack("<I4s",len(binb),b"BIN\0")+binb)
json.dump(dict(anchor=[LON,LAT],base=round(lo,3)),open(OUT.replace(".glb",".json"),"w"));print("anchor",LON,LAT,"base",round(lo,2))
