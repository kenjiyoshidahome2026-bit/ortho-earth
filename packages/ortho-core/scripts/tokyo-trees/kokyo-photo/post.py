# gen.py の後：高さを近く 10 m の木とならす（0.6 平均＋0.4 自分）→ 明るい銅屋根（L>140）と堀（B≥G−3）を外す → kokyo-photo.jsonl（finish.py が読む図郭の形）
import sys; sys.path.insert(0,'/tmp/kp')
import numpy as np, json; from geo import *
from scipy.spatial import cKDTree
from scipy import ndimage as ndi
z=np.load('/tmp/kp/photo-trees.npz'); lon,lat,h,d=z['lon'],z['lat'],z['h'],z['d']
xy=np.c_[(lon-139.75)*90400,(lat-35.68)*111000]
nb=cKDTree(xy).query_ball_point(xy,10); h=0.6*np.array([h[i].mean() for i in nb])+0.4*h
S=np.load('/tmp/kp/half.npy').astype(np.float32); c,r=ll2px(lon,lat,2)
F=np.stack([ndi.uniform_filter(S[...,k],5) for k in range(3)],-1); f=F[r.astype(int),c.astype(int)]
k=(f.mean(1)<=140)&(f[:,2]<f[:,1]-3)
with open('/tmp/kp/kokyo-photo.jsonl','w') as fo:
  fo.write(json.dumps({"s":"photo-kokyo","t":[[round(float(a),7),round(float(b),7),round(float(e),1),round(float(g),1),0] for a,b,e,g in zip(lon[k],lat[k],h[k],d[k])]})+"\n")
