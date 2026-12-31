// 距離と面積：押した点を大円で結び、辺ごとの距離、全部の長さ（L）、3 点からは囲んだ面積（S）を出す。見た目は v2 の計測と同じ。
import "./panel.css";
import { make } from "./make.ts";
import type { Globe } from "../src/globe.ts";
import type { LonLat } from "../src/math.ts";
import { arc, area, areaText, distText, distance } from "./geodesic.ts";
import { Trace } from "./trace.ts";
import type { Words } from "./words.ts";

/** 重心：球の上の向きの平均 */
const middle = (l: LonLat[]): LonLat => {
	let x = 0,
		y = 0,
		z = 0;
	for (const [a, b] of l) {
		const p = (a * Math.PI) / 180,
			q = (b * Math.PI) / 180;
		x += Math.cos(q) * Math.cos(p);
		y += Math.cos(q) * Math.sin(p);
		z += Math.sin(q);
	}
	return [(Math.atan2(y, x) * 180) / Math.PI, (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI];
};
export function measure(globe: Globe, el: HTMLElement, t: Words, _say: (s: string) => void, close: () => void): { destroy(): void } {
	const text = make("output"),
		clear = make("button", { type: "button", textContent: t("Clear") }),
		shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") }),
		box = make("div", { className: "kit-bar" }, text, clear, shut);
	const sums = (): { l: number; s: number } => {
		const { shown } = trace,
			l = shown.reduce((n, p, i) => (i ? n + distance(shown[i - 1], p) : 0), 0);
		return { l: shown.length > 2 ? l + distance(shown.at(-1)!, shown[0]) : l, s: area(shown) };
	};
	const trace = new Trace(globe, el, {
		look: { line: "#880000", fill: "rgba(136,0,0,.1)", dot: "#fff" },
		closed: true,
		close,
		changed() {
			const { verts, done, shown } = trace,
				{ l, s } = sums();
			clear.hidden = !verts.length;
			text.replaceChildren(
				...(shown.length > 1
					? [
							make("b", { textContent: `L = ${distText(l)}` }),
							...(shown.length > 2 ? [make("b", { textContent: `S = ${areaText(s)}` })] : []),
						]
					: []),
				...(done
					? []
					: [
							make("span", {
								textContent: t(verts.length ? "Click to add a vertex, double-click to finish" : "Click to start measuring"),
							}),
						]),
			);
		},
		over(pen) {
			const { shown } = trace,
				n = shown.length;
			shown.forEach((a, i) => {
				const b = shown[i + 1] ?? (n > 2 ? shown[0] : null),
					p = pen.at(a),
					q = b && pen.at(b);
				if (b && !(p && q && Math.hypot(p[0] - q[0], p[1] - q[1]) < 48)) pen.text(arc(a, b, 2)[1], distText(distance(a, b)));
			});
			if (n > 2) pen.text(middle(shown), `S = ${areaText(area(shown))}`);
		},
	});
	clear.onclick = () => {
		trace.clear();
		trace.changed();
	};
	shut.onclick = close;
	document.body.append(box);
	trace.changed();
	return {
		destroy() {
			trace.destroy();
			box.remove();
		},
	};
}
