// 建物の 1 枚（worker の中）：足形を押し出した箱と、屋根の形を持つメッシュ（LoD2）を、1 つの三角形の列にする。
import earcut from "earcut";
import type { Data, Heights } from "./data.ts";
import { tileCenter } from "./ground.ts";
import { neighbours, roofOf } from "./guess.ts";
import type { Known } from "./guess.ts";
import { ecef, sub, tilePoint, tileSide, unit } from "./math.ts";
import type { LonLat } from "./math.ts";
import { BUILDINGS, FAR, TALL, TALL_ONLY } from "./style.ts";

/** 1 頂点＝位置（f32×3・タイルの中心から）＋足元からの高さ＋その棟の高さ（m） */
export const BUILDING_STRIDE = 20;
export interface Buildings {
	/** 作り方。軽い箱が無ければ FAR は外れる */ make: number;
	vertices: Float32Array;
	indices: Uint32Array;
	min: number;
	max: number;
	/** 升ごとに、大きさが STEPS の各段以上の棟の三角形の数（indices の個数）。升の中は大きい棟から並ぶ＝先頭からこの数だけ描けば、小さい棟が抜ける */ steps: Uint32Array;
	/** 升ごとのまとまり：CHUNK 個ずつ＝三角形の場所（始まり・個数）と包む球（中心・半径。タイルの中心から m） */ chunks: Float64Array;
}
export const CHUNK = 6;
/** 棟の大きさの段（m）。大きさ＝高さと、幅の半分の、大きい方 */
export const STEPS = [4, 6, 8, 11, 15, 20, 27, 36, 48, 64, 100] as const;
/** タイルを縦横この数の升に分け、升ごとに棟をまとめて並べる＝画面の外の升を描かずに済む */
const CELLS = 8;
/** 1 棟の三角形（indices の中の場所）と、束の言葉 */
export interface Span {
	first: number;
	count: number;
	layer: string;
	height: number | null;
	props(): Record<string, unknown>;
}
/** 地面の格子と建物の足元のずれを隠すため、壁を足元と地面の低い方からさらに下へ延ばす（m） */
const SINK = 4;

/** 足形の広さ（m²）。side＝タイルの 1 辺（m） */
function areaOf(parts: ArrayLike<number>[], side: number): number {
	let twice = 0; // 穴は外側と逆回りなので、足せば引かれる
	for (const r of parts) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) twice += r[j] * r[i + 1] - r[i] * r[j + 1];
	return (Math.abs(twice) / 2) * side * side;
}
/** 高さの記録が無い建物の高さ（m）。足形が小さければ物置や車庫とみなして低くする（v2 の ortho-core の bldheight.ts と同じ決まり）。ほかは周りの建物に合わせ（around）、手本が無ければ 10 m。10 m より高くはしない＝高い棟だけに高さの記録が在る街で、低い家まで高くなるのを防ぐ */
export function assumed(parts: ArrayLike<number>[], side: number, around?: (area: number) => number): number {
	const area = areaOf(parts, side);
	return area < BUILDINGS.small
		? BUILDINGS.smallHeight
		: Math.min(BUILDINGS.defaultHeight, Math.max(BUILDINGS.smallHeight, around?.(area) || BUILDINGS.defaultHeight));
}

