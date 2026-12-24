# 皇居外苑の図郭から木の点を選び、(A) 1 m の箱ごとの円盤の元（lon,lat,h,共分散,色）と (B) 木のてっぺん（GeoJSONSeq）を出す
import numpy as np, struct, sys, json, glob
from PIL import Image, ImageDraw
TF=Transformer.from_crs(4326,6677,always_xy=True) if False else None
from scipy import ndimage
from pyproj import Transformer
T=Transformer.from_crs(6677,4326,always_xy=True)
def read(fn):
    f=open(fn,'rb'); h=f.read(375)
    off=struct.unpack('<I',h[96:100])[0]; rl=struct.unpack('<H',h[105:107])[0]; n=struct.unpack('<I',h[107:111])[0]
    if n==0: return None
    sc=struct.unpack('<3d',h[131:155]); of=struct.unpack('<3d',h[155:179])
    f.seek(off); raw=np.frombuffer(f.read(n*rl),dtype=np.uint8).reshape(n,rl)
    g=lambda a,b,t: raw[:,a:b].copy().view(t).ravel()
    x=g(0,4,'<i4')*sc[0]+of[0]; y=g(4,8,'<i4')*sc[1]+of[1]; z=g(8,12,'<i4')*sc[2]+of[2]
    rgb=np.stack([g(28+2*i,30+2*i,'<u2')>>8 for i in range(3)],1).astype(np.int16)
    return x,y,z,raw[:,15],rgb
xs=[];ys=[];zs=[];cs=[];rs=[]
for fn in sorted(glob.glob('/tmp/lp/09LD18[78]*.las')):
    r=read(fn)
    if r is None: continue
    xs.append(r[0]);ys.append(r[1]);zs.append(r[2]);cs.append(r[3]);rs.append(r[4])
x=np.concatenate(xs);y=np.concatenate(ys);z=np.concatenate(zs);cls=np.concatenate(cs);rgb=np.concatenate(rs)
print("points",len(x))
x0,y0=x.min(),y.min(); W=int(x.max()-x0)+1; H=int(y.max()-y0)+1
ix=(x-x0).astype(int); iy=(y-y0).astype(int)
g=cls==2; Gm=np.full((H,W),1e9); np.minimum.at(Gm,(iy[g],ix[g]),z[g]); Gm[Gm>1e8]=np.nan
idx=ndimage.distance_transform_edt(np.isnan(Gm),return_distances=False,return_indices=True); Gf=Gm[tuple(idx)]
hag=z-Gf[iy,ix]
# 地面：分類 2 と、地面から 0.5 m 以内の点
ground=(cls==2)|(hag<0.3)
# 建物：足形（OSM・あれば地理院）の中と縁 1.5 m
from pyproj import Transformer as _T
FT=_T.from_crs(4326,6677,always_xy=True)
img=Image.new('L',(W,H),0); dr=ImageDraw.Draw(img); nb=0
for fn in sys.argv[1:]:
    for l in open(fn):
        l=l.strip().lstrip('\x1e')
        if not l: continue
        g=json.loads(l)['geometry']
        polys=[g['coordinates']] if g['type']=='Polygon' else g['coordinates'] if g['type']=='MultiPolygon' else []
        for P in polys:
            ring=P[0]; ex,ny=FT.transform([p[0] for p in ring],[p[1] for p in ring])
            pts=[(a-x0,b-y0) for a,b in zip(ex,ny)]
            if len(pts)>2: dr.polygon(pts,fill=1); nb+=1
M=ndimage.binary_dilation(np.array(img)>0,iterations=2)
bld=M[iy,ix]
print("footprints",nb,"bld pts",int(bld.sum()),"ground pts",int(ground.sum()))
r,gg,b=rgb[:,0],rgb[:,1],rgb[:,2]
sat=np.max(rgb,1)-np.min(rgb,1)
cand=(~ground)&(~bld)&(hag>0.5)&(hag<35)
ci=np.nonzero(cand)[0]
C=2.0; cx=((x[ci]-x0)/C).astype(np.int64); cy=((y[ci]-y0)/C).astype(np.int64); key=cy*100000+cx
o=np.argsort(key,kind='stable'); ks,st=np.unique(key[o],return_index=True); en=np.r_[st[1:],len(o)]
rough=np.ones(len(ci))
for s,e in zip(st,en):
    ii=o[s:e]
    if len(ii)<6: continue
    A=np.stack([x[ci[ii]]-x0,y[ci[ii]]-y0,np.ones(len(ii))],1); c,_,_,_=np.linalg.lstsq(A,z[ci[ii]],rcond=None); rr=z[ci[ii]]-A@c; rough[ii]=np.sqrt((rr*rr).mean())
ti=ci[rough>0.2]
print("tree pts",len(ti))
# (A) 1 m の箱
V=1.0; vk=np.floor(np.stack([x[ti],y[ti],z[ti]],1)/V).astype(np.int64); key=(vk[:,0]-int(x0))*10**9+(vk[:,1]-int(y0))*10**4+(vk[:,2]+1000)
o=np.argsort(key,kind='stable'); ks,st=np.unique(key[o],return_index=True); en=np.r_[st[1:],len(o)]
P=np.stack([x[ti],y[ti],z[ti]],1)[o]; Cc=rgb[ti][o].astype(float)
recs=[]
for s,e in zip(st,en):
    p=P[s:e]; m=p.mean(0); col=Cc[s:e].mean(0)
    if e-s>=4: cov=np.cov((p-m).T)+np.eye(3)*0.01
    else: cov=np.eye(3)*0.09
    recs.append((m[0],m[1],m[2],*cov[[0,0,0,1,1,2],[0,1,2,1,2,2]],*col))
R=np.array(recs); lon,lat=T.transform(R[:,0],R[:,1])
out=np.zeros(len(R),dtype=[('lon','<f8'),('lat','<f8'),('h','<f8'),('c','<f4',6),('rgb','u1',3)])
out['lon']=lon;out['lat']=lat;out['h']=R[:,2];out['c']=R[:,3:9];out['rgb']=np.clip(R[:,9:12],0,255).astype(np.uint8)
out.tofile('/tmp/kk/surf2.bin'); print("surfels",len(out))
# (B) 木のてっぺん（樹冠の高さの局所最大・7 m 窓・高さ 4 m 以上）
CH=np.zeros((H,W)); np.maximum.at(CH,(iy[ti],ix[ti]),hag[ti])
CHs=ndimage.gaussian_filter(CH,1.0)
mx=ndimage.maximum_filter(CHs,size=7); tops=np.argwhere((CHs==mx)&(CHs>4))
with open('/tmp/kk/tops2.geojsonl','w') as f:
    for j,i in tops:
        lo,la=T.transform(x0+i+0.5,y0+j+0.5); hh=float(CH[max(0,j-2):j+3,max(0,i-2):i+3].max())
        f.write(json.dumps({"type":"Feature","geometry":{"type":"Point","coordinates":[lo,la]},"properties":{"natural":"tree","height":str(round(hh,1))}})+"\n")
print("tops",len(tops), "area km2", W*H/1e6)
