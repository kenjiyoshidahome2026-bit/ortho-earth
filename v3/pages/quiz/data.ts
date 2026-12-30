// 国・首都・国旗・地形の台帳（World の NationDB・CityDB・TerrainDB＝GitHub Pages の ortho-data）を、クイズの 1 件（QuizCountry）に平らにする。
import { TERRAIN_GROUP, terrainTier } from "./quiz.ts";
import type { QuizCountry } from "./quiz.ts";

export const DATA = "https://kenjiyoshidahome2026-bit.github.io/ortho-data/globe/";
type En = { en?: string };
type Names = Record<string, { name?: string } | undefined>;
interface Nation {
	key: string;
	iso?: string[];
	name?: En;
	capital?: string;
	region?: number;
	population?: (number | null)[];
	area?: number;
	un?: string;
	territory?: string;
	conflict?: string;
	coord?: number[];
}
interface City {
	qid: string;
	name?: En;
}
interface Terrain {
	qid: string;
	category: string;
	rank?: number | null;
	name: En;
	coord?: number[];
	area?: number;
	elevation?: number;
	length?: number;
}
const read = async <T>(file: string): Promise<T> => {
	const r = await fetch(DATA + file, { credentials: "omit" });
	if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
	return r.json() as Promise<T>;
};
/** <台帳>.i18n/<言語>.json の名前。英語は台帳の中の名前を使う。読めなければ英語のまま */
const namesOf = async (db: string, part: string, lang: string): Promise<Names> =>
	lang === "en"
		? {}
		: read<Record<string, Names>>(`${db}.i18n/${lang}.json`).then(
				(v) => v[part] ?? {},
				(e: unknown) => (console.warn(e), {}),
			);
export const flagURL = (key: string): string => `${DATA}flags/${encodeURIComponent(key)}.svg`;

export async function loadCountries(lang: string): Promise<QuizCountry[]> {
	const [nations, cities, N, C, flags] = await Promise.all([
		read<{ items: Nation[] }>("NationDB.json"),
		read<{ items: City[] }>("CityDB.json"),
		namesOf("NationDB", "nations", lang),
		namesOf("CityDB", "cities", lang),
		// 旗が在るかは目録で見る。目録が読めない時は、自分の旗を信じる
		read<{ files: Record<string, string> }>("manifest.json").then(
			(m) => new Set(Object.keys(m.files)),
			() => null,
		),
	]);
	const byId = new Map(cities.items.map((c) => [c.qid, c])),
		has = (k: string): boolean => !flags || flags.has(`flags/${k}.svg`);
	return nations.items.map((n): QuizCountry => {
		const city = n.capital ? byId.get(n.capital) : undefined;
		return {
			key: n.key,
			iso2: n.iso?.[0] ?? "",
			name: N[n.key]?.name || n.name?.en || n.key,
			nameEn: n.name?.en || n.key,
			capital: city ? C[city.qid]?.name || city.name?.en || "" : "",
			capitalEn: city?.name?.en ?? "",
			region: String(n.region ?? ""),
			// [年, 最新, 前年…]（欠測は null）
			population: n.population?.slice(1).find((v) => v) ?? 0,
			area: n.area ?? 0,
			un: n.un ?? null,
			territory: n.territory ?? null,
			conflict: n.conflict ?? null,
			flagKey: has(n.key) ? n.key : n.territory && has(n.territory) ? n.territory : null,
			coord: n.coord ?? null,
		};
	});
}
const far = (a: number[], b: number[]): number => {
	const x = (((a[0] - b[0] + 540) % 360) - 180) * Math.cos(((a[1] + b[1]) * Math.PI) / 360),
		y = a[1] - b[1];
	return x * x + y * y;
};
/** 地形。地域＝代表点に一番近い国の地域（大陸と大洋は、どの地域にも入れない＝「世界」でだけ出る） */
export async function loadTerrains(lang: string, countries: QuizCountry[]): Promise<QuizCountry[]> {
	const [db, N] = await Promise.all([read<{ items: Terrain[] }>("TerrainDB.json"), namesOf("TerrainDB", "terrains", lang)]);
	// 小島の領土に引っ張られないように、主権国家と大きな領土だけと比べる
	const lands = countries.filter((c) => c.coord && +c.region && (c.un || c.area >= 1e5)),
		near = (at: number[]): QuizCountry[] =>
			lands
				.map((c) => [far(at, c.coord!), c] as const)
				.sort((a, b) => a[0] - b[0])
				.slice(0, 2)
				.map((x) => x[1]);
	return db.items
		.filter((d) => d.coord && TERRAIN_GROUP[d.category])
		.map((d): QuizCountry => {
			const by = d.category === "continent" || d.category === "ocean" ? [] : near(d.coord!),
				nameEn = d.name.en ?? d.qid;
			return {
				key: d.qid,
				iso2: "",
				name: N[d.qid]?.name || nameEn,
				nameEn,
				capital: "",
				capitalEn: "",
				region: by[0]?.region ?? "",
				population: 0,
				area: d.area ?? 0,
				un: null,
				territory: null,
				conflict: null,
				flagKey: null,
				coord: d.coord!,
				category: d.category,
				group: TERRAIN_GROUP[d.category],
				tier: terrainTier(d.rank),
				elevation: d.elevation ?? null,
				length: d.length ?? null,
				near: by.map((c) => c.name),
			};
		});
}
