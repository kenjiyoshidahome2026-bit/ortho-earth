# V3 の機能

本体の外に在る機能（どれもオプション）の説明。URL の引数は [url.md](url.md)、作りは [design.md](design.md)。

## ファイルを開く（オプション）

- 地図に落とすか、設定の画面の「ファイルの読み込み」で選ぶ。開けるのは 1 つで、次を開くと入れ替わり、データの範囲へ寄る（v2 と同じ）。口のプログラム（`drop/zone.ts` と、その先）は、設定を開いた時・ファイルを掴んで地図の上へ来た時・URL や道具が頼んだ時に、初めて読む（`app/main.ts`）。読む worker は、初めて開いた時に読み込む。
- KML のほかは、npm の `geopbf`（v2 と同じ読み手）で GeoPBF にしてから描く（KML は下の「KML」）。GeoJSON・NDJSON・TopoJSON・Shapefile（zip）・KML/KMZ・GPX・CZML・GML・FlatGeobuf・GeoPackage・GeoParquet・CSV/TSV/Excel・DXF・SpatiaLite・FileGDB（zip）・GeoPBF。`.gz` も可。zstd で縮めた GeoParquet は、`fzstd` をその時だけ読んで解く。
- 本体が知るのは、GeoPBF を入れた `Local`（`src/overlay.ts`）だけ。`globe.setLocal(l)` で全部の worker に渡し、重ねるデータと同じ絵にする。
- 1.5 MB までは丸ごと 1 つ。それより大きければ、段 6 までは点を間引いた全部、段 7 からは段 8 の升ごとに読む（`drop/pack.ts`）。
- 面の境をまたぐ大きい地物は、タイルの周りに切ってから描く（`src/clip.ts`）。
- 地物が自分で持つ色（GeoJSON の simplestyle＝`fill`・`fill-opacity`・`stroke`・`stroke-opacity`・`stroke-width`・`marker-color`。KML の Style も同じ名前にする）で描く。無い地物は既定の色。引いた時の間引いた形にも、この 6 つの属性だけは残す。
- 押した地物は青い印で囲み、属性の札を出す（`globe.pick` → 知らせは `feature`）。点・線・面の順に選び、建物より先。ファイルを読み直して当てるのは押した時だけ＝押さない間の負荷は無い。`?over=` のタイルも同じ（引いて集計で描いている間は除く）。札に出す属性は `index.json` の `fields`＝`[属性, 見出し, {値: 見せる字}]` の並びで決め、初めの物が題になる（無ければ全部をそのまま）。
- 注釈つきの GeoPBF（geoedit で描いた、`@shape`・`@icon`・`@text`・`@fill` など `@` で始まる属性を持つ地物。同じ属性の GeoJSON も）は、描いた時の見た目で出す（`drop/anno.ts`・`notes.ts`。形は geoedit と同じ `geopbf/edit/draw`）。面と線は地図に貼り（v2 は画面に描く＝建物の上に被さる）、印・絵・字・3D のピン・帯（`@poly`）・ぼかした面（`@blur`）は、地名と同じ字の画面に描く。`@tip` はマウスを乗せた時、`@pop` は押した時に出る（許した札だけの HTML）。`@pop` は 1 つずつ、属性の札と同じ所に出す（v2 は吹き出しを幾つでも）。指では、`@pop` が無ければ `@tip` を札に出す。

### 高さの押し出しと模型

- 高さの属性（`height`・`building:levels` など、v2 と同じ名前）を持つ面は立体にする（`src/extrude.ts`）。色は地物の色、無ければ高さで変わる v2 の色。押すと屋根の高さで囲む。面の大きさの真ん中の値が 500 m 未満なら地面に立て、下に重なる地図の建物を隠す。それより大きければ（県・国など）2,000 m の平らな台に載せる。
- 頁の URL の `?extrude=0` で切る。`?extrude=属性名,倍率` で属性と倍率を選ぶ。`?bottom=` は底の高さ（m の数・`ground`・`drape`）。
- 模型（`.glb`・1 つで完結した `.gltf`）は、位置を持っていればその場所に、無ければ落とした所の地面に置く（`drop/solid.ts`）。meshopt と Draco の圧縮を解く。開けるのは 1 つ。
- CZML の模型は軌跡の位置と向きで動く。
- v2 に在って、まだ無い物：模型を押して選ぶこと、形そのものの混ぜ合わせ（morph。v2 も動かさない）。
- 模型の中の動き（節の移動・回転・伸び縮みと骨組み）は、落とした GLB なら下の棒で再生・一時停止・動きの選びができ、CZML の模型は `runAnimations` が false でなければ動く。`drop/rig.ts` が頂点を計算し、`drop/dance.ts` が 1 秒に 30 回まで（低スペックモードは 15 回）入れ替える。画面の外・小さすぎる間は休み、動きを減らす設定の端末では止まって始まる。
- KTX2（Basis Universal）の絵は、npm の `three` に入っている変換器（wasm・約 0.5 MB）で素の画素に解く（`drop/ktx2.ts`）。読むのは、KTX2 を初めて開いた時だけ。3D Tiles と I3S の絵も同じ。圧縮したままでは持たないので、絵のメモリは減らない。

### 取っ手（置いた写真と模型を直す）

- 位置を持たない写真か模型を置くと、すぐ取っ手が出る（`drop/handles.ts`）。真ん中＝動かす、輪の丸＝回す、輪の四角＝大きさ、写真の四隅＝形を合わせる、✓＝終わる。設定の「動かす・大きさを変える」で、もう一度出せる。位置を自分で持つ模型は、設定から出した時だけ。
- 写真は、つまんでいる間は画面に直に描き、離した時に地図のタイルへ焼き直す。四隅は、へこむ形にはならない。直した位置は保存しない。

### 点の見せ方（混み具合の色・まとめた丸）

- 点だけのファイルは、設定の「点の見せ方」で、点・混み具合の色（ヒートマップ）・まとめた丸から選ぶ（`drop/crowd.ts`・`groups.ts`）。時刻や注釈を持つファイルと、見ている所だけを読むサービスでは出ない。
- まとめ方は v2 と同じ（半径 50 px、段 14 より寄ればばらばら）。丸を押すと、ばらける所まで寄る。1 つだけの点は、押すと札が出る。
- 混み具合の広がりと色は v2 と同じ。v2 は点が多いと一面の赤になるので、v3 は今の縮尺で一番混んだ所が赤になるように濃さを合わせる。平らな世界地図では出ない。

### 点群

- LAS・LAZ・COPC（`.copc.laz`）と、それが入った ZIP を落とすか、頁の URL に `?copc=https://…`（`&copcattr=` は出典）を付ける。開けるのは 1 つ。選び方と上限は v2 と同じ。
- COPC は、画面で点の間が 2 px（力の足りない端末は 3 px）より広い所だけ、要る節を範囲で読む（`drop/swarm.ts` が選び、`drop/cloud.ts` が worker で読む）。普通の LAS/LAZ は丸ごと読んで八分木を作る。2,000 万点まで。描くのは一度に 600 万点（同 200 万点）まで。
- 色：点が持つ色。無ければ高さの色。`?points=height`・`class`（分類）・`intensity`（強さ）で替える。
- 座標系：`?crs=EPSG:6677` の指定 → ファイルの中の WKT → GeoTIFF のキー。どれも無ければ、平面直角座標の 19 の系のうち、落とした所（ボタンで開いた時は画面の真ん中）から 60 km 以内に来る一番近い系と見なし、その系を知らせに出す。無ければ開かない。
- 高さ：標高ならそのまま。楕円体からの高さなら、点群の地面の点が地図の地面に合うように、全体を上げ下げする（v2 はジオイドの表で直す）。
- 描くのは `src/gpu.ts` の `POINT`：画面に向いた円。地図の建物には隠れる。影は落とさない。
- v2 に在って、まだ無い物：読んだ節の端末への控え・地面の色を付けることと地面からの高さの色・点の大きさや濃さの指定。

### シーン台本（`.scenes`）と KML のツアー

