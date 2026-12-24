# 地上の線路（osmium で取り出した geojsonseq：railway=rail|light_rail|subway|monorail|tram|narrow_gauge|funicular・tunnel/location=underground を除いた物）
# → finish.py の第 3 引数（pickle）。地下鉄は高架（bridge）だけ・layer < 0 も外す（大通りの下の地下鉄で街路樹を消さない）。座標は東京の近くの m（経度×90400・緯度×111000）
import json, sys, pickle, numpy as np, shapely
L=[]
for l in open(sys.argv[1]):
    o=json.loads(l); p=o['properties']; g=o['geometry']
    if p.get('railway')=='subway' and p.get('bridge') in (None,'no'): continue
    try:
        if int(p.get('layer','0'))<0: continue
    except ValueError: pass
    if g['type']!='LineString': continue
    c=np.array(g['coordinates']); L.append(shapely.linestrings(np.c_[c[:,0]*90400,c[:,1]*111000]))
pickle.dump(L,open(sys.argv[2],'wb')); print(len(L),"lines")
