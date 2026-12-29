// 3D Tiles・I3S の、どのタイルを描くかを選ぶ（頁の側）。粗さが画面で 16 px を下回る所まで細かくし、細かい方が揃うまでは親を出しておく。読むのは worker（tree.ts）。選び方は V2 と同じ。
import { along, dot, len, sub, unit } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Eye } from "../src/camera.ts";
import type { ModelMesh, PointMesh, Posed, Speck, Veil } from "../src/gpu.ts";
import type { Globe, Swarm } from "../src/globe.ts";
import { hitGrid } from "./voxels.ts";
import type { Look } from "./grid.ts";
import type { GridMesh, GridVeil } from "./grid-draw.ts";
import type { Feature } from "../src/overlay.ts";
import type { SplatMesh, SplatVeil } from "./splat-draw.ts";
import type { Tile3D } from "./tile3d.ts";
import type { Sheet, TreeInfo } from "./tree.ts";

/** 頁 → worker：枝や中身を頼む・取り消す */
export type TwigAsk = { twig: "more" | "tile" | "drop"; id: number };
/** worker → 頁 */
export type TreeReport = { type: "tree"; info: TreeInfo; first: Sheet[] } | { type: "twigs"; id: number; /** 中身を頼んだら、枝だった */ instead: boolean; twigs: Sheet[] } | { type: "tile"; id: number; tile: Tile3D } | { type: "gone"; id: number; /** 頼んだ物 */ what: "more" | "tile"; /** null＝取り消した */ why: string | null };
interface Twig extends Sheet { kids: Twig[]; state: "none" | "asked" | "here" | "lost"; grown: "none" | "asked" | "here" | "lost"; solids: ModelMesh[]; dots: PointMesh[]; splats: SplatMesh[]; grids: GridMesh[]; credits: string[]; bytes: number; used: number }
interface Want { n: Twig; own: number; group: number; parent: number }

/** 目から箱までの近さ */
export const gapTo = (o: V3, axes: V3[]): number => Math.sqrt(axes.reduce((s, a) => { const l = len(a); if (l < 1e-9) return s; const e = Math.abs(dot(o, a)) / l - l; return e > 0 ? s + e * e : s; }, 0));

