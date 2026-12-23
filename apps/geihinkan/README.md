# geihinkan

迎賓館赤坂離宮の本館を、東京都の航空レーザ点群から測って組んだ 3D モデルと、それを地図の上で見る頁。まだ配らない（手元だけ）。

- 点群：[東京都デジタルツイン実現プロジェクト 区部点群データ](https://www.geospatial.jp/ckan/dataset/tokyopc-23ku-2024)（CC BY 4.0）の図郭 `09LD1786` を加工
- **実測**：屋根の面、軒の輪郭、各部の高さ、角の丸屋根、塔、煙突などの位置と大きさ
- **推定**：車寄せと渡り廊下の柱、軒の断面の細部、色。窓・柱・彫刻は作っていない

## 作り直し

`<作業>` に `lp/09LD1786.las` と `ortho/09LD1786.tif` を置いて、順に走らせる（numpy だけ使う）。

```bash
for f in 1-load 2-align 3-build 4-deviation; do python3 apps/geihinkan/scripts/$f.py <作業> apps/geihinkan/scripts; done
```

`<作業>/work/geihinkan.glb` と `.json` を `public/` へ写す。`4-deviation` は屋根の点とモデルの高さの差を出す。

元の点群と航空写真は git に入れていない。配布元の `https://gic-tokyo.s3.ap-northeast-1.amazonaws.com/2024/dig/lp/09LD1786.zip`（77 MB）と `.../2024/dig/ortho/09LD1786.zip`（3.5 MB）を取って解く（取ると東京都の利用規約に同意したことになる）。

## 見る

```bash
npm install
cd apps/geihinkan && npx vite
```

<http://localhost:5255/geihinkan/> を開く。
