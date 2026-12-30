// 日本の公開データの読み方と塗り方：国勢調査（市区町村と町丁目）・登記所の地図・農地の筆・鉄道。置き場は v2 と同じ bucket。段の決め方と色も v2（apps/census2020 の choropleth.ts・bousai.ts、packages/jp の n02.ts）と同じ。
import { asset } from "../src/home.ts";
import type { Dress } from "../drop/pack.ts";
import { gunzip } from "../src/mercator.ts";
import type { Field, OverlayStyle } from "../src/overlay.ts";

const BUCKET = "https://api.ortho-earth.com/bucket/",
	PROXY = "https://api.ortho-earth.com/proxy/?url=",
	CKAN = "https://www.geospatial.jp/ckan/dataset/";
/** 日本語か英語かを選ぶ */
export type Say = (ja: string, en: string) => string;
export interface City {
	code: string;
	name: string;
	pop: number | null;
	density: number | null;
	hh: number | null;
	change: number | null;
	aging: number | null;
	pop2025: number | null;
	change2025: number | null;
}
/** 塗り分ける数字。signed＝増えたか減ったか（段は決まった 7 つ）・plain＝見分けるためだけの色 */
export interface Measure {
	id: string;
	ja: string;
	en: string;
	unit?: [string, string];
	signed?: boolean;
	plain?: boolean;
}
export const CITY: Measure[] = [
	{ id: "density", ja: "人口密度", en: "Population density", unit: ["人/km²", "per km²"] },
	{ id: "pop", ja: "人口", en: "Population", unit: ["人", ""] },
	{ id: "change", ja: "人口の増減（2015→2020年）", en: "Change, 2015 to 2020", unit: ["%", "%"], signed: true },
	{ id: "change2025", ja: "人口の増減（2020→2025年）", en: "Change, 2020 to 2025", unit: ["%", "%"], signed: true },
	{ id: "aging", ja: "65歳以上の割合", en: "Aged 65 and over", unit: ["%", "%"] },
	{ id: "hh", ja: "世帯数", en: "Households", unit: ["世帯", ""] },
	{ id: "plain", ja: "色分けだけ", en: "Plain colours", plain: true },
];
export const TOWN: Measure[] = [CITY[0], CITY[1], CITY[5], { id: "size", ja: "1世帯の人数", en: "People per household", unit: ["人", ""] }];
const RISE = ["#eef5fc", "#cfe1f2", "#93c4e4", "#4f97cc", "#2166ac", "#0a3a67"],
	SWING = ["#2166ac", "#67a9cf", "#d1e5f0", "#f5f0eb", "#fddbc7", "#ef8a62", "#b2182b"],
	SWINGS = [-10, -5, -2, 0, 2, 5];
