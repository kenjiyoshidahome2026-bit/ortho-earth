# LoD2 スタジオ

地図で EqualTiles の Norder 12 のタイルを選び、その 1 枚の建物を 3D で見て、LoD2 に直し、保存先に戻す手元のアプリです。世界のどのタイルでも開けます。ortho-earth v3 のアプリとして、`unmap-equaltiles` と同じ組み立て（EqualTiles の地図と標高・Equal Earth・WebGPU だけ）で動きます。WebGPU の無いブラウザでは案内を出して止まります。

## 始める

```sh
npm install
npm start -w lod2-studio        # http://127.0.0.1:5290/
```

このままでは読むだけです（R2 の公開の束を読みます）。

### 準備

- **鍵**（保存先に戻す時だけ）：`API_KEY=…` か `VITE_API_KEY=…` を書いた `.env` を `--key-file` で渡します。例：`npm start -w lod2-studio -- --key-file=~/gis-hub/apps/uploader/.env.local`
- **点群**：`python3 -m venv bake-out/lod2-studio/venv && bake-out/lod2-studio/venv/bin/pip install -r packages/bldgedit/pointcloud/requirements.txt`
- **mlt**（LoD0 を立体に替えて戻す時だけ）：`cargo install mlt --locked`

## 使い方

1. 引いた世界は Equal Earth です。行きたい所をクリックするか寄せると、EqualTiles の地図に替わります。升をクリックするとタイルが開きます。青は差し替えの束にあるタイル、緑は編集中のタイルです。
2. 3D では LoD0 が青灰、LoD1 が橙、LoD2 が白、LoD3 が紫、屋上などの部品が茶、編集した建物が緑です。
3. 直し方は 3 つあります。
   - **点群から**：建物を選び、点群を選んで組み立てます。東京都と静岡市の一部は一覧にあります。ほかの場所は LAS／LAZ のファイルか URL と EPSG を入れます。
   - **手で**：屋根の形、高さ、面・頂点の上げ下げ、移動、輪を描いて足す。
   - **GLB で**：「GLB で書き出す」→ Blender などで直す →「GLB を読み込む」（画面に落としてもよい）。元の建物と場所に戻すには、書き出す時に独自の属性を付けます（Blender では Include → Custom Properties）。よそで作った GLB は、選んだ建物と入れ替えるか、新しい建物として置けます。
4. 「保存先に戻す」は、まず差し替えの束を手元で組み立てて建物の数を見せます。「上書きして公開する」を押すと、今の束の控えを取り、上げ、読み戻して確かめます。

編集は変えるたびに `bake-out/lod2-studio/edits/` へ保存します。控えは `backup/`、上げ終えた編集の記録は `published/` に残ります。

## 知っておくこと

- タイルは形だけを持ちます。材質と画像を残すには LoD3 にします。
- LoD は形で見分けます。平らな屋根の建物は、点群から組んでも、開き直すと LoD1 に数えます。
- **LoD3**：GLB を読み込む時に「LoD3 として扱う」を選びます。材質と画像の付いた GLB を 1 棟分として保存し、タイルには減らした形を入れます。移動・回転・足元の高さには GLB が付いて行きます。面や高さなど形を直すと GLB は外れ、LoD2 になります。公開すると GLB と目録が `buildings-lod3/` に出ます。`unmap-equaltiles` の地図は、寄るとこの GLB を読んで、タイルの減らした形と入れ替えます。
- LoD3 の古い GLB は置き場から消しません（目録からは外れます）。
- **区画と高さ**：編集も保存も Norder 12 の升が単位です。地面は EqualTiles の標高（地図と同じ束）から引きます。点群から組んだ建物、新しく置く建物は、足元をこの地面に合わせます。元からある建物の海抜は変えません（「足元を地面に合わせる」で 1 棟ずつ合わせられます）。標高を読めない時は、建物の足元の海抜をならした目安を使います。
- 屋上の部品は、下の建物の移動・回転・高さの変更に付いて動き、建物を消すと一緒に消えます。

## 引数

`--read` 読む束の根、`--write` 書く根、`--parts` 小分けの写しの根（`0` で無し）、`--key-file`、`--work` 作業場所、`--python`、`--port`。地図の束は `unmap-equaltiles` と同じ URL の引数（`?tiles=`・`?demtiles=` など）で差し替えられます。根はフォルダでも https でもよく、手元の写しで試せます：`npm start -w lod2-studio -- --read=/path/to/copy`
