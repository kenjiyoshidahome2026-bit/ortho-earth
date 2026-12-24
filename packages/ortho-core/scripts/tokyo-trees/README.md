# 東京 23 区の木（点群から）→ EqualTiles の木の束（2026-12-24）

街路樹・公園の木を、東京都デジタルツインの区部点群 2024（CC BY 4.0）から 1 本ずつ取り出し、木の束（層 trees・N12・MLT）にする。地図では `?trees=osm&treetiles=<束>` で描く（z18 から）。束は R2 `GIS/hpx/tokyo-trees/`（https://tiles.equaltiles.org/tokyo-trees/）。

1. `scan.py`：図郭の名前を HEAD で調べて一覧（S3 の一覧は閉じている）。
2. `run.py 2024 <並列>`：図郭ごとに LAS を落として `sheet.py`（地面と建物を抜き、地面から 0.5 m 以上の植生の点 → 樹冠の高さを σ1.5 でぼかす → 山と分水嶺で 1 本ずつ・幅 14 m 超の塊は約 9 m おきに分ける）→ JSONL。5,663 図郭・約 100 分（16 並列）。
3. `bld-pack.py`：OSM の建物の足形を npz に。`finish.py`：足形の内側の木と、建物の 3 m 以内の 28 m 超（壁の拾い物）を外す。針葉樹は分けていない細い木（幅÷高さ < 0.3）だけ。
4. `bake-osm-trees.mjs --order=12`（HPX_AUTHALIC=1）→ `pack-healpix-pmtiles.mjs --mlt`。
5. 皇居など点群の白抜き：`kokyo-photo/`（地理院の写真から樹冠を取り、高さは点群の同じ幅の木から引く）の出力を `finish.py` の入力に足す。
