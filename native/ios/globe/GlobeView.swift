#if SWIFT_PACKAGE
import OrthoCore
#endif
import QuartzCore
import UIKit

/// 視点。zoom は Web 版と同じ目盛り
public struct GlobeSpot {
	public var lon, lat, zoom, pitch, bearing: Double
	public init(_ lon: Double, _ lat: Double, _ zoom: Double, _ pitch: Double = 0, _ bearing: Double = 0) {
		(self.lon, self.lat, self.zoom, self.pitch, self.bearing) = (lon, lat, zoom, pitch, bearing)
	}
	var raw: OrthoView { OrthoView(lon: lon, lat: lat, zoom: zoom, pitch: pitch, bearing: bearing) }
}
/// 束の在りか（フォルダか URL）。意味は Android の Sources と同じ
public struct GlobeSources {
	public var map: String
	public var patch, dem, world, coast, places, words: String?
	/// 引いた時に見せる衛星の絵
	public var satellite: String?
	public var buildings: [String] = []
	/// 一度見た所を端末に控える上限（MB。0＝控えない）
	public var keep = 300
	/// 通信をせず、控えた物だけで描く
	public var alone = false
	public init(map: String) { self.map = map }
	/// 部品に入っている、引いた時の国境・川・湖・地名の束の在りか。world に渡す
	public static var bundledWorld: String? {
		#if SWIFT_PACKAGE
		let from = Bundle.module
		#else
		let from = Bundle.main
		#endif
		return from.resourceURL?.appendingPathComponent("world").path
	}
	/// 選んで保存した範囲は、勝手に消えない所へ。取り直せる＝iCloud の写しには入れない
	private static var saved: String? {
		guard var dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?.appendingPathComponent("ortho-saved", isDirectory: true) else { return nil }
		try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
		var mark = URLResourceValues()
		mark.isExcludedFromBackup = true
		try? dir.setResourceValues(mark)
		return dir.path
	}
	var list: String {
		let one: [(String, String?)] = [("map", map), ("patch", patch), ("dem", dem), ("world", world), ("coast", coast), ("places", places), ("words", words), ("satellite", satellite)]
		// 控えは、端末が空きを作る時に消してよい所へ
		let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("ortho-globe").path
		let kept: [(String, String?)] = keep > 0 && dir != nil ? [("keep", dir), ("keep-mb", String(keep)), ("saved", Self.saved), ("alone", alone ? "1" : nil)] : []
		return (one + buildings.map { ("buildings", $0) } + kept).compactMap { k, v in v.map { "\(k)=\($0)" } }.joined(separator: "\n")
	}
}
/// 押した答え。spot＝そこの地面の経度・緯度・高さ（空を押したら nil）・building＝そこに見えている建物
public struct GlobeTap: Decodable {
	public struct Building: Decodable {
		/// 地面から屋根の上まで（m。束に無ければ nil）
		public let height: Double?
		/// 束が持つ属性
		public let props: [String: String]
	}
	let lon, lat, height: Double?
	public let building: Building?
	/// 重ねたデータの地物（点・線・面の順に選ぶ）
	public internal(set) var feature: GlobeFeature?
	private enum CodingKeys: CodingKey { case lon, lat, height, building }
	/// 属性は何でも入る＝別に読む
	static func read(_ text: String) -> GlobeTap? {
		let data = Data(text.utf8)
		guard var t = try? JSONDecoder().decode(GlobeTap.self, from: data) else { return nil }
		if let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let f = o["feature"] as? [String: Any], let layer = f["layer"] as? String {
			t.feature = GlobeFeature(layer: layer, index: f["index"] as? Int ?? 0, props: f["props"] as? [String: Any] ?? [:])
		}
		return t
	}
	public var spot: (lon: Double, lat: Double, height: Double)? {
		guard let lon, let lat, let height else { return nil }
		return (lon, lat, height)
	}
}
/// 出典の札。地図の隅に重ねて置く。普段は 1 行で、押すと全文が開く。地図のデータの決まりで、出典は必ず見せる
public final class GlobeCredit: UITextView {
	private var list: [String] = []
	private var wideOpen = false
	private var tall: NSLayoutConstraint!, wide: NSLayoutConstraint!
	public init(_ globe: GlobeView) {
		super.init(frame: .zero, textContainer: nil)
		isEditable = false
		isSelectable = false
		isScrollEnabled = false
		textColor = .white
		backgroundColor = UIColor(white: 0, alpha: 0.6)
		font = .systemFont(ofSize: 10)
		textContainer.lineBreakMode = .byTruncatingTail
		tall = heightAnchor.constraint(equalToConstant: UIScreen.main.bounds.height * 0.4)
		wide = widthAnchor.constraint(equalToConstant: UIScreen.main.bounds.width * 0.85)
		addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(flip)))
		load(globe)
		globe.relaid { [weak self, weak globe] in
			DispatchQueue.main.async { if let globe { self?.load(globe) } }
		}
	}
	@available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
	private func load(_ globe: GlobeView) {
		globe.credits { [weak self] list in
			DispatchQueue.main.async {
				self?.list = list
				self?.show()
			}
		}
	}
	@objc private func flip() {
		wideOpen.toggle()
		show()
	}
	private func show() {
		guard let first = list.first(where: { $0.contains("OpenStreetMap") }) ?? list.first else { return }
		// 開いても、画面の 4 割まで。残りは送って読む
		textContainer.maximumNumberOfLines = wideOpen ? 0 : 1
		isScrollEnabled = wideOpen
		// 開いている間は、地図の上のボタンより手前に
		if wideOpen { superview?.bringSubviewToFront(self) }
		tall.isActive = wideOpen
		wide.isActive = wideOpen
		text = wideOpen ? list.joined(separator: "\n") : first + (list.count > 1 ? " ＋\(list.count - 1)" : "")
	}
}
/// 地図の追いかけ方：追いかけない・現在地を真ん中に・さらに向いている方を上に
public enum GlobeFollow: Int32 { case off, place, heading }
/// 絵の質と速さの加減。意味と初めの値は Android の Tune と同じ
public struct GlobeTune {
	public var samples = 4, aniso = 8, roads = 5, most = 400_000, fps = 60
	public var budget = 180 << 20
	public var far = 0.7, thin = 2.0, small = 4.0
	public var lean = true, trim = true, ease = true, signs = false
	/// 地名を見せる言語（"ja" など・"local"＝土地の名前・空＝地名を出さない）
	public var lang = Locale.current.language.languageCode?.identifier ?? "en"
	public init() {}
}

