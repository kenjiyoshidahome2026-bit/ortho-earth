# 建物の向き（屋根の点のそろい具合）と、左右対称の軸を点群から求める
import sys,numpy as np
D=sys.argv[1];sys.path.insert(0,sys.argv[2]);from png import png,ramp
d=np.load(D+"/work/all.npz");p=d["p"];O=np.array([-9464.,-35462.,0]);q=p-O
k=(abs(q[:,0])<75)&(abs(q[:,1])<62);q=q[k];rgb=d["rgb"][k];cls=d["cls"][k]
gr=np.median(q[cls==2,2]);print("ground",gr,"n",len(q),"dens",len(q)/(150*124))
g=rgb.astype(int);green=(g[:,1]>g[:,0]+6)&(g[:,2]>g[:,0])&(q[:,2]>gr+8)
r=q[green]
best=None
for a in np.arange(-10,10,.1):
    c,s=np.cos(np.radians(a)),np.sin(np.radians(a));u=r[:,0]*c+r[:,1]*s;v=-r[:,0]*s+r[:,1]*c
    m=sum((np.histogram(w,np.arange(-80,80,.2))[0].astype(float)**2).sum() for w in(u,v))
    if best is None or m>best[0]:best=(m,a)
a=best[1];print("angle",a);c,s=np.cos(np.radians(a)),np.sin(np.radians(a))
u=q[:,0]*c+q[:,1]*s;v=-q[:,0]*s+q[:,1]*c;h=q[:,2]-gr
np.savez(D+"/work/b.npz",u=u,v=v,h=h,rgb=rgb,cls=cls,a=a,gr=gr,O=O)
G=.15;W,H=int(140/G),int(114/G);x=((u+70)/G).astype(int);y=((57-v)/G).astype(int);ok=(x>=0)&(x<W)&(y>=0)&(y<H);K=y[ok]*W+x[ok]
z=np.full(W*H,np.nan);z2=np.full(W*H,-9.);np.maximum.at(z2,K,h[ok]);z2=z2.reshape(H,W)
for _ in range(2):
    m=z2<-5;n=np.max([np.roll(z2,s_,ax) for ax in(0,1) for s_ in(1,-1)],0);z2=np.where(m,n,z2)
np.save(D+"/work/dsm.npy",z2)
gy,gx=np.gradient(z2,G);sh=(1+(gx*.7+gy*.7))/np.sqrt(1+gx**2+gy**2)/1.6
png(D+"/work/shade.png",(ramp(z2/28)*(.35+.65*sh.clip(0,1))[...,None]).astype(np.uint8))
print("shape",z2.shape,"top",np.percentile(h[abs(u)<60],[90,99,99.9,100]))
# 対称の軸：左右を重ねた高さの差が一番小さい所
b=np.load(D+"/work/b.npz");u,v,h=b["u"],b["v"],b["h"]
k=(h>8)&(h<23)&(abs(v)<45)&(abs(u)<64);U,V,Hh=u[k],v[k],h[k]
def grid(U,V,Hh,G=.25,W=140,H=100):
    x=((U+70)/G).astype(int);y=((V+50)/G).astype(int);K=y*int(W/G)+x;n=np.bincount(K,minlength=int(W/G)*int(H/G));s=np.bincount(K,Hh,minlength=n.size)
    with np.errstate(all="ignore"):return (s/n).reshape(int(H/G),-1)
b0=None
for c in np.arange(-3,0,.05):
    A=grid(U-c,V,Hh);d=np.abs(A-A[:,::-1]);m=np.nanmedian(d);r=np.nanmean(np.minimum(d,1));
    if b0 is None or r<b0[0]:b0=(r,c,m)
print("axis",b0);c=b0[1];np.save(D+"/work/axis.npy",c)
