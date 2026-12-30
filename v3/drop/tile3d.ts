// 3D Tiles の中身 1 つ → 描ける形（worker の中）。b3dm・i3dm・pnts・cmpt と、GLB・glTF。決まりは V2（packages/globe の tiles3d-decode.ts）と同じ。
// 頂点は、地球の中心から測った座標（真ん中 center からの差）まで直しておく＝描く時に回さない。
import { MODEL_STRIDE, readGltf } from "../src/glb.ts";
import { openPictures } from "./ktx2.ts";
import type { GltfDots, GltfSplats, Model } from "../src/glb.ts";
import { frameAt, toLonLat, unit } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { open, unpack } from "./solid.ts";
import { build, fromGltf, upright } from "./splats.ts";
import type { Splats } from "./splats.ts";
import { batchTable, NONE, tablesOf, Traits } from "./traits.ts";
import type { Props, Table } from "./traits.ts";
import type { Grid } from "./grid.ts";
import { toGrid } from "./tile-grid.ts";
import type { Said } from "./tile-grid.ts";
import { moved, mul, normals, ONE, turned } from "./volume.ts";
import type { M4, Volume } from "./volume.ts";

/** traits・rows＝属性と、頂点ごとの地物の番号（worker に残す。頁へは渡さない） */
export interface Dots {
	center: V3;
	data: ArrayBuffer;
	count: number;
	gap: number;
	traits?: Traits;
	rows?: Uint32Array;
}
export interface Tile3D {
	solids: { center: V3; model: Model; traits?: Traits; rows?: Uint32Array }[];
	dots: Dots[];
	splats: Splats[];
	grids: Grid[];
	credits: string[];
}
export type Load = (uri: string) => Promise<Uint8Array>;
/** 格子を読む時の、tileset の側の決まり */
export interface Around {
	said: Said | null;
	volume: { v: Volume; m: M4 } | null;
	want: string | null;
	/** タイルの側に書いてある値 */ about?: Props;
}
/** 並べる模型の数と、並べた後の頂点の上限 */
const MOST = 5000,
	VERTICES = 4e6;
const text = (b: Uint8Array): string => new TextDecoder().decode(b).replace(/[\0 ]+$/, ""),
	N = MODEL_STRIDE / 4;

