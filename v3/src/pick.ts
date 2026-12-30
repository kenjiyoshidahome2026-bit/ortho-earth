// 押した所の建物を見つける（worker の中）。描いた網と同じ物を作り直し、目からの半直線が最初に当たる棟を返す＝押さない限り、何も持たず何も計算しない。
import { BUILDING_STRIDE, buildBuildings } from "./buildings.ts";
import type { Span } from "./buildings.ts";
import type { Data } from "./data.ts";
import { covers } from "./extrude.ts";
import type { Prism } from "./extrude.ts";
import { tileCenter } from "./ground.ts";
import { along, clamp, cross, dot, ecef, smoothstep, sub, toLonLat, unit } from "./math.ts";
import type { V3 } from "./math.ts";
import { within } from "./footprint.ts";
import type { Footprint } from "./footprint.ts";

export interface Building {
	/** 地面から屋根の上まで（m）。束に高さが無ければ null */
	height: number | null;
	/** 束の層の名前（"buildings"・"buildings3d"・"bridges3d" など）と、束が持つ属性（name・class・source など） */
	layer: string;
	props: Record<string, unknown>;
	/** 上から見た形＝三角形の列（経度, 緯度 を 3 組ずつ） */
	shape: Float64Array;
}
/** first・count＝タイルの網の中の、その棟の三角形。t＝目からの距離（m） */
export interface Hit {
	t: number;
	first: number;
	count: number;
	building: Building;
}
export interface Ray {
	order: number;
	npix: number;
	eye: V3;
	dir: V3;
	/** 立つ棟の下限（style.ts の standing。絵と同じ形に当てる） */ stand: number;
	/** これより遠い物は地面の向こう */ far: number;
	/** 描いた網の作り方（style.ts の FAR・TALL） */ make?: number;
}

/** 半直線と三角形（表裏を問わない）。当たらなければ Infinity */
export function hitTriangle(o: V3, d: V3, a: V3, b: V3, c: V3): number {
	const e = sub(b, a),
		f = sub(c, a),
		p = cross(d, f),
		det = dot(e, p);
	if (Math.abs(det) < 1e-9) return Infinity;
	const s = sub(o, a),
		u = dot(s, p) / det;
	if (u < 0 || u > 1) return Infinity;
	const q = cross(s, e),
		v = dot(d, q) / det;
	if (v < 0 || u + v > 1) return Infinity;
	const t = dot(f, q) / det;
	return t > 0 ? t : Infinity;
}
/** 棟の伸び（shaders.ts の BUILDING と同じ式） */
export const riseOf = (stand: number, tall: number): number => {
	const least = Math.abs(stand);
	return least ? smoothstep(least * 0.8, least, tall) : 1;
};

