// タイルの木（基底 12 面の四分木）：見えるタイルを選び、worker に作らせ、GPU の上に置き、古い物から捨てる。
import { add } from "./missed.ts";
import { cellOf, lonLatToXYF, nestOf } from "equaltiles";
import { chartCull } from "./chart.ts";
import type { Eye } from "./camera.ts";
import type { BuildingMesh, Drawable, Gpu, GroundMesh, ModelMesh, PropMesh } from "./gpu.ts";
import { GRID, TEX, hasPhoto, tileCenter, tileZoom } from "./ground.ts";
import { A, F, LOW, along, dot, ecef, len, sub, tilePoint, tileSide, unit } from "./math.ts";
import type { V3 } from "./math.ts";
import type { Mercator } from "./mercator.ts";
import type { Relief } from "./relief.ts";
import type { Sheet, Words } from "./sheet.ts";
import type { Dye, Local } from "./overlay.ts";
import type { Street } from "./streets.ts";
import { BUILDINGS, FAR, LITE, SOLIDS, STREET_ORDERS, TALL, TREES, WIRES, riseFrom } from "./style.ts";
import type { Answer, Ask, Job, Jobs, Place } from "./worker.ts";

/** cover＝同じ番地の建物の、描かない三角形 */
export interface SolidMesh extends Drawable {
	mesh: ModelMesh | null;
	cover: [number, number][];
}
/** 番地で決まる 1 枚。物（mesh）は worker が作り終えてから入る */
export class Tile {
	readonly order: number;
	readonly npix: number;
	readonly parent: Tile | null;
	readonly center: V3;
	private readonly base: number;
	kids: Tile[] | null = null;
	mesh: GroundMesh | null = null;
	heights: Float32Array | null = null;
	private min = 0;
	private max = 500;
	buildings: BuildingMesh | null | undefined = undefined; // undefined＝まだ・null＝建物が無い
	/** 今の建物の網の作り方（style.ts の FAR・TALL） */ make = 0;
	/** 要る建物の網に、在ってもよい作り方（遠ければ FAR・引いた所では TALL） */ allow = 0;
	trees: PropMesh | null | undefined = undefined;
	power: PropMesh | null | undefined = undefined;
	/** 開いたファイルの立てた面 */ solids: SolidMesh | null | undefined = undefined;
	places: Place[] | undefined = undefined;
	streets: Street[] | undefined = undefined;
	/** 外の style の字 */ words: Words | null = null;
	/** 最後に使ったコマ・次に頼んでよい時刻（失敗の後） */
	used = 0;
	retry = 0;
	/** 衛星の絵が読めなかった回数（0＝揃っている）。地面は出したまま、間を空けて作り直す */
	lost = 0;
	/** 衛星の絵を切っている間に作った＝入れた時に作り直す */ plain = false;
	/** 描いた重ねるデータの版（0＝切っている間に作った） */ drawn = 0;
	/** 地面が届いた時刻・このコマの溶け具合（1＝全部見える・0〜1＝現れる途中・負＝その分だけ消えた、替わられる側） */
	born = -Infinity;
	fade = 1;
	busy = new Set<Job>();
	constructor(order: number, npix: number, parent: Tile | null) {
		this.order = order;
		this.npix = npix;
		this.parent = parent;
		this.center = tileCenter(order, npix);
		const at = tilePoint(order, npix);
		let r = 0;
		for (const [u, v] of [
			[0, 0],
			[1, 0],
			[0, 1],
			[1, 1],
			[0.5, 0],
			[0, 0.5],
			[1, 0.5],
			[0.5, 1],
		])
			r = Math.max(r, len(sub(ecef(...at(u, v)), this.center)));
		this.base = r;
	}
	children(): Tile[] {
		return (this.kids ??= [0, 1, 2, 3].map((i) => new Tile(this.order + 1, this.npix * 4 + i, this)));
	}
	setRange(min: number, max: number): void {
		this.min = min;
		this.max = max;
	}
	/** 起伏（m）。地面が届く前は、大きい数 */
	get relief(): number {
		return this.heights ? this.max - this.min : Infinity;
	}
	/** 標高の幅。自分がまだなら、作り終えた一番近い祖先の幅 */
	range(): [number, number] {
		let t: Tile = this;
		while (!t.heights && t.parent) t = t.parent;
		return [t.min, t.max];
	}
	/** 包む球 */
	sphere(): { c: V3; r: number } {
		const [a, b] = this.range();
		return { c: along(this.center, unit(this.center), (a + b) / 2), r: Math.hypot(this.base, (b - a) / 2) + (b - a) * 0.1 };
	}
	ancestor(order: number): Tile {
		let t: Tile = this;
		while (t.order > order) t = t.parent!;
		return t;
	}
}

