# 東京 23 区の木（点群から）→ 建物の束の層 trees（2026-12-24〜25）

街路樹・公園の木を、東京都デジタルツインの区部点群 2024（CC BY 4.0）から 1 本ずつ取り出し、**建物の束の 4 つ目の層 `trees`**（buildings・buildings3d・bridges3d と同じ N12 のタイル）に入れる。
層の中身は EqualTiles の SPEC.md 5 節「Trees」：点（MultiPoint）・extent 4096・同じ `kind`（0 針葉樹・1 広葉樹）`h`（樹高 m・0.25 m 刻み）`d`（樹冠の直径 m・0.5 m 刻み）の木を 1 つの地物に。`ground`＝足元の標高 m（段 9 の標高から 0.5 m 刻み＝建物と同じ）を点の順にカンマでつないだ文字列（木ごとの値・鍵に入れると地物が割れて解いたタイルが 2.7 倍になったため）。描き手は ground があれば標高の束を引かずにそこへ立てる（無い木は前どおり標高の束から）。

描き方（ortho-core・globe）：束に層 `trees` があれば URL なしで描く。z18 から・傾き 0 では出さない。出す・出さないはオプション（`map.setTrees`・unmap-equaltiles の 🌳 ボタン・`?trees=0`）で、境（切り替え・z18・傾き 0）は 0.3 秒のフェード。試しに別の束で読むなら `?treetiles=<束>`。

今の R2：建物の差し替えの束 `buildings-patch/`（2026-12-25 から木入り・172 万本）。
**面 1 の差し替えを作り直す時は、木入りの今の束を --prev にする**（木が落ちないか確かめる）。

1. `scan.py`：図郭の名前を HEAD で調べて一覧（S3 の一覧は閉じている）。
2. `run.py 2024 <並列>`：図郭ごとに LAS を落として `sheet.py`（地面と建物を抜き、地面から 0.5 m 以上の植生の点 → 樹冠の高さを σ1.5 でぼかす → 山と分水嶺で 1 本ずつ・幅 14 m 超の塊は約 9 m おきに分ける）→ JSONL。5,663 図郭・約 100 分（16 並列）。
3. `bld-pack.py`：OSM の建物の足形を npz に。`finish.py <木の JSONL,…> <出力> <線路 geojsonseq> <高架の道 geojsonseq>` で外す物：
   - 足形の内側（OSM＋地図が描く地理院の建物＝`gbld-*.npz`）・建物の 3 m 以内の 28 m 超（壁の拾い物）
   - 点の密度（地面 2 m 超の点/m²）が `SPARSE`（既定 25）未満＝信号・街灯・架線
   - 線路の中心から 3.5 m（高架は 8 m）・高架の道の上（幹線 6／他 4／歩道橋 2 m）
   - 環境変数 `BRIDGES`＝地図が描く高架（bridges3d）の外形 npz の内側・`RAILAREA`＝landuse=railway の内側・`ROADS`＝道と線路から 10 m 以内の 15 m 未満の針葉樹（歩道は除く）
   - 針葉樹の形は、分けていない細い木（幅÷高さ < 0.3）だけ
4. `bake-osm-trees.mjs --order=12 --ground-dem=<標高の束の置き場>`（HPX_AUTHALIC=1）→ `pack-healpix-pmtiles.mjs --mlt`＝木だけの束。
5. 皇居など点群の白抜き：`kokyo-photo/`（地理院の写真から樹冠を取り、高さは点群の同じ幅の木から引く）の出力を `finish.py` の入力に足す。
6. `add-trees-patch.mjs --live=<面 1> --prev=<今の buildings-patch> --trees=<4 の束> --out=<置き場>`：木のある升だけ「今の升＋層 trees」を差し替えの束に入れる（目録の layers・replaces に trees）。--prev に木を混ぜた後の束を渡すと、前の木を外して新しい木に替える。

## 別の街を足す（静岡・2026-12-26）

`add-trees-patch.mjs --keep=1` は、--prev の木を残して --trees の木がある升だけ足す（付けないと前の街の木が全部消える）。--live には升を `{ix}-{iy}.mlt` で取り出した置き場も渡せる。
静岡（駿府城公園・城北公園とその間の街・7,294 本）は VIRTUAL SHIZUOKA 2021（CC BY 4.0・LAS は EPSG:6676・約 80 点/m²）から `sheet.py` で取り、`finish.py` を `SPARSE=25` で通した後、公園（OSM leisure=park）の外は同じ年の航空写真で樹冠が緑の物だけを残した（地図に無い家の屋根の誤読を外すため）。
