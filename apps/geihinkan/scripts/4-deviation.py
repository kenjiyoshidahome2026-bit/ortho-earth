import sys,numpy as np
D=sys.argv[1];sys.path.insert(0,sys.argv[2]);from png import png,ramp
b=np.load(D+"/work/b.npz");u,v,h=b["u"],b["v"],b["h"];s=u-float(np.load(D+"/work/axis.npy"));Tz=np.load(D+"/work/tris.npz")
G=.1;x0,y0,I,J=-70,-52,1400,960;top=np.full((J,I),-9.)
for n in Tz.files:
    for t in Tz[n]:
        q=(t[:,:2]-(x0,y0))/G-.5;a,c,e=q;D2=(c[0]-a[0])*(e[1]-a[1])-(e[0]-a[0])*(c[1]-a[1])
        if D2<=1e-9:continue
        i0,j0=np.maximum(np.ceil(q.min(0)-1e-6),0).astype(int);i1,j1=np.floor(q.max(0)+1e-6).astype(int);i1=min(i1,I-1);j1=min(j1,J-1)
        if i1<i0 or j1<j0:continue
        X=np.arange(i0,i1+1)[None];Y=np.arange(j0,j1+1)[:,None];w1=((X-a[0])*(e[1]-a[1])-(e[0]-a[0])*(Y-a[1]))/D2;w2=((c[0]-a[0])*(Y-a[1])-(X-a[0])*(c[1]-a[1]))/D2;m=(w1>=-1e-6)&(w2>=-1e-6)&(w1+w2<=1+1e-6);z=t[0,2]+w1*(t[1,2]-t[0,2])+w2*(t[2,2]-t[0,2]);S=top[j0:j1+1,i0:i1+1];np.maximum(S,np.where(m,z,-9),out=S)
i=((s-x0)/G).astype(int);j=((v-y0)/G).astype(int);k=(i>=0)&(i<I)&(j>=0)&(j<J)&(h>13)&(h<23.2)&(np.abs(s)<63)&(v>-44.5)&(v<41);r=np.full(len(h),np.nan);r[k]=h[k]-top[j[k],i[k]];k&=top[np.clip(j,0,J-1),np.clip(i,0,I-1)]>5
a=abs(r[k]);print("points",k.sum(),"abs median",np.median(a).round(3),"p90",np.percentile(a,90).round(3),"within 5/10/30 cm",[(a<t).mean().round(3) for t in(.05,.1,.3)],"signed median",np.median(r[k]).round(3))
gy,gx=np.gradient(np.maximum(top,0),G);sh=((1+(gx*.7+gy*-.7))/np.sqrt(1+gx**2+gy**2)/1.6).clip(0,1);png(D+"/work/model.png",(ramp(top/28)*(.35+.65*sh)[...,None]).astype(np.uint8)[::-1])