export async function pickBuilding(data: Data, { order, npix, eye, dir, stand, far, make }: Ray): Promise<Hit | null> {
	const spans: Span[] = [],
		mesh = await buildBuildings(data, order, npix, spans, make);
	if (!mesh) return null;
	const center = tileCenter(order, npix),
		up = unit(center),
		o = sub(eye, center),
		{ vertices: v, indices } = mesh,
		W = BUILDING_STRIDE / 4;
	const at = (i: number): V3 => {
		const k = indices[i] * W;
		return along([v[k], v[k + 1], v[k + 2]], up, -v[k + 3] * (1 - riseOf(stand, v[k + 4])));
	};
	let best: Span | null = null,
		t = far;
	for (const s of spans) {
		if (stand < 0 && !riseOf(stand, v[indices[s.first] * W + 4])) continue; // 足形も出ていない棟
		for (let i = s.first; i < s.first + s.count; i += 3) {
			const d = hitTriangle(o, dir, at(i), at(i + 1), at(i + 2));
			if (d < t) {
				t = d;
				best = s;
			}
		}
	}
	if (!best) return null;
	const shape = new Float64Array(best.count * 2);
	for (let i = 0; i < best.count; i++) {
		const k = indices[best.first + i] * W,
			[lon, lat] = toLonLat([v[k] + center[0], v[k + 1] + center[1], v[k + 2] + center[2]]);
		shape[2 * i] = lon;
		shape[2 * i + 1] = lat;
	}
	return { t, first: best.first, count: best.count, building: { height: best.height, layer: best.layer, props: best.props(), shape } };
}
/** 真ん中が外形の中に在る棟の三角形を、外形ごとに集める（細かい形と入れ替える所） */
export async function hideBuildings(
	data: Data,
	order: number,
	npix: number,
	footprints: Footprint[],
	make = 0,
): Promise<[number, number][][]> {
	const out = footprints.map((): [number, number][] => []);
	await eachMiddle(
		data,
		order,
		npix,
		(s, lon, lat) =>
			footprints.forEach((f, i) => {
				if (within(f, lon, lat)) out[i].push([s.first, s.count]);
			}),
		make,
	);
	return out;
}
/** 真ん中が、開いたファイルの立てた面の中に在る棟の三角形（二重に描かない） */
export async function hideUnder(data: Data, order: number, npix: number, list: Prism[], make = 0): Promise<[number, number][]> {
	const out: [number, number][] = [];
	await eachMiddle(
		data,
		order,
		npix,
		(s, lon, lat) => {
			if (list.some((p) => covers(p, lon, lat))) out.push([s.first, s.count]);
		},
		make,
	);
	return out;
}
async function eachMiddle(
	data: Data,
	order: number,
	npix: number,
	each: (s: Span, lon: number, lat: number) => void,
	make: number,
): Promise<void> {
	const spans: Span[] = [],
		mesh = await buildBuildings(data, order, npix, spans, make),
		center = tileCenter(order, npix),
		W = BUILDING_STRIDE / 4;
	if (!mesh) return;
	for (const s of spans) {
		const lo: V3 = [Infinity, Infinity, Infinity],
			hi: V3 = [-Infinity, -Infinity, -Infinity];
		for (let i = s.first; i < s.first + s.count; i++)
			for (let k = 0; k < 3; k++) {
				const v = mesh.vertices[mesh.indices[i] * W + k];
				if (v < lo[k]) lo[k] = v;
				if (v > hi[k]) hi[k] = v;
			}
		const [lon, lat] = toLonLat([0, 1, 2].map((k) => center[k] + (lo[k] + hi[k]) / 2) as V3);
		each(s, lon, lat);
	}
}
/** 半直線が球を通る所の手前（通らなければ Infinity） */
export function hitSphere(o: V3, d: V3, c: V3, r: number): number {
	const s = sub(c, o),
		m = dot(s, d),
		q = dot(s, s) - m * m;
	if (q > r * r) return Infinity;
	const h = Math.sqrt(r * r - q);
	return m + h < 0 ? Infinity : clamp(m - h, 0, Infinity);
}
/** 前に選んだ棟を、作り直した網の中で見つける頼み：一番広い三角形の真ん中へ、真上から下ろす */
export function overhead(shape: Float64Array, at: { order: number; npix: number; make: number }): Ray | null {
	let best = 0,
		spot: [number, number] | null = null;
	for (let i = 0; i + 5 < shape.length; i += 6) {
		const [a, b, c, d, e, f] = shape.subarray(i, i + 6),
			s = Math.abs((c - a) * (f - b) - (e - a) * (d - b));
		if (s > best) {
			best = s;
			spot = [(a + c + e) / 3, (b + d + f) / 3];
		}
	}
	if (!spot) return null;
	const eye = ecef(spot[0], spot[1], 9e3);
	return { ...at, eye, dir: unit(sub(ecef(spot[0], spot[1], 0), eye)), stand: 0, far: 2e4 }; // 楕円体の鉛直（地球の中心の向きだと、30 m ずれる）
}