/** spans を渡すと、棟ごとの場所をそこへ書く（建物を選ぶ時だけ） */
export async function buildBuildings(data: Data, order: number, npix: number, spans?: Span[], make = 0): Promise<Buildings | null> {
	const light = make & FAR ? await data.farBuildings(order, npix) : null,
		tile = light ?? (await data.buildings(order, npix));
	if (!tile) return null;
	const at = tilePoint(order, npix),
		center = tileCenter(order, npix),
		v: number[] = [],
		idx: number[] = [];
	const dem: Heights = await data.heights(order, npix);
	let min = Infinity,
		max = -Infinity;
	const put = (ll: LonLat, foot: number, above: number, tall: number) => {
		const p = sub(ecef(ll[0], ll[1], foot + above), center);
		v.push(p[0], p[1], p[2], above, tall);
		if (foot < min) min = foot;
		if (foot + above > max) max = foot + above;
	};
	const footOf = (ground: unknown, x: number, y: number): number => (typeof ground === "number" ? ground : dem.at(x, y));
	/** 壁の下の端（足元からの高さ）。坂の下の側でも宙に浮かない */
	const under = (foot: number, x: number, y: number): number => Math.min(0, dem.at(x, y) - foot) - SINK;

	// 升の並びは Morton 順＝隣の升が続く（描く時に、続く升を 1 度に描ける）
	const cells = Array.from({ length: CELLS * CELLS }, (): { size: number; build: () => void }[] => []),
		side = (t: number): number => {
			const i = Math.min(CELLS - 1, Math.max(0, Math.floor(t * CELLS)));
			return (i & 1) | ((i & 2) << 1) | ((i & 4) << 2);
		};
	const wide = tileSide(order),
		later = (x: number, y: number, size: number, build: () => void): void => {
			cells[side(x) | (side(y) << 1)].push({ size, build });
		};
	const middle = (f: { box: ArrayLike<number> }): [number, number] => [
		((f.box[0] + f.box[2]) / 2) * wide,
		((f.box[1] + f.box[3]) / 2) * wide,
	];
	/** 高さの分かる建物（高さの無い 50 m² 以上の足形が在るタイルでだけ集める） */
	const known = (): Known[] => {
		const out: Known[] = [];
		for (const [name, layer] of tile)
			if (name === "buildings") {
				for (const f of layer.features)
					if (f.type === 2 && +f.props.height > 0 && !(+f.props.min_height > 0)) {
						const [x, y] = middle(f);
						out.push({ x, y, area: areaOf(f.parts, wide), high: +f.props.height });
					}
			} else for (const m of layer.meshes) out.push({ x: m.xy[0] * wide, y: m.xy[1] * wide, ...roofOf(m.xy, m.z, m.tris, wide) });
		return out;
	};
	let guess: ReturnType<typeof neighbours> | undefined;
	for (const f of tile.get("buildings")?.features ?? [])
		if (f.type === 2) {
			const high =
				+f.props.height ||
				assumed(
					f.parts,
					wide,
					make & TALL || +f.props.min_height > 0 ? undefined : (area) => (guess ??= neighbours(known()))(...middle(f), area),
				);
			if (make & TALL && (+f.props.tall || high) <= TALL_ONLY) continue;
			later(
				(f.box[0] + f.box[2]) / 2,
				(f.box[1] + f.box[3]) / 2,
				Math.max(+f.props.tall || high, (Math.max(f.box[2] - f.box[0], f.box[3] - f.box[1]) * wide) / 2),
				() => {
					const base = Math.max(0, +f.props.min_height || 0),
						top = Math.max(base + 0.5, high),
						tall = +f.props.tall || top; // tall＝積んだ箱の、棟全体の高さ（同じ棟の箱がそろって立つ）
					const from = idx.length,
						foot = footOf(f.props.ground, (f.box[0] + f.box[2]) / 2, (f.box[1] + f.box[3]) / 2);
					for (const rings of polygons(f.parts)) {
						const flat = rings.flatMap((r) => Array.from(r)),
							n = flat.length / 2,
							first = v.length / 5;
						const ll = Array.from({ length: n }, (_, i) => at(flat[2 * i], flat[2 * i + 1]));
						ll.forEach((p, i) => put(p, foot, base > 0 ? base : under(foot, flat[2 * i], flat[2 * i + 1]), tall));
						for (const p of ll) put(p, foot, top, tall);
						let a = 0;
						for (const r of rings) {
							const m = r.length / 2;
							for (let i = 0; i < m; i++) {
								const p = first + a + i,
									q = first + a + ((i + 1) % m);
								idx.push(p, q, q + n, p, q + n, p + n);
							}
							a += m;
						}
						for (const i of earcut(
							flat,
							rings.slice(0, -1).reduce<number[]>((h, r) => [...h, (h.at(-1) ?? 0) + r.length / 2], []),
						))
							idx.push(first + n + i);
					}
					spans?.push({
						first: from,
						count: idx.length - from,
						layer: "buildings",
						height: +f.props.tall || +f.props.height || null,
						props: () => f.props,
					});
				},
			);
		}
	for (const [name, layer] of tile)
		if (name !== "buildings")
			for (const m of layer.meshes) {
				const tall = m.z.reduce((a, b) => Math.max(a, b), 0);
				if (make & TALL && tall <= TALL_ONLY) continue;
				later(m.xy[0], m.xy[1], sizeOf(m.xy, m.z, wide), () => {
					const foot = footOf(m.ground, m.xy[0], m.xy[1]),
						first = v.length / 5;
					for (let i = 0; i < m.z.length; i++)
						put(
							at(m.xy[2 * i], m.xy[2 * i + 1]),
							foot,
							m.z[i] <= 0 ? m.z[i] + under(foot, m.xy[2 * i], m.xy[2 * i + 1]) : m.z[i],
							tall,
						);
					spans?.push({ first: idx.length, count: m.tris.length, layer: name, height: tall || null, props: m.props });
					for (const i of m.tris) idx.push(first + i);
				});
			}
	const chunks: number[] = [],
		steps: number[] = [],
		up = unit(center);
	for (const cell of cells) {
		const first = idx.length,
			from = v.length,
			big = STEPS.map(() => 0);
		for (const { size, build } of cell.sort((a, b) => b.size - a.size)) {
			build();
			STEPS.forEach((s, k) => {
				if (size >= s) big[k] = idx.length - first;
			});
		}
		if (idx.length === first) continue;
		steps.push(...big);
		const lo = [Infinity, Infinity, Infinity],
			hi = [-Infinity, -Infinity, -Infinity];
		for (let i = from; i < v.length; i += 5)
			for (let k = 0; k < 3; k++) {
				const q = v[i + k],
					foot = q - up[k] * v[i + 3];
				lo[k] = Math.min(lo[k], q, foot);
				hi[k] = Math.max(hi[k], q, foot);
			} // foot＝立つ前の足形
		chunks.push(
			first,
			idx.length - first,
			(lo[0] + hi[0]) / 2,
			(lo[1] + hi[1]) / 2,
			(lo[2] + hi[2]) / 2,
			Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 + 1,
		);
	}
	return idx.length
		? {
				make: (light ? FAR : 0) | (make & TALL),
				vertices: new Float32Array(v),
				indices: new Uint32Array(idx),
				min,
				max,
				steps: new Uint32Array(steps),
				chunks: new Float64Array(chunks),
			}
		: null;
}