- `.scenes`（gzip も。`"type":"scenes"` と書いた `.json` も）を落とすか、頁の URL に `?scene=https://…` を付けると上演する。書式は v2 と同じ（`apps/japan-map/demo/scene-format.md`）。KML・KMZ に Tour が在れば、図形を開いてから上演する。
- 読める物：`view`・`glide`・`fade`（`dissolve` も）・`via`・`pre`・`travel`・`hold`・`orbit`・`rise`・`push`・`time`・`slide`・`look`・`sub`・題と字幕（言語ごと）、台本の `opening`・`ending`・`credit`・`light`・`date`・`utcOffset`・`mobile`・`waitLoading`（20 秒まで待つ）。
- KML のツアーの字幕：`AnimatedUpdate` の `gx:balloonVisibility` で開いた地物の `name` を、閉じるまで出す。下の行は `Snippet`、無ければ `description` の 1 行目（HTML の札が在るか 80 字を超える物は出さない）。Google Earth では同じ物が吹き出しになる。次の場所へ飛ぶ間は消す。
- KML のツアーの時刻：視点（`LookAt`・`Camera`）の中の `gx:TimeStamp` を、その場面の地図の時刻にする（太陽光の向きが変わる）。飛ぶ間に少しずつ移る。時間帯の無い物は UTC、日付だけの物は読まない。
- `drop/scenes.ts` が台本を「何秒の時に、どこから見るか」に直し、`drop/stage.ts` が毎コマ `jumpTo` で動かす（どちらも、開いた時に読み込む）。だから棒で好きな所へ動かせる。地図をつかむと止まり、▶ で続きの視点へ戻って再開する。別のファイルを開くと終わる。
- 終わると、始める前の画面へ帰る。× で時刻と太陽光も戻る。動きを減らす設定の端末では、止まった状態で始まる。
- 動く間は着く所を、着いて全部届いたら次の場面を、先に読む（`globe.expect`）。
- v2 に在って、まだ無い物：`l=`・`c=`（層と札）・`raster`・`preload`。飛行の道と秒は v3 の `flyTo` の物。KML の音は、v2 と同じく読まない。

### メルカトルのタイル

- EqualTiles とは別の読み手（`src/mercator.ts`。使う時だけ worker が読み込む）。`.pmtiles`・`.mbtiles` を落とすか、頁の URL に `?xyz=https://…/{z}/{x}/{y}.png`（下から数える `{-y}` も可。`&xyzmin=`・`&xyzmax=` は v2 と同じ、`&xyzattr=` は出典の文）か `?pmtiles=https://…` を付ける。
- 敷けるのは 1 つで、開いたファイルの下に入る。道の線・地名・建物は、その上に残る（v2 と同じ）。入り切りは重ねるデータのスイッチ、外すのは設定の画面のボタン。
- 絵のタイルは、地面の 1 枚（HEALPix の升）ごとに画素を引き直す。段は画面の細かさで選び、無いタイルは 4 段まで粗い所を引き伸ばす。緯度 85 度より極の側は、メルカトルに無いので下の地図のまま。
- ベクトルタイル（MVT）は、層の名前から決めた色で描く（style.json は読まない）。押せば属性の札が出る。v2 は MVT の MBTiles を断る。MLT のタイル（PMTiles・MBTiles・`.mlt` の URL）も同じに描く。
- PMTiles は要る所だけを Range で読む。MBTiles は 1 度だけ全部を読み、番地の順に並べ直す。
- `?xyz=` の型紙には `{quadkey}`・`{s}`（a〜c）・`{bbox-epsg-3857}`・`{TileMatrix}`〜も書ける。
- WMS は `?wms=<入口の URL>&wmslayers=<層,層>`、WMTS は `?wmts=<GetCapabilities の URL>&wmtslayer=<層>`（省けば最初の層。ウェブメルカトルの升だけ）。`&xyzattr=` は出典の文。
- 位置を付けた IIIF の絵（古地図など）は `?iiif=<注記の URL>`（Allmaps の注記も）か、注記の `.json` を落とす。写像と枠の切り抜きは v2 と同じ `geopbf/georef`、引き直しは `src/georef.ts`。
- 相手のサーバーが他の頁からの読み込み（CORS）を許していないと、何も出ない（わけはブラウザのコンソールに出る）。

### URL で開く（`?g=`）

- 落として開けるファイルなら、どれでも `?g=https://…` で開ける。`gh:user/repo[@版]/道` は GitHub のファイル。https だけ・256 MB まで・相手の CORS の許しが要る（どれも v2 と同じ）。名前に種類が無い URL は、中身の頭で JSON か GeoPBF かを決める。`.pmtiles`・`.tif`・`.copc.laz` は、要る所だけを範囲で読む。
- 頁の URL に視点が在れば、それを保つ。出典の欄には相手のサーバーの名前が出る。模型は `&at=経度,緯度[,向き[,倍率]]` に置く。
- フィーチャーサービス（ArcGIS の `…/FeatureServer/0`・`…/MapServer/0` と、OGC API – Features の `…/collections/名前`）も `?g=`。5 万件までは丸ごと、それより多ければ、止まるたびに見えている所の升だけを読み足す（`drop/service.ts`。その範囲が 10 万件を超える間は、寄るまで読まない）。
- v2 に在って、まだ無い物：読んだ升の端末への控え、鍵の要るサービス（`transformRequest`）。

### 3D Tiles と I3S（`?tiles3d=`・`?i3s=`）

- `?tiles3d=<tileset.json の URL>` と `?i3s=<SceneServer の URL>`（層を指さなければ `layers/0`）。`?g=` に渡しても、`tileset.json` と `SceneServer` は見分ける。開くのは点群と同じく 1 つだけ。
- 木と中身は worker が読み（`drop/tree.ts`・`tile3d.ts`・`i3s.ts`・`implicit.ts`）、どれを描くかは頁の側が選ぶ（`drop/tileset.ts`。`Swarm` の `posed` で網を渡す）。選び方は v2 と同じ：粗さが画面で 16 px（スマホなどは 24 px）を下回るまで細かくし、子が揃うまでは親を出しておく。GPU に置く量は 512 MB（同 160 MB）までで、越えたら全体を粗くする。
- 読める中身：b3dm・i3dm（5,000 個まで）・pnts（Draco も）・cmpt・GLB・glTF（点・Draco・meshopt・別のファイルの絵も）、外の tileset、複数の中身、implicit tiling（1.1 と 1.0 の拡張）。I3S は 1.6 からの 3D オブジェクトと統合メッシュで、経緯度の物。形は縮めていない方を読む。
- 高さ：どちらも、書いてある高さが楕円体からの物なら EGM96（`drop/egm96.bin`）で標高に直す（v2 の URL の口は直さない）。`&t3dh=<m>` を付けると v2 と同じく、直さずにその分を足す。
- 絵を貼った、向き（法線）の無い面は、どこも同じ明るさで描く。
- `?surfels=<束のフォルダー>` は、EqualTiles の kind `surfels`（点群から作った円盤・`drop/surfels.ts`）。木の選び方は I3S と同じで、描くのは Gaussian splat と同じ。円盤も地面を持っているので、地図の地面が 12 m 手前に在っても隠れない（v2 は、山の向こうの物も隠さない）。
- 地図の建物は消えない（v2 と同じ）。v2 に在って、まだ無い物：建物ごとの接地（`&i3sground=terrain`）、絵に書いた地物の番号（写真測量の分類）、implicit の subtree に書いた値。
- 属性（`drop/traits.ts`）：batch table（階層つきも）と `EXT_mesh_features`・`EXT_structural_metadata`、tileset・組・タイル・中身の metadata を読む。押した地物が青くなり、属性の札が出る。当たりは worker が、属性の在る中身の頂点の控え（`drop/kept.ts`。GPU に置く分とほぼ同じメモリ）で調べる。点群の点は押せない。I3S の属性は読まない（v2 と同じ）。
- 色分け：設定の「ファイル」の「色分け」で属性を選ぶ。数は小さい順に紫から黄（幅は読んだ分から決まる）、字は 10 色。`&t3dstyle=<style.json の URL>` で Cesium の 3D Tiles Styling（`color`・`show`・`defines`）も使える（`drop/tint.ts`）。正規表現・`vec`・`pointSize` は読まず、半透明は不透明で描く。出さない地物は 1 点に潰すので、影も落とさない。

### Gaussian splat

- `.ply`・`.splat`・`.spz`・`.ksplat`・`.sog` を落とすか `?g=` で開く。3D Tiles の中の物（`KHR_gaussian_splatting`・古い草案・SPZ の圧縮）も描く。550 万個まで。開けるのは点群などと合わせて 1 つ。三角形の `.ply` は読まない。
- 位置を持たないファイルなので、横は真ん中（中央値）を落とした所に、縦は下から 2% の高さを地面に合わせ、1 単位を 1 m と見なして北を上に置く（v2 はファイルの原点を置く所にする）。向きと倍率は `&at=経度,緯度,向き,倍率`。
- 読み手（`drop/splat-files.ts`）は `sdk/splat` から写した。`drop/splats.ts` が worker で置く形に直し、`drop/splat-draw.ts` が描く。どれも初めて開いた時に読み込む。
- 地図を描き終えた後に、奥から順に透かして重ねる。地図の建物と地形には隠れる。並べ替えは GPU で、見る向きか数が変わった時だけ。数は、画面で占める画素の 2 倍まで（濃くて大きい物から）。見る向きで変わる色も描き、力の足りない端末では 1 次までにする。
- 影は落とさず、押しても選べない。平らな世界地図では描かない。

