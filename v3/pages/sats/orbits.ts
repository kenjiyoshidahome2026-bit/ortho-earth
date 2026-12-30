// 衛星の軌道要素（CelesTrak の OMM・CSV）を読み、時刻の位置と速度を地球に固定した座標（m）で出す。決まりは v2（apps/sats/sats.ts）と同じ：
//   分類は名前（Starlink）と軌道の形から。軌道要素は古くなるので、元期から FAR 日より離れた時刻では、元期±FAR 日の位置で止める（場所は分からない＝目安）。
import { gmst, jdOf, parseOMM, sgp4, sgp4init } from "./sgp4.ts";
import type { OMM, Satrec } from "./sgp4.ts";
import type { V3 } from "../../src/math.ts";

export const DAY = 864e5,
	NEAR = 3,
	FAR = 30;
/** 分類（描く順＝並びの順。数の多い Starlink が一番下） */
export const KINDS: { key: string; color: V3; name: string }[] = [
	{ key: "starlink", color: [111, 157, 255], name: "Starlink" },
	{ key: "leo", color: [37, 179, 148], name: "Low Earth orbit" },
	{ key: "meo", color: [240, 154, 40], name: "Medium Earth orbit (GPS etc.)" },
	{ key: "geo", color: [236, 91, 115], name: "Geostationary orbit" },
	{ key: "heo", color: [176, 124, 242], name: "Highly elliptical orbit" },
];
/** 人の居る宇宙ステーション：番号 → 名前 */
export const STATIONS = new Map([
	[25544, "ISS"],
	[48274, "Tiangong"],
]);
const SPIN = 7.2921159e-5;

export interface Sat {
	name: string;
	norad: number;
	kind: number;
	/** 打ち上げの年（0＝分からない） */ year: number;
	/** 軌道要素の時刻（ms） */ epoch: number;
	rec: Satrec;
}
/** 1 行を欄に分ける（名前に , が在る時だけ "…" で括られている） */
export function cells(line: string): string[] {
	if (!line.includes('"')) return line.split(",");
	const out: string[] = [];
	for (const m of line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)) out.push(m[1]?.replaceAll('""', '"') ?? m[2]);
	return out;
}
export const isCsv = (text: string): boolean => text.startsWith("OBJECT_NAME,");
export function kindOf(name: string, perDay: number, ecc: number): number {
	if (name.startsWith("STARLINK")) return 0;
	if (ecc > 0.25) return 4;
	if (perDay > 11.25) return 1;
	return perDay > 0.9 && perDay < 1.1 ? 3 : 2;
}
export function readSats(text: string): Sat[] {
	const [head, ...lines] = text.split(/\r?\n/),
		keys = cells(head),
		list: Sat[] = [];
	for (const line of lines) {
		const f = cells(line);
		if (f.length < keys.length) continue;
		const o = Object.fromEntries(keys.map((k, i) => [k, f[i]]));
		try {
			const rec = sgp4init(parseOMM(o as unknown as OMM));
			if (rec.error) continue;
			list.push({
				name: o.OBJECT_NAME,
				norad: +o.NORAD_CAT_ID,
				kind: kindOf(o.OBJECT_NAME, +o.MEAN_MOTION, +o.ECCENTRICITY),
				year: parseInt(o.OBJECT_ID) || 0,
				epoch: (rec.jdEpoch - 2440587.5) * DAY,
				rec,
			});
		} catch {
			/* 壊れた行 */
		}
	}
	return list;
}
/** 位置の計算に使う時刻 */
export const held = (s: Sat, t: number): number => Math.min(s.epoch + FAR * DAY, Math.max(s.epoch - FAR * DAY, t));
/** 時刻 t（ms）の位置（m）と速度（m/s）。どちらも地球に固定した座標 */
export function stateAt(s: Sat, t: number): { at: V3; v: V3 } | null {
	const jd = jdOf(t),
		p = sgp4(s.rec, (jd - s.rec.jdEpoch) * 1440);
	if (!p) return null;
	const g = gmst(jd),
		c = Math.cos(g),
		n = Math.sin(g),
		x = p.r[0] * c + p.r[1] * n,
		y = p.r[1] * c - p.r[0] * n;
	return {
		at: [x * 1000, y * 1000, p.r[2] * 1000],
		v: [(p.v[0] * c + p.v[1] * n + SPIN * y) * 1000, (p.v[1] * c - p.v[0] * n - SPIN * x) * 1000, p.v[2] * 1000],
	};
}
/** 前後半周（長くても 1 日）の通り道。STEPS + 1 点 */
export function pathOf(s: Sat, t: number, steps = 240): V3[] {
	const span = (Math.min(1440, (2 * Math.PI) / s.rec.no) * 60000) / steps,
		from = held(s, t) - (span * steps) / 2;
	return Array.from({ length: steps + 1 }, (_, i) => stateAt(s, from + i * span)?.at).filter((p) => !!p);
}
