// 1 枚だけの層（アメダス・地震の観測施設・震源断層）の、色と凡例と札の見出し。v2 の jma/ui.ts・jishin/ui.ts と同じ
import type { OverlayStyle } from "../../src/overlay.ts";
import type { Source } from "./data.ts";

const HOME = "https://kenjiyoshidahome2026-bit.github.io/ortho-data/japan/";
export interface Single extends Source {
	legend: [color: string, label: string][];
	note: string;
}
const NETS = {
	HS: "高感度地震計",
	BB: "広帯域地震計",
	SG: "強震計（地上）",
	SU: "強震計（地下）",
	GN: "GNSS・SLR・VLBI",
	GV: "重力",
	MG: "地球電磁気",
	SF: "海底地殻変動",
	ST: "歪計・傾斜計等",
	TS: "検潮・津波",
	WA: "地下水観測井",
};
export const FAULT: OverlayStyle = { color: "#4fb3c4", by: "band", colors: {}, width: 1.6 };
/** この地点に効く断層帯だけを光らせる */
export const faultStyle = (bands: string[]): OverlayStyle => ({
	...FAULT,
	color: "#3d6470",
	colors: Object.fromEntries(bands.map((b) => [b, "#ffc24b"])),
});
export const SINGLES: Record<string, Single> = {
	amedas: {
		url: `${HOME}jma/amedas.geopbf`,
		name: "アメダス観測所",
		credit: "気象庁ホームページの地域気象観測所一覧を加工",
		style: { by: "kind", colors: { 雨: "#2e7fbf", 四: "#e8601c", 官: "#a97be0" }, color: "#e8601c", radius: 4 },
		fields: [
			["name", "観測所名"],
			["id", "観測所番号"],
			["kana", "よみ"],
			["en", "英名"],
			["alt", "標高 (m)"],
			[
				"kind",
				"観測装置",
				{
					四: "有線ロボット気象計（降水量・気温・風向風速・湿度）",
					三: "有線ロボット気象計（降水量・気温・風向風速）",
					官: "地上気象観測装置（＋日照・湿度・気圧・積雪）",
					雨: "有線ロボット雨量計（降水量）",
					雪: "有線ロボット積雪深計（積雪の深さ）",
				},
			],
			["place", "所在地"],
			["start", "降水量の観測開始年"],
			["startMet", "気温・風等の観測開始年"],
			["startRaw", "観測開始年月日（一覧の記載）"],
			["snowId", "積雪観測所の番号（同一敷地）"],
			["windH", "風速計の高さ (m)"],
			["tempH", "温度計の高さ (m)"],
			["elemNote", "備考（観測要素）"],
			["sites", "観測地点の数"],
		],
		legend: [
			["#a97be0", "地上気象観測装置"],
			["#e8601c", "有線ロボット気象計"],
			["#2e7fbf", "有線ロボット雨量計"],
		],
		note: "色は観測装置の種類です。",
	},
	seismic: {
		url: `${HOME}jishin/seismic.geopbf`,
		name: "地震観測施設",
		credit: "地震調査研究推進本部の資料を加工",
		style: { by: "last", colors: { 2026: "#ff6b35" }, color: "#7f9fbd", radius: 3 },
		fields: [
			["name", "観測点名"],
			["net", "観測網", NETS],
			["kind", "観測の種類"],
			["alias", "旧名称"],
			["romaji", "ローマ字"],
			["code", "コード"],
			["org", "保守管理機関"],
			["alt", "標高 (m)"],
			["depth", "観測の深さ (m)"],
			["equip", "観測機種"],
			["start", "観測開始年"],
			["first", "掲載初年"],
			["last", "掲載最終年"],
		],
		legend: [
			["#ff6b35", "2026年版に載っている"],
			["#7f9fbd", "掲載が終わった"],
		],
		note: "2013〜2026年版の重ね合わせです。載っているかどうかであって、設置や廃止ではありません。",
	},
	fault: {
		url: `${HOME}jishin/fault.geopbf`,
		name: "震源断層モデル（2009年版）",
		credit: "全国地震動予測地図（地震調査研究推進本部）を加工・J-SHIS（防災科研）",
		style: FAULT,
		legend: [["#4fb3c4", "断層モデルの上端の線（活断層そのものではない）"]],
		note: "地図を押すと、その地点に効く地震が出ます（防災科研 J-SHIS・30年・平均ケース）。",
	},
};

// ---- J-SHIS：この地点に効く地震
export interface Quake {
	name: string;
	/** 地図の上の断層帯 */ bands: string[];
	why: string;
	magnitude: string;
	/** 30 年以内に起きる確率・その地震で震度 6 弱以上になる確率 */ chance: number;
	strong: number;
}
/** 括弧の中と中黒を落として、長期評価の名前と、地図の断層帯の名前を合わせる */
const plain = (s: string): string => s.replace(/[（(][^）)]*[）)]/g, "").replace(/[・\s]/g, "");
/** J-SHIS の答え → 寄与の大きい順。地図に線の無い地震（海溝型など）も、そうと書いて出す */
export function quakesOf(answer: { Fault?: Record<string, string>[] } | null, bands: string[]): Quake[] {
	return (answer?.Fault ?? [])
		.map((f) => {
			const name = f.ltename || f.ltecode || "",
				own = plain(name),
				hit = own ? bands.filter((b) => plain(b) && (own.includes(plain(b)) || plain(b).includes(own))) : [];
			return {
				name,
				bands: hit,
				why: f.eqgroup === "C" ? "海溝型・プレート間" : hit.length ? "主要活断層" : "この地図に線が無い断層",
				magnitude: String(f.magnitude ?? "")
					.split(",")
					.map((m) => m.replace("-", ""))
					.join("〜"),
				chance: Number(f.probability),
				strong: Number(f.i55_ps),
				score: Number(f.score) || 0,
			};
		})
		.sort((a, b) => b.score - a.score)
		.map(({ score: _, ...q }) => q);
}
export async function quakesAt(lon: number, lat: number, bands: string[]): Promise<Quake[]> {
	const r = await fetch(
		`https://www.j-shis.bosai.go.jp/map/api/fltsearch?format=json&mode=C&version=Y2024&case=AVR&period=P_T30&epsg=4612&position=${lon.toFixed(4)},${lat.toFixed(4)}`,
	);
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	return quakesOf(await r.json(), bands);
}
export const percent = (p: number): string =>
	!Number.isFinite(p) ? "?" : p < 0.001 ? "0.1% 未満" : `${(p * 100).toFixed(p < 0.1 ? 1 : 0)}%`;
