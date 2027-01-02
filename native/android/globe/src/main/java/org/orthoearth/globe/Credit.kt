package org.orthoearth.globe

import android.content.Context
import android.graphics.Color
import android.widget.TextView

/** 出典の札。地図の隅に重ねて置く。地図のデータの決まりで、出典は必ず見せる */
class Credit(context: Context, globe: GlobeView) : TextView(context) {
	init {
		setTextColor(Color.WHITE)
		setBackgroundColor(0x66000000)
		val d = resources.displayMetrics.density
		setPadding((4 * d).toInt(), (2 * d).toInt(), (4 * d).toInt(), (2 * d).toInt())
		textSize = 10f
		globe.credits { list -> post { text = list.joinToString(" / ") } }
	}
}
