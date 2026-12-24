# 図郭を並べて落とし→木を取り出し→元は持たない（メモリの上だけ）。結果は図郭ごとに 1 行（再開できる）
import json, sys, os, multiprocessing as mp, urllib.request, zipfile, io, time
sys.path.insert(0,'/tmp/tt'); import sheet
from pyproj import Transformer
YEAR=sys.argv[1]; OUT=f'/tmp/tt/trees-{YEAR}.jsonl'
done=set()
if os.path.exists(OUT):
    for l in open(OUT): done.add(json.loads(l)['s'])
todo=[s for s in json.load(open('/tmp/tt/sheets.json')) if s[1]==YEAR and s[0] not in done]
def work(s):
    T=Transformer.from_crs(6677,4326,always_xy=True)
    for k in range(4):
        try:
            b=urllib.request.urlopen(f"https://gic-tokyo.s3.ap-northeast-1.amazonaws.com/{s[1]}/dig/lp/{s[0]}.zip",timeout=600).read(); break
        except Exception as e: time.sleep(5*(k+1)); b=None
    if b is None: return {'s':s[0],'err':'download'}
    try:
        zf=zipfile.ZipFile(io.BytesIO(b)); nm=[n for n in zf.namelist() if n.lower().endswith('.las')]
        out=[]
        for n in nm:
            r=sheet.read(zf.read(n))
            if r is None: continue
            for x,y,h,d,con,fd in sheet.trees(*r):
                lo,la=T.transform(x,y); out.append([round(lo,7),round(la,7),round(h,1),round(d,1),int(con),round(fd,1)])
        return {'s':s[0],'t':out}
    except Exception as e: return {'s':s[0],'err':repr(e)[:200]}
if __name__=='__main__':
    t=time.time(); n=0; nt=0
    with mp.Pool(int(sys.argv[2]) if len(sys.argv)>2 else 6, maxtasksperchild=50) as p, open(OUT,'a') as f:
        for r in p.imap_unordered(work,todo):
            f.write(json.dumps(r)+"\n"); f.flush(); n+=1; nt+=len(r.get('t',[]))
            if n%100==0: print(n,len(todo),nt,round(time.time()-t),"s",flush=True)
    print("done",n,nt,round(time.time()-t),"s")
