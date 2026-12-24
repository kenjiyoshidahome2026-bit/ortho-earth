import zlib,struct,numpy as np
def png(p,a):
    h,w,_=a.shape;raw=np.concatenate([np.zeros((h,1),np.uint8),a.reshape(h,-1)],1).tobytes()
    c=lambda t,d:struct.pack(">I",len(d))+t+d+struct.pack(">I",zlib.crc32(t+d))
    open(p,"wb").write(b"\x89PNG\r\n\x1a\n"+c(b"IHDR",struct.pack(">IIBBBBB",w,h,8,2,0,0,0))+c(b"IDAT",zlib.compress(raw,6))+c(b"IEND",b""))
def ramp(t):
    t=np.clip(t,0,1)[...,None];K=np.array([[40,40,140],[30,150,220],[60,200,90],[250,210,50],[230,50,30]],float);i=np.clip((t*4).astype(int),0,3)[...,0];f=t*4-i[...,None];return (K[i]*(1-f)+K[i+1]*f).astype(np.uint8)
