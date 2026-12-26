# @ortho-earth/bldgedit

EqualTiles のタイル 1 枚の建物を、読む・見分ける・直す・戻すための部品です。画面はありません。画面は `apps/lod2-studio` にあります。

| 入口 | 中身 | 動く所 |
|---|---|---|
| `.`（`src/`） | 座標（`frame`）、LoD の見分け（`lod`）、形の編集（`mesh`・`roof`）、屋上の部品（`attach`）、GLB（`glb`）、三角形を減らす（`simplify`）、タイルの読み書き（`tile`）、編集の記録（`edits`） | ブラウザ・Node |
| `./node/store`・`./node/publish` | 束を読む（フォルダか https）、差し替えの束を組む、控えを取って上げる、読み戻す | Node（`mlt` は LoD0 を外す時だけ） |
| `./node/lidar`・`pointcloud/crop.py` | 点群から LoD2 を組む | Node・Python 3 |

- 座標は、タイルの中心を原点にした東・北・上（m）です。`EditMesh.ground` は足元の海抜です。
- LoD0 は層 `buildings`（OSM などの足形）、LoD1 は屋根が 1 つの高さの立体、LoD2 はそれ以外の立体です。地面から 2 m より上に浮いた立体（`raised`）は建物に載る部品で、LoD には数えません。
- LoD3 は形から決めず、建物ごとの GLB（`EditEntry.glb`）で持ちます。決まりは `src/lod3.ts` の頭にあります。
- 形だけで見分けるので、本当に平らな屋根の LoD2 は LoD1 と区別できません。

## GLB

```ts
import { writeGlb, readGlb, placeAtAnchor } from "@ortho-earth/bldgedit";
const bytes = writeGlb([{ id, mesh }], frame, { lon, lat, ground });   // 1 節 = 1 棟
const { anchor, parts } = readGlb(bytes);                              // parts[i].id で元の建物が分かる
const mesh = placeAtAnchor(parts[0].mesh, frame, anchor, ground);
```

原点は建物の中心の足元、単位は m、上は +Y、北は −Z です。原点の経緯度と海抜、建物の番号は `extras.equaltiles` に入ります。節の移動・回転・拡大・入れ子と `KHR_mesh_quantization` は読めます。Draco と meshopt の圧縮、外のファイルの参照は読めません。材質と画像は読みません。

## LoD3 の置き場

`<束の根>/buildings-lod3/index.json` に、1 棟ごとの GLB の場所、経緯度、足元の海抜、範囲（`bbox`）、外形（`footprint`）を並べます。GLB は `asset.extras.orthoEarth` に自分の場所を持つので、エンジンの `map.gadget.model` でそのまま置けます。地図の側は、`footprint` の中に中心があるタイルの立体を隠して入れ替えます。

点群の出どころを足す時は `pointcloud/crop.py` の `SOURCES` に 1 つ加えます。

検定：`npm test -w @ortho-earth/bldgedit`

## 広い範囲をまとめて LoD2 にする

`node/area.mjs` は、範囲（`areas/*.json`）に掛かる升を起点に近い順に並べ、LoD0 と LoD1 の棟だけを点群から組みます。置き場には書かず、`<work>/edits/<升>.json` にスタジオと同じ編集の記録を残します。

```sh
node packages/bldgedit/node/area.mjs survey --work=<作業場所>
node packages/bldgedit/node/area.mjs run --work=<作業場所> --cells=1 --python=<python3>
```

- すでに LoD2 の棟、屋上の部品が載った箱、LoD2 と重なる足形は触りません。
- 組んでも平らな箱のままの LoD1 は、元の形を残します。
- 広さや高さが元と大きく違う棟は `review/` に分け、編集には入れません。
- 途中で止めても、同じ命令で続きから動きます。
