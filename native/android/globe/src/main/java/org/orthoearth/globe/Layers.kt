package org.orthoearth.globe

import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * 重ねたデータの見せ方。色は CSS の書き方（"#06c" など）。
 * color＝塗りと線の色（null＝by のどれにも当たらない地物を描かない）・by＝色を決める属性・colors＝その値 → 色（後ろほど上に描く）
 * fill＝塗りの濃さ 0〜1・width＝線の太さ・radius＝点の半径（dp）・tap＝押して選べるか。
 * by が無ければ、地物が持つ色（simplestyle の fill・stroke・marker-color など）が先。
 */
data class LayerStyle(val color: String? = "#e0452b", val by: String? = null, val colors: Map<String, String> = emptyMap(), val fill: Double = 0.4, val width: Double = 1.2, val radius: Double = 4.0, val tap: Boolean = true) {
	internal fun json() = JSONObject().put("color", color ?: JSONObject.NULL).put("by", by ?: JSONObject.NULL).put("colors", JSONObject().also { o -> colors.forEach { (k, v) -> o.put(k, v) } })
		.put("fill", fill).put("width", width).put("radius", radius).put("tap", tap).toString()
}
/** 重ねた物 1 つ。count＝地物の数・bounds＝西・南・東・北（日付変更線をまたげば、東は 180 を超える）・error＝読めなかったわけ */
data class Layer(val name: String, val ready: Boolean, val error: String?, val count: Int, val bounds: List<Double>?)
/** 押した地物。index＝ファイルの中での番号（0 から）・props＝属性 */
data class Feature(val layer: String, val index: Int, val props: JSONObject)

/**
 * 利用者のデータを地図に重ねる：GeoJSON か GeoPBF（gzip で包んだ物も）。中身は端末の中だけで使い、どこへも送らない。
 * 読むのは別の糸。終わると GlobeView.onLayers が呼ばれ、読めなかったわけは list で分かる。答えは描く糸から渡す。
 */
class Layers internal constructor(private val run: ((Long) -> Unit) -> Unit) {
	/** 重ねる。新しい物ほど上。同じ名前が在れば入れ替える */
	fun put(name: String, data: ByteArray, style: LayerStyle = LayerStyle()) = run { Native.lay(it, name, data, "", style.json()) }
	fun put(name: String, file: File, style: LayerStyle = LayerStyle()) = run { Native.lay(it, name, null, file.path, style.json()) }
	/** 見せ方だけを替える。答えは失敗のわけ（空＝受け付けた） */
	fun style(name: String, style: LayerStyle, to: (String) -> Unit = {}) = run { to(Native.layer(it, 0, name, style.json())) }
	fun remove(name: String) = run { Native.layer(it, 1, name, "") }
	/** 全体が見える所へ飛ぶ。答えは失敗のわけ（空＝飛び始めた） */
	fun show(name: String, to: (String) -> Unit = {}) = run { to(Native.layer(it, 2, name, "")) }
	/** 下から上の順 */
	fun list(to: (List<Layer>) -> Unit) = run { at ->
		val a = JSONArray(Native.layers(at))
		to((0 until a.length()).map { a.getJSONObject(it) }.map { o ->
			val b = o.optJSONArray("bounds")
			Layer(o.getString("name"), o.getString("state") == "shown", if (o.has("message")) o.getString("message") else null, o.optInt("count"), b?.let { (0 until it.length()).map(it::getDouble) })
		})
	}
}
