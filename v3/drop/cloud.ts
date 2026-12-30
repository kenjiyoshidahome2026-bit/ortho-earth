// 点群（LAS・LAZ・COPC）を読む（worker の中）。COPC は要る節だけを範囲で読み、普通の LAS/LAZ は丸ごと読んで八分木を作る（octree.ts）。どちらも、節ごとに「真ん中からの差 3 つ（m）＋色」の並びにして渡す。
import { openSource } from "geopbf/cog/source";
import type { Source } from "geopbf/cog/source";
import { copcChunks, readChunks } from "geopbf/cog/chunks";
import {
	geoKeysEpsg,
	hasRgb,
	listVlrs,
	nodeBounds,
	parseCopcInfo,
	parseHeader,
	parseHierarchyPage,
	readRecords,
	readRecordsRaw,
	rgbMax,
} from "@ortho-earth/tile-formats/las";
import type { CopcInfo, CopcNode, CopcPage, LasHeader, NodeKey } from "@ortho-earth/tile-formats/las";
import { ecef } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { crsOf } from "./crs.ts";
import type { Crs } from "./crs.ts";
import { octree } from "./octree.ts";
import type { Points, Tree } from "./octree.ts";
import { isZip, pointsIn } from "./unzip.ts";

/** 1 点の大きさ（byte） */
export const POINT = 16;
/** 丸ごと読む上限：点の数と、URL の大きさ（v2 と同じ） */
const MOST = 20e6,
	MOST_URL = 500 << 20;
export const PAINTS = ["rgb", "height", "class", "intensity"] as const;
export type Paint = (typeof PAINTS)[number];
/** 八分木の節。c・r＝囲む球（地球の中心から・m）・gap＝点の間隔（m） */
export interface Node {
	key: NodeKey;
	offset: number;
	byteSize: number;
	count: number;
	c: V3;
	r: number;
	gap: number;
}
export interface Page {
	nodes: Node[];
	pages: CopcPage[];
}
/** ground＝高さが標高でないので、地面に合わせる・guess＝推した平面直角の系 */
export interface CloudInfo {
	name: string;
	count: number;
	bounds: [number, number, number, number];
	ground: boolean;
	paint: Paint;
	guess?: number;
}
/** ground＝地面の見本 [経度, 緯度, 高さ] の並び */
export interface Specks {
	data: ArrayBuffer;
	count: number;
	center: V3;
	ground: Float64Array | null;
}
/** crs＝座標系の指定・paint＝色の付け方・near＝見ている所 */
export interface CloudWish {
	crs: string | null;
	paint: string | null;
	near: [number, number];
}
interface Columns {
	x: ArrayLike<number>;
	y: ArrayLike<number>;
	z: ArrayLike<number>;
	intensity: Uint16Array;
	kind: Uint8Array;
	rgb: ArrayLike<number> | null;
	/** rgb を 8 bit にするずらし */ shift: number;
}

/** 分類の色（ASPRS。v2 と同じ） */
const KINDS: Record<number, number[]> = {
	2: [161, 120, 77],
	3: [158, 214, 115],
	4: [89, 179, 77],
	5: [33, 128, 46],
	6: [230, 89, 64],
	7: [217, 51, 217],
	9: [51, 115, 230],
	10: [115, 89, 140],
	11: [140, 140, 148],
	17: [242, 166, 51],
	18: [217, 51, 217],
};
const RAMP = [
	[43, 89, 191],
	[51, 166, 89],
	[242, 217, 64],
	[204, 56, 38],
];
/** 高さの色：青 → 緑 → 黄 → 赤（v2 と同じ） */
export function heightColor(t: number): number[] {
	const v = Math.min(1, Math.max(0, t)) * 3,
		i = Math.min(2, Math.floor(v));
	return RAMP[i].map((a, k) => Math.round(a + (RAMP[i + 1][k] - a) * (v - i)));
}