/// 地球儀の画面。描くのは専用の糸＝アプリの画面の糸を待たせない。
/// 1 本指＝動かす・2 本指＝拡大と回転・2 本指を揃えて上下＝傾ける。
public final class GlobeView: UIView {
	override public class var layerClass: AnyClass { CAMetalLayer.self }
	private let painter: Painter
	private var watching: [NSObjectProtocol] = []

	/// コマごとに呼ぶ（描く糸から）：時刻（秒）と、描いたか
	public var onFrame: ((Double, Bool) -> Void)? {
		get { painter.onFrame }
		set { painter.run { [painter] in painter.onFrame = newValue } }
	}
	/// 開けなかった・止まった（描く糸から）
	public var onError: ((String) -> Void)? {
		get { painter.onError }
		set { painter.onError = newValue }
	}

	public init(sources: GlobeSources, start: GlobeSpot, tune: GlobeTune = GlobeTune()) {
		let scale = Double(UIScreen.main.nativeScale)
		painter = Painter(sources: sources, start: start, tune: tune, scale: scale)
		super.init(frame: .zero)
		painter.layer = layer as? CAMetalLayer
		layer.isOpaque = true
		layer.contentsScale = scale
		isMultipleTouchEnabled = true
		Ink.language = tune.lang == "local" || tune.lang.isEmpty ? (Locale.current.language.languageCode?.identifier ?? "ja") : tune.lang
		let on = { (name: Notification.Name, what: @escaping () -> Void) in
			self.watching.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in what() })
		}
		// 裏に回ったアプリは GPU を使えない（使うと止められる）＝描く糸が手を離すまで待つ
		on(UIApplication.didEnterBackgroundNotification) { [weak self] in self?.painter.wait { $0.hide() } }
		on(UIApplication.willEnterForegroundNotification) { [weak self] in self?.place() }
		on(ProcessInfo.thermalStateDidChangeNotification) { [weak self] in self?.painter.run { [painter = self?.painter] in painter?.warm() } }
		painter.start()
	}
	@available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
	deinit {
		watching.forEach(NotificationCenter.default.removeObserver)
		painter.close()
	}
	override public func layoutSubviews() {
		super.layoutSubviews()
		if UIApplication.shared.applicationState != .background { place() }
	}
	private func place() {
		let k = painter.scale
		let w = UInt32(max(0, (bounds.width * k).rounded())), h = UInt32(max(0, (bounds.height * k).rounded()))
		if w > 0, h > 0 { painter.run { [painter] in painter.show(w, h) } }
	}

	/// すぐに移る
	public func look(_ v: GlobeSpot) { painter.soon { ortho_look($0, v.raw) } }
	/// 飛んで行く。着くか、途中で止められると done（描く糸から）
	public func fly(_ v: GlobeSpot, _ done: (() -> Void)? = nil) {
		painter.soon { [painter] in
			painter.landed?()
			painter.landed = done
			ortho_fly($0, v.raw)
		}
	}
	/// 眺めが変わった（描く糸から・多い時は毎コマ）
	public var onMove: ((GlobeSpot) -> Void)? {
		get { painter.onMove }
		set { painter.run { [painter] in painter.onMove = newValue } }
	}
	/// 地図を押した（描く糸から）。建物が在れば、地図の上で色が付く。untap で消える
	public var onTap: ((GlobeTap) -> Void)? {
		get { painter.onTap }
		set { painter.run { [painter] in painter.onTap = newValue } }
	}
	/// 引いた地図に衛星の絵を使うか（GlobeSources.satellite が在る時。初めは使う）
	public func satellite(_ on: Bool) { painter.soon { ortho_satellite($0, on) } }
	/// 太陽光と影、夜の地図。at＝その時刻（nil＝今）。初めは切＝いつも昼の一様な明るさ（電池に軽い）
	public func sunlight(_ on: Bool, at: Date? = nil) { painter.soon { ortho_sunlight($0, on, at?.timeIntervalSince1970 ?? .nan) } }
	public func untap() { painter.soon { ortho_untap($0) } }
	/// 今の眺めを、描く糸から渡す
	public func spot(_ to: @escaping (GlobeSpot) -> Void) { painter.soon { [painter] in to(painter.sight($0)) } }
	/// 地点 → この画面部品の中の点。height が無ければ地面の上。見えない所は nil。答えは描く糸から
	public func project(lon: Double, lat: Double, height: Double = .nan, _ to: @escaping (CGPoint?) -> Void) {
		painter.soon { [painter] in
			var n = [Double](repeating: 0, count: 5)
			to(ortho_ask($0, 1, lon, lat, height, &n) ? CGPoint(x: n[0] / painter.scale, y: n[1] / painter.scale) : nil)
		}
	}
	/// 点 → そこの地面の経度・緯度・高さ。空なら nil。答えは描く糸から
	public func unproject(_ p: CGPoint, _ to: @escaping ((lon: Double, lat: Double, height: Double)?) -> Void) {
		painter.soon { [painter] in
			var n = [Double](repeating: 0, count: 5)
			to(ortho_ask($0, 2, p.x * painter.scale, p.y * painter.scale, 0, &n) ? (lon: n[0], lat: n[1], height: n[2]) : nil)
		}
	}
	/// 出典の一覧を、描く糸から渡す。地図のそばに必ず見せる（GlobeCredit を置けばよい）
	public func credits(_ to: @escaping ([String]) -> Void) {
		painter.soon { [painter] core in to(painter.whole { ortho_credits(core, $0, $1) }.split(separator: "\n").map(String.init)) }
	}
	// ───────── 現在地と跡（HereFeed が使う。自分で位置を渡してもよい） ─────────
	/// 追いかけ方が変わった（描く糸から）。指で地図を引っ張ると off になる
	public var onFollow: ((GlobeFollow) -> Void)? {
		get { painter.onFollow }
		set { painter.run { [painter] in painter.onFollow = newValue } }
	}
	/// 現在地。accuracy＝誤差の半径（m）・time＝1970 年からの秒
	public func here(lon: Double, lat: Double, accuracy: Double, time: Double) { painter.soon { ortho_here($0, lon, lat, accuracy, time) } }
	/// 現在地が分からなくなった・見せるのをやめた
	public func lost() {
		painter.soon {
			ortho_here($0, 0, 0, -1, 0)
			ortho_head($0, .nan)
		}
	}
	/// 向き（度・北が 0・時計回り）
	public func head(_ to: Double) { painter.soon { ortho_head($0, to) } }
	public func follow(_ how: GlobeFollow) {
		painter.soon { [painter] in
			ortho_follow($0, how.rawValue)
			painter.tell($0)
		}
	}
	/// 歩いた跡を file へ記録する（在れば続きから）。file は端末の中だけ＝どこへも送らない
	public func track(_ file: URL) { painter.soon { ortho_track_file($0, file.path) } }
	public func record(_ on: Bool) { painter.soon { ortho_track($0, on ? 1 : 0) } }
	/// 跡を、ファイルごと消す
	public func clearTrack() { painter.soon { ortho_track($0, 2) } }
	/// 跡を GPX（他の地図アプリで読める形）で、描く糸から渡す
	public func gpx(_ to: @escaping (String) -> Void) { painter.soon { [painter] core in to(painter.whole { ortho_gpx(core, $0, $1) }) } }
	/// 今見ている範囲を端末に入れる・一覧・削除
	public var saves: GlobeSaves {
		GlobeSaves(
			ask: { [painter] what, to in painter.soon { core in to(painter.whole { what(core, $0, $1) }) } },
			halt: { [painter] in painter.soon { ortho_save_stop($0) } })
	}
	/// 利用者のデータ（GeoJSON・GeoPBF）を重ねる
	public var layers: GlobeLayers {
		GlobeLayers(
			run: { [painter] in painter.soon($0) },
			ask: { [painter] what, to in painter.soon { core in to(painter.whole { what(core, $0, $1) }) } })
	}
	/// 重ねた物が変わった（描く糸から）：読み終えた・読めなかった・外した
	public var onLayers: (() -> Void)? {
		get { painter.onLayers }
		set { painter.run { [painter] in painter.onLayers = newValue } }
	}
	/// 出典の札が、重ねた物の出典も見せる
	func relaid(_ what: @escaping () -> Void) { painter.run { [painter] in painter.relaid = what } }
	/// 測った値を、描く糸から渡す。memory＝GPU のメモリも数える（手間が掛かる）
	public func stats(memory: Bool = false, _ to: @escaping (String) -> Void) { painter.run { [painter] in if let s = painter.stats(memory) { to(s) } } }

	// ───────── 指（画面の糸） ─────────
	private var fingers: [UITouch] = []
	private var before: (x: Double, y: Double, gap: Double, angle: Double) = (0, 0, 0, 0)
	private var tilting: Bool?

	private func measure() -> (x: Double, y: Double, gap: Double, angle: Double) {
		let k = painter.scale
		let a = fingers[0].location(in: self), b = fingers[min(1, fingers.count - 1)].location(in: self)
		let dx = (b.x - a.x) * k, dy = (b.y - a.y) * k
		return ((a.x + b.x) / 2 * k, (a.y + b.y) / 2 * k, hypot(dx, dy), atan2(dy, dx) * 180 / .pi)
	}
	private func begin() {
		if !fingers.isEmpty { before = measure() }
		tilting = nil
	}
	override public func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
		let first = fingers.isEmpty
		fingers += touches.filter { !fingers.contains($0) }
		begin()
		pressed = first && fingers.count == 1 ? (fingers[0].location(in: self), fingers[0].timestamp) : nil
		if first { painter.run { [painter] in painter.held(true) } }
	}
	override public func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
		if let (p, t) = pressed, let now = touches.first?.timestamp, now - t < 0.5 {
			painter.soon { [painter] in ortho_tap($0, p.x * painter.scale, p.y * painter.scale) }
		}
		pressed = nil
		leave(touches)
	}
	/// 押した指の初めの所と時刻。動かしたら nil
	private var pressed: (CGPoint, TimeInterval)?
	override public func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { leave(touches) }
	private func leave(_ touches: Set<UITouch>) {
		fingers.removeAll { touches.contains($0) }
		begin()
		if fingers.isEmpty { painter.run { [painter] in painter.held(false) } }
	}
	override public func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
		guard !fingers.isEmpty else { return }
		// 押しただけの指の揺れで、地図を動かさない
		if let (p, _) = pressed {
			let q = fingers[0].location(in: self)
			if hypot(q.x - p.x, q.y - p.y) < 8 { return }
			pressed = nil
		}
		let now = measure(), was = before, k = painter.scale
		let two = fingers.count >= 2 && was.gap > 0 && now.gap > 0
		if two, tilting == nil {
			// 2 本指の動き始め：間も角も変わらずに上下へ揃って動けば、傾ける
			let travel = abs(now.y - was.y), spread = abs(now.gap - was.gap)
			if travel < 8 * k, spread < 8 * k { return }
			tilting = travel > spread * 2 && travel > abs(now.x - was.x) * 2
		}
		let tilt = two && tilting == true ? (was.y - now.y) / k * 0.25 : 0
		let scale = two && tilting == false ? now.gap / was.gap : 1
		var turn = two && tilting == false ? now.angle - was.angle : 0
		if turn > 180 { turn -= 360 } else if turn < -180 { turn += 360 }
		before = now
		painter.run { [painter] in painter.gesture((was.x, was.y), (now.x, now.y), scale, turn, tilt) }
	}
}

