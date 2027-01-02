package org.orthoearth.globe

import org.json.JSONArray
import org.json.JSONObject

/** 保存した範囲。done＝全部そろった・bytes＝保存で増えた大きさ（他の範囲と共に使う分は数えない）・at＝保存した時（1970 年からの ms） */
data class Area(val id: String, val name: String, val view: View, val at: Long, val done: Boolean, val bytes: Long)

/** 保存の進み */
sealed interface Saving {
	/** 何もしていない */
	data object Idle : Saving
	/** 大きさを数えている */
	data class Planning(val done: Long, val total: Long) : Saving
	/** 数え終えた。go を呼ぶと、bytes だけ取りに行く */
	data class Planned(val bytes: Long) : Saving
	data class Running(val done: Long, val total: Long) : Saving
	data class Done(val id: String) : Saving
	data class Failed(val why: String) : Saving
}

/**
 * 範囲の保存。plan → 大きさを見せて確かめる → go。進みは state で時々聞く。
 * 答えはどれも、描く糸から渡す。plan・go・drop の答えは失敗のわけ（空＝受け付けた）。
 */
class Saves internal constructor(private val run: ((Long) -> Unit) -> Unit) {
	/** 今の画面の範囲を、真上から見た大きさで。again＝保存し直す（続きから取る）範囲の id */
	fun plan(name: String, again: String = "", to: (String) -> Unit = {}) = run { to(Native.savePlan(it, name, again)) }
	fun go(to: (String) -> Unit = {}) = run { to(Native.saveGo(it)) }
	/** やめる。取った分は残る */
	fun stop() = run { Native.saveStop(it) }
	fun drop(id: String, to: (String) -> Unit = {}) = run { to(Native.saveDrop(it, id)) }
	fun state(to: (Saving) -> Unit) = run { at ->
		val s = JSONObject(Native.saveState(at))
		to(when (s.getString("state")) {
			"planning" -> Saving.Planning(s.getLong("done"), s.getLong("total"))
			"planned" -> Saving.Planned(s.getLong("bytes"))
			"saving" -> Saving.Running(s.getLong("done"), s.getLong("total"))
			"saved" -> Saving.Done(s.getString("id"))
			"error" -> Saving.Failed(s.getString("message"))
			else -> Saving.Idle
		})
	}
	/** 新しい順 */
	fun list(to: (List<Area>) -> Unit) = run { at ->
		val l = JSONArray(Native.saveList(at))
		to(List(l.length()) { i ->
			val a = l.getJSONObject(i)
			Area(a.getString("id"), a.getString("name"), View(a.getDouble("lon"), a.getDouble("lat"), a.getDouble("zoom")), a.getLong("at"), a.getBoolean("done"), a.getLong("bytes"))
		})
	}
}
