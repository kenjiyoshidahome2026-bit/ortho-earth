# lidar-buildings.py が「もう形がある」として残した棟のうち、屋根が 1 つの高さだけの箱を拾う（--force=1 で組み直す足形にする）
#   python3 flat-boxes.py <now.json> <入れ替えた棟.replaced.json> <out.json> <x0> <x1> <y0> <y1> [--min=120] [--skip=升:番号,…]
import json,sys,numpy as np
from pyproj import Transformer
a=[s for s in sys.argv[1:] if not s.startswith("--")];opt=dict(s[2:].split("=",1) for s in sys.argv[1:] if s.startswith("--"))
NOW,REP,OUT=a[:3];x0,x1,y0,y1=map(float,a[3:7]);MIN=float(opt.get("min",120));EDGE=6
skip={tuple(s.split(":")) for s in opt.get("skip","").split(",") if s};done={tuple(r) for r in json.load(open(REP))}
t=Transformer.from_crs(6668,6677,always_xy=True);out=[]
for b in json.load(open(NOW)):
    if b["layer"]!="buildings3d" or (b["tile"],b["layer"],b["i"]) in done or (b["tile"],str(b["i"])) in skip:continue
    p=np.array(b["p"]);x,y=t.transform(p[:,0],p[:,1])
    if x.min()<x0+EDGE or x.max()>x1-EDGE or y.min()<y0+EDGE or y.max()>y1-EDGE:continue
    T=np.array(b["tris"]).reshape(-1,3);zz=np.array(b["z"])[T].mean(1)
    A=abs((x[T[:,1]]-x[T[:,0]])*(y[T[:,2]]-y[T[:,0]])-(x[T[:,2]]-x[T[:,0]])*(y[T[:,1]]-y[T[:,0]]))/2;m=(A>.05)&(zz>1.5)
    if A[m].sum()<MIN:continue
    o=np.argsort(zz[m]);c=np.cumsum(A[m][o])/A[m].sum();lo,hi=(zz[m][o][np.searchsorted(c,f)] for f in(.05,.95))
    if hi-lo<1.5:out.append(b)
json.dump(out,open(OUT,"w"));print("箱",len(out))