/// 描く糸。run に渡した仕事と、画面の書き換えの合図だけで動く
private final class Painter: Thread, @unchecked Sendable {
	let sources: GlobeSources, first: GlobeSpot, tune: GlobeTune, scale: Double
	var layer: CAMetalLayer?
	var onFrame: ((Double, Bool) -> Void)?
	var onError: ((String) -> Void)?
	var onFollow: ((GlobeFollow) -> Void)?
	var onMove: ((GlobeSpot) -> Void)?
	var onTap: ((GlobeTap) -> Void)?
	var landed: (() -> Void)?
	var onLayers: (() -> Void)?
	var relaid: (() -> Void)?
	// ここから描く糸だけが触る（loop は ready の後なら、どこから読んでもよい）
	private var core: OpaquePointer?
	private var link: CADisplayLink?
	private var loop: CFRunLoop!
	private var size: (UInt32, UInt32) = (0, 0)
	private var shown = false, closed = false
	private var following = GlobeFollow.off
	/// 芯が開く前に頼まれた事は、開いてからする
	private var waiting: [(OpaquePointer) -> Void] = []
	private let ready = DispatchSemaphore(value: 0)

	init(sources: GlobeSources, start: GlobeSpot, tune: GlobeTune, scale: Double) {
		(self.sources, first, self.tune, self.scale) = (sources, start, tune, scale)
		super.init()
		name = "globe"
		qualityOfService = .userInteractive
		stackSize = 4 << 20
	}
	override func start() {
		super.start()
		ready.wait()
	}
	override func main() {
		loop = CFRunLoopGetCurrent()
		let link = CADisplayLink(target: self, selector: #selector(step))
		if tune.fps > 0 { link.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: Float(tune.fps), preferred: Float(tune.fps)) }
		link.isPaused = true
		link.add(to: .current, forMode: .common)
		self.link = link
		ready.signal()
		while !closed { autoreleasepool { _ = RunLoop.current.run(mode: .default, before: .distantFuture) } }
	}
	func run(_ what: @escaping () -> Void) {
		CFRunLoopPerformBlock(loop, CFRunLoopMode.commonModes.rawValue, what)
		CFRunLoopWakeUp(loop)
	}
	func soon(_ what: @escaping (OpaquePointer) -> Void) {
		run { [self] in
			if let core { what(core) } else if !closed { waiting.append(what) }
		}
	}
	func tell(_ core: OpaquePointer) {
		guard let now = GlobeFollow(rawValue: ortho_following(core)), now != following else { return }
		following = now
		onFollow?(now)
	}
	/// 長さの決まらない文を、全部読む
	func whole(_ from: (UnsafeMutablePointer<CChar>, Int) -> Int) -> String {
		var room = [CChar](repeating: 0, count: 1 << 16)
		let n = room.withUnsafeMutableBufferPointer { from($0.baseAddress!, $0.count) }
		if n >= room.count {
			room = [CChar](repeating: 0, count: n + 1)
			_ = room.withUnsafeMutableBufferPointer { from($0.baseAddress!, $0.count) }
		}
		return String(cString: room)
	}
	/// 済むまで待つ
	func wait(_ what: @escaping (Painter) -> Void) {
		let done = DispatchSemaphore(value: 0)
		run { [self] in
			what(self)
			done.signal()
		}
		done.wait()
	}
	/// 片付ける。この後は使えない
	func close() {
		run { [self] in
			link?.invalidate()
			link = nil
			ortho_destroy(core)
			core = nil
			closed = true
		}
	}
	private func read(_ from: (UnsafeMutablePointer<CChar>, Int) -> Int) -> String {
		var room = [CChar](repeating: 0, count: 4096)
		_ = room.withUnsafeMutableBufferPointer { from($0.baseAddress!, $0.count) }
		return String(cString: room)
	}
	private func fail() {
		let why = read { ortho_error($0, $1) }
		link?.isPaused = true
		onError?(why)
	}

