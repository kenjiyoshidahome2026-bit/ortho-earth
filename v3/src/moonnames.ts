// 月の地名（IAU 採択の主な地名 2,023・tools/make-sky.mjs）。出す順と大きさの閾値は v2 の月の頁と同じ。
import type { Place } from "./worker.ts";

const SEAS = new Set(["ME", "OC", "LC", "SI", "PA"]), SITES = new Set(["ST", "PL"]), LINES = new Set(["RI", "DO", "VA", "CA", "RU"]), TYCHO = 6163;
const load = (path: string): Promise<any> => fetch(new URL("sky/" + path, document.baseURI)).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status} for ${path}`); return r.json(); });
/** 画面での直径が px を越える zoom */
export const zoomFor = (km: number, px: number): number => Math.max(-2, Math.log2(px * 2 * Math.PI * 1737.4 / (Math.max(km, 0.1) * 256)));
export async function moonNames(lang: string): Promise<Place[]> {
	const [list, words] = await Promise.all([load("moon-names.json") as Promise<[string, string, number, number, number, number][]>, lang === "en" ? {} : load(`moon-names/${lang}.json`).catch(() => ({})) as Promise<Record<string, string>>]);
	return list.map(([name, code, km, lon, lat, id]) => {
		const kind = id === TYCHO ? "tycho" : SEAS.has(code) ? "sea" : SITES.has(code) ? "site" : "crater";
		return { lon, lat, h: 0, props: { kind, name: (words as Record<string, string>)[id] ?? name, minzoom: kind === "tycho" ? 0 : kind === "site" ? 3.5 : zoomFor(km, kind === "sea" ? 16 : LINES.has(code) ? 70 : 36), population: km * 1e5 } };
	});
}
