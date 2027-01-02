package org.orthoearth.globe

import android.content.Context
import android.graphics.PointF
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.os.Process
import android.util.Log
import android.view.Choreographer
import android.view.MotionEvent
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.ViewConfiguration
import java.io.File
import java.util.Locale
import java.util.concurrent.CountDownLatch
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.hypot

/** 視点。zoom は Web 版と同じ目盛り */
data class View(val lon: Double, val lat: Double, val zoom: Double, val pitch: Double = 0.0, val bearing: Double = 0.0)

/** 経度・緯度（度）と高さ（m） */
data class Spot(val lon: Double, val lat: Double, val height: Double)
/** 押した建物。height＝地面から屋根の上まで（m。束に無ければ null）・props＝束が持つ属性 */
data class Building(val height: Double?, val props: Map<String, String>)
/** 押した答え。spot＝そこの地面（空を押したら null）・feature＝重ねたデータの地物（点・線・面の順に選ぶ） */
data class Tap(val spot: Spot?, val building: Building?, val feature: Feature? = null)
/** 地図の追いかけ方：追いかけない・現在地を真ん中に・さらに向いている方を上に */
enum class Follow { Off, Place, Heading }
/** 束の在りか（フォルダか URL）。buildings＝先に書いた束から順に探す。places＝寄った時の地名（引いた時の地名は world が持つ）・words＝言語ごとの地名の表を並べた所・satellite＝引いた時に見せる衛星の絵・keep＝一度見た所を端末に控える上限（MB。0＝控えない）・alone＝通信をせず、控えた物だけで描く */
data class Sources(val map: String, val patch: String? = null, val dem: String? = null, val world: String? = null, val coast: String? = null, val buildings: List<String> = emptyList(), val places: String? = null, val words: String? = null, val satellite: String? = null, val keep: Int = 300, val alone: Boolean = false)

/** 絵の質と速さの加減。roads＝道の描き方（0 無し・1 Web 版と同じ・2 頂点の番号で引く・測る時だけ 3 塗らない・4 一色で塗る・5 地面の絵に描き込む）。budget＝GPU に置いてよいタイルの大きさ（バイト）。far＝遠くを粗くする強さ（0＝しない・0.7＝Web 版の低スペックモード）。trim＝道の帯の余白を詰める・thin＝遠くの道を細くし、細い種類から消す強さ。small＝画面でこの高さ（dp）に満たない建物は描かない・0＝建物を出さない。most＝一度に描く建物の三角形のおよその上限。ease＝重い時、動いている間だけ縁のなめらかさを切る・fps＝1 秒のコマの数の上限（画面に頼む。0＝頼まない）。lang＝地名を見せる言語（"ja" など・"local"＝土地の名前・空＝地名を出さない）・signs＝道路番号の標識を出す（Web 版と同じく、初めは出さない） */
data class Tune(val samples: Int = 4, val aniso: Int = 8, val lean: Boolean = true, val roads: Int = 5, val budget: Long = 180L shl 20, val far: Double = 0.7, val trim: Boolean = true, val thin: Double = 2.0, val small: Double = 4.0, val most: Int = 400_000, val ease: Boolean = true, val fps: Int = 60, val lang: String = Locale.getDefault().language, val signs: Boolean = false)

/**
 * 地球儀の画面。描くのは専用の糸＝アプリの画面の糸を待たせない。
 * 1 本指＝動かす・2 本指＝拡大と回転・2 本指を揃えて上下＝傾ける。
 */
