# HEALPix タイル ── 規約と段取り（2026-11-26 起案）

EqualTiles の仕様の正本は https://github.com/kenjiyoshidahome2026-bit/equaltiles （SPEC.md・HPXD.md・DATA.md・equaltiles.org）。ortho-earth はその読み手・焼き手の 1 つ（2026-12-25 Kenji「orthoEarth から EqualTiles を参照する」）。この文書は ortho-earth 側の段取りの記録。

位置づけ：メルカトルの XYZ（`tile.ts`）を**置き換えず**、全球の自前データを載せる「もう 1 つのタイル行列」として HEALPix を**足す**（本人 2026-11-26「置き換えるというより追加」）。
`docs/notes/raster-tiles.md` の残「非メルカトルのタイル行列」の答え。外来の物（地理院・PMTiles・MapLibre／Cesium の顔）はメルカトルのまま。

- 純関数：`packages/ortho-core/src/healpix.ts`（検定 `tests/healpix.mjs`＝healpy 1.20 の値と突き合わせ）
- 標高を読む：`packages/ortho-core/src/elevation/healpixread.ts`（経緯度の窓を HEALPix タイルから埋める・検定 `tests/healpix-read.mjs`）・`healpixsrc.ts`（地形のセルとして出す源・`?hpx=1`・検定 `tests/terrain-hpx.mjs`）
- 標高の焼き：`packages/ortho-core/src/elevation/healpixbake.ts`（検定 `tests/healpix-bake.mjs`）・`packages/ortho-core/scripts/bake-healpix-elev.mjs`
- ベクタを切る：`packages/ortho-core/src/healpixvt.ts`（§5・検定 `tests/healpix-vt.mjs`）
- 本人向けの設計案＝Claude Doc「HEALPixタイルをV3の中核に据える設計案」

## 1. 規約

| 物 | 決め |
|---|---|
| 並び | NESTED。タイル（order k・番号 npix）＝ `face·4^k + interleave(ix, iy)`（ix が偶数位・iy が奇数位） |
| 角度 | φ＝東経・z＝sin(緯度)。**緯度は測地緯度のまま**（等積緯度へは直さない＝表示用。面積を数える用途は呼び手が直す） |
| 面内の座標 | 面は単位正方形・x＝ix の軸（北東へ）・y＝iy の軸（北西へ）。セルの隅＝南 (0,0)・東 (1,0)・西 (0,1)・北 (1,1) |
| タイルの画素 | 幅 W（2 の冪）・行優先・**列＝ix・行＝iy**。画素 (col,row) の中心＝ `x=(ix+(col+0.5)/W)/2^k`・`y=(iy+(row+0.5)/W)/2^k` ＝ちょうど order k+log2(W) のセル |
| 親子 | 子 i（0..3）は列 `(i&1)·W/2`・行 `(i>>1)·W/2` の象限。親＝子 4 枚の 2×2 平均 |
| 鍵 | `hpxId`＝HEALPix の UNIQ（`4·4^k + npix`）＝ order を跨いで一意（メルカトルの `tileId` に当たる） |
| 置き場 | HiPS と同じ `Norder{k}/Dir{⌊npix/10000⌋·10000}/Npix{npix}.{ext}` ＋ `properties` |
| 縁 | ファイルには重なりを焼かない（画素＝セルの 1 対 1 を保つ）。継ぎ目は読む側が隣の 1 画素を借りる（`hpxWrap`・`hpxNeighbors`） |

タイルの大きさの目安（幅 512）：1 画素＝58.6°/(512·2^k)。Norder k はメルカトルの z ≒ k+2.6（赤道・同じ画素数のタイル）。

### タイルの中の座標＝V3 の方式（仮決め・本人 2026-11-27）

タイルの中の座標は、HEALPix の平面（Calabretta & Roukema）を 45° 回して、基底の面と子のセルが軸に平行な正方形になる**面ごとの (x, y)** に統一する
（＝上の表の「面内の座標」「タイルの画素」そのもの＝列が x・行が y・行 0 が南の隅の側）。階層と置き場は HEALPix NESTED・HiPS のまま。
画素の向きは公式 HiPS（hipsgen・Aladin Lite）には**そろえない**（照合もしない）＝標高も、先々の画像・ベクタ（OSM を同じ座標で切る）も、この向きで揃える。
今の標高タイル（2026-11-27 の焼き）は最初からこの向き＝作り直しは要らない。縁の重ね（隣の 1 画素を焼き込む等）は必要になった時に足してよい（今は無し）。

### 緯度の版＝geodetic と authalic（2026-12-08・本人「真の等積にしよう。楕円体が宇宙との違い」）

HEALPix は球の上の等面積。地球は楕円体（WGS84）なので、z＝sin(測地緯度) のまま使うとセルの面積は赤道と極で 1.35% 違う（極が大きい）。
z＝sin(等積緯度 ξ)・sin ξ＝q(φ)/q_p（q(φ)＝(1−e²)[sinφ/(1−e² sin²φ)＋atanh(e sinφ)/e]）にすると、楕円体の上で全部のセルが同じ面積になる（楕円体の表面積 ÷ 12·4^k）。

- 版は 2 つ：`geodetic`（2026-12-07 までに焼いた束）と `authalic`。束の目録（index.json）の `lat` がその束の版（無ければ geodetic）。
- 版が違う束は読み口（checkHpxVtIndex・checkHpxDemIndex）が止める＝混ぜると中緯度で最大 0.128°（14 km）ずれる。
- 中身の種類は目録の `kind`（SPEC 7 節・2026-12-23）：無し＝ベクタ・`raster-dem`＝標高・`raster`＝画像・`surfels`＝点群の円盤（外の人の束）。ベクタの読み口は `kind` のある束を断る（`HpxKindError`）。足しの束なら無い物として読み飛ばす＝取り直さない。
- 版はプロセスに 1 つ（`packages/ortho-core/src/healpix.ts`）：組む時の定数 `__HPX_AUTHALIC__`（vite の define）＞ 環境変数 `HPX_AUTHALIC=1`（焼き器）＞ 既定 geodetic。
  焼く：`HPX_AUTHALIC=1 node packages/ortho-core/scripts/bake-healpix-osm.mjs …`（束ねる・分ける・差を取る台本も同じ変数を付ける＝目録の lat と突き合わせる）。
  見る：`HPX_AUTHALIC=1 npm run dev -w unmap-equaltiles` ＋ `?tiles=`・`?demtiles=` などで新しい束を指す。
- 経緯度を受ける・返す関数の緯度はいつも測地緯度。版で変わるのは z との行き来（hpxLatToZ・hpxZToLat）と、式を自前で持つ所が通す hpxLat（面を決め打ちにした写し・地面のタイルの写し・シェーダ）。
- 実装は sin の級数 4 項（定義の式との差 1 µm 未満・極の際で桁が落ちない・WGSL へ同じ式で写せる）。検定＝`tests/healpix-authalic.mjs`（セルの面積が 10⁻¹¹ まで同じ）。
- 楕円体（`packages/ortho-core/src/ellipsoid.ts`・プロセスに 1 つ・`ORTHO_ELLIPSOID`）：WGS84（既定）・GRS80（差 0.07 mm＝同じ束を読める）・**MOON＝月の球**（半径 1737.4 km・扁平率 0・2026-12-21・Kenji「WGS84／GRS80 を作っているので、球体も持たせる」）。
  球では等積緯度＝測地緯度（級数の係数は全部 0）＝月の束は `lat: "authalic"`・`ellipsoid: "MOON"` と書く。読み口は目録の `ellipsoid` の天体も突き合わせる（地球の頁は月の束を読まない・逆も＝`hpxLatMismatch`）。
  月の頁は `ORTHO_ELLIPSOID=MOON`（vite なら `__ORTHO_ELLIPSOID__`）で組む。地球と月を同じ頁で描くには、楕円体を束ごとに持つ作りが別に要る（まだ）。
- 本番の切り替え＝全部の束（基図・建物・標高・PLATEAU・地理院）を authalic で焼き直して別の置き場に揃えてから、既定の版と置き場を 1 つの PR で替える。前の版は残す。

## 2. 標高タイル（大元＝R90〜R10）

本人裁定（2026-11-26）：**大元は R90〜R10 をベースにする**＝今の地形（`terrain.ts`）と同じ値の系列から焼く。

| 段 | 大元 | 1 画素 | 枚数 |
|---|---|---|---|
| Norder 0〜2 | R90（8 枚・2700²＝0.033°） | 0.115°〜0.029° | 12＋48＋192 |
| Norder 3〜5 | R10（648 枚・2400²＝0.0042°・日本域は GEBCO＋DEM10B） | 0.014°〜0.0036° | 768＋3,072＋12,288 |

