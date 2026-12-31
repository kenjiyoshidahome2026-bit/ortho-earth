// 見える範囲：押した所から見える所（可視域）と、2 点の間の見通し線。地形と建物の上を、地球の丸みと大気の屈折を入れて測る（v2 と同じ）。
import "./panel.css";
import { make } from "./make.ts";
import type { Globe } from "../src/globe.ts";
import { sub, dot, ecef, frameAt } from "../src/math.ts";
import type { LonLat } from "../src/math.ts";
import { Drape } from "./drape.ts";
import { sightline, viewshed } from "./field.ts";
import { arc, comma, distance } from "./geodesic.ts";
import { fieldOf } from "./surface.ts";
import { Trace } from "./trace.ts";
import type { Words } from "./words.ts";

const YES = "#1faa55",
	NO = "#d23c3c",
	INK = "#2b3b57",
	CELLS = matchMedia("(pointer: coarse)").matches ? 768 : 1536;
/** 見通し線：これより長ければ（m）、建物は入れず地形だけで測る・測る点の数の限り */
const LONG = 6000,
	POINTS = 2000;
export function sight(globe: Globe, el: HTMLElement, t: Words, say: (s: string) => void, close: () => void): { destroy(): void } {
	const pick = (name: string, l: [string, string][], v = l[0][0]) => {
		const s = make("select", { ariaLabel: t(name) }, ...l.map(([value, textContent]) => make("option", { value, textContent })));
		s.value = v;
		return s;
	};
	const text = make("output"),
		mode = pick("Visibility", [
			["area", t("Viewshed")],
			["line", t("Line of sight")],
		]),
		eye = pick(
			"Eye height",
			["1.6", "10", "30", "100"].map((v) => [v, `${t("Eye height")} ${v} m`]),
		),
		radius = pick(
			"Radius",
			[300, 1000, 3000, 5000].map((v) => [String(v), `${t("Radius")} ${v < 1000 ? v + " m" : v / 1000 + " km"}`]),
			"1000",
		);
	const clear = make("button", { type: "button", textContent: t("Clear") }),
		shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") }),
		box = make("div", { className: "kit-bar sight" }, mode, eye, radius, clear, shut, text);
	let drape: Drape | null = null,
		run = 0,
		line: { path: LonLat[]; cut: number | null } | null = null,
		dead = false;
	const wipe = (): void => {
		run++;
		drape?.destroy();
		drape = null;
		line = null;
	};
	const trace = new Trace(globe, el, {
		look: { line: INK, dot: "#fff" },
		most: 1,
		close,
		changed() {
			const { verts, done } = trace;
			clear.hidden = !verts.length;
			if (done) {
				void compute();
				return;
			}
			wipe();
			text.textContent = t(verts.length ? "Click the target on the map" : "Click the viewpoint on the map");
		},
		over(pen) {
			if (!line) return;
			const { path, cut } = line,
				draw = (l: LonLat[], color: string): void => {
					pen.g.beginPath();
					let on = false;
					for (const p of l) {
						const q = pen.at(p);
						if (!q) {
							on = false;
							continue;
						}
						if (on) pen.g.lineTo(q[0], q[1]);
						else pen.g.moveTo(q[0], q[1]);
						on = true;
					}
					pen.g.lineWidth = 4;
					pen.g.strokeStyle = color;
					pen.g.stroke();
				};
			draw(cut === null ? path : path.slice(0, cut + 1), YES);
			if (cut !== null) {
				draw(path.slice(cut), NO);
				pen.dot(path[cut], 6, NO);
			}
			pen.dot(path[0], 4, "#fff");
			pen.dot(path[path.length - 1], 4, "#fff");
		},
	});
	async function compute(): Promise<void> {
		wipe();
		const me = run,
			{ verts } = trace,
			z = +eye.value,
			gone = (): boolean => dead || me !== run;
		text.textContent = t("Computing…");
		try {
			if (mode.value === "area") {
				const r = +radius.value,
					half = r * 1.02,
					size = Math.min(CELLS, Math.ceil(2 * half)),
					at = verts[0],
					f = await fieldOf(globe, at, half, size);
				if (gone()) return;
				const v = viewshed(f, z, r);
				drape = new Drape(globe, at, half, size, v);
				await drape.ready;
				if (gone()) return;
				text.textContent = t("Visible from here: $1%", Math.round(v.share * 100));
				return;
			}
			const [a, b] = verts,
				l = distance(a, b),
				n = Math.min(POINTS, Math.max(2, Math.ceil(l / 2))),
				path = arc(a, b, n),
				s = path.map((_, i) => (l * i) / (path.length - 1));
			if (l < 1) {
				text.textContent = "";
				return;
			}
			const top = new Float32Array(path.length),
				lots: Promise<void>[] = [];
			for (let i = 0; i < path.length; i += 250)
				lots.push(globe.elevations(path.slice(i, i + 250), l / n).then((h) => top.set(h, i)));
			if (l <= LONG) {
				const at = arc(a, b, 2)[1],
					half = l / 2 + 60,
					size = Math.min(CELLS, Math.ceil(2 * half)),
					[tops] = await Promise.all([globe.tops({ at, half, size }), ...lots]),
					o = ecef(at[0], at[1]),
					{ e, n: north } = frameAt(at[0], at[1]);
				path.forEach((p, i) => {
					const d = sub(ecef(p[0], p[1]), o),
						x = Math.floor(((dot(d, e) + half) / (2 * half)) * size),
						y = Math.floor(((half - dot(d, north)) / (2 * half)) * size),
						h = tops[y * size + x];
					if (h > top[i]) top[i] = h;
				});
			} else await Promise.all(lots);
			if (gone()) return;
			const cut = sightline(s, top, z, z);
			line = { path, cut };
			text.textContent =
				(cut === null
					? t("Target visible · $1 m", comma(Math.round(l)))
					: t("Blocked $1 m from the viewpoint", comma(Math.round(s[cut])))) + (l > LONG ? ` (${t("terrain only")})` : "");
			trace.draw();
		} catch (e) {
			if (gone()) return;
			text.textContent = "";
			say((e as Error).message);
		}
	}
	const again = (): void => {
			if (trace.done) void compute();
		},
		reset = (): void => {
			trace.clear();
			trace.changed();
		};
	mode.onchange = () => {
		const area = mode.value === "area";
		radius.hidden = !area;
		trace.most = area ? 1 : 2;
		reset();
	};
	eye.onchange = radius.onchange = again;
	clear.onclick = reset;
	shut.onclick = close;
	document.body.append(box);
	trace.changed();
	return {
		destroy() {
			dead = true;
			drape?.destroy();
			trace.destroy();
			box.remove();
		},
	};
}
