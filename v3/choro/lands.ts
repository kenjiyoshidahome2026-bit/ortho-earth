// 国の形と台帳：形は世界時計の頁と同じ clock-lands.geopbf（Natural Earth 5000 万分の 1）、数字は World の NationDB。海外の県と領は、台帳に合わせて本国から分ける。
import { readGeoPBF } from "../src/geopbf.ts";
import type { Shape } from "../src/geopbf.ts";
import { asset } from "../src/home.ts";
import { gunzip } from "../src/mercator.ts";
import { DATA } from "../pages/quiz/data.ts";

type Series = (number | null)[];
/** 台帳の 1 件。年ごとの値は [一番新しい年, 値, 前の年の値, …] */
export interface Row {
	key: string;
	name: { en: string };
	iso?: (string | number | null)[];
	ioc?: string;
	qid?: string;
	official?: string;
	wiki?: { en?: string };
	region?: number;
	area?: number;
	[stat: string]: unknown;
}
export interface Land {
	row: Row;
	name: string;
	rings: number[][][];
}
type Names = Record<string, { name?: string; wiki?: string; official?: string } | undefined>;
/** 形の台帳に独立して無い所：[形の記号, 西, 南, 東, 北, 台帳の鍵]。輪がこの中に在れば、その鍵の物 */
const APART: [string, number, number, number, number, string][] = [
	["FRA", 44, -14, 46, -12, "YT"],
	["FRA", 55, -22, 56, -20, "RE"],
	["FRA", -62, 15.8, -61, 17, "GP"],
	["FRA", -62, 14, -60, 15, "MQ"],
	["FRA", -55, 2, -51, 6, "GF"],
	["NOR", 10, 74, 34, 81, "SJ"],
	["NLD", -69, 12, -62, 18, "BQ"],
	["IOA", 105, -11, 106, -10, "CX"],
	["IOA", 96, -13, 97, -12, "CC"],
	["RUS", 32, 44, 36.7, 46.3, "B89"], // クリミア：台帳では独立した 1 件（係争地）
];
const OWN: Record<string, string> = { SOL: "SO", CYN: "CY" };
export function ownerOf(a3: string, iso: string | undefined, ring: ArrayLike<number>): string | undefined {
	const inside = ([, w, s, e, n]: (typeof APART)[number]): boolean => {
		for (let i = 0; i < ring.length; i += 2) if (ring[i] < w || ring[i] > e || ring[i + 1] < s || ring[i + 1] > n) return false;
		return true;
	};
	return APART.find((x) => x[0] === a3 && inside(x))?.[5] ?? OWN[a3] ?? iso;
}
/** 形を、台帳の鍵ごとに集める */
export function gather(shapes: Shape[]): Map<string, number[][][]> {
	const out = new Map<string, number[][][]>();
	for (const s of shapes)
		if (s.type === 2)
			for (const p of s.parts) {
				const k = ownerOf(String(s.props.a3), s.props.iso as string | undefined, p);
				if (!k) continue;
				if (!out.has(k)) out.set(k, []);
				out.get(k)!.push(Array.from({ length: p.length / 2 }, (_, i) => [p[2 * i], p[2 * i + 1]]));
			}
	return out;
}
/** 境を分け合う国の組（丸めた後も、境の点は両方の国で同じ） */
export function neighbours(lands: { rings: number[][][] }[]): [number, number][] {
	const at = new Map<string, number>(),
		out = new Map<string, [number, number]>();
	lands.forEach((l, i) => {
		for (const [x, y] of l.rings.flat()) {
			const k = `${x},${y}`,
				j = at.get(k) ?? i;
			if (j !== i) out.set(`${j}-${i}`, [j, i]);
			at.set(k, i);
		}
	});
	return [...out.values()];
}
const read = async <T>(file: string): Promise<T> => {
	const r = await fetch(DATA + file, { credentials: "omit" });
	if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
	return r.json() as Promise<T>;
};
export interface World {
	lands: Land[];
	updated: string;
	/** 名前か記号で国を引くための、手掛かり */ clues: { codes: unknown[]; names: unknown[] }[];
}
const namesIn = (lang: string): Promise<Names> =>
	lang === "en"
		? Promise.resolve({})
		: read<{ nations?: Names }>(`NationDB.i18n/${lang}.json`).then(
				(d) => d.nations ?? {},
				(e: unknown) => (console.warn(e), {}),
			);
