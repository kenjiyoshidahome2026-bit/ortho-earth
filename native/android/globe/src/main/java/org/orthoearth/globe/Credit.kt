package org.orthoearth.globe

import android.content.Context
import android.graphics.Color
import android.text.TextUtils
import android.text.method.ScrollingMovementMethod
import android.widget.TextView

/** 出典の札。地図の隅に重ねて置く。普段は 1 行で、押すと全文が開く。地図のデータの決まりで、出典は必ず見せる */
class Credit(context: Context, globe: GlobeView) : TextView(context) {
	private var list = emptyList<String>()
	private var open = false
	init {
		setTextColor(Color.WHITE)
		setBackgroundColor(0x99000000.toInt())
		val d = resources.displayMetrics.density
		setPadding((8 * d).toInt(), (6 * d).toInt(), (8 * d).toInt(), (6 * d).toInt())
		textSize = 10f
		setOnClickListener {
			open = !open
			show()
		}
		globe.credits { l ->
			post {
				list = l
				show()
			}
		}
	}
	private fun show() {
		if (list.isEmpty()) return
		// 開いても、画面の 4 割まで。残りは送って読む
		movementMethod = if (open) ScrollingMovementMethod() else null
		isClickable = true
		ellipsize = if (open) null else TextUtils.TruncateAt.END
		maxWidth = (resources.displayMetrics.widthPixels * if (open) 0.9 else 0.5).toInt()
		if (open) maxHeight = resources.displayMetrics.heightPixels * 2 / 5 else maxLines = 1
		text = if (open) list.joinToString("\n") else short(list)
		scrollTo(0, 0)
	}
	private fun short(l: List<String>) = (l.firstOrNull { "OpenStreetMap" in it } ?: l[0]) + if (l.size > 1) " ＋${l.size - 1}" else ""
}
