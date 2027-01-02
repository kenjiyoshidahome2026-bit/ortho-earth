package org.orthoearth.globe

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.GeomagneticField
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.display.DisplayManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.location.LocationRequest
import android.os.Build
import android.os.Looper
import android.os.SystemClock
import android.view.Display
import android.view.Surface
import kotlin.math.abs

/**
 * 端末の位置と向きを GlobeView に渡す。Google の部品は使わない＝どの端末でも動く。
 * 位置の許可は、使うアプリが先に取る（無ければ start は false）。画面に出ている間だけ動かす：onStart で start、onStop で stop。
 * 電池のため、追いかけも記録もしていない間は、粗く・たまにだけ測る。画面の糸から呼ぶ。
 */
class HereFeed(private val context: Context, private val globe: GlobeView) : LocationListener, SensorEventListener {
	private val places = context.getSystemService(LocationManager::class.java)
	private val sensors = context.getSystemService(SensorManager::class.java)
	private val screen = context.getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)
	private var on = false
	/** 細かく測る：追いかけている・記録している間 */
	var fine = false
		set(v) {
			if (field == v) return
			field = v
			if (on) ask()
		}
	private var last: Location? = null
	/** 磁石の北と本当の北の差（度） */
	private var lean = 0f
	private var told = 0L
	private var way = Double.NaN

	fun start(): Boolean {
		if (on) return true
		if (!allowed(Manifest.permission.ACCESS_COARSE_LOCATION) && !allowed(Manifest.permission.ACCESS_FINE_LOCATION)) return false
		on = true
		ask()
		sensors.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)?.let { sensors.registerListener(this, it, SensorManager.SENSOR_DELAY_UI) }
		return true
	}
	/** 測っていたら true */
	fun stop(): Boolean {
		if (!on) return false
		on = false
		places.removeUpdates(this)
		sensors.unregisterListener(this)
		return true
	}
	private fun allowed(what: String) = context.checkSelfPermission(what) == PackageManager.PERMISSION_GRANTED
	private fun ask() {
		places.removeUpdates(this)
		val exact = allowed(Manifest.permission.ACCESS_FINE_LOCATION)
		val (gap, step) = if (fine) 1000L to 2f else 10_000L to 10f
		try {
			if (Build.VERSION.SDK_INT >= 31 && places.hasProvider(LocationManager.FUSED_PROVIDER)) {
				val want = LocationRequest.Builder(gap).setMinUpdateDistanceMeters(step)
					.setQuality(if (fine) LocationRequest.QUALITY_HIGH_ACCURACY else LocationRequest.QUALITY_BALANCED_POWER_ACCURACY).build()
				places.requestLocationUpdates(LocationManager.FUSED_PROVIDER, want, context.mainExecutor, this)
			} else {
				val from = listOfNotNull(LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER.takeIf { exact && fine })
				for (p in from) if (p in places.allProviders) places.requestLocationUpdates(p, gap, step, this, Looper.getMainLooper())
			}
			// 測り終わるまでの間、少し前の位置を見せる
			if (last == null) places.allProviders.mapNotNull { if (it == LocationManager.GPS_PROVIDER && !exact) null else places.getLastKnownLocation(it) }
				.filter { age(it) < 120 }.minByOrNull { it.accuracy }?.let(::onLocationChanged)
		} catch (_: SecurityException) {
			stop() // 使っている間に許可が外された
			globe.lost()
		}
	}
	private fun age(l: Location) = (SystemClock.elapsedRealtimeNanos() - l.elapsedRealtimeNanos) / 1e9

	override fun onLocationChanged(l: Location) {
		// 2 つの測り方が混ざる時：新しい細かい位置を、粗い位置で上書きしない
		val was = last
		if (was != null && l.accuracy > was.accuracy * 2 && age(was) < 10) return
		last = l
		lean = GeomagneticField(l.latitude.toFloat(), l.longitude.toFloat(), l.altitude.toFloat(), System.currentTimeMillis()).declination
		globe.here(l.longitude, l.latitude, if (l.hasAccuracy()) l.accuracy.toDouble() else 100.0, l.time / 1000.0)
	}
	override fun onProviderEnabled(p: String) {}
	override fun onProviderDisabled(p: String) {}
	@Deprecated("古い端末が呼ぶ") override fun onStatusChanged(p: String?, s: Int, e: android.os.Bundle?) {}

	private val turn = FloatArray(9)
	private val held = FloatArray(9)
	private val angles = FloatArray(3)
	override fun onSensorChanged(e: SensorEvent) {
		val now = SystemClock.elapsedRealtime()
		if (now - told < 90) return
		SensorManager.getRotationMatrixFromVector(turn, e.values)
		// 画面を横にしていても、画面の上の向きを測る
		val (x, y) = when (screen.rotation) {
			Surface.ROTATION_90 -> SensorManager.AXIS_Y to SensorManager.AXIS_MINUS_X
			Surface.ROTATION_180 -> SensorManager.AXIS_MINUS_X to SensorManager.AXIS_MINUS_Y
			Surface.ROTATION_270 -> SensorManager.AXIS_MINUS_Y to SensorManager.AXIS_X
			else -> SensorManager.AXIS_X to SensorManager.AXIS_Y
		}
		SensorManager.remapCoordinateSystem(turn, x, y, held)
		SensorManager.getOrientation(held, angles)
		val to = (Math.toDegrees(angles[0].toDouble()) + lean + 360) % 360
		// 置いてある端末の細かい揺れで、地図を描き直させない
		if (abs((to - way + 540) % 360 - 180) < 2) return
		told = now
		way = to
		globe.head(to)
	}
	override fun onAccuracyChanged(s: Sensor?, a: Int) {}
}