- 各系列の最も細かい order（2 と 5）を大元からバイリニアで標本化し、その上の order は 2×2 平均で積む。
- 標本化は全球の画素格子で行う（画素中心の規約＝`elevation.ts` と同じ `gx = u·w − 0.5`・経度は 180° で巻く・緯度は極でクランプ）＝大元のセルの境で継ぎ目が出ない。
- GEBCO の R10 は高緯度で経度方向を間引いてある（南端の緯度が ±80° 以遠＝400×2400・±70°＝800・±60°＝1200・±50°＝1600・`apps/uploader/src/terrain/gebco.ts` の shrink）。
  画素 i は間引く前の画素 i·k の位置の値（左寄せ）＝焼き手は帯ごとの幅と位置で引く（`gebcoR10Width`・2026-11-27 に Mac の本焼きで判明）。
- 値は大元のまま（海底の負値も通す・0 へ寄せない）。丸めて捨てるのは消費側。
- 中身は altpbf（Int16・行優先）。名前＝`H{order 2 桁}P{npix}`・`lng`/`lat`/`range` は 0（経緯度のセルでない印）。
- Norder 2（R90 由来）と Norder 3（R10 由来）の間は値の系列が変わる＝今の R90／R10 の切り替え（z5.5）と同じ性質。

```
node packages/ortho-core/scripts/bake-healpix-elev.mjs --src R90 --order 2 --min-order 0
node packages/ortho-core/scripts/bake-healpix-elev.mjs --src R10 --order 5 --min-order 3    # --resume で続きから
```

目で確かめる＝`node packages/ortho-core/scripts/hpx-elev-preview.mjs --order 5 --bbox 128,30,146,46 --width 2400`（正距円筒の段彩 PNG・`--grid` でタイルの境）。

出力は `bake-out/hpx/elev/`（gitignore）。置き場＝bucket の `GIS/hpx/elev/`（焼きの出力と同じパス＝`Norder{k}/Dir{d}/Npix{n}.altpbf`・`properties`・`index.json`）。
上げるのは uploader のボタン「HEALPix の標高タイル（bake-out/hpx/elev）→ GIS/hpx/elev」（24 本並べる・途中で閉じても続きから・`index.json` は最後）。

## 3. 段取り

1. 規約 ── この文書（タイルの中の座標は V3 の方式として仮決め・HiPS の画素の向きにはそろえない）。
2. 純関数と検定 ── 済。
3. 焼き手 ── 済（合成の大元で検定・試作の Python 版 `make_tiles.py` と同じ入力で画素が一致＝差は丸めの 1）。本物の R90 は Mac で焼けた（252 枚・14 秒・2026-11-27）。R10 も焼けた（16,128 枚・990 秒・無いセル 0）＝ Norder 0〜5 の 16,380 枚が揃った。
4. 読む側 ── 最初の読み手＝地形（本人裁定 2026-11-27「地形の大元として読む」）。`?hpx=1` の時、地形の R10 のセル（近窓・遠景層）を HEALPix タイルから埋める
   （`src/elevation/healpixsrc.ts`・`terrain.ts` の `cell10`・検定 `tests/terrain-hpx.mjs`）。描く側（アトラス・シェーダ）は経緯度の窓のまま＝GL2／WebGPU とも無変更。
   - セルの密度に合う order を選ぶ（`hpxOrderFor`）。10° のセル 1 枚の取り寄せ＝Norder 3：タイル 4〜5 枚（1.3 Mpx）・Norder 4：12 枚（3.1 Mpx）・Norder 5：36 枚（9.4 Mpx）。R10 の生タイルは 1 枚 5.76 Mpx。
   - `?hpx=1`＝HEALPix の方が軽い密度（Norder 3・4＝1 セル約 1,400 texel まで）だけ HEALPix・それより細かい窓は従来の R10。`?hpx=2`＝R10 のセル全部を HEALPix から（Norder 5 まで＝継ぎ目の目視用）。
   - 落ちる先：HEALPix に届かない（未アップロード・通信断）・外来の DEM が掛かるセル＝従来の R10。R90（全球アトラス 1 本）・R01・混成窓の R10 切り出し・近景層は従来のまま。
   - 標本化は CPU（描画ワーカー・行の束ごとに手を放す）＝1 セル 512² で約 80 ms・1024² で約 180 ms（クラウドの器の Node で計測）。実機の体感と、GPU へ移すかは目視の後に決める。
   - 画像のラスタ層の源 `scheme: "healpix"`・画素ごとに引く方式（試作）は未着手。
5. 継ぎ目と極の目視 → 広げるか（全球標高アトラス `WORLD1024_1`・極の蓋／扇の乗り換え）の判断。既定を切り替えるならそこが 3.0。
6. 全球の床（2026-11-30・本人「ハイプソの部分も EqualTiles に」）：R90 の固定窓 4×2（全球ハイプソ・z<8 の遠景の床）を、全球アトラス `WORLD1024_1` の代わりに Norder 0〜2 の標高タイルから埋める（`terrain.ts` の `hpxFloor`・`cell90`）。
   点けるのは `opts.equalTiles.elevation`（`/unmap-equaltiles/` は既定で点く）か `?hpxfloor=1`（`?hpxfloor=0` で切る）。届かなければ従来の全球アトラスへ落ちる。
   実データでの照合（Mac の焼き出し・1 セル 1024²）＝Norder 1 の 48 枚（計 14 MB・全球アトラスは 1 本 3.25 MB）・全球アトラスとの差は平均 5.7 m（300 m 超は 0.09 %＝急な斜面の標本の差）。

## 5. ベクタのタイル（2026-11-27 起案・切る側の純関数まで）

本人（2026-11-27）「OSM のベクタを同じ座標で切ることをまず考えましょう」→「切る純関数だけ先に作る」。設計案＝Claude Doc「OSMベクタをHEALPixの面座標で切る設計案」。
大元は OSM の生データ・日本域（本人裁定 2026-11-27）。読む側（選抜と組み立ての入口）は未着手。

- 純関数：`packages/ortho-core/src/healpixvt.ts`（検定 `tests/healpix-vt.mjs`）
- 器＝MVT（Mapbox Vector Tile 2.1）をそのまま借りる。違うのは座標の意味だけ：タイルの中の (x, y)＝面ごとの座標（x＝ix の向き・y＝iy の向き＝標高タイルの列と行）を 0..extent（既定 4096）の整数にした物。
  **y は上向き**（MVT の慣習と逆）＝多角形の外周は反時計回りが正の面積。番地は標高と同じ NESTED の (order, npix)。
- 辺は「経緯度でまっすぐ」と読む（GeoJSON・MVT と同じ）。面の座標では曲がる＝曲がりが刻みの 1/4 を超える辺だけ途中に点を足す。
- 切り方：面 1 つは経緯度の矩形の窓に収まり（冠の面＝経度 90° 幅×緯度 0..±90°・赤道の面＝経度 ±45°×緯度 ±41.81°）、窓の中では面の座標が途切れなく伸びる。
  ① 経度を巻き戻す（180° 線をまたぐ輪を連続に・極を一周する輪は極の点を足して閉じる）② 面ごとに窓で切る → 面の座標へ写す → 面の正方形で切る ③ 四分木で order まで刻んで整数へ丸める。
  窓で切った切り口は面の外か角に在る＝面の中に余計な継ぎ目を残さない。切るのは軸に平行な直線だけ＝メルカトルの XYZ と同じ算法。
- 縁：タイルの縁ちょうどで切る（重なり無し）。線の切り口は隣のタイルと同じ点になる（検定で対を数える）。点は切らずに、その点を含むタイルへ。
- 検定の物差し＝等積：経緯度の矩形の立体角 (Δ経度)·(Δsin 緯度) と、面の座標の面積の合計（面 1 枚＝全球の 1/12）が合う（面の境・3 面の角・4 面の角・冠どうしの境・極・180° 線）。
- 読み方の約束：経度の進みが 180° を超え 360° 未満の辺は「180° 線をまたいだ書き方」・ちょうど 360°（−180→180）は全周の辺。極を一周する輪がどちらの極を囲むかは輪の緯度の平均で決める。
  元から経度 ±180° で切ってある多角形（南極大陸など）は、その切り口が面 6 の中に継ぎ目として残る（面積は合う）。
- 速さの目安（クラウドの器の Node）：2 万点の輪を order 11 の 95,565 枚へ＝約 0.4 秒。

### 日本域の試し焼き（OSM の生データ・本人裁定 2026-11-27「OSM の生データ＋日本域で行きましょう」）

