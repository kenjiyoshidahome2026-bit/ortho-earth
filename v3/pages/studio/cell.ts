// 升 1 つの建物を、LoD ごとの色の模型にする（worker の中）。持っている網で、押した棟も見つける。
import { BUILDING_STRIDE, buildBuildings } from "../../src/buildings.ts";
import type { Span } from "../../src/buildings.ts";
import type { Data } from "../../src/data.ts";
import { MODEL_STRIDE } from "../../src/glb.ts";
import type { Model } from "../../src/glb.ts";
import { tileCenter } from "../../src/ground.ts";
import { cross, frameAt, sub, toLonLat, unit } from "../../src/math.ts";
import type { V3 } from "../../src/math.ts";
import { hitTriangle } from "../../src/pick.ts";
import type { Building } from "../../src/pick.ts";
import { sortOut } from "./lod.ts";
import type { Item, Kind } from "./lod.ts";

export const KINDS = [0, 1, 2, 3] as const;
/** LoD0・1・2・橋の色（v2 の Studio と同じ） */
export const COLORS: Record<Kind, string> = { 0: "#8b98ab", 1: "#e8893b", 2: "#dbe4e6", 3: "#6fa8c4" };
const CHOSEN = "#4f8cff";

export interface CellModel {
	center: V3;
	models: (Model | null)[];
	/** 棟の数（屋上の立体は、下の建物に入れて数える） */ counts: number[];
}
export interface Found {
	building: Building;
	kind: Kind;
	/** 選んだ棟に被せる模型 */ model: Model;
}
const rgb = (c: string): number[] => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

export class Cell {
	readonly npix: number;
	private v: Float32Array;
	private idx: Uint32Array;
	private spans: Span[];
	private items: Item[];
	private center: V3;
	private constructor(npix: number, v: Float32Array, idx: Uint32Array, spans: Span[], center: V3) {
		this.npix = npix;
		this.v = v;
		this.idx = idx;
		this.spans = spans;
		this.center = center;
		const [lon, lat] = toLonLat(center),
			{ e, n } = frameAt(lon, lat);
		this.items = sortOut(v, idx, spans, e, n);
	}
	/** 建物の無い升は null */
	static async read(data: Data, order: number, npix: number): Promise<Cell | null> {
		const spans: Span[] = [],
			m = await buildBuildings(data, order, npix, spans);
		return m && new Cell(npix, m.vertices, m.indices, spans, tileCenter(order, npix));
	}
	/** 棟の並び → 模型。grow＝面の外へ膨らませる長さ（m） */
	private model(list: number[], color: string, grow = 0): Model | null {
		const n = list.reduce((s, i) => s + this.spans[i].count, 0);
		if (!n) return null;
		const vertices = new ArrayBuffer(n * MODEL_STRIDE),
			f = new Float32Array(vertices),
			b = new Uint8Array(vertices),
			c = rgb(color),
			F = MODEL_STRIDE / 4;
		let at = 0;
		for (const i of list) {
			const s = this.spans[i];
			for (let k = s.first; k < s.first + s.count; k += 3) {
				const t = [0, 1, 2].map((j) => this.point(k + j)),
					u = unit(cross(sub(t[1], t[0]), sub(t[2], t[0])));
				// つぶれた三角形
				if (!Number.isFinite(u[0])) u.splice(0, 3, ...unit(this.center));
				for (const p of t) {
					const o = at++ * F;
					for (let a = 0; a < 3; a++) {
						f[o + a] = p[a] + u[a] * grow;
						f[o + 3 + a] = u[a];
						b[(o + 8) * 4 + a] = c[a];
					}
					b[(o + 8) * 4 + 3] = 255;
				}
			}
		}
		return {
			vertices,
			indices: Uint32Array.from({ length: n }, (_, i) => i),
			parts: [{ first: 0, count: n, image: -1 }],
			images: [],
		};
	}
	private point(k: number): V3 {
		const o = this.idx[k] * (BUILDING_STRIDE / 4);
		return [this.v[o], this.v[o + 1], this.v[o + 2]];
	}
	build(): CellModel {
		const of = KINDS.map((k) => this.items.flatMap((it, i) => (it.kind === k ? [i] : [])));
		return {
			center: this.center,
			models: of.map((l, k) => this.model(l, COLORS[k as Kind])),
			counts: of.map((l) => l.filter((i) => this.items[i].owner === i).length),
		};
	}
	/** 目からの半直線が最初に当たる棟（屋上の立体なら、下の建物）。hidden＝見せていない種類・far＝地面までの長さ */
	pick(eye: V3, dir: V3, far: number, hidden: Kind[]): Found | null {
		const o = sub(eye, this.center);
		let t = far,
			hit = -1;
		this.spans.forEach((s, i) => {
			if (hidden.includes(this.items[i].kind)) return;
			for (let k = s.first; k < s.first + s.count; k += 3) {
				const d = hitTriangle(o, dir, this.point(k), this.point(k + 1), this.point(k + 2));
				if (d < t) {
					t = d;
					hit = i;
				}
			}
		});
		if (hit < 0) return null;
		const owner = this.items[hit].owner,
			own = this.items.flatMap((it, i) => (it.owner === owner ? [i] : [])),
			s = this.spans[owner],
			shape = new Float64Array(s.count * 2);
		for (let i = 0; i < s.count; i++) {
			const p = this.point(s.first + i),
				[lon, lat] = toLonLat([p[0] + this.center[0], p[1] + this.center[1], p[2] + this.center[2]]);
			shape[2 * i] = lon;
			shape[2 * i + 1] = lat;
		}
		const tops = own.flatMap((i) => this.spans[i].height ?? []);
		return {
			building: { height: tops.length ? Math.max(...tops) : null, layer: s.layer, props: s.props(), shape },
			kind: this.items[owner].kind,
			model: this.model(own, CHOSEN, 0.12)!,
		};
	}
}
