// ファイルを開く口：地図に落とすか、設定の画面のボタンで選ぶ。読むのは worker（初めて開いた時に読み込む）。開けるのは 1 つで、次を開くと入れ替わる（V2 と同じ）。
import { make } from "../app/hud.ts";
import { metersPerPixel } from "../src/camera.ts";
import type { Local } from "../src/overlay.ts";
import type { Model } from "../src/glb.ts";
import type { V3 } from "../src/math.ts";
import type { Mercator } from "../src/mercator.ts";
import type { Globe, Solid } from "../src/globe.ts";
import { wishOf } from "./pack.ts";
import { Cluster } from "./swarm.ts";
import type { CloudReport } from "./swarm.ts";
import { Player } from "./play.ts";
import type { Timed } from "./track.ts";
import type { Ask, Report } from "./worker.ts";

const JA: Record<string, string> = {
	"Open a file": "ファイルを開く", "Close {0}": "{0} を閉じる", "Drop GIS files here": "GIS ファイルをここに落とす", "Reading {0}…": "{0} を読んでいます…", "{0}: {1} features": "{0}：{1} 件", "{0}: map tiles, zoom {1} to {2}": "{0}：地図のタイル（ズーム {1}〜{2}）", "Could not open {0}: {1}": "{0} を開けませんでした：{1}",
	"this kind of file is not supported yet": "この種類のファイルには、まだ対応していません", "{0}: a picture on the map": "{0}：絵を地図に置きました", "{0}: a 3D model on the map": "{0}：3D 模型を地図に置きました", "{0}: a 3D model on the map, without some of its pictures": "{0}：3D 模型を地図に置きました（読めない絵は、色だけで描きます）", "the model needs other files; put everything in one .glb": "この模型は別のファイルも要ります。1 つの .glb にまとめてください", "the model has no triangles": "模型に三角形が入っていません", "this TIFF does not say where on Earth it is": "この TIFF には、地球のどこかを示す情報が入っていません", "its coordinate system is not supported": "この座標系には、まだ対応していません", "its tiles are not on the usual Web Mercator grid": "タイルの並びが Web メルカトルの決まった形ではありません", "there is nothing to draw in it": "描ける図形が入っていません", "the file is broken, or not what its name says": "壊れているか、名前と中身が合っていません",
	"{0}: a point cloud, {1} points": "{0}：点群（{1} 点）", "{0}: a point cloud, {1} points. The file has no coordinate system, so it is placed in Japan's plane rectangular zone {2} (EPSG:{3})": "{0}：点群（{1} 点）。座標系が書かれていないので、平面直角座標の {2} 系（EPSG:{3}）として置きました", "the file has no coordinate system. Look at its place on the map first, or add ?crs=EPSG:6677 to this page's address": "座標系が書かれていません。先に地図でその場所の近くを表示してから開くか、この頁の URL に ?crs=EPSG:6677 のように付けてください", "too many points; convert it to COPC (.copc.laz)": "点が多すぎます。COPC（.copc.laz）に変換すると開けます"
};
/** 開ける物（名前の終わり）。.gz も可 */
export const KINDS = /\.(geojson|json|topojson|ndjson|geojsonl|geojsons|jsonl|zip|kml|kmz|gpx|czml|gml|xml|fgb|gpkg|parquet|geoparquet|csv|tsv|xlsx|dxf|sqlite|sqlite3|spatialite|db|geopbf|pbf)(\.gz)?$|\.(pmtiles|mbtiles|tiff?|png|jpe?g|webp|gif|avif|glb|gltf|la[sz])$/i;
/** 範囲が画面に収まる視点（3 割の余白）。引きすぎると地図でなくなり、寄りすぎると周りが分からない */
export function fit([w, s, e, n]: [number, number, number, number], width: number, height: number, most = 17): { lon: number; lat: number; zoom: number } {
	const lat = (s + n) / 2, meters = Math.max((e - w) * 111320 * Math.cos(lat * Math.PI / 180) / width, (n - s) * 111320 / height, 1e-3) * 1.3;
	return { lon: (w + e) / 2, lat, zoom: Math.min(most, Math.max(3.6, Math.log2(metersPerPixel(0) / meters))) };
}
/** 図形と軌跡の両方が収まる視点。人工衛星のように高い所を飛ぶ物は、地球ごと見える所まで引く */
export function fitAll(l: { bounds: Local["bounds"] } | undefined, t: Timed | undefined, width: number, height: number): ReturnType<typeof fit> {
	const b = [l?.bounds, t?.bounds].filter(b => !!b).reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]), v = fit(b, width, height); return t && t.high > 1e5 ? { ...v, lat: 0, zoom: 1.2 } : { ...v, lon: (v.lon + 540) % 360 - 180 };
}
/** タイルの範囲が収まる視点。世界全体なら動かない（null）。束の一番粗い段が出る所までは寄る */
export const fitTiles = (m: Mercator, width: number, height: number): ReturnType<typeof fit> | null => { if (!m.bounds) return null; const v = fit(m.bounds, width, height); return { ...v, zoom: Math.min(17, Math.max(v.zoom, m.minZoom - 1.5)) }; };