- 焼き手：`packages/ortho-core/scripts/bake-healpix-osm.mjs`（Geofabrik の日本の PBF を GDAL の ogr2ogr で読む＝歩ける道の網と同じ読み方）→ `bake-out/hpx/osm/Norder{k}/Dir{d}/Npix{n}.mvt`＋`index.json`。
- 置き場＝bucket の `GIS/hpx/osm/`・上げるのは uploader のボタン「HEALPix の OSM ベクタ（bake-out/hpx/osm）→ GIS/hpx/osm」（標高と同じ置き方）。
- 層と kind は Protomaps の流儀に寄せる（今の style が効きやすい）。出し始める段（Norder k ≒ メルカトルの z k+2.6）：

| 層 | 中身 | 出し始める段 |
|---|---|---|
| `roads` | 道：kind＝`highway`（motorway・trunk＝4〜）／`major_road`（primary 6・secondary 7・tertiary 8）／`minor_road`（residential ほか 10・service 11）／`path`（11）。`kind_detail`＝highway の値・`name`／`ref` は 9〜・`is_tunnel`／`is_bridge`・`layer`（OSM の立体交差の上下・0 でない時だけ・-5〜5） | 4〜12 |
| `roads` | 鉄道：kind＝`rail`・`kind_detail`＝railway の値（rail 6・subway ほか 9・tram 10） | 6〜10 |
| `water` | 水面（多角形・kind＝`water`）5〜・水路（線・`river` 7・`canal` 9・`stream` 11） | 5〜12 |
| `buildings` | 建物（多角形・属性なし） | 最も細かい段だけ（既定 12） |

- 試し焼き（本人の Mac・2026-11-27・`--box=139.5,35.5,140,35.9`・Norder 4〜11）：線 60 万・面 316 万（ほぼ建物）→ 379 枚・100 MB・1,584 秒（ほぼ GDAL が日本全体の PBF を読む時間＝範囲を絞っても変わらない）。プレビュー（Norder 9・11）は形も境の継ぎも合っていた。都心の Norder 11 は 1 枚 約 710 KB（建物 約 2 万 4 千棟・道 約 7 千本）＝重すぎる → **既定の最も細かい段を 12 に**（建物は 12 だけ・1 枚 約 1.6 km 角）。
- Norder 12 の焼き直し（同じ範囲・221 秒＝先の 1,584 秒は PBF を取った直後の初回読み）：1,253 枚・118.5 MB（N12 が 874 枚・92.8 MB・1 枚の中央値 90 KB・最大 342 KB＝gzip 205 KB）。粗い段が重かった：Norder 7・8 の 1 枚が 588 KB・625 KB。中身（Norder 7）＝地物 27,607・点 69,492＝線 1 本の点の中央値 2＝重さは座標ではなく地物の数（鉄道 9,322 本が最多）。
  → 焼き手は、タイルごと・層ごとに属性が同じ線を 1 つの地物にまとめて端点でつなぐ（`hpxMergeLines`＝2 本だけ出会う所で・枝分かれと縁ではつながない）。粗い段はつないだ後にもう 1 度間引き、縁に触れない 4 刻み未満の線を捨てる。側線・車庫の鉄道（`service` 付き）は Norder 10 から。
- 東京の焼き直し（#1230 の後）：94.1 MB・500 KB 超 0 枚・Norder 7 の最大 588 → 111 KB・Norder 8 の最大 625 → 138 KB。絵に途切れ・誤ったつなぎは無し。
- 並列（本人 2026-11-27「可能ならば並列化しませんか？」）：Mac（18 コア）で焼き手が使っていたのは 1 コア＝詰まりは node 側（JSON を解いて切る処理）で、ogr2ogr には余裕があった。→ 切る・詰めるを働き手（worker_threads・既定＝コア数−1・最大 12・`--jobs=N`）へ配る。働き手ごとに別の仮のファイル。地物と部品は並べ直す＝働き手の数によらずタイルは同じバイト列（合成データで 1・2・3 人を突き合わせた）。仮の束は Norder 8 の祖先ごと（詰める時の記憶を抑える）。
- 記憶（Mac で実測・全国）：面（multipolygons）を読む ogr2ogr が 128 GB（うち圧縮済み 120 GB・物理 64 GB の機械でスワップ 0）・線の時は約 15 GB・node は 1 GB。→ 線と面の同時読みは既定で切った（`--readers=2` で入る）。詰める段は、行を文字列のままタイルごとに分けてから 1 タイルずつ座標に開く（束ごと開かない）。
- 全国の試し焼き（並列化の前・2026-11-27）：読む・切るは 921 秒で 4,536 万件（線 1,170 万・面 3,365 万）・切れ 6,998 万。ogr2ogr の記憶は件数に比例して増え続け、最後は 204 GB（終わり際にスワップ 10 GB）。詰める段は node の heap 上限（約 4.5 GB）で落ちた（東京を含む束が 938 MB）＝束を Norder 8 に細かくし 1 タイルずつ開く形に直した・`--pack-only` で仮の束から詰め直せる。
- GDAL の記憶の出どころ（Mac で切り分け・GDAL 3.13.3）：環境変数（`OGR_INTERLEAVED_READING`・`OSM_MAX_TMPFILE_SIZE`・`OSM_COMPRESS_NODES`）・`-where`・`-select`・出力先（`/vsistdout/`／`/dev/stdout`）はどれも無関係。**出力の形式が GeoJSONSeq の時だけ増える**（1 件あたり約 6 KB）。CSV（`-lco GEOMETRY=AS_WKT`）だと 0.3 GB のまま。→ 焼き手は ogr2ogr の出力を CSV にし、働き手が CSV の行と WKT を読む（引用符の中の改行で割れた行は親がつなぐ）。出る速さは GeoJSONSeq より 2〜3 割遅い。
- **全国の焼きが通った**（Mac・18 コア・働き手 12・2026-11-27）：549 秒（読む・切る 508・詰める 41）・記憶は ogr2ogr 4.7 GB・node 10 GB 以内・スワップの増え 0。208,825 枚・1,472 MB（gzip で約 1.08 GB）＝N4 14・N5 39・N6 102・N7 297・N8 903・N9 3,004・N10 10,695・N11 40,258・N12 153,513 枚（N12 だけで 1,080 MB・1 枚の中央値 1.8 KB・最大 416 KB）。500 KB 超 0 枚。日本は沖縄まで全部が面 1。

### 建物の高さ（本人 2026-12-02「OSM の建物も高さを出せるように」）
- 焼く側：`buildings` の地物に `height`（m・地面から屋根の上）と `min_height`（浮いている部分の下端）を、**分かる物だけ**持たせる（`healpixvt.ts` の `osmBuildingHeight`）。
  `height`（単位つき・フィートも）→ 無ければ `building:levels`（＋`roof:levels`）× 3 m。0.5 m 刻み。1 km 超・下端以下は誤記として捨てる。`building:part` は採らない（外形と二重になる）。
- 描く側：style の申告 `schema.buildings` に `heightKey`・`minHeightKey`（`buildings.ts`）。在る棟はその高さ・無い棟は `defaultHeight`（10 m）。下端のある棟は壁をそこから上だけ・底に面を張る。
- **今 R2 に在る全球の束（2026-11-29 の焼き）は高さを持っていない**＝絵が変わるのは焼き直した束から（建物は最も細かい段だけ＝Norder 12 を作り直す）。読む側は高さの無い束でも今まで通り（全部 10 m）。

### 置き方＝面ごとの PMTiles（本人 2026-11-27「12個に分けてpmタイル化というのはどうですか？」）

- HEALPix の面 1 つは段 k で 2^k × 2^k の四分木＝PMTiles の z/x/y と同じ形。**z ＝ Norder・x ＝ 面の中の ix・y ＝ 面の中の iy**（北西向きに増える＝メルカトルの「上から下」に直さない）と読み替えて、PMTiles v3 をそのまま借りる（Hilbert の番号・索引・Range 読み・同じ中身の畳み込み・gzip）。
- ファイルは `face{f}.pmtiles`（f＝0〜11・在る面だけ）＋目録 `index.json { made, source, layers, minOrder, maxOrder, extent, faces: [{ face, file, tiles, bytes }], tiles, bytes }`。メタデータの `healpix` 節（`scheme: "healpix-face"`・`face`・`tileY: "up"`）に約束を書く。**メルカトルではない**＝既製のビューアで開くと位置はでたらめ。
- 束ねる：`node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=bake-out/hpx/osm-japan`（→ `bake-out/hpx/osm-pm/`・束ねた後に無作為の枚数を読み戻して元と突き合わせる）。上げる：uploader の「HEALPix の OSM ベクタ（bake-out/hpx/osm-pm の PMTiles）」→ `GIS/hpx/osm/`。
- 読む側（未着手）：今の PMTiles の読み手（`pmtiles-src.ts`）で、面を選んで (Norder, ix, iy) を引く。面をまたぐ隣は `hpxNeighbors`。
- 逃げ道：全球で面 1 つが重すぎたら、その面だけ下の段（例：Norder 2 の 16 分割）で割る＝四分木なので同じ読み替えで済む。今の書き手は全部を記憶に載せて組む＝面 1 つが数 GB まで。