### 絵（GeoTIFF・GeoPackage・写真・KML の重ね絵）

- どれも落とした時に 1 度だけ小さいメルカトルのタイルに焼き（`drop/images.ts`）、上のタイルと同じ口で敷く。だから敷けるのは、タイルと合わせて 1 つ。描く worker は要る 1 枚だけを読むので、大きい写真でも全部を持たない。
- GeoTIFF（`.tif`・`.tiff`、頁の URL の `?cog=https://…`）は v2 と同じ `geopbf/cog` で読む。長い辺が 4096 画素を超える物は、引いた時の分だけを焼き、寄った時は元のファイルから要る所だけを読む。位置の情報が無い物と、`geopbf/cog` が知らない座標系は開けない。
- 写真（png・jpg・webp・gif・avif）は、落とした所を真ん中に、画面の半分の幅・北を上にして置く（v2 と同じ）。長い辺は 4096 画素まで。置いた後は、下の取っ手で動かせる。
- KML の重ね絵（GroundOverlay）は、KMZ の中の絵も、外の URL の絵も貼る（相手が CORS を許さない絵は枠だけ）。`LatLonBox` の回転と `LatLonQuad` も。同じファイルの図形も一緒に描く。
- GeoPackage は、絵のタイルの表が在ればそれを、無ければ図形を開く（v2 と同じ）。

### KML（OGC KML 2.3）

- KML・KMZ だけは `geopbf` を通さず、`drop/kml.ts` が読む（XML は `drop/xml.ts`、描く物への振り分けは `drop/kml-draw.ts`、画面の絵は `drop/kml-show.ts`）。2.0〜2.2 と Google の `gx:` も同じ読み方。名前空間の接頭辞は何でもよい。UTF-16 と、宣言の在る Shift_JIS なども読む。
- KMZ の主な文書は、書庫の根に在る最初の `.kml`（仕様の附属書 C）。`NetworkLink`・外の `styleUrl`・絵は、書庫の中か https を辿る。外へのリンクは 6 段まで、外のファイルは 300 まで、同じ文書は 1 度だけ。KMZ の中は段も数も限らず、要る物だけを、一度に 32 個まで解く（`drop/archive.ts`）。
- `visibility` が 0 の物と、その中の物は初めは出さない。在れば「ファイルが隠している物も出す」の印が出る。全部が隠れているファイルは、全部を出す。
- 高さ：`altitudeMode`（`seaFloorAltitudeMode` も。海底は地面と同じ扱い）と `extrude`。空中の線と幕は `drop/notes.ts`、空中の面と壁は網。`gx:altitudeOffset` も足す。
- 見た目：`Style`・`StyleMap` の normal・`LineStyle`・`PolyStyle`（`fill`・`outline`）・`IconStyle`（絵・色・倍率・`hotSpot`・向き。3,000 個まで、超えたら点）・`LabelStyle`・`colorMode` の random・`BalloonStyle` の `text` と `$[名前]`。
- 何段もの重ね絵（SuperOverlay）：`Region` の `minLodPixels` から「どの細かさから出すか」を決め、引いた時の分だけを焼く。寄った時は、見えているタイルに掛かる絵だけを KMZ から開く（`src/quilt.ts`）。外の URL の絵は、初めに読む（300 まで）。
- 時刻：`TimeSpan` は、入れ物の分も受け継いで、その間だけ出す（画面に貼る絵も）。`Track`・`MultiTrack`（`interpolate` が 0 なら、区切りの間は止まる）は軌跡。`TimeStamp` は属性に出すだけ。
- `ScreenOverlay` は画面に貼る。文書の `LookAt`・`Camera` が在れば、初めの視点にする。`Model` は glb・glTF だけ。
- 写真（`PhotoOverlay`）：`Camera`（か `LookAt`）と `ViewVolume` が在れば、撮った所から `near` の距離に、撮った向きで立てる（`drop/photos.ts`）。形は矩形・円筒・球、`rotation`・`color`・時刻も効く。印か写真を押して「写真の中に入る」と、目を撮った所に置く：引く＝見回す・ホイール＝寄り引き・棒＝写真の濃さ（今の景色と見比べる）・Esc＝元の所へ戻る。中に居る間は、写真をいつも一番前に描く。`ImagePyramid` は、見えている所のタイルだけを、画面に見合う細かさで読む（https と KMZ の中。相手が CORS を許す事）。`ViewVolume` の無い物は点だけで、押すと札に写真。
- KML を縮めただけの `.kml.zip` も開く（Shapefile が入った .zip は、いつも通り Shapefile として読む）。
- まだ無い物：COLLADA の模型（場所の点だけ）・重ね絵のほかの `Region`（いつも出す）・`maxLodPixels`・`NetworkLink` の読み直しと `NetworkLinkControl`・`Update`・`StyleMap` の highlight・重ね絵の時刻（いつも出す）・`Track` の `angles`・ツアーの `AnimatedUpdate`（吹き出しの開け閉めは字幕にする。他の書き換えは読まない）・`SoundCue`・`TourControl`。

### 時刻で動く軌跡（CZML・GPX・KML の Track）

- 時刻の付いた線を抜き出して（`drop/track.ts`）、今の時刻の所に点・絵・名前を、通った所に線を描く（`drop/play.ts`）。残りの図形は、いつもの通り。補間・出ている区間・線の範囲・見た目の決まりは v2 と同じ。慣性系の軌道（人工衛星）も読む。
- 時計は地球の時刻そのもの（`globe.setRate`）なので、太陽光を入れていれば昼と夜も一緒に動く。CZML に時計が在ればそれ、無ければ全部が入る範囲を 2 分で繰り返す。操る棒は、時刻の付いたファイルを開いている間だけ出る。閉じると、時刻は開く前に戻る。
- 動くのは字と同じ 2D の canvas だけで、地図の絵は描き直さない（日の向きのために、地図の時刻で 1 分ごとに 1 回）。線の点は 1 本 2 万まで。
- 9 km より低い所は、地面に潜らないよう地面まで上げる。建物や山の後ろでも隠れない。
- CZML の面と線は、書いてある色・縁・太さ・高さ（`extrudedHeight`）で描く。色が書いてなければ、いつもの色。地面に沿わせない線は、空中に大円で描く。`availability`・`show` で出入りする物は、出入りがあった時だけ、出ている地物の GeoPBF をつなぎ直して地図に貼る（`drop/moments.ts`。1 秒に 4 回まで）。出入りする県ほど大きい立体だけは、台に載せずに地面へ貼る。
- v2 に在って、まだ無い物：他の軌跡から見た線（`path.relativeTo`）・線の光や縁の模様。

### 別の標高データ（`?dem=`）

- `?dem=<{z}/{x}/{y} の URL>`・`?dem=<.pmtiles>`（MapLibre の raster-dem。`&demenc=terrarium`（既定）`|mapbox|gsi`・`&demmin=`・`&demmax=`（既定 14））と、`?dem=<layer.json>`（Cesium の quantized-mesh。楕円体の高さを EGM96 で標高に直す。標高で配る物は `&demheights=orthometric`）。`&demattr=<出典>`。名前は v2 と同じ。開いた時にだけ決まる（途中で替えられない）。
- 山の形・陰影・建物や木の足元・地名の高さが、どれもその標高になる。値の無い所（範囲の外・海・無効の画素）は、いつもの標高のまま。月や火星には効かない。
- worker が、地面の 1 枚ごとに 129 × 129 の格子へ引き直す（`src/relief.ts`）。quantized-mesh はタイルごとに 128 × 128 の画素へ焼いてから、同じ道を通る（`src/qmesh.ts`）。無いタイルは 3 段粗い所まで探す。
- v2 に在って、まだ無い物：Cesium ion の鍵で開く口、高さの誇張、`&demdtm=1`（V3 では何も変わらないので読まない）。

### 格子データ（ボクセル）

