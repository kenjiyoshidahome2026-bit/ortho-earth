import CoreLocation
import UIKit

/// 端末の位置と向きを GlobeView に渡す。許可が無ければ、start が頼む（Info.plist に NSLocationWhenInUseUsageDescription が要る）。
/// 画面に出ている間だけ動く：アプリが裏に回ると止まり、戻ると続ける。
/// 電池のため、追いかけも記録もしていない間は、粗く測る。画面の糸から使う。
@MainActor
public final class HereFeed: NSObject, @preconcurrency CLLocationManagerDelegate {
	private let places = CLLocationManager()
	private weak var globe: GlobeView?
	private var on = false
	/// 細かく測る：追いかけている・記録している間
	public var fine = false { didSet { if fine != oldValue { tune() } } }

	public init(_ globe: GlobeView) {
		self.globe = globe
		super.init()
		places.delegate = self
		places.activityType = .fitness
		places.headingFilter = 2 // 置いてある端末の細かい揺れで、地図を描き直させない
		tune()
		// selector で頼めば、この物が消える時に自分で外れる（位置の測りも、CLLocationManager と一緒に止まる）
		for (name, what) in [
			(UIApplication.didEnterBackgroundNotification, #selector(hidden)),
			(UIApplication.willEnterForegroundNotification, #selector(shown)),
			(UIDevice.orientationDidChangeNotification, #selector(turn)),
		] { NotificationCenter.default.addObserver(self, selector: what, name: name, object: nil) }
	}
	@objc private func hidden() { rest() }
	@objc private func shown() { if on { go() } }
	public func start() {
		guard !on else { return }
		on = true
		if places.authorizationStatus == .notDetermined { places.requestWhenInUseAuthorization() } else { go() }
	}
	public func stop() {
		on = false
		rest()
	}
	private func tune() {
		places.desiredAccuracy = fine ? kCLLocationAccuracyBest : kCLLocationAccuracyHundredMeters
		places.distanceFilter = fine ? 2 : 10
	}
	private func go() {
		guard [.authorizedWhenInUse, .authorizedAlways].contains(places.authorizationStatus) else { return }
		turn()
		places.startUpdatingLocation()
		if CLLocationManager.headingAvailable() { places.startUpdatingHeading() }
	}
	private func rest() {
		places.stopUpdatingLocation()
		places.stopUpdatingHeading()
	}
	/// 画面を横にしていても、画面の上の向きを測る
	@objc private func turn() {
		switch globe?.window?.windowScene?.interfaceOrientation {
		case .landscapeLeft: places.headingOrientation = .landscapeRight // 画面と端末で、左右の呼び方が逆
		case .landscapeRight: places.headingOrientation = .landscapeLeft
		case .portraitUpsideDown: places.headingOrientation = .portraitUpsideDown
		default: places.headingOrientation = .portrait
		}
	}
	public func locationManagerDidChangeAuthorization(_ m: CLLocationManager) {
		if m.authorizationStatus == .denied || m.authorizationStatus == .restricted {
			rest()
			globe?.lost()
		} else if on { go() }
	}
	public func locationManager(_ m: CLLocationManager, didUpdateLocations got: [CLLocation]) {
		// 測り始めに届く、古い位置は使わない
		for l in got where l.horizontalAccuracy >= 0 && -l.timestamp.timeIntervalSinceNow < 120 {
			globe?.here(lon: l.coordinate.longitude, lat: l.coordinate.latitude, accuracy: l.horizontalAccuracy, time: l.timestamp.timeIntervalSince1970)
		}
	}
	public func locationManager(_ m: CLLocationManager, didUpdateHeading h: CLHeading) {
		guard h.headingAccuracy >= 0 else { return }
		globe?.head(h.trueHeading >= 0 ? h.trueHeading : h.magneticHeading)
	}
	/// 一時の失敗は待てば直る。許可の失敗は上で受ける
	public func locationManager(_ m: CLLocationManager, didFailWithError e: Error) {}
}
