# @ortho-earth/bldgedit

EqualTiles のタイル 1 枚の建物を、読む・見分ける・直す・戻すための部品です。画面はありません。画面は `apps/studio` にあります。

| 入口 | 中身 | 動く所 |
|---|---|---|
| `.`（`src/`） | 座標（`frame`）、LoD の見分け（`lod`）、形の編集（`mesh`・`roof`）、屋上の部品（`attach`）、升の外へ動かした物の受け渡し（`handover`）、編集の記録を 1 つのファイルで運ぶ（`pack`）、GLB（`glb`）、三角形を減らす（`simplify`）、タイルの読み書き（`tile`）、編集の記録（`edits`）、LoD のそろえ方（`level`）、2 つの版の比べ方（`diff`）、3D Tiles（`tiles3d`） | ブラウザ・Node |
| `./node/history`・`./node/export` | 升ごとの履歴、升の書き出し（MLT・3D Tiles） | Node |
| `./node/store`・`./node/publish` | 束を読む（フォルダか https）、差し替えの束を組む、控えを取って上げる、読み戻す | Node（`mlt` は LoD0 を外す時だけ） |
| `./node/surfels` | 点群の円盤の束（surfels）を升で読む、屋根を当てはめる | Node |
| `./cellops` | 升 1 つ分の、いまの形・版の比較・3D Tiles の ZIP | ブラウザ・Node |
| `./node/relay` | R2 の公開の束を手元の番地から読むための中継（読むだけ） | Node |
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

`node/outside.mjs` は、GLB を外の道具に渡して、上書きされたら知らせます。Blender は `node/open_in_blender.py` で開き、保存のたびに同じ GLB へ書き戻します。

## LoD3 の置き場

`<束の根>/buildings-lod3/index.json` に、1 棟ごとの GLB の場所、経緯度、足元の海抜、範囲（`bbox`）、外形（`footprint`）を並べます。GLB は `asset.extras.orthoEarth` に自分の場所を持つので、エンジンの `map.gadget.model` でそのまま置けます。地図の側は `@ortho-earth/bldgedit/lod3map` の `mountLod3` が、寄った時に近くの GLB を置き、`footprint` の中のタイルの立体を `map.gadget.hideBuildings` で隠します。GLB が読めない時は、タイルの形がそのまま見えます。

## 升ごとの履歴

履歴は棟ごとではなく、Norder 12 の升ごとに持ちます。`uploadPatch` が公開のたびに、直す前と後のタイルを `<束の根>/buildings-history/<npix>/<中身の名前>.mlt` に残し、`index.json` に版の行を足します。決まりは `node/history.mjs` の頭にあります。

- 棟の変化は記録しません。`diffCell` が 2 つの版を外形の重なりで比べて、変わった・分かれた・まとまった・増えた・無くなった棟を出します。
- 前の版に戻すには、編集の記録に `restore: { v, sha }` を書いて、いつもの公開に通します。その版のバイト列がそのまま入り、その上に編集を重ねることもできます。戻した事も新しい版になります。
- ほかの道具が束を変えていた時は、次の公開が気付いて `outside` の版として残します。

## 升の書き出し

`exportMlt`・`exportTileset` は、編集を当てた後の升を LoD1 か LoD2 で出します。置き場は読むだけです。

- **LoD1**：屋根のある立体を箱にします。高さは、屋根の広さで重みを付けた真ん中の値です。屋上などの部品は含めません。
- **LoD2**：いまの形のままです。LoD3 の建物は、タイルに入っている減らした形で出ます。
- **MLT**：EqualTiles の同じ升にそのまま置ける 1 枚です。木と橋も、編集を当てた形で入ります。
- **3D Tiles**：1.1 の `tileset.json` と GLB です。段を 2 つ渡すと、遠くは LoD1、近くは LoD2 になります。高さは EGM96 のジオイド高を足した楕円体高です。橋など、建物以外の立体の層も入ります（`TileModel.structures`。同じ立体の形式の層なら名前を問いません）。木も簡単な形にして入れます。棟ごとの番号、種類（`kind`）、LoD、足元の標高、高さを `EXT_structural_metadata` に入れます。

## 木

