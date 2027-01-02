#if SWIFT_PACKAGE
import OrthoCore
#endif
import CoreText
import UIKit

/// 地名を、端末の字で 1 語ずつ絵にする。芯の「ink」の糸だけが呼ぶ
enum Ink {
	/// 漢字の形を選ぶ言語（"ja" など）。芯を開く前に決める
	nonisolated(unsafe) static var language = "ja"

	/// 1 画素 2 バイト（字の濃さ・縁取りの濃さ）にして sink へ渡す。大きすぎる物は渡さない
	static func draw(_ text: String, px: CGFloat, bold: Bool, halo: CGFloat, sink: UnsafeMutableRawPointer?) {
		let font = UIFont.systemFont(ofSize: px, weight: bold ? .semibold : .medium)
		let look: [NSAttributedString.Key: Any] = [
			.font: font,
			NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true,
			NSAttributedString.Key(kCTLanguageAttributeName as String): language,
		]
		let rows = text.components(separatedBy: "\n").map { CTLineCreateWithAttributedString(NSAttributedString(string: $0, attributes: look)) }
		let sizes = rows.map { row -> (wide: CGFloat, up: CGFloat, down: CGFloat) in
			var up: CGFloat = 0, down: CGFloat = 0
			let wide = CTLineGetTypographicBounds(row, &up, &down, nil)
			return (CGFloat(wide), up, down)
		}
		let wide = sizes.map(\.wide).max() ?? 0
		let tall = max(sizes.map { $0.up + $0.down }.max() ?? 0, px * 1.3)
		let step = px * 1.2
		let w = Int((wide + halo + 4).rounded(.up)), h = Int((tall + step * CGFloat(rows.count - 1) + halo + 2).rounded(.up))
		guard w <= 2048, h <= 256 else { return }
		var out = [UInt8](repeating: 0, count: w * h * 2)
		for n in 0 ..< (halo > 0 ? 2 : 1) {
			var pic = [UInt8](repeating: 0, count: w * h)
			let done = pic.withUnsafeMutableBytes { raw -> Bool in
				guard let to = CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
				to.setFillColor(gray: 1, alpha: 1)
				to.setStrokeColor(gray: 1, alpha: 1)
				to.setLineWidth(halo)
				to.setLineJoin(.round)
				to.setTextDrawingMode(n == 0 ? .fill : .stroke)
				for (i, row) in rows.enumerated() {
					let s = sizes[i]
					// 絵の座標は下が 0。字の上下の真ん中を、行の真ん中に合わせる
					let middle = CGFloat(h) / 2 - step * (CGFloat(i) - CGFloat(rows.count - 1) / 2)
					to.textPosition = CGPoint(x: (CGFloat(w) - s.wide) / 2, y: middle - (s.up - s.down) / 2)
					CTLineDraw(row, to)
				}
				return true
			}
			guard done else { return }
			for i in 0 ..< w * h { out[i * 2 + n] = pic[i] }
		}
		ortho_inked(sink, UInt32(w), UInt32(h), Float(wide), out)
	}
}
