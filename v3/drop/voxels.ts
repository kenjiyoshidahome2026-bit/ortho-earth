// 開いた格子データ 1 つを地図に置く（頁の側）。時刻の付いた物は、地図の時計に合わせてコマを替える。押すと、そこの値を札に出す。
import { sayIn } from "../kit/say.ts";
import { along, len, sub } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { rayAt } from "../src/camera.ts";
import type { Eye } from "../src/camera.ts";
import type { Speck } from "../src/gpu.ts";
import type { Globe, Swarm } from "../src/globe.ts";
import type { Feature } from "../src/overlay.ts";
import { toLonLat } from "../src/math.ts";
import { cellOf, cellSize } from "./grid.ts";
import type { Grid, Look, M9 } from "./grid.ts";
import type { GridMesh, GridVeil } from "./grid-draw.ts";
import type { Timed } from "./track.ts";

/** 時刻 ms に見せるコマ：その時刻までの最後（前なら最初） */
export const frameAt = (times: number[] | null, ms: number): number => {
	if (!times) return 0;
	let a = 0,
		b = times.length;
	while (a < b) {
		const m = (a + b) >> 1;
		if (times[m] <= ms) a = m + 1;
		else b = m;
	}
	return Math.max(0, a - 1);
};
/** 時計の棒に渡す形：全部を 20 秒ほどで見せる */
export function clockOf(g: Grid): Timed | null {
	const t = g.times;
	if (!t) return null;
	const end = t[t.length - 1] + (t[t.length - 1] - t[t.length - 2]);
	return {
		name: g.name,
		tracks: [],
		stills: [],
		arcs: [],
		when: null,
		bounds: g.bounds,
		high: 0,
		clock: { start: t[0], end, current: t[0], rate: (end - t[0]) / 20000, loop: true },
	};
}
/** 目から向き d へ、限り far（m）まで進み、霧なら一番効いている升、升と面なら最初に当たる升。null＝何も無い */
export function strike(
	g: Grid,
	frame: number,
	look: Look,
	inv: M9 | null,
	eye: V3,
	d: V3,
	far: number,
): { cell: V3; at: V3; value: number | null } | null {
	const o = sub(eye, g.center),
		b = o[0] * d[0] + o[1] * d[1] + o[2] * d[2],
		q = b * b - len(o) ** 2 + g.r ** 2;
	if (q <= 0) return null;
	const from = Math.max(0, -b - Math.sqrt(q)),
		to = Math.min(far, -b + Math.sqrt(q)),
		small = Math.min(...cellSize(g.place, g.dims)) / 2,
		step = Math.max(small, (to - from) / 20000),
		[nx, ny, nz] = g.dims,
		a = g.frames[frame],
		c = look.clip ?? [0, 1, 0, 1, 0, 1],
		[lo, hi] = g.range,
		least = look.least === null ? (look.mode === "iso" ? 0.5 : 0) : (look.least - lo) / (hi - lo);
	let best: ReturnType<typeof strike> = null,
		most = 0,
		clear = 1;
	for (let t = from + step / 2; t < to; t += step) {
		const at = along(eye, d, t),
			k = cellOf(g.place, g.dims, inv, at).map(Math.floor) as V3;
		if (k.some((v, i) => v < c[2 * i] * g.dims[i] || v >= c[2 * i + 1] * g.dims[i])) continue;
		const i = k[0] + nx * (k[1] + ny * k[2]),
			raw = g.rgba ? a[4 * i + 3] : a[i];
		if (!raw) continue;
		const v = g.rgba ? raw / 255 : (raw - 1) / 254;
		if (v < least) continue;
		const hit = { cell: k, at, value: g.rgba ? null : lo + v * (hi - lo) };
		if (look.mode !== "volume" || nz === 1) return hit;
		const own = clear * v;
		clear *= 1 - Math.min(0.99, v * 0.35);
		if (own > most) {
			most = own;
			best = hit;
		}
		if (clear < 0.05) break;
	}
	return best;
}
/** 画面の点に在る値の札 */
export function hitGrid(globe: Globe, eye: Eye, list: GridMesh[], look: Look, x: number, y: number, lang: string): Feature | null {
	const p = globe.unproject(x, y),
		far = p ? len(sub(globe.place([p[0], p[1]], globe.heightAt([p[0], p[1]]) ?? 0), eye.pos)) : Infinity,
		d = rayAt(eye, x, y),
		l = list
			.flatMap((m) => {
				const h = strike(m.grid, m.frame, look, m.inv, eye.pos, d, far);
				return h ? [{ g: m.grid, h, frame: m.frame, away: len(sub(h.at, eye.pos)) }] : [];
			})
			.sort((a, b) => a.away - b.away)[0];
	if (!l) return null;
	const { g, h, frame } = l,
		[lon, lat, up] = toLonLat(h.at),
		say = sayIn(lang),
		n = (v: number, d: number): string => v.toLocaleString(lang, { maximumFractionDigits: d }),
		digits = Math.max(0, Math.min(6, 2 - Math.floor(Math.log10(g.range[1] - g.range[0])))),
		t = g.times?.[frame];
	return {
		from: g.name,
		title: g.what,
		shapes: [],
		props: {
			...(h.value !== null && { [say("Value")]: `${n(h.value, digits)}${g.units && " " + g.units}` }),
			...(g.dims[2] > 1 && { [say("Height")]: `${n(up, 0)} m` }),
			[say("Latitude, longitude")]: `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
			...(t !== undefined && { [say("Time")]: new Date(t).toLocaleString(lang) }),
		},
	};
}
export class Voxels implements Swarm {
	readonly veil: GridVeil;
	readonly busy = false;
	readonly credit: string | undefined;
	readonly grid: Grid;
	private globe: Globe;
	private mesh: GridMesh;
	private eye: Eye | null = null;
	private off: () => void;
	private lang: string;
	constructor(globe: Globe, veil: GridVeil, grid: Grid, lang: string) {
		this.globe = globe;
		this.veil = veil;
		this.grid = grid;
		this.lang = lang;
		this.credit = grid.credit;
		this.mesh = veil.add(grid);
		veil.shown = [this.mesh];
		this.off = globe.on("frame", () => {
			if (frameAt(grid.times, globe.time) !== this.mesh.frame) globe.redraw();
		});
	}
	pick(eye: Eye): Speck[] {
		this.eye = eye;
		this.veil.show(this.mesh, frameAt(this.grid.times, this.globe.time));
		return [];
	}
	/** 見せ方を替える */
	set mode(m: Look["mode"]) {
		this.veil.look = { ...this.veil.look, mode: m };
		this.globe.redraw();
	}
	get mode(): Look["mode"] {
		return this.veil.look.mode;
	}
	hit(x: number, y: number): Feature | null {
		return this.eye && hitGrid(this.globe, this.eye, [this.mesh], this.veil.look, x, y, this.lang);
	}
	destroy(): void {
		this.off();
		this.veil.destroy();
	}
}