- 間引き：最も細かい段は丸めるだけ。粗い段は Douglas–Peucker（1.5 刻み）と小さい多角形（8 刻み² 未満）の切り捨て。線の両端とタイルの縁の点は動かさない＝隣のタイルとの継ぎを保つ（`hpxSimplify`）。
- 多角形の輪は外周＝反時計回り・穴＝時計回りにそろえて焼く（y が上向きの約束）。
- 入れていない物：海岸線（陸の多角形＝PBF からは出ない・osmcoastline の仕事）・地名や施設の点・土地利用・行政界。
- 目で確かめる＝`node packages/ortho-core/scripts/hpx-vt-preview.mjs --order 9 --bbox 139.4,35.4,140.1,35.95 --width 2400`（`--grid` でタイルの境）。
- 未確認（クラウドの器に GDAL と PBF が無い）：本物の PBF での通し・所要時間・タイルの大きさ。合成の GeoJSONSeq（道の格子・鉄道・川・穴あきの池・建物）では焼きと描画が通っている。

## 6. 読む側＝HEALPix のまま描く（本人 2026-11-27「HEALPixのまま描く(本筋)」・設計案）

メルカトルのタイルへ切り直す仮の経路は作らない。タイル選びも頂点の位置も HEALPix で行う。既存のメルカトルの経路は既定のまま残す（HEALPix は足し算・旗 `?hpxvt=1` の時だけ）。

### 今の描画がメルカトルを前提にしている所（2026-11-27 に読んだ分）

| 所 | 何をしているか | HEALPix では |
|---|---|---|
| `build.ts` の `llInto`／`latOf` | タイルの中の点 → 経緯度（原点からの差）。**頂点の位置はここ 1 か所** | `hpxTilePointLonLat` に差し替える |
| `build.ts` の `extendToPole`・`fillSub`（128/2^z の格子）・`dK = 2^(32−z)/extent` | 極への延長・面の細分・破線の物差し | 極の延長は要らない（面が極まで覆う）。細分と破線は「相当する z」で |
| `tilepayload.ts` | `origin = tileBounds の北西`・線の細分の長さ（緯度の cos） | origin＝タイルの中心の経緯度・長さは等積なので緯度に依らない |
| `labels.ts`（4 か所）・`buildings.ts`（1 か所）・`query.ts`・`expr-geo.ts` | `tileLocalToLonLat` を直に呼ぶ | 同じ差し替え口を通す |
| `tilecover.ts` `selectLOD` | 画面の標本点 → `lonLatToTile` → 四分木を割る（`tileBoundsInto` で画面上の大きさ） | 標本点 → `lonLatToNest`・四分木は `hpxChildren`・大きさは `hpxCorners` |
| `tilemanager.ts` | 鍵 `z/x/y`・親子は `x >> d`・距離は中心の経緯度 | 鍵 `h{order}/{npix}`・親子は `npix >> 2d`・中心は `nestToLonLat` |
| `overzoom.ts`・`pmtiles-src.ts` の範囲の門 | 祖先の引き伸ばし・ヘッダの bbox | 祖先は `npix` の下位 2 ビットが子の位置（Z 字）＝同じ引き伸ばしが使える・門は通さない（`fetchPMTilesAt`） |

build より下流（scene・drape・シェーダ）は経緯度を受け取る＝投影に依らない。**直す所は「番地の計算」に集まっている。**

### 形＝番地の計算を 1 つの口（格子）に寄せる

```ts
interface TileGrid<T> {                       // T＝番地（メルカトル {z,x,y}／HEALPix {order,npix}）
  key(t: T): string;                          // キャッシュの鍵
  styleZoom(t: T): number;                    // style を評価する zoom
  origin(t: T): [lon, lat];                   // 頂点の差の基準
  toLonLat(t: T, extent: number): (px, py, out, oi) => void;   // タイルの中の点 → 経緯度（タイルごとに 1 回作る＝今の llInto と同じ流儀）
  bounds(t: T): [w, s, e, n];  center(t: T): [lon, lat];
  rootsAt(lon, lat, level): T;  children(t: T): T[];  parent(t: T): T;  under(t: T, b: T): boolean;
}
```

メルカトルの実装は今の式をそのまま移すだけ（結果が 1 ビットも変わらない事を検定で縛る）。HEALPix の実装は `healpix.ts`／`healpixvt.ts` の関数を並べるだけ。

### 段取り（各段で止まれる）

1. **格子の口を足す**（新しいファイルだけ・配線しない）〔済＝`src/tilegrid.ts`・`tests/tilegrid.mjs`〕：`tilegrid.ts`＝メルカトルと HEALPix の 2 実装＋検定（メルカトルは `tile.ts` と同じ値・HEALPix は往復と隣の継ぎ）。既存のファイルは触らない。
2. **組み立てを格子越しに**〔済・本人 2026-11-27「お願いします」〕：`build.ts`・`labels.ts`・`buildings.ts`・`expr-geo.ts` に、メルカトルでないタイルの口 `proj?: TileProj`（`tilegrid.ts`）を足した。**省けば今の式そのもの**（置き換えではなく枝＝メルカトルの熱い道と緯度の覚えは 1 行も動かしていない）。`bench-tile.mjs --hash` の指紋が前後で同じ（optbv×gsi `b57e291d`・omt z0×pm-mono `76a73b13`）。HEALPix の入口は `tilepayload.ts` の `buildHpxTilePayload`（別の関数）。
   - **枠の合わせ `hpxToTileFrame`**：焼いたタイルは y が上向き＝タイル → 経緯度が「向きを保つ」写像で、メルカトル（y 下向き＝向きを裏返す）と逆。そのまま組むと三角形の巻きと建物の壁の表裏が逆になる。解読の直後に y を裏返し、多角形の輪の点の順も逆にして MVT の枠へ合わせる（輪の符号＝外周が正はそのまま）。写し手の側（`hpxTileProj`）が y を戻す。
   - 物差し：タイルの辺 `sideM`＝6,519.6 km / 2^k（N12＝1,591.7 m・緯度に依らない）・破線など画素の物差しは `zEq`＝k + 2.62・style の zoom は k + 3・極への延長と図郭外の水域は無し。
   - 残り：線に沿う注記はタイルの枠の中で角度を見る所がある＝HEALPix の枠は 45° 回っている＝注記を載せる段で確かめる。検定＝`tests/hpx-payload.mjs`（場所・面積・巻き・建物・隣との切り口）。
3. **HEALPix のタイル数枚を地球に置く**〔配線まで済・実機の絵は未確認〕：`?hpxvt=N`（N＝Norder）＋`&hpxat=経度,緯度`（既定＝東京駅）。その点を含むタイルと隣の計 9 枚を一度だけ取り、`healpix-vt-scene.ts` の `loadHpxVtScene`（読み口 → 枠の合わせ → 組み立て → `mergeTiles`）で 1 つの scene にして、利用者の層と同じ `"user"` の枠へ流す（基図の上・基図の配管は触らない）。style は確かめ用の `HPX_OSM_TRIAL_STYLE`（水・川・建物の塗り・道 3 種・鉄道）。旗が無ければ何も読まない。
   - ⚠ `"user"` の枠は vector source の描く層（vtdraw）と共用＝同時には使えない。視点を動かしても取り直さない（タイル選びは 4 段目）。建物は押し出さず塗りで出す。
   - 検定＝`tests/healpix-vt-scene.mjs`（9 枚・li の帯・結合後の線がタイルの境で途切れない・池の面積）。クラウドの器では API に届かず、ブラウザでの絵は確かめられていない＝R2 に `face1.pmtiles` が上がってから実機で見る。
