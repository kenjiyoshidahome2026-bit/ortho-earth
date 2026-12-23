import sys,struct,numpy as np
D=sys.argv[1];sys.path.insert(0,sys.argv[2])
from png import png
b=open(D+"/lp/09LD1786.las","rb").read();o=struct.unpack("<I",b[96:100])[0];f=b[104];r=struct.unpack("<H",b[105:107])[0];n=struct.unpack("<I",b[107:111])[0];sc=np.array(struct.unpack("<3d",b[131:155]));of=np.array(struct.unpack("<3d",b[155:179]))
print("ver",b[24:26],"off",o,"fmt",f,"rec",r,"n",n)
t=np.dtype({"names":["xyz","i","ret","cls","ang","src","rgb"],"formats":["<3i4","<u2","u1","u1","i1","<u2","<3u2"],"offsets":[0,12,14,15,16,18,r-6],"itemsize":r})
a=np.frombuffer(b,t,n,o);p=a["xyz"]*sc+of;print(p.min(0),p.max(0),np.unique(a["cls"],return_counts=True),"rgb max",a["rgb"].max())
np.savez(D+"/work/all.npz",p=p,i=a["i"],ret=a["ret"],cls=a["cls"],rgb=(a["rgb"]>>(8 if a["rgb"].max()>255 else 0)).astype(np.uint8),src=a["src"],ang=a["ang"])
G=.5;x=((p[:,0]+9600)/G).astype(int).clip(0,799);y=((-35400-p[:,1])/G).astype(int).clip(0,599);k=y*800+x
c=np.bincount(k,minlength=480000).reshape(600,800);z=np.full(480000,-99.);np.maximum.at(z,k,p[:,2]);z=z.reshape(600,800)
print("empty share",(c==0).mean().round(3),"by 50m row",[round((c[i:i+100]==0).mean(),2) for i in range(0,600,100)])
col=np.zeros((480000,3),np.uint8);o_=np.argsort(p[:,2]);col[k[o_]]=(a["rgb"]>>(8 if a["rgb"].max()>255 else 0))[o_].astype(np.uint8)
png(D+"/work/rgb.png",col.reshape(600,800,3));zz=((z-28)/40).clip(0,1);png(D+"/work/z.png",(np.stack([zz]*3,2)*255).astype(np.uint8))
