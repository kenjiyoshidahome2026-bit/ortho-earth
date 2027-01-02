import UIKit
import UniformTypeIdentifiers

@main
final class App: UIResponder, UIApplicationDelegate {}

/// Info.plist の場面の設定が、この名で呼ぶ
final class Scene: UIResponder, UIWindowSceneDelegate {
	var window: UIWindow?
	func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
		guard let scene = scene as? UIWindowScene else { return }
		let w = UIWindow(windowScene: scene)
		w.rootViewController = Main()
		w.makeKeyAndVisible()
		window = w
	}
}

/// 試作の画面：地球儀・測った値・出典。
/// 起動の引数：-view 14/35.68/139.77/50/20（zoom/緯度/経度/傾き/方位）・-web YES（Web 版の ?bench=1 と同じ場面で測る）・-bench YES（決まった道を動かして測る）
/// -lang ja（local＝土地の名前・none＝出さない）・-samples 1・-aniso 2・-lean NO・-roads 1・-budget 200（MB）・-far 0・-trim NO・-thin 0・-small 0・-most 500000・-ease NO・-fps 120・-signs NO・-keep 0（見た所を端末に控えない）・-alone YES（控えだけで描く）・-walk YES（歩いたふりをして、跡と追いかけを見る）・-sun now（太陽光と影。1970 年からの秒なら、その時刻）・-sat NO（衛星の絵を使わない）・-lay demo（見本の図形を重ねる）で加減を変える
final class Main: UIViewController, UIDocumentPickerDelegate {
	private var globe: GlobeView!
	private let words = Main.label()
	private var bench: Bench?
	private var feed: HereFeed?
	private var way = GlobeFollow.off, recording = false
	private let spot = Main.button("現在地"), pen = Main.button("記録"), box = Main.button("保存"), data = Main.button("データ"), sun = Main.button("太陽")
	/// 今開いているファイルの名前（画面の糸だけが触る）
	private var opened: String?