4. **タイル選び**〔選ぶ関数まで済・配線はまだ〕：当初の案（`selectLOD`／`tilemanager` を格子越しに）はやめ、**別の関数と別の流れ**にする＝基図の選抜と管理には触らない（利用者の vector の層＝vtdraw と同じ立て付け）。
   - `healpix-cover.ts` の `selectHpxLOD(cam, W, H, { minOrder, maxOrder, tilePx, sticky, … })`：基底の 12 面から、画面上の 1 辺（縁をなぞった長さ）が `tilePx` を越えるタイルを 4 分割。含む判定は経緯度の矩形ではなく番地（標本点の祖先か）。検定＝`tests/healpix-cover.mjs`（重なり 0・抜け 0・東京の真上 z15 で N12 が 27 枚・傾き 60° で 71 枚＝メルカトルの選抜 72 枚と同じ桁・日付変更線・極・面の継ぎ目・sticky）。
   - まだ：地形のリフト球・地平線ぎわの持ち上げ・地下の目（基図の選抜が持つ手当て）。
   - 3 段目の絵は本番で確認（2026-11-28・`/japan/?hpxvt=12#15/35.681/139.767`）：9/9 枚・基図と位置が合う・継ぎ目なし・鏡像なし。要求 13 回で約 3 秒。
   - 出し入れの流れ＝`packages/ortho-core/src/healpix-vt-flow.ts` の `createHpxVtFlow`（置き場は当初の案 `gadgets/hpxvt.ts` から core へ＝DOM を知らない形にして node で検定できる）。`?hpxvt=auto` でつなぐ（globe.ts・move を 150ms に 1 回へ間引く）。
     - 選ぶ（`selectHpxLOD`）→ 足りない分を取る（同時 6 本・要らなくなった分は止める）→ 組む → 持つ（古い順に捨てる・既定 256 枚）→ 結合（120ms にまとめる）→ `"user"` の枠。
     - 穴も重なりも作らない決め方：まだ届いていない欲しいタイルに重なる「前に出していたタイル」は出し続け、届いた欲しいタイルは、それと重ならない物だけ出す。重なり＝番地で祖先かどうか。
     - 遠すぎる視点（zoom − 3 が目録の最小の段 − 1 未満）と、束の無い面は取りに行かない。
     - 検定＝`tests/healpix-vt-flow.mjs`（1 枚ずつ届く間ずっと重なりなし・注視点を含むタイルがちょうど 1 枚、同時の本数、中止、空のタイル、上限）。
     - 読み込みの速さ（2026-11-28・本番で実測）：`?hpxvt=auto` の最初の 27 枚に約 8 秒。主因は回線でも Worker でもなく、**Chrome が同じ URL への Range を 1 本ずつしか送らない**事（HTTP キャッシュの鍵が同じ。16 本同時が 3.8 秒＝約 230 ms の階段／`cache: "no-store"` なら 0.3〜0.4 秒）。
       - 手当て 1：束の Range を no-store で引く・共通の取り順（オリジンごと 6 本）を通さない・探りの 0-0 を省く（`pmtiles-src.ts` の `pmtilesParallelRanges`＝印を付けたアーカイブだけ。基図の PMTiles は今までどおり）。流れの同時数は 6 → 16。
       - 手当て 2：Worker `/bucket` が、版つきの URL（`?v=`）への Range を区間ごとにエッジへ載せる（当たれば R2 へ行かない。実測の見込み 1 本 290 ms → 約 40 ms）。読み口が束の URL に版の印（焼いた時刻＋大きさ）を付ける。
       - 見送り：隣り合うタイルを 1 本の Range にまとめる（27 本 → 7 本にできるが、同時に引ければ差は小さい）。
       - 手当て 3（基図の PMTiles＝`/unmap/` も含む全部の HTTP のアーカイブ）：(a) 開く前の探り（`bytes=0-0`）をやめ、先頭の読みが探りを兼ねる（Range を無視する置き場だけ全量を丸呑み）(b) 同じ範囲を別々の realm が同時に取りに行かない（Web Locks で 1 人だけ回線へ・残りは Cache API から。本番で planet の先頭 5 回・葉の索引 5 回が重複していた）(c) PMTiles の同時数を COG・COPC の枠と分けて realm ごと 12 本（`setPMTilesConcurrency`）。
     - `?hpxvt=only`（2026-11-29・本人裁定「基図を隠して HEALPix だけ」）：HEALPix の OSM を基図の主層の枠（main）へ流し、基図の細かいタイルの結合と注記は出さない。基図の粗い下地（base）は塗りだけ残す（日本域の焼きに陸の多角形が無い＝陸と海の色はまだ基図）。建物は main の枠の押し出しで立つ（焼いた建物に高さが無い＝一律 10 m・基図と同じ）。線に沿う名前（道・鉄道・川）は基図と同じ注記の受け口へ。レンダラには手を入れていない。傾けると画面の中央〜手前が 1 段粗い段（Norder 11）で選ばれ、建物（Norder 12 にしか無い）が抜ける＝大きく映る Norder 11 の子を建物だけのために取り足す（`bldFillRatio`・2026-11-29 本人がカードで選択）。線に沿う名前は #1256 で出るようになった（HEALPix の菱形のタイルで錨の枠が高さ 0 だった）
     - `opts.equalTiles`（2026-11-29・unmap の EqualTiles 版 `apps/unmap-equaltiles`）：`?hpxvt=only` と同じ経路をアプリの申告で点ける＝`{ url（index.json と face{f}.pmtiles の置き場）, style, underlay, attribution }`。下地は style の background（海の色）・低倍率は `worldBelow` で標準の地球。
       - 陸の下敷き（`underlay: { layers: ["earth"], maxOrder: 9 }`）：全球の焼きは陸（earth）を Norder 9 までしか持たない＝それより細かいタイルを出す時は、Norder 9 の祖先を陸の層だけで取り、一緒に結合する（切り抜かない・出しているタイルに重なりが無いので二重にもならない）。`minZoom`＝それより引いたら何も出さない。
     - まだ無い物：組み立ての worker（今は main で 1 枚ずつ。本番を CPU 4〜6 倍に絞った計測で、Norder 12 を動かす間だけ 100 ms 超のコマ落ちが 7〜15 回・z12 は 0）・地名や駅の点の注記（焼きに無い）
5. **style の合わせ**：焼いた層（roads・water・buildings）と属性に合う style。今の基図の style は別のスキーマ＝そのままでは色が付かない。

### 決める事

- **style の zoom**：段 k の 1 枚の辺は赤道でメルカトル z = k + 2.62 と同じ長さ。段 k を zoom k + 3 として評価する案（N12＝z15＝建物が立つ段と合う）。メルカトルと違い緯度で縮まないので、日本（北緯 35°）では同じ z のメルカトルより 1 枚が 2 割ほど大きい。
- **海と陸**：焼いたのは道・水・建物だけ＝陸の面が無い。下地は今の地形の色のまま、その上に線と建物を載せる形で始める。
- **メルカトルの基図との同居**：`?hpxvt=1` の間は基図のベクタを止めるか、重ねるか。始めは「止める」（二重に描かない）。

## 7. 標高の EqualTiles（地形と陰影の元・2026-11-30 起案）
本人（2026-11-30）「ハイプソの部分も equalTile の方式に」→ 地形と陰影の元（GEL＝メルカトルの raster-dem）も等面積タイルへ。§2 の altpbf の束（GEBCO・Norder 0〜5）とは別の、細かい段まで持つ束。

- 元＝GEL（`https://data.source.coop/smartmaps/gel/gel.pmtiles`・2026-11-30 の実測）：196 GB・z2〜12・512 px の可逆 WebP・mapbox の符号化・標高は 1 m の整数。
  z12 が 128 GB（201 万枚）。z2〜5 は全球、**z6〜12 は北緯 約 62°〜南緯 約 59° の陸だけ**。ヘッダの tile type・bounds・メタデータは空。
- 段＝Norder 9 まで（タイル幅 512・1 画素 0.000224°＝赤道で約 25 m＝NASADEM の 30 m 相当）。メルカトル z12 は赤道で 19 m・緯度 60° で 9.6 m＝高緯度ほど水増し。
- 器＝元と同じ：512 px の可逆 WebP・RGB＝mapbox の符号化（整数 m に丸める）・**無い所は透明**（読む側は NaN）。列＝面の ix・行＝面の iy（altpbf の標高タイルと同じ向き）。
  元に 1 枚も当たらないタイル（海・元の範囲の外）は書かない。粗い段は子 4 枚の 2×2 平均（無い子・透明は外す）。
- 焼く：`node packages/ortho-core/scripts/bake-healpix-dem.mjs --src=<gel.pmtiles のファイルか URL> [--box=西,南,東,北]`（→ `bake-out/hpx/dem/`・純関数＝`src/elevation/healpixdem.ts`・検定 `tests/healpix-dem.mjs`）。
  元の索引だけを見て海の枝を飛ばす。終わりに「最も細かい段の比（EqualTiles ÷ メルカトル）」を枚数・画素・バイトで出す。
