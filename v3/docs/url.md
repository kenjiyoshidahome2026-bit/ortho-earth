# V3 の URL

頁の URL で、開く場所・見た目・重ねるデータを決められる。ここに無い名前の引数は読まれず、コンソールに `unknown URL parameters` と出る。名前の表は `app/params.ts`。

## 場所と時刻（`#` の後ろ）

| 書き方 | 意味 |
|---|---|
| `#zoom/lat/lon` | 見る所。目盛りは v2 と同じ |
| `#zoom/lat/lon/45t/30r` | 傾き 45 度・向き 30 度 |
| `#moon/5.9/0/0` | 地球の他の星（`moon` `mars` `mercury` `venus` など）。zoom は地球の目盛り |
| 末尾に `/t=2026-12-28T03:00Z` | 時刻。無ければ今 |

## 見た目と道具

| 引数 | 意味 |
|---|---|
| `?light=0` | 太陽光を切る（昼夜と影を出さない） |
| `?sat=0` | 引いた時も Sentinel-2 を使わず、地図のままにする |
| `?c=<名前>` | 配色（設定の「配色」と同じ名前） |
| `?l=<層,層>` | 表示の入り切り：`place` `road` `rail` `contour` `shield`（設定の「表示」と同じ）と、日本だけの `facility` `landform`（設定には出ない） |
| `?r=gsi-photo,flood-max` | 公共の画像タイル（日本だけ。設定の画面には出ない）。名前は `kit/rasters.ts` |
| `?flat=1` | 平らな世界地図（Equal Earth） |
| `?figures=1` | 星座線とメシエ天体 |
| `?clouds=1` | 雲 |
| `?windows=1` | 夜の窓明かり |
| `?ridge=0` | 山の影を落とさない |
| `?lite=1` `?lite=0` | 低スペックモードの入り切り（その時だけ。残さない） |
| `?hud=1` `?hud=mini` | 計器の盤。`mini` はグラフを畳む |
| `?lang=ja` | 言葉。無ければブラウザの設定 |
| `?src=<フォルダ>` | 束の置き場（`map/` `dem/` `places/` `buildings/` `power/`）。`demo` は回線の要らない試しの束 |
| `?edit=1` | 図形の編集を開いたまま始める |
| `?bench=1` `?bench=<秒>` | 速さを測る：決まった場面を順に動かし、fps の表を出す（1 場面 6 秒。数を書けばその秒数） |

## 国の塗り分け

| 引数 | 意味 |
|---|---|
| `?choro=<題>` | 国を数字で塗り分ける：`political` `region` `population` `density` `gdp` `gdppc` `ppppc` `gnipc` `hdi` `homicide` `area`（v2 と同じ名前）。いつも平らな世界地図で開く |
| `?year=2010` | その年の値。無ければ、国ごとの一番新しい値 |
| `?choroA=0.5` | 塗る濃さ（0〜1。無ければ 0.85） |
| `?csv=<URL>` | 国ごとの数字の CSV。国の記号（ISO・IOC）か名前の列を自分で見つける。`https` と `gh:` だけ |

## 重ねるデータ・開くファイル

| 引数 | 意味 |
|---|---|
| `?over=<URL>` | 重ねる GeoPBF のタイル（`index.json` の在るフォルダ）。何個でも |
| `?g=<URL>` | 1 つのファイルを URL で開く。`https` だけ。`gh:user/repo[@版]/道` は GitHub のファイル |
| `&at=経度,緯度[,向き[,倍率]]` | `?g=` で開いた模型を置く所 |
| `?scene=<URL>` | シーン台本（`.scenes`）を上演する |
| `?crs=EPSG:6677` | 座標系の書いていないファイル・点群の座標系 |
| `?extrude=0` `?extrude=属性名,倍率` | 面の押し出しを切る・属性と倍率を選ぶ |
| `?bottom=<m>` `ground` `drape` | 押し出す面の底の高さ |

## 点群・3D Tiles・I3S

| 引数 | 意味 |
|---|---|
| `?copc=<URL>` | 点群（COPC） |
| `&copcattr=<文>` | 点群の出典 |
| `?points=height` `class` `intensity` | 点の色の決め方 |
| `?tiles3d=<tileset.json>` | 3D Tiles |
| `?i3s=<SceneServer>` | I3S |
| `?surfels=<フォルダー>` | 点群から作った円盤の束（EqualTiles の kind `surfels`） |
| `&t3dh=<m>` | 高さを直さず、書いてある高さにそのまま足す |
| `&t3dstyle=<style.json>` | Cesium の 3D Tiles Styling で色分けする |

## メルカトルのタイルと絵

| 引数 | 意味 |
|---|---|
| `?xyz=https://…/{z}/{x}/{y}.png` | XYZ のタイル。下から数える `{-y}` も可 |
| `&xyzmin=` `&xyzmax=` | タイルの在る zoom の幅 |
| `&xyzattr=<文>` | 出典（XYZ・WMS・WMTS） |
| `?pmtiles=<URL>` | PMTiles |
| `?cog=<URL>` | GeoTIFF（COG） |
| `?wms=<入口>` `&wmslayers=<層,層>` | WMS |
| `?wmts=<GetCapabilities>` `&wmtslayer=<層>` | WMTS。層を省けば最初の層 |
| `?iiif=<注記の URL>` | 位置を付けた IIIF の絵（古地図など） |
| `?style=<style.json>` | 外の地図の style（MapLibre の書式） |

## 別の標高データ

| 引数 | 意味 |
|---|---|
| `?dem=<URL>` | XYZ・PMTiles の raster-dem か、quantized-mesh の `layer.json` |
| `&demenc=terrarium` `mapbox` `gsi` | 高さの書き方。既定は `terrarium` |
| `&demmin=` `&demmax=` | タイルの在る zoom の幅。上の既定は 14 |
| `&demheights=orthometric` | quantized-mesh が標高で配られている時 |
| `&demattr=<文>` | 出典 |

## 格子データ（ボクセル）

| 引数 | 意味 |
|---|---|
| `&variable=<名前>` | 描く変数 |
| `&render=volume` `blocks` `iso` | 描き方 |
| `&opacity=` | 濃さ |
| `&colormap=<名前>` | 色の並び |
| `&threshold=` | 描く下限 |
| `&clip=` | 切り取る範囲（6 つの 0〜1） |
| `&frames=0,24` | 使うコマ |
| `&range=<下,上>` | 値の幅 |
| `&heights=<下,上>` | 下と上の高さ（m） |
