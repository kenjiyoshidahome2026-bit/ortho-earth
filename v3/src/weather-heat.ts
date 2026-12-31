// 気象衛星の赤外の絵 → 雲の冷たさ。端末の worker（weather-worker.ts）と、雲のサーバー（cloud-server/worker.ts）が同じ物を使う。
// 読み方は v2 の apps/clouds/clouds.ts と同じ：NASA GIBS は色つきの温度の表を逆に引き、EUMETView の灰色は放射輝度に比例すると見て温度へ直す（±3 ℃）。
// 違う所：画素ごとに一番正面から見ている衛星を選び、境だけを混ぜる（要らない衛星の絵を読まない）・縮めた写しもここで作る。
import { D2R, clamp, smoothstep } from "./math.ts";
import { COLD, SPAN, TILE } from "./weather-tiles.ts";

export interface Sat {
	gibs: boolean;
	id: string;
	/** 直下の経度 */ lon: number;
	/** 観測の刻み */ step: number;
	/** 使う角度（直下点から・度） */ edge: number;
}
const MIN = 60e3;
export const SATS: Sat[] = [
	{ gibs: true, id: "Himawari_AHI_Band13_Clean_Infrared", lon: 140.7, step: 10 * MIN, edge: 78 },
	{ gibs: true, id: "GOES-West_ABI_Band13_Clean_Infrared", lon: -137, step: 10 * MIN, edge: 78 },
	{ gibs: true, id: "GOES-East_ABI_Band13_Clean_Infrared", lon: -75.2, step: 10 * MIN, edge: 78 },
	{ gibs: false, id: "msg_fes:ir108", lon: 0, step: 15 * MIN, edge: 70 },
	{ gibs: false, id: "msg_iodc:ir108", lon: 45.5, step: 15 * MIN, edge: 70 },
];
/** 境を混ぜる幅（度） */
const BLEND = 8;

/** 直下点からの角度（度） */
export const slant = (s: Sat, lon: number, lat: number): number =>
	Math.acos(clamp(Math.cos(lat * D2R) * Math.cos((lon - s.lon) * D2R), -1, 1)) / D2R;
/** この升に要る衛星。alive＝使える衛星の番号 */
export function needed(row: number, col: number, alive: number[]): number[] {
	const out = new Set<number>();
	for (let y = 0; y <= 8; y++)
		for (let x = 0; x <= 8; x++) {
			const seen = alive
					.map((i) => [i, slant(SATS[i], -180 + (col + x / 8) * SPAN, 90 - (row + y / 8) * SPAN)])
					.filter(([i, a]) => a < SATS[i].edge),
				best = Math.min(...seen.map((s) => s[1]));
			for (const [i, a] of seen) if (a < best + BLEND) out.add(i);
		}
	return [...out].sort();
}
/** 温度（℃）→ 雲の冷たさ（度）：その緯度の地表の目安より 8 度低い温度から、さらに何度冷たいか。0＝雲なし。濃さ（shaders.ts の thickness）と、雲の頂の高さは、ここから出す */
export const coldness = (t: number, lat: number): number => Math.max(20 - 0.45 * Math.abs(lat) - t, 0);