/** worker の組。同じ辺りのタイルは同じ worker へ（束の索引と復号した祖先を使い回す） */
export class Workers {
	private list: { w: Worker; load: number }[] = [];
	private waits = new Map<number, { ok(v: unknown): void; ng(e: Error): void; at: number }>();
	private id = 0;
	constructor(n: number) {
		this.list = Array.from({ length: n }, (_, at) => {
			const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
			w.onmessage = (e: MessageEvent<Answer>) => {
				const m = e.data,
					q = this.waits.get(m.id);
				if (m.missed) add(m.missed);
				if (!q) return;
				this.waits.delete(m.id);
				this.list[at].load--;
				if (m.ok) q.ok(m.value);
				else q.ng(new Error(m.error));
			};
			w.onerror = (e) => {
				for (const [id, q] of this.waits)
					if (q.at === at) {
						this.waits.delete(id);
						q.ng(new Error(e.message || "the tile worker stopped"));
					}
				this.list[at].load = 0;
			};
			return { w, load: 0 };
		});
	}
	get size(): number {
		return this.list.length;
	}
	get load(): number {
		return this.waits.size;
	}
	home(t: Tile): number {
		return t.ancestor(Math.max(0, t.order - 3)).npix % this.list.length;
	}
	free(at: number): boolean {
		return this.list[at].load < 4;
	}
	ask<K extends Job>(at: number, job: K, q: Jobs[K][0]): Promise<Jobs[K][1]> {
		const id = ++this.id;
		this.list[at].load++;
		return new Promise((ok, ng) => {
			this.waits.set(id, { ok: ok as (v: unknown) => void, ng, at });
			this.list[at].w.postMessage({ id, job, q } as Ask);
		});
	}
	stop(): void {
		for (const { w } of this.list) w.terminate();
		this.waits.clear();
	}
}

export interface Picked {
	ground: Tile[];
	/** まだ無い所の下に敷く、粗い祖先（ground に隠れる） */ backs: Tile[];
	buildings: Tile[];
	trees: Tile[];
	power: Tile[];
	solids: Tile[];
	places: Pick<Tile, "places">[];
	streets: Pick<Tile, "streets">[];
	/** まだ届いていない物の数 */ missing: number;
	/** そのうち、地面 */ bare: number;
	/** 重ねて描くタイルの、下になる側の一番細かい段（無ければ -1） */ deep: number;
	/** 溶けて替わる途中のタイルが在る */ fading: boolean;
}
export interface TilesOptions {
	gpu: Gpu;
	dpr: number;
	workers: number;
	budget: number;
	maxOrder: number;
	/** 段 0 の絵を使うのは、この zoom より引いた時だけ */ whole: number;
	changed(): void;
	failed(what: string): void;
	/** 建物が要る所まで寄った（unread の間、選ぶたびに呼ぶ） */ close?(): void;
}
interface Want {
	t: Tile;
	job: "ground" | "buildings" | "trees" | "power" | "solids" | "places" | "streets";
	rank: number;
	/** 1 枚で広く埋まる粗い祖先 */ wide?: boolean;
}
type Standing = "buildings" | "trees" | "power" | "solids";
/** 届いた物を GPU へ上げるのに 1 コマで使ってよい時間（ms）。溜まった分は次のコマへ＝着地で引っ掛からない */
const LAND_MS = 4;
/** 届いた地面が、前に見えていた絵と溶けて替わる時間（ms） */
const FADE_MS = 250;
/** 画面から外れて、これだけ経ったタイルは手放す（ms）。見回りの間 */
const KEEP_MS = 60000,
	LOOK_MS = 10000,
	/** 外れていても、予算のこの割合までは残す（新しい物から） */ SPARE = 0.3;

export class Tiles {
	readonly roots = Array.from({ length: 12 }, (_, f) => new Tile(0, f, null));
	readonly pool: Workers;
	placeOrders: number[] = [];
	mapOrders: number[] = [];
	world = false;
	satellite = false;
	/** 重ねるデータも描く */ over = false;
	/** その中身の版 */ private edition = 1;
	/** 開いたファイルに、地面に立てる面が在る */ private stands = false;
	/** 今埋めようとしている段 */ private need = 0;
	buildingOrder = -1;
	/** 建物の束の目録をまだ読んでいない */ unread = false;
	/** 建物・木・鉄塔を立てる */ standing = true;
	powerOrder = -1;
	/** 低スペックモード：注視点より遠い地面ほど、粗い段で描く */ lite = false;
	private o: TilesOptions;
	private frame = 0;
	private wants: Want[] = [];
	private spare = new Set<Tile>();
	private ahead: Want[] | null = null;
	private landed: (() => void)[] = [];
	private live = new Set<Tile>();
	private bytes = 0;
	constructor(o: TilesOptions) {
		this.o = o;
		this.pool = new Workers(o.workers);
	}

