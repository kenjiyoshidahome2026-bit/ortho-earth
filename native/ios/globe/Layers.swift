#if SWIFT_PACKAGE
import OrthoCore
#endif
import Foundation

/// 重ねたデータの見せ方。意味と初めの値は Android の LayerStyle と同じ。色は CSS の書き方（"#06c" など）
public struct GlobeLayerStyle {
	/// 塗りと線の色（nil＝by のどれにも当たらない地物を描かない）
	public var color: String? = "#e0452b"
	/// 色を決める属性と、その値 → 色（後ろほど上に描く）
	public var by: String?
	public var colors: KeyValuePairs<String, String> = [:]
	/// 塗りの濃さ 0〜1・線の太さ・点の半径（pt）
	public var fill = 0.4, width = 1.2, radius = 4.0
	/// 押して選べるか
	public var tap = true
	public init() {}
	/// 並びが要る＝自分で書く
	var json: String {
		func quote(_ s: String) -> String { (try? JSONEncoder().encode(s)).map { String(decoding: $0, as: UTF8.self) } ?? "\"\"" }
		let all = colors.map { "\(quote($0.key)):\(quote($0.value))" }.joined(separator: ",")
		return "{\"color\":\(color.map(quote) ?? "null"),\"by\":\(by.map(quote) ?? "null"),\"colors\":{\(all)},\"fill\":\(fill),\"width\":\(width),\"radius\":\(radius),\"tap\":\(tap)}"
	}
}
/// 重ねた物 1 つ。count＝地物の数・bounds＝西・南・東・北（日付変更線をまたげば、東は 180 を超える）・error＝読めなかったわけ
public struct GlobeLayer: Decodable {
	public let name: String
	let state: String
	let message: String?
	let count: Int?
	public let bounds: [Double]?
	public var ready: Bool { state == "shown" }
	public var error: String? { message }
	public var features: Int { count ?? 0 }
}
/// 押した地物。index＝ファイルの中での番号（0 から）・props＝属性
public struct GlobeFeature {
	public let layer: String
	public let index: Int
	public let props: [String: Any]
}

/// 利用者のデータを地図に重ねる：GeoJSON か GeoPBF（gzip で包んだ物も）。中身は端末の中だけで使い、どこへも送らない。
/// 読むのは別の糸。終わると GlobeView.onLayers が呼ばれ、読めなかったわけは list で分かる。答えは描く糸から渡す。
public struct GlobeLayers {
	let run: (@escaping (OpaquePointer) -> Void) -> Void
	/// 芯を借りて、文を受け取る
	let ask: (@escaping (OpaquePointer, UnsafeMutablePointer<CChar>, Int) -> Int, @escaping (String) -> Void) -> Void
	/// 重ねる。新しい物ほど上。同じ名前が在れば入れ替える
	public func put(_ name: String, _ data: Data, _ style: GlobeLayerStyle = GlobeLayerStyle()) {
		run { core in data.withUnsafeBytes { ortho_lay(core, name, $0.bindMemory(to: UInt8.self).baseAddress, data.count, "", style.json) } }
	}
	public func put(_ name: String, file: URL, _ style: GlobeLayerStyle = GlobeLayerStyle()) { run { ortho_lay($0, name, nil, 0, file.path, style.json) } }
	/// 見せ方だけを替える。答えは失敗のわけ（空＝受け付けた）
	public func style(_ name: String, _ style: GlobeLayerStyle, _ to: @escaping (String) -> Void = { _ in }) { ask({ ortho_layer($0, 0, name, style.json, $1, $2) }, to) }
	public func remove(_ name: String) { ask({ ortho_layer($0, 1, name, "", $1, $2) }, { _ in }) }
	/// 全体が見える所へ飛ぶ。答えは失敗のわけ（空＝飛び始めた）
	public func show(_ name: String, _ to: @escaping (String) -> Void = { _ in }) { ask({ ortho_layer($0, 2, name, "", $1, $2) }, to) }
	/// 下から上の順
	public func list(_ to: @escaping ([GlobeLayer]) -> Void) {
		ask({ ortho_layers($0, $1, $2) }) { to((try? JSONDecoder().decode([GlobeLayer].self, from: Data($0.utf8))) ?? []) }
	}
}