/** メッシュの棟の大きさ */
function sizeOf(xy: ArrayLike<number>, z: ArrayLike<number>, wide: number): number {
	let x0 = Infinity,
		x1 = -Infinity,
		y0 = Infinity,
		y1 = -Infinity,
		top = 0;
	for (let i = 0; i < z.length; i++) {
		x0 = Math.min(x0, xy[2 * i]);
		x1 = Math.max(x1, xy[2 * i]);
		y0 = Math.min(y0, xy[2 * i + 1]);
		y1 = Math.max(y1, xy[2 * i + 1]);
		top = Math.max(top, z[i]);
	}
	return Math.max(top, (Math.max(x1 - x0, y1 - y0) * wide) / 2);
}
const area = (r: Float32Array): number => {
	let s = 0;
	for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) s += r[j] * r[i + 1] - r[i] * r[j + 1];
	return s / 2;
};
/** 環の列 → 面（外の環＋穴）。外は反時計回り・穴は時計回り（SPEC 5 節） */
export function polygons(parts: Float32Array[]): Float32Array[][] {
	const out: Float32Array[][] = [];
	for (let r of parts) {
		if (r.length > 2 && r[0] === r[r.length - 2] && r[1] === r[r.length - 1]) r = r.subarray(0, -2); // 閉じる点の写し
		if (r.length < 6) continue;
		if (!out.length || area(r) > 0) out.push([r]);
		else out[out.length - 1].push(r);
	}
	return out;
}