export async function openWorld(lang: string): Promise<World> {
	const [db, own, ja, shapes] = await Promise.all([
			read<{ updated: string; items: Row[] }>("NationDB.json"),
			namesIn(lang),
			namesIn("ja"),
			fetch(asset("pages/clock-lands.geopbf"))
				.then((r) => {
					if (!r.ok) throw new Error(`HTTP ${r.status}`);
					return r.arrayBuffer();
				})
				.then((b) => gunzip(new Uint8Array(b)))
				.then((b) => gather(readGeoPBF(b))),
		]),
		lands = db.items.flatMap((row): Land[] => {
			const rings = shapes.get(row.key);
			return rings ? [{ row, rings, name: own[row.key]?.name || row.name.en }] : [];
		});
	return {
		lands,
		updated: db.updated.slice(0, 10),
		clues: lands.map(({ row: r }) => ({
			codes: [r.key, ...(r.iso ?? []), r.ioc, r.qid],
			names: [
				r.name.en,
				r.wiki?.en,
				r.official?.replace("_", r.name.en),
				...[own, ja].flatMap((n) => {
					const e = n[r.key];
					return [e?.name, e?.wiki, /[(（]([^)）]+)[)）]/.exec(e?.official ?? "")?.[1]];
				}),
			],
		})),
	};
}

export interface Theme {
	label: string;
	unit?: string;
	from?: string;
	how: "quantile" | "kinds" | "patches";
	tone?: "blue" | "green" | "orange" | "purple";
	/** 年ごとの値の欄 */ stat?: string;
	/** 欄の値に掛ける数 */ times?: number;
	/** 面積で割る */ dense?: boolean;
}
const UN = "United Nations Population Division",
	BANK = "World Bank / IMF";
/** ?choro= の名前（v2 と同じ） */
export const THEMES: Record<string, Theme> = {
	political: { label: "Political", how: "patches" },
	region: { label: "Region", how: "kinds" },
	population: { label: "Population", how: "quantile", tone: "blue", stat: "population", from: UN },
	density: { label: "Population", unit: "/km²", how: "quantile", tone: "blue", stat: "population", dense: true, from: UN },
	gdp: { label: "Nominal GDP", unit: "US$", how: "quantile", tone: "green", stat: "gdp", times: 1e6, from: BANK },
	gdppc: { label: "GDP per Capita", unit: "US$", how: "quantile", tone: "orange", stat: "gdppc", from: BANK },
	ppppc: { label: "GDP (PPP) per Capita", unit: "US$", how: "quantile", tone: "orange", stat: "ppppc", from: BANK },
	gnipc: { label: "GNI per Capita", unit: "US$", how: "quantile", tone: "orange", stat: "gnipc", from: "World Bank" },
	hdi: { label: "Human Development Index", how: "quantile", tone: "purple", stat: "hdi", from: "Human Development Report, UNDP" },
	homicide: {
		label: "Intentional homicide rate",
		unit: "/100k",
		how: "quantile",
		tone: "purple",
		stat: "homicide",
		from: "World Bank (UNODC)",
	},
	area: { label: "Area", unit: "km²", how: "quantile", tone: "green" },
};
export const REGIONS = ["", "Europe", "Africa", "Asia", "North America", "South America", "Oceania/Antarctica"];
/** その年（無ければ、値の在る一番新しい年）の値と、その年 */
export function valueIn(a: unknown, year: number | null): { value: number; year: number } | null {
	if (!Array.isArray(a) || a[0] < 1900) return null; // 年の分からない値（-1）は使わない
	const [last, ...v] = a as Series,
		i = year === null ? v.findIndex((x) => x !== null) : last! - year,
		value = v[i];
	return value === undefined || value === null || value <= 0 ? null : { value, year: last! - i };
}
/** 値の在る年の範囲 */
export function yearsOf(lands: Land[], stat: string): [number, number] | null {
	const all = lands.map((l) => l.row[stat] as Series).filter((a) => Array.isArray(a) && a.length > 1 && a[0]! >= 1900);
	return all.length ? [Math.min(...all.map((a) => a[0]! - a.length + 2)), Math.max(...all.map((a) => a[0]!))] : null;
}
