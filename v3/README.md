# Ortho Earth v3

EqualTiles を WebGPU だけで描く、小さな地球儀。v2（この repo の `apps/`・`packages/`）とは別のパッケージで、互いに読み込まない（検定だけは、立体の建物の書き手 `packages/tile-formats/src/mlt-mesh.ts` を借りる）。手本は `apps/unmap-equaltiles`。

## 方針（Kenji 2026-12-28）

- **WebGPU だけ。** WebGL2 の代わりの道は持たない。使えない端末には、その旨を出す。
- **EqualTiles が基本。** 地図・標高・地名・建物は、どれも EqualTiles の束から読む。番地の計算と束の読み取りは npm の `equaltiles` に任せる。
- **新しく小さく書く。** v2 のコードは写さず、機能は要る物から順に移す（例外は `ephem.ts`＝天体の暦の数表と式。v2 の `packages/ephem` から要る所だけ写した）。
- **ローカル保存などはオプション。** 本体（`src/`）は保存を知らない。束の置き場（`Sources`）は URL なので、保存の側が URL で答えれば本体は変わらない。保存は `save/` に在り、使う人だけが読む。
- **v2 で追い込んだ速さは引き継ぐ**（下の表）。

## 動かす

```sh
cd v3 && npm ci
npm run dev        # http://localhost:5173/（unmap-equaltiles と同じ束を R2 から読む）
npm run demo       # 回線の要らない小さな束を public/demo/ に作る → ?src=demo#16.4/35.681/139.767/58t/30r
node tools/make-world.mjs   # 引いた時の地名と線の束 public/world/ を作り直す（材料は Natural Earth・できた物は repo に在る）
node tools/make-sky.mjs <stars.8.json>   # 恒星・天体の名前・月の地名・絵の組 public/sky/ を作り直す（できた物は repo に在る）
node tools/make-figures.mjs <constellations.lines.json> <constellations.json> <messier.json>   # 星座線・名前・メシエ天体（make-sky の後に）
node tools/make-settings.mjs   # 設定の画面と操作法の文言（make-figures の後に）
npm test           # 型検査と、画面の要らない検定
npm run test:gpu   # 本物の WebGPU（Chromium の SwiftShader）で描いて画素を見る。絵は tests/shots/
npm run test:save  # 組み立てた頁で範囲を保存し、サーバーを止めて開き直す
```

公開：https://www.ortho-earth.com/v3/ 。main へのマージで Cloudflare Pages が www と一緒に組む（ルートの `build:all` の中の `build:v3` が `apps/www/dist/v3` へ写す）。検索エンジンには載せない（`noindex`）。

URL：`#zoom/lat/lon/45t/30r`（v2 と同じ目盛り）・`#moon/4/0/0`（地球の他の星）・末尾に `/t=2026-12-28T03:00Z`（時刻）・`?light=0`（太陽光を切る）・`?figures=1`（星座線とメシエ天体）・`?clouds=1`（雲）・`?flat=1`（平らな世界地図）・`?sat=0`（引いた時も Sentinel-2 を使わず地図のまま）・`?src=public`（公開の束）・`?src=<フォルダ>`（map/ dem/ places/ buildings/ power/）・`?lang=ja`

```ts
import { createGlobe } from "./src/globe.ts";
const globe = await createGlobe({ target: document.querySelector("#globe"), view: { lon: 139.767, lat: 35.681, zoom: 15 } });
await globe.flyTo({ lon: 138.727, lat: 35.361, zoom: 11, pitch: 60 });
await globe.goTo("moon"); globe.setTime(Date.UTC(2027, 7, 2, 10, 7)); globe.setLight(false);
```

## 作り

```
globe.ts   口・1 コマの流れ       input.ts   操作        labels.ts  地名（2D の canvas）・streets.ts 道と川の名前
camera.ts  視点・飛び方           chart.ts   平らな世界地図の図法
tiles.ts   どのタイルを描き、どの順に頼むか
gpu.ts / shaders.ts  描く（地面・道・建物・木と鉄塔・電線・空）
worker.ts → data.ts  束を読む → ground.ts  地面の網と地図の絵 / lines.ts  道 / buildings.ts  建物の網 / props.ts  木・鉄塔・電線
app/hud.ts 出典とスケール（頁の側）
app/settings.ts 設定の画面と操作法（Esc）
bodies.ts  天体の表       space.ts  天体と恒星の位置    ephem.ts  暦    moonnames.ts  月の地名
pick.ts    押した所の建物を見つける
models.ts  建物ごとの細かい形（LoD3）を選んで読み、タイルの棟と入れ替える（glb.ts＝GLB の読み方・footprint.ts＝外形の内外）
style.ts   色と太さ               sources.ts  束の置き場
maplibre/  MapLibre 風の口（オプション）：map.ts 地図 / layers.ts GeoJSON の層 / expr.ts 式 / marker.ts 目印・吹き出し・ボタン / geo.ts 経緯度と zoom の換算
save/      保存とオフライン（オプション）：plan.ts 範囲とタイルの番地 / worker.ts 取る / store.ts 置き場 / pack.ts 頁の写し / panel.ts 画面・public/sw.js 答える
```

