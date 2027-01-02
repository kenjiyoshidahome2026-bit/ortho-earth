# 自分のアプリに地図を組み込む

Ortho Earth V3 の地図を、Android と iPhone のアプリの画面の 1 部品として使うための手順です。Web の開発に慣れた人向けに、ネイティブの言葉には説明を添えています。

| | Android | iPhone |
| --- | --- | --- |
| 配る形 | AAR（npm のパッケージに当たる、画面部品と Rust の芯をまとめた 1 ファイル） | Swift のパッケージ（中の `OrthoCore.xcframework` が Rust の芯） |
| 動く端末 | Android 10 以上・Vulkan 1.1 以上・64 bit の ARM | iOS 17 以上 |
| 画面の部品 | `GlobeView`（ふつうの View） | `GlobeView`（ふつうの UIView） |

## Android

### 1. 部品を作る

```sh
cd native/android
./gradlew :globe:publish        # globe/build/repo に出る
```

### 2. アプリから読む

`globe/build/repo` を自分のアプリのそばに写し、`settings.gradle.kts`（npm の registry の設定に当たる所）に足します。

```kotlin
dependencyResolutionManagement {
	repositories {
		maven { url = uri("libs/ortho") }
		google()
		mavenCentral()
	}
}
```

アプリの `build.gradle.kts` に 1 行足します。

```kotlin
dependencies { implementation("org.orthoearth:globe:0.1.0") }
```

通信の許可（INTERNET）と、縮小（R8）で消してはいけない名前は、部品が自分で足します。

### 3. 画面に置く

```kotlin
class MainActivity : Activity() {
	private lateinit var globe: GlobeView

	override fun onCreate(saved: Bundle?) {
		super.onCreate(saved)
		val tiles = "https://r2.equaltiles.org/GIS/hpx/"
		globe = GlobeView(
			this,
			Sources(
				map = tiles + "jtrial-parts/base",
				patch = tiles + "jtrial/world/roads-patch",
				dem = tiles + "jtrial-parts/dem",
				world = GlobeView.world(this),
				coast = tiles + "jtrial/world/coast",
				buildings = listOf("jtrial/world/buildings-far", "jtrial-parts/buildings-patch", "jtrial-parts/buildings").map { tiles + it },
				places = tiles + "jtrial/world/places",
				words = tiles + "jtrial/world/places/words",
				satellite = tiles + "jtrial/world/sentinel2",
			),
			View(lon = 139.767, lat = 35.681, zoom = 15.0, pitch = 50.0),
		)
		val box = FrameLayout(this)
		box.addView(globe)
		// 出典は、地図の上に必ず見せる
		box.addView(Credit(this, globe), FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.BOTTOM or Gravity.END))
		setContentView(box)
		// 知らせは描く糸から届く＝画面の部品に触る時は runOnUiThread
		globe.onTap = { tap -> runOnUiThread { title = tap.building?.height?.let { "高さ $it m" } ?: "" } }
	}

	override fun onDestroy() {
		globe.close()
		super.onDestroy()
	}
}
```

`android/embed` に、このコードのままの小さなアプリがあります（`./gradlew :globe:publish && ./gradlew -p embed assembleRelease`）。

## iPhone

### 1. 部品を作る

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
native/ios/pack.sh              # native/ios/build/OrthoGlobe に出る
```

### 2. アプリから読む

Xcode でアプリを開き、File → Add Package Dependencies → Add Local… で `OrthoGlobe` フォルダを選びます。

### 3. 画面に置く

```swift
import OrthoGlobe
import UIKit

final class MapController: UIViewController {
	private var globe: GlobeView!

	override func viewDidLoad() {
		super.viewDidLoad()
		let tiles = "https://r2.equaltiles.org/GIS/hpx/"
		var s = GlobeSources(map: tiles + "jtrial-parts/base")
		s.patch = tiles + "jtrial/world/roads-patch"
		s.dem = tiles + "jtrial-parts/dem"
		s.world = GlobeSources.bundledWorld
		s.coast = tiles + "jtrial/world/coast"
		s.buildings = ["jtrial/world/buildings-far", "jtrial-parts/buildings-patch", "jtrial-parts/buildings"].map { tiles + $0 }
		s.places = tiles + "jtrial/world/places"
		s.words = tiles + "jtrial/world/places/words"
		s.satellite = tiles + "jtrial/world/sentinel2"
		globe = GlobeView(sources: s, start: GlobeSpot(139.767, 35.681, 15, 50))
		globe.frame = view.bounds
		globe.autoresizingMask = [.flexibleWidth, .flexibleHeight]
		view.addSubview(globe)
		// 出典は、地図の上に必ず見せる
		let credit = GlobeCredit(globe)
		credit.translatesAutoresizingMaskIntoConstraints = false
		view.addSubview(credit)
		NSLayoutConstraint.activate([
			credit.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
			credit.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
		])
		// 知らせは描く糸から届く＝画面の部品に触る時は main へ
		globe.onTap = { tap in DispatchQueue.main.async { self.title = tap.building?.height.map { "高さ \($0) m" } } }
	}
}
```

## できる事（名前は両方でほぼ同じ）

| したい事 | 呼ぶ物 |
| --- | --- |
| すぐ移る・飛んで行く | `look`・`fly` |
| 眺めが変わった・地図を押した | `onMove`・`onTap` |
| 地点と画面の行き来 | `project`・`unproject` |
| GeoJSON・GeoPBF を重ねる | `layers.put("名前", ファイル)` |
| 太陽光と影、夜の地図 | `sunlight(true)`（時刻を渡せば、その時刻） |
| 引いた時の衛星写真を切る | `satellite(false)` |
| 現在地と、歩いた跡 | `HereFeed`・`follow`・`track`・`record`・`gpx` |
| 範囲を端末に保存する | `saves.plan` → `saves.go` |

答えと知らせは、画面の糸ではなく地図を描く糸から届きます。JavaScript の Worker から postMessage で届くのと同じと考えてください。そこで長い仕事をすると、地図が止まります。

## 守ってほしい事

- **出典**：地図のデータの決まりで、`Credit`・`GlobeCredit` か、`credits` で受け取った文を、地図のそばに必ず見せてください。
- **現在地**：位置の許可は、使うアプリが取ります。部品は位置をどこへも送りません。iPhone では Info.plist の `NSLocationWhenInUseUsageDescription` に使う理由を書きます。
- **使っている部品の利用条件**：部品の中の `NOTICES.txt`（Android は assets の `ortho/`）を、アプリの「ライセンス」の画面などで読めるようにしてください。

## ライセンス

Web 版の V3 と同じく、**GPL-3.0-or-later と商用の 2 本立て**です。

- **GPL で使う**：費用は無く、仕事でも使えます。ただし、部品を入れたアプリを配る時は、そのアプリのソースも GPL で公開します。
- **商用で使う**：アプリのソースを公開しない場合は、商用のライセンスが要ります。連絡先は、リポジトリの [README](../README.md#license) に在ります。
- **App Store で配る時**：ストアの利用規約と GPL は両立しないと言われています（[FSF の見解](https://www.fsf.org/blogs/licensing/more-about-the-app-store-gpl-enforcement)）。この部品を入れたほかの方のアプリを App Store で配るなら、商用のライセンスを勧めます。
