package org.orthoearth.embed

import android.app.Activity
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import org.orthoearth.globe.Credit
import org.orthoearth.globe.GlobeView
import org.orthoearth.globe.Sources
import org.orthoearth.globe.View

class MainActivity : Activity() {
	private lateinit var globe: GlobeView

	override fun onCreate(saved: Bundle?) {
		super.onCreate(saved)
		val tiles = "https://r2.equaltiles.org/GIS/hpx/"
		globe = GlobeView(
			this,
			Sources(
				map = tiles + "jtrial-parts/base",
				patch = tiles + "jtrial/world/roads-patch",
				dem = tiles + "jtrial-parts/dem",
				world = GlobeView.world(this),
				coast = tiles + "jtrial/world/coast",
				buildings = listOf("jtrial/world/buildings-far", "jtrial-parts/buildings-patch", "jtrial-parts/buildings").map { tiles + it },
				places = tiles + "jtrial/world/places",
				words = tiles + "jtrial/world/places/words",
				satellite = tiles + "jtrial/world/sentinel2",
			),
			View(lon = 139.767, lat = 35.681, zoom = 15.0, pitch = 50.0),
		)
		val box = FrameLayout(this)
		box.addView(globe)
		// 出典は、地図の上に必ず見せる
		box.addView(Credit(this, globe), FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.BOTTOM or Gravity.END))
		setContentView(box)
		// 知らせは描く糸から届く＝画面の部品に触る時は runOnUiThread
		globe.onTap = { tap -> runOnUiThread { title = tap.building?.height?.let { "高さ $it m" } ?: "" } }
	}

	override fun onDestroy() {
		globe.close()
		super.onDestroy()
	}
}