- NetCDF（`.nc`・classic の CDF-1/2/5）を落とすか `?g=` で開く。Zarr（v2・v3）は `?g=https://…/名前.zarr`。3D Tiles の中の格子（`EXT_primitive_voxels`・`3DTILES_content_voxels`、箱・経緯度・円柱）も描く。開けるのは点群などと合わせて 1 つ。
- 描き方は 3 つ：霧（値を濃さに）・升・等しい値の面。設定の「ファイル」の下で、描き方と変数を選ぶ。時刻の軸があれば、下の再生の棒で動く。押すと、当たった所の値の札が出る。
- URL：`&variable=` `&render=volume|blocks|iso` `&opacity=` `&colormap=` `&threshold=` `&clip=`（6 つの 0〜1） `&frames=0,24` `&range=` `&heights=`（下と上の m）。名前は v2 と同じ。
- 気圧の面は標準大気の高さに直す。間が不ぞろいな高さは、等しい間に引き直す。大きい格子は、長い軸から半分に間引く。
- 読めない物（v2 も同じ）：NetCDF-4（HDF5）、blosc で縮めた Zarr、`.vox`・`.npy`。
- 読み手は `drop/grid-files.ts`、描き方は `drop/grid-draw.ts`（地図を描き終えた絵の上に、奥行きを見ながら重ねる）、画面との間は `drop/voxels.ts`。初めて開いた時に読み込む。

### 外の地図の style（`?style=`）

- `?style=<MapLibre の style.json の URL>`（https だけ）で、V3 の地図の代わりにその地図を描く。視点が URL に無ければ、style の `center`・`zoom` へ行く。閉じるボタンか設定の画面で、いつもの地図に戻る。メルカトルのタイルと同じ 1 つの席を使う（同時に 1 つだけ）。
- 描く層：`background`・`fill`（模様も）・`line`（破線・`line-gap-width`・`line-offset` も）・`circle`・`raster`・`symbol`（点の字と絵・線に沿う字。色を塗り替える絵＝SDF も）・`hillshade`・`color-relief`・`heatmap`。`line-pattern` と `line-gradient` も引く。供給元：`vector`（TileJSON・`tiles`・`pmtiles://`。MVT と MLT）・`raster`・`geojson`。式と古い書き方は、MapLibre の本家の評価器（`@maplibre/maplibre-gl-style-spec`）で読む。
- `fill-extrusion` の層を持つ style では、V3 の建物・木・鉄塔をそのまま立てる（style の立体は描かない）。持たない style では、V3 の建物も出さない。`background` の無い style は、V3 の地図の上に重ねる。
- 面と線は worker が地面の 1 枚の絵に焼き（`src/sheet.ts`）、字は地名と同じ 2D の canvas に描く。書体は V3 の物を使う（`glyphs` は読まない。太さと斜体だけ `text-font` の名前から）。山の形・昼夜・文字の重なりの処理は、いつもの地図と同じ。引いた地球（zoom 3 より外）は、いつもの写真。
- 陰影（`hillshade`）と標高の色（`color-relief`）は、V3 が地面に使っている標高から作る（`src/shading.ts`。式は v2 と同じ）。`?style=` では style の標高タイルを取りに行かない（別の標高は `?dem=` を足す）。`maplibre/` では、その層の源の標高で地面を立て直す。`hillshade-illumination-anchor` は見ず、いつも北が上の向き。
- 混み具合（`heatmap`）は地面の絵に焼く＝地形に沿い、半径は絵の段ごとの px。v2 と MapLibre は画面で足す。
- 描けない層は数えて知らせ、わけを console に出す：`image`/`video` の供給元など。他に、線の上の絵の繰り返し・`global-state`・`mapbox://` も、まだ無い。

## 配色と、表示の入り切り

設定の画面で選ぶ。中身は `src/themes.ts`（色と入り切り）と `src/signs.ts`（道路番号の標識）。色と名前は v2 から。

- 配色：標準・白地図・ダーク・セピア。URL は `?c=mono`・`dark`・`sepia`。タイルの絵は標準の色のまま持ち、描く時に陸・水・緑の割合を見分けて塗り替える（`shaders.ts` の `themed`）＝切り替えてもタイルを作り直さない。標準でない間は、引いた所の衛星の絵を使わない（zoom 3 より引いた地球の写真は、どの配色でも同じ）
- 入り切り（設定の画面のスイッチ。スイッチは 2 列に並び、スマホの縦の幅では 1 列）：地名（国境と川の名前も）・道路・鉄道（駅名と索道も）・等高線・道路番号。URL は `?l=place,road,rail,contour,shield`（出す物の並び。無ければ地名・道路・鉄道）
- 等高線：地面の網の標高から、画素ごとに引く。間隔は 15 m から、1 つ引くごとに倍。4 本ごとに濃い線。傾けても出る
- 標識：道の束の `ref` から。日本は国道のおにぎりと高速の緑の札だけ（県道は出さない）、他の国は白い札。zoom 13 から

## 地図の道具（オプション）

- 右クリック（指なら長押し、キーなら Shift＋F10）で一覧が出る：この地点へ寄る、座標をコピー、距離・面積の測定、断面図。計測と断面図は設定の画面からも、計測は M でも始められる。動かした右ドラッグは、いつも通り回す・傾ける。
- 道具の本体と文言（`public/kit.json`・25 言語）は、初めて使う時に読む。文言は v2 の訳から `node tools/make-kit.mjs` で作る。
- 外枠（出典・知らせ・開いた時の幕）・ファイルを開く口・保存・上演と再生の文言は `public/words/<言語>.json`（英語＋25 言語＝26 言語。その言語の 1 つだけを読む・`kit/say.ts`）。文言を足す時は、25 の表の全部に足す（`tests/words.test.mjs` が抜けを止める）。v2 の表に無かった地形の種類と星座の名前は `node tools/fill-words.mjs` で足す。
- 線の引き方は共通：押す＝点、続けて 2 度押す＝終わり、Esc＝終わり→消す→閉じる。使っている間は `globe.claim` で押した点を受け取り、建物や地物は選ばない。線は地図の上の別の canvas に描く＝指を動かすだけでは地図を描き直さない。
- 計算は v2 と同じ測地線（距離は Vincenty、面積は等積緯度の球面過剰）。楕円体は今見ている星の物なので、月や火星でも測れる。
- 断面図は 10 m に 1 点（120〜1000 点）。画面に出ている地面ではなく、点の間隔に見合う段を worker が束から読む（`globe.elevations`）。`?dem=` の標高も使う。グラフは PNG、経路は高さの付いた GeoJSON で保存できる。「3D で切る」は、経路を切り口にして片側の地形だけを塊で残し、切り口が正面に来る向きへ回る（`kit/slab.ts`・`data/cut.ts`）。「反対側を残す」で裏返す。輪になった経路は内側を残す。500 km までの経路で、地球儀の時だけ。
- 画面の保存（⌘／Ctrl＋S）は、地図・字・計測の線に出典を焼き込んだ webp（Safari は png）。平面図の印刷（⌘／Ctrl＋P）は、今の中心を真上から北を上に、縮尺 1:2,500〜1:250,000・A4／A3 で組み、PDF は紙の実寸なので 100 % で刷れば縮尺が合う。どちらも指の端末には出さない（v2 と同じ）。
- 刷る絵は `globe.plan` が写す：カメラを一時だけ紙の大きさに替え、6 倍の望遠で見る（建物が外へ倒れない）。太陽光は切る。写す間、画面は前の絵のまま止まる。
- QR コード（今の視点の URL と、その URL のコピー）、全画面（Z）、現在地（ボタンか @・もう一度で印を消す）。QR に入るのは 134 バイトまで（v2 と同じ）。

### 日影と見える範囲

- 高さの升目（`kit/surface.ts`）：地形は束の細かい段から（`globe.elevations`）、建物と開いた立体は、真上から写した奥行きから（`globe.tops`）。測る間だけ、画面は前の絵のまま止まり、範囲の建物を細かい形で読む。木は入れない
- 日影（`shade.ts`）：冬至の 8〜16 時（真太陽時）に影になる時間の段か、その時刻の影。zoom 15 から、画面の範囲（一辺 3 km まで）。測る高さは 1.5・4・6.5 m。外の建物の影も入るよう、300 m 外まで測る。建物の中は数えない
- 見える範囲（`sight.ts`）：押した所（建物なら屋根）から見える所を塗るか、2 点の見通し線。地球の丸みと大気の屈折（0.13）を入れる。6 km を超える見通し線は、地形だけで測る
- 計算は `field.ts`（画面に依らない・`tests/field.test.mjs`）。結果は `drape.ts` が、地図の奥行きから地点を戻して地面と屋根に貼る（`globe.setVeil`）

## 画像タイル・衛星画像・2 枚の比較

衛星画像と比較は、右クリックのメニューと設定から使う。画像タイルは日本だけの物なので、設定には出さない（URL で指定する）。

