import sys; sys.path.insert(0,'/tmp/kp')
import numpy as np, json; from geo import *
from scipy import ndimage as ndi
z=np.load('/tmp/kp/det-'+sys.argv[1]+'.npz'); T=np.load('/tmp/kp/lp2.npy'); Tin=np.load('/tmp/kp/lp-incanopy.npy')
tree=z['tree']; PX=0.788
lc,lr=ll2px(T[:,0],T[:,1],2); ok=(lc>=0)&(lr>=0)&(lc<3584)&(lr<3584)
occ=np.zeros(tree.shape,bool); occ[lr[ok].astype(int),lc[ok].astype(int)]=1
far=ndi.distance_transform_edt(~occ)*PX>25
cand=tree&far
lab,n=ndi.label(ndi.binary_closing(cand,iterations=6)); sz=ndi.sum(cand,lab,range(1,n+1))*PX*PX
keep=np.isin(lab,1+np.where(sz>=1e4)[0])
mask=keep&tree
cx,cy,d=z['cx'],z['cy'],z['d']
sel=mask[cy.astype(int),cx.astype(int)]
print('masked canopy ha',mask.sum()*PX*PX/1e4,'trees',sel.sum())
rng=np.random.default_rng(7)
du=np.clip(d[sel]*0.85,2,14)
bins=[0,3,5,7,9,11,14.01]
h=np.zeros(len(du)); kind=np.zeros(len(du),int)
con=Tin[:,3]/Tin[:,2]<0.3
for a,b in zip(bins[:-1],bins[1:]):
  mm=(du>=a)&(du<b); pool=(Tin[:,3]>=a)&(Tin[:,3]<b)
  # drop the >28 m tail (rooftop / building-adjacent noise)
  hp=Tin[pool,2]; cp=con[pool]; g=hp<=28; hp,cp=hp[g],cp[g]
  j=rng.integers(0,len(hp),mm.sum()); h[mm]=hp[j]; kind[mm]=cp[j]
lon,lat=px2ll(cx[sel],cy[sel],2)
np.savez('/tmp/kp/photo-trees.npz',lon=lon,lat=lat,h=h,d=du,kind=kind,mask=mask)
print('h pct',np.percentile(h,[10,50,90]).round(1),'d pct',np.percentile(du,[10,50,90]).round(1),'conifer',kind.mean().round(2))
