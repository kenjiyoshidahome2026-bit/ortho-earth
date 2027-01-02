# native：Ortho Earth V3 のネイティブの芯（試作）

Android と iPhone で共に使う描画の芯を、Rust と wgpu で作る所。タイルとシェーダーは Web 版（`v3/`）と同じ物を使う。

| 場所 | 中身 |
| --- | --- |
| `core/` | 芯。束を読む → 地面の 1 枚を作る → 見えるタイルを選ぶ → 描く |
| `core/shaders/` | Web 版から書き出したシェーダーと色（手で直さない） |
| `android/rust/` | Kotlin から芯を呼ぶ橋 |
| `android/globe/` | 他のアプリに組み込む部品（`GlobeView`） |
| `android/app/` | 部品を試すアプリ |
| `ios/rust/` | Swift から芯を呼ぶ橋 |
| `ios/globe/` | 他のアプリに組み込む部品（`GlobeView`） |
| `ios/app/` | 部品を試すアプリ |
| `android/embed/` | 配る形だけを読んで、よそのアプリとして組めるかを見る見本 |
| `ios/pack.sh` | iPhone の配る形（Swift のパッケージ）を作る |
| `tools/notices.mjs` | 使っている部品の利用条件（`NOTICES.txt`）を書き直す。`Cargo.lock` を変えた時 |
| `tools/export-shaders.mjs` | `v3/src` のシェーダーと色を書き出す。`--check` で古くなっていないかを見る |

他のアプリへの組み込み方は [EMBED.md](EMBED.md)。

## 手元で

```sh
node native/tools/export-shaders.mjs        # v3/src のシェーダーか色を変えた時
cd native
cargo test
cargo run --example shoot -- ../v3/public/demo shot.png 14/35.681/139.767/50/20 1200x900   # 見本の束は v3 で node tests/make-demo.mjs
```

## Android

要る物：JDK 21・Android SDK（platform 36・build-tools 36.0.0・NDK 28.2.13676358）・Rust の `aarch64-linux-android`・`cargo-ndk`。

```sh
cd native/android
export JAVA_HOME=… ANDROID_HOME=…
./gradlew :app:assembleRelease -Ptrial      # 試しの鍵で署名する（Rust も一緒に組む）
adb install -r app/build/outputs/apk/release/app-release.apk
adb shell am start -n org.orthoearth.trial/org.orthoearth.app.MainActivity --es view 14/35.681/139.767/50/20
adb shell am start -S -n org.orthoearth.trial/org.orthoearth.app.MainActivity --ez bench true
adb logcat -s ortho ortho-bench
```

## iPhone

要る物：Xcode（iOS 17 以降）・Rust の `aarch64-apple-ios`（シミュレータなら `aarch64-apple-ios-sim` も）。Rust の芯は、Xcode が `build-core.sh` で一緒に組む。

```sh
cd native/ios
xcodebuild -project OrthoTrial.xcodeproj -scheme OrthoTrial -configuration Release -sdk iphoneos -derivedDataPath build CODE_SIGNING_ALLOWED=NO   # 署名なし＝組めるかを見るだけ
xcodebuild … DEVELOPMENT_TEAM=<チーム> -allowProvisioningUpdates                                                                                 # 実機に入れる時
xcrun devicectl device process launch --console --device <端末> org.orthoearth.trial -view 14/35.681/139.767/50/20
```

## まだ無い物

山の影・雲・トンネルの地中の線・タイルの溶ける切り替え・利用者のデータの、配信したタイル（`equalsplit` のフォルダ）での重ね合わせ。

一度見た所は、端末の控え（`core/src/keep.rs`、上限 300 MB）から開く。目録だけは毎回配信元へ確かめ、届かなければ控えの目録で開く。地名の言葉の表は控えで先に出し、裏で新しくする。

組み込む側の口（Android・iPhone とも `GlobeView`）：`look`（すぐ移る）・`fly`（飛ぶ）・`onMove`（眺めの知らせ）・`onTap`（押した地面と建物。`core/src/pick.rs`）・`project` と `unproject`（地点と画面の行き来）・`credits`（出典。札は Android が `Credit`、iPhone が `GlobeCredit`）。答えと知らせは描く糸から届く。

選んだ範囲の保存は `core/src/save.rs`（部品の口は `globe.saves`）。地図と同じ読み手に同じ所を読ませ、答えを全部取っておく。控えと違い、消すまで残る。束が上げ直されても、保存した時の版で読める。1 度に保存できるのは、段 12 のタイル（約 1.6 km 角）3000 枚まで。

引いた時の衛星の絵は `Sources.satellite` の束（WebP）を、Web 版と同じ zoom 6〜7.2 で地図へ溶かす（`data.rs` の `photo`。切り替えは `satellite`）。

太陽光と影は `sunlight`（初めは切。`sun.rs`）。影の絵は手前と遠くの 2 枚（各 2048 画素、計 32 MB。太陽光を使う間だけ持つ）で、範囲を地面に固定し、はみ出すか建物が増えた時だけ描き直す。今の時刻の太陽は 1 分ごとに動かす。

利用者のデータ（GeoJSON・GeoPBF。gzip も）は `core/src/geo.rs` が読み、`core/src/overlay.rs` が地面のタイルごとの透ける絵にする（部品の口は `globe.layers`）。見た目の決まりは Web 版の OverlayStyle と同じ。押すと `onTap` の `feature` に、どのデータの何番目かと属性が入る。中身は端末の外へ送らない。手元では `LAY='a.geojson|{"fill":0.2}' TAP=400/300` を付けて shoot を動かす。

現在地と跡は `core/src/here.rs`。部品の `HereFeed`（Android・iPhone）が端末の位置と向きを渡す。許可は使うアプリが取り、画面に出ている間だけ測る。追いかけも記録もしていない間（`fine = false`）は粗く測り、電池を使わない。跡は `track` で渡したファイルに時刻つきで足していき、外へは送らない。GPX で取り出せる。