- 束ねる：`pack-healpix-pmtiles.mjs --in=bake-out/hpx/dem --out=bake-out/hpx/dem-pm`（index.json の format が webp＝gzip を掛けずに格納・頭の tile type＝WebP・メタの healpix に kind／encoding）。
- 目で確かめる：`hpx-elev-preview.mjs --dem --in bake-out/hpx/dem --order 9 --bbox …`（段彩＋陰影）。
- 読む側（2026-12-02）：読み手＝`src/elevation/hpxdem.ts` の `createHpxDem`（面ごとの PMTiles・親との差 hpxd の復号・版 2 の細かい刻み・LRU）。アプリの糊ではなく部品＝`@ortho-earth/core` から出す。
  - 口：`tile(order, npix)`（埋め済みの画素）・`sample(経度の列, 緯度の列)`（窓）・`height`／`heightSync`（1 点）・`finestOrder`・`mercatorTile(z, x, y, n)`（陰影用）・`mesh(order, npix, 誤差)`（RTIN・`hpxrtin.ts`）。
  - 束に無いタイル（平らで省いた・細かい段の海・日本の外の Norder 10）＝親の引き伸ばし。無い親の下は索引も引かない。無い画素（NaN）も親で埋める（粗い段は GEBCO の海を持つ）。
  - 目録の maxOrder は束で 1 つ（日本入りの版は 10）だが、在るのは一部＝窓はその段が 1 枚も無ければ在る段まで粗くする。**Norder 10 が丸ごと無い束（日本を GEL へ戻した版）でも同じ口のまま動く**（検定 `tests/healpix-dem-reader.mjs`）。
  - 地形：`hpxdem-src.ts` の `createHpxDemSource`＝`dem-src.ts` の 4 つの口。`createDemSource` が `type: "equaltiles-dem"` で振り分ける＝地形（render worker のアトラス）も 1 点の標高も今までの道で読む。
    地形のセルは要る段より 1 段粗い段で作る（2026-12-09・globe の既定 `coarser: 1`・`?demcoarse=0` で戻す）＝本番・アルプス z11.5 で止まった時の標高タイル 49 → 14 枚・止まってから落ち着くまで最大 2.4 → 1.8 秒。段を飛び飛びにする `levels`（`?demlv=`）は確かめ用（アルプスでは枚数が増えた）。
  - 陰影：`packages/globe/src/demtiles.ts` の `createHpxDemTiles`＝読み手の `mercatorTile` で今のメルカトルのタイルを作って貼る（描く側は無変更）。メルカトルの 1 画素は緯度の cos で縮む＝その分だけ粗い段で足りる。
  - globe の指定：`terrain: { source: { type: "equaltiles-dem", url: "<index.json と face{f}.pmtiles の置き場>" } }`（`setTerrain`・`addSource` も同じ）。`apps/unmap-equaltiles` の既定（`?gel=1` で GEL へ戻す）。
  - 地面の 1 枚：`patch(order, npix, 誤差)`＝**ベクタのタイルと同じ番地・同じ原点**の RTIN（頂点＝経緯度の差と標高・勾配・スカート）。束より細かい番地（ベクタの Norder 11・12）や省かれたタイルは、在る祖先の一部（窓）を切り出す（`rtinMesh` の `win`）。同じ段の隣とは縁の頂点の高さが一致する。
  - 描かれる地面の高さ：`surfaceHeight(lon, lat, 誤差, { order })`＝`patch` の三角形の面そのもの（`hpxrtin.ts` の `rtinHeightAt`・同じ格子と誤差を使う）＝建物・3D モデル（PLATEAU など）を「描かれる地面」に乗せる時の高さ。
  - 実測（Node・実データ）：富士山 Norder 10 の 1 枚＝誤差 1 m で 16 万枚・3 m で 5 万枚、Norder 12 の番地（祖先の窓）＝3 m で 5 千枚。東京 Norder 10＝3 m で 2 千枚。1 枚の誤差の計算（初回だけ）は 0.3〜0.7 秒。
  - 窓の標本化は描画と同じスレッド（render worker）で走る＝1 つずつ・時間で区切って手放す（`sliceMs`）。
- 未決：北緯 62° より北・南極（元が z5 まで）をどう埋めるか。

## 8. 同じ番地の地面＝高さを頂点へ焼く（WebGPU のみ・2026-12-02 起案）
本人（2026-12-02）「ベクタータイルと DEM が同じ領域に入る＝それを使ったデータの持ち方や高速化」「V3 は WebGPU のみ」「PLATEAU のようなものを上手く扱えるように」。
今の描き方は、地形＝経緯度の格子メッシュが頂点で標高アトラスを引く（4 つのパス）・線と建物も頂点で標高を引く＝頂点シェーダの標高参照が床（Mali の実測）。
EqualTiles はベクタと標高が同じ番地＝タイルを組む時に高さが分かる＝頂点に焼けば描く時に標高を引かない。**地面そのものも同じタイルから描かないと、焼いた高さと地面がずれる**＝地面・線・建物を同じ面に揃えて切り替える。

- 地面の 1 枚＝読み手の `patch(order, npix, 誤差)`（§7）。出し入れ＝`src/hpxground.ts` の `createHpxGround`（ベクタと同じ `selectHpxLOD`・子が出来るまで親を出し続ける・重なりを作らない）。誤差＝その段の 1 画素の半分（Norder 10 で 6 m・12 で 1.5 m）。
- 描く＝`gpu/renderer.ts` の `set("groundTile")`／`set("groundShow")`・シェーダ＝`terrTileWgsl`（`TERRAIN_WGSL` の派生：頂点＝経緯度の差・標高・勾配・スカート。陰影は勾配から＝標高テクスチャを引かない。地面アトラス（塗り）は今までどおり貼る）。
  1 枚ごとの原点の差はインスタンスの属性（f64 で引いて毎フレーム書く）。
- 今までの地形（標高アトラスのメッシュ）は消さずに 30 m 下げる（Frame の錨を下げるだけ＝シェーダは同じ）＝タイルの地面が表に出て、まだ届かないタイルの所だけ下の地形が見える。スカート（80 m）で縁を塞ぐ。
- 入れ方：`?ground=tiles`（確かめ用の旗）＋標高の源が `equaltiles-dem`＋WebGPU。WebGL2 は今までの道のまま。
- 線の高さ（2026-12-19）：線は GPU が地面のタイルの標高を頂点で読む。組み立て（tile worker）は標高を引かず、待たない。例外はトンネルだけで、坑口の高さが束に焼いてあり（`tun`）、`build.ts` が `LineOp.hab`（線分ごとに 2 つ・m＋20000・0 は「焼いていない」＝GPU が地面を読む）に書く（`tunnel.ts`）。
  描き手は、classic の線＝ずらしの列に相乗り（20 B・属性 9。頂点バッファは 8 本で一杯）、md の線＝線分プールと同じ番号の列（`lineH`・8 B/線分・group(3) binding 2）。WebGL2 は hab を読まない。
- 建物の足元の焼き込み（2026-12-02）：同じく tile worker が 1 棟の基準点を地面へ引く（`bakeBuildingHeights`＝`BuildingsGeom.base`・頂点ごと）。WebGPU の描き手へは基準点の列を [高さ＋20000, 0] に替えて渡し（`bldAnchorBaked`・md は scene worker が `bldBase` の旗で）、シェーダは `a_anchor.x > 1000` なら標高テクスチャを引かない。頂点の並びは変えない。
- **作る仕事は別の worker**（2026-12-02・`hpxground-remote.ts`・役割 `ortho:ground`）：標高タイルの復号・誤差の計算・RTIN・頂点の位置と勾配は worker（既定 2 本・低メモリ 1 本）で作り、配列ごと渡す（transfer）。描画のスレッドは GPU に上げるだけ。`?groundworker=0` で描画のスレッドへ戻す（比べる用）・`?groundworker=N` で本数。worker を作れない環境は描画のスレッドで作る。
- **標高アトラスの読み口も同じ worker**（2026-12-02）：実機で、富士山頂へ寄せた直後の長いコマ（490〜590 ms・続いて 80〜200 ms が数回）は、新しい地面ではなく、標高アトラスの読み口（`entry` の復号・`sample` の標本化）が描画のスレッドで走っていた分だった（旗なしでも同じ）。描画のスレッドの「分け合う読み口」（`sharedHpxDem`）を worker の窓口（`hpxDemOfRemote`）に替え、地形のセル・1 点の標高・地面が同じ worker の同じ控えを使う。`?demworker=0` で標高アトラスだけこのスレッドへ戻す。main（1 点の標高・陰影のタイル）は今までどおり＝別の仕事。行き先は「標高アトラスをなくす」（本人 2026-12-02）＝新しい地面を引いた視点まで広げ、地名と PLATEAU を地面の高さへ切り替えた後。
- **色と陰影はタイルごとの絵から**（2026-12-02）：`?groundminz=2` で引いた視点まで出すと、陸が粗い三角形になった（z2 で 1 枚 10〜40 三角・海岸が三角形の辺・陸の色が海へ伸びる帯）。色分け（海と陸の透かし・段彩）と陰影を頂点の高さと勾配から決めていたため。形は RTIN のまま、タイルごとに (S+1)² の絵（rgba16float・r＝標高・g, b＝勾配 東・北・S＝128、窓がそれより小さい番地は窓の画素数）を持たせ、FS は画素ごとに絵から引く。頂点は絵の上の位置（0〜1）を持つ＝面の格子の上で線形＝三角形の中でも正しい位置。1 枚 133 KB（z2 の 96 枚で約 13 MB）。`?groundminz=N` で出し始める z を変えられる（既定 9）。
- **まだ**：(1) 済み（線・建物とも）（今は標高アトラスを引いたまま＝地面と数 m ずれる所がある）(2) 影を受ける版・切り抜きの版 (3) 済み＝下の「作る仕事は別の worker」
  (4) PLATEAU などの 3D モデル＝`surfaceHeight` で乗せる（`bakeMeshLift` の高さの元を差し替える）(5) 実機（WebGPU）での絵と速さの確かめ。クラウドの Chromium は地図ごとの WebGPU を表示できない＝シェーダのコンパイルと部品の検定まで。

