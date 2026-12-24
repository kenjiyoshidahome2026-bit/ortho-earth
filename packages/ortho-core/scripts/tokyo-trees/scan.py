# 東京都の範囲の図郭（地図情報レベル 500）を総当たりで HEAD して、点群のある図郭と年（区部 2024・多摩 2023）を一覧にする
import concurrent.futures as cf, urllib.request, json
from pyproj import Transformer
t=Transformer.from_crs(4326,6677,always_xy=True)
e0,n0=t.transform(138.93,35.49); e1,n1=t.transform(139.93,35.91)
def nm(e,n):
    r=int((300000-n)//30000); c=int((e+160000)//40000); dx=(300000-n)-r*30000; dy=(e+160000)-c*40000
    r5=int(dx//3000); c5=int(dy//4000); r500=int((dx-r5*3000)//300); c500=int((dy-c5*4000)//400)
    return f"09{chr(65+r)}{chr(65+c)}{r5}{c5}{r500}{c500}"
names=set()
e=e0
while e<e1:
    n=n0
    while n<n1: names.add(nm(e+1,n+1)); n+=300
    e+=400
names=sorted(names); print(len(names),"candidates",flush=True)
def head(s):
    for y in ("2024","2023"):
        try:
            r=urllib.request.urlopen(urllib.request.Request(f"https://gic-tokyo.s3.ap-northeast-1.amazonaws.com/{y}/dig/lp/{s}.zip",method="HEAD"),timeout=30)
            return s,y,int(r.headers.get("Content-Length",0))
        except Exception as ex: pass
    return s,None,0
out=[]
with cf.ThreadPoolExecutor(48) as ex:
    for i,(s,y,b) in enumerate(ex.map(head,names)):
        if y: out.append((s,y,b))
        if i%3000==0: print(i,len(out),flush=True)
json.dump(out,open('/tmp/tt/sheets.json','w'))
import collections; c=collections.Counter(y for _,y,_ in out); print(c, sum(b for *_,b in out)/1e9,"GB")
