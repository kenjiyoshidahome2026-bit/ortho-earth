// 3D Tiles の中の格子（glTF の EXT_primitive_voxels）→ 描ける格子（worker の中）。決まりは V2（packages/globe の meshdecode.ts）と同じ。
// 形は glTF の KHR_implicit_shapes か、tileset の側（3DTILES_content_voxels）に升の数だけ在る時は、タイルの範囲。
// 円柱：glTF は y が軸で、並びが [半径, 高さ, 角度]・角度 0 は −x。3D Tiles（と、描く側）は z が軸で [半径, 角度, 高さ]・角度 0 は +x。
import type { GltfSplats } from "../src/glb.ts";
import { around, spanOf, squeeze } from "./grid.ts";
import type { Dims, Grid, Place } from "./grid.ts";
import { cylinderOf, mul } from "./volume.ts";
import type { M4, Volume } from "./volume.ts";

/** tileset の側の、升の数と縁（隣のタイルと重なる分）。range＝値の幅が決まっていれば */
export interface Said {
	dimensions?: number[];
	padding?: { before?: number[]; after?: number[] };
	range?: [number, number] | null;
}
const R = 180 / Math.PI,
	OWN = /^(POSITION|NORMAL|TANGENT|TEXCOORD_\d+|COLOR_\d+|JOINTS_\d+|WEIGHTS_\d+|_BATCHID|_FEATURE_ID_\d+)$/;
/** m＝glTF の座標から、地球の中心から測った座標へ。volume＝タイルの範囲と、その行列 */
export function toGrid(
	{ prim: P, read }: GltfSplats,
	J: any,
	m: M4,
	said: Said | null,
	volume: { v: Volume; m: M4 } | null,
	want: string | null = null,
): Grid | null {
	const X = P.extensions?.EXT_primitive_voxels ?? {},
		shape = J.extensions?.KHR_implicit_shapes?.shapes?.[X.shape],
		round = shape?.extensions?.EXT_implicit_cylinder_region,
		cut = shape?.extensions?.EXT_implicit_ellipsoid_region,
		around2 = said ? volume : shape ? null : volume,
		drum = around2 && cylinderOf(around2.v),
		cyl = !!(drum || round),
		swap = (l?: number[]): number[] | undefined => (l && cyl ? [l[0], l[2], l[1]] : l);
	const full = X.dimensions ?? swap(said?.dimensions),
		pad = X.padding ?? { before: swap(said?.padding?.before), after: swap(said?.padding?.after) };
	if (full?.length !== 3 || !full.every((n: number) => Number.isInteger(n) && n > 0 && n <= 2048)) return null;
	const names =
			J.extensions?.EXT_structural_metadata?.propertyAttributes?.flatMap((p: any) =>
				Object.entries<any>(p.properties ?? {}).map(([k, q]) => [k, q.attribute]),
			) ?? [],
		attr: string | undefined =
			(want && (P.attributes[want] !== undefined ? want : names.find(([k]: string[]) => k === want)?.[1])) ||
			Object.keys(P.attributes).find((k) => !OWN.test(k));
	if (!attr || P.attributes[attr] === undefined) return null;
	const { n, k, a } = read(P.attributes[attr]),
		b = [0, 1, 2].map((i) => pad?.before?.[i] ?? 0),
		all = [0, 1, 2].map((i) => full[i] + b[i] + (pad?.after?.[i] ?? 0)),
		size = full[0] * full[1] * full[2],
		raw = J.accessors[P.attributes[attr]];
	if (n !== all[0] * all[1] * all[2] || ![1, 3, 4].includes(k)) return null;
	const dims: Dims = cyl ? [full[0], full[2], full[1]] : [full[0], full[1], full[2]],
		rgba = k > 1,
		unitOf = raw.normalized || raw.componentType === 5126 ? 255 : raw.componentType === 5123 ? 1 / 257 : 1,
		flat = new Float32Array(size),
		color = new Uint8Array(rgba ? 4 * size : 0);
	for (let z = 0; z < full[2]; z++)
		for (let y = 0; y < full[1]; y++)
			for (let x = 0; x < full[0]; x++) {
				const from = x + b[0] + all[0] * (y + b[1] + all[1] * (z + b[2])),
					to = cyl ? x + dims[0] * (z + dims[1] * y) : x + dims[0] * (y + dims[1] * z);
				if (!rgba) flat[to] = a[from];
				else
					for (let c = 0; c < 4; c++)
						color[4 * to + c] = c < k ? Math.min(255, Math.max(0, Math.round(a[from * k + c] * unitOf))) : 255;
			}
	const place = ((): Place | null => {
		if (drum) {
			const turn = (drum.angle[1] - drum.angle[0]) * R;
			return {
				type: "cylinder",
				m: mul(around2!.m, drum.m),
				radius: drum.radius,
				from: drum.angle[0] * R + (turn > 359.999 ? 180 : 0),
				turn,
				low: drum.height[0],
				high: drum.height[1],
			};
		}
		const region = (w: number, s: number, e: number, n: number, low: number, high: number): Place => ({
				type: "region",
				west: w * R,
				south: s * R,
				wide: (e > w ? e - w : e - w + 2 * Math.PI) * R,
				tall: (n - s) * R,
				low,
				high,
			}),
			v = around2?.v;
		if (v?.region) return region(...(v.region as [number, number, number, number, number, number]));
		if (v?.box) {
			const q = v.box;
			return {
				type: "box",
				m: mul(around2!.m, [
					2 * q[3],
					2 * q[4],
					2 * q[5],
					0,
					2 * q[6],
					2 * q[7],
					2 * q[8],
					0,
					2 * q[9],
					2 * q[10],
					2 * q[11],
					0,
					...[0, 1, 2].map((i) => q[i] - q[3 + i] - q[6 + i] - q[9 + i]),
					1,
				]),
			};
		}
		if (cut)
			return region(
				cut.minLongitude ?? -Math.PI,
				cut.minLatitude ?? -Math.PI / 2,
				cut.maxLongitude ?? Math.PI,
				cut.maxLatitude ?? Math.PI / 2,
				cut.minHeight ?? 0,
				cut.maxHeight ?? 0,
			);
		if (round) {
			const h = round.height ?? 0,
				from = round.minAngle ?? -Math.PI,
				to = round.maxAngle ?? Math.PI;
			return {
				type: "cylinder",
				m: mul(m, [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]),
				radius: [round.minRadius ?? 0, round.maxRadius],
				from: from * R + 180,
				turn: (to > from ? to - from : to - from + 2 * Math.PI) * R,
				low: -h / 2,
				high: h / 2,
			};
		}
		if (shape?.type === "box" || shape?.box) {
			const s = shape.box?.size ?? [1, 1, 1];
			return { type: "box", m: mul(m, [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, -s[0] / 2, -s[1] / 2, -s[2] / 2, 1]) };
		}
		return null;
	})();
	if (
		!place ||
		(place.type !== "box" && !(place.high > place.low)) ||
		(place.type === "cylinder" && !(place.radius[1] > place.radius[0]))
	)
		return null;
	const none = X.noData?.[attr]?.[0],
		range = said?.range ?? spanOf([flat], none),
		what = names.find((q: string[]) => q[1] === attr)?.[0] ?? attr.replace(/^_/, "").toLowerCase();
	return {
		name: what,
		dims,
		place,
		rgba,
		frames: [rgba ? color : squeeze(flat, range, none)],
		times: null,
		range,
		what,
		units: "",
		vars: [],
		all: 1,
		...around(place),
	};
}
