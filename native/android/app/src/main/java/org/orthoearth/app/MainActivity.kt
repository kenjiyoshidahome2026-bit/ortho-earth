package org.orthoearth.app

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.os.Debug
import android.util.Log
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.TextView
import java.io.File
import org.orthoearth.globe.GlobeView
import org.orthoearth.globe.Sources
import org.orthoearth.globe.Tune
import org.orthoearth.globe.View

/**
 * 試作の画面：地球儀・測った値・出典。
 * adb から：--es view 14/35.68/139.77/50/20（zoom/緯度/経度/傾き/方位）・--ez bench true（決まった道を動かして測る）
 * --ez still true＝決まった眺めで止まって測る。--ei samples 1・--ei aniso 2・--ez lean false・--ei roads 1・--ei budget 200（MB）・--ef far 0・--ez trim false・--ef thin 0・--ef small 0・--ei most 500000・--ez ease false・--ei fps 0で加減を変える
 */
class MainActivity : Activity() {
	private lateinit var globe: GlobeView
	private lateinit var words: TextView
	private val times = ArrayList<Double>()
	private var last = 0L

	override fun onCreate(saved: Bundle?) {
		super.onCreate(saved)
		window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
		val world = unpack("world")
		val r2 = "https://r2.equaltiles.org/GIS/hpx/"
		val sources = Sources(r2 + "jtrial-parts/base", r2 + "jtrial/world/roads-patch", r2 + "jtrial-parts/dem", world.path, r2 + "jtrial/world/coast",
			listOf(r2 + "jtrial/world/buildings-far", r2 + "jtrial-parts/buildings-patch", r2 + "jtrial-parts/buildings"))
		val bench = intent.getBooleanExtra("bench", false)
		val still = intent.getBooleanExtra("still", false)
		val tune = Tune(
			intent.getIntExtra("samples", 4), intent.getIntExtra("aniso", 8), intent.getBooleanExtra("lean", true), intent.getIntExtra("roads", 5),
			intent.getIntExtra("budget", 180).toLong() shl 20, intent.getFloatExtra("far", 0.7f).toDouble(),
			intent.getBooleanExtra("trim", true), intent.getFloatExtra("thin", 2f).toDouble(), intent.getFloatExtra("small", 4f).toDouble(), intent.getIntExtra("most", 400_000),
			intent.getBooleanExtra("ease", true), intent.getIntExtra("fps", 60),
		)
		val start = intent.getStringExtra("view")?.let(::parse) ?: if (still) STILLS[0].second else if (bench) ROUTE[0] else View(138.5, 36.0, 3.2)
		globe = GlobeView(this, sources, start, tune)
		words = label(Gravity.TOP or Gravity.START)
		val credit = label(Gravity.BOTTOM or Gravity.END).apply { text = "© OpenStreetMap contributors / EqualTiles" }
		val box = FrameLayout(this)
		box.addView(globe)
		box.addView(words)
		box.addView(credit)
		// 切り欠きと、上下の帯を避ける
		box.setOnApplyWindowInsetsListener { _, i ->
			for (v in listOf(words, credit)) v.translationY = (if (v === words) i.systemWindowInsetTop else -i.systemWindowInsetBottom).toFloat()
			i
		}
		setContentView(box)
		globe.onError = { e -> runOnUiThread { words.text = "止まりました：${e.message}" } }
		if (bench || still) Log.i("ortho-bench", "tune $tune")
		if (still) still() else if (bench) bench() else watch()
	}
	override fun onDestroy() {
		globe.close()
		super.onDestroy()
	}
	private fun label(where: Int) = TextView(this).apply {
		setTextColor(Color.WHITE)
		setBackgroundColor(0x66000000)
		setPadding(12, 6, 12, 6)
		textSize = 11f
		layoutParams = FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, where)
	}
	private fun parse(s: String): View? {
		val n = s.split('/').map { it.toDoubleOrNull() ?: return null }
		return if (n.size < 3) null else View(n[2], n[1], n[0], n.getOrElse(3) { 0.0 }, n.getOrElse(4) { 0.0 })
	}
	/** アプリに入っている束を、読める所へ 1 度だけ写す */
	private fun unpack(name: String): File {
		val to = File(filesDir, name)
		val mark = File(to, ".done-${packageManager.getPackageInfo(packageName, 0).lastUpdateTime}")
		if (!mark.exists()) {
			to.deleteRecursively()
			to.mkdirs()
			for (f in assets.list(name).orEmpty()) assets.open("$name/$f").use { i -> File(to, f).outputStream().use { i.copyTo(it) } }
			mark.createNewFile()
		}
		return to
	}
	/** 使っているメモリー（MB）：合計・GPU・Rust */
	private fun memory(): String {
		val m = Debug.MemoryInfo().also { Debug.getMemoryInfo(it) }
		val mb = { k: String -> (m.getMemoryStat(k) ?: "0").toLong() / 1024 }
		return "pss=${m.totalPss / 1024}MB graphics=${mb("summary.graphics")} native=${mb("summary.native-heap")}"
	}

	/** ふだん：続けて描いたコマの間隔を、1 秒ごとに見せる */
	private fun watch() {
		var shown = 0L
		globe.onFrame = { now, drew ->
			if (drew && last != 0L) times.add((now - last) / 1e6)
			last = if (drew) now else 0L
			if (now - shown > 1_000_000_000L) {
				shown = now
				val fps = if (times.isEmpty()) "静止" else "%.0f fps".format(1000 / times.average())
				times.clear()
				globe.stats { s -> runOnUiThread { words.text = "$fps\n${s.replace(" ", "  ")}" } }
			}
		}
	}

	// 測っている間の値（描く糸だけが触る）
	private val cpu = ArrayList<Double>()
	private val gpu = ArrayList<Double>()
	private val light = ArrayList<Double>()
	private fun report(name: String) {
		if (times.isEmpty()) return
		val t = times.sorted()
		val at = { l: List<Double>, q: Double -> if (l.isEmpty()) 0.0 else l[((l.size - 1) * q).toInt()] }
		val line = "leg=%s frames=%d mean=%.2f p50=%.2f p95=%.2f p99=%.2f max=%.2f cpu50=%.2f cpu95=%.2f gpu50=%.2f gpu95=%.2f light=%.0f%% %s".format(
			name, t.size, t.average(), at(t, .5), at(t, .95), at(t, .99), t.last(), at(cpu.sorted(), .5), at(cpu.sorted(), .95), at(gpu.sorted(), .5), at(gpu.sorted(), .95), light.average() * 100, memory(),
		)
		Log.i("ortho-bench", line)
		runOnUiThread { words.append("$line\n") }
		times.clear(); cpu.clear(); gpu.clear(); light.clear()
	}
	private fun note() = globe.stats { s ->
		fun of(k: String) = s.substringAfter(" $k=", "0").substringBefore(' ').toDouble()
		cpu.add(of("cpu")); gpu.add(of("gpu")); light.add(of("light"))
	}
	/** 決まった眺めで、全部届いてから同じ絵を描き続けて測る */
	private fun still() {
		var n = 0
		var from = 0L
		var begun = 0L
		globe.onFrame = { now, drew ->
			if (begun == 0L) begun = now
			// 答えは後から届く＝前の眺めで頼んだ答えで始めないよう、頼んだ時の眺めと時刻で見る
			val (view, since) = n to begun
			if (from == 0L && now - since > 1_000_000_000L) globe.stats { s ->
				val full = s.contains(" missing=0 loading=0 ") && s.contains(" wait=0 ")
				if (view == n && from == 0L && (full || now - since > 20_000_000_000L)) {
					from = now
					Log.i("ortho-bench", "start=${STILLS[n].first} full=$full waited=${(now - since) / 1_000_000}ms")
				}
			}
			if (from != 0L && now - from > 500_000_000L) {
				if (last != 0L) times.add((now - last) / 1e6)
				last = now
				if (drew) note()
			}
			if (from != 0L && now - from > 3_500_000_000L) {
				report(STILLS[n].first)
				globe.stats { s -> Log.i("ortho-bench", s) }
				n++
				from = 0L; begun = 0L; last = 0L
			}
			if (n == STILLS.size) {
				globe.onFrame = null
				Log.i("ortho-bench", "done")
			} else globe.look(STILLS[n].second)
		}
	}

	/** 決まった道を同じ速さで動かし、コマの間隔・CPU と GPU の時間・メモリーを記録する（adb logcat -s ortho-bench） */
	private fun bench() {
		var from = 0L
		var leg = -1
		globe.onFrame = frame@{ now, drew ->
			if (from == 0L) from = now
			val t = (now - from) / 1e9
			val n = (t / LEG).toInt()
			if (n != leg) {
				if (leg >= 0) report(NAMES.getOrElse(leg) { "-" })
				leg = n
				last = 0L
				if (n >= ROUTE.size - 1) {
					globe.onFrame = null
					Log.i("ortho-bench", "done")
					return@frame
				}
			}
			if (last != 0L) times.add((now - last) / 1e6)
			last = now
			if (drew) note()
			val (a, b) = ROUTE[n] to ROUTE[n + 1]
			val k = ((t - n * LEG) / LEG).let { it * it * (3 - 2 * it) }
			fun mix(x: Double, y: Double) = x + (y - x) * k
			globe.look(View(mix(a.lon, b.lon), mix(a.lat, b.lat), mix(a.zoom, b.zoom), mix(a.pitch, b.pitch), mix(a.bearing, b.bearing)))
		}
	}
	private companion object {
		/** 1 区間の秒 */
		const val LEG = 8.0
		val ROUTE = listOf(
			View(138.5, 30.0, 2.6), View(178.5, 20.0, 2.8), View(138.73, 35.2, 9.0, 55.0), View(138.73, 35.36, 11.5, 65.0, 120.0),
			View(139.70, 35.60, 13.0, 50.0, 30.0), View(139.767, 35.681, 15.5, 60.0, 60.0), View(139.80, 35.72, 15.5, 60.0, 120.0),
		)
		val STILLS = listOf("globe" to View(138.5, 30.0, 2.6), "fuji" to View(138.73, 35.36, 11.5, 65.0, 120.0), "tokyo" to View(139.767, 35.681, 15.5, 60.0, 60.0))
		val NAMES = listOf("globe-spin", "dive-to-fuji", "orbit-fuji", "fuji-to-tokyo", "into-tokyo", "along-tokyo")
	}
}