/** 節の点を地球に置く。節の中では「元の座標 → 地球の中心からの座標」を二次式で近似し、ずれが 1 cm を超える広い節だけ 1 点ずつ計算する（v2 と同じ） */
export function place(
	p: Pick<Columns, "x" | "y" | "z">,
	n: number,
	b: ArrayLike<number>,
	at: (x: number, y: number, z: number) => V3,
	put: (i: number, x: number, y: number, z: number) => void,
): V3 {
	const c = [0, 1, 2].map((i) => (b[i] + b[i + 3]) / 2),
		h = [0, 1, 2].map((i) => (b[i + 3] - b[i]) / 2),
		e = h.map((v) => v / 2 || 1),
		o = at(c[0], c[1], c[2]);
	const go = (...s: number[]): V3 => {
			const q = at(c[0] + s[0] * e[0], c[1] + s[1] * e[1], c[2] + s[2] * e[2]);
			return [q[0] - o[0], q[1] - o[1], q[2] - o[2]];
		},
		axis = (i: number, s: number, j = i, t = s): number[] => {
			const v = [0, 0, 0];
			v[j] = t;
			v[i] = s;
			return v;
		};
	const up = [0, 1, 2].map((i) => go(...axis(i, 1))),
		down = [0, 1, 2].map((i) => go(...axis(i, -1))),
		mixed = [
			[0, 1],
			[0, 2],
			[1, 2],
		].map(([i, j]) => {
			const q = [
				[1, 1],
				[1, -1],
				[-1, 1],
				[-1, -1],
			].map(([s, t]) => go(...axis(i, s, j, t)));
			return [0, 1, 2].map((k) => (q[0][k] - q[1][k] - q[2][k] + q[3][k]) / 4 / (e[i] * e[j]));
		});
	const L = [0, 1, 2].flatMap((k) => [0, 1, 2].map((i) => (up[i][k] - down[i][k]) / 2 / e[i])),
		Q = [0, 1, 2].flatMap((k) => [...[0, 1, 2].map((i) => (up[i][k] + down[i][k]) / 2 / e[i] ** 2), ...mixed.map((m) => m[k])]);
	const near = (x: number, y: number, z: number, k: number): number => {
		const l = k * 3,
			q = k * 6;
		return (
			L[l] * x +
			L[l + 1] * y +
			L[l + 2] * z +
			Q[q] * x * x +
			Q[q + 1] * y * y +
			Q[q + 2] * z * z +
			Q[q + 3] * x * y +
			Q[q + 4] * x * z +
			Q[q + 5] * y * z
		);
	};
	let off = 0;
	for (const s of [-2, 0, 2])
		for (const t of [-2, 0, 2])
			for (const u of [-2, 0, 2]) {
				const q = go(s, t, u);
				for (let k = 0; k < 3; k++) off = Math.max(off, Math.abs(q[k] - near(s * e[0], t * e[1], u * e[2], k)));
			}
	if (off <= 0.01)
		for (let i = 0; i < n; i++) {
			const x = p.x[i] - c[0],
				y = p.y[i] - c[1],
				z = p.z[i] - c[2];
			put(i, near(x, y, z, 0), near(x, y, z, 1), near(x, y, z, 2));
		}
	else
		for (let i = 0; i < n; i++) {
			const q = at(p.x[i], p.y[i], p.z[i]);
			put(i, q[0] - o[0], q[1] - o[1], q[2] - o[2]);
		}
	return o;
}

