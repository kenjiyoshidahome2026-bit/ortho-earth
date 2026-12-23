# 点群を切り出し、0.25 m の絵（色・陰影・緑と多重反射の割合）に。引数：作業 名前 x0 x1 y0 y1 図郭…
import sys,struct,numpy as np
from PIL import Image
D,N=sys.argv[1:3];X0,X1,Y0,Y1=map(float,sys.argv[3:7]);A=[]
for s in sys.argv[7:]:
    b=open(f"{D}/lp/{s}.las","rb").read();o=struct.unpack("<I",b[96:100])[0];r=struct.unpack("<H",b[105:107])[0];n=struct.unpack("<I",b[107:111])[0];sc=np.array(struct.unpack("<3d",b[131:155]));of=np.array(struct.unpack("<3d",b[155:179]))
    a=np.frombuffer(b,np.dtype({"names":["xyz","ret","cls","rgb"],"formats":["<3i4","u1","u1","<3u2"],"offsets":[0,14,15,r-6],"itemsize":r}),n,o);p=a["xyz"]*sc+of;k=(p[:,0]>=X0)&(p[:,0]<X1)&(p[:,1]>=Y0)&(p[:,1]<Y1);c=a["rgb"][k];A.append((p[k],a["ret"][k],a["cls"][k],(c>>8 if a["rgb"].max()>255 else c).astype(np.uint8)))
p,ret,cls,rgb=[np.concatenate(q) for q in zip(*A)];np.savez(f"{D}/work/{N}.npz",p=p,ret=ret,cls=cls,rgb=rgb);print("n",len(p),"density",len(p)/((X1-X0)*(Y1-Y0)),"cls",np.unique(cls,return_counts=True),"ground",np.percentile(p[cls==2,2],[5,50,95]))
G=.25;W,H=int((X1-X0)/G),int((Y1-Y0)/G);k=((Y1-p[:,1])/G).astype(int).clip(0,H-1)*W+((p[:,0]-X0)/G).astype(int).clip(0,W-1)
o=np.argsort(p[:,2],kind="stable");z=np.full(W*H,np.nan);z[k[o]]=p[o,2];col=np.zeros((W*H,3),np.uint8);col[k[o]]=rgb[o];z=z.reshape(H,W)
zf=np.where(np.isnan(z),np.nanmedian(z),z);gy,gx=np.gradient(zf,G);sh=((1+gx*.7+gy*.7)/np.sqrt(1+gx**2+gy**2)/1.6).clip(0,1);lo,hi=np.nanpercentile(z,[2,97]);im=(sh*(.4+.6*((zf-lo)/(hi-lo)).clip(0,1))*255).astype(np.uint8)
Image.fromarray(np.concatenate([col.reshape(H,W,3),np.stack([im]*3,-1)],1)).resize((W*4,H*2)).save(f"{D}/work/{N}.png")