- **画像タイル**（`kit/rasters.ts`・`?r=gsi-photo,flood-max`）：地理院の写真・標準地図・淡色地図・色別標高図のどれか 1 つを下敷きに、陰影起伏図と洪水浸水想定を透かして重ねる。台帳は v2 と同じ。1 つの `Mercator` に `upon`（上に重ねる絵）と `alpha`（濃さ）でまとめる＝開いたファイルのタイルと同じ 1 つの場所を使う。
- **衛星画像を探す**（`kit/satellite.ts`・`kit/tellus.ts`）：画面の真ん中が写っている日を、Sentinel-2（Earth Search）と Tellus（PALSAR-2・PALSAR・AVNIR-2・GCOM-C の海面水温）から探し、COG を要る所だけ読んで敷く。Tellus の URL は 1 時間で切れるので、403 なら 1 度だけ作り直す（`renewing`）。
- **2 枚を比べる**（`kit/compare.ts`）：左側にもう 1 つの地球儀を重ね、境目のつまみで見比べる。`globe.accompany(lead)` が、同じコマで同じ視点・時刻・配色に合わせる。左には、開いている間に右に敷いた画像を選べる（1 枚も無い間は、衛星画像を探すボタンを出す。日本だけの地理院の地図は選択肢に出さない）。点群・3D Tiles・模型は左には出ない。地図を 2 つ描くので、開いている間だけ負荷が増える。

## 歩く視点と動画（`kit/walk.ts`・`drop/film.ts`）

- **歩く**：右クリックの「この辺りを歩く」。本体は `globe.stand({ lon, lat, bearing, look, eye })` で人の目の高さに立つだけで、鍵と速さは道具が決める（V2 と同じ：1.4 m/秒・Shift で 3 倍）。壁は、進む先へ線を 1 本飛ばして調べ（`globe.wall`。建物を選ぶ時と同じ仕組み）、1 m 手前で止まる。答えが届くまでは進まない。見るのは地図の建物だけで、落とした模型や点群は通り抜ける。検索などで他へ飛べば、歩くのは終わる。
- **動画**：シーン台本（`.scenes`・KML の Tour）を開いた時の棒の「⤓」。画面の収録ではなく、`globe.studio()` で 1 コマずつ、見える物が届くのを待って描き、WebCodecs の H.264 と `drop/mp4.ts` で MP4 にする。画面より大きい 4K も焼ける。音（音楽の 1 曲）は長さに合わせて切る。出典は、台本と地図の両方を焼き込む。書く間、画面は前の絵のまま止まる。
- 試し：`node tests/film.mjs`（この試験の Chromium には H.264 が無いので、符号化だけ作り物）。

## 夜の窓明かりと仕上げ（`kit/finish.ts`・オプション）

- **窓明かり**：設定の「夜の窓明かり」か `?windows=1`。既定は切。太陽光を入れた夜に、建物の壁へ窓の灯りを描く（`globe.setWindows()`・`shaders.ts` の `windows`。格子・点く割合・色は V2 の `cityWin` と同じ）。絵は持たず、画素ごとの計算だけ。形の細かい建物・3D Tiles・模型には点かない（V2 と同じ）。`light` のあるシーン台本では自動で入り、閉じると戻る（`light.cityLights: false` で入れない）。
- **夜更けの窓**：窓は、暗くなった頃の数を 100% として、19 時から深夜 1 時にかけて 1 つずつ消えて 50% になり、朝 5〜7 時に戻る（数は `style.ts` の `WINDOWS`、式は `shadow.ts` の `windowsLit`）。時刻は、見ている場所の太陽の時刻。消える順は窓ごとに決まっているので、時刻を動かしてもちらつかない。引いた時の街の灯の絵・道・壁の根元の街灯は、朝まで変わらない。
- **仕上げ**：`globe.setFinish(finish({ bloom, vignette, fxaa, tonemap, lut }))`。設定の名・既定・範囲・掛ける順は V2 の `map.setPostProcess` と同じ。地図の絵だけに掛かり、字と印には掛からない。画面いっぱいの絵を 1 枚挟むので、要らないコマ（`wanted` が偽）では挟まない。平らな世界地図では掛けない。
- 窓明かりには、灯りのにじみ（`NIGHT_GLOW`）も掛ける。昼と低スペックモードでは掛けない。V2 とは、にじむ明るさの境だけ違う（0.6 → 0.45。窓が小さく、V2 の値ではほとんどにじまない）。

## 国別データの塗り分け（`choro/`・オプション）

設定の「国別データの塗り分け」か URL の `?choro=` で開く。平らな世界地図（Equal Earth＝正積）の国を、台帳の数字で塗る。v2 の `/equal/` の主題図を引き継いだ物で、題の名前・分け方・色も同じ。

- 題：政治区分・地域・人口・人口密度・GDP・1 人あたり GDP（名目と購買力平価）・1 人あたり GNI・人間開発指数・殺人率・面積。年の棒を引くとその年の値、右端は国ごとの一番新しい値。国を押すと、値と年が札に出る。
- **CSV**：札の「CSV を開く」か、地図に落とす。国の記号（ISO の 2 字・3 字・番号、IOC）か名前（英語・日本語・表示の言語）に一番多く当たる列を、国の列とみなす。数の列は、正と負が在れば 0 を真ん中に、3 桁より広ければ桁で、ほかは同じ数ずつ 7 段に分ける。20 種類までの字の列は、種類で塗る。緯度・経度か WKT の列が在る CSV は、これまで通り点や面として開く。UTF-8 と Shift_JIS を読む。ファイルは端末の外へ出ない。
- 開いている間は、昼夜の光を切り、白地図にする。閉じると戻る。球に戻しても塗りは残るが、zoom 3 より引くと写真の地球になり、塗りは見えない。
- 形は世界時計と同じ `public/pages/clock-lands.geopbf`（Natural Earth 5000 万分の 1）で、海外の県などを台帳に合わせて本国から分ける（`choro/lands.ts` の `APART`）。クリミアは台帳の独立した 1 件（係争地）として扱い、ロシアにもウクライナにも含めない。ジブラルタルやトケラウなど、この縮尺に形の無い所は塗れない。
- 数字は World の NationDB（GitHub Pages の `ortho-data`）を、開いた時に読む。

## 日本のデータ（`japan/`・オプション）

日本だけの物なので、設定の画面には出さない。日本の中での右クリックの「日本のデータ」で、左上の札から 1 つ選んで地図に載せる。載せた物は、落としたファイルと同じ道（`Openers.file`）で開く。見た目（`Dress`）だけを札が決める：属性の値で色を引く `style.by`、札の見出し `fields`、出典 `credit`、範囲の外を捨てる `within`。

- **全国の市区町村**：国勢調査の人口・増減・高齢化など。境と数字は `tools/make-cities.mjs` が 1 つの TopoJSON（約 0.8 MB・`public/japan/`）に焼く。数字を替える時は、色の表だけを替える。
- **真ん中の市区町村**：町丁目（2015・2020 年）、登記所の地図、農地の区画。登記所の地図は G空間情報センターの配布物を読む。任意座標の筆は遠くに散らばるので、市区町村を囲む箱の外を捨てる。荒川区は任意座標だけなので開かない。
- **鉄道**：国土数値情報の路線と駅を、新幹線・JR・公営と第三セクター・民鉄に色分けする。
- **施設と地形の名前**（`japan/names.ts`）：URL の `?l=place,road,rail,facility,landform` で出す（設定には出さない）。地理院の注記と、V2 の施設の台帳から、画面の範囲の分だけ読む。初めは切ってある。
- 試し：`node tests/japan.mjs`（網の先の本物を読む。登記所の地図だけは作り物）。

## 図形の編集とクラウド（`edit/`・オプション）

右クリックか設定の「図形の作成・編集」で、V2 と同じ npm の部品 `geoedit` を載せる。本体（`src/`）は知らない。使うまで読まない（約 60 KB・gzip）。

- **受け渡し**（`edit/open.ts`）：開いているファイルが在ればそれを、無ければ geoedit が端末に控えた前の続きを編集する。× で終えると、結果を開いたファイルとして貼る（`Openers.file`）。描くために属性を替えたファイル（注釈・重ね絵・時刻つき）は、元のままの GeoPBF を `Local.whole` に持たせ、編集で属性を失わない。
- **確定した図形**（`edit/layer.ts`）：編集の間だけ、地図の上の 1 枚の canvas に描く。画面に掛からない物を飛ばし、画素より細かい曲がりを省く。地図は描き直さない。選んだ物・印・取っ手は geoedit が描く。
- **編集の間**：真上から見る（`globe.setMaxPitch(0)`）。1 文字のキーと Esc は geoedit の物。右クリックの一覧も geoedit の項目に替わる。URL に `edit=1` が付く（ログインから戻った時に、続きから開くため）。
- **クラウド**（`edit/cloud.ts`）：V2 と同じ置き場の `/auth`・`/me`（www.ortho-earth.com だけに在る）。保存した物は gzip なので、開く時に解く。
- **大きいファイル**：64 MB か 200 万頂点を超えると、属性・色・頂点の移動だけ（geoedit の大規模モード・V2 と同じ）。V3 では試していない。

