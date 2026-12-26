# @ortho-earth/hpxmap

v3（EqualTiles）のアプリが共に使う物です。`unmap-equaltiles` から切り出しました。

- `@ortho-earth/hpxmap/sources`：束の置き場、頁の URL での差し替え（`?tiles=` など）、出典の表記、目録の確かめ
- `@ortho-earth/hpxmap/style`：EqualTiles の地図の見た目（色、段彩、層の zoom）
- `@ortho-earth/hpxmap/viewer-look`：上の見た目を、EqualTiles のビューアの色に替えた物
- `@ortho-earth/hpxmap/cellmap`：1 升ぶんの OSM の地図を、升の枠に合う 1 枚の絵に描く（3D の地面に敷く）

使っているアプリ：`apps/unmap-equaltiles`、`apps/studio`。検定は `apps/unmap-equaltiles/tests/` にあります。
