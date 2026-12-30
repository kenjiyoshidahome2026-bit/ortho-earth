// 建物ごとの細かい形（LoD3・Sources.models）：寄った時に近くの棟の GLB を読み、載ってから、タイルの同じ棟を描かないようにする（v2 の bldgedit/lod3map.ts と同じ目録と決まり）。
// 読めない・遅い時は、タイルの形がそのまま見える。目録は、初めて寄った時に 1 度だけ読む。
import type { Gpu, BuildingMesh, ModelMesh } from "./gpu.ts";
import type { Footprint } from "./footprint.ts";
import { originOf } from "./glb.ts";
import { len, sub } from "./math.ts";
import type { V3 } from "./math.ts";
import { MODELS3 as LIMIT } from "./style.ts";
import type { Tile, Workers } from "./tiles.ts";

export interface ModelItem {
	/** 置き場の中の道 */ file: string;
	bytes: number;
	triangles: number;
	lon: number;
	lat: number;
	ground: number;
	height: number;
	/** [西, 南, 東, 北]（度） */ bbox: [number, number, number, number];
	/** 真上から見た外形（面の組・輪の組） */ footprint: Footprint;
	source?: string;
}

/** 目録の形を確かめて行を返す（合わない行は捨てる。file は置き場の中の道だけ） */
export function modelItems(j: unknown): ModelItem[] {
	const x = j as { version?: number; items?: ModelItem[] } | null;
	if (x?.version !== 1 || !Array.isArray(x.items)) throw new Error("not an index of building models");
	return x.items.filter(
		(i) =>
			/^\d+\/[0-9a-f]{16}\.glb$/.test(i?.file) &&
			[i.lon, i.lat, i.ground, i.bytes, i.triangles].every(Number.isFinite) &&
			i.bbox?.length === 4 &&
			i.bbox.every(Number.isFinite) &&
			Array.isArray(i.footprint),
	);
}
/** 注視点から外接矩形まで（m・中なら 0） */
const away = ({ bbox: [w, s, e, n] }: ModelItem, lon: number, lat: number): number =>
	Math.hypot(Math.max(w - lon, 0, lon - e) * 111320 * Math.cos((lat * Math.PI) / 180), Math.max(s - lat, 0, lat - n) * 111320);
/** 今の視点で出す棟＝近い順に、上限まで */
export function chooseModels(items: readonly ModelItem[], v: { lon: number; lat: number; zoom: number }): ModelItem[] {
	if (v.zoom < LIMIT.from) return [];
	const out: ModelItem[] = [];
	let bytes = 0,
		tris = 0;
	for (const { i } of items
		.map((i) => ({ i, d: away(i, v.lon, v.lat) }))
		.filter((x) => x.d <= LIMIT.range)
		.sort((a, b) => a.d - b.d)) {
		if (out.length >= LIMIT.max) break;
		if (bytes + i.bytes > LIMIT.bytes || tris + i.triangles > LIMIT.triangles) continue;
		out.push(i);
		bytes += i.bytes;
		tris += i.triangles;
	}
	return out;
}

