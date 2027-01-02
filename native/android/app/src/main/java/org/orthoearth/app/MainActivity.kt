package org.orthoearth.app

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Debug
import android.provider.OpenableColumns
import android.text.format.Formatter
import android.util.Log
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.io.File
import java.text.DateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import org.orthoearth.globe.Area
import org.orthoearth.globe.Credit
import org.orthoearth.globe.Follow
import org.orthoearth.globe.GlobeView
import org.orthoearth.globe.HereFeed
import org.orthoearth.globe.LayerStyle
import org.orthoearth.globe.Saving
import org.orthoearth.globe.Sources
import org.orthoearth.globe.Tune
import org.orthoearth.globe.View

/**
 * 試作の画面：地球儀・測った値・出典。
 * adb から：--es view 14/35.68/139.77/50/20（zoom/緯度/経度/傾き/方位）・--ez bench true（決まった道を動かして測る）
 * --ez web true＝Web 版の ?bench=1 と同じ場面・同じ動きで測る（影と夜の場面は無い）。
 * --es lang ja＝地名の言語（local＝土地の名前・none＝出さない）。
 * --ei keep 0＝見た所を端末に控えない（300＝上限の MB）・--ez alone true＝通信をせず、控えた物だけで描く。
 * --ez walk true＝歩いたふりをして、跡と追いかけを見る（位置の許可は要らない）。
 * --es lay demo＝見本の図形を重ねる・--es lay <アプリが読めるファイル>＝それを重ねる（GeoJSON・GeoPBF）。
 * --es sun now＝太陽光と影（1970 年からの秒なら、その時刻）。
 * --ez sat false＝引いた時も衛星の絵を使わない。
 * --ez signs false＝道路番号の標識を出さない。
 * --ez still true＝決まった眺めで止まって測る。--ei samples 1・--ei aniso 2・--ez lean false・--ei roads 1・--ei budget 200（MB）・--ef far 0・--ez trim false・--ef thin 0・--ef small 0・--ei most 500000・--ez ease false・--ei fps 0で加減を変える
 */
class MainActivity : Activity() {
	private lateinit var globe: GlobeView
	private lateinit var words: TextView
	private val times = ArrayList<Double>()
	private var last = 0L
	/** 記録を書いた直後の、数えないコマの数（書く手間で遅れる） */
	private var skip = 0

