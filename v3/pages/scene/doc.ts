// シーンの編集の芯：台本（.scenes の JSON）と、やり直しの控え。画面には触らない。
import { parseHash } from "../../src/camera.ts";
import { reel, readScript } from "../../drop/scenes.ts";
import type { Reel, Script } from "../../drop/scenes.ts";

export type Row = Record<string, unknown>;
export interface Doc {
	type: "scenes";
	frame: string;
	title?: string;
	scenes: Row[];
	[k: string]: unknown;
}
export const FRAMES: Record<string, [number, number]> = { "16:9": [16, 9], "9:16": [9, 16], "1:1": [1, 1], "4:3": [4, 3] };
export const blank = (): Doc => ({ type: "scenes", title: "", frame: "16:9", waitLoading: true, scenes: [] });
/** 読んだ JSON → 台本。台本でなければ null */
export function docOf(o: unknown): Doc | null {
	const d = o as Partial<Doc> | null;
	if (d?.type !== "scenes" || !Array.isArray(d.scenes)) return null;
	return { ...blank(), ...d, scenes: d.scenes.filter((r) => r && typeof r === "object") };
}
export type Move = "view" | "glide" | "fade" | "dissolve";
const KEYS = ["view", "glide", "fade"] as const;
export const isVia = (r: Row): boolean => typeof r.via === "string" && !KEYS.some((k) => r[k]);
export const hashOf = (r: Row): string => String(KEYS.map((k) => r[k]).find(Boolean) ?? r.via ?? "");
export const moveOf = (r: Row): Move => (r.fade ? (r.dissolve === true ? "dissolve" : "fade") : r.glide ? "glide" : "view");
/** 行の視点を替える（移り方はそのまま） */
export function aim(r: Row, hash: string): void {
	r[isVia(r) ? "via" : (KEYS.find((k) => r[k]) ?? "view")] = hash;
}
/** 移り方を替える（視点はそのまま） */
export function setMove(r: Row, m: Move): void {
	const h = hashOf(r);
	for (const k of [...KEYS, "dissolve"]) delete r[k];
	r[m === "dissolve" ? "fade" : m] = h;
	if (m === "dissolve") r.dissolve = true;
	if (m === "view") delete r.travel;
}
/** 文字に入っている視点（共有の URL でもよい） */
export const hashesIn = (text: string): string[] =>
	[...text.matchAll(/#-?\d+(?:\.\d+)?\/-?\d+(?:\.\d+)?\/-?\d+(?:\.\d+)?(?:\/[^\s"'<>#]+)*/g)]
		.map((m) => m[0])
		.filter((h) => parseHash(h));

/** 言葉の欄は、文字か、言語ごとの表 */
export const wordOf = (v: unknown, lang: string): string =>
	typeof v === "string" ? v : v && typeof v === "object" ? String((v as Record<string, unknown>)[lang] ?? "") : "";
export function putWord(o: Record<string, unknown>, k: string, v: string, lang: string): void {
	const now = o[k];
	if (now && typeof now === "object") {
		const all = { ...(now as Record<string, string>), [lang]: v };
		if (!v) delete all[lang];
		if (Object.keys(all).length) o[k] = all;
		else delete o[k];
	} else if (v) o[k] = v;
	else delete o[k];
}

const ease = (x: number): number => x * x * (3 - 2 * x);
/** 途中の点を、道の始まりから s 秒の所へ動かす時の、その区間の秒。before＝手前までの秒・after＝後ろの秒（道は全体に緩急が付くので、解いて求める） */
function leg(s: number, before: number, after: number): number {
	let a = 0,
		b = 600;
	for (let i = 0; i < 40; i++) {
		const x = (a + b) / 2,
			all = before + x + after;
		if (s < all && ease(s / all) * all < before + x) b = x;
		else a = x;
	}
	return a;
}

/** 秒の線の上のつまみ。row＝台本の行 */
export interface Grip {
	row: number;
	key: "hold" | "travel";
	at: number;
	/** 秒 → 書く値 */ value(s: number): number;
}
export interface Plan {
	script: Script;
	reel: Reel;
	/** 台本の行 → 場面の番号（どこにも入らない行は -1） */ step: number[];
	grips: Grip[];
}
export function planOf(doc: Doc, width: number, height: number): Plan | null {
	const script = readScript(doc);
	if (!script) return null;
	const r = reel(script, width, height),
		step = doc.scenes.map(() => -1),
		grips: Grip[] = [];
	script.steps.forEach((q, i) => {
		const m = r.marks[i],
			row = q.row!;
		step[row] = i;
		const all = m.land - m.from,
			// 点ごとの、着くまでの秒の和（緩急を戻した物）
			sums = [0, ...m.knots.map((k) => ease((k - m.from) / all) * all)];
		(q.path ?? []).slice(0, -1).forEach((p, k) => {
			step[p.row!] = i;
			grips.push({ row: p.row!, key: "travel", at: m.knots[k], value: (s) => leg(s - m.from, sums[k], all - sums[k + 1]) });
		});
		if (q.how === "fade") grips.push({ row, key: "travel", at: m.land, value: (s) => (s - m.from - 0.3) / 2 });
		else if (q.how === "dissolve") grips.push({ row, key: "travel", at: m.land, value: (s) => s - m.from - 0.3 });
		else if (q.how === "glide" || q.how === "path")
			grips.push({ row, key: "travel", at: m.land, value: (s) => s - m.from - sums.at(-1)! });
		if (!q.slide) grips.push({ row, key: "hold", at: m.to, value: (s) => s - m.land });
	});
	return { script, reel: r, step, grips };
}

/** やり直し：台本は小さい JSON なので、丸ごと控える */
export class History<T> {
	private back: string[] = [];
	private ahead: string[] = [];
	private now: () => T;
	constructor(now: () => T) {
		this.now = now;
	}
	get can(): [undo: boolean, redo: boolean] {
		return [this.back.length > 0, this.ahead.length > 0];
	}
	/** 変える前に呼ぶ */
	keep(): void {
		const s = JSON.stringify(this.now());
		if (this.back.at(-1) !== s) this.back.push(s);
		if (this.back.length > 100) this.back.shift();
		this.ahead = [];
	}
	step(undo: boolean): T | null {
		const [from, to] = undo ? [this.back, this.ahead] : [this.ahead, this.back],
			s = from.pop();
		if (s === undefined) return null;
		to.push(JSON.stringify(this.now()));
		return JSON.parse(s) as T;
	}
}