export class Cloud {
	info: CloudInfo;
	root: Page;
	private src: Source;
	private head: LasHeader;
	private crs: Crs;
	private cube: CopcInfo;
	private range: [number, number];
	private whole: { points: Points; order: Uint32Array } | null;
	private shift = -1;
	private constructor(o: {
		src: Source;
		head: LasHeader;
		crs: Crs;
		cube: CopcInfo;
		whole: { points: Points; tree: Tree } | null;
		name: string;
		paint: Paint;
		min: number[];
		max: number[];
		first: { nodes: CopcNode[]; pages: CopcPage[] };
	}) {
		const { head, crs, whole, min, max } = o;
		this.src = o.src;
		this.head = head;
		this.crs = crs;
		this.cube = o.cube;
		this.whole = whole && { points: whole.points, order: whole.tree.order };
		this.range = [min[2], max[2]];
		const ends = [
				[min[0], min[1]],
				[max[0], min[1]],
				[max[0], max[1]],
				[min[0], max[1]],
			].map((p) => crs.ll(p)),
			lon = ends.map((p) => p[0]),
			lat = ends.map((p) => p[1]);
		if (![...lon, ...lat].every(Number.isFinite)) throw new Error("the points are outside the coordinate system");
		this.info = {
			name: o.name,
			count: whole ? whole.points.n : head.pointCount,
			bounds: [Math.min(...lon), Math.min(...lat), Math.max(...lon), Math.max(...lat)],
			ground: crs.ground,
			paint: o.paint,
			guess: crs.guess,
		};
		this.root = this.page(o.first);
	}
	static async open(from: File | string, wish: CloudWish, progress: (share: number) => void): Promise<Cloud> {
		let src = await openSource(from, { headerBytes: 65536 }),
			name = typeof from === "string" ? decodeURIComponent(new URL(from).pathname.split("/").pop() || from) : from.name,
			local = typeof from !== "string";
		if (isZip(src.head)) {
			const f = await pointsIn(src, progress);
			if (!f) throw new Error("no LAS or LAZ in the ZIP");
			src = await openSource(f, { headerBytes: 65536 });
			name = f.name;
			local = true;
		}
		let bytes = src.head;
		const head = parseHeader(bytes);
		if (head.pointOffset > bytes.length) bytes = await src.read(0, head.pointOffset);
		const list = listVlrs(bytes, head.headerSize, head.vlrCount),
			text = (b: Uint8Array): string => new TextDecoder().decode(b).replace(/\0[^]*$/, ""),
			is = (user: string, id: number) => (v: { userId: string; recordId: number }) => v.userId === user && v.recordId === id;
		const ci = list.find(is("copc", 1)),
			w = list.find(is("LASF_Projection", 2112)),
			keys = list.find(is("LASF_Projection", 34735));
		let wkt = w ? text(bytes.subarray(w.offset, w.offset + w.length)) : null;
		if (!wkt && head.evlrCount && src.size) {
			const tail = await src.read(head.evlrOffset, Math.min(src.size - head.evlrOffset, 1 << 20)),
				v = listVlrs(tail, 0, head.evlrCount, true).find(is("LASF_Projection", 2112));
			if (v) wkt = text(tail.subarray(v.offset, v.offset + v.length));
		}
		const epsg = keys ? geoKeysEpsg(bytes, keys.offset, keys.length) : null,
			crsFor = (min: number[], max: number[]): Crs =>
				crsOf({
					given: wish.crs,
					wkt,
					epsg: epsg?.horizontal,
					level: !!epsg?.vertical,
					center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2],
					near: wish.near,
				});
		const asked = PAINTS.find((p) => p === wish.paint),
			paint = asked && (asked !== "rgb" || hasRgb(head.format)) ? asked : hasRgb(head.format) ? "rgb" : "height";
		if (ci) {
			const cube = parseCopcInfo(bytes, ci.offset),
				{ min, max } = head,
				crs = crsFor(min, max);
			return new Cloud({
				src,
				head,
				crs,
				cube,
				whole: null,
				name,
				paint,
				min,
				max,
				first: parseHierarchyPage(await src.read(cube.rootHierOffset, cube.rootHierSize)),
			});
		}
		if (head.pointCount > MOST || (!local && (src.size ?? head.pointCount * head.recordLength) > MOST_URL))
			throw new Error(`too many points (${head.pointCount})`);
		if (wish.crs || wkt || epsg?.horizontal) crsFor(head.min, head.max); // 読めない座標系は、点を読む前に断る
		const points = await all(
				src,
				head,
				list.some((v) => v.userId === "laszip encoded"),
				progress,
			),
			{ min, max } = points,
			crs = crsFor(min, max),
			tree = octree(points);
		return new Cloud({
			src,
			head,
			crs,
			cube: { center: tree.center as V3, halfsize: tree.half, spacing: tree.spacing } as CopcInfo,
			whole: { points, tree },
			name,
			paint,
			min,
			max,
			first: { nodes: tree.nodes.map((t) => ({ key: t.key, offset: t.start, byteSize: 0, pointCount: t.count })), pages: [] },
		});
	}
	private at = (x: number, y: number, z: number): V3 => {
		const p = this.crs.ll([x, y]);
		return ecef(p[0], p[1], z * this.crs.unit);
	};
	private page({ nodes, pages }: { nodes: CopcNode[]; pages: CopcPage[] }): Page {
		const m = this.crs.lonlat ? 111320 : this.crs.unit; // 元の座標の 1 が何 m か
		return {
			pages,
			nodes: nodes.map((n) => {
				const b = nodeBounds(this.cube, n.key);
				return {
					key: n.key,
					offset: n.offset,
					byteSize: n.byteSize,
					count: n.pointCount,
					c: this.at((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2),
					r: Math.hypot((b[3] - b[0]) * m, (b[4] - b[1]) * m, (b[5] - b[2]) * this.crs.unit) / 2,
					gap: (this.cube.spacing / 2 ** n.key[0]) * m,
				};
			}),
		};
	}
	async more(p: CopcPage): Promise<Page> {
		return this.page(parseHierarchyPage(await this.src.read(p.offset, p.byteSize)));
	}
	private async columns(q: Node, signal: AbortSignal): Promise<Columns> {
		const { head, whole } = this,
			n = q.count;
		if (whole) {
			const { points: p, order } = whole,
				x = new Float64Array(n),
				y = new Float64Array(n),
				z = new Float64Array(n),
				intensity = new Uint16Array(n),
				kind = new Uint8Array(n),
				rgb = p.rgb && new Uint8Array(n * 3),
				[sx, sy, sz] = p.scale,
				[ox, oy, oz] = p.offset;
			for (let i = 0; i < n; i++) {
				const k = order[q.offset + i];
				x[i] = p.X[k] * sx + ox;
				y[i] = p.Y[k] * sy + oy;
				z[i] = p.Z[k] * sz + oz;
				intensity[i] = p.intensity[k];
				kind[i] = p.kind[k];
				if (rgb) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = p.rgb![k * 3 + c];
			}
			return { x, y, z, intensity, kind, rgb, shift: 0 };
		}
		const [[bytes], { laz, decodeLazChunk }] = await Promise.all([
			readChunks(this.src, copcChunks.resolve([{ ...q, pointCount: n }]), signal),
			import("./laz.ts"),
		]);
		if (!bytes) throw new Error("an empty part of the file");
		const r = readRecords(
			decodeLazChunk(await laz(), bytes, { format: head.format, recordLength: head.recordLength, count: n }),
			n,
			head,
		);
		if (r.rgb && this.shift < 0) this.shift = r.rgb.some((v) => v > 255) ? 8 : 0; // 16 bit が作法だが、8 bit のまま書く物もある
		return { ...r, kind: r.classification, shift: Math.max(0, this.shift) };
	}
	async node(q: Node, signal: AbortSignal): Promise<Specks> {
		const n = q.count,
			p = await this.columns(q, signal),
			data = new ArrayBuffer(n * POINT),
			f = new Float32Array(data),
			u = new Uint8Array(data),
			{ paint } = this.info,
			[low, high] = this.range;
		const center = place(p, n, nodeBounds(this.cube, q.key), this.at, (i, x, y, z) => {
			f[i * 4] = x;
			f[i * 4 + 1] = y;
			f[i * 4 + 2] = z;
		});
		for (let i = 0; i < n; i++) {
			const o = i * POINT + 12;
			u[o + 3] = 255;
			if (paint === "rgb") {
				for (let c = 0; c < 3; c++) u[o + c] = p.rgb![i * 3 + c] >> p.shift;
				continue;
			}
			u.set(
				paint === "class"
					? (KINDS[p.kind[i]] ?? [184, 184, 184])
					: paint === "intensity"
						? new Array<number>(3).fill(p.intensity[i] >> 8)
						: heightColor((p.z[i] - low) / (high - low || 1)),
				o,
			);
		}
		return { data, count: n, center, ground: this.crs.ground ? this.sample(p, n) : null };
	}
	/** 地面の点（分類 2。無ければ全部）から 24 点 */
	private sample(p: Columns, n: number): Float64Array {
		let own = 0;
		for (let i = 0; i < n; i++) own += +(p.kind[i] === 2);
		const step = Math.max(1, Math.floor((own || n) / 24)),
			out: number[] = [];
		for (let i = 0, k = 0; i < n && out.length < 72; i++) {
			if ((own && p.kind[i] !== 2) || k++ % step) continue;
			const g = this.crs.ll([p.x[i], p.y[i]]);
			out.push(g[0], g[1], p.z[i] * this.crs.unit);
		}
		return new Float64Array(out);
	}
}
/** 普通の LAS/LAZ の全部の点 */
async function all(src: Source, head: LasHeader, packed: boolean, progress: (share: number) => void): Promise<Points> {
	const n = head.pointCount,
		L = head.recordLength,
		out: Points = {
			n: 0,
			scale: head.scale,
			offset: head.offset,
			X: new Int32Array(n),
			Y: new Int32Array(n),
			Z: new Int32Array(n),
			intensity: new Uint16Array(n),
			kind: new Uint8Array(n),
			rgb: hasRgb(head.format) ? new Uint8Array(n * 3) : null,
			min: [],
			max: [],
		};
	let shift = -1;
	const take = (b: Uint8Array, k: number): void => {
		k = Math.min(k, n - out.n);
		if (shift < 0) shift = rgbMax(b, k, head) > 255 ? 8 : 0;
		const r = readRecordsRaw(b, k, head, { shift }),
			at = out.n;
		out.X.set(r.X, at);
		out.Y.set(r.Y, at);
		out.Z.set(r.Z, at);
		out.intensity.set(r.intensity, at);
		out.kind.set(r.classification, at);
		if (r.rgb) out.rgb!.set(r.rgb, at * 3);
		out.n += k;
		progress(out.n / n);
	};
	if (head.compressed || packed) {
		const [bytes, { laz, decodeLazFile }] = await Promise.all([src.read(0, src.size!), import("./laz.ts")]);
		decodeLazFile(await laz(), bytes, take);
	} else
		for (let i = 0, step = 1 << 18; i < n; i += step) {
			const b = await src.read(head.pointOffset + i * L, Math.min(step, n - i) * L),
				k = Math.floor(b.length / L);
			if (!k) break;
			take(b, k);
		}
	if (!out.n) throw new Error("no points");
	// 範囲は本物の点から（ヘッダの誤っている物がある）
	for (const [i, v] of [out.X, out.Y, out.Z].entries()) {
		let lo = Infinity,
			hi = -Infinity;
		for (let k = 0; k < out.n; k++) {
			if (v[k] < lo) lo = v[k];
			if (v[k] > hi) hi = v[k];
		}
		const a = lo * head.scale[i] + head.offset[i],
			b = hi * head.scale[i] + head.offset[i];
		out.min[i] = Math.min(a, b);
		out.max[i] = Math.max(a, b);
	}
	return out;
}