/** 網を、行列の所へ（places が在れば、その全部の所へ写して 1 つの網に） */
export function bake(
	m: Omit<Model, "images">,
	origin: V3,
	places: M4[],
): { center: V3; vertices: ArrayBuffer; indices: Uint32Array; parts: Model["parts"] } {
	const v = new Float32Array(m.vertices),
		n = v.length / N,
		all = places.slice(0, Math.max(1, Math.min(MOST, Math.floor(VERTICES / Math.max(1, n))))),
		at = all.map((p) => moved(p, ...origin)),
		center = [0, 1, 2].map((k) => at.reduce((s, p) => s + p[k], 0) / at.length) as V3,
		up = unit(center);
	const out = new Float32Array(v.length * all.length),
		paint = new Uint32Array(out.buffer),
		from = new Uint32Array(m.vertices),
		indices = new Uint32Array(m.indices.length * all.length),
		parts: Model["parts"] = [];
	all.forEach((p, i) => {
		const q = normals(p),
			d = [0, 1, 2].map((k) => at[i][k] - center[k]);
		for (let j = 0, o = i * v.length; j < v.length; j += N, o += N) {
			const a = turned(p, v[j], v[j + 1], v[j + 2]),
				bare = !v[j + 3] && !v[j + 4] && !v[j + 5],
				b = bare ? up : unit(turned(q, v[j + 3], v[j + 4], v[j + 5])); // 向きの無い面（写真を貼った網）は、どこも同じ明るさに
			for (let k = 0; k < 3; k++) {
				out[o + k] = a[k] + d[k];
				out[o + 3 + k] = b[k];
			}
			out[o + 6] = v[j + 6];
			out[o + 7] = v[j + 7];
			paint[o + 8] = from[j + 8];
		}
	});
	let w = 0;
	for (const { first, count, image } of m.parts) {
		const start = w;
		for (let i = 0; i < all.length; i++) for (let k = first; k < first + count; k++) indices[w++] = m.indices[k] + i * n;
		parts.push({ first: start, count: w - start, image });
	}
	return { center, vertices: out.buffer, indices, parts };
}
/** 点を、描ける並び（1 点 16 byte）に。間隔は、広い 2 方向に均して並べた時の幅 */
export function dotsOf(p: ArrayLike<number>, color: (i: number) => ArrayLike<number>, m: M4, add: V3): Dots | null {
	const n = p.length / 3;
	if (!n) return null;
	const at = new Float64Array(n * 3),
		lo = [Infinity, Infinity, Infinity],
		hi = [-Infinity, -Infinity, -Infinity];
	let q = 0;
	for (let i = 0; i < n; i++) {
		const w = moved(m, p[3 * i] + add[0], p[3 * i + 1] + add[1], p[3 * i + 2] + add[2]);
		at.set(w, q);
		q += 3;
		for (let k = 0; k < 3; k++) {
			lo[k] = Math.min(lo[k], w[k]);
			hi[k] = Math.max(hi[k], w[k]);
		}
	}
	const center = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as V3,
		data = new ArrayBuffer(n * 16),
		f = new Float32Array(data),
		c = new Uint8Array(data),
		size = [0, 1, 2].map((k) => hi[k] - lo[k]).sort((a, b) => b - a);
	for (let i = 0; i < n; i++) {
		for (let k = 0; k < 3; k++) f[4 * i + k] = at[3 * i + k] - center[k];
		const s = color(i);
		for (let k = 0; k < 3; k++) c[16 * i + 12 + k] = s[k];
		c[16 * i + 15] = 255;
	}
	return { center, data, count: n, gap: Math.max(0.01, Math.sqrt((size[0] * size[1]) / n) || size[0] / n) };
}
const TYPES: Record<string, [number, (v: DataView, o: number) => number]> = {
	UNSIGNED_BYTE: [1, (v, o) => v.getUint8(o)],
	UNSIGNED_SHORT: [2, (v, o) => v.getUint16(o, true)],
	UNSIGNED_INT: [4, (v, o) => v.getUint32(o, true)],
	FLOAT: [4, (v, o) => v.getFloat32(o, true)],
};
/** 表（feature table）の列：JSON の中の数か、後ろのバイト列 */
function column(J: any, bin: Uint8Array, name: string, n: number, type = "FLOAT"): ArrayLike<number> | null {
	const c = J[name];
	if (c === undefined) return null;
	if (Array.isArray(c)) return c;
	const [w, get] = Object.hasOwn(TYPES, type) ? TYPES[type] : TYPES.FLOAT,
		v = new DataView(bin.buffer, bin.byteOffset, bin.byteLength),
		o = c.byteOffset ?? 0;
	return Float64Array.from({ length: n }, (_, i) => get(v, o + i * w));
}
const quantized = (J: any, bin: Uint8Array, n: number): ArrayLike<number> | null => {
	const p = column(J, bin, "POSITION", n * 3);
	if (p) return p;
	const q = column(J, bin, "POSITION_QUANTIZED", n * 3, "UNSIGNED_SHORT"),
		o = J.QUANTIZED_VOLUME_OFFSET,
		s = J.QUANTIZED_VOLUME_SCALE;
	return q && o && s && Float64Array.from(q, (v, i) => o[i % 3] + (v / 65535) * s[i % 3]);
};