- 地面は、基底 12 面の四分木のタイル 1 枚ごとに、標高に沿った 64×64 の網と 512×512 の地図の絵（陸・緑・水）と、標高の傾きの絵。陰影と標高の色は描く時に付け、濃さは画素ごとの zoom で決まる＝粗いタイルと細かいタイルの間で濃さが変わらない。
- 森の緑は、束の段 6 からしか無い。粗いタイルとの境に線が出ないよう、緑の濃さも画素ごとの zoom で決める（段 5 が画面に出なくなる所から 1.2 段かけて濃くなる・`style.ts` の `GREENS`）。緑は絵の色から見分けるので、絵も通信も増えない。
- まだ届いていない所には、持っている一番近い祖先を下に敷く。在る細かいタイルは残し、それが覆った画素に祖先は描かない（stencil）。奥行きは変えないので、建物の埋めた足元は埋まったまま。だから、引いた時に全体が粗くならない。止まっている間に、1〜2 段引いた分も読んでおく。
- 建物の壁は、足元と地面の低い方からさらに 4 m 下まで延ばす。立つ前の足形は、地面より 3 m 手前の物として比べる。地面の網は段ごとに少しずつ高さが違うので、こうしないと寄り引きのたびに足形が出たり消えたりする。
- 道は絵に焼かず、網の上に載せた線分の帯として描く。太さは画素ごとの zoom で決まるので、寄っても鋭く、タイルの段の境で変わらない。
- 木と鉄塔は、型を 1 つずつ GPU に置き、1 本 28 バイトの置き場所だけを送って写す。木は建物の束の層 `trees`、鉄塔と電線は `Sources.power` の束。決まりは v2 と同じ：木は z18 から・真上では出さない・道と水の上に立てない、鉄塔は z16 から、電線は z16.5 から・真上では平面図の形。
- 引いた時の地名と線（国名・首都・大都市・国境・州の境・川・湖）は、頁と一緒に置く 2.4 MB の束 `public/world/`（`Sources.world`）から読む。出る zoom・字の大きさ・優先は v2 の `worldcontent.ts` と同じ。zoom 3 より引けば何も載せない素の地球、都市は 5.5 から地図の束の地名に替わり、国名と国境は 7 から 8 で消える。名前は Natural Earth の 25 言語で、v2 の台帳（NationDB・CityDB）は読まない。
- 平面と立体は傾きで連続している。切り替えのボタンは置かない。北のボタンが、北を上にして平面へ戻す（針は方位と傾きの両方を示す）。
- 操作の割り当て・向き・量は v2 と同じ。一覧は `input.ts` の頭にある。
- 標高の束の一番細かい段より寄った所は、2 次の B スプラインで補間する（v2 が 2 倍の引き伸ばしを重ねて作る曲面と同じ）。双一次だと、標高の画素が折れ面に見える。
- **宇宙。** 見ている星は 1 度に 1 つで、座標（`math.ts` の `useBody`）はその星の物に替わる。zoom も星ごとの目盛り。他の天体は、その星に固定した座標で球か光の点として描く。星を替える時は、目の位置を新しい星の座標へ移してから飛ぶので、絵は途切れない。
- 地球は zoom 3 より引くと、正距円筒の絵（昼・夜の灯・雲）を貼った球だけになり、3 から 3.5 で地図に替わる。絵は `public/sky/` の 2048×1024。大きい物へは `bodies.ts` の `EARTH_PICTURES` で替える。
- 月・火星・水星・金星は、地球と同じタイルの仕組みで、標高と色の束から描く（`bodies.ts` の `TERRAINS`）。束が読めなければ絵の球のまま。
- 軌道の線は、輪の外へ出てから出す。内側からは向こう側の弧しか見えず、中心の星から外れた線に見えるため（今の星自身の軌道だけは別）。
- **表示の入り切りと数の設定は、すべて設定の画面（`app/settings.ts`）に置く。** Esc か右上のボタンで開閉する。地図の上に残すのは、検索・北・現在地・設定・縮尺・出典だけ。操作法もここに在る（割り当てを `src/input.ts` で変えたら、表も直す）。文言は `tools/make-settings.mjs`。
- 索道は送電線と同じ束（`Sources.power` の層 `aerialways`）から、道と同じ描き方で出す（`style.ts` の `ROADS` の最後）。
- 太陽光・地球光・時刻・表と裏は v2 の月の頁と同じ決まり（`style.ts` の `LIGHT`）。引いた地球の昼と夜も同じ。
- 場所の検索は頁の側（`app/find.ts`・`app/search.ts`）に置き、本体は知らない。世界の地名の索引（v2 と同じ物・初めて探した時に読む）と、日本語の時だけ地理院の住所検索、`緯度, 経度`、天体の名前。履歴は残さない（保存はオプションの側）。
- 寄った地図の雲（`globe.setClouds(true)`・`?clouds=1`・設定の画面）はオプションで、既定は切。引いた地球と同じ 1 枚の絵（いつも同じ雲で、今の天気ではない）を高さ 8 km の殻に貼り、画素ごとに視線との交わりを解く（`shaders.ts` の `CLOUD`・網もタイルも要らない）。絵は 1 画素が約 20 km なので、縁は細かい模様で崩す。寄るほど透け、殻をくぐると空の雲になる。切の間は何も描かず、何も読まない。
- 引いた所（段 3 まで＝端末の画素が 2 倍なら zoom 5.8 あたりまで）は、画面の全部を 1 つの段のタイルで描く。段ごとに絵の調子が少し違い、混ざると継ぎ目が見えるため。寄った所では、遠いほど粗くする。衛星の絵が一部だけ読めない時は、粗い段の同じ所を引き伸ばして埋め、後で作り直す。
- 平らな世界地図（`globe.setFlat(true)`・`?flat=1`・設定の画面）は Equal Earth 図法（正積）。描き手もタイルも地球儀と同じで、頂点の行き先だけが変わる（`chart.ts` と `shaders.ts` の `chart()` が同じ式）。中央の経線はいつも画面の中心の経度。端をまたぐタイルは左右に 1 枚ずつ描き、±180 度の外の画素を捨てる。引く限りは地図が横いっぱいになる所、寄る限りは zoom 8 で、それより寄る所へ飛ぶ時（検索・現在地）は地球儀へ戻る。
- 検索の履歴（`app/recent.ts`）はオプションで、既定は切り。設定の画面で入れると、行った場所を 8 件まで localStorage にだけ残し、空の検索の欄に並べる。切ると消す。
- 道・鉄道・川の名前は、線に沿って字を 1 つずつ置く（`streets.ts`・決まりは `style.ts` の `STREETS`）。束の同じ名前の線をつなぎ、線の 2 等分・4 等分…の点に置くので、動かしても名前の場所は変わらない。急な線では縦書き。名前は直しの束ではなく元の OSM の束から読む（v2 と同じ）。縁取りした字は 1 度だけ焼いて貼る。
- 地図にも夜が来る（`style.ts` の `NIGHT`・`shaders.ts` の `dusk` と `dim`）。太陽の高さ 0〜−12 度で暗い紺へ移り、道は街灯の色、zoom 6 より引いた所には街の灯の絵、空には恒星が出る。道と家並みが読める明るさは残す。太陽光を切れば、いつも昼の色。
- 届いた地面は、前に見えていた絵と 0.25 秒で溶けて替わる（`tiles.ts` の `melt`・`shaders.ts` の `GROUND_MELT`）。何段も粗い下敷きの陰影は、引き伸ばすほど消す。
- 引いた地図（`Sources.satellite`・`?sat=0` で切）：zoom 3〜6 は Sentinel-2 の全陸地（`equaltiles-sentinel2`）、6〜7.2 で地図へ溶ける。昼・夜・雲の絵とは 2〜3 の間で一定の割合で溶け合う（海の色が急に変わらない）。太陽光が入なら衛星の絵にも夜が来て、街の灯が出る。昼夜の境は、引いた所では引いた地球の絵と同じ広さ、寄るほど地図の夜と同じになる。海は標高の色、国境と地名は明るい色に替わる（`style.ts` の `SATELLITE`）。
- 束を読み損ねたら、0.6〜1.2 秒待って 1 度だけ取り直す。それでも駄目なら束を開き直す（`data.ts` の `openFast`。読み手は書庫の頭の失敗を持ち続けるため）。衛星の絵だけが欠けたタイルは、海を隣と同じ色で出したまま、3 秒から間を倍にしながら作り直す（`Tile.lost`）。
- 建物の細かい形（LoD3・`Sources.models`）は、zoom 17 から、注視点の 800 m 以内の近い 24 棟まで。GLB が載り、掛かるタイルの全部で隠す三角形が分かってから入れ替えるので、二重にも穴にもならない。目録は初めて寄った時に 1 度だけ読む。力の足りない端末（メモリー 4 GB 以下・指で触る画面）では読まない。圧縮の無い GLB だけを読み、読めない棟はタイルの形のまま。
- 建物は、押した時だけ worker が網を作り直して半直線と当て（`pick.ts`）、当たった棟の三角形だけを別の色で描く。押さない間の負荷は無い。`globe.pick(x, y)`・`globe.unpick()`・知らせは `pick`。札（名前・高さ・出どころ）は頁の側（`app/pick.ts`）。
- 星座線、星座の名前、メシエ天体（110 個・記号は v2 と同じ 4 種）は 1 つのボタンで入り切りする。入れた時に初めて `public/sky/figures.json` を読む。既定は切（`?figures=1`・`globe.setFigures(true)`）。
- GPU へ渡す座標は「目からの差」だけ。奥行きは逆向きの float32。地面から宇宙まで 1 つの式で描く。