	/** 飛ぶ先を先に頼む：行き先のタイルを頼み、途中のタイルは粗い物だけにする（通り過ぎる所の細かいタイルは届く前に視野を出る）。null＝終わり */
	aim(eye: Eye | null, zoom = 0): void {
		this.ahead = null;
		if (!eye) return;
		this.pick(eye, zoom, Math.max(eye.alt * 0.5, 1));
		this.ahead = this.wants;
	}
	/** 目の場所から、描くタイルと頼むタイルを決める */
	pick(eye: Eye, zoom: number, clearance: number, now = Infinity): Picked {
		if (performance.now() - (this.marks.at(-1)?.at ?? -Infinity) > LOOK_MS) this.mark(this.frame);
		this.off = false;
		this.frame++;
		this.watch();
		this.wants = [];
		this.spare.clear();
		const cull = eye.flat ? chartCull(eye) : new Cull(eye),
			{ dpr } = this.o,
			px = eye.focal * dpr,
			out: Picked = {
				ground: [],
				backs: [],
				buildings: [],
				trees: [],
				power: [],
				solids: [],
				places: [],
				streets: [],
				missing: 0,
				bare: 0,
				deep: -1,
				fading: false,
			},
			backs = new Set<Tile>();
		const aim = along(eye.pos, eye.fwd, eye.dist);
		// 引いた所では、画面の全部を 1 つの段で描く（段ごとに絵の調子が少し違う＝混ざると継ぎ目が見える）。寄った所では遠いほど粗くする
		let even = 0;
		while ((tileSide(even) * px) / eye.dist > SPLIT) even++;
		if (even > EVEN) even = -1;
		// 取る順＝画面の中心に近い順（v2 の結論：手前からでも奥からでもなく、見ている所から埋まるのがいちばん綺麗）
		const rank = (t: Tile) => len(sub(t.center, aim));
		const want = (t: Tile, job: Want["job"], rank: number, wide = false) => {
			out.missing++;
			if (job === "ground") out.bare++;
			this.wants.push({ t, job, rank, wide });
		};
		const near = (s: { c: V3; r: number }) => (eye.flat ? eye.dist : Math.max(len(sub(s.c, eye.pos)) - s.r, clearance, 1));
		/** 下に敷く。届いたばかりなら、そのまた下に、前から在る祖先も敷く */
		const lay = (t: Tile): void => {
			if (backs.has(t)) return;
			backs.add(t);
			out.deep = Math.max(out.deep, t.order);
			melt(t);
		};
		/** 届いたばかりのタイル：前に見えていた絵（細かい子か、粗い祖先）と溶けて替わる */
		const melt = (t: Tile): number => {
			const f = Math.max(0.01, (now - t.born) / FADE_MS);
			t.fade = 1;
			if (f >= 1) return 1;
			let a = t.parent;
			while (a && !a.mesh) a = a.parent;
			out.fading = true;
			if (a) {
				t.fade = f;
				lay(a);
			}
			return f;
		};
		/** t の範囲を覆えたら true。覆えない所の下には、持っている一番近い祖先を敷く（在る細かいタイルは残す＝引いた時に全体が粗くならない） */
		const visit = (t: Tile): boolean => {
			const s = t.sphere();
			if (cull.hidden(s)) return true;
			t.used = this.frame;
			const d = near(s),
				slant = eye.flat ? 1 : Math.min(1, Math.abs(dot(unit(sub(eye.pos, t.center)), unit(t.center))) + 0.02);
			// 段 0 の絵は引いた時だけ（地球は湖の無い素の絵・他の星は標高が無いことが在る）
			const fine =
				t.order >= this.o.maxOrder ||
				((t.order > 0 || zoom < this.o.whole) &&
					(even >= 0
						? t.order >= even
						: ((tileSide(t.order) * px) / d) * slant ** 0.35 * (this.lite && d > eye.dist ? (eye.dist / d) ** LITE.far : 1) <=
							SPLIT));
			if (!fine) {
				let all = true;
				for (const k of t.children()) if (!visit(k)) all = false;
				if (all) return true;
				if (t.mesh) {
					lay(t);
					return true;
				}
				if (t.order === 0) want(t, "ground", -1, true);
				return false;
			}
			if (t.mesh) {
				if (t.lost && t.retry <= performance.now()) this.wants.push({ t, job: "ground", rank: rank(t) });
				const f = melt(t),
					old: Tile[] = [];
				out.ground.push(t);
				if (f < 1 && t.kids) {
					this.need = t.order;
					this.fromKids(t.kids, cull, old, 3);
					for (const k of old) {
						k.fade = -f;
						out.ground.push(k);
					}
					if (old.length) out.deep = Math.max(out.deep, t.order);
				}
				return true;
			}
			want(t, "ground", rank(t));
			// 近い祖先も 1 枚頼む（1 枚で広く埋まる）
			const a = t.ancestor(Math.max(0, t.order - 3));
			if (!a.mesh && a.used !== -this.frame) {
				a.used = -this.frame;
				want(a, "ground", rank(t) * 0.1, true);
			}
			const kept: Tile[] = [],
				full = !!t.kids && ((this.need = t.order), this.fromKids(t.kids, cull, kept, 3));
			for (const k of kept) {
				melt(k);
				out.ground.push(k);
			}
			return full; // 引いた時＝前に描いた細かい子を、在るだけ使う
		};
		for (const r of this.roots) visit(r);
		out.backs.push(...backs);
		// 1〜2 段引いた時のタイルを、手の空いた時に頼んでおく（最後の順・数えない＝待たせない）
		if (!out.missing)
			for (const g of out.ground)
				for (const d of [1, 2])
					if (g.order >= d) {
						const a = g.ancestor(g.order - d);
						if (!a.mesh) this.spare.add(a);
					}
		// 近い物から描く＝後ろの画素は深度で落ちる
		if (pitched(eye)) out.ground.sort((a, b) => len(sub(a.center, eye.pos)) - len(sub(b.center, eye.pos)));
		const stand = (job: Standing, from: number, order: number) => {
			if (zoom >= from && order >= 0)
				this.pickStanding(job, order, zoom >= BUILDINGS.feet, cull, eye, near, out, (t) => want(t, job, rank(t) * 2));
		};
		// 建物の目録は、要る所の 1 段手前で読み始める。要る所で待つ間は「揃っていない」と数える
		const raised = this.stands && this.over,
			close = raised ? SOLIDS.from : riseFrom(this.lite);
		if (this.unread && zoom >= close - 1) {
			this.o.close?.();
			if (zoom >= close) out.missing++;
		}
		const sheet = this.over ? this.sheet : null,
			built = this.standing && (!sheet?.covers || sheet.buildings);
		if (built) {
			stand("buildings", riseFrom(this.lite), this.buildingOrder);
			stand("power", WIRES.from, this.powerOrder);
		}
		if (raised && !this.unread) stand("solids", SOLIDS.from, this.buildingOrder < 0 ? SOLIDS.order : this.buildingOrder);
		if (built && dot(eye.fwd, eye.ground) > -0.9998) stand("trees", TREES.grow[0], this.buildingOrder); // 真上からは木を出さない
		if (!sheet?.covers) {
			this.pickPlaces(out, want);
			this.pickStreets(out, zoom, want);
		}
		if (sheet)
			for (const { words } of out.ground)
				if (words) {
					out.places.push(words);
					out.streets.push(words);
				}
		return out;
	}
	/** depth 段下までの子から、在る物を全部出す。隙間なく埋まれば true */
	private fromKids(kids: Tile[], cull: Pick<Cull, "hidden">, out: Tile[], depth: number): boolean {
		let all = true;
		for (const k of kids) {
			if (cull.hidden(k.sphere())) continue;
			if (k.mesh && !(this.satellite && hasPhoto(this.need, this.o.dpr) && !hasPhoto(k.order, this.o.dpr))) {
				k.used = this.frame;
				out.push(k);
			} else if (depth <= 1 || !k.kids || !this.fromKids(k.kids, cull, out, depth - 1)) all = false;
		}
		return all;
	}
	/** 測るための間だけ true：建物を、遠くまで細かい形で読む */ whole = false;
	private pickStanding(
		job: Standing,
		order: number,
		fine: boolean,
		cull: Pick<Cull, "hidden">,
		eye: Eye,
		near: (s: { c: V3; r: number }) => number,
		out: Picked,
		want: (t: Tile) => void,
	): void {
		const found: { t: Tile; d: number }[] = [],
			range = eye.dist * BUILDINGS.range;
		const visit = (t: Tile): void => {
			const b = t.sphere(),
				s = { c: b.c, r: b.r + 300 },
				d = near(s);
			if (d > range || cull.hidden(s)) return;
			if (t.order < order) {
				for (const k of t.children()) visit(k);
				return;
			}
			found.push({ t, d });
		};
		for (const r of this.roots) visit(r);
		for (const { t, d } of found.sort((a, b) => a.d - b.d).slice(0, this.whole ? 240 : BUILDINGS.maxTiles)) {
			t.used = this.frame;
			if (job === "buildings") t.allow = this.whole ? 0 : fine ? (d <= BUILDINGS.near ? 0 : FAR) : FAR | TALL;
			if (t[job]) out[job].push(t);
			if (missing({ t, job })) want(t); // 近づいた軽い箱も＝細かい形が届くまで、箱を見せておく
		}
	}
	private pickPlaces(out: Picked, want: (t: Tile, j: "places", rank: number) => void): void {
		const seen = new Set<Tile>(),
			shift = Math.round(Math.log2(this.o.dpr));
		for (const g of out.ground)
			for (const k of this.placeOrders)
				if (k <= Math.max(g.order - shift, this.placeOrders[0]) && k <= g.order) seen.add(g.ancestor(k));
		if (this.world) for (const g of out.ground) seen.add(g.ancestor(0));
		for (const t of seen) {
			t.used = this.frame;
			if (t.places) out.places.push(t);
			else want(t, "places", tileSide(t.order));
		}
	}

