# 計測台（新版 unmap-equaltiles の基図の速さ）

専用の Chrome（毎回まっさらの user-data-dir）で動かす。Kenji の Chrome にはつながない。

```
npm i --no-save playwright   # 無ければ
BASE=https://www.ortho-earth.com/unmap-equaltiles/ HEADLESS=1 node run.mjs mid m1-mid
BASE=https://www.ortho-earth.com/unmap-equaltiles/ HEADLESS=1 node run.mjs alps m1-alps
BASE=https://www.ortho-earth.com/unmap-equaltiles/ HEADLESS=1 node run.mjs tokyo m1-tokyo
node summary.mjs out-mid-m1-mid.json out-alps-m1-alps.json out-tokyo-m1-tokyo.json
curl -s https://tiles.equaltiles.org/cdn-cgi/trace | grep colo
```

- net＝1 枚を読むのに掛かった時間・wire＝回線にいた時間（Resource Timing）・loop＝その間の worker の手の塞がり
- 組＝mid（東京・大阪 z11〜14）・alps（18 か所）・tokyo（8 か所）。1 組 5〜15 分
