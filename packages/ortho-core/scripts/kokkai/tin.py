# 曲面の屋根を、点群の高さから誤差で決まる三角網にする（代々木競技場の吊り屋根・2026-12-24）
import numpy as np
from scipy import ndimage as nd
from scipy.spatial import Delaunay
from skimage import measure
from shapely.geometry import Polygon
import shapely
def field(p,cls,X0,X1,Y0,Y1,G):   # 一番高い点の格子と、地面の格子
    k=(p[:,0]>X0)&(p[:,0]<X1)&(p[:,1]>Y0)&(p[:,1]<Y1);q=p[k];c=cls[k];W,H=int(round((X1-X0)/G)),int(round((Y1-Y0)/G));ix=((Y1-q[:,1])/G).astype(int).clip(0,H-1)*W+((q[:,0]-X0)/G).astype(int).clip(0,W-1)
    z=np.full(W*H,np.nan);o=np.argsort(q[:,2]);z[ix[o]]=q[o,2];g=np.full(W*H,np.nan);m=c[o]==2;g[ix[o][m]]=q[o][m,2]
    fill=lambda a:a[tuple(nd.distance_transform_edt(~np.isfinite(a),return_indices=True)[1])]
    return nd.median_filter(fill(z.reshape(H,W)),3),nd.gaussian_filter(fill(g.reshape(H,W)),3/G)
def outline(mask,X0,Y1,G,eps):
    c=max(measure.find_contours(np.pad(mask,1).astype(float),.5),key=len)-1;P=Polygon([(X0+(b+.5)*G,Y1-(a+.5)*G) for a,b in c]).simplify(eps).buffer(0);return P if P.geom_type=="Polygon" else max(P.geoms,key=lambda g:g.area)
def tin(pg,z,X0,Y1,G,err,step=6.,maxn=600):   # 縁の点から始め、差の一番大きい升を足していく
    H,W=z.shape;at=lambda q:nd.map_coordinates(z,[(Y1-q[:,1])/G-.5,(q[:,0]-X0)/G-.5],order=1,mode="nearest")
    R=np.array(shapely.segmentize(pg,step).exterior.coords)[:-1];Rin=np.array([ (lambda s:(s.x,s.y))(shapely.ops.nearest_points(pg.buffer(-.7),shapely.Point(r))[0]) for r in R]);V=list(map(tuple,R));Z=list(at(Rin))   # 縁の高さは 0.7 m 内側で読む
    inn=pg.buffer(-.8);yy,xx=np.mgrid[0:H,0:W];x=X0+(xx+.5)*G;y=Y1-(yy+.5)*G;m=shapely.contains_xy(inn,x,y);Q=np.c_[x[m],y[m]];q=z[m];gy,gx=np.gradient(nd.median_filter(z,5),G);w=1/(1+2*np.hypot(gx,gy)[m])   # 急な所は、横の読みのずれが高さの差になるので甘くする
    while True:
        D=Delaunay(np.array(V));s=D.find_simplex(Q);T=D.transform[s];b=np.einsum("nij,nj->ni",T[:,:2],Q-T[:,2]);b=np.c_[b,1-b.sum(1)];e=abs((np.array(Z)[D.simplices[s]]*b).sum(1)-q)*w;e[s<0]=0
        if e.max()<err or len(V)>=maxn:break
        o=np.argsort(-e);new=[];mind=1.
        for i in o[:4000]:   # 1 回に、離れた所を何点か
            if e[i]<err or len(new)>=12:break
            if all((Q[i,0]-a)**2+(Q[i,1]-c)**2>225 for a,c in new) and ((np.array(V)-Q[i])**2).sum(1).min()>mind:new.append(tuple(Q[i]))
        if not new:break
        V+=new;Z+=list(at(np.array(new)))
    V=np.array(V);Z=np.array(Z);S=D.simplices;c=V[S].mean(1);S=S[shapely.contains_xy(pg.buffer(.05),c[:,0],c[:,1])];a=(V[S[:,1]]-V[S[:,0]]);b=(V[S[:,2]]-V[S[:,0]]);f=a[:,0]*b[:,1]-a[:,1]*b[:,0]<0;S[f]=S[f][:,::-1]
    return V,Z,S,len(R),(float(np.percentile(e,50)),float(np.percentile(e,95)),float(e.max()))
