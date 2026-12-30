// 例の "cesium"：V3 の口に、門（run.mjs）が読む記録と、画面の無い所での絵（snapshot を下に敷く）を足す
export * from "../../cesium/index.ts";
import * as NS from "../../cesium/index.ts";
const X = (window.__csx ||= { viewers: [], errors: [] });
Object.assign(X, { side: "ortho", Cesium: NS });
NS.Math.setRandomNumberSeed(20261031);
function watch(v) {
	X.viewers.push(v);
	v.scene.renderError.addEventListener((_, e) => X.errors.push(String(e?.message || e)));
	let laid = "",
		busy = false,
		old = null;
	const g = v.scene.globe,
		key = () => {
			const m = v.orthoMap,
				c = v.camera.positionWC;
			return m && m.areTilesLoaded() ? `${c.x.toFixed(1)},${c.y.toFixed(1)},${c.z.toFixed(1)}` : "";
		};
	if (g) Object.defineProperty(g, "tilesLoaded", { get: () => !!laid && laid === key(), configurable: true });
	setInterval(async () => {
		const m = v.orthoMap,
			k = m && key();
		if (!m || busy) return;
		busy = true;
		try {
			const c = await m.globe.snapshot({ wait: k ? 8000 : 1500, labels: true });
			c.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
			old?.remove();
			m.getContainer().prepend((old = c));
			laid = k;
		} catch (e) {
			X.picture = String(e?.message || e);
		}
		busy = false;
	}, 1500);
}
const quiet = (o = {}) => ({ ...o, ortho: { ...o.ortho, present: false } });
export class Viewer extends NS.Viewer {
	constructor(c, o) {
		super(c, quiet(o));
		watch(this);
	}
}
export class CesiumWidget extends NS.CesiumWidget {
	constructor(c, o) {
		super(c, quiet(o));
		watch(this);
	}
}