	/** 線の名前：手前のタイルの分だけ（遠くの道の名は出さない） */
	private pickStreets(out: Picked, zoom: number, want: (t: Tile, j: "streets", rank: number) => void): void {
		const k = STREET_ORDERS.filter(([from]) => zoom >= from).pop()?.[1],
			order = k && this.mapOrders.filter((o) => o <= k).pop();
		if (!order) return;
		const seen = new Set<Tile>();
		for (const g of out.ground) if (g.order >= order) seen.add(g.ancestor(order));
		for (const t of seen) {
			t.used = this.frame;
			if (t.streets) {
				this.named.add(t);
				out.streets.push(t);
			} else want(t, "streets", tileSide(0));
		}
		if (this.named.size > 80)
			for (const t of [...this.named].sort((a, b) => Math.abs(a.used) - Math.abs(b.used)).slice(0, 40))
				if (Math.abs(t.used) < this.frame) {
					t.streets = undefined;
					this.named.delete(t);
				}
	}
	private named = new Set<Tile>();

	/** 頼む・捨てる。動いているコマでも呼んでよい（1 回にする仕事は決まっている） */
	pump(): void {
		const now = performance.now();
		if (this.landed.length) this.o.changed(); // 着地した物が絵に入るのは次のコマ＝必ずもう 1 コマ描く
		while (this.landed.length) {
			this.landed.shift()!();
			if (performance.now() - now > LAND_MS) break;
		}
		// 待ち列はコマごとに作り直す＝もう見えない物の頼みは出ない。worker へは手が空いた時だけ渡す
		const by = (a: Want, b: Want) => a.rank - b.rank,
			list = this.wants.sort(by);
		if (!list.length && !this.ahead) for (const t of this.spare) list.push({ t, job: "ground", rank: 0 });
		for (const { t, job } of (this.ahead ? [...list.filter((w) => w.wide), ...this.ahead.sort(by)] : list).filter(missing)) {
			// missing＝選んだ後、上で着地した物をもう 1 度頼まない
			const at = this.pool.home(t);
			if (t.busy.has(job) || t.retry > now || !this.pool.free(at)) continue;
			t.busy.add(job);
			const photo = this.satellite,
				over = this.over,
				edition = over ? this.edition : 0,
				asked = this.edition,
				make = job === "buildings" ? t.allow : t.make;
			this.pool
				.ask(
					at,
					job,
					job === "ground"
						? { order: t.order, npix: t.npix, photo, over }
						: job === "buildings"
							? { order: t.order, npix: t.npix, make }
							: job === "solids"
								? { order: t.order, npix: t.npix, make }
								: { order: t.order, npix: t.npix },
				)
				.then(
					(v) => {
						this.landed.push(() => {
							t.busy.delete(job);
							if (job === "solids" && (asked !== this.edition || make !== t.make)) return;
							if (job === "ground") {
								t.plain = !photo && hasPhoto(t.order, this.o.dpr);
								t.drawn = edition;
							}
							this.keep(t, job, v, make);
						});
					},
					(e) => {
						t.busy.delete(job);
						t.retry = performance.now() + 5000;
						this.o.failed(`${job} ${t.order}/${t.npix}: ${e.message}`);
						setTimeout(this.o.changed, 5100);
					},
				)
				.finally(this.o.changed);
		}
		if (this.bytes > this.o.budget) this.trim();
	}
	/** 衛星の絵の入り切り。切っても作った絵は残し、入れた時は、絵の無いタイルだけ作り直す */
	setSatellite(on: boolean): void {
		this.satellite = on;
		if (on)
			for (const t of this.live)
				if (t.mesh && t.plain) {
					t.lost = 1;
					t.retry = 0;
				}
	}
	/** 重ねるデータの入り切り（同じ） */
	setOver(on: boolean): void {
		this.over = on;
		if (on)
			for (const t of this.live)
				if (t.mesh && t.drawn !== this.edition) {
					t.lost = 1;
					t.retry = 0;
				}
	}
	/** 頁で開いたファイルを入れ替える：前の中身の絵は、すぐに外す */
	setLocal(l: Local | null): void {
		for (const t of this.live) this.unstand(t);
		for (const t of this.bare) t.solids = undefined;
		this.bare.clear();
		this.stands = l?.raise?.mode === "ground";
		this.renew("local", l);
	}
	/** 頁のプログラムが足した層 */
	setSheet(id: string, local: Local | null): void {
		this.renew("sheet", { id, local });
	}
	/** 足した層の色を替える：新しい絵ができるまで、前の絵を残す */
	setDye(id: string, dye: Dye | null): void {
		this.renew("dye", { id, dye }, true);
	}
	/** 立てた物の無いタイル（調べ終えた印だけを持つ） */ private bare = new Set<Tile>();
	private unstand(t: Tile): void {
		if (t.solids) {
			this.bytes -= t.solids.bytes;
			t.solids.destroy();
		}
		t.solids = undefined;
	}
	/** 外の style（地図の代わりになる） */ private sheet: Sheet | null = null;
	setMercator(m: Mercator | null): void {
		this.sheet = m?.sheet ?? null;
		for (const t of this.live) t.words = null;
		this.renew("mercator", m);
	}
	/** 標高のデータを替える：全部のタイルを、新しい高さで作り直す（できるまでは、前の形のまま） */
	async setRelief(r: Relief | null): Promise<void> {
		await Promise.all(Array.from({ length: this.pool.size }, (_, i) => this.pool.ask(i, "relief", r)));
		this.edition++;
		for (const t of this.live) {
			t.lost = t.mesh ? 1 : t.lost;
			t.retry = 0;
			for (const k of ["buildings", "trees", "power"] as const) {
				const d = t[k];
				if (d) {
					this.bytes -= d.bytes;
					d.destroy();
				}
				t[k] = undefined;
			}
			this.unstand(t);
			this.bare.delete(t);
			t.make = 0;
			t.words = null;
			t.places = undefined;
			t.streets = undefined;
		}
		this.o.changed();
	}
	private renew<K extends "local" | "mercator" | "sheet" | "dye">(job: K, q: Jobs[K][0], stay = false): void {
		this.edition++;
		if (!stay) for (const t of this.live) t.mesh?.plain();
		for (let i = 0; i < this.pool.size; i++) void this.pool.ask(i, job, q).catch((e: Error) => this.o.failed(e.message));
	}
	private keep(t: Tile, job: Want["job"], v: unknown, asked: number): void {
		const add = <T extends Drawable>(d: T): T => {
			this.bytes += d.bytes;
			this.live.add(t);
			return d;
		};
		if (job === "places") t.places = v as Place[];
		else if (job === "streets") t.streets = v as Street[];
		else if (job === "buildings") {
			const b = v as Jobs["buildings"][1],
				old = t.buildings,
				make = b ? b.make : asked & TALL;
			t.buildings = b && add(this.o.gpu.addBuildings(t.center, b));
			if (old) {
				this.bytes -= old.bytes;
				old.destroy();
				if (t.buildings) t.buildings.born = old.born;
			} // 立ち上がりを、もう 1 度見せない
			if (make !== t.make) {
				t.make = make;
				this.unstand(t);
				this.bare.delete(t);
			} // 隠す三角形の番号は、網ごとに違う
		} else if (job === "solids") {
			// 模型と同じ網。建物を隠すだけのタイルも在る
			const q = v as Jobs["solids"][1],
				mesh = q?.model ? this.o.gpu.addModel(t.center, q.model) : null;
			if (!q || (!mesh && !q.cover.length)) {
				t.solids = null;
				this.bare.add(t);
			} else
				t.solids = add({
					center: t.center,
					mesh,
					cover: q.cover,
					bytes: mesh?.bytes ?? 0,
					destroy() {
						mesh?.destroy();
					},
				});
		} else if (job !== "ground") {
			const p = v as Jobs["trees"][1];
			t[job] = p && add(this.o.gpu.addProps(t.center, p));
		} else {
			const g = v as Jobs["ground"][1];
			const old = t.mesh;
			if (old) {
				this.bytes -= old.bytes;
				old.destroy();
			} else t.born = performance.now();
			t.words = g.words && t.drawn === this.edition ? g.words : null;
			t.heights = g.heights;
			t.setRange(g.min, g.max);
			t.mesh = add(this.o.gpu.addGround(t.center, g));
			t.lost = g.lost ? t.lost + 1 : 0;
			if (t.lost) {
				const wait = Math.min(3000 * 2 ** (t.lost - 1), 60000);
				t.retry = performance.now() + wait;
				setTimeout(this.o.changed, wait + 50);
			} else if ((t.plain && this.satellite) || (this.over && t.drawn !== this.edition)) t.lost = 1; // 作っている間に入れた
		}
	}
	/** 山の影。元の標高を使い回すので、いつも同じ worker へ */
	ridge(q: Jobs["ridge"][0]): Promise<Jobs["ridge"][1]> {
		return this.pool.ask(this.pool.size - 1, "ridge", q);
	}
	/** at の時に、frame 以前のタイルは画面から外れていた（at まで見えていた物も含む）、という控え */
	private marks: { at: number; frame: number }[] = [];
	/** 地図を描いていない（引いた地球の絵だけ・別の星） */ private off = false;
	/** 最後に選んだ・離れた時刻と、見回りの時計 */
	private acted = 0;
	private clock: ReturnType<typeof setTimeout> | 0 = 0;
	private mark(frame: number): void {
		this.marks.push({ at: performance.now(), frame });
	}
	private watch(): void {
		this.acted = performance.now();
		this.clock ||= setTimeout(() => {
			this.clock = 0;
			const { acted } = this;
			this.ease();
			if (performance.now() - acted < KEEP_MS + 2 * LOOK_MS) {
				this.watch();
				this.acted = acted;
			}
		}, LOOK_MS);
	}
	/** 地図を描くのをやめた（次に選ぶまで、どのタイルも見えていない） */
	away(): void {
		if (this.off) return;
		this.off = true;
		this.mark(this.frame);
		this.watch();
	}
	/** 見えなくなって KEEP_MS 経った物を手放す。絵と網は予算の SPARE まで、名前と番地の木は全部 */
	ease(): void {
		const now = performance.now(),
			old = this.marks.filter((m) => now - m.at >= KEEP_MS).length - 1; // 古い順に並んでいる
		this.mark(this.off ? this.frame : this.frame - 1);
		if (old < 0) return;
		const { frame } = this.marks[old];
		this.marks.splice(0, old);
		const idle = (t: Tile): boolean => Math.abs(t.used) <= frame;
		this.trim(this.o.budget * SPARE, idle);
		const clean = (t: Tile): boolean => {
			if (t.kids) {
				let empty = true;
				for (const k of t.kids) if (!clean(k)) empty = false;
				if (empty) {
					for (const k of t.kids) this.bare.delete(k);
					t.kids = null;
				}
			}
			if (!idle(t) || t.busy.size) return false;
			if (t.order > 0) {
				t.places = t.streets = undefined;
				this.named.delete(t);
			}
			return !t.kids && !this.live.has(t) && t.retry <= now;
		};
		this.roots.forEach(clean);
	}
	/** room より多ければ、idle な物を、しばらく使っていない物から捨てる。基底の 12 枚は残す */
	private trim(room = this.o.budget * 0.8, idle = (t: Tile): boolean => Math.abs(t.used) < this.frame - 1): void {
		for (const t of [...this.live].filter((t) => t.order > 0 && idle(t)).sort((a, b) => Math.abs(a.used) - Math.abs(b.used))) {
			if (this.bytes <= room) break;
			for (const d of [t.mesh, t.buildings, t.trees, t.power, t.solids])
				if (d) {
					this.bytes -= d.bytes;
					d.destroy();
				}
			t.mesh = null;
			t.words = null;
			t.lost = 0;
			t.heights = null;
			t.buildings = t.trees = t.power = t.solids = undefined;
			t.make = 0;
			this.live.delete(t);
		}
	}
	/** 今ある一番細かい格子から読む地面の高さ（m）。まだ無ければ null */
	heightAt(lon: number, lat: number): number | null {
		const f = lonLatToXYF(lon, lat);
		let t = this.roots[f.face],
			best: Tile | null = null;
		for (;;) {
			if (t.heights) best = t;
			if (!t.kids) break;
			const n = 2 ** (t.order + 1);
			t = t.kids[nestOf(t.order + 1, f.face, Math.floor(f.x * n), Math.floor(f.y * n)) % 4];
		}
		if (!best) return null;
		const c = cellOf(best.order, best.npix),
			n = 2 ** best.order,
			x = (f.x * n - c.ix) * GRID,
			y = (f.y * n - c.iy) * GRID;
		const x0 = Math.min(GRID - 1, Math.floor(x)),
			y0 = Math.min(GRID - 1, Math.floor(y)),
			fx = x - x0,
			fy = y - y0,
			i = y0 * (GRID + 1) + x0,
			h = best.heights!;
		return (h[i] * (1 - fx) + h[i + 1] * fx) * (1 - fy) + (h[i + GRID + 1] * (1 - fx) + h[i + GRID + 2] * fx) * fy;
	}
	/** 地図を描かない間（引いた地球の絵だけ）：新しくは頼まず、頼んだ物の着地だけを済ませる */
	land(): void {
		this.wants = [];
		this.spare.clear();
		this.ahead = null;
		this.pump();
	}
	/** 別の星を見ている間：待ち列を空け、持つ量を減らす */
	rest(): void {
		this.wants = [];
		this.spare.clear();
		this.ahead = null;
		this.away();
		this.frame += 2;
		const b = this.o.budget;
		this.o.budget = b / 5;
		this.trim();
		this.o.budget = b;
	}
	get stats(): { tiles: number; megabytes: number; loading: number } {
		return { tiles: this.live.size, megabytes: Math.round(this.bytes / 1e6), loading: this.pool.load + this.landed.length };
	}
	destroy(): void {
		this.pool.stop();
		clearTimeout(this.clock || undefined);
		this.landed = [];
		for (const t of this.live) {
			t.mesh?.destroy();
			t.buildings?.destroy();
			t.trees?.destroy();
			t.power?.destroy();
			t.solids?.destroy();
		}
		this.live.clear();
	}
}
/** 画面の上の 1 辺がこの画素数（端末の画素）を超えたら 4 つに割る。絵は 512 画素 */
const SPLIT = 600,
	/** この段までは、画面の全部を同じ段で描く（段 3 は 1 辺 約 800 km・世界で 768 枚） */ EVEN = 3;