## 保存とオフライン（オプション）

- 設定の画面の「オフライン用の保存」を初めて押した時に `save/` を読む。今の画面の範囲（北を上に真上から見た広さ）を、大きさを見せてから端末（IndexedDB）に取る。1 度に段 12 で 3000 枚まで。
- 取る側は、地図と同じ読み手に同じタイルを頼ませ、その Range の頼みと答えをそのまま覚える。`public/sw.js`（Service Worker）が、同じ頼みに覚えた答えを返す。束の形式も本体も、保存を知らない。
- Service Worker は最初の保存の後に付け、最後の範囲を消すと外す。保存しない人には何も増えない。
- 頁そのものは、組み立てた版（`npm run build`）だけが端末に写る。`npm run dev` では、頁は手元のサーバーが返す。
- 保存した範囲の地名は、いつもの検索の欄に混ざる（同じ場所は 1 つにまとめる）。住所の検索は通信が要る。
- 範囲の外は、引いた時の粗いタイルだけが出る。月などの他の星は、標高の束を保存しない（絵の球で出る）。

## データを足す口（`data/`・オプション）

プログラムから配列や GeoJSON を渡して描く。名前と読み方は V2 の `map.addData`・`addCells`・`addH3`・`addContour`・`addScreenGrid`・`addAggregate` と同じ。例は `data/example.html`。

```js
import { dataLayers } from "/data/index.ts";
const data = dataLayers(globe);
data.addData(rows, { kind: "arcs", getSourcePosition: d => d.from, getTargetPosition: d => d.to, getColor: [255, 120, 0] });
await data.addH3(points, { res: 7, extrude: { height: ["*", ["get", "count"], 100] } });
```

- **上に描く物**（GPU）：`points`・`arcs`・`trips`・画面の升。`setFilter`・`setBrush`・`setMask` は、作り直さずに効く。`trips` は `setCurrentTime`・`animate`・`useClock`（地図の時計）。地形に隠すのは `depthTest: true` の時だけ。平らな世界地図には出ない。
- **地面に貼る物**：`polygons`・`paths`・升目（`grid`・`mesh`・`geohash`・`quadkey`・`s2`・`h3`）・等高線。開いたファイルと同じ道（GeoPBF）を通る。
- **立てる物**：`columns`、`getElevation` のある `polygons`、`extrude` のある升目。不透明。
- `layer.pick(x, y)` と `data.pick(x, y)` は、渡したデータの 1 つ（`object`）を返す。地図で押した時は、いつもの出来事 `feature` に `from`（層の名前）と `index` が付く。
- **立体の層**（`data/scene.ts`）：`sceneKinds(data)` を呼ぶと、`addData` の `kind` に `instanced`（同じ形をたくさん）・`billboards`（立つ絵）・`labels3d`（立体の字）が増える。名前と読み方は V2 の `@ortho-earth/scene` と同じ。
- **three.js**（`data/three.ts`）：`addThree(globe, { origin, setup(THREE, scene, h), update(dt, h) })`。地図の GPUDevice を使い、地図の奥行きで隠れる。単位は m で、x＝東・y＝北・z＝上。V2 と違い、いつも WebGPU で描き、`setup` は頁と同じ所（worker でなく）で動く。`update` が `true` を返す間、描き続ける。three は使う時だけ読む。
- **1 つの形を指す**（`data/focus.ts`）：`const f = focusOn(globe)`。`f.spotlight(面)` は周りを暗く覆い、範囲を返す。`f.outline(面か線, { color, width })` は縁を引く。null で消える。GeoJSON をそのまま渡す（国の形は V3 が持たない）。引いた地球・平らな地図でも出る。範囲へ寄るなら `globe.flyTo(fitView(範囲, 幅, 高さ))`（`src/camera.ts`）。面どうしが重なる集まりは、重なった所も覆われる。
- **画像のタイルを重ねる**（`data/pictures.ts`）：`const p = pictures(globe); p.add("flood", m, { opacity: 0.6 })`。`p.set`・`p.order`・`p.remove` で、濃さ・入り切り・順を替える。`m` は `src/mercator.ts` の `Mercator`。`globe.setMercator` と同じ席を使うので、頁で両方は使わない。濃さを替えると、地面の絵を作り直す。
- 建物を隠すのは `globe.setBuildings(false)`、字の上に自分で描くのは `globe.addDrawing({ draw, hit, step })`（いくつでも足せる）。
- **たくさんの面の色を替える**：`polygons` と `paths` の層の `l.setColors({ getFillColor, getLineColor })` は、番号ごとの色の表だけを worker に渡し、地面の絵を描き直す（V2 の `map.paintTable` に当たる）。新しい絵ができるまで、前の色が残る。立てた物は作り直す。自分で色の表を作るなら `globe.paintSheet(id, Uint32Array)`。
- **切り抜く**（`globe.setCut`・`data/cut.ts`）：多角形（64 点まで）の内側だけを残すか、内側を消す。面の列（`planes`・16 まで）でも切れ、切り口に線を引ける（`edge`）。配列で渡せば 8 つまで重ねられる。`ground: false` なら模型だけを切る。地面・道・建物・木・電線・模型・地名に効き、点群と頁が足した層には効かない。切っている間、太陽の影は出さない。切った画素を捨てる描き方は、初めて切る時に組む＝使わない人の負荷は無い。`await cutOut(globe, { box: { center, size: [500, 500] } })` は、箱の形にして切り口に土の壁を付ける。戻り値を呼ぶと元に戻る。
- **地球を透かす**（`data/clear.ts`）：`const c = seeThrough(globe, 0.7)`。地面の絵を暗い色へ寄せ、地下に置いた点や弧（`altitude: "absolute"` で高さを負に）を見せる。`c.set(0.3)`・`c.remove()`。
- 自分の種類は `data.kinds.set(名前, (globe, data, options) => layer)`。GPU で描くなら `globe.addExtra({ veil, hit })`、地面に貼るなら `globe.setSheet`。

## ほかの頁の部品として使う（`part/`・オプション）

同じリポジトリの頁（`apps/` など）が、V3 を部品として使うための入口。先に `npm ci --prefix v3`。

```js
// vite.config.js
import { v3Part } from "../../v3/part/vite.mjs";
export default defineConfig({ base: "/onsen/", plugins: [v3Part()] });
```

```js
import { openPage } from "ortho-earth-v3";
import { cutOut } from "ortho-earth-v3/data/cut";
const globe = await openPage({ target: document.getElementById("globe"), view: { lon: 139.7, lat: 35.7, zoom: 12 }, lang: "ja" });
```

- import できる物の一覧は `package.json` の `exports`。一覧に無い名前は、組み立てが止まって知らせる。
- `openPage` は、地球儀に、出典・縮尺・押した地物の札・URL の `#` の視点だけを付ける。検索・設定の画面・ファイルを開く口は付けない。何も要らない頁は `createGlobe` を使う。
- V3 が頁と一緒に配る物（空の絵・粗い世界・言葉の表＝約 5.6 MB）は、組み立てた頁の `<base>v3/` に写る。使う時にだけ読む。
- V3 のプログラムは、使う頁ごとに束ねる。頁の間で 1 つを分け合う仕組み（v2 の共有エンジン）は、まだ無い。
- **npm に出す物**は `npm run pack:npm` が `v3/npm/` に組み立てる（名前は `@ortho-earth/v3`・中身は .js と .d.ts・Cesium の口は入れない）。使う人の手順書は `apps/www/public/start-v3.md`。`npm run test:npm` が、空のプロジェクトに入れて手順のとおりに動かす。
- 見本は `part/example/`。検定は `npm run test:part`（開発の時と、別のパスへ組み立てた時の両方で開く）。

## V3 の頁（`pages/`）

V2 の頁（`apps/`）を V3 へ移した物。`<名前>.html` を `v3/` の直下に、プログラムを `pages/<名前>/` に置く。組み立てると `/v3/<名前>` で開く。