export class Tileset implements Swarm {
	/** Gaussian splat と格子を描く物（初めて届いた時に作る） */ private splats?: SplatVeil; private grids?: GridVeil; private look: Look; private lang: string; private last: Eye | null = null;
	readonly info: TreeInfo; posed: Posed[] = []; private worker: Worker; private globe: Globe; private all = new Map<number, Twig>(); private root!: Twig; private small: boolean; private most: number;
	private asked = 0; private loaded = 0; private turn = 0; private eye = ""; private stale = true; private specks: Speck[] = []; private shown = new Set<Twig>(); private said: string; private host: string | undefined;
	/** 重くなり過ぎた時に、粗くする倍率 */ private rough = 1;
	constructor(globe: Globe, worker: Worker, info: TreeInfo, first: Sheet[], small: boolean, look: Look, lang: string, host?: string) { this.look = look; this.lang = lang; this.globe = globe; this.worker = worker; this.info = info; this.small = small; this.most = small ? 160e6 : 512e6; this.host = host; this.said = this.words([]); this.add(first); this.root = this.all.get(first[0].id)!; }
	get veil(): Veil | undefined { const { splats: s, grids: g } = this; return s && g ? { prepare: (...a) => s.prepare(...a), draw: (...a) => s.draw(...a), over: (...a) => g.over(...a) } : s ?? g; }
	hit(x: number, y: number): Feature | null { return this.grids && this.last ? hitGrid(this.globe, this.last, this.grids.shown, this.grids.look, x, y, this.lang) : null; }
	get busy(): boolean { return this.asked > 0; }
	get credit(): string { return this.said; }
	/** 描いているタイルの数 */
	get tiles(): number { return this.shown.size; }
	private words(more: string[]): string { return [...new Set([this.info.credit, ...more].filter(Boolean))].slice(0, 12).join("; ") || this.host || ""; }
	private add(l: Sheet[]): void { for (const s of l) { const t: Twig = { ...s, kids: [], state: "none", grown: s.more ? "none" : "here", solids: [], dots: [], splats: [], grids: [], credits: [], bytes: 0, used: 0 }; this.all.set(s.id, t); this.all.get(s.parent)?.kids.push(t); } }
	private ask(twig: TwigAsk["twig"], id: number): void { if (twig !== "drop") this.asked++; this.worker.postMessage({ twig, id } satisfies TwigAsk); }
	/** worker の答え */
	heard(m: TreeReport): void {
		if (m.type === "tile" && m.tile.grids.length && !this.grids) return void import("./grid-draw.ts").then(({ gridVeil }) => { if (this.over) return; this.grids ??= gridVeil(this.globe, this.look); this.heard(m); }, e => { if (!this.over) this.heard({ type: "gone", id: m.id, what: "tile", why: String(e) }); });
		if (m.type === "tile" && m.tile.splats.length && !this.splats) return void import("./splat-draw.ts").then(({ veilFor }) => { if (this.over) return; this.splats ??= veilFor(this.globe); this.heard(m); }, e => { if (!this.over) this.heard({ type: "gone", id: m.id, what: "tile", why: String(e) }); });
		if (m.type === "tree") return; const t = this.all.get(m.id)!; this.asked--; this.stale = true;
		if (m.type === "twigs") { if (m.instead) { t.state = "none"; t.has = false; } this.add(m.twigs); t.grown = "here"; }
		else if (m.type === "tile") { t.solids = m.tile.solids.map(s => this.globe.addMesh(s.center, s.model)); t.dots = m.tile.dots.map(d => this.globe.addPoints(d.center, d.data, d.count, d.gap)); t.splats = m.tile.splats.map(s => this.splats!.add(s)); t.grids = m.tile.grids.map(g => this.grids!.add(g)); t.credits = m.tile.credits; t.bytes = [...t.solids, ...t.dots, ...t.splats, ...t.grids].reduce((s, q) => s + q.bytes, 0); t.state = "here"; this.loaded += t.bytes; }
		else { if (m.why) console.warn(`${this.info.name}: ${m.why}`); if (m.what === "more") t.grown = m.why ? "lost" : "none"; else t.state = m.why ? "lost" : "none"; }
		this.globe.redraw();
	}
	pick(eye: Eye): Speck[] { this.last = eye; const key = [...eye.pos, ...eye.fwd, ...eye.up, eye.w, eye.h, eye.focal].join(), moved = key !== this.eye; if (moved || this.stale) { this.eye = key; this.stale = false; this.choose(eye, moved); } return this.specks; }
	private choose(eye: Eye, moved: boolean): void {
		const tx = eye.w / 2 / eye.focal, ty = eye.h / 2 / eye.focal, { fwd: f, right: r, up: u } = eye, back = (a: V3): V3 => [-a[0], -a[1], -a[2]], sides = [along(r, f, tx), along(back(r), f, tx), along(u, f, ty), along(back(u), f, ty)].map(unit), high = len(eye.pos), top = unit(eye.pos), edge = 6.35e6 ** 2 / Math.max(high, 6.35e6), turn = ++this.turn, most = (this.small ? 24 : 16) * this.rough, want: Want[] = [];
		/** 目からの近さ。画面の外と、地平線の向こうは null */
		const near = (n: Twig): { d: number; mid: number } | null => { const o = sub(n.c, eye.pos); if (sides.some(s => dot(s, o) < -(n.axes ? Math.min(n.r, n.axes.reduce((m, a) => m + Math.abs(dot(s, a)), 0)) : n.r)) || dot(n.c, top) + n.r < edge) return null; const mid = Math.max(1, len(o)); return { mid, d: Math.max(1, n.axes ? gapTo(o, n.axes) : mid - n.r) }; };
		const need = (n: Twig, own: number, group: number): boolean => { if (n.state === "none") want.push({ n, own, group, parent: n.parent }); return n.state === "here" || n.state === "lost"; };
		/** 戻り＝描く物が全部揃っている。group＝親の粗さ（読む順）。held＝親が、この塊の揃うまで代わりに出ている */
		const walk = (n: Twig, out: Twig[], group: number, held: boolean): boolean => {
			const at = near(n), I = n.px !== null;
			if (!at) { if (!held || I || !n.has) return true; n.used = turn; return need(n, 0, group); }   // 画面の外の兄弟も、揃うのを待つ（見回した時に、親へ戻ってちらつかない）
			n.used = turn; const wide = I ? 2 * n.r * eye.focal / at.mid : n.ge * eye.focal / at.d, put = (): void => { if (n.state === "here") out.push(n); }; if (I && wide < 2) return true;
			const fine = I ? wide <= n.px! * this.rough && n.has : wide <= most && n.has;
			if (!fine && n.grown === "none") { n.grown = "asked"; this.ask("more", n.id); }
			if (fine || n.grown === "lost" || n.grown === "here" && !n.kids.length) { if (!n.has) return true; const ok = need(n, wide, group); put(); return ok; }
			if (n.grown === "asked") { if (n.has) { const ok = need(n, wide, group); put(); return ok; } return false; }
			if (n.add) { let ok = true; if (n.has) { ok = need(n, wide, group); put(); } for (const k of n.kids) ok = walk(k, out, wide, false) && ok; return ok; }
			const mark = out.length; let ok = true; for (const k of n.kids) ok = walk(k, out, wide, n.has) && ok; if (ok || !n.has) return ok;
			out.length = mark; need(n, wide, group); put(); return n.state === "here";   // 子が揃うまでは親
		};
		const out: Twig[] = []; walk(this.root, out, Infinity, false); this.shown = new Set(out);
		this.posed = out.flatMap(n => n.solids.map(mesh => ({ mesh, chosen: false }))); this.specks = out.flatMap(n => n.dots.map(mesh => ({ mesh, center: mesh.center }))); if (this.splats) this.splats.shown = out.flatMap(n => n.splats.map(mesh => ({ mesh, center: mesh.center }))); if (this.grids) this.grids.shown = out.flatMap(n => n.grids); const words = this.words(out.flatMap(n => n.credits)); if (words !== this.said) { this.said = words; queueMicrotask(() => this.globe.credited()); }
		for (const n of this.all.values()) if (n.state === "asked" && n.used !== turn) this.ask("drop", n.id);
		let left = (this.small ? 3 : 6) - [...this.all.values()].reduce((s, n) => s + +(n.state === "asked"), 0); want.sort((a, b) => b.group - a.group || a.parent - b.parent || b.own - a.own); for (const { n } of want) { if (left-- <= 0) break; n.state = "asked"; this.ask("tile", n.id); }
		// 使っていない物を、古い順に捨てる。それでも越える時は、全体を粗くする
		if (this.loaded > this.most) for (const n of [...this.all.values()].filter(n => n.state === "here" && n.bytes && n.used !== turn).sort((a, b) => a.used - b.used)) { if (this.loaded <= this.most * 0.85) break; this.drop(n); }
		const live = this.loaded > this.most ? this.loaded : [...this.all.values()].reduce((s, n) => s + (n.used === turn ? n.bytes : 0), 0);
		if (live > this.most && this.rough < 16) { this.rough *= 1.25; this.stale = true; queueMicrotask(() => this.globe.redraw()); } else if (moved && this.rough > 1 && live < this.most / 2) this.rough = Math.max(1, this.rough / 1.25);
	}
	private drop(n: Twig): void { this.loaded -= n.bytes; for (const q of [...n.solids, ...n.dots, ...n.splats, ...n.grids]) q.destroy(); n.solids = []; n.dots = []; n.splats = []; n.grids = []; n.bytes = 0; n.state = "none"; }
	private over = false;
	destroy(): void { this.over = true; this.worker.terminate(); this.splats?.destroy(); this.grids?.destroy(); for (const n of this.all.values()) for (const q of [...n.solids, ...n.dots]) q.destroy(); this.all.clear(); this.posed = []; this.specks = []; this.shown.clear(); }
}
