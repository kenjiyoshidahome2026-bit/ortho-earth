# Ortho Earth V3

EqualTiles を WebGPU だけで描く、小さな地球儀。v2（この repo の `apps/`・`packages/`）とは別のパッケージで、互いに読み込まない（検定だけは、立体の建物の書き手 `packages/tile-formats/src/mlt-mesh.ts` を借りる）。手本は `apps/unmap-equaltiles`。

## 方針（Kenji 2026-12-28）

- **WebGPU だけ。** WebGL2 の代わりの道は持たない。使えない端末には、その旨と、V2 の同じ所へのリンクを出す。
- **EqualTiles が基本。** 地図・標高・地名・建物は、どれも EqualTiles の束から読む。番地の計算と束の読み取りは npm の `equaltiles` に任せる。
- **新しく小さく書く。** v2 のコードは写さず、機能は要る物から順に移す（例外は `ephem.ts`＝天体の暦の数表と式。v2 の `packages/ephem` から要る所だけ写した）。
- **オフライン化はオプション。** 範囲を保存して通信なしで開く機能のこと。本体（`src/`）はそれを知らない。束の置き場（`Sources`）は URL なので、保存の側が URL で答えれば本体は変わらない。保存は `save/` に在り、使う人だけが読む。 読み直しを減らす控え（標高と絵の粗い段だけ・`src/coarse.ts`）は別で、本体がいつも持つ。
- **v2 で追い込んだ速さは引き継ぐ**（下の表）。

## 動かす

```sh
cd v3 && npm ci
npm run dev        # http://localhost:5173/（unmap-equaltiles と同じ束を R2 から読む）
npm run demo       # 回線の要らない小さな束を public/demo/ に作る → ?src=demo#16.4/35.681/139.767/58t/30r
node tools/make-world.mjs   # 引いた時の地名と線の束 public/world/ を作り直す（材料は Natural Earth・できた物は repo に在る）
osmium cat places-all.osm.pbf -f opl | node tools/make-place-words.mjs <フォルダ>   # 言語ごとの地名の表（材料は OSM の地名と駅の点・できた物は R2）
node tools/make-air.mjs   # 朝夕の光の式（src/air.ts の係数）を、大気の散乱の積分から出し直す
node tools/make-sky.mjs <stars.8.json>   # 恒星・天体の名前・月の地名・絵の組 public/sky/ を作り直す（できた物は repo に在る）
node tools/make-figures.mjs <constellations.lines.json> <constellations.json> <messier.json>   # 星座線・名前・メシエ天体（make-sky の後に）
node tools/make-earth.mjs <8k の絵の置き場>   # 地球の細かい絵（昼・夜・雲、横 4096）を作り直す
node tools/make-settings.mjs   # 設定の画面と操作法の文言（make-figures の後に）
HPX_AUTHALIC=1 node tools/make-coast.mjs --land=<land_polygons.shp> --out=<フォルダ>   # 海岸の束（材料は osmdata.openstreetmap.de の land-polygons-split-4326・全球で 5 分・約 520 MB）
npm run size       # 組み立てて、起動の時に読むプログラムの大きさを予算（budget.json）と比べる
npm test           # 型検査と、画面の要らない検定
npx playwright install chromium   # 画面を使う検定のブラウザ（初めの 1 度だけ。別の Chromium を使うなら CHROMIUM=<パス>）
npm run test:gpu   # 本物の WebGPU（Chromium の SwiftShader）で描いて画素を見る。絵は tests/shots/
npm run test:drop  # ファイルを形式ごとに落として、描けた画素を見る
npm run test:look  # 配色と表示の入り切りを描いて、画素を見る
npm run test:kit   # 地図の道具（右クリックの一覧・計測・断面図）を頁で動かす
npm run test:save  # 組み立てた頁で範囲を保存し、サーバーを止めて開き直す
npm run test:data   # データを足す口（点・弧・軌跡・面・柱・H3・等値線・three.js）
npm run test:style  # 外の地図の style（?style=）
npm run test:relief # 別の標高データ（?dem=）
npm run test:film   # 歩く視点と、シーン台本の動画
npm run test:japan  # 日本のデータ（外の本物のサーバーを読む）
npm run test:browser  # 画面を使う検定を全部（japan の他）。名前を付ければその分だけ：npm run test:browser -- gpu drop
```

公開：https://www.ortho-earth.com/v3/ 。main へのマージで Cloudflare Pages が www と一緒に組む（ルートの `build:all` の中の `build:v3` が `apps/www/dist/v3` へ写す）。検索エンジンには全部の頁を載せる（2026-12-31 から）。頁を足す時は、自分を指す canonical を書く＝sitemap には `v3/*.html` から自動で載る。

URL の書き方（場所・時刻・引数の全部）は [docs/url.md](docs/url.md)。例：`#16.4/35.681/139.767/58t/30r`・`#moon/5.9/0/0`・`?light=0`・`?flat=1`。

```ts
import { createGlobe } from "./src/globe.ts";
const globe = await createGlobe({ target: document.querySelector("#globe"), view: { lon: 139.767, lat: 35.681, zoom: 15 } });
await globe.flyTo({ lon: 138.727, lat: 35.361, zoom: 11, pitch: 60 });
await globe.goTo("moon"); globe.setTime(Date.UTC(2027, 7, 2, 10, 7)); globe.setLight(false);
```

## 動くブラウザ

WebGPU だけで描く（WebGL へは落とさない）。WebGPU の無いブラウザでは、地図の代わりに案内と、V2 の同じ所を開くリンクを出す（`kit/older.ts`）。

| ブラウザ | WebGPU | この地図を確かめたか |
|---|---|---|
| Chrome（Mac・Windows・Linux） | 113 から | 確かめた：Chrome 159・macOS（M5 Pro）・2026-12-30。CI は毎回、ヘッドレスの Chromium（ソフトウェア描画） |
| Chrome（Android） | 121 から | 確かめた：Chrome 159・Android 16（Galaxy Tab A11+）・2026-12-30。低スペックモードで動く |
| Edge | 113 から | 未確認（Chrome と同じ中身） |
| Safari（macOS・iOS・iPadOS） | 26 から | 未確認 |
| Firefox | Windows は 141 から。他は順次 | 未確認 |

WebGPU の列は [web.dev の記事](https://web.dev/blog/webgpu-supported-major-browsers)（2025-11）と [caniuse](https://caniuse.com/webgpu) から。確かめたら、この表に版と日付を書き足す。速さは `?bench=1` で測れる（[docs/design.md](docs/design.md)）。

## 書き方

行の折り方と字下げは Prettier に任せる（`.prettierrc.json`：タブ・1 行 140 字まで）。直したら `npm run format`。CI は `npm run format:check` で見る。

## 文書

| 読む物 | 中身 |
|---|---|
| [docs/url.md](docs/url.md) | URL の書き方：場所・時刻・引数の全部 |
| [docs/features.md](docs/features.md) | 機能ごとの説明：ファイルを開く・地図の道具・日本のデータ・編集・保存・データを足す口・MapLibre 風の口 |
| [docs/api.md](docs/api.md) | `Globe` の口の全部：使う人の口と、道具の口 |
| [docs/design.md](docs/design.md) | 作り：ファイルの役割・起動の大きさの予算・v2 から引き継いだ速さ |
