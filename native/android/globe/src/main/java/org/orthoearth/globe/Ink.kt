package org.orthoearth.globe

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.ceil

/** 地名を、端末の字で 1 語ずつ絵にする。芯の「ink」の糸だけが呼ぶ（名前は android/rust が探す） */
internal object Ink {
	private val faces = listOf(500, 600).map { Typeface.create(Typeface.DEFAULT, it, false) }
	private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
		textAlign = Paint.Align.CENTER
		strokeJoin = Paint.Join.ROUND
	}

	/** 幅・高さ（int）・一番長い行の幅（float）・1 画素 2 バイト（字の濃さ・縁取りの濃さ） */
	@JvmStatic fun draw(text: String, px: Float, bold: Boolean, halo: Float): ByteArray? {
		paint.typeface = faces[if (bold) 1 else 0]
		paint.textSize = px
		paint.strokeWidth = halo
		val rows = text.lines()
		val wide = rows.maxOf { paint.measureText(it) }
		val m = paint.fontMetrics
		val step = px * 1.2f
		val w = ceil(wide + halo + 4).toInt()
		val h = ceil(maxOf(m.descent - m.ascent, px * 1.3f) + step * (rows.size - 1) + halo + 2).toInt()
		if (w > 2048 || h > 256) return null
		val out = ByteArray(12 + w * h * 2)
		ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN).putInt(w).putInt(h).putFloat(wide)
		val pic = Bitmap.createBitmap(w, h, Bitmap.Config.ALPHA_8)
		val to = Canvas(pic)
		val line = ByteArray(pic.rowBytes * h)
		for ((n, style) in listOf(Paint.Style.FILL, Paint.Style.STROKE).withIndex()) {
			paint.style = style
			pic.eraseColor(0)
			rows.forEachIndexed { i, t -> to.drawText(t, w / 2f, h / 2f - (m.ascent + m.descent) / 2 + step * (i - (rows.size - 1) / 2f), paint) }
			pic.copyPixelsToBuffer(ByteBuffer.wrap(line))
			for (y in 0 until h) for (x in 0 until w) out[12 + (y * w + x) * 2 + n] = line[y * pic.rowBytes + x]
		}
		pic.recycle()
		return out
	}
}