## 保存とオフライン（オプション）

- 設定の画面の「オフライン用に保存」を初めて押した時に `save/` を読む。今の画面の範囲（北を上に真上から見た広さ）を、大きさを見せてから端末（IndexedDB）に取る。1 度に段 12 で 3000 枚まで。
- 取る側は、地図と同じ読み手に同じタイルを頼ませ、その Range の頼みと答えをそのまま覚える。`public/sw.js`（Service Worker）が、同じ頼みに覚えた答えを返す。束の形式も本体も、保存を知らない。
- Service Worker は最初の保存の後に付け、最後の範囲を消すと外す。保存しない人には何も増えない。
- 頁そのものは、組み立てた版（`npm run build`）だけが端末に写る。`npm run dev` では、頁は手元のサーバーが返す。
- 保存した範囲の地名は、いつもの検索の欄に混ざる（同じ場所は 1 つにまとめる）。住所の検索は通信が要る。
- 範囲の外は、引いた時の粗いタイルだけが出る。月などの他の星は、標高の束を保存しない（絵の球で出る）。

## v2 から引き継いだ速さ

| v2 で分かった事 | v3 での形 |
|---|---|
| Chrome は同じ URL への Range を 1 本ずつしか送らない（16 本で 3.8 秒 → 0.3〜0.4 秒） | Range は `no-store` で並べて取る（`data.ts`） |
| 小分けの束の目録は数万件 | 番地の表で引く（`data.ts`） |
| 画面の中心から埋まるのがいちばん綺麗 | 頼む順＝中心に近い順。列はコマごとに作り直し、見えなくなった物は頼まない（`tiles.ts`） |
| 飛行の途中のタイルは、届く前に視野を出る | 行き先を先に頼み、途中は粗いタイルだけ（`tiles.ts` の `aim`） |
| タイルの結合と再転送が、描くスレッドを止める | 結合しない。タイルごとに GPU に置いたまま（`gpu.ts`） |
| 届いた物をまとめて GPU へ上げると引っ掛かる | 1 コマ 4 ms まで（`tiles.ts` の `LAND_MS`） |
| MSAA がコマの固定費の最大 | 動く間は 1x、止まって 4x を 1 枚（`globe.ts`） |
| 遅い GPU では解像度を下げる。画面の更新間隔で測ると 30 Hz の画面と見分けられない | GPU が 1 コマを終える時間で測り、動く間だけ下げる（`globe.ts`） |
| 描き始めてからパイプラインを組むと止まる | 最初に全部を並べて組む（`gpu.ts`） |
| 頂点ごとの標高の読みがモバイルの床 | 高さは網に焼き込み済み（`ground.ts`） |
| 飛ぶ間に URL を書くと Android で止まる | 止まってから書く（`app/main.ts`） |