type Pixels = Uint8ClampedArray;
export type ToHeat = (px: Pixels, w: number, h: number) => Float32Array;
/** GIBS の色 → ℃（NaN＝写っていない）。灰色は暖かい側と冷たい側の両方に在る：濃い方は、冷たい色の隣に在る時だけ冷たい側と見る */
export function paletteOf(xml: string): ToHeat {
	const warm: [number, number][] = [],
		cold: [number, number][] = [],
		all: number[][] = [];
	for (const m of xml.matchAll(/rgb="(\d+),(\d+),(\d+)" transparent="false"[^>]*?sourceValue="([^"]*)"/g)) {
		const [r, g, b] = [+m[1], +m[2], +m[3]],
			n = m[4].match(/-?[\d.]+/g)!.map(Number),
			t = n.length > 1 ? (n[0] + n[1]) / 2 : n[0];
		all.push([r, g, b, t]);
		if (r === g && g === b) (t > -30 ? warm : cold).push([r, t]);
	}
	if (warm.length < 50 || all.length < 150) throw new Error("the colour table of GIBS cannot be read");
	warm.sort((a, b) => a[0] - b[0]);
	const most = warm.at(-1)![0],
		hot = new Float32Array(256),
		icy = new Float32Array(256);
	for (let v = 0, j = 0; v < 256; v++) {
		while (j < warm.length - 2 && warm[j + 1][0] < v) j++;
		const [g0, t0] = warm[j],
			[g1, t1] = warm[j + 1];
		hot[v] = t0 + (t1 - t0) * clamp((v - g0) / Math.max(g1 - g0, 1), 0, 1);
		icy[v] = cold.reduce((a, b) => (Math.abs(b[0] - v) < Math.abs(a[0] - v) ? b : a), [1e9, hot[v]])[1];
	}
	const exact = new Map(all.map(([r, g, b, t]) => [(r << 16) | (g << 8) | b, t]));
	/** 表に無い色（縮めた時に、隣の画素と混ざった色）は、温度の並びで隣り合う 2 色を結ぶ線の、一番近い所と見る。一番近い色を選ぶと、暖かい灰色と水色の間が −90 ℃ の桃色に化ける */
	const mixed = new Map<number, number>(),
		lines = all
			.slice(1)
			.map((b, i) => [all[i], b])
			.filter(([a, b]) => a[0] !== a[1] || a[1] !== a[2] || b[0] !== b[1] || b[1] !== b[2]);
	const find = (key: number): number => {
		const got = mixed.get(key);
		if (got !== undefined) return got;
		const c = [key >> 16, (key >> 8) & 255, key & 255];
		let best = Infinity,
			t = 0;
		for (const [a, b] of lines) {
			const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
				k = clamp((d[0] * (c[0] - a[0]) + d[1] * (c[1] - a[1]) + d[2] * (c[2] - a[2])) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2), 0, 1),
				off = (a[0] + k * d[0] - c[0]) ** 2 + (a[1] + k * d[1] - c[1]) ** 2 + (a[2] + k * d[2] - c[2]) ** 2;
			if (off < best) {
				best = off;
				t = a[3] + k * (b[3] - a[3]);
			}
		}
		mixed.set(key, t);
		return t;
	};
	return (px, w, h) => {
		const out = new Float32Array(w * h).fill(NaN),
			key = (p: number) => (px[p] << 16) | (px[p + 1] << 8) | px[p + 2],
			grey = (p: number) => px[p] === px[p + 1] && px[p] === px[p + 2],
			odd: number[] = [],
			greys: number[] = [];
		const around = (i: number, f: (t: number) => void): void => {
			const x = i % w,
				y = (i - x) / w;
			for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++)
				for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) if (sure[yy * w + xx]) f(out[yy * w + xx]);
		};
		const sure = new Uint8Array(w * h);
		for (let i = 0; i < out.length; i++) {
			const p = i * 4;
			if (px[p + 3] < 128) continue;
			if (grey(p)) greys.push(i);
			else {
				const t = exact.get(key(p));
				if (t === undefined) odd.push(i);
				else {
					out[i] = t;
					sure[i] = 1;
				}
			}
		}
		const ice = new Set(
			greys.filter((i) => {
				if (px[i * 4] > most) return true;
				let by = false;
				around(i, (t) => {
					by ||= t < -60;
				});
				return by;
			}),
		);
		// 冷たい側の灰色が何画素も続く所（とても高い雲の芯）は、中ほどが色に触れない：灰色の塊ごとに、まわりの色がほとんど冷たければ、塊ごと冷たい側と見る
		const seen = new Uint8Array(w * h);
		for (const from of greys) {
			if (seen[from] || ice.has(from)) continue;
			const lump = [from];
			let cold = 0,
				other = 0;
			seen[from] = 1;
			for (let k = 0; k < lump.length; k++) {
				const i = lump[k],
					x = i % w;
				for (const n of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
					if (n < 0 || n >= out.length || seen[n] || px[n * 4 + 3] < 128) continue;
					if (ice.has(n)) cold++;
					else if (grey(n * 4)) {
						seen[n] = 1;
						lump.push(n);
					} else if ((sure[n] ? out[n] : find(key(n * 4))) < -60) cold++;
					else other++;
				}
			}
			if (cold > 3 * other) for (const i of lump) ice.add(i);
		}
		for (const i of greys) {
			out[i] = ice.has(i) ? icy[px[i * 4]] : hot[px[i * 4]];
			sure[i] = 1;
		}
		// 混ざった色は、隣の確かな温度の間に収める（離れた 2 色の混ざりは、間の別の色に見える）
		for (const i of odd) {
			let lo = Infinity,
				hi = -Infinity;
			around(i, (t) => {
				lo = Math.min(lo, t);
				hi = Math.max(hi, t);
			});
			const t = find(key(i * 4));
			out[i] = lo <= hi ? clamp(t, lo, hi) : t;
		}
		return calm(out, w, h);
	};
}
/** 1 画素だけ飛び抜けた温度（混ざった色がたまたま表に在る色になった物）を、まわりの 8 画素の範囲に収める */
export function calm(t: Float32Array, w: number, h: number): Float32Array {
	const out = t.slice();
	for (let y = 1; y < h - 1; y++)
		for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
			const v = t[i];
			let lo = Infinity,
				hi = -Infinity;
			for (let yy = -w; yy <= w; yy += w)
				for (let xx = -1; xx <= 1; xx++)
					if (yy || xx) {
						const n = t[i + yy + xx];
						if (n < lo) lo = n;
						if (n > hi) hi = n;
					}
			if (v < lo) out[i] = lo;
			else if (v > hi && hi > -Infinity) out[i] = hi;
		}
	return out;
}
/** EUMETView の灰色 → ℃：灰色 = 262.95 − 28.84 × 放射輝度（10.8 µm。v2 が GIBS の温度と突き合わせて決めた式） */
const GREY = Float32Array.from(
	{ length: 256 },
	(_, g) => 1.4387752e-2 / (10.8e-6 * Math.log(1 + 1.191042e-16 / (10.8e-6 ** 5 * Math.max((262.95 - g) / 28.84, 0.05) * 1e6))) - 273.15,
);
export const greyHeat: ToHeat = (px, w, h) =>
	Float32Array.from({ length: w * h }, (_, i) => (px[i * 4 + 3] >= 128 ? GREY[px[i * 4]] : NaN));

