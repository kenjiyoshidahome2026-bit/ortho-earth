// 国の台帳（World の NationDB・CityDB・LanguageDB・CurrencyDB＝GitHub Pages の ortho-data）を、一覧で使う形にする。
import type { Titles } from "../wiki.ts";
import { DATA } from "../quiz/data.ts";
import { FILTERS, REGIONS, STATS } from "./lists.ts";
import type { Stat } from "./lists.ts";

interface Entry {
	name?: string;
	wiki?: string;
	official?: string;
	yomi?: string;
}
type Entries = Record<string, Entry | undefined>;
interface Row {
	name?: { en?: string };
	wiki?: { en?: string };
}
type Series = (number | null)[];
type NationRow = Row & {
	key: string;
	official?: string;
	region?: number;
	iso?: [string, string, number | null];
	ioc?: string;
	un?: string;
	capital?: string;
	capitalNote?: { defacto?: string; changed?: [number, string]; multi?: Record<string, string>; text?: string };
	territory?: string;
	conflict?: string;
	area?: number;
	coord?: number[];
	languages?: string[];
	currency?: string[];
	anthem?: string;
} & Partial<Record<Stat, Series>>;
/** 名前と記事の在る物（都市・言語・通貨） */
export interface Named {
	key: string;
	name: string;
	nameEn: string;
	/** 並べる時の読み */ sort: string;
	titles: Titles;
}
/** 年ごとの値。last＝最後に値の在る年、by＝新しい年から（欠けた年は、その前の値） */
export interface Values {
	year: number;
	value: number;
	by: (number | null)[];
}
export interface Nation extends Named {
	official: string;
	region: string;
	iso: (string | number)[];
	ioc: string;
	/** 国連に入った日 */ un: string;
	capital: Named | null;
	note: { label: string; name: string }[];
	territory: Nation | null;
	conflict: Nation | null;
	area: number;
	coord: number[] | null;
	languages: Named[];
	currency: Named[];
	anthem: string;
	flag: string;
	flagKey: string;
	stats: Partial<Record<Stat, Values>>;
	search: string;
}
const read = async <T>(file: string): Promise<T> => {
	const r = await fetch(DATA + file, { credentials: "omit" });
	if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
	return r.json() as Promise<T>;
};
export const flagOf = (key: string): string => `${DATA}flags/${encodeURIComponent(key)}.svg`;
export const shapeOf = (key: string): string => `${DATA}geoms/${encodeURIComponent(key)}.png`;