- 共通の器は `pages/page.ts`：`startPage(言葉の表, openPage に渡す物, 頁のプログラム)`・`buildPanel`（案内の盤。広い画面では右上、狭い画面では下）・`wholeEarth()`（地球全体が収まる zoom）。
- URL：`?lang=`・`?src=`・`#` の視点。
- V3 自身とは別に組み立てる（`vite build --mode pages`）。一緒に組み立てると、V3 の起動に読む量が増える。頁の間では本体を分け合う。通信なしの控え（`offline.json`）には入れない。
- 地球全体に面を敷く頁は、`openPage({ photo: false })`：どこまで引いても、写真の地球に替わらない。
- 頁で使い回す物：`pages/areas.ts`（GeoPBF の面を読む・どの面の中か）、`pages/wiki.ts`（Wikipedia の冒頭と、記事を読む枠）、`pages/sheet.ts`（大きい GeoPBF を worker で読んで敷く）。
- 検定は `node tests/pages.mjs`。

| 頁 | 元 | 何をするか |
|---|---|---|
| `/v3/clock` | `/globe/clock` | 世界時計。乗せた所の時刻・国の時間帯の一覧・夏時間・夜の側。時間帯と国の形は `node tools/make-clock.mjs` が作る（v2 は毎回 2.8 MB を外から読んでいたのが、約 0.5 MB） |
| `/v3/parks` | `/japan/parks`・`/globe/parks` | 国立公園。日本 35 とアメリカ合衆国 63 を 1 つの頁に（`?in=jp\|us`・`?p=<id>`）。写真の一覧・検索・並べ替え・公園の札・Wikipedia。地種区分（10 MB）と他の NPS ユニットは、押した時だけ読む。区域と台帳は v2 と同じ ortho-data から。言葉は `node tools/make-parks.mjs` |
| `/v3/terrain` | `/globe/physical`・`/japan/terrain` | 地形。世界 約 1,000 件と日本 約 1,500 件を 1 つの頁に（`?in=world\|jp`・`?q=<Wikidata の番号>`）。山脈と海溝の帯・川・湖・海流の矢印・プレート境界・気候区分・順位・高さや長さを比べる図。台帳と形は v2 と同じ ortho-data から。言葉と気候区分の名前は `node tools/make-terrain.mjs` |
| `/v3/onsen` | `/japan/onsen` | 日本の温泉。温泉 約 5,200 件と温泉郷 100 件を泉質の色で、有名な物ほど遠くから。温泉の札・一覧（温度・pH・湯量・深さの順）・離れた源泉・秘湯の宿・温泉番付（現代と江戸、`?o=<id>`）。台帳は v2 と同じ ortho-data から。言葉と番付は `node tools/make-onsen.mjs` |
| `/v3/choju` | `/choju/` | 鳥獣の捕獲記録（日本語だけ。どの一覧にも載せない）。獣種か大分類の色・利用区分と捕獲日の絞り込み・市区町村へ飛ぶ（`?m=<コード>`）・鳥獣保護区。台帳は v2 と同じ ortho-data から |
| `/v3/kawazu` | `/kawazu/` | 河津七滝ループ橋。点群の円盤（kind `surfels`・Hugging Face の束・`?data=` で差し替え）と、測って組んだ模型の切り替え・樹木の入り切り・一周。模型は `apps/kawazu/public` の物を組み込む |
| `/v3/fireworks` | `/fireworks/` | 隅田川の花火。実寸の玉（3〜40 号）を種類と色で打ち上げる・連発・Space キー。粒は頁の層（`addExtra`）が描き、建物の後ろに隠れる。言葉は `node tools/make-words.mjs fireworks fireworks Stop Clear` |
| `/v3/hex` | `/globe/hex/` | 世界の人口（Kontur）を H3 の六角形の柱で。寄ると段 3→6 と細かくなり、柱の高さ・下限の密度・五角形 12 個の印。CSV・GeoJSON・GeoPBF などを落とすと、H3・S2・Geohash・Quadkey・経緯度の升で数えて柱にする。`?data=` で束の置き場。束の読みは worker（`pages/hex/population.ts`）。言葉は `node tools/make-words.mjs hex hex "Loading…"` |
| `/v3/quiz` | `/quiz` | 世界クイズ：首都・国旗・地図・地形の 4 つを、3 つの難しさと地域で 10 問ずつ。地球儀が指す国や地形の名前を選ぶ、国を押して答える（小さい国は、近ければ正解）。星・バッジ・間違えた国の復習は端末の中だけ（v2 と同じ置き場＝続きから）。26 言語（`node tools/make-words.mjs "quiz/{lang}" quiz …`） |
| `/v3/world` | `/world` | 世界の国：262 の国と地域の旗・首都・統計を、札か表で見る。言葉で探し、地域や組織で絞り、12 の量で並べる。旗を押すと大きく出て国歌を聞け、形を押すと地球儀がその国を指す。26 の言語。台帳は World の ortho-data |
| `/v3/scene` | `/japan/scene` | シーン台本（`.scenes`）の編集：構図を決めて「撮影」すると 1 行になり、秒・移り方・字幕を直して、枠の中で試し見し、台本か動画（MP4）で持ち出す。通過点・道の記録・秒の線のつまみ・やり直し・雛形・共有 URL の貼り付け・クラウド。v2 の画面の録画（🎥）と、行ごとの配色・表示・重ねる画像の欄は無い（書かれていれば、そのまま残す） |
| `/v3/geopbf` | `/geopbf` | GIS ファイルの変換：18 の形式を読み、地球儀で確かめ、属性の表を見て、14 の形式で書き出す。全部その端末の中で済む。`?g=<URL>` でも開く。v2 の変換の図・開いた物の控え・保存先のフォルダ選びは無い（ふつうのダウンロード） |
| `/v3/gishub` | `/gishub-jp` | 日本の公開 GIS データの目録（日本語だけ）：国土数値情報 133 種・登記所の地図・農地の区画・小地域の境界・アメダス・地震の観測施設と震源断層・市区町村のオープンデータ。探して押すと地球儀に描き、属性の表と 14 の形式での書き出しは `/v3/geopbf` と同じ。zip の中の 1 ファイルは、要る所だけを範囲で読む。`?d=<番号>`（市区町村は `&c=<コード>`）で開く。まとめて端末に貯める事と、土地利用のラスタ版の専用の画面は無い。国勢調査と国立公園は、それぞれの頁へ。台帳は `tools/make-gishub.mjs` |
| `/v3/pointcloud` | `/pointcloud` | 静岡県の点群（VIRTUAL SHIZUOKA）：静岡市の全域（写真・標高・円盤の束）と、計測・区画・図郭を選んで開く点群（COPC は要る所だけ、無ければ県の ZIP）。色は 4 通り、同時に 6 枚（低スペックは 2 枚）まで。v2 の splat への変換・書き出し・高さの調整・端末への保存は無い |
| `/v3/studio` | `/studio/` | OrthoEarth Studio（見るだけ。編集・点群・書き戻しは v2 の Studio にだけ在る）。地球儀で EqualTiles の升（枠は Norder 0 から、押せるのは 12）を選ぶと、その升の建物だけを LoD ごとの色で 3D に出す：LoD ごとの数と入り切り・押した建物の名前と高さと出典・4 方向の矢印で隣の升へ。「地図」に切り替えると、まわりの 8 升も入る広さの平面図。`?cell=<番地>`・`?mode=map`。建物は本体の描く物ではなく、worker（`pages/studio/cell.ts`）が束から組んだ模型なので、升の縁に掛かる棟も切れない。LoD の見分け方は `lod.ts`。建物ごとの細かい形（LoD3）と木は出ない |
| `/v3/census` | `/japan/census2020` | 日本の国勢調査：全国 → 都道府県 → 市区町村 → 町丁目を、盤と地図のどちらからでも降りる（数字と図は v2 と同じ）。塗り分け 7 種、都道府県・振興局の単位、Wikipedia の冒頭。街に入ると、災害の想定区域・指定緊急避難場所・農地の区画。想定区域は v2 の面でなく、ハザードマップポータルサイトのタイルなので、全国で出る代わりに、押しても区分は出ない。町丁目の数字（約 9 MB）は、要る時に 1 度だけ読む。登記所の地図は V3 本体の札で開く。`?area=<コード>` |
| `/v3/sats` | `/globe/sats/` | いま動いている人工衛星 約 1 万 6 千機を、軌道要素（CelesTrak）から SGP4 で計算して地球のまわりに。分類の色と入り切り、検索、選んだ衛星の軌道・真下の跡・高さと速さ、地球の影、時刻の早送りと逆再生。描き方は `pages/sats/dots.ts`、計算は `sgp4.ts`（v2 の写し）と `orbits.ts`。置き場のデータが 3 日より古ければ CelesTrak も見る。`?data=<OMM の CSV>`。言葉は `node tools/make-words.mjs sats sats "Loading…" "Paused" "Real time" "1 min/s" "1 hour/s" "1 day/s" "Faster" "Play / pause" "Now" "Time" "Back to the present" "Slower — keep pressing to run time backwards"` |
| `/v3/quakes` | `/quakes` | 1967 年からの世界の地震 M2 以上、約 150 万件を震源の深さに置く（USGS）。半径 = マグニチュード、色 = 深さ。期間・規模で絞り、年・月ごとに再生。押すと詳細。過去分は GeoPBF、その後の月は USGS から取って端末に控える。描き方は `pages/quakes/balls.ts`（地面に幕を掛け、奥の震源も見える）、読みは worker。`?data=<GeoPBF>` で自分のデータ。言葉は `node tools/make-words.mjs quakes quakes "Loading…" "Period" "■ Stop" 'Source: $1'` |
| `/v3/city` | `/sapporo`・`/asahikawa`・`/kusatsu`・`/kawaba`・`/yokohama`・`/kyoto`・`/fukuoka`・`/asakura` | 8 つの街のデジタルツインを 1 つの頁に（`?city=<街>`）。暮らし（施設・区域・国勢調査）・交通（駅・路線・バス停・徒歩圏）・観光（名所・ツアー・歴史）・防災（災害の想定・避難場所・地点の調べ）・解析（可視域・切り取り・歩く・計測・影・日影図）。中身は v2 の `packages/citytwin` の写しで、地図への頼みは `pages/city/map.ts` が V3 の MapLibre 風の口につなぐ。街の設定は `pages/city/towns/`、台帳は v2 と同じ ortho-data から（`?data=` で差し替え）。「この地点を保存」（3 か所まで）は、V2 と同じくこのブラウザの localStorage にだけ残し、外へは送らない。言葉は `node tools/make-city-words.mjs`。見出しの虫めがね（か `/` キー）で場所を探す：この街の名所・駅・施設・区を先に、続けて V3 の本体と同じ世界の地名と日本の住所。地球の印で 26 言語を切り替える。v2 に在って無い物：オフライン保存 |