/** 温度の絵を重ねて、雲の冷たさの絵（1 バイト＝1 / COLD 度）にする。見える縁に近い衛星ほど軽くし、どの衛星からも縁の所は薄めて消す（縁の角度は衛星ごとに違う＝一番近い 1 機の縁だけで決めると、境に段が付く） */
export function blend(row: number, col: number, pics: { sat: Sat; heat: Float32Array }[]): Uint8Array {
	const out = new Uint8Array(TILE * TILE),
		step = SPAN / TILE,
		cosLon = pics.map(({ sat }) =>
			Float32Array.from({ length: TILE }, (_, x) => Math.cos((-180 + col * SPAN + (x + 0.5) * step - sat.lon) * D2R)),
		),
		far = pics.map(() => 0);
	for (let y = 0, i = 0; y < TILE; y++) {
		const lat = 90 - row * SPAN - (y + 0.5) * step,
			c = Math.cos(lat * D2R);
		for (let x = 0; x < TILE; x++, i++) {
			let best = Infinity,
				seen = 0,
				sum = 0,
				heat = 0;
			for (let k = 0; k < pics.length; k++) {
				const a = Number.isNaN(pics[k].heat[i]) ? 999 : Math.acos(c * cosLon[k][x]) / D2R;
				far[k] = a < pics[k].sat.edge ? a : 999;
				if (far[k] < best) best = far[k];
			}
			if (best === 999) continue;
			for (let k = 0; k < pics.length; k++) {
				const near = smoothstep(0, 6, pics[k].sat.edge - far[k]),
					w = near * (1 - (far[k] - best) / BLEND);
				if (w > 0) {
					seen = Math.max(seen, near);
					sum += w;
					heat += w * pics[k].heat[i];
				}
			}
			if (seen) out[i] = Math.min(Math.round(coldness(heat / sum, lat) * seen * COLD), 255);
		}
	}
	return out;
}
/** 半分ずつに縮めた写し（1 画素まで） */
export function halves(top: Uint8Array): Uint8Array[] {
	const out = [top];
	for (let n = Math.sqrt(top.length) / 2; n >= 1; n /= 2) {
		const a = out.at(-1)!,
			b = new Uint8Array(n * n),
			w = n * 2;
		for (let y = 0; y < n; y++)
			for (let x = 0; x < n; x++) {
				const p = y * 2 * w + x * 2;
				b[y * n + x] = (a[p] + a[p + 1] + a[p + w] + a[p + w + 1] + 2) >> 2;
			}
		out.push(b);
	}
	return out;
}
