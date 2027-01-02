#if SWIFT_PACKAGE
import OrthoCore
#endif
import Foundation

/// 保存した範囲。done＝全部そろった・bytes＝保存で増えた大きさ（他の範囲と共に使う分は数えない）・at＝保存した時（1970 年からの ms）
public struct GlobeArea: Decodable {
	public let id, name: String
	public let lon, lat, zoom, at: Double
	public let done: Bool
	public let bytes: Int64
	public var spot: GlobeSpot { GlobeSpot(lon, lat, zoom) }
}
/// 保存の進み。planned＝数え終えた（go を呼ぶと、その大きさだけ取りに行く）
public enum GlobeSaving {
	case idle, planning(done: Int64, total: Int64), planned(bytes: Int64), running(done: Int64, total: Int64), done(id: String), failed(String)
}

/// 範囲の保存。plan → 大きさを見せて確かめる → go。進みは state で時々聞く。
/// 答えはどれも、描く糸から渡す。plan・go・drop の答えは失敗のわけ（空＝受け付けた）。
public struct GlobeSaves {
	/// 芯を借りて、文を受け取る
	let ask: (@escaping (OpaquePointer, UnsafeMutablePointer<CChar>, Int) -> Int, @escaping (String) -> Void) -> Void
	let halt: () -> Void
	private struct State: Decodable {
		let state: String
		let done, total, bytes: Int64?
		let id, message: String?
	}
	/// 今の画面の範囲を、真上から見た大きさで。again＝保存し直す（続きから取る）範囲の id
	public func plan(_ name: String, again: String = "", _ to: @escaping (String) -> Void = { _ in }) { ask({ ortho_save_plan($0, name, again, $1, $2) }, to) }
	public func go(_ to: @escaping (String) -> Void = { _ in }) { ask({ ortho_save_go($0, $1, $2) }, to) }
	/// やめる。取った分は残る
	public func stop() { halt() }
	public func drop(_ id: String, _ to: @escaping (String) -> Void = { _ in }) { ask({ ortho_save_drop($0, id, $1, $2) }, to) }
	public func state(_ to: @escaping (GlobeSaving) -> Void) {
		ask({ ortho_save_state($0, $1, $2) }) { text in
			let s = try? JSONDecoder().decode(State.self, from: Data(text.utf8))
			switch s?.state {
			case "planning": to(.planning(done: s?.done ?? 0, total: s?.total ?? 0))
			case "planned": to(.planned(bytes: s?.bytes ?? 0))
			case "saving": to(.running(done: s?.done ?? 0, total: s?.total ?? 0))
			case "saved": to(.done(id: s?.id ?? ""))
			case "error": to(.failed(s?.message ?? ""))
			default: to(.idle)
			}
		}
	}
	/// 新しい順
	public func list(_ to: @escaping ([GlobeArea]) -> Void) {
		ask({ ortho_save_list($0, $1, $2) }) { to((try? JSONDecoder().decode([GlobeArea].self, from: Data($0.utf8))) ?? []) }
	}
}
