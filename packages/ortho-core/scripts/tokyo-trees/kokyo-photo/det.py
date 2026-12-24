import sys; sys.path.insert(0,'/tmp/kp')
import numpy as np
from scipy import ndimage as ndi
from skimage.segmentation import watershed
from skimage.feature import peak_local_max
from geo import *
PX=0.394*2  # half-res px (m)
def detect(S, minsep=2.5, sig=1.2, exg_t=0.04, sd_t=6.0):
  S=S.astype(np.float32); R,G,B=S[...,0],S[...,1],S[...,2]
  L=S.mean(-1); exg=(2*G-R-B)/(R+G+B+1)
  veg=exg>exg_t
  veg=ndi.binary_closing(veg,iterations=2); veg=ndi.binary_opening(veg,iterations=1)
  sd=np.sqrt(np.maximum(ndi.uniform_filter(L*L,5)-ndi.uniform_filter(L,5)**2,0))
  tex=ndi.uniform_filter(sd,9)
  tree=veg&(tex>sd_t)
  tree=ndi.binary_opening(tree,iterations=2)
  lab,n=ndi.label(tree); sz=ndi.sum(tree,lab,range(1,n+1))
  tree=np.isin(lab,1+np.where(sz*PX*PX>=6)[0])
  Ls=ndi.gaussian_filter(L,sig/PX)
  pk=peak_local_max(np.where(tree,Ls,0),min_distance=int(minsep/PX),labels=tree.astype(int),exclude_border=False)
  mk=np.zeros(L.shape,int); mk[pk[:,0],pk[:,1]]=np.arange(1,len(pk)+1)
  ws=watershed(-Ls,mk,mask=tree)
  area=ndi.sum(np.ones_like(ws),ws,range(1,len(pk)+1))*PX*PX
  d=2*np.sqrt(area/np.pi)
  # crown centre = region centroid
  cy,cx=np.array(ndi.center_of_mass(np.ones_like(ws),ws,range(1,len(pk)+1))).T
  bright=ndi.mean(S[...,1]-S[...,0],ws,range(1,len(pk)+1))
  return cx,cy,d,tree,ws,bright
