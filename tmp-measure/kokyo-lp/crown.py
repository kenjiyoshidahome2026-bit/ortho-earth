# 外苑の木：樹冠の高さの絵（1 m）→ てっぺん（高さに応じた窓）→ 流域で樹冠を分け、本ごとに 直径・高さ・形（細長い＝針葉）
import numpy as np, sys, json
sys.argv=['x','/tmp/kk/bld-osm.geojsonl']
exec(open('/tmp/kk/sel2.py').read().split("# (A)")[0])
SIG=float(__import__('os').environ.get('SIG','1.5'))
CH=np.zeros((H,W)); np.maximum.at(CH,(iy[ti],ix[ti]),hag[ti])
CH=ndimage.grey_closing(CH,size=3)            # 点の抜けを埋める
CHs=ndimage.gaussian_filter(CH,SIG)
mask=CHs>2.0
# 高さに応じた窓：低い木 5 m・高い木 11 m
peaks=np.zeros_like(mask)
for win,lo,hi in [(5,2,8),(7,8,14),(11,14,99)]:
    mx=ndimage.maximum_filter(CHs,size=win); peaks|=(CHs==mx)&(CHs>=lo)&(CHs<hi)&mask
lab,n=ndimage.label(peaks)
inv=(255-np.clip(CHs*255/max(1,CHs.max()),0,255)).astype(np.uint8)
mk=lab.astype(np.int32); mk[~mask]=-1
ws=ndimage.watershed_ift(inv,mk); ws[~mask]=0
ids=np.arange(1,n+1)
area=ndimage.sum(np.ones_like(ws),ws,ids); hmax=ndimage.maximum(CH,ws,ids)
cy,cx=np.array(ndimage.center_of_mass(peaks,lab,ids)).T
keep=(area>=3)&(hmax>2.0)
d=2*np.sqrt(area/np.pi)
kind=np.where(d/hmax<0.45,0,1)   # 細長い＝針葉樹の円錐で描く
out=open('/tmp/kk/tops3.geojsonl','w'); k=0
for j in np.nonzero(keep)[0]:
    lo,la=T.transform(x0+cx[j]+0.5,y0+cy[j]+0.5)
    p={"natural":"tree","height":str(round(float(hmax[j]),1)),"diameter_crown":str(round(float(d[j]),1))}
    if kind[j]==0: p["leaf_type"]="needleleaved"
    out.write(json.dumps({"type":"Feature","geometry":{"type":"Point","coordinates":[lo,la]},"properties":p})+"\n"); k+=1
print("SIG",SIG,"trees",k,"conifer",int((kind[keep]==0).sum()),"d med",np.median(d[keep]).round(1),"h med",np.median(hmax[keep]).round(1),"d/h med",np.median((d/hmax)[keep]).round(2))
np.save('/tmp/kk/ws.npy',ws); np.save('/tmp/kk/chs.npy',CHs)