const keyOf = (v: { lon: number; lat: number; zoom: number }): string => `${v.lon.toFixed(5)},${v.lat.toFixed(5)},${v.zoom >= LIMIT.from}`;
type Ranges = [first: number, count: number][];
interface Live {
	item: ModelItem;
	at: V3;
	reach: number;
	mesh: ModelMesh | null;
}
export class Models {
	private base: string;
	private gpu: Gpu;
	private pool: Workers;
	private changed: () => void;
	private failed: (why: string) => void;
	private found: (sources: string[]) => void;
	private items: ModelItem[] | null = null;
	private asked = false;
	private live = new Map<string, Live>();
	private bad = new Set<string>();
	private at = { t: -1e9, key: "" };
	private waiting = 0;
	/** 選び直しの間を空けている途中＝今の視点の棟は、これから決まる */ private late = false;
	private dead = false;
	/** タイルの網ごとに、どの棟（file）が、どの三角形を隠すか。null＝調べている */
	private hidden = new WeakMap<BuildingMesh, Map<string, Ranges | null>>();
	constructor(o: {
		base: string;
		gpu: Gpu;
		pool: Workers;
		changed(): void;
		failed(why: string): void;
		/** 目録が届いた：出典 */ found(sources: string[]): void;
	}) {
		this.base = o.base;
		this.gpu = o.gpu;
		this.pool = o.pool;
		this.changed = o.changed;
		this.failed = o.failed;
		this.found = o.found;
	}
	/** まだ読んでいる物が在るか、今の視点の棟をまだ選んでいないか */
	get busy(): boolean {
		return this.waiting > 0 || this.late;
	}
	private wait<T>(p: Promise<T>): Promise<T> {
		this.waiting++;
		return p.finally(() => {
			this.waiting--;
			if (!this.dead) this.changed();
		});
	}
	private index(): void {
		this.asked = true;
		void this.wait(
			fetch(`${this.base}index.json?t=${Math.floor(Date.now() / 300000)}`, { credentials: "omit", cache: "no-cache" })
				.then(async (r) => {
					if (r.status === 404) return [];
					if (!r.ok) throw new Error(`HTTP ${r.status}`);
					return modelItems(await r.json());
				})
				.then(
					(l) => {
						this.items = l;
						if (l.length && !this.dead) this.found([...new Set(l.flatMap((i) => (i.source ? [i.source] : [])))]);
					},
					(e: Error) => this.failed(`building models: ${e.message}`),
				),
		);
	}
	/** 描く棟と、タイルの網の描かない所。tiles＝今描く建物のタイル */
	view(
		v: { lon: number; lat: number; zoom: number },
		tiles: Tile[],
		now: number,
	): {
		models: ModelMesh[];
		holes: Map<BuildingMesh, Ranges>;
		/** その三角形を隠した棟 */ owner(mesh: BuildingMesh, first: number): ModelMesh | null;
	} {
		const holes = new Map<BuildingMesh, Ranges>(),
			models: ModelMesh[] = [],
			shown = new Map<string, ModelMesh>();
		if (v.zoom >= LIMIT.from && !this.asked) this.index();
		if (this.items?.length && (now - this.at.t > 250 || v.zoom < LIMIT.from)) {
			this.at.t = Math.min(now, performance.now());
			this.choose(v);
		} // snapshot() の now は Infinity
		this.late = !!this.items?.length && this.at.key !== keyOf(v);
		const ready = [...this.live.values()].filter((l) => l.mesh);
		if (!ready.length) return { models, holes, owner: () => null };
		const near = tiles.map((t) => {
			const s = t.sphere();
			return ready.filter((l) => len(sub(l.at, s.c)) < s.r + l.reach);
		});
		tiles.forEach((t, i) => this.ask(t, near[i]));
		// 掛かるタイルの全部で、隠す所が分かった棟だけを出す（二重にも、穴にもならない）
		for (const l of ready)
			if (tiles.every((t, i) => !near[i].includes(l) || !!this.hidden.get(t.buildings!)?.get(l.item.file))) {
				models.push(l.mesh!);
				shown.set(l.item.file, l.mesh!);
			}
		for (const t of tiles) {
			const m = this.hidden.get(t.buildings!),
				r = m && [...m].flatMap(([f, r]) => (shown.has(f) && r ? r : []));
			if (r?.length) holes.set(t.buildings!, r);
		}
		return {
			models,
			holes,
			owner: (mesh, first) => {
				for (const [f, r] of this.hidden.get(mesh) ?? [])
					if (r?.some(([a, n]) => first >= a && first < a + n)) return shown.get(f) ?? null;
				return null;
			},
		};
	}
	private choose(v: { lon: number; lat: number; zoom: number }): void {
		const key = keyOf(v);
		if (key === this.at.key) return;
		this.at.key = key;
		const want = new Map(chooseModels(this.items!, v).map((i) => [i.file, i]));
		for (const [f, l] of this.live)
			if (!want.has(f)) {
				this.live.delete(f);
				l.mesh?.destroy();
			}
		for (const [f, item] of want)
			if (!this.live.has(f) && !this.bad.has(f)) {
				const l: Live = { item, at: originOf(item), reach: 0, mesh: null },
					[w, s, e, n] = item.bbox;
				l.reach = Math.max(
					...[
						[w, s],
						[w, n],
						[e, s],
						[e, n],
					].map(([lon, lat]) => len(sub(originOf({ lon, lat, ground: item.ground }), l.at))),
				);
				this.live.set(f, l);
				void this.wait(
					Promise.all([
						this.pool.ask(this.live.size % this.pool.size, "model", {
							url: this.base + f,
							lon: item.lon,
							lat: item.lat,
							ground: item.ground,
						}),
						this.gpu.openModels(),
					]),
				).then(
					([m]) => {
						if (this.dead || this.live.get(f) !== l) for (const im of m.images) im.close();
						else l.mesh = this.gpu.addModel(l.at, m);
					},
					(e: Error) => {
						this.bad.add(f);
						this.live.delete(f);
						this.failed(`${f}: ${e.message}`);
					},
				);
			}
	}
	private ask(t: Tile, near: Live[]): void {
		const mesh = t.buildings!;
		let known = this.hidden.get(mesh);
		const list = near.filter((l) => !known?.has(l.item.file));
		if (!list.length) return;
		if (!known) this.hidden.set(mesh, (known = new Map()));
		for (const l of list) known.set(l.item.file, null);
		void this.wait(
			this.pool.ask(this.pool.home(t), "hide", {
				order: t.order,
				npix: t.npix,
				light: t.light,
				footprints: list.map((l) => l.item.footprint),
			}),
		).then(
			(r) => list.forEach((l, i) => known.set(l.item.file, r[i])),
			(e: Error) => {
				for (const l of list) known.delete(l.item.file);
				this.failed(`hide: ${e.message}`);
			},
		);
	}
	destroy(): void {
		this.dead = true;
		for (const l of this.live.values()) l.mesh?.destroy();
		this.live.clear();
	}
}