## 9. 引いた世界の基底＝基底 12 面の段彩の絵（WebGPU のみ・2026-12-03 起案）
本人（2026-12-03）「unmap の z<6.5 の世界も HEALPix 化しましょう。Norder 1 以下の世界は、基底としては段彩のテクスチャーをはるだけにしましょう」。
それまでの引いた世界（世界帯）の床は、標高（経緯度の窓のアトラス）× 気候場からシェーダが色を作る全球ハイプソ＝HEALPix の座標は通らない。

- 絵を作る＝`src/hpxhypso.ts` の `buildHpxHypsoAtlas`（純関数）：基底の 12 面（Norder 0 のタイル 12 枚・512²・§7 の読み手の `tile(0, f)`）の標高を、color-relief と同じ段の色へ直す
  （0 以下＝海の色・陸＝地色の上に段の色を濃さで重ねる・薄い陰影は任意）。面ごとの正方形の絵（列＝ix・行＝iy＝**面の (x, y) のまま**）を 4×3 に並べた 1 枚（2112×1584）と、その粗い写し 3 段。
  1 面の枠には縁の画素を伸ばした縁取り（8 画素）を付け、粗い写しは枠ごとに閉じる＝隣の面の色が混ざらない。
- 貼る＝`gpu/wgsl.ts` の `hpxHypsoUV`：画素ごとに 経緯度 → 面と面内の (x, y)（`locToXYF` と同じ式）→ 絵の上の位置。経緯度の格子にもメルカトルにも直さない。
  絵は描き手の気候場の枠（globe binding 3・terrain group(2) binding 0）に張る＝束縛の形は変えない。門と係数は世界パレットのバッファの後ろ（`WP.hpx`＝在る・粗さの段・絵の幅 ÷ 枠・縁取り ÷ 枠／`WP.hpxLow`＝低地の色）。
  球の床（`GLOBE_WGSL`）・地形（`TERRAIN_WGSL` と派生）・海面下の陸（`fsWdepr`＝絵の中では標高 0 以下は海の色なので、Natural Earth の「海面下の陸」の多角形を低地の色で塗る）が同じ絵を読む＝傾けても色は変わらない。
  粗さの段は視点の zoom から（画面の 1 画素に絵の画素がいくつ入るか・`hpxHypsoLod`）。面の縁で uv が飛ぶ＝画素の微分は使わない。
- 入れ方＝globe の `opts.equalTiles.hypso { url, color, land, sea, opacity, shade }`（`?hpxworld=0` で切る）→ render worker の `startHpxHypso`（地形と同じ読み口 `sharedHpxDem`＝同じ worker・同じ控え）→ `set("hpxHypso", 絵)`。
  届くまでは海の色だけの絵（気候場の全球ハイプソを一瞬も出さない）。束に Norder 0 が無い・取れない＝外して今までの全球ハイプソへ戻す。WebGL2 は今までの全球ハイプソのまま。標高アトラスの到着は待たない。
- 重さ：通信は Norder 0 の 12 枚（約 4.3 MB・それまでの全球の床も同じ 12 枚）・絵を作るのは約 0.25 秒（worker ではなく描画のスレッドで 1 度だけ）・GPU は 2112×1584 の rgba8＋粗い写し＝約 18 MB。気候場の PNG は取らない。
- **まだ**：(1) Norder 1（48 枚・1 面 1024²）への差し替え＝寄せた時（z4〜6.5）の細かさ。今の 1 画素は約 13 km＝z6 で 1 画素が画面の約 5 画素 (2) Norder 2・3 の世界に乗せる中身（OSM のタイルは Norder 4 から）
  (3) 国境・国名・湖は今もエンジンの世界帯（Natural Earth）＝EqualTiles にはまだ無い (4) 絵の座標の下見＝`tests/hpx-hypso.mjs` がシェーダの式を JS に写して `locToXYF` と突き合わせる。実機（WebGPU）での絵の確かめが要る。

## 10. 月の束（2026-12-21・球 1737.4 km・`ellipsoid: "Moon"`）
本人（2026-12-21）「月を標高入りの HEALPix で作る」。地球と同じ束の形・同じ読み口。緯度は球＝asin(z)（authalic の係数 0）。

| 束 | 段 | 元 | 焼き手 |
|---|---|---|---|
| 標高（hpxd 版 3） | タイル Norder 0/2/4/6・512 px＝画素 order 15（約 54 m）・刻み 64/16/4/1 m | \|緯度\|<60° SLDEM2015 59 m（LOLA＋かぐや TC）・60–75°N LOLA 118 m・75–80°N LOLA 30 m・80°N– LOLA 20 m・60–80°S Barker 2023 60 m・80°S– Barker 2023 20 m（極は 2×2 平均）・境は 0.25° でつなぐ | `bake-healpix-moon-dem.py`（原版）→ `encode-healpix-dem-step.mjs`（原版の目録の `zeroIsNoData: false`＝0 m を捨てない）→ `pack-healpix-pmtiles.mjs` |
| 色（WebP） | タイル Norder 0–4・256 px＝画素 order 12（約 434 m） | NASA SVS CGI Moon Kit 2025（lroc_color_16bit_srgb・影なしのアルベド） | `bake-healpix-moon-color.py` → `pack-healpix-pmtiles.mjs` |

- 元の URL：planetarymaps.usgs.gov/mosaic/（LOLA 118 m・LolaKaguya_Topo/ の SLDEM）・pds-geosciences.wustl.edu/lro/lro-l-lola-3-rdr-v1/lrolol_1xxx/data/lola_gdr/polar/img/（北極）・pgda.gsfc.nasa.gov/data/LOLA_20mpp/（南極）・svs.gsfc.nasa.gov/4720（色）。
- 大きさ（実測）：標高は 1 面約 490 MB（1 画素 3.4 bit）＝12 面で約 6 GB・色は 20.7 MB。読み戻しは刻みの半分以内（最大 0.5 m）。
- 焼き器・束ね器・符号化器は `HPX_AUTHALIC=1 ORTHO_ELLIPSOID=Moon` で動かす（目録の `lat`・`ellipsoid` と突き合わせる）。
- クレジット：NASA LRO LOLA Team・JAXA SELENE/Kaguya Team（SLDEM2015, Barker et al. 2016）・Barker et al. 2023（PSJ 4:183）・NASA SVS / LROC（NASA/GSFC/ASU）。

## 11. 火星の束（2026-12-22・IAU 2015 の楕円体 3396.19／3376.20 km・`ellipsoid: "MARS"`）
本人（2026-12-22）「火星の HEALPix も揃えよう」「月と同じやり方で」。地球と同じ束の形・同じ読み口。火星は球でない（扁平率 1/169.89）＝等積緯度の級数を持つ（`HPX_AUTH_COEFS.MARS`・定義の式を 40 桁でフーリエ展開・4 項で 0.3 µm）。

