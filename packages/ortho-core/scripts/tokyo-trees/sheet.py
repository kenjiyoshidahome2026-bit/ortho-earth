# 1 図郭（LAS）→ 木のてっぺん（経緯度・高さ・樹冠の直径・針葉）の行。地面＝分類 2＋地面から 30 cm 以内・建物＝足形（任意・npz の 0.5 m 格子）の中・植物＝地面から 50 cm 以上＋2 m 升の平面残差 0.2 m 超
import numpy as np, struct, sys, json, zipfile, io
from scipy import ndimage
def read(buf):
    h=buf[:375]; off=struct.unpack('<I',h[96:100])[0]; rl=struct.unpack('<H',h[105:107])[0]; n=struct.unpack('<I',h[107:111])[0]
    if n==0: return None
    sc=struct.unpack('<3d',h[131:155]); of=struct.unpack('<3d',h[155:179])
    raw=np.frombuffer(buf,dtype=np.uint8,count=n*rl,offset=off).reshape(n,rl)
    g=lambda a,b,t: raw[:,a:b].copy().view(t).ravel()
    return g(0,4,'<i4')*sc[0]+of[0], g(4,8,'<i4')*sc[1]+of[1], g(8,12,'<i4')*sc[2]+of[2], raw[:,15]
def trees(x,y,z,cls,bmask=None,SIG=1.5):
    x0,y0=np.floor(x.min()),np.floor(y.min()); W=int(x.max()-x0)+1; H=int(y.max()-y0)+1
    ix=(x-x0).astype(np.int32); iy=(y-y0).astype(np.int32)
    g=cls==2; Gm=np.full((H,W),np.inf); np.minimum.at(Gm,(iy[g],ix[g]),z[g])
    if not np.isfinite(Gm).any(): return []
    miss=~np.isfinite(Gm); idx=ndimage.distance_transform_edt(miss,return_distances=False,return_indices=True); Gf=Gm[tuple(idx)]
    hag=z-Gf[iy,ix]
    c=(cls!=2)&(hag>0.5)&(hag<40)
    if bmask is not None: c&=~bmask(x,y)
    ci=np.nonzero(c)[0]
    if len(ci)==0: return []
    # 2 m 升の平面の残差（和だけで最小二乗）
    cx=((x[ci]-x0)/2).astype(np.int64); cy=((y[ci]-y0)/2).astype(np.int64); k=cy*(W//2+2)+cx
    u,inv=np.unique(k,return_inverse=True); X=x[ci]-x0-cx*2; Y=y[ci]-y0-cy*2; Z=z[ci]
    S=lambda v: np.bincount(inv,v,len(u))
    n=S(np.ones(len(ci))); sx=S(X); sy=S(Y); sz=S(Z); sxx=S(X*X); syy=S(Y*Y); sxy=S(X*Y); sxz=S(X*Z); syz=S(Y*Z); szz=S(Z*Z)
    A=np.stack([np.stack([sxx,sxy,sx],-1),np.stack([sxy,syy,sy],-1),np.stack([sx,sy,n],-1)],-2)+np.eye(3)*1e-6
    bvec=np.stack([sxz,syz,sz],-1); co=np.linalg.solve(A,bvec[...,None])[...,0]
    a,b,d=co[:,0],co[:,1],co[:,2]
    rss=szz-2*(a*sxz+b*syz+d*sz)+a*a*sxx+b*b*syy+d*d*n+2*(a*b*sxy+a*d*sx+b*d*sy)
    rough=np.sqrt(np.maximum(rss,0)/np.maximum(n,1)); ok=(n>=6)&(rough>0.2)
    ti=ci[ok[inv]]
    if len(ti)==0: return []
    CH=np.zeros((H,W)); np.maximum.at(CH,(iy[ti],ix[ti]),hag[ti])
    CH=ndimage.grey_closing(CH,size=3); CHs=ndimage.gaussian_filter(CH,SIG); mask=CHs>2.0
    peaks=np.zeros_like(mask)
    for win,lo,hi in [(5,2,8),(7,8,14),(11,14,99)]:
        mx=ndimage.maximum_filter(CHs,size=win); peaks|=(CHs==mx)&(CHs>=lo)&(CHs<hi)&mask
    lab,nn=ndimage.label(peaks)
    if nn==0: return []
    inv8=(255-np.clip(CHs*255/max(1,CHs.max()),0,255)).astype(np.uint8)
    mk=lab.astype(np.int32); mk[~mask]=-1
    ws=ndimage.watershed_ift(inv8,mk); ws[~mask]=0
    ids=np.arange(1,nn+1); area=ndimage.sum(np.ones_like(ws),ws,ids); hmax=ndimage.maximum(CH,ws,ids)
    pyx=np.array(ndimage.center_of_mass(peaks,lab,ids)).reshape(-1,2)
    keep=(area>=3)&(hmax>2.0); dd=2*np.sqrt(area/np.pi)
    out=[]
    # 大きすぎる樹冠（並木や森で樹冠がつながった塊）は、中を約 SPLIT m おきの木に分ける（遠い点から順に選ぶ・高さはその点の近く 3 m の最大）
    SPLIT=9.0; DMAX=14.0
    big=set(j for j in np.nonzero(keep)[0] if dd[j]>DMAX)
    if big:
        objs=ndimage.find_objects(ws)
    for j in np.nonzero(keep)[0]:
        if j not in big: out.append((x0+pyx[j,1]+0.5,y0+pyx[j,0]+0.5,float(hmax[j]),float(dd[j]),bool(dd[j]/hmax[j]<0.45))); continue
        sl=objs[j]; m=ws[sl]==(j+1); yy,xx=np.nonzero(m); yy=yy+sl[0].start; xx=xx+sl[1].start
        if len(yy)>40000: st=len(yy)//40000+1; yy=yy[::st]; xx=xx[::st]
        P=np.stack([xx,yy],1).astype(float); c0=int(np.argmax(CH[yy,xx])); sel=[c0]; dmin=np.hypot(*(P-P[c0]).T)
        while dmin.max()>SPLIT*0.9:
            k=int(np.argmax(dmin)); sel.append(k); dmin=np.minimum(dmin,np.hypot(*(P-P[k]).T))
        lab2=np.argmin(np.stack([np.hypot(*(P-P[k]).T) for k in sel]),0)
        for q,k in enumerate(sel):
            pts=P[lab2==q]; cx,cy=pts.mean(0); h=float(CH[yy[lab2==q],xx[lab2==q]].max()); d=2*np.sqrt(len(pts)*(len(m.ravel()) and 1)/np.pi)
            if h<2: continue
            out.append((x0+cx+0.5,y0+cy+0.5,h,min(DMAX,float(d)),False))
    # 点の密度（樹冠の円の中の地面から 2 m 超の点／m²）＝信号・街灯・架線・柱は約 2〜20、木は 30 以上（Kenji 2026-12-25「信号等の誤読」）
    if out:
        from scipy.spatial import cKDTree
        v=(cls!=2)&(hag>2); kt=cKDTree(np.c_[x[v],y[v]])
        P=np.array([[o[0],o[1]] for o in out]); R=np.array([max(1.5,o[3]/2) for o in out])
        cnt=np.array([len(kt.query_ball_point(p,r)) for p,r in zip(P,R)])
        out=[o+(float(c/(np.pi*r*r)),) for o,c,r in zip(out,cnt,R)]
    return out
if __name__=='__main__':
    import time; t=time.time()
    zf=zipfile.ZipFile(sys.argv[1]); nm=[n for n in zf.namelist() if n.lower().endswith('.las')][0]; buf=zf.read(nm); t1=time.time()
    r=read(buf); t2=time.time(); T=trees(*r); t3=time.time()
    print(len(r[0]),"pts",len(T),"trees",f"unzip {t1-t:.1f} read {t2-t1:.1f} trees {t3-t2:.1f}s")
