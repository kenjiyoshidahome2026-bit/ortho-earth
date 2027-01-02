import Foundation

/// 決まった動きで測り、標準出力へ書く。場面と道は Android の試作（MainActivity）と同じ。中の値は描く糸だけが触る
final class Bench {
	enum Plan {
		case web, route
		var start: GlobeSpot { self == .web ? Bench.scenes[0].at : Bench.route[0] }
	}
	/// 1 秒あたりの動き：東へ（m）・回す（度）・寄る（zoom）
	struct Scene {
		let name: String, at: GlobeSpot
		var east = 0.0, turn = 0.0, closer = 0.0
	}
	static let scenes = [
		Scene(name: "world-spin", at: GlobeSpot(139, 30, 2.2), east: 1.2e6),
		Scene(name: "japan-pan", at: GlobeSpot(137.5, 36, 6.5), east: 40000),
		Scene(name: "fuji-turn", at: GlobeSpot(138.727, 35.361, 11.5, 62), turn: 20),
		Scene(name: "tokyo-plan", at: GlobeSpot(139.7671, 35.6812, 15.5), east: 250),
		Scene(name: "tokyo-pan", at: GlobeSpot(139.7671, 35.6812, 17, 60), east: 120),
		Scene(name: "tokyo-turn", at: GlobeSpot(139.7671, 35.6812, 16.5, 70), turn: 25),
		Scene(name: "zoom-in", at: GlobeSpot(139.7671, 35.6812, 9), closer: 1.2),
	]
	static let route = [
		GlobeSpot(138.5, 30, 2.6), GlobeSpot(178.5, 20, 2.8), GlobeSpot(138.73, 35.2, 9, 55), GlobeSpot(138.73, 35.36, 11.5, 65, 120),
		GlobeSpot(139.70, 35.60, 13, 50, 30), GlobeSpot(139.767, 35.681, 15.5, 60, 60), GlobeSpot(139.80, 35.72, 15.5, 60, 120),
	]
	static let legs = ["globe-spin", "dive-to-fuji", "orbit-fuji", "fuji-to-tokyo", "into-tokyo", "along-tokyo"]
	/// 1 場面と 1 区間の秒
	static let span = 6.0, leg = 8.0

	private unowned let globe: GlobeView
	private let say: (String) -> Void
	private var gaps: [Double] = [], cpu: [Double] = [], gpu: [Double] = [], light: [Double] = []
	private var last = 0.0, skip = 0

	init(_ globe: GlobeView, _ plan: Plan, _ say: @escaping (String) -> Void) {
		(self.globe, self.say) = (globe, say)
		if plan == .web { web() } else { route() }
	}
	private func tell(_ s: String) {
		print("ortho-bench \(s)")
		fflush(stdout)
	}
	private func tick(_ now: Double, _ drew: Bool) {
		if skip > 0 { skip -= 1 } else if last != 0 { gaps.append((now - last) * 1000) }
		last = now
		guard drew, skip == 0 else { return }
		globe.stats { [self] s in
			let v = Bench.values(s)
			cpu.append(v["cpu"] ?? 0)
			gpu.append(v["gpu"] ?? 0)
			light.append(v["light"] ?? 0)
		}
	}
	static func values(_ s: String) -> [String: Double] {
		Dictionary(s.split(separator: " ").compactMap { p in
			let k = p.split(separator: "=")
			return k.count == 2 ? Double(k[1]).map { (String(k[0]), $0) } : nil
		}, uniquingKeysWith: { $1 })
	}
	private func report(_ name: String) {
		guard !gaps.isEmpty else { return }
		func at(_ l: [Double], _ q: Double) -> Double { l.isEmpty ? 0 : l.sorted()[Int(Double(l.count - 1) * q)] }
		func mean(_ l: [Double]) -> Double { l.isEmpty ? 0 : l.reduce(0, +) / Double(l.count) }
		let line = String(
			format: "leg=%@ frames=%d drawn=%d fps=%.1f p50=%.2f p95=%.2f p99=%.2f max=%.2f cpu50=%.2f cpu95=%.2f gpu50=%.2f gpu95=%.2f light=%.0f%% footprint=%.0fMB heat=%d",
			name, gaps.count, cpu.count, 1000 / mean(gaps), at(gaps, 0.5), at(gaps, 0.95), at(gaps, 0.99), at(gaps, 1), at(cpu, 0.5), at(cpu, 0.95), at(gpu, 0.5), at(gpu, 0.95), mean(light) * 100, Bench.footprint(), ProcessInfo.processInfo.thermalState.rawValue)
		tell(line)
		say(line)
		globe.stats(memory: true) { [self] s in tell("\(name) \(s)") }
		skip = 4
		gaps.removeAll(); cpu.removeAll(); gpu.removeAll(); light.removeAll()
	}
	/// iOS がこのアプリに数えているメモリ（MB。GPU の分も入る）
	static func footprint() -> Double {
		var info = task_vm_info_data_t()
		var n = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
		let ok = withUnsafeMutablePointer(to: &info) { p in
			p.withMemoryRebound(to: integer_t.self, capacity: Int(n)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &n) }
		}
		return ok == KERN_SUCCESS ? Double(info.phys_footprint) / 1_048_576 : 0
	}
	private func finish() {
		globe.onFrame = nil
		tell("done")
	}

	/// 場面ごとに、揃うのを待ってから動かして測る（v3/app/bench.ts と同じ）
	private func web() {
		var n = 0, from = 0.0, begun = 0.0
		globe.onFrame = { [self] now, drew in
			guard n < Bench.scenes.count else { return }
			if begun == 0 { begun = now }
			let s = Bench.scenes[n]
			if from == 0 {
				let (view, since) = (n, begun)
				if now - since > 2.5 {
					globe.stats { [self] t in
						let full = t.contains(" missing=0 loading=0 ") && t.contains(" wait=0 ")
						if view == n, from == 0, full || now - since > 30 {
							from = now
							tell("start=\(s.name) full=\(full) waited=\(Int((now - since) * 1000))ms")
						}
					}
				}
				return globe.look(s.at)
			}
			let t = now - from
			tick(now, drew)
			if t >= Bench.span {
				report(s.name)
				n += 1
				(from, begun, last) = (0, 0, 0)
				return n == Bench.scenes.count ? finish() : globe.look(Bench.scenes[n].at)
			}
			var v = s.at
			v.lon += s.east * t * 360 / (2 * .pi * 6378137 * cos(v.lat * .pi / 180))
			v.bearing = (v.bearing + s.turn * t).truncatingRemainder(dividingBy: 360)
			v.zoom += s.closer * t
			globe.look(v)
		}
	}
	/// 決まった道を同じ速さで動かす
	private func route() {
		var from = 0.0, leg = -1
		globe.onFrame = { [self] now, drew in
			if from == 0 { from = now }
			let t = now - from, n = Int(t / Bench.leg)
			if n != leg {
				if leg >= 0, leg < Bench.legs.count { report(Bench.legs[leg]) }
				leg = n
				last = 0
				if n >= Bench.route.count - 1 { return finish() }
			}
			guard n < Bench.route.count - 1 else { return }
			tick(now, drew)
			let a = Bench.route[n], b = Bench.route[n + 1], x = t / Bench.leg - Double(n), k = x * x * (3 - 2 * x)
			func mix(_ p: KeyPath<GlobeSpot, Double>) -> Double { a[keyPath: p] + (b[keyPath: p] - a[keyPath: p]) * k }
			globe.look(GlobeSpot(mix(\.lon), mix(\.lat), mix(\.zoom), mix(\.pitch), mix(\.bearing)))
		}
	}
}
