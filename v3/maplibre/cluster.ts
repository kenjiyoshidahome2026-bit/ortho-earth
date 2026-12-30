// GeoJSON の源の cluster：近い点を、zoom の段ごとに 1 つへまとめる。決まり（半径・段・属性の名）は MapLibre（supercluster）と同じ。
import { evaluate } from "./expr.ts";
import type { Feature } from "./expr.ts";
import { MercatorCoordinate } from "./geo.ts";

export interface ClusterSpec {
	cluster?: boolean;
	clusterRadius?: number;
	clusterMaxZoom?: number;
	clusterMinPoints?: number;
	clusterProperties?: Record<string, [unknown, unknown]>;
}
interface Knot {
	x: number;
	y: number;
	n: number;
	sum: Record<string, unknown>;
	/** 元の点。まとめた物なら null */ leaf: Feature | null;
	id: number;
	inside: Knot[];
	/** まとまった段 */ z: number;
}
const TOP = 16;
export class Clusters {
	private levels: Knot[][] = [];
	private byId = new Map<number, Knot>();
	private last: number;
	constructor(points: Feature[], o: ClusterSpec) {
		const radius = o.clusterRadius ?? 50,
			least = o.clusterMinPoints ?? 2,
			props = Object.entries(o.clusterProperties ?? {});
		this.last = Math.min(TOP + 1, (o.clusterMaxZoom ?? 17) + 1);
		const ctx = (f: Feature | null, more?: Record<string, unknown>): never =>
			({ zoom: 0, feature: f ?? { type: "Feature", properties: {}, geometry: null }, ...more }) as never;
		let id = 0,
			list = points.map((f): Knot => {
				const { x, y } = MercatorCoordinate.fromLngLat((f.geometry as { coordinates: [number, number] }).coordinates);
				return {
					x,
					y,
					n: 1,
					leaf: f,
					id: 0,
					inside: [],
					z: this.last,
					sum: Object.fromEntries(props.map(([k, [, map]]) => [k, evaluate(map, ctx(f))])),
				};
			});
		this.levels[this.last] = list;
		for (let z = this.last - 1; z >= 0; z--) {
			const r = radius / (512 * 2 ** z),
				cells = new Map<string, Knot[]>(),
				used = new Set<Knot>(),
				next: Knot[] = [];
			for (const k of list) {
				const c = `${Math.floor(k.x / r)} ${Math.floor(k.y / r)}`;
				cells.get(c)?.push(k) ?? cells.set(c, [k]);
			}
			for (const k of list) {
				if (used.has(k)) continue;
				used.add(k);
				const near: Knot[] = [k],
					cx = Math.floor(k.x / r),
					cy = Math.floor(k.y / r);
				for (let i = cx - 1; i <= cx + 1; i++)
					for (let j = cy - 1; j <= cy + 1; j++)
						for (const q of cells.get(`${i} ${j}`) ?? [])
							if (!used.has(q) && Math.hypot(q.x - k.x, q.y - k.y) <= r) near.push(q);
				const n = near.reduce((s, q) => s + q.n, 0);
				if (near.length < 2 || n < least) {
					next.push(k);
					continue;
				}
				for (const q of near) used.add(q);
				const sum = { ...k.sum };
				for (const [name, [op]] of props)
					for (const q of near.slice(1)) {
						// ["+", ["accumulated"], ["get", 名前]] か、演算の名だけ
						const f: Feature = { type: "Feature", properties: q.sum, geometry: null },
							e = Array.isArray(op) ? op : [op, ["accumulated"], ["get", name]];
						sum[name] = evaluate(e, ctx(f, { sum: sum[name] }));
					}
				const made: Knot = {
					x: near.reduce((s, q) => s + q.x * q.n, 0) / n,
					y: near.reduce((s, q) => s + q.y * q.n, 0) / n,
					n,
					sum,
					leaf: null,
					id: ++id,
					inside: near,
					z,
				};
				this.byId.set(made.id, made);
				next.push(made);
			}
			this.levels[z] = list = next;
		}
	}
	private feature(k: Knot): Feature {
		if (k.leaf) return k.leaf;
		const { lng, lat } = new MercatorCoordinate(k.x, k.y).toLngLat();
		return {
			type: "Feature",
			id: k.id,
			properties: {
				...k.sum,
				cluster: true,
				cluster_id: k.id,
				point_count: k.n,
				point_count_abbreviated: k.n >= 10000 ? `${Math.round(k.n / 1000)}k` : k.n >= 1000 ? `${Math.round(k.n / 100) / 10}k` : k.n,
			},
			geometry: { type: "Point", coordinates: [lng, lat] },
		};
	}
	level(zoom: number): number {
		return Math.max(0, Math.min(this.last, Math.floor(zoom)));
	}
	at(level: number): Feature[] {
		return this.levels[level].map((k) => this.feature(k));
	}
	private knot(id: number): Knot {
		const k = this.byId.get(id);
		if (!k) throw new Error("No cluster with the specified id.");
		return k;
	}
	/** ここまで寄ると、ばらける */
	expansion(id: number): number {
		return this.knot(id).z + 1;
	}
	children(id: number): Feature[] {
		return this.knot(id).inside.map((k) => this.feature(k));
	}
	leaves(id: number, limit = 10, offset = 0): Feature[] {
		const out: Feature[] = [],
			walk = (k: Knot): void => (k.leaf ? void out.push(k.leaf) : k.inside.forEach(walk));
		walk(this.knot(id));
		return out.slice(offset, offset + limit);
	}
}
