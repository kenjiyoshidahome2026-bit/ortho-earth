// 六角形（H3）ごとの人口の読み手。置き形は v2 の apps/hex/hex-pop.ts：
//   "H3P1" | u8 段 | u8 親の段 | u16 0 | u32 親の数 | u32 全部の数、親ごとに { u32 上, u32 下（親の番号）, u32 子の数 }、子の位置 u16（4 バイト境界まで 0）、人口 u32
// 置いてあるのは段 4（全球）と段 6（段 1 の親ごと）。段 2・3 は 4 から、5 は 6 から足し上げる。
import { cellArea, cellToLatLng, cellToParent, childPosToCell, gridDisk, latLngToCell, splitLongToH3Index } from "h3-js";
import { gunzip } from "../../src/mercator.ts";

const RAD = Math.PI / 180,
	/** 地球の半径（km） */ R = 6371.0088;
/** 六角の平均の辺の長さ（m）。段 0〜6 */
export const EDGE = [1281256, 483057, 182513, 68979.2, 26071.8, 9854.1, 3724.5];

export interface Level {
	cells: string[];
	pop: ArrayLike<number>;
	lat: Float32Array;
	lon: Float32Array;
}
export interface Cell {
	id: string;
	pop: number;
	/** km² */ area: number;
}
export function decode(b: Uint8Array): { res: number; cells: string[]; pop: Uint32Array } {
	const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
	if (b.length < 16 || v.getUint32(0, true) !== 0x31503348) throw new Error("not an H3P1 file");
	const res = v.getUint8(4),
		groups = v.getUint32(8, true),
		n = v.getUint32(12, true),
		at = 16 + groups * 12,
		popAt = at + ((n * 2 + 3) & ~3);
	if (popAt + n * 4 > b.length) throw new Error("H3P1 file is cut short");
	const cells: string[] = [],
		pop = new Uint32Array(n);
	for (let g = 0; g < groups; g++) {
		const o = 16 + g * 12,
			parent = splitLongToH3Index(v.getUint32(o + 4, true), v.getUint32(o, true));
		for (let k = v.getUint32(o + 8, true); k > 0; k--) {
			const i = cells.length;
			cells.push(childPosToCell(v.getUint16(at + i * 2, true), parent, res));
			pop[i] = v.getUint32(popAt + i * 4, true);
		}
	}
	return { res, cells, pop };
}
/** 親の段へ足し上げる */
export function sumUp(cells: string[], pop: ArrayLike<number>, res: number): Map<string, number> {
	const out = new Map<string, number>();
	cells.forEach((c, i) => {
		const p = cellToParent(c, res);
		out.set(p, (out.get(p) ?? 0) + pop[i]);
	});
	return out;
}
/** 一辺が約 6 px に見える段（zoom は 256 px の世界） */
export function levelAt(zoom: number, top: number): number {
	const want = (6 * 156543.03) / 2 ** zoom,
		off = (r: number): number => Math.abs(Math.log(EDGE[r] / want));
	let best = 3;
	for (let r = 4; r <= top; r++) if (off(r) < off(best)) best = r;
	return best;
}
/** 2 点の角距離（ラジアン） */
export const apart = (la: number, lo: number, lb: number, mo: number): number =>
	2 *
	Math.asin(
		Math.min(
			1,
			Math.sqrt(
				Math.sin(((lb - la) * RAD) / 2) ** 2 + Math.cos(la * RAD) * Math.cos(lb * RAD) * Math.sin(((mo - lo) * RAD) / 2) ** 2,
			),
		),
	);
function placed(cells: string[], pop: ArrayLike<number>): Level {
	const lat = new Float32Array(cells.length),
		lon = new Float32Array(cells.length);
	cells.forEach((c, i) => ([lat[i], lon[i]] = cellToLatLng(c)));
	return { cells, pop, lat, lon };
}

export class Population {
	total = 0;
	count = 0;
	/** 読める一番細かい段 */ top = 4;
	private base: string;
	private wide = new Map<number, Level>();
	private index: Record<string, number> = {};
	private fine = new Map<string, Promise<Level>>();
	constructor(base: string) {
		this.base = base;
	}
	async open(): Promise<void> {
		const [w, index] = await Promise.all([
			this.read("r4.h3p.gz"),
			fetch(`${this.base}r6/index.json`)
				.then((r) => (r.ok ? r.json() : null))
				.catch(() => null),
		]);
		this.total = w.pop.reduce((a, b) => a + b, 0);
		this.count = w.cells.length;
		this.wide.set(4, placed(w.cells, w.pop));
		const up = sumUp(w.cells, w.pop, 3);
		this.wide.set(3, placed([...up.keys()], [...up.values()]));
		if (index?.parents) {
			this.index = index.parents;
			this.top = 6;
		}
	}
	private async read(file: string): Promise<ReturnType<typeof decode>> {
		const r = await fetch(this.base + file, { credentials: "omit" });
		if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
		return decode(await gunzip(new Uint8Array(await r.arrayBuffer())));
	}
	private part(parent: string): Promise<Level> {
		let p = this.fine.get(parent);
		if (!p) {
			p = this.read(`r6/${parent}.h3p.gz`).then((d) => placed(d.cells, d.pop));
			this.fine.set(parent, p);
			// 失敗は覚えない＝次に来た時に読み直す
			p.catch(() => this.fine.delete(parent));
		}
		return p;
	}
	/** 視点の周り（cap ラジアン）の、その段の六角形 */
	async around(res: number, lat: number, lon: number, cap: number): Promise<Cell[]> {
		let found = new Map<string, number>();
		const take = (l: Level): void => {
			for (let i = 0; i < l.cells.length; i++)
				if (res <= 3 || apart(lat, lon, l.lat[i], l.lon[i]) < cap) found.set(l.cells[i], l.pop[i]);
		};
		if (res <= 4) take(this.wide.get(res)!);
		else {
			const near = Math.min(6, Math.ceil((cap * R) / ((EDGE[1] / 1000) * 1.5)) + 1),
				parents = gridDisk(latLngToCell(lat, lon, 1), near).filter(
					(p) => this.index[p] && apart(lat, lon, ...(cellToLatLng(p) as [number, number])) < cap + 700 / R,
				);
			for (const r of await Promise.allSettled(parents.map((p) => this.part(p)))) if (r.status === "fulfilled") take(r.value);
			if (res === 5) found = sumUp([...found.keys()], [...found.values()], 5);
		}
		return [...found].map(([id, pop]) => ({ id, pop, area: cellArea(id, "km2") }));
	}
}
