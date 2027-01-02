package org.orthoearth.globe

import android.view.Surface

/** Rust の芯（android/rust）への口。どれも GlobeView の描く糸から呼ぶ */
internal object Native {
	init {
		System.loadLibrary("ortho")
	}
	@JvmStatic external fun create(
		surface: Surface, sources: String, lon: Double, lat: Double, zoom: Double, pitch: Double, bearing: Double, dpr: Double,
		samples: Int, aniso: Int, lean: Boolean, roads: Int, budget: Long, far: Double, trim: Boolean, thin: Double, small: Double, most: Int, ease: Boolean, lang: String, signs: Boolean,
	): Long
	@JvmStatic external fun destroy(at: Long)
	@JvmStatic external fun surface(at: Long, surface: Surface?)
	@JvmStatic external fun frame(at: Long): Boolean
	@JvmStatic external fun gesture(at: Long, x0: Double, y0: Double, x1: Double, y1: Double, scale: Double, turn: Double, tilt: Double)
	@JvmStatic external fun held(at: Long, held: Boolean)
	@JvmStatic external fun hot(at: Long, hot: Boolean)
	@JvmStatic external fun look(at: Long, lon: Double, lat: Double, zoom: Double, pitch: Double, bearing: Double)
	@JvmStatic external fun fly(at: Long, lon: Double, lat: Double, zoom: Double, pitch: Double, bearing: Double)
	@JvmStatic external fun tap(at: Long, x: Double, y: Double)
	@JvmStatic external fun untap(at: Long)
	@JvmStatic external fun news(at: Long): Int
	@JvmStatic external fun tapped(at: Long): String
	@JvmStatic external fun credits(at: Long): String
	@JvmStatic external fun ask(at: Long, what: Int, a: Double, b: Double, c: Double, to: DoubleArray): Boolean
	@JvmStatic external fun here(at: Long, lon: Double, lat: Double, accuracy: Double, time: Double)
	@JvmStatic external fun head(at: Long, to: Double)
	@JvmStatic external fun follow(at: Long, how: Int)
	@JvmStatic external fun following(at: Long): Int
	@JvmStatic external fun track(at: Long, what: Int)
	@JvmStatic external fun trackFile(at: Long, path: String)
	@JvmStatic external fun gpx(at: Long): String
	@JvmStatic external fun savePlan(at: Long, name: String, id: String): String
	@JvmStatic external fun saveGo(at: Long): String
	@JvmStatic external fun saveDrop(at: Long, id: String): String
	@JvmStatic external fun saveStop(at: Long)
	@JvmStatic external fun saveState(at: Long): String
	@JvmStatic external fun saveList(at: Long): String
	@JvmStatic external fun satellite(at: Long, on: Boolean)
	@JvmStatic external fun sunlight(at: Long, on: Boolean, time: Double)
	@JvmStatic external fun lay(at: Long, name: String, bytes: ByteArray?, path: String, style: String)
	@JvmStatic external fun layer(at: Long, what: Int, name: String, style: String): String
	@JvmStatic external fun layers(at: Long): String
	@JvmStatic external fun stats(at: Long): String
	@JvmStatic external fun memory(at: Long): String
}
