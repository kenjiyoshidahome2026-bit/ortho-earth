// ファイルを開く口：地図に落とすか、設定の画面のボタンで選ぶ。読むのは worker（初めて開いた時に読み込む）。開けるのは 1 つで、次を開くと入れ替わる（V2 と同じ）。
import { make } from "../app/hud.ts";
import { metersPerPixel } from "../src/camera.ts";
import type { Globe } from "../src/globe.ts";
import type { Report } from "./worker.ts";

const JA: Record<string, string> = {
	"Open a file": "ファイルを開く", "Close {0}": "{0} を閉じる", "Drop GIS files here": "GIS ファイルをここに落とす", "Reading {0}…": "{0} を読んでいます…", "{0}: {1} features": "{0}：{1} 件", "Could not open {0}: {1}": "{0} を開けませんでした：{1}",
	"this kind of file is not supported yet": "この種類のファイルには、まだ対応していません", "there is nothing to draw in it": "描ける図形が入っていません", "the file is broken, or not what its name says": "壊れているか、名前と中身が合っていません"
};
/** 開ける物（名前の終わり）。.gz も可 */
export const KINDS = /\.(geojson|json|topojson|ndjson|geojsonl|geojsons|jsonl|zip|kml|kmz|gpx|czml|gml|xml|fgb|gpkg|parquet|geoparquet|csv|tsv|xlsx|dxf|sqlite|sqlite3|spatialite|db|geopbf|pbf)(\.gz)?$/i;
/** 範囲が画面に収まる視点（3 割の余白）。引きすぎると地図でなくなり、寄りすぎると周りが分からない */
export function fit([w, s, e, n]: [number, number, number, number], width: number, height: number): { lon: number; lat: number; zoom: number } {
	const lat = (s + n) / 2, meters = Math.max((e - w) * 111320 * Math.cos(lat * Math.PI / 180) / width, (n - s) * 111320 / height, 1e-3) * 1.3;
	return { lon: (w + e) / 2, lat, zoom: Math.min(17, Math.max(3.6, Math.log2(metersPerPixel(0) / meters))) };
}

export function buildDrop(row: HTMLElement, globe: Globe, lang: string, /** 画面の下の知らせ */ say: (text: string) => void, /** 設定の画面を閉じる */ back: () => void): void {
	const t = (s: string, ...v: unknown[]): string => (lang === "ja" && JA[s] || s).replace(/\{(\d)\}/g, (_, i) => String(v[+i]));
	const input = make("input", { type: "file", hidden: true }), open = make("button", { type: "button", textContent: t("Open a file") }), shut = make("button", { type: "button", hidden: true }), zone = make("div", { id: "dropzone", hidden: true, textContent: t("Drop GIS files here") });
	row.replaceChildren(input, open, shut); document.body.append(zone); let worker: Worker | null = null, wait: ReturnType<typeof setTimeout> | undefined;
	const tell = (text: string, stay = false): void => { clearTimeout(wait); say(text); if (!stay) wait = setTimeout(() => say(""), 5000); };
	const stop = (): void => { worker?.terminate(); worker = null; };
	const show = (): void => { const l = globe.local; shut.hidden = !l; shut.textContent = l ? t("Close {0}", l.name) : ""; };
	const read = (file: File): Promise<void> => new Promise(done => {
		stop(); const failed = (why: string) => { stop(); tell(t("Could not open {0}: {1}", file.name, why)); done(); };
		if (!KINDS.test(file.name)) return failed(t("this kind of file is not supported yet"));
		tell(t("Reading {0}…", file.name), true); const w = worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
		w.onerror = e => failed(e.message || "worker"); w.onmessage = ({ data: m }: MessageEvent<Report>) => {
			if (w !== worker) return done();
			if (m.type === "progress") return tell(t("Reading {0}…", file.name) + ` ${Math.round(m.share * 100)}%`, true);
			if (m.type === "error") return failed(m.message === "no shapes" ? t("there is nothing to draw in it") : /could not decode|JSON/.test(m.message) ? t("the file is broken, or not what its name says") : m.message);
			stop(); globe.setLocal(m.local); show(); tell(t("{0}: {1} features", m.local.name, m.local.count.toLocaleString(lang)));
			const to = { ...fit(m.local.bounds, innerWidth, innerHeight), pitch: 0, bearing: 0 }; void (globe.body === "earth" ? globe.flyTo(to) : globe.goTo("earth", to)); done();
		};
		w.postMessage(file);
	});
	const all = async (files: File[]): Promise<void> => { for (const f of files) await read(f); };   // 順に読み、最後の 1 つが残る
	open.onclick = () => input.click(); input.onchange = () => { back(); void all([...input.files!]); input.value = ""; };
	shut.onclick = () => { globe.setLocal(null); show(); };
	let depth = 0; const files = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files"), on = (type: "dragenter" | "dragover" | "dragleave" | "drop", f: (e: DragEvent) => void) => addEventListener(type, e => { if (files(e)) { e.preventDefault(); f(e); } });
	on("dragenter", () => { depth++; zone.hidden = false; }); on("dragover", e => { e.dataTransfer!.dropEffect = "copy"; }); on("dragleave", () => { if (--depth <= 0) { depth = 0; zone.hidden = true; } });
	on("drop", e => { depth = 0; zone.hidden = true; back(); void all([...e.dataTransfer!.files]); });
}