`src/trees.ts` が層 `trees`（EqualTiles SPEC の木の形式）を読み書きします。編集の記録では `trees: { "trees|番号": 木 か null, "newtree|番号": 木 }` です。書く時は層を丸ごと作り直し、触らない木の値は変えません。

## 点群と Gaussian splat

タイルの形式は足しません。EqualTiles には点群の円盤の束（SPEC 7 節の `kind: "surfels"`、`surfel-block-v6`）が既にあり、読み書きは `@ortho-earth/splat/surfel-block` です。建物のタイルには混ぜず、同じ升の番地で別の束として重ねます。升のタイルに円盤や知らない札の枠が入っていても、公開と書き出しは 1 byte も変えずに残します（`tests/t-pass.mjs`）。

`./node/surfels` がこの束を升 1 つ分だけ読みます。`readCellSurfels` は升の円盤を東・北（m）・標高・分類・色で返し、`surfelLod2` は選んだ棟に屋根を当てはめます。束は読むだけで、書きません。屋根の当てはめ（`src/rooffit.ts` の `fitRoof`）は点の出どころを問わず、まばらな点に使えます。

点群の出どころを足す時は `pointcloud/crop.py` の `SOURCES` に 1 つ加えます。

検定：`npm test -w @ortho-earth/bldgedit`

## 広い範囲をまとめて LoD2 にする

`node/area.mjs` は、範囲（`areas/*.json`）に掛かる升を起点に近い順に並べ、LoD0 と LoD1 の棟だけを点群から組みます。置き場には書かず、`<work>/edits/<升>.json` にスタジオと同じ編集の記録を残します。

```sh
node packages/bldgedit/node/area.mjs survey --work=<作業場所>
node packages/bldgedit/node/area.mjs run --work=<作業場所> --cells=1 --python=<python3>
```

- 範囲に掛かる升は丸ごと組みます（保存も履歴も升が単位のため）。
- すでに LoD2 の棟、屋上の部品が載った箱、LoD2 と重なる足形や箱は触りません。
- 棟は、足元が地図の標高（EqualTiles の DEM）に着くように上下に動かします。地面からの高さは点群の実測のままです。実測の足元の海抜は `<work>/measured/` に残すので、標高を細かい物に替えた時に戻せます。
- 20 m² 未満の棟は元の形のまま残し、報告では「組めなかった棟」と分けて数えます。
- 組んでも平らな箱のままの LoD1 は、元の形を残します。
- 広さや高さが元と大きく違う棟は `review/` に分け、編集には入れません。
- `overlaps` は、組んだ棟が重なる所だけを、国土地理院ベクトルタイルの建物の足形で組み直します（点群が要るので `prune` の前に）。足形を使うのは、点群で見て足形の所に建物が建っていて、いま建っている所が 20 m² より広く消えない組だけです（地理院の足形は古い所があるため）。合わない組は、重なった棟のうち点群に合う方を残します。どちらでも家が欠ける組と、点の足りない組は、触らずに数えます。選んだ結果は組ごとに `overlap/` に残します。外した棟に載っていた屋上の部品は、載る屋根が無くなれば一緒に外します（前に直した升でもう一度動かすと、部品だけを見ます。点群は要りません）。既存の LoD2 と重なる棟は元の形に戻します。
- `strays` は、升の境で親の建物と別れた屋上の部品（建物は隣の升、部品だけこの升）を探します。`--yes` を付けると、親が元のままなら部品を親の升へ移し、親を組み直していれば部品を外します。`--merge` も付けると、部品を親の建物と 1 つの立体にまとめます（点群から組み直した棟の屋根に、もう入っている部品は外します）。全部の升の `run` と `overlaps` が済んだ後に行います。どの建物にも載らない部品は触らずに `strays-plan.json` に残します。
- `doubles` は、升の中の二重を探します。別の建物の中に完全に隠れた棟と、同じ場所にある同じ建物の片方です。`--yes` を付けると外します（点群から作った形、次に屋根の細かい方を残します）。迷う組は消さずに `doubles/` の一覧に残します。外した棟の形も同じファイルに残り、元の編集は `before-doubles/` にあります。隣の升との二重と、足形だけの棟との二重は見ません。`strays` の後に行います。
- `prune --yes` は、掛かる升がすべて検査まで済んだ点群だけを控えから消します。組んだ形と記録は消しません。
- 途中で止めても、同じ命令で続きから動きます。
