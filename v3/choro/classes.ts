// 国の塗り分け：値の並び → 国ごとの色と凡例。分け方は v2 の Equal Earth の主題図（packages/equal/src/choropleth.ts）と同じ。
export type RGB = [number, number, number];
const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
/** 薄い → 濃い。diverging だけは、負 ↔ 正（真ん中が紙の色） */
const RAMPS = {
	diverging: ["#2b5f93", "#6e9fc6", "#c9dcea", "#f3f1ee", "#eebf8a", "#d27838", "#8a3d17"],
	blue: ["#eef4f8", "#c9dcea", "#9dc0db", "#6e9fc6", "#467eaf", "#2b5f93", "#18426f"],
	green: ["#f2f6ec", "#d6e7c4", "#b2d49b", "#86bb72", "#5b9d52", "#3a7c3c", "#225c2b"],
	orange: ["#fbf3e8", "#f5dcbc", "#eebf8a", "#e39c5b", "#d27838", "#b35724", "#8a3d17"],
	purple: ["#f5f2f8", "#ded5ea", "#c2b1d8", "#a38bc3", "#8466ab", "#66478f", "#4a2e70"],
};
const KINDS = ["#7fa7c9", "#e0a96d", "#8fbf8a", "#d98c8c", "#b39ddb", "#c9b27c", "#80c4c0", "#e3a3c7", "#a3a3a3", "#c4d67a"].map(hex),
	/** 隣り合う国の色分け */ PATCHES = [
		...["#f3d9b1", "#cfe0bf", "#f6c9c4", "#d7d0ea", "#f7ecb0", "#c6dde8", "#e9cfe0"],
		...["#dcd2bd", "#c9e5d6", "#f0d0b6", "#d5d9e8", "#e8e0c8", "#cfd8c4"],
	].map(hex);

/** 分け方：quantile＝同じ数ずつ・log＝桁で等間隔・diverging＝0 を真ん中に等間隔・kinds＝種類・patches＝値が色の番号（1 から） */
export type How = "quantile" | "log" | "diverging" | "kinds" | "patches";
export type Value = number | string | null;
export interface Classes {
	colors: (RGB | null)[];
	key: { color: RGB; label: string }[];
	/** 値の無い数 */ blank: number;
}
function ramp(stops: string[], n: number): RGB[] {
	const c = stops.map(hex);
	return Array.from({ length: n }, (_, i) => {
		const x = (n === 1 ? 1 : i / (n - 1)) * (c.length - 1),
			k = Math.min(c.length - 2, Math.floor(x));
		return c[k].map((v, j) => Math.round(v + (c[k + 1][j] - v) * (x - k))) as RGB;
	});
}
export function classify(
	values: Value[],
	how: How,
	tone: "blue" | "green" | "orange" | "purple" = "blue",
	say: (v: number) => string = String,
): Classes {
	const blank = values.filter((v) => v === null || v === "").length;
	if (how === "patches") return { colors: values.map((v) => (v ? PATCHES[(Number(v) - 1) % PATCHES.length] : null)), key: [], blank };
	if (how === "kinds") {
		const all = [...new Set(values.filter((v) => v !== null && v !== ""))].sort((a, b) =>
				String(a).localeCompare(String(b), "en", { numeric: true }),
			),
			of = new Map(all.map((v, i) => [v, KINDS[i % KINDS.length]]));
		return { colors: values.map((v) => of.get(v!) ?? null), key: all.map((v) => ({ color: of.get(v)!, label: String(v) })), blank };
	}
	const sorted = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => +a! - +b!) as number[],
		n = sorted.length;
	if (!n) return { colors: values.map(() => null), key: [], blank: values.length };
	const low = sorted[0],
		high = sorted[n - 1];
	let steps: number[];
	/** 段の下の端と上の端 */ let ends: [number, number];
	if (how === "diverging") {
		const top = Math.max(-low, high) || 1;
		ends = [-top, top];
		steps = Array.from({ length: 6 }, (_, i) => -top + (2 * top * (i + 1)) / 7);
	} else {
		// 値の種類より多くは分けない（行の少ない CSV で「50 – 50」が並ばないように）
		const kinds = new Set(sorted).size,
			k = Math.max(1, kinds <= 7 ? kinds - 1 : 7);
		ends = [low, high];
		steps =
			how === "log" && low > 0
				? Array.from({ length: k - 1 }, (_, i) => low * (high / low) ** ((i + 1) / k))
				: Array.from({ length: k - 1 }, (_, i) => sorted[Math.floor((n * (i + 1)) / k)]);
		steps = [...new Set(steps)].filter((s) => s > low);
	}
	const colors = ramp(RAMPS[how === "diverging" ? "diverging" : tone], steps.length + 1),
		edge = [ends[0], ...steps, ends[1]];
	return {
		colors: values.map((v) => (typeof v === "number" && Number.isFinite(v) ? colors[steps.filter((s) => v >= s).length] : null)),
		key: colors.map((color, i) => ({ color, label: `${say(edge[i])} – ${say(edge[i + 1])}` })),
		blank: values.length - n,
	};
}
/** 隣どうしが同じにならない色の番号（1 から）。隣の多い国から順に決める */
export function patches(count: number, pairs: Iterable<[number, number]>): number[] {
	const near = Array.from({ length: count }, () => new Set<number>()),
		out = new Array<number>(count).fill(0);
	for (const [a, b] of pairs) {
		near[a].add(b);
		near[b].add(a);
	}
	for (const i of [...near.keys()].sort((a, b) => near[b].size - near[a].size)) {
		const used = new Set([...near[i]].map((j) => out[j]));
		let c = 1;
		while (used.has(c)) c++;
		out[i] = c;
	}
	return out;
}
