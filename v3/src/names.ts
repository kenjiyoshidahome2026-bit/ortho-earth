// 月・水星・金星・火星の地名（IAU 採択名・tools/make-sky.mjs と make-planet-names.mjs）。月の出す順と大きさの閾値は v2 の月の頁と同じで、惑星も同じ決まり。
import { asset } from "./home.ts";
import { byId } from "./bodies.ts";
import { metersPerPixel } from "./camera.ts";
import { wholeZoom } from "./math.ts";
import type { Place } from "./worker.ts";

/** 地名の表が在る星 */
export const NAMED: ReadonlySet<string> = new Set(["moon", "mercury", "venus", "mars"]);
/** 広い所（海・平原・大陸）。月の記号 PA・PL は惑星と意味が違う */
const WIDE: Record<string, ReadonlySet<string>> = { moon: new Set(["ME", "OC", "LC", "SI", "PA"]) },
	PLAINS = new Set(["TA", "PL", "PM", "RE", "VS"]);
const SITES = new Set(["ST", "PL"]),
	LINES = new Set(["RI", "DO", "VA", "CA", "RU", "FO", "CM", "SC", "SU", "LI", "FL"]),
	TYCHO = 6163;
/** 真っ先に出す名所（大きさのわりに早く、白い字で） */
const FAMOUS: Record<string, ReadonlySet<string>> = {
	mars: new Set(["Olympus Mons", "Valles Marineris", "Hellas Planitia", "Elysium Mons", "Gale", "Jezero", "Gusev"]),
	mercury: new Set(["Caloris Planitia", "Rembrandt", "Beethoven"]),
	venus: new Set(["Aphrodite Terra", "Ishtar Terra", "Maxwell Montes", "Maat Mons"]),
};
const load = (path: string): Promise<any> =>
	fetch(asset("sky/" + path)).then((r) => {
		if (!r.ok) throw new Error(`HTTP ${r.status} for ${path}`);
		return r.json();
	});
/** 画面での直径が px を越える zoom（どの星でも同じ） */
export const zoomFor = (km: number, px: number): number => Math.max(-2, Math.log2((px * metersPerPixel(0)) / (Math.max(km, 0.1) * 1000)));
export type Row = [name: string, code: string, km: number, lon: number, lat: number, id: number];
export function toPlace(body: string, [name, code, km, lon, lat, id]: Row, words: Record<string, string>): Place {
	const moon = body === "moon",
		famous = FAMOUS[body]?.has(name),
		whole = wholeZoom(byId.get(body)!.a);
	const kind =
		(moon && id === TYCHO) || famous ? "tycho" : (WIDE[body] ?? PLAINS).has(code) ? "sea" : moon && SITES.has(code) ? "site" : "crater";
	return {
		lon,
		lat,
		h: 0,
		props: {
			kind,
			name: words[id] ?? name,
			minzoom: famous
				? zoomFor(km, 12)
				: kind === "tycho"
					? whole
					: kind === "site"
						? 3.5 + whole
						: zoomFor(km, kind === "sea" ? 16 : LINES.has(code) ? 70 : 36),
			population: km * 1e5,
		},
	};
}
/** 表と訳（検索も同じ物を読む） */
export async function nameTable(body: string, lang: string): Promise<{ list: Row[]; words: Record<string, string> }> {
	const known = lang !== "en" && (body === "moon" || lang === "ja"); // 惑星の訳は日本語だけ＝他の言語は IAU の名前のまま
	const [list, words] = await Promise.all([
		load(`${body}-names.json`) as Promise<Row[]>,
		known ? load(`${body}-names/${lang}.json`).catch(() => ({})) : {},
	]);
	return { list, words };
}
export async function bodyNames(body: string, lang: string): Promise<Place[]> {
	const { list, words } = await nameTable(body, lang);
	return list.map((r) => toPlace(body, r, words));
}
