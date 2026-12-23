# 断面を輪に沿って掃いて建物を組み、glTF（錨の東北上の m・y 上・-z 北）に書く（kokkai の部品・2026-12-23）
import json,struct,math,numpy as np,mapbox_earcut as earcut
D=math.pi/180;e2=0.00669438002290
def scale(LAT):w=1-e2*math.sin(LAT*D)**2;return 6378137/math.sqrt(w)*math.cos(LAT*D)*D,6378137*(1-e2)/w**1.5*D   # 経度・緯度 1 度の m（GRS80）
parts={}
def tri(m,T):
    T=np.asarray(T,float).reshape(-1,3,3)
    if len(T):parts.setdefault(m,[]).append(T)
def quad(m,a,b,c,d):tri(m,[[a,b,c],[a,c,d]])
def area(P):return sum(P[i][0]*P[(i+1)%len(P)][1]-P[(i+1)%len(P)][0]*P[i][1] for i in range(len(P)))/2
def ccw(P,want=True):return P if (area(P)>0)==want else P[::-1]
def clean(P,eps=.15):   # 近すぎる点・一直線の点を抜く（OSM の小さな折れ）
    P=[p for i,p in enumerate(P) if math.dist(p,P[i-1])>eps]
    out=[]
    for i,p in enumerate(P):
        a,b=P[i-1],P[(i+1)%len(P)];cr=(p[0]-a[0])*(b[1]-p[1])-(p[1]-a[1])*(b[0]-p[0])
        if abs(cr)/max(math.dist(a,b),1e-9)>.05:out.append(p)
    return out
def offset(P,d):   # 内へ d（反時計回りの輪で左＝内）
    P=np.array(P,float);Q=np.roll(P,-1,0)-P;t=Q/np.linalg.norm(Q,axis=1)[:,None];n=np.c_[-t[:,1],t[:,0]];n0=np.roll(n,1,0);k=1+(n0*n).sum(1);return P+(n0+n)/k[:,None]*d
def cap(m,rings,h,up=True):   # 輪（外＋穴）の水平の面
    V=np.concatenate([np.array(r,float) for r in rings]);E=np.cumsum([len(r) for r in rings]).astype(np.uint32);I=earcut.triangulate_float64(V,E).reshape(-1,3)
    if not up:I=I[:,::-1]
    tri(m,np.c_[V[I.ravel()],np.full(I.size,h)].reshape(-1,3,3))
def sweep(m,ring,prof,ccwRing=True):   # 断面（内への距離, 高さ）を輪に沿って掃く。外向きの壁＝輪は反時計回り
    R=ccw(ring,ccwRing);O={d:offset(R,d) for d in {q[0] for q in prof}};n=len(R)
    for i in range(n):
        j=(i+1)%n
        for (d0,z0),(d1,z1) in zip(prof[:-1],prof[1:]):quad(m,[*O[d0][i],z0],[*O[d0][j],z0],[*O[d1][j],z1],[*O[d1][i],z1])
    return O
def block(m,rings,H,base,prof_top=True):   # 箱（輪＋穴）：base から H まで。上に蛇腹と手すり壁、屋根の面
    outer=ccw(clean(rings[0]));holes=[ccw(clean(r),False) for r in rings[1:]]
    pr=[(0,base),(0,H-1.6),(-.15,H-1.6),(-.15,H-1.35),(-.75,H-1.1),(-.75,H-.95),(0,H-.9),(0,H),(.45,H),(.45,H-.55)] if prof_top else [(0,base),(0,H)]
    for r in [outer]+holes:sweep(m,r,pr,True)   # 穴は時計回り＝offset の内が建物の側
    rin=[offset(outer,.45).tolist()]+[offset(r,.45).tolist() for r in holes] if prof_top else [outer]+holes
    cap("roof",rin,H-.55 if prof_top else H)
    return outer,holes
lin=lambda q:q/12.92 if q<=.04045 else((q+.055)/1.055)**2.4
def write(OUT,nodes,COL,LON,LAT,copyright,extras,enu=lambda u,v:(u,v),z0=0):   # nodes＝{名前: parts}。1 棟＝節 1 つ
    binb=bytearray();acc=[];bv=[];ms=[];nd=[];mats=list(COL);lo=1e9;nt=0
    def add(q,ct,ty,tg,mm=False):
        bv.append(dict(buffer=0,byteOffset=len(binb),byteLength=q.nbytes,target=tg));binb.extend(q.tobytes());d_=dict(bufferView=len(bv)-1,componentType=ct,count=len(q),type=ty)
        if mm:d_["min"]=[float(t) for t in q.min(0)];d_["max"]=[float(t) for t in q.max(0)]
        acc.append(d_);return len(acc)-1
    for name,pa in nodes.items():
        pr=[]
        for nm,L in pa.items():
            T=np.concatenate(L);n_=np.cross(T[:,1]-T[:,0],T[:,2]-T[:,0]);l=np.linalg.norm(n_,axis=1);T=T[l>1e-9];n_=n_[l>1e-9]/l[l>1e-9][:,None]
            P=T.reshape(-1,3);x,y=enu(P[:,0],P[:,1]);N=np.repeat(n_,3,0);nx,ny=enu(N[:,0],N[:,1])
            Pg=np.c_[x,P[:,2]+z0,-y].astype("<f4");Ng=np.c_[nx,N[:,2],-ny].astype("<f4");lo=min(lo,float(Pg[:,1].min()));nt+=len(T)
            _,fi,inv=np.unique(np.round(np.c_[Pg*1000,Ng*300]).astype(np.int64),axis=0,return_index=True,return_inverse=True)
            pr.append(dict(attributes=dict(POSITION=add(Pg[fi],5126,"VEC3",34962,True),NORMAL=add(Ng[fi],5126,"VEC3",34962)),indices=add(inv.reshape(-1).astype("<u4"),5125,"SCALAR",34963),material=mats.index(nm)))
        ms.append(dict(name=name,primitives=pr));nd.append(dict(name=name,mesh=len(ms)-1))
    J=dict(asset=dict(version="2.0",generator="ortho-earth kokkai",copyright=copyright,extras=extras),scene=0,scenes=[dict(nodes=list(range(len(nd))))],nodes=nd,meshes=ms,
      materials=[dict(name=m,pbrMetallicRoughness=dict(baseColorFactor=[*(round(lin(q/255),4) for q in COL[m]),1],metallicFactor=0,roughnessFactor=.85)) for m in mats],accessors=acc,bufferViews=bv,buffers=[dict(byteLength=len(binb))])
    j=json.dumps(J,ensure_ascii=False,separators=(",",":")).encode();j+=b" "*(-len(j)%4)
    open(OUT,"wb").write(struct.pack("<4sII",b"glTF",2,28+len(j)+len(binb))+struct.pack("<I4s",len(j),b"JSON")+j+struct.pack("<I4s",len(binb),b"BIN\0")+binb);print(nt,"triangles",len(binb),"bytes",len(nd),"nodes");return round(lo,3)