class GlobeView(context: Context, private val sources: Sources, private val start: View, private val tune: Tune = Tune()) :
	SurfaceView(context), SurfaceHolder.Callback, Choreographer.FrameCallback {
	private val thread = HandlerThread("globe", Process.THREAD_PRIORITY_DISPLAY).apply { start() }
	private val hand = Handler(thread.looper)
	private val dpr = resources.displayMetrics.density.toDouble()

	// ここから描く糸だけが触る
	private var core = 0L
	private var showing = false
	private var closed = false
	/** コマごとに呼ぶ（描く糸から）：時刻（ns）と、描いたか */
	var onFrame: ((Long, Boolean) -> Unit)? = null
	/** 開けなかった・止まった（描く糸から） */
	var onError: ((Throwable) -> Unit)? = null

	private val power = context.getSystemService(PowerManager::class.java)
	/** 端末の熱の段階（2＝少し熱い）。上がる前から描く手間を減らし、遅くなるのを防ぐ */
	private val heat = PowerManager.OnThermalStatusChangedListener { s -> run { if (core != 0L) Native.hot(core, s >= PowerManager.THERMAL_STATUS_MODERATE) } }
	init {
		holder.addCallback(this)
	}

	/** 控えは、端末が空きを作る時に消してよい所へ。選んで保存した範囲は、勝手に消えない所へ（取り直せる＝端末の控えの写しには入れない） */
	private fun kept() = if (sources.keep > 0) listOf("keep" to File(context.cacheDir, "ortho-globe").path, "keep-mb" to sources.keep.toString(), "saved" to File(context.noBackupFilesDir, "ortho-saved").path) + (if (sources.alone) listOf("alone" to "1") else emptyList()) else emptyList()
	private fun run(what: () -> Unit) {
		hand.post { safely(what) }
	}
	private fun safely(what: () -> Unit) {
		if (closed) return
		try {
			what()
		} catch (e: RuntimeException) {
			Log.e("ortho", "the globe stopped", e)
			showing = false
			onError?.invoke(e)
		}
	}
	/** すぐに移る */
	fun look(v: View) = soon { Native.look(core, v.lon, v.lat, v.zoom, v.pitch, v.bearing) }
	/** 飛んで行く。着くか、途中で止められると done（描く糸から） */
	fun fly(v: View, done: (() -> Unit)? = null) = soon {
		landed?.invoke()
		landed = done
		Native.fly(core, v.lon, v.lat, v.zoom, v.pitch, v.bearing)
	}
	private var landed: (() -> Unit)? = null
	/** 眺めが変わった（描く糸から・多い時は毎コマ） */
	var onMove: ((View) -> Unit)? = null
	/** 地図を押した（描く糸から）。建物が在れば、地図の上で色が付く。untap で消える */
	var onTap: ((Tap) -> Unit)? = null
	/** 引いた地図に衛星の絵を使うか（Sources.satellite が在る時。初めは使う） */
	fun satellite(on: Boolean) = soon { Native.satellite(core, on) }
	/** 太陽光と影、夜の地図。at＝その時刻（1970 年からのミリ秒。null＝今）。初めは切＝いつも昼の一様な明るさ（電池に軽い） */
	@JvmOverloads
	fun sunlight(on: Boolean, at: Long? = null) = soon { Native.sunlight(core, on, at?.let { it / 1000.0 } ?: Double.NaN) }
	fun untap() = soon { Native.untap(core) }
	private val five = DoubleArray(5)
	private fun sight(): View {
		Native.ask(core, 0, 0.0, 0.0, 0.0, five)
		return View(five[0], five[1], five[2], five[3], five[4])
	}
	/** 今の眺めを、描く糸から渡す */
	fun view(to: (View) -> Unit) = soon { to(sight()) }
	/** 地点 → この画面部品の中の画素。height が無ければ地面の上。見えない所は null。答えは描く糸から */
	fun project(lon: Double, lat: Double, height: Double = Double.NaN, to: (PointF?) -> Unit) = soon {
		to(if (Native.ask(core, 1, lon, lat, height, five)) PointF(five[0].toFloat(), five[1].toFloat()) else null)
	}
	/** 画素 → そこの地面。空なら null。答えは描く糸から */
	fun unproject(x: Float, y: Float, to: (Spot?) -> Unit) = soon {
		to(if (Native.ask(core, 2, x.toDouble(), y.toDouble(), 0.0, five)) Spot(five[0], five[1], five[2]) else null)
	}
	/** 出典の一覧を、描く糸から渡す。地図のそばに必ず見せる（Credit を置けばよい） */
	fun credits(to: (List<String>) -> Unit) = soon { to(Native.credits(core).lines().filter(String::isNotEmpty)) }
	private fun news() {
		val n = Native.news(core)
		if (n and 1 != 0) onMove?.invoke(sight())
		if (n and 2 != 0) onTap?.let { f ->
			val o = JSONObject(Native.tapped(core))
			val b = o.optJSONObject("building")?.let { b ->
				val p = b.getJSONObject("props")
				Building(if (b.isNull("height")) null else b.getDouble("height"), p.keys().asSequence().associateWith(p::getString))
			}
			val laid = o.optJSONObject("feature")?.let { Feature(it.getString("layer"), it.getInt("index"), it.optJSONObject("props") ?: JSONObject()) }
			f(Tap(if (o.has("lon")) Spot(o.getDouble("lon"), o.getDouble("lat"), o.getDouble("height")) else null, b, laid))
		}
		if (n and 8 != 0) {
			relaid?.invoke()
			onLayers?.invoke()
		}
		if (n and 4 != 0) {
			val f = landed
			landed = null
			f?.invoke()
		}
	}
	// ───────── 現在地と跡（HereFeed が使う。自分で位置を渡してもよい） ─────────
	/** 追いかけ方が変わった（描く糸から）。指で地図を引っ張ると Off になる */
	var onFollow: ((Follow) -> Unit)? = null
	private var following = Follow.Off
	/** 現在地。accuracy＝誤差の半径（m）・time＝1970 年からの秒 */
	fun here(lon: Double, lat: Double, accuracy: Double, time: Double) = run { if (core != 0L) Native.here(core, lon, lat, accuracy, time) }
	/** 現在地が分からなくなった・見せるのをやめた */
	fun lost() = run {
		if (core != 0L) {
			Native.here(core, 0.0, 0.0, -1.0, 0.0)
			Native.head(core, Double.NaN)
		}
	}
	/** 向き（度・北が 0・時計回り） */
	fun head(to: Double) = run { if (core != 0L) Native.head(core, to) }
	fun follow(how: Follow) = soon {
		Native.follow(core, how.ordinal)
		tell()
	}
	/** 歩いた跡を file へ記録する（在れば続きから）。file は端末の中だけ＝どこへも送らない */
	fun track(file: File) = soon { Native.trackFile(core, file.path) }
	fun record(on: Boolean) = soon { Native.track(core, if (on) 1 else 0) }
	/** 跡を、ファイルごと消す */
	fun clearTrack() = soon { Native.track(core, 2) }
	/** 跡を GPX（他の地図アプリで読める形）で、描く糸から渡す */
	fun gpx(to: (String) -> Unit) = soon { to(Native.gpx(core)) }
	/** 芯が開く前に頼まれた事は、開いてからする */
	private val waiting = ArrayList<() -> Unit>()
	private fun soon(what: () -> Unit) = run { if (core != 0L) what() else waiting.add(what) }
	private fun tell() {
		val now = Follow.entries[Native.following(core)]
		if (now == following) return
		following = now
		onFollow?.invoke(now)
	}
	/** 今見ている範囲を端末に入れる・一覧・削除 */
	val saves = Saves { what -> soon { what(core) } }
	/** 利用者のデータ（GeoJSON・GeoPBF）を重ねる */
	val layers = Layers { what -> soon { what(core) } }
	/** 重ねた物が変わった（描く糸から）：読み終えた・読めなかった・外した */
	var onLayers: (() -> Unit)? = null
	/** 出典の札が、重ねた物の出典も見せる */
	internal var relaid: (() -> Unit)? = null
	/** 測った値を、描く糸から渡す */
	fun stats(to: (String) -> Unit) = run { if (core != 0L) to(Native.stats(core)) }
	/** 値に GPU のメモリを足した物。数えるのに手間が掛かる＝毎コマは呼ばない */
	fun detail(to: (String) -> Unit) = run { if (core != 0L) to(Native.stats(core) + Native.memory(core)) }
	/** 片付ける。この後は使えない */
	fun close() {
		hand.post {
			closed = true
			showing = false
			if (core != 0L) {
				power.removeThermalStatusListener(heat)
				Native.destroy(core)
			}
			core = 0L
			thread.quitSafely()
		}
	}

	override fun surfaceCreated(holder: SurfaceHolder) {}
	override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = run {
		if (!holder.surface.isValid) return@run
		if (core == 0L) {
			val s = (listOf("map" to sources.map, "patch" to sources.patch, "dem" to sources.dem, "world" to sources.world, "coast" to sources.coast, "places" to sources.places, "words" to sources.words, "satellite" to sources.satellite) + sources.buildings.map { "buildings" to it } + kept())
				.filter { it.second != null }.joinToString("\n") { "${it.first}=${it.second}" }
			core = Native.create(holder.surface, s, start.lon, start.lat, start.zoom, start.pitch, start.bearing, dpr, tune.samples, tune.aniso, tune.lean, tune.roads, tune.budget, tune.far, tune.trim, tune.thin, tune.small, tune.most, tune.ease, tune.lang, tune.signs)
			Native.hot(core, power.currentThermalStatus >= PowerManager.THERMAL_STATUS_MODERATE)
			waiting.forEach { it() }
			waiting.clear()
			power.addThermalStatusListener({ it.run() }, heat)
		} else Native.surface(core, holder.surface)
		// 画面の書き換えを遅くしてもらう＝軽い眺めで GPU を休ませ、熱を溜めない（端末の設定は変わらない）
		if (Build.VERSION.SDK_INT >= 30) holder.surface.setFrameRate(tune.fps.toFloat(), Surface.FRAME_RATE_COMPATIBILITY_DEFAULT)
		if (!showing) {
			showing = true
			Choreographer.getInstance().postFrameCallback(this)
		}
	}
	/** 戻ると面が消える＝描く糸が手を離すまで待つ */
	override fun surfaceDestroyed(holder: SurfaceHolder) {
		val done = CountDownLatch(1)
		val posted = hand.post {
			safely {
				showing = false
				if (core != 0L) Native.surface(core, null)
			}
			done.countDown()
		}
		if (posted) done.await()
	}
	override fun doFrame(now: Long) = safely {
		if (!showing) return@safely
		Choreographer.getInstance().postFrameCallback(this)
		val drew = Native.frame(core)
		news()
		onFrame?.invoke(now, drew)
	}

	// ───────── 指（画面の糸） ─────────
	private var fingers = 0
	private var x = 0.0
	private var y = 0.0
	private var gap = 0.0
	private var angle = 0.0
	private var tilting: Boolean? = null
	private var travel = 0.0

	private fun measure(e: MotionEvent, skip: Int = -1): DoubleArray {
		val at = (0 until e.pointerCount).filter { it != skip }.take(2)
		val (a, b) = at.first() to at.last()
		val dx = (e.getX(b) - e.getX(a)).toDouble()
		val dy = (e.getY(b) - e.getY(a)).toDouble()
		return doubleArrayOf((e.getX(a) + e.getX(b)) / 2.0, (e.getY(a) + e.getY(b)) / 2.0, hypot(dx, dy), Math.toDegrees(atan2(dy, dx)))
	}
	private fun begin(e: MotionEvent, skip: Int = -1) {
		val m = measure(e, skip)
		x = m[0]; y = m[1]; gap = m[2]; angle = m[3]
		fingers = minOf(2, e.pointerCount - if (skip >= 0) 1 else 0)
		tilting = null
		travel = 0.0
	}
	override fun onTouchEvent(e: MotionEvent): Boolean {
		when (e.actionMasked) {
			MotionEvent.ACTION_DOWN -> {
				begin(e)
				from = PointF(e.x, e.y)
				hold(true)
			}
			MotionEvent.ACTION_POINTER_DOWN -> {
				from = null
				begin(e)
			}
			MotionEvent.ACTION_POINTER_UP -> begin(e, e.actionIndex)
			MotionEvent.ACTION_MOVE -> {
				// 押しただけの指の揺れで、地図を動かさない
				val f = from
				if (f == null || hypot(e.x - f.x, e.y - f.y) > slop) {
					from = null
					move(e)
				}
			}
			MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
				hold(false)
				val f = from
				if (e.actionMasked == MotionEvent.ACTION_UP && f != null && e.eventTime - e.downTime < ViewConfiguration.getLongPressTimeout()) {
					run { if (core != 0L) Native.tap(core, f.x.toDouble(), f.y.toDouble()) }
					performClick()
				}
			}
		}
		return true
	}
	/** 押した指の初めの所。動かしたら null */
	private var from: PointF? = null
	private val slop = ViewConfiguration.get(context).scaledTouchSlop
	override fun performClick(): Boolean = super.performClick()
	private fun hold(on: Boolean) = run { if (core != 0L) Native.held(core, on) }
	private fun move(e: MotionEvent) {
		val m = measure(e)
		val (x0, y0) = x to y
		val (x1, y1) = m[0] to m[1]
		val two = fingers == 2 && gap > 0 && m[2] > 0
		if (two && tilting == null) {
			// 2 本指の動き始め：間も角も変わらずに上下へ揃って動けば、傾ける
			travel = abs(y1 - y0)
			val spread = abs(m[2] - gap)
			if (travel < 8 * dpr && spread < 8 * dpr) return
			tilting = travel > spread * 2 && abs(y1 - y0) > abs(x1 - x0) * 2
		}
		val tilt = if (two && tilting == true) (y0 - y1) / dpr * 0.25 else 0.0
		val scale = if (two && tilting == false) m[2] / gap else 1.0
		var turn = if (two && tilting == false) m[3] - angle else 0.0
		if (turn > 180) turn -= 360.0 else if (turn < -180) turn += 360.0
		x = x1; y = y1; gap = m[2]; angle = m[3]
		run {
			if (core == 0L) return@run
			Native.gesture(core, x0, y0, x1, y1, scale, turn, tilt)
			tell()
		}
	}
	companion object {
		/** 部品に入っている、引いた時の国境・川・湖・地名の束（2.4 MB）の在りか。Sources.world に渡す。初めて呼んだ時に、アプリのフォルダへ書き出す */
		@JvmStatic
		fun world(context: Context): String {
			val to = File(context.noBackupFilesDir, "ortho-world")
			val mark = File(to, ".done-${context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime}")
			synchronized(this) {
				if (!mark.exists()) {
					to.deleteRecursively()
					to.mkdirs()
					for (f in context.assets.list("ortho-world").orEmpty()) context.assets.open("ortho-world/$f").use { i -> File(to, f).outputStream().use { i.copyTo(it) } }
					mark.createNewFile()
				}
			}
			return to.path
		}
	}
}
