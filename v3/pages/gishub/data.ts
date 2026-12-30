// 目録の台帳の読み口と、台帳の 1 行 → 開くファイル。国土数値情報の目録は集めた物＝どの欄も信じず、文字としてだけ使う
import { load } from "../../japan/data.ts";
import { asset } from "../../src/home.ts";
import type { Field } from "../../src/overlay.ts";
import { PREFS } from "../census/codes.ts";
import type { Wants } from "../geopbf/opened.ts";

const CATALOG = "https://api.ortho-earth.com/bucket/catalog/",
	kept = new Map<string, Promise<unknown>>();
/** 一度読んだ物は覚える（失敗は覚えない）。gzip は load が解く */
const read = <T>(url: string): Promise<T> => {
	let p = kept.get(url);
	if (!p) {
		p = load(url).then((b) => JSON.parse(new TextDecoder().decode(b)));
		p.catch(() => kept.delete(url));
		kept.set(url, p);
	}
	return p as Promise<T>;
};
/** 開くファイル 1 つ */
export interface Source extends Wants {
	url: string;
}
export const safe = (url: string | undefined): string | undefined => (url && /^https?:\/\//i.test(url) ? url : undefined);
export const sizeOf = (b?: number): string => (!b ? "" : b >= 2 ** 20 ? `${(b / 2 ** 20).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`);
/** 使ってよい範囲。NC（非営利）は "CC BY" を含むので、先に見る */
export const free = (license = ""): boolean => !/NC|非商用/.test(license) && /商用可|CC[ _]BY/.test(license);

// ---- 国土数値情報
export interface Row {
	dataset_code: string;
	title: string;
	license: string;
	file_count: number;
}
export interface Sheet {
	target: string;
	format: string;
	year?: string | number;
	pref_code?: string | number;
	location_code?: string;
	scope?: string;
	size?: number;
}
type Codes = string | Record<string, string> | { code: string; label: string }[] | null;
export interface Dataset {
	dataset_code: string;
	title: string;
	license?: string;
	page_url?: string;
	attributes?: Record<string, string> | { code: string; label: string; codelist?: Codes }[];
	codelist?: Record<string, Codes>;
	files?: Sheet[];
}
export const catalog = (): Promise<Row[]> => read(`${CATALOG}index.json`);
export const dataset = (code: string): Promise<Dataset> => read(`${CATALOG}${encodeURIComponent(code)}.json`);
/** 行政区域コード → 市区町村名（同じコードなら、今の名前） */
export async function townNames(): Promise<Map<string, string>> {
	const rows = new TextDecoder()
		.decode(await load(`${CATALOG}admin-boundary.csv`))
		.split(/\r?\n/)
		.slice(1)
		.map((l) => l.split(","))
		.filter((c) => c[2]);
	return new Map([...rows.filter((c) => c[5]), ...rows.filter((c) => !c[5])].map((c) => [c[0], c[2]]));
}
/** 属性：[コード, 見出し, 値の表]。表が行政区域コードの時は、値の表は無い */
export function attributesOf(d: Dataset): Field[] {
	const a = d.attributes ?? {},
		all: [string, string, Codes | undefined][] = Array.isArray(a)
			? a.map((e) => [e.code, e.label, e.codelist])
			: Object.entries(a).map(([code, label]) => [code, label, d.codelist?.[code]]);
	return all.map(([code, label, list]) => {
		const values = Array.isArray(list) ? Object.fromEntries(list.map((e) => [e.code, e.label])) : list;
		return values && typeof values === "object" ? [code, label, values] : [code, label];
	});
}
const rank = (s = "全国"): number => (s === "全国" ? 0 : s === "都道府県" ? 1 : s.includes("メッシュ") ? 2 : 3);
/** 見せる順（全国・都道府県・メッシュ）。GeoJSON が在れば、同じ中身の Shapefile は出さない */
export function filesOf(d: Dataset): Sheet[] {
	const all = d.files ?? [],
		some = all.some((f) => f.format === "geojson") ? all.filter((f) => f.format !== "shp") : all,
		place = (f: Sheet): string => String(f.pref_code || f.location_code || "");
	return [...some].sort((a, b) => rank(a.scope) - rank(b.scope) || (place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : 0));
}
const prefOf = (code: unknown): string => PREFS[String(code ?? "").padStart(2, "0")] ?? "";
/** ファイルの範囲の名前。zip の中のファイル名の終わりが行政区域コードなら、市区町村名 */
export function placeOf(f: Sheet, towns?: Map<string, string>): string {
	const town = f.target.split("#")[1]?.match(/_(\d{5})\.(?:geojson|shp)$/i)?.[1];
	if (town?.endsWith("000") && prefOf(town.slice(0, 2))) return `${prefOf(town.slice(0, 2))}（全域）`;
	if (town && towns?.has(town)) return `${prefOf(town.slice(0, 2))} ${towns.get(town)}`.trim();
	const scope = f.scope || "全国";
	if (scope === "全国") return f.location_code || "全国";
	if (scope === "都道府県") return prefOf(f.pref_code) || String(f.pref_code || scope);
	return f.location_code || String(f.pref_code || scope);
}
export function sheetSource(d: Dataset, f: Sheet, towns?: Map<string, string>): Source {
	const place = placeOf(f, towns),
		fields = attributesOf(d),
		// 札の題＝名前らしい属性
		title = fields.findIndex(([, label]) => /名(称)?$/.test(label));
	if (title > 0) fields.unshift(...fields.splice(title, 1));
	return {
		url: f.target,
		name: `${d.title} · ${place}${f.year ? `（${f.year}）` : ""}`,
		credit: `国土数値情報（${d.title}）（国土交通省）を加工`,
		...(fields.length && { fields }),
	};
}

// ---- 市区町村ごとに 1 つずつ在る物：[コード, 名前, …]
export interface Cities {
	/** 置き場・年 */ moj: [string, string, string, string][];
	/** 大きさ */ maff: [string, string, number][];
	estat: [string, string, number][];
	/** データセットの数・地番図の在る無し */ munic: [string, string, number, 0 | 1][];
}
export const cities = (): Promise<Cities> => read(asset("pages/gishub/cities.json.gz"));
export const townSource = {
	moj: ([, city, url]: Cities["moj"][number]): Source => ({
		url,
		name: `${city} · 登記所の地図`,
		credit: "登記所備付地図データ（法務省）を加工",
		style: { color: "#e0701a", fill: 0.04, width: 1 },
		...(url.endsWith(".zip") && { format: "moj" }),
	}),
	maff: ([code, city]: Cities["maff"][number]): Source => ({
		url: `https://api.ortho-earth.com/bucket/GIS/pbf/maff_${code}.geopbf`,
		name: `${city} · 農地の区画`,
		credit: "筆ポリゴンデータ（農林水産省）を加工",
		style: { by: "land_type", colors: { 100: "#2fae52", 200: "#b0731f" }, color: "#7a7f87", fill: 0.18, width: 1 },
	}),
	estat: ([code, city]: Cities["estat"][number]): Source => ({
		url: `https://www.e-stat.go.jp/gis/statmap-search/data?dlserveyId=A002005212020&code=${code}&coordSys=1&format=shape&downloadType=5&datum=2011`,
		as: `${code}.zip`,
		name: `${city} · 小地域の境界（2020年）`,
		credit: "国勢調査 小地域の境界（総務省統計局・e-Stat）を加工",
	}),
};

// ---- 市区町村のオープンデータ
export interface Resource {
	name: string;
	fmt: string;
	url: string;
}
export interface Shelf {
	id: string;
	title: string;
	cat: string;
	license: string;
	crs?: string | number | null;
	page?: string;
	src?: string;
	res: Resource[];
}
export interface Town {
	code: string;
	pref: string;
	city: string;
	orgTitle: string;
	sets: Shelf[];
}
export const town = async (code: string): Promise<Town | undefined> =>
	(await read<Town[]>(asset(`pages/gishub/${code.slice(0, 2)}.json.gz`))).find((e) => e.code === code);
export const pageOf = (s: Shelf): string => safe(s.page) ?? `https://www.geospatial.jp/ckan/dataset/${encodeURIComponent(s.id)}`;
export const PLOTS = "地番図・地籍";
const KINDS = [PLOTS, "防災", "都市計画・道路", "施設・観光", "医療・AED", "その他"];
/** 分類ごとに分ける。地番図は年度違いが並ぶので、新しい年度を上に */
export const shelvesOf = (e: Town): [string, Shelf[]][] =>
	KINDS.map((k): [string, Shelf[]] => {
		const own = e.sets.filter((s) => s.cat === k);
		return [k, k === PLOTS ? own.sort((a, b) => b.title.localeCompare(a.title, "ja", { numeric: true })) : own];
	}).filter(([, s]) => s.length);
export function resourceSource(e: Town, s: Shelf, r: Resource): Source {
	const path = r.url.split(/[?#]/)[0].toLowerCase();
	return {
		url: r.url,
		name: `${e.city} · ${r.name || s.title}`,
		credit: `${s.title}（${e.orgTitle || e.city}）を加工`,
		// 拡張子の無い URL でも、形式が分かるように
		...(!path.endsWith(`.${r.fmt}`) && { as: `${s.id}.${r.fmt}` }),
		...(s.crs && { crs: s.crs }),
	};
}