const MIXED = [
	"#8dd3c7",
	"#ffddb3",
	"#bebada",
	"#fb8072",
	"#80b1d3",
	"#fdb462",
	"#b3de69",
	"#fccde5",
	"#bc80bd",
	"#ccebc5",
	"#ffed6f",
	"#a6cee3",
];
/** 数字の無い所 */
export const NONE = "#c9ccd1";
export type Row = { code: string } & Record<string, unknown>;
/** 段の境（数の並びを 6 つに等しく分ける）。同じ境は 1 つにまとめる */
export function breaksOf(values: number[]): number[] {
	const v = [...values].sort((a, b) => a - b);
	return v.length ? [...new Set([1, 2, 3, 4, 5].map((i) => v[Math.floor((v.length * i) / 6)]))].filter((c) => c > v[0]) : [];
}
/** 凡例の 1 段：色・下の境・上の境 */
export type Step = [string, number | null, number | null];
/** 数字 → コードごとの色と、凡例 */
export function paint(rows: Row[], m: Measure): { style: OverlayStyle; key: Step[] } {
	const colors: Record<string, string> = {},
		style: OverlayStyle = { by: "code", colors, color: NONE, fill: 0.62, width: 0.7 };
	if (m.plain) {
		for (const { code } of rows) colors[code] = MIXED[[...code].reduce((h, c) => (h * 131 + c.charCodeAt(0)) >>> 0, 0) % MIXED.length];
		return { style, key: [] };
	}
	const held = rows.flatMap((r) => (typeof r[m.id] === "number" ? [[r.code, r[m.id] as number] as const] : [])),
		cuts = m.signed ? SWINGS : breaksOf(held.map(([, v]) => v)),
		tones = m.signed ? SWING : RISE.slice(-cuts.length - 1);
	for (const [code, v] of held) {
		const i = cuts.findIndex((c) => (m.signed ? v <= c : v < c));
		colors[code] = tones[i < 0 ? cuts.length : i];
	} // 増減は、ちょうど境の数を下の段へ（v2 と同じ）
	return { style, key: held.length ? tones.map((c, i): Step => [c, cuts[i - 1] ?? null, cuts[i] ?? null]) : [] };
}
const labelled = (list: Measure[], t: Say): Field[] =>
	list
		.filter((m) => !m.plain)
		.map((m) => {
			const u = m.unit ? t(...m.unit) : "";
			return [m.id, t(m.ja, m.en) + (u && ` (${u})`)];
		});

const asked = new Map<string, Promise<unknown>>();
/** 1 度だけ読む物。失敗したら、次にまた読む */
function once<T>(key: string, f: () => Promise<T>): Promise<T> {
	let p = asked.get(key) as Promise<T> | undefined;
	if (!p) {
		asked.set(key, (p = f()));
		p.catch(() => asked.delete(key));
	}
	return p;
}
export async function load(url: string, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
	const r = await fetch(url, { signal, credentials: "omit" });
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	return (await gunzip(new Uint8Array(await r.arrayBuffer()))) as Uint8Array<ArrayBuffer>;
}
const text = async (url: string, signal?: AbortSignal): Promise<string> => new TextDecoder().decode(await load(url, signal));

export interface Topology {
	transform: { scale: number[]; translate: number[] };
	arcs: number[][][];
	objects: { cities: { geometries: { arcs: number[][][]; properties: City }[] } };
}
/** 地点 → 市区町村。around＝その市区町村を囲む箱（約 1 km 広め。任意座標の筆が、遠くに散らばるのを除くため） */
export interface Finder {
	(lon: number, lat: number): City | null;
	around(code: string): [number, number, number, number] | undefined;
}
export function finder(t: Topology): Finder {
	const {
			scale: [sx, sy],
			translate: [tx, ty],
		} = t.transform,
		lines = t.arcs.map((a) => {
			const out = new Float64Array(a.length * 2);
			let x = 0,
				y = 0;
			a.forEach(([u, v], i) => {
				out[i * 2] = (x += u) * sx + tx;
				out[i * 2 + 1] = (y += v) * sy + ty;
			});
			return out;
		});
	const all = t.objects.cities.geometries.map((g) => {
		const own = g.arcs.flat(2).map((i) => lines[i < 0 ? ~i : i]),
			box = [Infinity, Infinity, -Infinity, -Infinity];
		for (const p of own)
			for (let i = 0; i < p.length; i += 2) {
				box[0] = Math.min(box[0], p[i]);
				box[1] = Math.min(box[1], p[i + 1]);
				box[2] = Math.max(box[2], p[i]);
				box[3] = Math.max(box[3], p[i + 1]);
			}
		return { own, box, city: g.properties };
	});
	const at = (lon: number, lat: number): City | null =>
		all.find(({ own, box: b }) => {
			// 縁の線を横切る数が奇数＝中（線の向きと並びは問わない）
			if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) return false;
			let inside = false;
			for (const p of own)
				for (let j = 2; j < p.length; j += 2)
					if (
						p[j - 1] > lat !== p[j + 1] > lat &&
						lon < ((p[j] - p[j - 2]) * (lat - p[j - 1])) / (p[j + 1] - p[j - 1]) + p[j - 2]
					)
						inside = !inside;
			return inside;
		})?.city ?? null;
	return Object.assign(at, {
		around: (code: string): [number, number, number, number] | undefined => {
			const b = all.find((a) => a.city.code === code)?.box;
			return b && [b[0] - 0.01, b[1] - 0.01, b[2] + 0.01, b[3] + 0.01];
		},
	});
}
export interface Cities {
	file: File;
	list: City[];
	at: Finder;
}
/** 市区町村の境と数字（tools/make-cities.mjs が作る） */
export const cities = (): Promise<Cities> =>
	once("cities", async () => {
		const s = await text(asset("japan/cities.topojson.gz")),
			t = JSON.parse(s) as Topology;
		return { file: new File([s], "cities.topojson"), list: t.objects.cities.geometries.map((g) => g.properties), at: finder(t) };
	});

