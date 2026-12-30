// 地面に貼る層：形の多い fill・line は GeoPBF に焼いて地面の絵に入れ、fill-extrusion は立体で置く。どちらも山と建物に隠れる。形を足す部分は data/ と同じ。
import type { Globe } from "../src/globe.ts";
import { packed, rgba, ringsOf } from "../data/bake.ts";
import type { Piece } from "../data/bake.ts";
import { Ground } from "../data/index.ts";
import { evaluate, matches } from "./expr.ts";
import type { Context } from "./expr.ts";
import type { Layer, Source } from "./layers.ts";

/** 供給元の頂点がこれより多ければ、毎コマ canvas に引かずに地面に貼る */
export const MANY = 20000;
export const laid = (l: Layer, s: Source): boolean =>
	l.type === "fill-extrusion" || ((l.type === "fill" || l.type === "line") && s.points > MANY);

type Ink = Piece["fill"];
type Look = Pick<Piece, "fill" | "line" | "width" | "top" | "base">;
/** 地物 1 つの見た目。描かない物は null */
function lookOf(l: Layer, s: Source, index: number, zoom: number): Look | null {
	const { feature } = s.shapes[index],
		c: Context = { zoom, feature, state: s.states.get(feature.id!) };
	if (!matches(l.filter, c)) return null;
	const p = <T>(k: string, or: T): T => (evaluate(l.paint?.[k], c) as T) ?? or,
		ink = (k: string, alpha: number): Ink => {
			const v = rgba(p(k, "#000000"), [0, 0, 0, 255]);
			return [v[0], v[1], v[2], v[3] * alpha];
		},
		flat = { width: 0, top: 0, base: 0 };
	if (l.type === "line") return { ...flat, fill: null, line: ink("line-color", p("line-opacity", 1)), width: p("line-width", 1) };
	if (l.type === "fill-extrusion")
		return {
			...flat,
			fill: ink("fill-extrusion-color", 1),
			line: null,
			top: p("fill-extrusion-height", 0),
			base: p("fill-extrusion-base", 0),
		};
	const alpha = p("fill-opacity", 1),
		edge = p<string | null>("fill-outline-color", null);
	return { ...flat, fill: ink("fill-color", alpha), line: edge ? ink("fill-outline-color", alpha) : null, width: 1 };
}
/** 層と供給元 → 貼る形。index＝供給元の何番目か */
export function piecesOf(l: Layer, s: Source, looks: (Look | null)[]): Piece[] {
	const out: Piece[] = [];
	s.shapes.forEach(({ feature }, index) => {
		const look = looks[index];
		if (!look || (l.type === "line" && !(look.width > 0))) return;
		const g = feature.geometry!;
		for (const one of g.type === "GeometryCollection" ? g.geometries : [g]) {
			const r = ringsOf(one);
			if (r && (l.type === "line" || r.type === 2)) out.push({ index, ...r, ...look });
		}
	});
	return out;
}
/** 層 1 つ。中身が変わった時だけ焼き直し、色だけなら色の表を渡す */
export class Laid {
	readonly ground: Ground;
	private seen = "";
	private shape = "";
	private busy = false;
	private off = false;
	private on = false;
	private held = new Set<number>();
	private globe: Globe;
	constructor(globe: Globe, l: Layer, props: (i: number) => Record<string, unknown>) {
		this.globe = globe;
		this.ground = new Ground(globe, `maplibre:${l.id}`, props);
	}
	/** 毎コマ呼ぶ。式が zoom を読む層は、zoom 半分ごとに焼き直す */
	sync(l: Layer, s: Source, zoom: number, show: boolean, failed: (e: Error) => void): void {
		this.on = show;
		this.ground.show(show);
		if (!show || this.busy) return;
		const spec = JSON.stringify([l.paint, l.filter]),
			z = /"zoom"|"stops"/.test(spec) ? Math.round(zoom * 2) / 2 : 0,
			key = `${s.version} ${z} ${spec}`;
		if (key === this.seen) return;
		this.seen = key;
		const looks = s.shapes.map((_, i) => lookOf(l, s, i, z || zoom)),
			// 形の側：データ・出す物・太さと高さ・縁の有る無し
			shape = `${s.loaded} ${looks.map((q) => (q ? `${q.width},${q.top},${q.base},${q.line ? 1 : 0}` : "")).join(";")}`;
		if (shape === this.shape) {
			const dye = new Uint32Array(looks.length * 2);
			looks.forEach((q, i) => {
				if (q?.fill) dye[2 * i] = packed(q.fill);
				if (q?.line) dye[2 * i + 1] = packed(q.line);
			});
			if (this.ground.paint(dye)) return;
		}
		this.shape = shape;
		const list = piecesOf(l, s, looks);
		this.held = new Set(list.map((p) => p.index));
		this.busy = true;
		this.ground
			.set(list)
			.catch((e: Error) => this.off || failed(e))
			.finally(() => {
				this.busy = false;
			});
	}
	get shown(): boolean {
		return this.on;
	}
	/** 画面の点に在る物（一番上の 1 つ） */
	at(x: number, y: number): number[] {
		const f = this.ground.pick(x, y, 1);
		return f ? [f.index] : [];
	}
	/** 四角に、角か真ん中が入る物。 */
	within(s: Source, [x0, y0, x1, y1]: [number, number, number, number]): number[] {
		const { at } = this.globe.projector(),
			on = (q: [number, number] | null): boolean => !!q && q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1;
		return [...this.held].filter((i) => {
			const q = s.shapes[i];
			return (
				q &&
				(on(this.globe.project([(q.box[0] + q.box[2]) / 2, (q.box[1] + q.box[3]) / 2])) ||
					q.parts.some((p) => p.at.some((a) => on(at(a)))))
			);
		});
	}
	remove(): void {
		this.off = true;
		this.ground.remove();
	}
}