/** この段のタイルが画面に出る、いちばん寄った zoom（傾き 60 度くらいまで）。これより寄った画素は、必ず 1 つ細かい段から先 */
export const lastZoom = (order: number, dpr: number): number => tileZoom(order, dpr) + Math.log2(SPLIT / TEX) + 0.5;

const missing = ({ t, job }: Pick<Want, "t" | "job">): boolean =>
	job === "ground" ? !t.mesh || t.lost > 0 : t[job] === undefined || (job === "buildings" && (t.make & ~t.allow) !== 0);
const pitched = (eye: Eye): boolean => dot(eye.fwd, eye.ground) > -0.95;

/** 地平線の向こうに頭が見える山の分（rad）：火星のオリンポス山でも足りる */
const PEAK = 0.12;
/** 画面の外と地平線の向こうを捨てる */
class Cull {
	private planes: V3[];
	private eye: Eye;
	private horizon: number;
	private side: V3;
	private reach: number;
	private low = A * (1 - F) - LOW;
	constructor(eye: Eye) {
		this.eye = eye;
		const tx = eye.w / 2 / eye.focal,
			ty = eye.h / 2 / eye.focal,
			{ fwd: f, right: r, up: u } = eye;
		this.planes = [along(r, f, tx), along([-r[0], -r[1], -r[2]], f, tx), along(u, f, ty), along([-u[0], -u[1], -u[2]], f, ty)].map(
			unit,
		);
		const d = len(eye.pos);
		this.side = unit(eye.pos);
		this.reach = Math.acos(Math.min(1, this.low / d)) + PEAK;
		this.horizon = Math.sqrt(Math.max(0, d * d - this.low ** 2));
	}
	hidden({ c, r }: { c: V3; r: number }): boolean {
		const p = sub(c, this.eye.pos);
		if (this.planes.some((n) => dot(n, p) < -r)) return true;
		// 星の中心から見た角で、地平線の向こうの大きいタイルを落とす（包む球で比べると、裏側の分まで残る）
		const far = len(c),
			wide = this.reach + Math.asin(Math.min(1, r / far));
		if (wide < Math.PI && dot(c, this.side) < far * Math.cos(wide)) return true;
		const top = far + r; // 地平線の向こうでも、これだけ高ければ頭が見える
		return len(p) - r > this.horizon + Math.sqrt(Math.max(0, top * top - this.low ** 2));
	}
}
