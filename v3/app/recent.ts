// 検索の履歴（既定は残す）：検索で行った場所を、この端末の localStorage にだけ残す。残さない事を選ぶと、残した物も消す。
import type { Hit } from "./find.ts";

const KEY = "v3.recent",
	OFF = '"off"', // 残さない事を選んだ印。履歴の代わりに入る
	MAX = 8;
type Box = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const same = (a: Hit, b: Hit): boolean =>
	a.body !== b.body
		? false
		: a.body && a.zoom === undefined && b.zoom === undefined
			? true
			: a.title === b.title && Math.abs(a.lon - b.lon) < 1e-3 && Math.abs(a.lat - b.lat) < 1e-3;
export class Recent {
	private box: Box | null;
	/** 置き場を使えない時（私用の窓など）は、いつも残さない */
	constructor(box?: Box) {
		try {
			this.box = box ?? localStorage;
			this.box.getItem(KEY);
		} catch {
			this.box = null;
		}
	}
	get usable(): boolean {
		return !!this.box;
	}
	get on(): boolean {
		return !!this.box && this.box.getItem(KEY) !== OFF;
	}
	set(on: boolean): void {
		if (on === this.on) return;
		this.box?.removeItem(KEY);
		if (!on) this.write(OFF);
	}
	get list(): Hit[] {
		try {
			const l: unknown = JSON.parse(this.box?.getItem(KEY) ?? "[]");
			return Array.isArray(l)
				? l.filter(
						(h) =>
							typeof h?.title === "string" &&
							typeof h.note === "string" &&
							(h.body || (Number.isFinite(h.lon) && Number.isFinite(h.lat))),
					)
				: [];
		} catch {
			return [];
		}
	}
	/** 行った場所を先頭へ。同じ場所は 1 つだけ */
	add({ exact: _, gsi: __, ...h }: Hit): void {
		if (this.on) this.write(JSON.stringify([h, ...this.list.filter((x) => !same(x, h))].slice(0, MAX)));
	}
	private write(s: string): void {
		try {
			this.box?.setItem(KEY, s);
		} catch {
			/* 空きが無い */
		}
	}
}
