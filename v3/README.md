# Ortho Earth v3

EqualTiles を WebGPU だけで描く、小さな地球儀。v2（この repo の `apps/`・`packages/`）とは別のパッケージで、互いに読み込まない（検定だけは、立体の建物の書き手 `packages/tile-formats/src/mlt-mesh.ts` を借りる）。手本は `apps/unmap-equaltiles`。

## 方針（Kenji 2026-12-28）

- **WebGPU だけ。** WebGL2 の代わりの道は持たない。使えない端末には、その旨を出す。
- **EqualTiles が基本。** 地図・標高・地名・建物は、どれも EqualTiles の束から読む。番地の計算と束の読み取りは npm の `equaltiles` に任せる。
- **新しく小さく書く。** v2 のコードは写さず、機能は要る物から順に移す（例外は `ephem.ts`＝天体の暦の数表と式。v2 の `packages/ephem` から要る所だけ写した）。
- **ローカル保存などはオプション。** 本体（`src/`）は保存を知らない。束の置き場（`Sources`）は URL なので、保存の側が URL で答えれば本体は変わらない。
- **v2 で追い込んだ速さは引き継ぐ**（下の表）。

## 動かす

```sh
cd v3 && npm ci
npm run dev        # http://localhost:5173/（unmap-equaltiles と同じ束を R2 から読む）
npm run demo       # 回線の要らない小さな束を public/demo/ に作る → ?src=demo#16.4/35.681/139.767/58t/30r
node tools/make-world.mjs   # 引いた時の地名と線の束 public/world/ を作り直す（材料は Natural Earth・できた物は repo に在る）
node tools/make-sky.mjs <stars.8.json>   # 恒星・天体の名前・月の地名・絵の組 public/sky/ を作り直す（できた物は repo に在る）
node tools/make-figures.mjs <constellations.lines.json> <constellations.json> <messier.json>   # 星座線・名前・メシエ天体（make-sky の後に）
npm test           # 型検査と、画面の要らない検定
npm run test:gpu   # 本物の WebGPU（Chromium の SwiftShader）で描いて画素を見る。絵は tests/shots/
```

URL：`#zoom/lat/lon/45t/30r`（v2 と同じ目盛り）・`#moon/4/0/0`（地球の他の星）・末尾に `/t=2026-12-28T03:00Z`（時刻）・`?light=0`（太陽光を切る）・`?figures=1`（星座線とメシエ天体）・`?sat=0`（引いた時も Sentinel-2 を使わず地図のまま）・`?src=public`（公開の束）・`?src=<フォルダ>`（map/ dem/ places/ buildings/ power/）・`?lang=ja`

```ts
import { createGlobe } from "./src/globe.ts";
const globe = await createGlobe({ target: document.querySelector("#globe"), view: { lon: 139.767, lat: 35.681, zoom: 15 } });
await globe.flyTo({ lon: 138.727, lat: 35.361, zoom: 11, pitch: 60 });
await globe.goTo("moon"); globe.setTime(Date.UTC(2027, 7, 2, 10, 7)); globe.setLight(false);
```

## 作り

```
globe.ts   口・1 コマの流れ       input.ts   操作        labels.ts  地名（2D の canvas）
camera.ts  視点・飛び方           tiles.ts   どのタイルを描き、どの順に頼むか
gpu.ts / shaders.ts  描く（地面・道・建物・木と鉄塔・電線・空）
worker.ts → data.ts  束を読む → ground.ts  地面の網と地図の絵 / lines.ts  道 / buildings.ts  建物の網 / props.ts  木・鉄塔・電線
app/hud.ts 出典とスケール（頁の側）
bodies.ts  天体の表       space.ts  天体と恒星の位置    ephem.ts  暦    moonnames.ts  月の地名
style.ts   色と太さ               sources.ts  束の置き場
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
- 太陽光・地球光・時刻・表と裏は v2 の月の頁と同じ決まり（`style.ts` の `LIGHT`）。引いた地球の昼と夜も同じ。
- 地図にも夜が来る（`style.ts` の `NIGHT`・`shaders.ts` の `dusk` と `dim`）。太陽の高さ 0〜−12 度で暗い紺へ移り、道は街灯の色、zoom 8.5 より引いた所には街の灯の絵、空には恒星が出る。道と家並みが読める明るさは残す。太陽光を切れば、いつも昼の色。
- 届いた地面は、前に見えていた絵と 0.25 秒で溶けて替わる（`tiles.ts` の `melt`・`shaders.ts` の `GROUND_MELT`）。何段も粗い下敷きの陰影は、引き伸ばすほど消す。
- 引いた地図（`Sources.satellite`・`?sat=0` で切）：zoom 2.5〜6 は Sentinel-2 の全陸地（`equaltiles-sentinel2`）、6〜7.2 で地図へ溶ける。夜と雲は 2.5 より引いた時だけ＝衛星の絵はいつも昼。海は標高の色、国境と地名は明るい色に替わる（`style.ts` の `SATELLITE`）。
- 星座線、星座の名前、メシエ天体（110 個・記号は v2 と同じ 4 種）は 1 つのボタンで入り切りする。入れた時に初めて `public/sky/figures.json` を読む。既定は切（`?figures=1`・`globe.setFigures(true)`）。
- GPU へ渡す座標は「目からの差」だけ。奥行きは逆向きの float32。地面から宇宙まで 1 つの式で描く。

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

## 次に移す物（順は未定）

道と川の名前・場所の検索・建物を選ぶ・保存とオフライン（オプション）・寄った地図の雲（オプション）・索道・LoD3・平らな地図（Equal Earth）・MapLibre 風の API。

今の限り：地名は建物に隠れない。地面の絵は、細かいタイルが届いた時にその場で切り替わる。