/** 開く物。rows＝塗り分ける数字の表 */
export interface Opened {
	file: File;
	dress: Dress;
	rows?: Row[];
}
const CENSUS = "国勢調査（総務省統計局・e-Stat）を加工",
	KSJ = "国土数値情報（国土交通省）を加工";
export async function openCities(t: Say, m: Measure): Promise<Opened> {
	const c = await cities(),
		rows = c.list as unknown as Row[],
		old = CITY.filter((x) => x.id !== "change2025");
	return {
		file: c.file,
		rows,
		dress: {
			name: t("国勢調査（市区町村）", "Census by municipality"),
			style: paint(rows, m).style,
			credit: `${CENSUS} · ${KSJ}`,
			fields: [
				["name", ""],
				...labelled(old, t),
				["pop2025", t("人口（2025年・速報）", "Population, 2025 (preliminary)")],
				...labelled([CITY[3]], t),
			],
		},
	};
}
/** 町丁目の 1 行 → 地物。水面は捨てる */
export function townOf(p: Record<string, unknown>): Row | null {
	const n = (k: string): number | null => (typeof p[k] === "number" ? (p[k] as number) : null),
		code = String(p.KEY_CODE ?? ""),
		pop = n("JINKO"),
		hh = n("SETAI"),
		area = n("AREA");
	if (!code || p.HCODE === 8154) return null; // 8154＝水面調査区
	return {
		code,
		name: String(p.S_NAME ?? p.MOJI ?? p.CITY_NAME ?? ""),
		pop,
		hh,
		density: pop !== null && area ? Math.round((pop / area) * 1e6) : null,
		size: pop !== null && hh ? +(pop / hh).toFixed(2) : null,
	};
}
export async function openTowns(t: Say, city: City, year: string, m: Measure, signal?: AbortSignal): Promise<Opened> {
	const features = (await text(`${BUCKET}estat/${year}/${city.code}.geojsonl`, signal)).split("\n").flatMap((l) => {
			if (!l.trim()) return [];
			const f = JSON.parse(l) as { properties: Record<string, unknown>; geometry: unknown },
				p = townOf(f.properties);
			return p && f.geometry ? [{ type: "Feature", properties: p, geometry: f.geometry }] : [];
		}),
		rows = features.map((f) => f.properties);
	return {
		file: new File([JSON.stringify({ type: "FeatureCollection", features })], "towns.geojson"),
		rows,
		dress: {
			name: `${city.name} · ${t(`国勢調査（町丁目・${year}年）`, `Census by town, ${year}`)}`,
			style: paint(rows, m).style,
			credit: CENSUS,
			fields: [["name", ""], ...labelled(TOWN, t)],
		},
	};
}
interface Lots {
	/** 登記所の地図：コード → 置き場の後ろ */ moj: Record<string, string>;
	/** 筆ポリゴンの在る 6 桁 */ farm: string[];
}
const lots = (): Promise<Lots> => once("lots", async () => JSON.parse(await text(asset("japan/lots.json.gz"))) as Lots);
/** 筆が任意座標だけで、地図の上の場所が決まらない市区町村（荒川区） */
const NOWHERE = ["13118"];
export async function openLots(t: Say, city: City, signal?: AbortSignal): Promise<Opened> {
	if (NOWHERE.includes(city.code))
		throw new Error(
			t(
				"この市区町村の登記所の地図は、位置の決まっていない座標（任意座標）なので、重ねられません",
				"The registry map of this municipality has no map position (arbitrary coordinates), so it cannot be laid on the map",
			),
		);
	const far = (await lots()).moj[city.code];
	if (far === undefined) throw new Error(t("この市区町村の分は、公開されていません", "There is no data for this municipality"));
	const bytes = await load(PROXY + encodeURIComponent(CKAN + far), signal);
	if (bytes[0] === 60)
		throw new Error(
			t(
				"配布元（G空間情報センター）が止まっています。日を改めてください",
				"The distributor (geospatial.jp) is not serving files now. Please try another day",
			),
		); // "<"＝お知らせの頁に替わっている
	return {
		file: new File([bytes], "lots.geojson"),
		dress: {
			name: `${city.name} · ${t("登記所の地図", "Registry map")}`,
			style: { color: "#e0701a", fill: 0.04, width: 1 },
			credit: "登記所備付地図データ（法務省）を加工",
			within: (await cities()).at.around(city.code),
		},
	};
}
export const FARM: Record<string, string> = { 100: "#2fae52", 200: "#b0731f" };
export async function openFarm(t: Say, city: City, signal?: AbortSignal): Promise<Opened> {
	const code = (await lots()).farm.find((c) => c.startsWith(city.code));
	if (!code) throw new Error(t("この市区町村に、農地の区画はありません", "There are no farm plots in this municipality"));
	return {
		file: new File([await load(`${BUCKET}GIS/pbf/maff_${code}.geopbf`, signal)], "farm.geopbf"),
		dress: {
			name: `${city.name} · ${t("農地の区画", "Farm plots")}`,
			style: { by: "land_type", colors: FARM, color: "#7a7f87", fill: 0.18, width: 1 },
			credit: "筆ポリゴンデータ（農林水産省）を加工",
			fields: [
				["land_type", t("種類", "Kind"), { 100: t("田", "Rice paddy"), 200: t("畑", "Field") }],
				["edit_year", t("区画を直した年", "Year edited")],
				["issue_year", t("公開した年", "Year published")],
			],
		},
	};
}
/** 路線の組と色 */
export const RAILS: [id: string, ja: string, en: string, color: string][] = [
	["shinkansen", "新幹線", "Shinkansen", "#0a6b40"],
	["jr", "JRの在来線", "JR lines", "#4b9e6a"],
	["public", "公営・第三セクター", "Public and semi-public", "#3f78c9"],
	["private", "民鉄", "Private railways", "#b0672a"],
];
/** N02_002（事業者の種別） */
const GROUP: Record<string, string> = { 1: "shinkansen", 2: "jr", 3: "public", 4: "private", 5: "public" };
/** 秋田と山形の新幹線が、在来線の区間で停まる駅 */
const STOPS = new Set("米沢 高畠 赤湯 かみのやま温泉 山形 天童 さくらんぼ東根 村山 大石田 新庄 雫石 田沢湖 角館 大曲 秋田".split(" "));
type Line = [number, number][];
export interface Rail {
	type: "Feature";
	properties: Record<string, unknown>;
	geometry: { type: string; coordinates: unknown };
}
/** 緯度 lo〜hi に入る所だけの線（在来線を走る新幹線の区間を抜く） */
export function between(l: Line, lo: number, hi: number): Line[] {
	const out: Line[] = [];
	let now: Line = [];
	for (const p of l)
		if (p[1] >= lo && p[1] <= hi) now.push(p);
		else {
			if (now.length > 1) out.push(now);
			now = [];
		}
	if (now.length > 1) out.push(now);
	return out;
}
const linesOf = (f: Rail): Line[] =>
	f.geometry.type === "LineString"
		? [f.geometry.coordinates as Line]
		: f.geometry.type === "MultiLineString"
			? (f.geometry.coordinates as Line[])
			: [];
