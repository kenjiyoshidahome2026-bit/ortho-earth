// 比べる図：高さ比べ（山の影絵）と、長さ・広さ比べ（横棒）。押すとそこへ飛ぶ。
import { make } from "../../part/index.ts";
import { valueOf } from "./kinds.ts";
import type { Item, Metric, Preset } from "./kinds.ts";

const MOST = 20;
export interface Said {
	name(d: Item): string;
	metric: Record<Metric, string>;
	value(d: Item, k: Metric): string;
}
const svg = (tag: string, set: Record<string, string | number>, ...kids: (Node | string)[]): SVGElement => {
	const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
	for (const [k, v] of Object.entries(set)) e.setAttribute(k, String(v));
	e.append(...kids);
	return e;
};
export const topOf = (items: Item[], p: Preset): Item[] =>
	items
		.filter((d) => p.cats.includes(d.category) && valueOf(d, p.metrics[0]) !== null)
		.sort((a, b) => valueOf(b, p.metrics[0])! - valueOf(a, p.metrics[0])!)
		.slice(0, MOST);
export function drawChart(items: Item[], p: Preset, said: Said, chosen: string | null, pick: (qid: string) => void): Node {
	const rows = topOf(items, p),
		tell = (d: Item): string =>
			[said.name(d), ...p.metrics.filter((k) => valueOf(d, k) !== null).map((k) => `${said.metric[k]}: ${said.value(d, k)}`)].join(
				"\n",
			);
	if (p.mountains && rows.length) {
		const W = 760,
			H = 230,
			foot = H - 44,
			top = valueOf(rows[0], "elevation")!,
			w = W / rows.length;
		return svg(
			"svg",
			{ viewBox: `-16 0 ${W + 32} ${H}`, class: "peaks" },
			svg("line", { x1: 0, x2: W, y1: foot, y2: foot }),
			...rows.map((d, i) => {
				const v = valueOf(d, "elevation")!,
					x = w * (i + 0.5),
					y = foot - (v / top) * (foot - 20),
					name = [...said.name(d)],
					g = svg(
						"g",
						{ class: d.qid === chosen ? "on" : "", role: "button", tabindex: 0 },
						svg("title", {}, tell(d)),
						svg("path", { d: `M${x - w * 0.62} ${foot}L${x} ${y}L${x + w * 0.62} ${foot}Z`, class: d.category }),
						svg("text", { x, y: y - 4, class: "v" }, Math.round(v).toLocaleString()),
						svg(
							"text",
							{ x, y: foot + 14 + (i % 2) * 14 },
							name.length > 11 ? name.slice(0, 10).join("") + "…" : name.join(""),
						),
					);
				g.onclick = () => pick(d.qid);
				g.onkeydown = (e) => e.key === "Enter" && pick(d.qid);
				return g;
			}),
		);
	}
	const metrics = p.metrics.filter((k) => rows.some((d) => valueOf(d, k) !== null)).slice(0, 2),
		most = metrics.map((k) => Math.max(...rows.map((d) => valueOf(d, k) ?? 0)));
	return make(
		"div",
		{ className: "bars" },
		make("div", { className: "head" }, make("span"), ...metrics.map((k) => make("small", { textContent: said.metric[k] }))),
		...rows.map((d) =>
			make(
				"button",
				{ type: "button", className: d.qid === chosen ? "on" : "", title: tell(d), onclick: () => pick(d.qid) },
				make("span", { textContent: said.name(d) }),
				...metrics.map((k, i) => {
					const v = valueOf(d, k),
						bar = make("i");
					bar.style.width = `${v === null ? 0 : Math.max(1, (55 * v) / most[i])}%`;
					return make("span", {}, bar, v === null ? "–" : said.value(d, k));
				}),
			),
		),
	);
}