export function buildDrop(row: HTMLElement, globe: Globe, lang: string, /** 画面の下の知らせ */ say: (text: string) => void, /** 設定の画面を閉じる */ back: () => void): /** 点群を URL から開く。stay＝視点を動かさない */ (copc: string, credit: string | undefined, stay: boolean) => Promise<void> {
	const t = (s: string, ...v: unknown[]): string => (lang === "ja" && JA[s] || s).replace(/\{(\d)\}/g, (_, i) => String(v[+i]));
	const input = make("input", { type: "file", hidden: true }), open = make("button", { type: "button", textContent: t("Open a file") }), shut = make("button", { type: "button", hidden: true }), lift = make("button", { type: "button", hidden: true }), zone = make("div", { id: "dropzone", hidden: true, textContent: t("Drop GIS files here") });
	row.replaceChildren(input, open, shut, lift); document.body.append(zone); let worker: Worker | null = null, wait: ReturnType<typeof setTimeout> | undefined;
	const tell = (text: string, stay = false): void => { clearTimeout(wait); say(text); if (!stay) wait = setTimeout(() => say(""), 5000); };
	const stop = (): void => { worker?.terminate(); worker = null; };
	/** 開いたファイルの、模型と浮かせた面 */ let solids: Solid[] = [], model = ""; const put = (local: Local | null, up: { center: V3; model: Model }[] = []): void => { for (const s of solids) s.remove(); model = ""; globe.setSwarm(null); globe.setLocal(local); solids = up.map(u => globe.addSolid(u.model, { center: u.center }, true)); };
	const player: Player = new Player(globe, lang, () => { put(null); show(); });
	const show = (): void => { const name = globe.local?.name ?? player.timed?.name ?? model; shut.hidden = !name; shut.textContent = name ? t("Close {0}", name) : ""; const m = globe.mercator; lift.hidden = !m; lift.textContent = m ? t("Close {0}", m.name) : ""; };
	const go = (v: { lon: number; lat: number; zoom: number }): void => { const to = { ...v, pitch: 0, bearing: 0 }; void (globe.body === "earth" ? globe.flyTo(to) : globe.goTo("earth", to)); };
	const small = ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4 || matchMedia("(pointer: coarse)").matches, count = (n: number): string => n.toLocaleString(lang);
	const read = (file: File | { name: string; copc: string; credit?: string; stay: boolean }, at?: [number, number]): Promise<void> => new Promise(done => {
		stop(); const failed = (why: string) => { stop(); tell(t("Could not open {0}: {1}", file.name, why)); done(); };
		if (file instanceof File && !KINDS.test(file.name)) return failed(t("this kind of file is not supported yet"));
		tell(t("Reading {0}…", file.name), true); const w = worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
		w.onerror = e => failed(e.message || "worker"); w.onmessage = ({ data: m }: MessageEvent<Report>) => {
			if (w !== worker) return done();
			if (m.type === "progress") return tell(t("Reading {0}…", file.name) + ` ${Math.round(m.share * 100)}%`, true);
			if (m.type === "error") return failed(m.message === "no CRS" ? t("the file has no coordinate system. Look at its place on the map first, or add ?crs=EPSG:6677 to this page's address") : /too many points/.test(m.message) ? t("too many points; convert it to COPC (.copc.laz)") : /no EPSG|no georeference/.test(m.message) ? t("this TIFF does not say where on Earth it is") : /unsupported CRS/.test(m.message) ? t("its coordinate system is not supported") + (m.message.match(/ \(?(EPSG:\d+)/)?.[1].replace(/^/, "（").concat("）") ?? "") : m.message === "outside files" ? t("the model needs other files; put everything in one .glb") : /triangles/.test(m.message) ? t("the model has no triangles") : m.message === "tile grid" ? t("its tiles are not on the usual Web Mercator grid") : m.message === "no shapes" ? t("there is nothing to draw in it") : /could not decode|JSON/.test(m.message) ? t("the file is broken, or not what its name says") : m.message);
			if (m.type === "tiles") { stop(); globe.setMercator(m.tiles); if (m.local || m.timed) { put(m.local ?? null, m.lifted); player.show(m.timed ?? null); } show(); tell(/\.(pmtiles|mbtiles|gpkg)$/i.test(file.name) ? t("{0}: map tiles, zoom {1} to {2}", m.tiles.name, m.tiles.minZoom, m.tiles.maxZoom) : t("{0}: a picture on the map", m.tiles.name)); const v = fitTiles(m.tiles, innerWidth, innerHeight); if (v) go(v); return done(); }
			if (m.type === "model") {
				stop(); player.show(null); put(null); const { model: q } = m; model = q.name; solids = [globe.addSolid(q.model, { at: q.at, height: q.height, turn: q.turn })]; globe.setOverlays(true); show(); tell(t(q.plain ? "{0}: a 3D model on the map, without some of its pictures" : "{0}: a 3D model on the map", q.name));
				const d = q.size / 2 / 111320, w = d / Math.cos(q.at[1] * Math.PI / 180); go({ ...fit([q.at[0] - w, q.at[1] - d, q.at[0] + w, q.at[1] + d], innerWidth, innerHeight, 20) }); return done();
			}
			if (m.type === "cloud") {   // 節を読み続けるので、worker は片付けずに渡す
				worker = null; player.show(null); put(null); const { info: i } = m, c = new Cluster(globe, w, i, m.root, small, "copc" in file ? file.credit : undefined); w.onmessage = ({ data }: MessageEvent<CloudReport>) => c.heard(data); w.onerror = e => console.warn(e.message); model = i.name; globe.setSwarm(c); show();
				tell(i.guess ? t("{0}: a point cloud, {1} points. The file has no coordinate system, so it is placed in Japan's plane rectangular zone {2} (EPSG:{3})", i.name, count(i.count), i.guess, 6668 + i.guess) : t("{0}: a point cloud, {1} points", i.name, count(i.count))); if (!("copc" in file && file.stay)) go(fit(i.bounds, innerWidth, innerHeight, 18)); return done();
			}
			if (m.type !== "done") return;
			stop(); put(m.local ?? null, m.lifted); player.show(m.timed ?? null); show(); tell(t("{0}: {1} features", file.name, ((m.local?.count ?? 0) + (m.timed ? m.timed.tracks.length + m.timed.stills.length : 0)).toLocaleString(lang)));
			go(fitAll(m.local, m.timed, innerWidth, innerHeight)); done();
		};
		const v = globe.view, q = new URLSearchParams(location.search), cloud = { crs: q.get("crs"), paint: q.get("points"), near: at ?? [v.lon, v.lat] as [number, number] }; if (!(file instanceof File)) return w.postMessage({ copc: file.copc, cloud } satisfies Ask); w.postMessage({ file, cloud, at: at ?? [v.lon, v.lat], dropped: !!at, width: metersPerPixel(v.zoom) * innerWidth / 2, wish: wishOf(q) } satisfies Ask);
	});
	const all = async (files: File[], at?: [number, number]): Promise<void> => { for (const f of files) await read(f, at); };   // 順に読み、最後の 1 つが残る
	open.onclick = () => input.click(); input.onchange = () => { back(); void all([...input.files!]); input.value = ""; };
	shut.onclick = () => { put(null); player.show(null); show(); }; lift.onclick = () => { globe.setMercator(null); show(); };
	globe.on("body", show); show();   // URL で敷いたタイルも、ここで外せる
	let depth = 0; const files = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files"), on = (type: "dragenter" | "dragover" | "dragleave" | "drop", f: (e: DragEvent) => void) => addEventListener(type, e => { if (files(e)) { e.preventDefault(); f(e); } });
	on("dragenter", () => { depth++; zone.hidden = false; }); on("dragover", e => { e.dataTransfer!.dropEffect = "copy"; }); on("dragleave", () => { if (--depth <= 0) { depth = 0; zone.hidden = true; } });
	on("drop", e => { depth = 0; zone.hidden = true; back(); const p = globe.body === "earth" ? globe.unproject(e.clientX, e.clientY) : null; void all([...e.dataTransfer!.files], p ? [p[0], p[1]] : undefined); });
	return (copc, credit, stay) => read({ name: decodeURIComponent(new URL(copc).pathname.split("/").pop()!), copc, credit, stay });
}