	override var prefersStatusBarHidden: Bool { true }
	override func loadView() {
		let args = UserDefaults.standard
		func has(_ k: String) -> Bool { args.object(forKey: k) != nil }
		let r2 = "https://r2.equaltiles.org/GIS/hpx/"
		var s = GlobeSources(map: r2 + "jtrial-parts/base")
		s.patch = r2 + "jtrial/world/roads-patch"
		s.dem = r2 + "jtrial-parts/dem"
		s.world = Bundle.main.resourceURL?.appendingPathComponent("world").path
		s.coast = r2 + "jtrial/world/coast"
		s.buildings = ["jtrial/world/buildings-far", "jtrial-parts/buildings-patch", "jtrial-parts/buildings"].map { r2 + $0 }
		s.places = r2 + "jtrial/world/places"
		s.words = r2 + "jtrial/world/places/words"
		if !has("sat") || args.bool(forKey: "sat") { s.satellite = r2 + "jtrial/world/sentinel2" }
		if has("keep") { s.keep = args.integer(forKey: "keep") }
		s.alone = args.bool(forKey: "alone")
		var t = GlobeTune()
		t.signs = true
		for (k, at) in [("samples", \GlobeTune.samples), ("aniso", \.aniso), ("roads", \.roads), ("most", \.most), ("fps", \.fps)] as [(String, WritableKeyPath<GlobeTune, Int>)] where has(k) { t[keyPath: at] = args.integer(forKey: k) }
		for (k, at) in [("far", \GlobeTune.far), ("thin", \.thin), ("small", \.small)] as [(String, WritableKeyPath<GlobeTune, Double>)] where has(k) { t[keyPath: at] = args.double(forKey: k) }
		for (k, at) in [("lean", \GlobeTune.lean), ("trim", \.trim), ("ease", \.ease), ("signs", \.signs)] as [(String, WritableKeyPath<GlobeTune, Bool>)] where has(k) { t[keyPath: at] = args.bool(forKey: k) }
		if has("budget") { t.budget = args.integer(forKey: "budget") << 20 }
		if let l = args.string(forKey: "lang") { t.lang = l == "none" ? "" : l }
		let plan: Bench.Plan? = args.bool(forKey: "web") ? .web : args.bool(forKey: "bench") ? .route : nil
		let start = args.string(forKey: "view").flatMap(Main.spot) ?? plan?.start ?? GlobeSpot(138.5, 36, 3.2)
		globe = GlobeView(sources: s, start: start, tune: t)
		view = globe
		let credit = GlobeCredit(globe)
		for (l, edge) in [(words, true), (credit, false)] as [(UIView, Bool)] {
			view.addSubview(l)
			l.translatesAutoresizingMaskIntoConstraints = false
			let safe = view.safeAreaLayoutGuide
			NSLayoutConstraint.activate(
				edge
					? [l.topAnchor.constraint(equalTo: safe.topAnchor), l.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 8), l.trailingAnchor.constraint(lessThanOrEqualTo: safe.trailingAnchor, constant: -8)]
					: [l.bottomAnchor.constraint(equalTo: safe.bottomAnchor), l.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -8)])
		}
		globe.onError = { [words] e in DispatchQueue.main.async { words.text = "止まりました：\(e)" } }
		UIApplication.shared.isIdleTimerDisabled = true
		if let plan {
			print("ortho-bench tune \(t)")
			bench = Bench(globe, plan) { [words] line in DispatchQueue.main.async { words.text = (words.text ?? "") + line + "\n" } }
		} else {
			watch()
			walk()
			if args.bool(forKey: "walk") { pretend(start) }
			if let t = args.string(forKey: "sun") { globe.sunlight(true, at: Double(t).map { Date(timeIntervalSince1970: $0) }) }
			if args.string(forKey: "lay") == "demo" {
				var look = GlobeLayerStyle()
				(look.by, look.colors, look.width, look.radius) = ("kind", ["区域": "#1e88e5", "道順": "#8e24aa", "点": "#00897b"], 3, 6)
				globe.layers.put("見本", Main.demo(start), look)
			}
		}
	}
	/// 位置の許可なしで確かめる：start から北東へ、1 秒に 1.4 m ずつ歩いたふりをする
	private func pretend(_ start: GlobeSpot) {
		var n = 0.0
		recording = true
		show()
		globe.record(true)
		globe.follow(.heading)
		Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak globe] _ in
			n += 1
			globe?.here(lon: start.lon + n * 1.1e-5, lat: start.lat + n * 9e-6, accuracy: 8, time: Date().timeIntervalSince1970)
			globe?.head(45 + 20 * sin(n / 5))
		}
	}
	/// 現在地（押すたびに：真ん中に → 向いている方を上に → やめる）と、跡の記録。長押しで跡を消す・GPX で渡す
	private func walk() {
		feed = HereFeed(globe)
		// 歩いたふりの跡は残さない
		if !UserDefaults.standard.bool(forKey: "walk") { globe.track(FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("track.txt")) }
		globe.onTap = { [weak self] t in
			if let f = t.feature {
				let rows = f.props.sorted { $0.key < $1.key }.prefix(30).map { "\($0.key): \($0.value)" }
				let text = (["\(f.layer) の \(f.index + 1) 番"] + rows).joined(separator: "\n")
				DispatchQueue.main.async { self?.tell(text) { self?.globe.untap() } }
				return
			}
			guard let b = t.building else { return }
			var rows: [String] = b.props.sorted { $0.key < $1.key }.map { "\(Main.titles[$0.key] ?? $0.key): \($0.value)" }
			if let h = b.height { rows.insert(String(format: "高さ %.0f m", h), at: 0) }
			let text = rows.joined(separator: "\n")
			DispatchQueue.main.async { self?.tell(text.isEmpty ? "建物" : text) { self?.globe.untap() } }
		}
		globe.onLayers = { [weak self] in DispatchQueue.main.async { self?.landed() } }
		globe.onFollow = { [weak self] now in DispatchQueue.main.async { self?.way = now; self?.show() } }
		spot.addAction(UIAction { [weak self] _ in
			guard let self else { return }
			feed?.start()
			globe.follow(way == .off ? .place : way == .place ? .heading : .off)
		}, for: .touchUpInside)
		pen.addAction(UIAction { [weak self] _ in
			guard let self else { return }
			recording.toggle()
			if recording { feed?.start() }
			globe.record(recording)
			show()
		}, for: .touchUpInside)
		pen.menu = UIMenu(children: [
			UIAction(title: "GPX で渡す") { [weak self] _ in self?.share() },
			UIAction(title: "跡を消す", attributes: .destructive) { [weak self] _ in self?.globe.clearTrack() },
		])
		data.addAction(UIAction { [weak self] _ in self?.sheets() }, for: .touchUpInside)
		sun.addAction(UIAction { [weak self] _ in self?.suns() }, for: .touchUpInside)
		box.addAction(UIAction { [weak self] _ in self?.areas() }, for: .touchUpInside)
		let row = UIStackView(arrangedSubviews: [spot, pen, box, data, sun])
		row.spacing = 8
		row.translatesAutoresizingMaskIntoConstraints = false
		view.addSubview(row)
		NSLayoutConstraint.activate([
			row.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 8),
			row.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -28),
		])
		show()
	}
	private func show() {
		spot.configuration?.title = way == .off ? "現在地" : way == .place ? "追いかけ中" : "向きを上に"
		pen.configuration?.title = recording ? "記録中" : "記録"
		pen.configuration?.baseBackgroundColor = recording ? .systemRed : .systemBlue
		feed?.fine = way != .off || recording
	}
	private static let titles = ["source": "出どころ", "source_name": "データの名前", "source_license": "ライセンス"]
	private func landed() {
		globe.layers.list { [weak self] list in
			DispatchQueue.main.async {
				guard let self else { return }
				if let bad = list.last(where: { $0.error != nil }) {
					self.globe.layers.remove(bad.name)
					self.tell("\(bad.name) を読めませんでした\n\(bad.error ?? "")")
				}
				// 開いたばかりの物へ移る
				if let n = self.opened, list.contains(where: { $0.name == n && $0.ready }) {
					self.opened = nil
					self.globe.layers.show(n)
				}
			}
		}
	}
	/// 太陽光と影：切・今・今日の決まった時刻
	private func suns() {
		let sheet = UIAlertController(title: "太陽光と影", message: nil, preferredStyle: .actionSheet)
		sheet.addAction(UIAlertAction(title: "切る", style: .default) { [weak self] _ in self?.globe.sunlight(false) })
		sheet.addAction(UIAlertAction(title: "今", style: .default) { [weak self] _ in self?.globe.sunlight(true) })
		for h in [10, 16, 20] {
			sheet.addAction(UIAlertAction(title: "\(h) 時", style: .default) { [weak self] _ in
				self?.globe.sunlight(true, at: Calendar.current.date(bySettingHour: h, minute: 0, second: 0, of: Date()))
			})
		}
		ask(sheet)
	}
	/// 重ねた物の一覧。ファイルを開く・移る・外す
	private func sheets() {
		globe.layers.list { [weak self] list in
			DispatchQueue.main.async {
				guard let self else { return }
				let sheet = UIAlertController(title: "重ねるデータ", message: nil, preferredStyle: .actionSheet)
				sheet.addAction(UIAlertAction(title: "ファイルを開く（GeoJSON・GeoPBF）", style: .default) { _ in
					let p = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
					p.delegate = self
					self.present(p, animated: true)
				})
				for l in list {
					sheet.addAction(UIAlertAction(title: "\(l.name)（\(l.features) 件）", style: .default) { _ in
						let one = UIAlertController(title: l.name, message: nil, preferredStyle: .actionSheet)
						one.addAction(UIAlertAction(title: "全体を見る", style: .default) { _ in self.globe.layers.show(l.name) })
						one.addAction(UIAlertAction(title: "外す", style: .destructive) { _ in self.globe.layers.remove(l.name) })
						self.ask(one)
					})
				}
				self.ask(sheet)
			}
		}
	}
	func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
		guard let from = urls.first else { return }
		opened = from.lastPathComponent
		globe.layers.put(from.lastPathComponent, file: from)
	}
	/// 見本：at のまわりの、区域・道順・点
	private static func demo(_ at: GlobeSpot) -> Data {
		let wide = 1 / cos(at.lat * .pi / 180)
		func p(_ x: Double, _ y: Double) -> [Double] { [at.lon + x * wide, at.lat + y] }
		func one(_ kind: String, _ type: String, _ at: Any) -> [String: Any] {
			["type": "Feature", "properties": ["kind": kind], "geometry": ["type": type, "coordinates": at] as [String: Any]]
		}
		let area: [[Double]] = (0...24).map { i in
			let a = Double(i) * .pi / 12
			return p(0.003 * cos(a), 0.003 * sin(a) + 0.002)
		}
		let way: [[Double]] = (0...60).map { i in p(Double(i - 30) * 0.0003, 0.002 * sin(Double(i) * 0.2)) }
		var all = [one("区域", "Polygon", [area]), one("道順", "LineString", way)]
		for i in 0..<12 {
			let a = Double(i) * 0.9
			all.append(one("点", "Point", p(0.005 * cos(a) * Double(1 + i % 3), 0.004 * sin(a))))
		}
		return (try? JSONSerialization.data(withJSONObject: ["type": "FeatureCollection", "features": all] as [String: Any])) ?? Data()
	}
	/// 保存した範囲の一覧。今の画面の保存・移る・保存し直す・消す
	private func areas() {
		globe.saves.list { [weak self] list in
			DispatchQueue.main.async {
				guard let self else { return }
				let sheet = UIAlertController(title: "保存した範囲", message: nil, preferredStyle: .actionSheet)
				sheet.addAction(UIAlertAction(title: "今の画面を保存", style: .default) { _ in self.save(Date().formatted(date: .numeric, time: .shortened)) })
				for a in list {
					sheet.addAction(UIAlertAction(title: "\(a.name)（\(a.done ? Main.size(a.bytes) : "途中")）", style: .default) { _ in self.area(a) })
				}
				self.ask(sheet)
			}
		}
	}
	private func area(_ a: GlobeArea) {
		let sheet = UIAlertController(title: a.name, message: nil, preferredStyle: .actionSheet)
		sheet.addAction(UIAlertAction(title: "ここへ移る", style: .default) { [globe] _ in globe?.fly(a.spot) })
		sheet.addAction(UIAlertAction(title: a.done ? "新しくする" : "続きを取る", style: .default) { [weak self] _ in self?.save(a.name, again: a.id) })
		sheet.addAction(UIAlertAction(title: "消す", style: .destructive) { [globe] _ in globe?.saves.drop(a.id) })
		ask(sheet)
	}
	private func ask(_ sheet: UIAlertController) {
		sheet.addAction(UIAlertAction(title: "閉じる", style: .cancel))
		sheet.popoverPresentationController?.sourceView = box
		present(sheet, animated: true)
	}
	private func save(_ name: String, again: String = "") {
		globe.saves.plan(name, again: again) { [weak self] why in
			DispatchQueue.main.async { if why.isEmpty { self?.follow() } else { self?.tell(why) } }
		}
	}
	/// 保存の進みを、終わるまでボタンに出す
	private func follow() {
		globe.saves.state { [weak self] s in
			DispatchQueue.main.async {
				guard let self else { return }
				var title = "保存"
				switch s {
				case .planning: title = "数えています"
				case .running(let done, let total): title = "\(total > 0 ? done * 100 / total : 0)%"
				case .planned(let bytes):
					let sheet = UIAlertController(title: "\(Main.size(bytes)) を取りに行きます", message: nil, preferredStyle: .alert)
					sheet.addAction(UIAlertAction(title: "保存", style: .default) { _ in
						self.globe.saves.go()
						self.follow()
					})
					sheet.addAction(UIAlertAction(title: "やめる", style: .cancel) { _ in self.globe.saves.stop() })
					self.present(sheet, animated: true)
				case .done: self.tell("保存しました")
				case .failed(let why): self.tell(why)
				case .idle: break
				}
				self.box.configuration?.title = title
				if title != "保存" { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.follow() } }
			}
		}
	}
	private func tell(_ text: String, _ done: @escaping () -> Void = {}) {
		let sheet = UIAlertController(title: text == "too wide" ? "範囲が広すぎます。もっと寄ってください" : text, message: nil, preferredStyle: .alert)
		sheet.addAction(UIAlertAction(title: "閉じる", style: .cancel) { _ in done() })
		present(sheet, animated: true)
	}
	private static func size(_ n: Int64) -> String { ByteCountFormatter.string(fromByteCount: n, countStyle: .file) }
	private func share() {
		globe.gpx { [weak self] text in
			let to = FileManager.default.temporaryDirectory.appendingPathComponent("track.gpx")
			guard (try? text.write(to: to, atomically: true, encoding: .utf8)) != nil else { return }
			DispatchQueue.main.async {
				guard let self else { return }
				let sheet = UIActivityViewController(activityItems: [to], applicationActivities: nil)
				sheet.popoverPresentationController?.sourceView = self.pen
				self.present(sheet, animated: true)
			}
		}
	}
	private static func button(_ title: String) -> UIButton {
		var c = UIButton.Configuration.filled()
		c.title = title
		c.cornerStyle = .capsule
		return UIButton(configuration: c)
	}
	/// ふだん：続けて描いたコマの間隔を、1 秒ごとに見せる
	private func watch() {
		var last = 0.0, shown = 0.0, gaps: [Double] = []
		globe.onFrame = { [weak globe, words] now, drew in
			if drew, last != 0 { gaps.append(now - last) }
			last = drew ? now : 0
			guard now - shown > 1 else { return }
			shown = now
			let fps = gaps.isEmpty ? "静止" : String(format: "%.0f fps", Double(gaps.count) / gaps.reduce(0, +))
			gaps.removeAll()
			globe?.stats { s in DispatchQueue.main.async { words.text = "\(fps)\n\(s)" } }
		}
	}
	private static func label() -> UILabel {
		let l = UILabel()
		l.textColor = .white
		l.backgroundColor = UIColor(white: 0, alpha: 0.4)
		l.font = .monospacedDigitSystemFont(ofSize: 10, weight: .regular)
		l.numberOfLines = 0
		return l
	}
	private static func spot(_ s: String) -> GlobeSpot? {
		let n = s.split(separator: "/").compactMap { Double($0) }
		return n.count < 3 ? nil : GlobeSpot(n[2], n[1], n[0], n.count > 3 ? n[3] : 0, n.count > 4 ? n[4] : 0)
	}
}