まだ引き継いでいない物：描画そのものを worker へ移す事・遠くの小さい建物を間引く事。実機で測ってから決める。

## MapLibre 風の口（`maplibre/`・オプション）

`import * as maplibregl from "./maplibre/index.ts"` で、MapLibre GL JS の形のまま書ける。例は `npm run dev` で `/maplibre/example.html`。本体は `maplibre/` を知らず、頁（`app/`）も読まない。

- 在る物：`Map`（視点・`flyTo`・`fitBounds`・`project`・出来事・`queryRenderedFeatures`・`setFeatureState`）・`Marker`・`Popup`・`NavigationControl`・`LngLat`・`LngLatBounds`・GeoJSON の源と `fill`・`line`・`circle`・`symbol`（文字だけ）の層・式とフィルタ（旧式も）。
- zoom は MapLibre の目盛り。画面の中心で同じ縮尺になるよう換算する（`geo.ts`）。
- 無い物：style.json で地図そのものを描き替えること・ベクトルやラスターの源・アイコン・ヒートマップ・押し出し・集約（cluster）・custom layer。使うと、名前を言って止まる。飛ぶ長さと曲線は v3 が決める（`duration: 0` と `animate: false` は効く）。
- 層は地図に重ねた 1 枚の 2D canvas へ、地図と同じコマで描く。地形や建物には隠れない（地球の裏側は隠れる）。数千の形までを見込む。
- 本体に無い事（時刻・天体・平らな地図）は `map.globe` から。

今の限り：地名は建物に隠れない。