| 束 | 段 | 元 | 焼き手 |
|---|---|---|---|
| 標高（hpxd 版 3） | タイル Norder 1/3/5・512 px＝画素 order 14（約 212 m）・刻み 16/4/1 m | USGS MOLA＋HRSC Blended DEM 200 m v2（Fergason et al. 2018・アレオイドからの高さ） | `bake-healpix-planet-dem.py --body mars` → `encode-healpix-dem-step.mjs` → `pack-healpix-pmtiles.mjs` |
| 色（WebP） | タイル Norder 0–6・256 px＝画素 order 14（約 212 m） | USGS Viking MDIM 2.1 Colorized 232 m（影は焼き込み） | `bake-healpix-planet-color.py --body mars` → `pack-healpix-pmtiles.mjs` |

- 元は惑星中心緯度ψ（球 3396.19 km の正距円筒）＝焼き器が z → 等積緯度 → 測地緯度 φ → tanψ＝(b/a)² tanφ と直して引く（差は最大 0.34°≈20 km）。
- 高さはアレオイド（MOLA の重力の面）からのまま＝火星の図の「標高」と同じ値。楕円体の上に置くので、形はアレオイドと楕円体の差（km 級）だけずれる。
- 面ごとに焼いて Hugging Face に上げる：`bake-healpix-planet-faces.sh mars <標高.tif> <色.tif> <work>`（Kenji「各面、作ると同時に HF に上げていきましょう」）。index.json は 12 面そろってから最後。
- 焼き器・束ね器・符号化器は `HPX_AUTHALIC=1 ORTHO_ELLIPSOID=MARS` で動かす。
- クレジット・使用条件：MOLA（NASA/GSFC・CC0）・HRSC（ESA/DLR/FU Berlin・CC BY-SA 3.0 IGO＝標高の束も BY-SA）・Viking（NASA/JPL・USGS・NASA Ames の色付け・パブリックドメイン）。

## 12. 水星・金星の束（2026-12-22・球・`ellipsoid: "MERCURY"`／`"VENUS"`）
本人（2026-12-22）「データが小さいので、HF/R2共に焼いて、月のような表示プログラムも作りましょう」。焼き器は火星と同じ（`--body mercury|venus`）。

| 天体 | 球の半径 | 標高（hpxd 版 3・512 px） | 色（WebP・256 px） |
|---|---|---|---|
| 水星 | 2439.4 km（MESSENGER の DEM の基準球） | タイル Norder 1/3＝画素 order 12（約 610 m）・刻み 4/1 m・USGS MESSENGER DEM 665 m v2（DN×0.5 m・並びは 0〜360°E＝中央経線 180°） | Norder 0–4＝画素 order 12・MDIS Enhanced Color 665 m（極の穴は BDR 166 m の白黒を周りの色に合わせて埋める） |
| 金星 | 6051.8 km（IAU） | タイル Norder 0/2＝画素 order 11（約 3 km）・刻み 4/1 m・USGS Magellan Topography 4641 m v02（6051.0 km から＝−800 m して 6051.8 km の球から）・穴 2.6%（極）は GDAL FillNodata で埋める | Norder 0–7＝画素 order 15（約 190 m）・Magellan SAR LeftLook 225 m（白黒のレーダー）・穴は C3-MDIR 2025 m で埋める |

## 4. 轍

- 面の縁・隅ちょうどの点（例：経度 90°・緯度 0°）は、どちらのセルに入るかが丸めで決まる＝healpy と 1 つ隣になる事がある（どちらも正しい）。検定の基準値からは外してある。
- 番号は order 13 から 32 bit を超える＝ビット演算は 13 bit ずつ（`interleave`）。上限は order 24（2^53 未満）。
- 冠の面の東西の角・赤道の面の南北の角は 3 面しか集まらない＝その向きの隣は無い（`hpxWrap` が null・`hpxNeighbors` が −1）。

### 9.1 写実の色と極（2026-12-03 追記）

- **写実の色**：段彩の絵を 4×6 にし、下 3 段に「宇宙から見た地球」の色の絵を持つ（`hpxHypsoRealFace`）。海＝深さの青（0／−200／−3000／−7000 m の段）・陸＝気候場（`koppen-clim.png` の乾燥度）と標高・氷床＝気候場の極地（白）・南極の棚氷も氷の色。気候場が取れなければ緯度からの近似。
  シェーダは上の段（地図の色）と下の段（写実）を `WP.hpxLow.w`（写実の割合＝`hpxHypsoRealK(zoom)`）で混ぜる。unmap-equaltiles は z2 より引くと写実だけ・z2〜z3 で地図の色へ（`WORLD_REAL_ZOOM`）。口＝`equalTiles.hypso.real`・`?hpxreal=0` で切る。
  z2 より引いた所は国名・都市名も出さない（`worldContent.labelMinZoom`）。
- **極の筋**：寄せた地図（z5.5 より上）の段彩と陰影はまだメルカトルの画像タイル経由（`createHpxDemTiles`）＝緯度 85.05° より先を持てない。画像タイル層は端の行の縁を極まで伸ばす帯（極の蓋）を描くので、標高から作る絵では極へ集まる筋になっていた。
  陰影・段彩の層は蓋を描かない（`RasterLayerOptions.poleCaps: false`）。メルカトル経由に戻した時（`?hpxrelief=0`）は 85.05° より極側が陸の地色だけになる。

### 9.2 寄せた地図の段彩と陰影を EqualTiles のタイルのまま描く（2026-12-03）

Kenji さん「なんで南極に対して作った HEALPix の DEM を使用しないのですか」「これは HEALPix 化のミソ」。標高は EqualTiles なのに、描く時だけメルカトルの画像タイルへ引き直していた（`createHpxDemTiles`＝12/2 に既存の層を流用した近道）のをやめる。

- **鍵**（`packages/ortho-core/src/raster-hpx.ts`）：画像タイル層の z/x/y を EqualTiles の番地に読み替える＝z＝Norder・x＝面×2^z＋ix・y＝iy。親は (z−1, x>>1, y>>1)、祖先の絵の中の位置は (x, y) の下位ビット＝層の在庫・祖先の部分 uv・到着フェードはそのまま使える。絵の向きは列 ix・行 iy（標高タイルと同じ）。
- **選ぶ**：`source.hpx` の層は `selectHpxLOD`（ベクタのタイル・地面と同じ選び方）で選ぶ。
- **貼る**：1 枚ごとの格子（`hpxTileGeo`）。頂点は実際のタイルの位置の経緯度。極の隅の升は極の頂点を両隣の辺の経度に 1 つずつ置く（経緯度の平面では極は線）。経度 180° を跨ぐ 1 枚は ±360° の写しも出す。極の蓋は要らない。
- **段彩**：画素ごとの色＝タイルの向きに依らない。**陰影**：タイルの格子の軸は東西南北に沿わないので、画素の 1 歩が東・北へ何 m 進むか（局所のヤコビアン）で勾配を東・北へ直す（`hpxTileGrad`）。`shadeTile` に勾配を渡す道（`grad`）を足した＝MapLibre の式の deriv は「勾配 × 2^(−ex)」に等しい（同じ斜面でメルカトルの 1 枚と同じ色・検定あり）。
- **口**：globe は `type: "equaltiles-dem"` の hillshade／color-relief を既定でこの道で描く（`createHpxNativeDemTiles`）。`?hpxrelief=0` で前のメルカトル経由へ戻す。WebGPU・WebGL2 の両方。
- **絵づくりは worker**（2026-12-03・Kenji さん「陰影の絵はメインスレッドから外しましょう。低級機で重たくなります」）：勾配の直しと陰の色・段彩の色・ImageBitmap 化は役割 `relief` の worker（`packages/globe/src/relief-worker.ts`・頼む口は `relief-bake.ts`・画素の計算は `relief-pure.ts`）。標高の 1 枚は写しを転送する。worker が使えなければその場で作る。`?reliefworker=0` でメインスレッドへ戻す（切り分け用）。実測（Mac・CPU を 6 倍遅く）：メインスレッドで作ると 1 段の寄せで 50 ms 超のフレームが 9〜24 回（メルカトル経由は 1〜4 回）。
- **地面の窓は高緯度で経度方向に広げる**（`packages/ortho-core/src/ground.ts` の `lonWiden`）：窓は経緯度の矩形で、経度の幅は緯度に依らず一定だった＝極の近くでは近窓が視点の経度の細い扇だけを覆い、残りは 6 倍・36 倍粗い窓＝極のまわりに扇と鍵穴の形の粗さの段が出た（実機）。緯度 60° から 2 の冪で広げ、半幅が 180° に届けば −180…180 のちょうど 1 周。60° 未満は前と同じ値。
- **残り**：陰影はタイルの縁で隣を見ない（縁の 1 画素は片側の差）・陰影の絵作りは main の CPU（1 枚 512²）＝重ければ worker か GPU へ・細かい段の海の穴（親の引き伸ばし）は今までと同じ。