/** upZ＝asset.gltfUpAxis が Z（模型が初めから Z を上に書いてある） */
export async function decode(b: Uint8Array, m: M4, upZ: boolean, load: Load, near?: Around): Promise<Tile3D> {
	const out: Tile3D = { solids: [], dots: [], splats: [], grids: [], credits: [] };
	await one(b, m, upZ, load, out, near);
	return out;
}
async function one(b: Uint8Array, m: M4, upZ: boolean, load: Load, out: Tile3D, near?: Around): Promise<void> {
	const v = new DataView(b.buffer, b.byteOffset, b.byteLength),
		magic = String.fromCharCode(...b.subarray(0, 4));
	if (magic === "cmpt") {
		let o = 16;
		for (let i = v.getUint32(12, true); i > 0; i--) {
			const n = v.getUint32(o + 8, true);
			if (n < 12 || o + n > b.length) throw new Error("the tile is cut short");
			await one(b.slice(o, o + n), m, upZ, load, out, near);
			o += n;
		}
		return;
	}
	if (magic !== "b3dm" && magic !== "i3dm" && magic !== "pnts") return model(b, [m], [0, 0, 0], upZ, load, out, near);
	const head = magic === "i3dm" ? 32 : 28,
		[fj, fb, bj, bb] = [12, 16, 20, 24].map((o) => v.getUint32(o, true)),
		J = JSON.parse(text(b.subarray(head, head + fj)).trim() || "{}"),
		bin = b.subarray(head + fj, head + fj + fb),
		body = b.slice(head + fj + fb + bj + bb),
		rtc: V3 = J.RTC_CENTER ?? [0, 0, 0];
	const batch = (n: number): Table[] => {
		const t = bj
			? batchTable(
					JSON.parse(text(b.subarray(head + fj + fb, head + fj + fb + bj)).trim() || "{}"),
					b.subarray(head + fj + fb + bj, head + fj + fb + bj + bb),
					n,
				)
			: null;
		return t ? [t] : [];
	};
	if (magic === "b3dm") return model(body, [m], rtc, upZ, load, out, near, { tables: batch(J.BATCH_LENGTH ?? 0) });
	if (magic === "pnts") {
		const n = J.POINTS_LENGTH ?? 0,
			D = J.extensions?.["3DTILES_draco_point_compression"];
		let p: ArrayLike<number> | null,
			rgb: ArrayLike<number> | null = null,
			ids: ArrayLike<number> | null = null,
			k = 3;
		if (D) {
			const read = await (await import("./draco.ts")).draco(),
				r = read(b.slice(head + fj + D.byteOffset, head + fj + D.byteOffset + D.byteLength), D.properties, true);
			p = r.attributes.POSITION;
			rgb = r.attributes.RGBA ?? r.attributes.RGB ?? null;
			ids = r.attributes.BATCH_ID ?? null;
			if (r.attributes.RGBA) k = 4;
		} else {
			p = quantized(J, bin, n);
			const rgba = column(J, bin, "RGBA", n * 4, "UNSIGNED_BYTE"),
				tight = column(J, bin, "RGB565", n, "UNSIGNED_SHORT");
			if (rgba) {
				rgb = rgba;
				k = 4;
			} else
				rgb =
					column(J, bin, "RGB", n * 3, "UNSIGNED_BYTE") ??
					(tight &&
						Uint8Array.from({ length: n * 3 }, (_, i) => {
							const c = tight[(i / 3) | 0];
							return [((c >> 11) * 255) / 31, (((c >> 5) & 63) * 255) / 63, ((c & 31) * 255) / 31][i % 3];
						}));
		}
		const plain = J.CONSTANT_RGBA ?? [169, 169, 169],
			d = p && dotsOf(p, (i) => (rgb ? [rgb[i * k], rgb[i * k + 1], rgb[i * k + 2]] : plain), m, rtc);
		if (d) {
			ids ??= column(J, bin, "BATCH_ID", n, J.BATCH_ID?.componentType ?? "UNSIGNED_SHORT");
			const t = new Traits(batch(ids ? (J.BATCH_LENGTH ?? 0) : n), near?.about),
				none = t.whole(),
				rows = Uint32Array.from({ length: n }, (_, i) => {
					const r = t.row(0, ids ? ids[i] : i);
					return r === NONE ? none : r;
				});
			out.dots.push(t.tables.length ? { ...d, traits: t, rows } : d);
		}
		return;
	}
	const n = J.INSTANCES_LENGTH ?? 0,
		p = quantized(J, bin, n),
		up = column(J, bin, "NORMAL_UP", n * 3),
		right = column(J, bin, "NORMAL_RIGHT", n * 3),
		s = column(J, bin, "SCALE", n),
		t = column(J, bin, "SCALE_NON_UNIFORM", n * 3);
	if (!p || !n) return;
	const places: M4[] = [];
	for (let i = 0; i < Math.min(n, MOST); i++) {
		const at = moved(m, p[3 * i] + rtc[0], p[3 * i + 1] + rtc[1], p[3 * i + 2] + rtc[2]),
			k = s?.[i] ?? 1,
			[kx, ky, kz] = t ? [t[3 * i] * k, t[3 * i + 1] * k, t[3 * i + 2] * k] : [k, k, k];
		let x: V3 = turned(m, 1, 0, 0),
			y: V3 = turned(m, 0, 1, 0),
			z: V3 = turned(m, 0, 0, 1);
		// 仕様の決まり：Z を上に直した模型の +X が NORMAL_RIGHT、+Y が NORMAL_UP へ向く（どちらも無ければ、そのまま）
		if (up && right) {
			const u: V3 = [up[3 * i], up[3 * i + 1], up[3 * i + 2]],
				r: V3 = [right[3 * i], right[3 * i + 1], right[3 * i + 2]];
			x = turned(m, ...r);
			y = turned(m, ...u);
			z = turned(m, r[1] * u[2] - r[2] * u[1], r[2] * u[0] - r[0] * u[2], r[0] * u[1] - r[1] * u[0]);
		} else if (J.EAST_NORTH_UP) {
			const [lon, lat] = toLonLat(at),
				f = frameAt(lon, lat);
			x = f.e;
			y = f.n;
			z = f.u;
		}
		places.push([...x.map((a) => a * kx), 0, ...y.map((a) => a * ky), 0, ...z.map((a) => a * kz), 0, ...at, 1]);
	}
	const file = v.getUint32(28, true) === 0 ? text(body).trim() : null;
	const ids = column(J, bin, "BATCH_ID", n, J.BATCH_ID?.componentType ?? "UNSIGNED_SHORT");
	await model(file === null ? body : await load(file), places, [0, 0, 0], upZ, load, out, near, {
		tables: batch(ids ? Math.max(...Array.from(ids)) + 1 : n),
		each: (i) => (ids ? ids[i] : i),
	});
}
/** 初めから Z が上の模型：readGltf が Y → Z に回した分を戻す（[x, −z, y] → [x, y, z]） */
const BACK: M4 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
async function model(
	b: Uint8Array,
	places: M4[],
	rtc: V3,
	upZ: boolean,
	load: Load,
	out: Tile3D,
	near?: Around,
	/** 1.0 の表。each＝並べた模型の、何行目か */ old?: { tables: Table[]; each?: (place: number) => number },
): Promise<void> {
	const g = open(b);
	await unpack(g, load);
	const dots: GltfDots[] = [],
		splats: GltfSplats[] = [],
		grids: GltfSplats[] = [],
		r = readGltf(g, null, dots, splats, grids),
		own = g.json.extensions?.CESIUM_RTC?.center ?? [0, 0, 0],
		shift: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, rtc[0] + own[0], rtc[1] + own[1], rtc[2] + own[2], 1],
		all = places.map((p) => mul(mul(p, shift), upZ ? BACK : ONE));
	const meta = g.json.extensions?.EXT_structural_metadata,
		traits = new Traits(
			meta?.propertyTables
				? tablesOf(meta, (i) => {
						const v = g.json.bufferViews[i],
							o = v.byteOffset ?? 0;
						return g.buffers[v.buffer ?? 0].subarray(o, o + v.byteLength);
					})
				: (old?.tables ?? []),
			near?.about,
		),
		none = traits.whole();
	if (r.indices.length) {
		const { center, ...m } = bake(r, r.origin, all),
			n = r.vertices.byteLength / MODEL_STRIDE,
			one = new Uint32Array(n).fill(none),
			copies = m.vertices.byteLength / r.vertices.byteLength;
		if (!old?.each)
			for (const s of r.spans) {
				const q = traits.rows(s.prim, r.read, s.count, s.from);
				if (q) one.set(q, s.first);
			}
		const rows = new Uint32Array(n * copies);
		for (let i = 0; i < copies; i++)
			if (old?.each) {
				const q = traits.row(0, old.each(i));
				rows.fill(q === NONE ? none : q, i * n, i * n + n);
			} else rows.set(one, i * n);
		out.solids.push({
			center,
			model: { ...m, images: (await openPictures(r.images)).images },
			...(rows.some((v) => v !== NONE) && { traits, rows }),
		});
	}
	for (const d of dots)
		for (const p of all.slice(0, 50)) {
			const q = dotsOf(d.p, (i) => d.c.subarray(3 * i, 3 * i + 3), p, [0, 0, 0]);
			if (!q) continue;
			const rows = traits.rows(d.prim, d.read, q.count);
			out.dots.push(rows?.some((v) => v !== NONE) ? { ...q, traits, rows } : q);
		}
	for (const s of splats) {
		const raw = await fromGltf(s);
		for (const p of all.slice(0, 50)) out.splats.push(build(raw, mul(p, upright(s.m))));
	}
	for (const s of grids)
		for (const p of all.slice(0, 50)) {
			const q = toGrid(s, g.json, mul(p, upright(s.m)), near?.said ?? null, near?.volume ?? null, near?.want);
			if (q) out.grids.push(q);
			else console.warn("a voxel grid of an unknown shape");
		}
	for (const c of String(g.json.asset?.copyright ?? "").split(";"))
		if (c.trim() && !out.credits.includes(c.trim())) out.credits.push(c.trim().slice(0, 120));
}