export function values([year, ...a]: Series): Values {
	const by = [...a];
	for (let i = by.length - 2; i >= 0; i--) by[i] ||= by[i + 1];
	return { year: year!, value: by[0] ?? 0, by };
}
/** 表に出す一番新しい年：1 割より多くの国に値の在る年（2、3 国だけの年は出さない） */
export function lastYear(all: (Values | undefined)[]): number {
	const got = all.filter((v) => v !== undefined),
		years = got.map((v) => v.year).sort((a, b) => b - a);
	return years[Math.floor(years.length / 10)] ?? 0;
}
/** 組織に入っているか（lists.ts の表に鍵の並びが無い物は、台帳の欄で決まる） */
export function isIn(n: Nation, group: string): boolean {
	const members = FILTERS.find((f) => f[1] === group)?.[2];
	if (members) return members.split("|").includes(n.key);
	if (group === "un") return !!n.un;
	if (group === "ioc") return !!n.ioc;
	if (group === "iso") return n.iso.length > 0;
	if (group === "territory") return !!n.territory;
	if (group === "conflict") return !!n.conflict;
	return true;
}
export async function loadNations(lang: string, t: (s: string) => string): Promise<Nation[]> {
	const book = async <T>(db: string, part: string): Promise<[T[], Entries]> =>
		Promise.all([
			read<{ items: T[] }>(`${db}.json`).then((d) => d.items),
			lang === "en"
				? {}
				: read<Record<string, Entries>>(`${db}.i18n/${lang}.json`).then(
						(d) => d[part] ?? {},
						(e: unknown) => (console.warn(e), {}),
					),
		]);
	const [[nations, N], [cities, C], [languages, L], [currencies, M], files] = await Promise.all([
		book<NationRow>("NationDB", "nations"),
		book<Row & { qid: string }>("CityDB", "cities"),
		book<Row & { key: string }>("LanguageDB", "languages"),
		book<Row & { key: string }>("CurrencyDB", "currencies"),
		read<{ files: Record<string, string> }>("manifest.json").then(
			(m) => m.files,
			() => null,
		),
	]);
	const has = (file: string): boolean => !files || file in files;
	const named = (key: string, row: Row | undefined, e: Entry | undefined): Named => {
		const nameEn = row?.name?.en ?? key,
			name = e?.name || nameEn;
		return {
			key,
			name,
			nameEn,
			// 日本語：カナの名前はそのまま、漢字の名前は読みで並べる
			sort: lang === "ja" && !/^[ァ-ヶー]/.test(name) ? (e?.yomi ?? name) : name,
			titles: { ...(row?.wiki?.en && { en: row.wiki.en }), ...(e?.wiki && { [lang]: e.wiki }) },
		};
	};
	const table = <T extends Row>(rows: T[], key: (r: T) => string, e: Entries): ((k: string) => Named) => {
		const by = new Map(rows.map((r) => [key(r), named(key(r), r, e[key(r)])]));
		return (k) => by.get(k) ?? named(k, undefined, undefined);
	};
	const city = table(cities, (r) => r.qid, C),
		language = table(languages, (r) => r.key, L),
		money = table(currencies, (r) => r.key, M);
	const nameOf = (id: string): string => {
		const n = nations.find((r) => r.key === id);
		if (n) return N[id]?.name || n.name?.en || id;
		const c = city(id);
		return c.name === id ? t(id) : c.name;
	};
	const noteOf = ({ capitalNote: n }: NationRow): Nation["note"] => {
		if (n?.defacto) return [{ label: t("de facto capital"), name: nameOf(n.defacto) }];
		if (n?.changed) return [{ label: `← ${n.changed[0]}`, name: nameOf(n.changed[1]) }];
		if (n?.multi) {
			const role: Record<string, string> = { legislative: "Legislature", judicial: "Judiciary", executive: "Executive" };
			return Object.entries(n.multi).map(([k, v]) => ({ label: t(role[k] ?? k), name: nameOf(v) }));
		}
		return n?.text ? [{ label: "", name: nameOf(n.text) }] : [];
	};
	const flagKey = (r: NationRow): string =>
		!has(`flags/${r.key}.svg`) && r.territory && has(`flags/${r.territory}.svg`) ? r.territory : r.key;
	const list = nations.map((r): Nation => {
		const own = named(r.key, r, N[r.key]),
			long = N[r.key]?.official || (lang === "en" ? r.official : "");
		return {
			...own,
			// 台帳の「_合衆国」は、名前がもう「…合衆国」で終わる国では重ねない
			official: long && !own.name.endsWith(long.slice(1)) ? long.replace("_", own.name) : own.name,
			region: String(r.region ?? ""),
			iso: ([...(r.iso ?? [])] as (string | number | null)[]).filter((v) => v !== null),
			ioc: r.ioc ?? "",
			un: r.un ?? "",
			capital: r.capital ? city(r.capital) : null,
			note: noteOf(r),
			territory: null,
			conflict: null,
			area: r.area ?? 0,
			coord: r.coord ?? null,
			languages: (r.languages ?? []).map(language),
			currency: (r.currency ?? []).map(money),
			anthem: r.anthem ?? "",
			flag: flagOf(flagKey(r)),
			flagKey: flagKey(r),
			stats: Object.fromEntries(STATS.flatMap((s) => (r[s] ? [[s, values(r[s])]] : []))),
			search: "",
		};
	});
	const by = new Map(list.map((n) => [n.key, n]));
	for (const [i, r] of nations.entries()) {
		const n = list[i],
			area = REGIONS.find((x) => x[1] === n.region)?.[0] ?? "";
		n.territory = (r.territory && by.get(r.territory)) || null;
		n.conflict = (r.conflict && by.get(r.conflict)) || null;
		const of = n.territory ?? n.conflict;
		n.search = [
			n.nameEn,
			n.name,
			N[n.key]?.yomi,
			n.capital?.nameEn,
			n.capital?.name,
			area,
			t(area),
			...n.iso.slice(0, 2),
			n.key,
			of?.nameEn,
			of?.name,
		]
			.filter(Boolean)
			.join("|");
	}
	return list;
}
/** ISO の 2 字・3 字・番号、台帳の鍵、IOC のどれでも引く */
export function find(list: Nation[], id: string): Nation | null {
	const k = id.toUpperCase();
	return list.find((n) => n.key === k) ?? list.find((n) => n.iso.some((v) => String(v) === k) || n.ioc === k) ?? null;
}