/** 国土数値情報 N02 の路線と駅 → 色の付いた線と点。同じ路線は 1 つの地物にまとめ、新幹線を一番上に */
export function railsOf(lines: Rail[], stations: Rail[]): Rail[] {
	const groups = new Map<string, { p: Rail["properties"]; l: Line[] }>(),
		add = (group: string, name: string, by: string, l: Line[]): void => {
			if (!l.length) return;
			const k = `${group}|${name}|${by}`,
				g = groups.get(k);
			if (g) g.l.push(...l);
			else groups.set(k, { p: { name, by, group }, l: [...l] });
		};
	for (const f of lines) {
		const p = f.properties,
			name = String(p.N02_003 ?? ""),
			by = String(p.N02_004 ?? ""),
			l = linesOf(f);
		add(GROUP[String(p.N02_002)] ?? "private", name, by, l);
		if (name === "田沢湖線") add("shinkansen", "秋田新幹線", by, l);
		else if (/^奥羽(本)?線$/.test(name)) {
			add(
				"shinkansen",
				"山形新幹線",
				by,
				l.flatMap((q) => between(q, 37.74, 38.77)),
			);
			add(
				"shinkansen",
				"秋田新幹線",
				by,
				l.flatMap((q) => between(q, 39.44, 39.73)),
			);
		}
	}
	const tone = new Map(RAILS.map(([id, , , c]) => [id, c])),
		order = RAILS.map((r) => r[0]).reverse(),
		upper = (a: Rail, b: Rail): number => order.indexOf(String(a.properties.group)) - order.indexOf(String(b.properties.group));
	const drawn = [...groups.values()]
		.map(({ p, l }): Rail => ({
			type: "Feature",
			properties: { ...p, stroke: tone.get(String(p.group)), "stroke-width": p.group === "shinkansen" ? 3 : 1.6 },
			geometry: { type: "MultiLineString", coordinates: l },
		}))
		.sort(upper);
	const stops = stations.flatMap((f): Rail[] => {
		const p = f.properties,
			l = linesOf(f)[0],
			name = String(p.N02_005 ?? ""),
			line = String(p.N02_003 ?? "");
		if (!l?.length) return [];
		const group =
			String(p.N02_002) === "1" || (STOPS.has(name) && /^(田沢湖線|奥羽(本)?線)$/.test(line))
				? "shinkansen"
				: (GROUP[String(p.N02_002)] ?? "private");
		return [
			{
				type: "Feature",
				properties: { name: `${name}駅`, line, by: p.N02_004, group, "marker-color": tone.get(group) },
				geometry: { type: "Point", coordinates: l[Math.floor(l.length / 2)] },
			},
		];
	});
	return [...drawn, ...stops.sort(upper)];
}
export async function openRails(t: Say): Promise<Opened> {
	const file = await once("rails", async () => {
		const { GeoPBFBase } = await import("geopbf/pbf-base"),
			read = async (n: string): Promise<Rail[]> =>
				(
					(await new GeoPBFBase({ name: n }).set(await load(`${BUCKET}GIS/pbf/N02-25_${n}`))) as unknown as {
						geojson: { features: Rail[] };
					}
				).geojson.features,
			[l, s] = await Promise.all([read("RailroadSection"), read("Station")]);
		return new File([JSON.stringify({ type: "FeatureCollection", features: railsOf(l, s) })], "rails.geojson");
	});
	return {
		file,
		dress: {
			name: t("鉄道の路線と駅", "Railways and stations"),
			credit: KSJ,
			fields: [
				["name", ""],
				["line", t("路線", "Line")],
				["by", t("事業者", "Operator")],
			],
		},
	};
}
