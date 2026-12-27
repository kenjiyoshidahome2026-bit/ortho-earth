# Ortho Earth v3

EqualTiles を WebGPU だけで描く、小さな地球儀。v2（この repo の `apps/`・`packages/`）とは別のパッケージで、互いに読み込まない（検定だけは、立体の建物の書き手 `packages/tile-formats/src/mlt-mesh.ts` を借りる）。手本は `apps/unmap-equaltiles`。

## 方針（Kenji 2026-12-28）

- **WebGPU だけ。** WebGL2 の代わりの道は持たない。使えない端末には、その旨を出す。
- **EqualTiles が基本。** 地図・標高・地名・建物は、どれも EqualTiles の束から読む。番地の計算と束の読み取りは npm の `equaltiles` に任せる。
- **新しく小さく書く。** v2 のコードは写さず、機能は要る物から順に移す。
- **ローカル保存などはオプション。** 本体（`src/`）は保存を知らない。束の置き場（`Sources`）は URL なので、保存の側が URL で答えれば本体は変わらない。
- **v2 で追い込んだ速さは引き継ぐ**（下の表）。

## 動かす

```sh
cd v3 && npm ci
npm run dev        # http://localhost:5173/（unmap-equaltiles と同じ束を R2 から読む）
npm run demo       # 回線の要らない小さな束を public/demo/ に作る → ?src=demo#16.4/35.681/139.767/58t/30r
npm test           # 型検査と、画面の要らない検定
npm run test:gpu   # 本物の WebGPU（Chromium の SwiftShader）で描いて画素を見る。絵は tests/shots/
```

URL：`#zoom/lat/lon/45t/30r`（v2 と同じ目盛り）・`?src=public`（公開の束）・`?src=<フォルダ>`（map/ dem/ places/ buildings/ power/）・`?lang=ja`

```ts
import { createGlobe } from "./src/globe.ts";
const globe = await createGlobe({ target: document.querySelector("#globe"), view: { lon: 139.767, lat: 35.681, zoom: 15 } });
await globe.flyTo({ lon: 138.727, lat: 35.361, zoom: 11, pitch: 60 });
```

## 作り

```
globe.ts   口・1 コマの流れ       input.ts   操作        labels.ts  地名（2D の canvas）
camera.ts  視点・飛び方           tiles.ts   どのタイルを描き、どの順に頼むか
gpu.ts / shaders.ts  描く（地面・道・建物・木と鉄塔・電線・空）
worker.ts → data.ts  束を読む → ground.ts  地面の網と地図の絵 / lines.ts  道 / buildings.ts  建物の網 / props.ts  木・鉄塔・電線
app/hud.ts 出典とスケール（頁の側）
style.ts   色と太さ               sources.ts  束の置き場
```

- 地面は、基底 12 面の四分木のタイル 1 枚ごとに、標高に沿った 64×64 の網と 512×512 の地図の絵（陸・緑・水）と、標高の傾きの絵。陰影と標高の色は描く時に付け、濃さは画素ごとの zoom で決まる＝粗いタイルと細かいタイルの間で濃さが変わらない。
- まだ届いていない所には、持っている一番近い祖先を下に敷く。在る細かいタイルは残すので、引いた時に全体が粗くならない。止まっている間に、1〜2 段引いた分も読んでおく。
- 道は絵に焼かず、網の上に載せた線分の帯として描く。太さは画素ごとの zoom で決まるので、寄っても鋭く、タイルの段の境で変わらない。
- 木と鉄塔は、型を 1 つずつ GPU に置き、1 本 28 バイトの置き場所だけを送って写す。木は建物の束の層 `trees`、鉄塔と電線は `Sources.power` の束。決まりは v2 と同じ：木は z18 から・真上では出さない・道と水の上に立てない、鉄塔は z16 から、電線は z16.5 から・真上では平面図の形。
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

道と川の名前・場所の検索・建物を選ぶ・保存とオフライン（オプション）・夜と雲（オプション）・索道・LoD3・平らな地図（Equal Earth）・MapLibre 風の API。

今の限り：地名は建物に隠れない。地面の絵は、細かいタイルが届いた時にその場で切り替わる。