	func show(_ w: UInt32, _ h: UInt32) {
		guard !closed, let layer else { return }
		let to = Unmanaged.passUnretained(layer).toOpaque()
		if let core {
			if shown, size == (w, h) { return }
			guard ortho_surface(core, to, w, h) else { return fail() }
		} else {
			let t = OrthoTune(
				dpr: scale, far_: tune.far, thin: tune.thin, small_: tune.small, budget: UInt64(tune.budget), samples: UInt32(tune.samples), aniso: UInt32(tune.aniso),
				roads: Int32(tune.roads), most: UInt32(tune.most), lean: tune.lean, trim: tune.trim, ease: tune.ease, signs: tune.signs)
			core = ortho_create(to, w, h, sources.list, first.raw, t, tune.lang) { text, px, bold, halo, sink in
				autoreleasepool { Ink.draw(String(cString: text), px: CGFloat(px), bold: bold, halo: CGFloat(halo), sink: sink) }
			}
			guard core != nil else { return fail() }
			warm()
			if let core { waiting.forEach { $0(core) } }
			waiting = []
		}
		size = (w, h)
		shown = true
		link?.isPaused = false
	}
	func hide() {
		shown = false
		link?.isPaused = true
		if let core { _ = ortho_surface(core, nil, 0, 0) }
	}
	/// 端末が熱い：上がりきる前から描く手間を減らし、遅くなるのを防ぐ
	func warm() {
		if let core { ortho_hot(core, ProcessInfo.processInfo.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue) }
	}
	func sight(_ core: OpaquePointer) -> GlobeSpot {
		var n = [Double](repeating: 0, count: 5)
		_ = ortho_ask(core, 0, 0, 0, 0, &n)
		return GlobeSpot(n[0], n[1], n[2], n[3], n[4])
	}
	private func news(_ core: OpaquePointer) {
		let n = ortho_news(core)
		if n & 1 != 0, let onMove { onMove(sight(core)) }
		if n & 2 != 0, let onTap, let t = GlobeTap.read(whole { ortho_tapped(core, $0, $1) }) { onTap(t) }
		if n & 8 != 0 {
			relaid?()
			onLayers?()
		}
		if n & 4 != 0 {
			let f = landed
			landed = nil
			f?()
		}
	}
	func held(_ on: Bool) { if let core { ortho_held(core, on) } }
	func gesture(_ a: (Double, Double), _ b: (Double, Double), _ scale: Double, _ turn: Double, _ tilt: Double) {
		guard let core else { return }
		ortho_gesture(core, a.0, a.1, b.0, b.1, scale, turn, tilt)
		tell(core)
	}
	func stats(_ memory: Bool) -> String? {
		guard let core else { return nil }
		return read { ortho_stats(core, memory, $0, $1) }
	}
	@objc private func step(_ link: CADisplayLink) {
		guard shown, let core else { return }
		let drew = ortho_frame(core)
		if drew < 0 { return fail() }
		news(core)
		onFrame?(link.timestamp, drew == 1)
	}
}