## Cesium の口（`cesium/`・オプション）

`import * as Cesium from "ortho-earth-v3/cesium"` で、CesiumJS の形のまま書ける。API は npm の `@ortho-earth/cesium`（V2 と同じ物）で、下の地図だけを V3 に替える（`package.json` が `@ortho-earth/globe` を `cesium/globe/` へ向ける）。大きいので、使う頁だけが読む。

```js
// vite.config.js
import { CESIUM, v3Part } from "../../v3/part/vite.mjs";
export default defineConfig({ plugins: [v3Part()], optimizeDeps: { include: CESIUM } });
```

- 在る物：視点（傾きと高さをそのまま＝`globe.look`）・点・字・絵・線・面・箱・筒・球・壁・模型（動き・色替え `color`・縁取り `silhouetteColor` も）・CZML・KML・GeoJSON・3D Tiles（色分けと札も。いくつも同時に）・I3S・模型に当てる計測（`sampleHeight`・`pickPosition` など）・多角形 1 つでの切り抜き・地球を透かす。
- 地形は模型と点群を隠さない（Cesium の既定 `depthTestAgainstTerrain: false` と同じ＝`globe.setAhead`）。
- 地図は、頁が `imageryLayer` を足すまで青い球だけ。太陽・月のほかの星は出さない。
- 粒（`ParticleSystem`）は、動きを Cesium が計算し、V3 は字と同じ画面に描く（`cesium/sparks.ts`）。山や建物の後ろでも隠れない。
- 立体の雲（`CloudCollection`）：CesiumJS と同じ式で描く（`cesium/clouds.ts`。初めて使う時に読む）。模型の後ろでは隠れるが、地形の後ろでは隠れない。
- 仕上げの段（`scene.postProcessStages`）：にじみ・被写界深度・縁取り・レンズフレア・白黒・明るさ・暗視を、V2 と同じ式で掛ける（`cesium/stages.ts`）。字と印には掛からない。FXAA は、V3 が 4 倍の標本で縁を均しているので掛けない。
- まだ描かない物（1 度だけ警告して、先へ進む）：GLSL で書いた仕上げの段と環境遮蔽・色を替えた模型の切り抜き・分類・3D Tiles の独自の shader。`sampleHeight` は 3D Tiles には当たらない。
- 公式例での確かめ：`tests/csexamples/`（CI では走らせない）。検定は `node tests/cesium.mjs`。

## MapLibre 風の口（`maplibre/`・オプション）

`import * as maplibregl from "./maplibre/index.ts"` で、MapLibre GL JS の形のまま書ける。例は `npm run dev` で `/maplibre/example.html`。本体は `maplibre/` を知らず、頁（`app/`）も読まない。

- `style` には、MapLibre の style（URL か物）を渡せる。その地図を V3 の地図の代わりに、どこまで引いても描く（`base.ts`。読む所と描く所は `?style=` と同じ＝`drop/style.ts`・`src/sheet.ts`）。昼と夜は掛けない。省くと、下は V3 の地図。`setStyle`（`transformStyle` も）・`getStyle` も在る。
- 在る物：視点・範囲と寄りの限り・`hash`・出来事・`queryRenderedFeatures`・`querySourceFeatures`・`setFeatureState`・`setGlobalStateProperty`・操作の入り切り（`map.scrollZoom` など。`cooperativeGestures` も）・`Marker`・`Popup`・部品（`NavigationControl`・`ScaleControl`・`FullscreenControl`・`GeolocateControl`・`GlobeControl`・`TerrainControl`・`AttributionControl`）・式とフィルタ（旧式も）。
- 源：`geojson`（`cluster`・`updateData` も）・`vector`・`raster`・`raster-dem`（`setTerrain` に渡した源の標高で、地面を立て直す。渡さなければ、陰影か標高の色の層が使う源。どちらも無ければ V3 の標高のまま。`null` でも平らにはならない）・`image`・`canvas`・`video`。`addProtocol` と `transformRequest` も効く（worker が読むタイルは、`src/pull.ts` を通して頁に頼む）。
- `custom` の層（`custom.ts`）：地図の上に透明な WebGL2 の canvas を重ね、MapLibre と同じ形の行列を渡す。地図と奥行きを共有しない＝模型は建物や山に隠れない。
- deck.gl の `MapboxOverlay` は、そのまま `addControl` で重なる（`interleaved: true` は効かない）。
- zoom は MapLibre の目盛り。画面の中心で同じ縮尺になるよう換算する（`geo.ts`）。
- 効かない物（1 度だけ警告して、先へ進む）：`setSky`・`setLight`・余白で消失点をずらすこと（`setPadding`）・タイルの細かさの指定・メルカトルの平らな地図（いつも地球儀）。GeoJSON の層の `line-offset`・`line-blur`・`line-pattern` なども。飛ぶ長さと曲線は V3 が決める（`duration: 0` と `animate: false` は効く）。
- 敷いた style の層は `queryRenderedFeatures` に出ない。後から足した GeoJSON の層は、いつも敷いた style の上に出る（`heatmap` だけは地面に敷く）。
- 公式例での確かめ：`node tests/examples.mjs`（外のサーバーを読むので CI では走らせない）。`REAL=1` を付けると、本物の MapLibre で同じ例を撮る。
- `symbol`（`symbols.ts`）：絵は `map.addImage(名前, canvas や画像, { pixelRatio })` で登録して `icon-image` で使う。`symbol-sort-key` の小さい物から置き、重なる物は出さない。折り返し・`text-variable-anchor`・`text-radial-offset`・`text-optional` も効く。`symbol-placement` の `line`・`line-center` は、線の真ん中に 1 つ、線の向きに回して置く（字は曲げない）。
- 層は地図に重ねた 1 枚の 2D canvas へ、地図と同じコマで描く。地形や建物には隠れない（地球の裏側は隠れる）。
- **地面に貼る層**（`ground.ts`）：供給元の頂点が 2 万を超える `fill` と `line` は、毎コマ引かずに GeoPBF に焼いて地面の絵に入れる。山と建物に隠れ、canvas に描く層の下になる。`fill-extrusion` はいつも立体で置く（`fill-extrusion-opacity` は効かない）。色だけの変更（`setPaintProperty`・`setFeatureState`）は、形を焼き直さずに色の表だけを渡す。フィルタ・データ・太さ・高さを替えると、層をまるごと焼き直す。式が `zoom` を読む時は、zoom 0.5 ごとに見直す。破線は引かない。
- 本体に無い事（時刻・天体・平らな地図）は `map.globe` から。
