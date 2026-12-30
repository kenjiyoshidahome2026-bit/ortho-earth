// 時刻で出たり消えたりする図形（CZML の availability と show）：地物ごとに分けて持ち、出ている物だけを 1 つの Local に組む。組み直すのは、出入りがあった時だけ。
import { buildGeoPBF, headOf, readGeoPBF } from "../src/geopbf.ts";
import type { Local } from "../src/overlay.ts";
import { pack } from "./pack.ts";
import type { Wish } from "./pack.ts";
import { inside, shownAt } from "./track.ts";
import type { Interval } from "./track.ts";

/** 地物の番号を入れる属性（札には出ない） */
export const MARK = "@i";
export interface When {
	avail: Interval[] | null;
	show: unknown;
}
export interface Moments {
	name: string;
	head: Uint8Array;
	pieces: (When & { bytes: Uint8Array })[];
	bounds: Local["bounds"];
	credit?: string;
	wish: Wish;
}
/** b＝MARK に番号の入った GeoPBF。when＝番号ごとの、出ている時 */
export function momentsOf(b: Uint8Array, name: string, when: (When | null)[], bounds: Local["bounds"], wish: Wish): Moments {
	const pieces: Moments["pieces"] = [];
	readGeoPBF(b, [MARK], ({ from, to, shapes }) => {
		const w = when[Number(shapes[0]?.props[MARK])];
		pieces.push({ bytes: b.slice(from, to), avail: w?.avail ?? null, show: w?.show });
	});
	return { name, head: headOf(b), pieces, bounds, wish };
}
export const outAt = ({ pieces }: Moments, ms: number): number[] =>
	pieces.flatMap((p, i) => (inside(p.avail, ms) && shownAt(p.show, ms) ? [i] : []));
export function compose(m: Moments, out: number[]): Local {
	const l = out.map((i) => m.pieces[i].bytes),
		all = new Uint8Array(l.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of l) {
		all.set(p, at);
		at += p.length;
	}
	return {
		...pack(buildGeoPBF(m.head, all) as Uint8Array<ArrayBuffer>, m.name, undefined, { bottom: "ground", ...m.wish }),
		bounds: m.bounds,
		count: m.pieces.length,
		...(m.credit && { credit: m.credit }),
	};
}
