import numpy as np
A=np.array([[2.68220901e-06,-2.68220901e-06],[2.80280942e-06,2.80280942e-06]]); O=np.array([1.39754333e+02,3.56648495e+01])
Ai=np.linalg.inv(A)
def ll2px(lon,lat,s=1):   # full-res px (C,R) / s
  d=np.stack([lon-O[0],lat-O[1]]); p=Ai@d; return p[0]/s,p[1]/s
def px2ll(C,R,s=1):
  d=A@np.stack([C*s,R*s]); return d[0]+O[0],d[1]+O[1]