	override fun onCreate(saved: Bundle?) {
		super.onCreate(saved)
		window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
		val world = unpack("world")
		val r2 = "https://r2.equaltiles.org/GIS/hpx/"
		val sources = Sources(r2 + "jtrial-parts/base", r2 + "jtrial/world/roads-patch", r2 + "jtrial-parts/dem", world.path, r2 + "jtrial/world/coast",
			listOf(r2 + "jtrial/world/buildings-far", r2 + "jtrial-parts/buildings-patch", r2 + "jtrial-parts/buildings"),
			r2 + "jtrial/world/places", r2 + "jtrial/world/places/words", if (intent.getBooleanExtra("sat", true)) r2 + "jtrial/world/sentinel2" else null, intent.getIntExtra("keep", 300), intent.getBooleanExtra("alone", false))
		val bench = intent.getBooleanExtra("bench", false)
		val still = intent.getBooleanExtra("still", false)
		val web = intent.getBooleanExtra("web", false)
		val tune = Tune(
			intent.getIntExtra("samples", 4), intent.getIntExtra("aniso", 8), intent.getBooleanExtra("lean", true), intent.getIntExtra("roads", 5),
			intent.getIntExtra("budget", 180).toLong() shl 20, intent.getFloatExtra("far", 0.7f).toDouble(),
			intent.getBooleanExtra("trim", true), intent.getFloatExtra("thin", 2f).toDouble(), intent.getFloatExtra("small", 4f).toDouble(), intent.getIntExtra("most", 400_000),
			intent.getBooleanExtra("ease", true), intent.getIntExtra("fps", 60),
			intent.getStringExtra("lang")?.let { if (it == "none") "" else it } ?: Locale.getDefault().language,
			intent.getBooleanExtra("signs", true),
		)
		val start = intent.getStringExtra("view")?.let(::parse) ?: if (web) SCENES[0].at else if (still) STILLS[0].second else if (bench) ROUTE[0] else View(138.5, 36.0, 3.2)
		globe = GlobeView(this, sources, start, tune)
		words = label(Gravity.TOP or Gravity.START)
		val credit = Credit(this, globe).apply { layoutParams = FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.BOTTOM or Gravity.END) }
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
		if (bench || still || web) Log.i("ortho-bench", "tune $tune")
		if (web) web() else if (still) still() else if (bench) bench() else {
			watch()
			walk(box)
			if (intent.getBooleanExtra("walk", false)) pretend(start)
			intent.getStringExtra("sun")?.let { globe.sunlight(true, it.toLongOrNull()?.times(1000)) }
			intent.getStringExtra("lay")?.let { if (it == "demo") globe.layers.put("見本", demo(start).toByteArray(), DEMO) else globe.layers.put(File(it).name, File(it)) }
		}
	}
	private var feed: HereFeed? = null
	private lateinit var spot: Button
	private lateinit var pen: Button
	private lateinit var box: Button
	private var way = Follow.Off
	private var recording = false
	/** 許可の答えを待っている事 */
	private var asked: (() -> Unit)? = null
	/** 現在地（押すたびに：真ん中に → 向いている方を上に → やめる）と、跡の記録。長押しで跡を消す・GPX で渡す */
	private fun walk(box: FrameLayout) {
		val feed = HereFeed(this, globe).also { this.feed = it }
		// 歩いたふりの跡は残さない
		if (!intent.getBooleanExtra("walk", false)) globe.track(File(filesDir, "track.txt"))
		globe.onTap = { t ->
			val f = t.feature
			if (f != null) {
				val rows = f.props.keys().asSequence().take(30).map { "$it: ${f.props.opt(it)}" }
				tell("${f.layer} の ${f.index + 1} 番\n" + rows.joinToString("\n")) { globe.untap() }
			} else t.building?.let { b ->
				val rows = listOfNotNull(b.height?.let { "高さ %.0f m".format(it) }) + b.props.toSortedMap().map { (k, v) -> "${TITLES[k] ?: k}: $v" }
				tell(rows.joinToString("\n").ifEmpty { "建物" }) { globe.untap() }
			}
		}
		globe.onLayers = {
			globe.layers.list { l ->
				Log.i("ortho", "layers $l")
				l.lastOrNull { it.error != null }?.let { bad ->
					globe.layers.remove(bad.name)
					tell("${bad.name} を読めませんでした\n${bad.error}")
				}
				// 開いたばかりの物へ移る
				opened?.let { n -> if (l.any { it.name == n && it.ready }) { opened = null; globe.layers.show(n) } }
			}
		}
		globe.onFollow = { now -> runOnUiThread { way = now; show() } }
		spot = Button(this).apply { setOnClickListener { begin { globe.follow(if (way == Follow.Off) Follow.Place else if (way == Follow.Place) Follow.Heading else Follow.Off) } } }
		pen = Button(this).apply {
			setOnClickListener {
				begin {
					recording = !recording
					globe.record(recording)
					show()
				}
			}
			setOnLongClickListener {
				AlertDialog.Builder(this@MainActivity).setItems(arrayOf("GPX で渡す", "跡を消す")) { _, n -> if (n == 0) share() else globe.clearTrack() }.show()
				true
			}
		}
		val row = LinearLayout(this)
		row.addView(spot)
		row.addView(pen)
		this.box = Button(this).apply { text = "保存"; setOnClickListener { areas() } }
		row.addView(this.box)
		row.addView(Button(this).apply { text = "データ"; setOnClickListener { layers() } })
		row.addView(Button(this).apply { text = "太陽"; setOnClickListener { suns() } })
		row.layoutParams = FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.BOTTOM or Gravity.START)
		row.setOnApplyWindowInsetsListener { v, i -> v.translationY = -i.systemWindowInsetBottom.toFloat() - 48; i }
		box.addView(row)
		feed.fine = false
		show()
	}
	/** 位置の許可なしで確かめる：start から北東へ、1 秒に 1.4 m ずつ歩いたふりをする */
	private fun pretend(start: View) {
		var n = 0
		recording = true
		show()
		globe.record(true)
		globe.follow(Follow.Heading)
		val step = object : Runnable {
			override fun run() {
				if (isDestroyed) return
				n++
				globe.here(start.lon + n * 1.1e-5, start.lat + n * 9e-6, 8.0, System.currentTimeMillis() / 1000.0)
				globe.head(45 + 20 * Math.sin(n / 5.0))
				words.postDelayed(this, 1000)
			}
		}
		words.post(step)
	}
	private fun show() {
		spot.text = when (way) { Follow.Off -> "現在地"; Follow.Place -> "追いかけ中"; Follow.Heading -> "向きを上に" }
		pen.text = if (recording) "記録中" else "記録"
		feed?.fine = way != Follow.Off || recording
	}
	/** 位置を測り始めてから what をする。許可が無ければ、先に頼む */
	private fun begin(what: () -> Unit) {
		if (feed?.start() == true) return what()
		asked = what
		requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), 1)
	}
	override fun onRequestPermissionsResult(code: Int, names: Array<out String>, got: IntArray) {
		super.onRequestPermissionsResult(code, names, got)
		if (feed?.start() == true) asked?.invoke()
		asked = null
	}
	/** 止めていた間だけ、戻った時に測り直す */
	private var paused = false
	override fun onStart() {
		super.onStart()
		if (paused) feed?.start()
		paused = false
	}
	override fun onStop() {
		paused = feed?.stop() == true
		super.onStop()
	}
	/** 今開いているファイルの名前（描く糸が読み、消す） */
	@Volatile private var opened: String? = null
	/** 太陽光と影：切・今・今日の決まった時刻 */
	private fun suns() {
		AlertDialog.Builder(this).setTitle("太陽光と影").setItems(arrayOf("切る", "今", "10 時", "16 時", "20 時")) { _, n ->
			val day = Calendar.getInstance()
			if (n > 1) day.apply { set(Calendar.HOUR_OF_DAY, intArrayOf(10, 16, 20)[n - 2]); set(Calendar.MINUTE, 0) }
			globe.sunlight(n > 0, if (n > 1) day.timeInMillis else null)
		}.show()
	}
	/** 重ねた物の一覧。ファイルを開く・移る・外す */
	private fun layers() = globe.layers.list { list ->
		runOnUiThread {
			AlertDialog.Builder(this).setTitle("重ねるデータ").setItems((listOf("ファイルを開く（GeoJSON・GeoPBF）") + list.map { "${it.name}（${it.count} 件）" }).toTypedArray()) { _, n ->
				if (n == 0) startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), 2) else {
					val name = list[n - 1].name
					AlertDialog.Builder(this).setTitle(name).setItems(arrayOf("全体を見る", "外す")) { _, k -> if (k == 0) globe.layers.show(name) else globe.layers.remove(name) }.show()
				}
			}.show()
		}
	}
	@Deprecated("Deprecated in Java")
	override fun onActivityResult(code: Int, result: Int, data: Intent?) {
		super.onActivityResult(code, result, data)
		val from = data?.data
		if (code != 2 || from == null) return
		// 大きいファイルでも画面を止めないよう、別の糸で読む
		Thread {
			try {
				val name = contentResolver.query(from, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null } ?: "データ"
				val bytes = contentResolver.openInputStream(from)!!.use { it.readBytes() }
				opened = name
				globe.layers.put(name, bytes)
			} catch (e: Exception) {
				tell("開けませんでした\n${e.message}")
			}
		}.start()
	}
	/** 見本：at のまわりの、区域・道順・点 */
	private fun demo(at: View): String {
		val wide = 1 / Math.cos(Math.toRadians(at.lat))
		fun p(x: Double, y: Double) = "[${at.lon + x * wide},${at.lat + y}]"
		fun one(kind: String, type: String, at: String) = "{\"type\":\"Feature\",\"properties\":{\"kind\":\"$kind\"},\"geometry\":{\"type\":\"$type\",\"coordinates\":$at}}"
		val area = (0..24).joinToString(",") { p(.003 * Math.cos(it * Math.PI / 12), .003 * Math.sin(it * Math.PI / 12) + .002) }
		val way = (0..60).joinToString(",") { p((it - 30) * .0003, .002 * Math.sin(it * .2)) }
		val spots = (0 until 12).map { one("点", "Point", p(.005 * Math.cos(it * .9) * (1 + it % 3), .004 * Math.sin(it * .9))) }
		return "{\"type\":\"FeatureCollection\",\"features\":[${(listOf(one("区域", "Polygon", "[[$area]]"), one("道順", "LineString", "[$way]")) + spots).joinToString(",")}]}"
	}
	/** 保存した範囲の一覧。今の画面の保存・移る・保存し直す・消す */
	private fun areas() = globe.saves.list { list ->
		runOnUiThread {
			val names = listOf("今の画面を保存") + list.map { "${it.name}（${if (it.done) size(it.bytes) else "途中"}）" }
			AlertDialog.Builder(this).setTitle("保存した範囲").setItems(names.toTypedArray()) { _, n ->
				if (n == 0) save(DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date())) else area(list[n - 1])
			}.show()
		}
	}
	private fun area(a: Area) {
		AlertDialog.Builder(this).setTitle(a.name).setItems(arrayOf("ここへ移る", if (a.done) "新しくする" else "続きを取る", "消す")) { _, n ->
			when (n) { 0 -> globe.fly(a.view); 1 -> save(a.name, a.id); else -> globe.saves.drop(a.id) { why -> if (why.isNotEmpty()) tell(why) } }
		}.show()
	}
	private fun save(name: String, again: String = "") = globe.saves.plan(name, again) { why -> if (why.isEmpty()) track() else tell(why) }
	/** 保存の進みを、終わるまでボタンに出す */
	private fun track() {
		globe.saves.state { s ->
			runOnUiThread {
				if (isDestroyed) return@runOnUiThread
				box.text = when (s) {
					is Saving.Planning -> "数えています"
					is Saving.Running -> "${if (s.total > 0) s.done * 100 / s.total else 0}%"
					else -> "保存"
				}
				when (s) {
					is Saving.Planning, is Saving.Running -> box.postDelayed(::track, 500)
					is Saving.Planned -> AlertDialog.Builder(this).setMessage("${size(s.bytes)} を取りに行きます").setCancelable(false)
						.setPositiveButton("保存") { _, _ -> globe.saves.go(); track() }.setNegativeButton("やめる") { _, _ -> globe.saves.stop() }.show()
					is Saving.Done -> tell("保存しました")
					is Saving.Failed -> tell(s.why)
					Saving.Idle -> {}
				}
			}
		}
	}
	private fun size(n: Long) = Formatter.formatShortFileSize(this, n)
	private fun tell(text: String, done: () -> Unit = {}) = runOnUiThread {
		if (!isDestroyed) AlertDialog.Builder(this).setMessage(if (text == "too wide") "範囲が広すぎます。もっと寄ってください" else text).setPositiveButton("閉じる", null).setOnDismissListener { done() }.show()
	}
	/** 他のアプリへ、文として渡す */
	private fun share() = globe.gpx { t ->
		runOnUiThread { startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("application/gpx+xml").putExtra(Intent.EXTRA_TEXT, t), null)) }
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
	private val parts = listOf("land_ms", "pick_ms", "label_ms", "street_ms", "draw_ms", "lines", "spots", "tries").associateWith { ArrayList<Double>() }
	private fun report(name: String) {
		if (times.isEmpty()) return
		val t = times.sorted()
		val at = { l: List<Double>, q: Double -> if (l.isEmpty()) 0.0 else l[((l.size - 1) * q).toInt()] }
		val line = "leg=%s frames=%d mean=%.2f p50=%.2f p95=%.2f p99=%.2f max=%.2f cpu50=%.2f cpu95=%.2f gpu50=%.2f gpu95=%.2f light=%.0f%% %s %s".format(
			name, t.size, t.average(), at(t, .5), at(t, .95), at(t, .99), t.last(), at(cpu.sorted(), .5), at(cpu.sorted(), .95), at(gpu.sorted(), .5), at(gpu.sorted(), .95), light.average() * 100, parts.map { (k, l) -> l.sort(); "$k=%.2f/%.2f".format(at(l, .5), at(l, .95)) }.joinToString(" "), memory(),
		)
		Log.i("ortho-bench", line)
		globe.detail { Log.i("ortho-bench", "$name $it") }
		runOnUiThread { words.append("$line\n") }
		// 一番長く待ったコマ：直前のコマの仕事が長いと、次のコマが遅れる＝2 つ並べて書く
		for (i in rows.indices.sortedByDescending { rows[it].first }.take(3)) for (k in maxOf(0, i - 1)..i)
			Log.i("ortho-bench", "$name slow${if (k == i) "" else "-before"} at=$k/${rows.size} gap=%.1f %s".format(rows[k].first, rows[k].second.split(' ').filter { it.substringBefore('=') in SLOW }.joinToString(" ")))
		rows.clear()
		skip = 4
		times.clear(); cpu.clear(); gpu.clear(); light.clear()
		parts.values.forEach { it.clear() }
	}
	/** コマごとの、前のコマからの間隔（ms）と値 */
	private val rows = ArrayList<Pair<Double, String>>()
	private fun note(gap: Double = times.lastOrNull() ?: 0.0) = globe.stats { s ->
		rows.add(gap to s)
		fun of(k: String) = s.substringAfter(" $k=", "0").substringBefore(' ').toDouble()
		cpu.add(of("cpu")); gpu.add(of("gpu")); light.add(of("light"))
		for ((k, l) in parts) l.add(of(k))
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
				if (skip > 0) skip-- else if (last != 0L) times.add((now - last) / 1e6)
				last = now
				if (drew && skip == 0) note()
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

	/** 場面ごとに、揃うのを待ってから SPAN 秒だけ動かして測る（v3/app/bench.ts と同じ） */
	private fun web() {
		var n = 0
		var from = 0L
		var begun = 0L
		globe.onFrame = frame@{ now, drew ->
			if (begun == 0L) begun = now
			val s = SCENES[n]
			val (view, since) = n to begun
			if (from == 0L) {
				if (now - since > 2_500_000_000L) globe.stats { t ->
					val full = t.contains(" missing=0 loading=0 ") && t.contains(" wait=0 ")
					if (view == n && from == 0L && (full || now - since > 30_000_000_000L)) {
						from = now
						Log.i("ortho-bench", "start=${s.name} full=$full waited=${(now - since) / 1_000_000}ms")
					}
				}
				globe.look(s.at)
				return@frame
			}
			val t = (now - from) / 1e9
			if (skip > 0) skip-- else if (last != 0L) times.add((now - last) / 1e6)
			last = now
			if (drew && skip == 0) note()
			if (t >= SPAN) {
				report(s.name)
				n++
				from = 0L; begun = 0L; last = 0L
				if (n == SCENES.size) {
					globe.onFrame = null
					Log.i("ortho-bench", "done")
				} else globe.look(SCENES[n].at)
				return@frame
			}
			val per = 360 / (2 * Math.PI * 6378137 * Math.cos(Math.toRadians(s.at.lat)))
			globe.look(s.at.copy(lon = s.at.lon + s.east * per * t, bearing = (s.at.bearing + s.turn * t) % 360, zoom = s.at.zoom + s.closer * t))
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
			if (skip > 0) skip-- else if (last != 0L) times.add((now - last) / 1e6)
			last = now
			if (drew && skip == 0) note()
			val (a, b) = ROUTE[n] to ROUTE[n + 1]
			val k = ((t - n * LEG) / LEG).let { it * it * (3 - 2 * it) }
			fun mix(x: Double, y: Double) = x + (y - x) * k
			globe.look(View(mix(a.lon, b.lon), mix(a.lat, b.lat), mix(a.zoom, b.zoom), mix(a.pitch, b.pitch), mix(a.bearing, b.bearing)))
		}
	}
	/** 1 秒あたりの動き：東へ（m）・回す（度）・寄る（zoom） */
	private class Scene(val name: String, val at: View, val east: Double = 0.0, val turn: Double = 0.0, val closer: Double = 0.0)
	private companion object {
		val TITLES = mapOf("source" to "出どころ", "source_name" to "データの名前", "source_license" to "ライセンス")
		val DEMO = LayerStyle(by = "kind", colors = mapOf("区域" to "#1e88e5", "道順" to "#8e24aa", "点" to "#00897b"), width = 3.0, radius = 6.0)
		const val SPAN = 6.0
		val SLOW = setOf("zoom", "cpu", "gpu", "wait_ms", "show_ms", "land_ms", "pick_ms", "label_ms", "street_ms", "draw_ms", "missing", "wait", "ink", "names_wait", "light")
		val SCENES = listOf(
			Scene("world-spin", View(139.0, 30.0, 2.2), east = 1.2e6),
			Scene("japan-pan", View(137.5, 36.0, 6.5), east = 40000.0),
			Scene("fuji-turn", View(138.727, 35.361, 11.5, 62.0), turn = 20.0),
			Scene("tokyo-plan", View(139.7671, 35.6812, 15.5), east = 250.0),
			Scene("tokyo-pan", View(139.7671, 35.6812, 17.0, 60.0), east = 120.0),
			Scene("tokyo-turn", View(139.7671, 35.6812, 16.5, 70.0), turn = 25.0),
			Scene("zoom-in", View(139.7671, 35.6812, 9.0), closer = 1.2),
		)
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
