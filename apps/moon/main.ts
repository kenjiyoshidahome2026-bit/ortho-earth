// 月の EqualTiles（試作・2026-12-21・Kenji「月を標高入りの HEALPix で作る」）。
// 地形＝標高の束（hpxd 版 3・画素 order 15＝約 54 m）・色＝影なしのアルベド（SVS CGI Moon Kit 2025・画素 order 12＝約 434 m）を色の層で貼り、
// 同じ標高から陰影を重ねる。空は黒（大気なし）＋星。地球の世界帯・地図・夜面・大気は出さない。
// 束の置き場＝既定は R2（https://tiles.equaltiles.org/moon-dem/・moon-color/＝bucket の GIS/hpx/moon-dem・moon-color・uploader の「月の束」で置く）。
// ?data=<URL>＝手元の焼き（dem-hpxd-pm/ と color-o12-pm/ の親・dev は /local/moon/＝MOON_DATA）。?shade=0..1＝陰影の濃さ。?sun=方位,高度（度）
import { dismissBoot } from "@ortho-earth/globe/boot/screen.js";
import { PMTiles } from "pmtiles";
import { geopbf } from "geopbf";
import { gunzip, isGzip } from "geopbf/gzip";
import { bodyPos, moonGeo, orientation } from "@ortho-earth/ephem";

const Q = new URLSearchParams(location.search);
const DATA = Q.get("data") ? new URL(Q.get("data")!.replace(/\/?$/, "/"), location.href).href : null;
const TILES = "https://tiles.equaltiles.org/";
const DEM = DATA ? DATA + "dem-hpxd-pm/" : TILES + "moon-dem/", COLOR = DATA ? DATA + "color-o12-pm/" : TILES + "moon-color/";
const DEM_ATTR = "LOLA: NASA LRO LOLA Team · SLDEM2015: NASA/JAXA (Barker et al. 2016) · South pole: Barker et al. 2023";
const COLOR_ATTR = "Colour: NASA SVS CGI Moon Kit (LROC: NASA/GSFC/ASU)";
const SHADE = Math.max(0, Math.min(1, +(Q.get("shade") ?? 0.9)));
const [SUN_AZ, SUN_ALT] = (Q.get("sun") || "315,30").split(",").map(Number);
const NAMES = Q.get("names") !== "0";
let LIGHT = Q.get("light") !== "0";   // ?light=0＝実時間の太陽をやめ、従来の固定の陰影（?sun=）で＝全球を一様に明るく（裏・夜側も見える）。画面のスイッチでも切り替え（URL に残す）

// ---- 太陽光・地球光（実時間・共通の時計＝map.clock に従う）----
// 月の体固定系（x＝本初子午線・z＝北極＝IAU・球メッシュと同じ約束）での太陽・地球の向き：orientation("moon")＝体固定→黄道J2000 の回転行列（行優先）＝転置で戻す。
// 太陽＝月から見た日心の逆向き（−bodyPos("moon")）・地球＝−moonGeo（地心月の逆）。
// 地面の照明（setGroundLighting＝Lambert・地形の法線）の dir に太陽を入れ、夜側の明るさ（足す値）に地球光を入れる：
// 月から見た地球の満ち欠け k＝(1＋cos∠(地球→太陽, 地球→月))/2（新月の頃＝満地球＝最大）。
// ⚠足す値は球全体に一様＝裏側（地球が見えない側）の夜にも同じだけ乗る（光は 1 本しか入れられない・残り）
type V3 = [number, number, number];
const unit = (v: number[]): V3 => { const n = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / n, v[1] / n, v[2] / n]; };
const toBody = (M: number[][], v: number[]): V3 => unit([M[0][0] * v[0] + M[1][0] * v[1] + M[2][0] * v[2], M[0][1] * v[0] + M[1][1] * v[1] + M[2][1] * v[2], M[0][2] * v[0] + M[1][2] * v[1] + M[2][2] * v[2]]);
// 月面は Lambert でない（Lommel–Seeliger 寄り＝満月が縁まで平らに明るく、明暗境界の手前まで明るさが落ちにくい）＝Lambert の倍率を上げて
// 頭打ち（clamp 1）させる近似：GAIN 2.5＝太陽高度 24° 以上で全開・それより低い所は斜面の向きがそのまま明暗に出る（境界の起伏が立つ）
const GAIN = Math.max(0.5, +(Q.get("gain") ?? 2.5));
const EARTHSHINE = Math.max(0, +(Q.get("earthshine") ?? 0.09));   // 満地球の時の夜側の明るさ（昼＝1 に対して）。物理の比は 1/1000 級＝見えるように持ち上げる
function moonLight(ms: number) {
	const date = new Date(ms), M = orientation("moon", date) as number[][];
	const m = bodyPos("moon", date), g = moonGeo(date);
	const sun = toBody(M, [-m[0], -m[1], -m[2]]), earth = toBody(M, [-g[0], -g[1], -g[2]]);
	const eSun = unit([-(m[0] - g[0]), -(m[1] - g[1]), -(m[2] - g[2])]), eMoon = unit(g);   // 地球→太陽・地球→月
	const k = (1 + eSun[0] * eMoon[0] + eSun[1] * eMoon[1] + eSun[2] * eMoon[2]) / 2;
	const ll = (v: V3) => ({ lon: Math.atan2(v[1], v[0]) * 180 / Math.PI, lat: Math.asin(v[2]) * 180 / Math.PI });
	return { sun, earth, earthPhase: k, subSolar: ll(sun), subEarth: ll(earth) };
}   // ?names=0＝地名を出さない

// ---- 月の地名＝/solar/ と同じ置き場・同じ形（正本 packages/world/sky/moon.json＝IAU 採択の主な地名 2,023・USGS GPN）。
// sky/moon_nomenclature.geopbf（英語＝IAU 名）＋ sky/moon_nomenclature.i18n/<lang>.json（{ GPN id: 名前 }・26 言語・欠けは英語へ落とす）。
// 出す順と大きさの閾値は /solar/ の drawMoonNames に揃える：海・大洋・湖・入江・沼＝最優先・斜体（画面で 16px から）／着陸地点＝橙／
// 細長い地形（谷・尾根・断崖・クレーター列）＝70px から／他（クレーター等）＝36px から。重なりは優先の低い方が譲る（symbol の衝突判定）
const SKY_DATA = "https://kenjiyoshidahome2026-bit.github.io/ortho-data/globe/sky/";
const MOON_R_KM = 1737.4;
const MOON_SEAS = new Set(["ME", "OC", "LC", "SI", "PA"]), MOON_SITES = new Set(["ST", "PL"]), MOON_LINES = new Set(["RI", "DO", "VA", "CA", "RU"]);
const skyGet = (url: string) => fetch(url).catch(() => fetch(url, { cache: "force-cache" }));
async function moonNames(lang: string) {
	const [pbf, pack] = await Promise.all([
		skyGet(SKY_DATA + "moon_nomenclature.geopbf").then(async r => {
			if (!r.ok) throw new Error(`moon_nomenclature: HTTP ${r.status}`);
			const b = await r.blob();
			return geopbf(await (await isGzip(b) ? await gunzip(b) : b).arrayBuffer(), { name: "moon_nomenclature", gint: false });
		}),
		lang === "en" ? null : skyGet(`${SKY_DATA}moon_nomenclature.i18n/${lang}.json`).then(r => r.ok ? r.json() : null).catch(() => null),
	]);
	const L: Record<string, string> = (pack as { names?: Record<string, string> } | null)?.names || {};
	// 画面での直径 dPx＝d/(2πR)×256×2^z（z の定義＝WORLD_PX 256 の正射スケール）→ 閾値 thr を越える z＝mz
	const TYCHO_ID = 6163;
	const mz = (d: number, thr: number) => Math.max(0, Math.log2(thr * 2 * Math.PI * MOON_R_KM / (Math.max(d, 0.1) * 256)));
	const feats = ((pbf as unknown as { geojson: { features: { properties: { id: number; name: string; code: string; diameter: number }; geometry: unknown }[] } }).geojson.features).map(f => {
		// ティコ（IAU GPN の番号 6163＝どの言語でも同じ）だけは格上げ（2026-12-21 Kenji「ティコだけは優先順位を上げて」）：全体表示から出し、衝突でも譲らない（rank 3＝専用の層を一番先に足す）
		const p = f.properties, tycho = +p.id === TYCHO_ID;
		const rank = tycho ? 3 : MOON_SEAS.has(p.code) ? 0 : MOON_SITES.has(p.code) ? 1 : 2;
		const z = rank === 3 ? 0 : rank === 0 ? mz(p.diameter, 16) : rank === 1 ? 3.5 : mz(p.diameter, MOON_LINES.has(p.code) ? 70 : 36);
		return { type: "Feature", geometry: f.geometry, properties: { id: p.id, label: L[p.id] || p.name, name: p.name, code: p.code, rank, mz: Math.round(z * 100) / 100, sort: tycho ? -1e9 : rank * 1e5 - p.diameter } };
	});
	console.log(`[moon] ${feats.length} names (${Object.keys(L).length} ${lang})`);
	return { type: "FeatureCollection", features: feats };
}

/** 色の束（面ごとの PMTiles・WebP）を EqualTiles の番地（z＝Norder・x＝面×2^z＋ix・y＝iy）で返す口（unmap-equaltiles の夜の灯と同じ作り） */
function colorPort(base: string, maxOrder: number): MessagePort {
	const ch = new MessageChannel(), port = ch.port1, arch = new Map<number, PMTiles>(), live = new Set<number>();
	const face = (f: number): PMTiles => { if (!arch.has(f)) arch.set(f, new PMTiles(`${base}face${f}.pmtiles`)); return arch.get(f)!; };
	port.postMessage({ type: "info", info: { hpx: true, tileSize: 256, minZoom: 0, maxZoom: maxOrder, bbox: null, attribution: COLOR_ATTR, name: "Moon colour" } });
	port.onmessage = async e => {
		const { id, z, x, y, abort } = (e.data || {}) as { id: number; z: number; x: number; y: number; abort?: boolean };
		if (abort) { live.delete(id); return; }
		live.add(id);
		const n = 2 ** z, f = Math.floor(x / n), ix = x - f * n;
		try {
			const r = await face(f).getZxy(z, ix, y);
			if (!live.delete(id)) return;
			if (!r) { port.postMessage({ id, bitmap: null }); return; }
			const bitmap = await createImageBitmap(new Blob([r.data], { type: "image/webp" }), { premultiplyAlpha: "none" });
			port.postMessage({ id, bitmap }, [bitmap]);
		} catch {
			live.delete(id);
			port.postMessage({ id, bitmap: null });
		}
	};
	return ch.port2;
}

(async () => {
	const { setLang, getLang } = await import("@ortho-earth/globe/i18n.js");
	await setLang();
	try {
		const { createGlobe } = await import("@ortho-earth/globe");
		const colorIdx = await fetch(COLOR + "index.json").then(r => r.json()).catch(() => null) as { maxOrder?: number } | null;
		// negative＝負の標高をそのまま描く：月の基準面（半径 1737.4 km）より低い盆地（南極エイトケン・東の海・雨の海＝最深 −9 km 級）を 0 m へ寄せない
		// 初段の常駐（2026-12-21 Kenji「DEM の表示が遅れるので、初段の DEM を常駐して」）：Norder 0（12 枚・約 12 MB）は起動時に読んで追い出さない・
		// Norder 2（192 枚）は起動時に先読みするが追い出しは普段どおり。?dempin=0＝前のまま・?demwarm=0＝先読みだけやめる（比べる用）
		const PIN = Q.get("dempin") !== "0";
		const terrain = { source: { type: "equaltiles-dem" as const, url: DEM, attribution: DEM_ATTR, negative: true, ...(PIN ? { resident: 0, ...(Q.get("demwarm") !== "0" ? { prefetch: 2 } : {}) } : {}) } };
		const map = await createGlobe({
			target: "#map", view: location.hash || "#2/0/0",
			region: null,
			style: { version: 8, sources: {}, layers: [{ id: "regolith", type: "background", paint: { "background-color": "#7a7a78" } }] },
			terrain, night: false, worldContent: false, coastline: false, mesh: false, chips: false,
			// 大気なし＝縁の光・霞・霧を出さない（テーマの大気の強さ 0・fog false）。空は黒＋星
			theme: { atmo: [0, 0, 0, 0] }, fog: false, atmosphere: false,
			stars: true, sky: false, render: { atmosphere: false }, clearColor: "#000000",
			zoomMax: 16, instruments: ["pos", "attr", "scale"], urlHash: true, persistView: false,
			debugGlobals: Q.get("debug") === "1",
		} as never) as unknown as {
			raster: { add(id: string, spec: { port: MessagePort }, opts: Record<string, unknown>): Promise<unknown> };
			addSource(id: string, src: unknown): void; addLayer(l: unknown): void;
			gadget: Record<string, () => unknown>;
		};
		dismissBoot();
		await map.raster.add("moon-color", { port: colorPort(COLOR, colorIdx?.maxOrder ?? 4) }, { order: "under", opacity: 1, poleCaps: false, hideFills: false });
		// 太陽光・地球光は入り切りできる（2026-12-21 Kenji「太陽光＋地球光スイッチを作り、それを切ると通常の陰影（全表示）」）＝切ると照明を外し、陰影は固定の向き（?sun=）
		let setLight = (_on: boolean): void => {};
		{
			const clock = (map as unknown as { clock: { time: number; on(ev: string, f: () => void): unknown } }).clock;
			const gl = map as unknown as { setGroundLighting(l: unknown): void };
			let last = -Infinity;
			const apply = (force = false) => {
				const t = clock.time;
				if (!LIGHT || !force && Math.abs(t - last) < 60e3) return;   // 太陽は月面を 1 時間に約 0.5° 動く＝時計の 1 分刻みで十分
				last = t;
				const L = moonLight(t);
				gl.setGroundLighting({ dir: L.sun, color: [1, 1, 1], lambert: [GAIN, EARTHSHINE * L.earthPhase], normal: "terrain", fade: null, night: null });
				(window as unknown as { __moonLight: unknown }).__moonLight = L;
			};
			// 陰影の層（hillshade）も実の太陽へ：視点の中心での太陽の方位・高度（局所の東・北・上）＝動かすたびに向け直す。
			// 地面の照明（Lambert）だけだと寄った所の起伏が弱い（法線が粗い）＝陰影で立てる。夜側は Lambert が暗くするので陰影の明るい側も沈む
			const mm = map as unknown as { getCenter(): { lng: number; lat: number }; on(ev: string, f: () => void): void; setPaintProperty(l: string, k: string, v: unknown): void };
			let aimed = "";
			const aim = () => {
				const L = (window as unknown as { __moonLight?: ReturnType<typeof moonLight> }).__moonLight; if (!LIGHT || !L || SHADE <= 0) return;
				const c = mm.getCenter(), lo = c.lng * Math.PI / 180, la = c.lat * Math.PI / 180, [x, y, z] = L.sun;
				const e = -Math.sin(lo) * x + Math.cos(lo) * y, n = -Math.sin(la) * Math.cos(lo) * x - Math.sin(la) * Math.sin(lo) * y + Math.cos(la) * z;
				const u = Math.cos(la) * Math.cos(lo) * x + Math.cos(la) * Math.sin(lo) * y + Math.sin(la) * z;
				const az = (Math.atan2(e, n) * 180 / Math.PI + 360) % 360, alt = Math.max(2, Math.asin(Math.max(-1, Math.min(1, u))) * 180 / Math.PI);
				// 向けを変えると陰影の層は全部焼き直し（その間は起伏が消える）＝15° 刻み（高度 10° 刻み）に丸め、動いている間は向け直さない（止まってから）
				const azq = Math.round(az / 15) * 15 % 360, altq = Math.min(60, Math.max(5, Math.round(alt / 10) * 10));
				const key = `${azq}/${altq}`; if (key === aimed) return; aimed = key;
				mm.setPaintProperty("moon-shade", "hillshade-illumination-direction", azq);
				mm.setPaintProperty("moon-shade", "hillshade-illumination-altitude", altq);
			};
			setLight = on => {
				LIGHT = on;
				if (on) { last = -Infinity; apply(true); aimed = ""; aim(); return; }
				gl.setGroundLighting(null); aimed = "";
				if (SHADE > 0) { mm.setPaintProperty("moon-shade", "hillshade-illumination-direction", SUN_AZ); mm.setPaintProperty("moon-shade", "hillshade-illumination-altitude", SUN_ALT); }
			};
			apply(true);
			clock.on("change", () => { apply(true); aim(); });
			clock.on("tick", () => { apply(); aim(); });
			let settle = 0;
			mm.on("move", () => { clearTimeout(settle); settle = setTimeout(aim, 700) as unknown as number; });
			setTimeout(aim, 0);
			// 時計の操作盤（再生・早送り）は出さない（2026-12-21 Kenji「時間遷移は追いつかないから不要。やるとすれば、年・月・日・時・分を指定しての表示」）＝上の並びの日時の欄で決める
		}
		if (SHADE > 0) {
			map.addSource("moon-dem", terrain.source);
			map.addLayer({ id: "moon-shade", type: "hillshade", source: "moon-dem",
				// 引いた所（z<4）は勾配の強めが効きすぎて全面が灰色になる＝陰影を薄くして色（海の暗さ）を見せる。寄るほど濃く
				paint: { "hillshade-exaggeration": ["interpolate", ["linear"], ["zoom"], 2, SHADE * 0.3, 5, SHADE], "hillshade-illumination-direction": SUN_AZ, "hillshade-illumination-altitude": SUN_ALT,
					"hillshade-shadow-color": "#000000", "hillshade-highlight-color": "rgba(255,255,255,0.6)", "hillshade-accent-color": "rgba(0,0,0,0.6)" } });
		}
		if (NAMES) moonNames(getLang()).then(data => {
			map.addSource("moon-names", { type: "geojson", data });
			const shown = [">=", ["zoom"], ["get", "mz"]];
			const common = { type: "symbol", source: "moon-names", layout: { "text-field": ["get", "label"], "symbol-sort-key": ["get", "sort"], "text-allow-overlap": false },
				paint: { "text-halo-color": "rgba(0,0,0,0.85)", "text-halo-width": 1.5 } };
			// 海など＝斜体・明るい／着陸地点＝橙・点の上／他＝小さめ。先に足した層が優先（衝突で後ろが譲る）
			map.addLayer({ ...common, id: "moon-names-tycho", filter: ["==", ["get", "rank"], 3],
				layout: { ...common.layout, "text-size": 12.5, "text-anchor": "bottom", "text-offset": [0, -0.2] }, paint: { ...common.paint, "text-color": "rgba(255,255,255,0.98)" } });
			map.addLayer({ ...common, id: "moon-names-seas", filter: ["all", ["==", ["get", "rank"], 0], shown],
				layout: { ...common.layout, "text-size": 13, "text-font": ["Noto Sans Italic"], "text-letter-spacing": 0.05 }, paint: { ...common.paint, "text-color": "rgba(235,240,250,0.92)" } });
			map.addLayer({ ...common, id: "moon-names-sites", filter: ["all", ["==", ["get", "rank"], 1], shown],
				layout: { ...common.layout, "text-size": 11.5, "text-anchor": "bottom", "text-offset": [0, -0.4] }, paint: { ...common.paint, "text-color": "rgba(255,214,140,0.95)" } });
			map.addLayer({ ...common, id: "moon-names-other", filter: ["all", ["==", ["get", "rank"], 2], shown],
				layout: { ...common.layout, "text-size": 11 }, paint: { ...common.paint, "text-color": "rgba(215,222,235,0.85)" } });
		}).catch(e => console.warn("[moon] names load failed", e));
		// ---- 表・裏のボタン（2026-12-21 Kenji「地球から見た表と裏を一発で表示」）：今の時計の時刻で、月から見た地球の向き（地球直下点＝秤動込み）を
		// 真ん中に置いた全体表示＝表、その反対側（対蹠点）＝裏。北を上・真上から・円盤が画面の短辺の 8 割に収まる段（z2 で半径約 34×2^z px）
		{
			const clock = (map as unknown as { clock: { time: number } }).clock;
			const cam = map as unknown as { flyTo(o: { center: [number, number]; zoom: number; bearing: number; pitch: number; essential?: boolean }): void };
			const ja = getLang() === "ja";
			const go = (far: boolean) => {
				const e = moonLight(clock.time).subEarth, lon = far ? (e.lon > 0 ? e.lon - 180 : e.lon + 180) : e.lon, lat = far ? -e.lat : e.lat;
				const z = Math.log2(0.4 * Math.min(innerWidth, innerHeight) / 34.3);
				cam.flyTo({ center: [lon, lat], zoom: Math.round(z * 100) / 100, bearing: 0, pitch: 0, essential: true });
			};
			const bar = document.createElement("div");
			bar.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:20;display:flex;gap:6px;font:13px system-ui,sans-serif";
			for (const [far, label, title] of [[false, ja ? "表" : "Near side", ja ? "地球から見た面（今の秤動）" : "The face seen from Earth now"], [true, ja ? "裏" : "Far side", ja ? "地球から見えない面" : "The face never seen from Earth"]] as const) {
				const b = document.createElement("button");
				b.type = "button"; b.textContent = label; b.title = title;
				b.style.cssText = "white-space:nowrap;padding:5px 14px;border-radius:14px;border:1px solid rgba(255,255,255,.35);background:rgba(20,20,24,.72);color:#eee;cursor:pointer";
				b.onclick = () => go(far);
				bar.append(b);
			}
			// ---- 日時（年・月・日・時・分＝手元の時刻・時間帯を添える）：欄を変えた時刻に止める・「現在」で実時間へ。進めない（早送り無し）。
			// 決めた時刻は URL の # に t=…Z として残る（エンジンの共有 URL＝止めた時計を書く）＝再読み込み・共有で同じ月。t が無い＝開いた時の今
			const ck = (map as unknown as { clock: { time: number; isLive(): boolean; setTime(ms: number): unknown; setStep(s: number): unknown; live(): unknown; on(ev: string, f: () => void): unknown } }).clock;
			if (!ck.isLive()) ck.setStep(0);   // t= で開いた時は、その時刻に止める（s 無しだと t から進み出す）
			const pad = (n: number) => String(n).padStart(2, "0");
			const local = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
			const tz = (ms: number) => new Intl.DateTimeFormat(ja ? "ja-JP" : undefined, { timeZoneName: "short" }).formatToParts(new Date(ms)).find(x => x.type === "timeZoneName")?.value ?? "";
			const btnCss = "white-space:nowrap;padding:5px 12px;border-radius:14px;border:1px solid rgba(255,255,255,.35);background:rgba(20,20,24,.72);color:#eee;cursor:pointer";
			const dt = document.createElement("input");
			dt.type = "datetime-local"; dt.step = "60"; dt.min = "1800-01-01T00:00"; dt.max = "2049-12-31T23:59";
			dt.title = ja ? "年・月・日・時・分（手元の時刻）" : "Year, month, day, hour, minute (local time)";
			dt.style.cssText = "margin-left:8px;padding:3px 8px;border-radius:14px;border:1px solid rgba(255,255,255,.35);background:rgba(20,20,24,.72);color:#eee;font:inherit;color-scheme:dark";
			const zone = document.createElement("span");
			zone.style.cssText = "align-self:center;color:#bbb;font-size:12px";
			const now = document.createElement("button"); now.type = "button"; now.textContent = ja ? "現在" : "Now"; now.style.cssText = btnCss;
			now.title = ja ? "今の時刻へ（実時間で追う）" : "Back to the current time (follows real time)";
			let editing = false;
			const syncDt = () => {
				if (!editing) dt.value = local(ck.time);
				zone.textContent = tz(ck.time);
				now.style.borderColor = ck.isLive() ? "rgba(140,200,255,.8)" : "rgba(255,255,255,.35)";
			};
			dt.addEventListener("focus", () => { editing = true; });
			dt.addEventListener("blur", () => { editing = false; });
			// 欄を変えたらすぐその時刻を表示（2026-12-21 Kenji「『表示』は消して、時刻を変えるとそれを直接表示して」）＝ボタン無し。打ち途中の不完全な値（空）は無視
			const apply = () => { const v = new Date(dt.value).getTime(); if (!Number.isFinite(v) || v === ck.time) return; ck.setTime(v); ck.setStep(0); zone.textContent = tz(v); now.style.borderColor = "rgba(255,255,255,.35)"; };
			let applyT = 0;   // 年や時を上下で回している間は計算し直さない（止まって 300 ms 後）。欄の値は完全な日時の時だけ入る
			dt.addEventListener("input", () => { clearTimeout(applyT); applyT = setTimeout(apply, 300) as unknown as number; });
			dt.addEventListener("change", () => { clearTimeout(applyT); apply(); });
			now.onclick = () => { editing = false; ck.live(); syncDt(); };
			ck.on("change", syncDt);
			setInterval(() => { if (ck.isLive()) syncDt(); }, 30e3);
			syncDt();
			bar.append(dt, zone, now);
			const lb = document.createElement("button");
			lb.type = "button"; lb.title = ja ? "太陽光・地球光（実時間）の入り切り。切ると全体を一様に照らす" : "Real sunlight + earthshine on/off (off = evenly lit everywhere)";
			const paint = () => { lb.textContent = (ja ? "太陽光 " : "Sunlight ") + (LIGHT ? "ON" : "OFF"); lb.style.cssText = `white-space:nowrap;padding:5px 14px;border-radius:14px;border:1px solid ${LIGHT ? "rgba(255,210,120,.7)" : "rgba(255,255,255,.35)"};background:rgba(20,20,24,.72);color:${LIGHT ? "#ffd98a" : "#aaa"};cursor:pointer;margin-left:8px`; lb.setAttribute("aria-pressed", String(LIGHT)); };
			lb.onclick = () => {
				setLight(!LIGHT); paint();
				const u = new URL(location.href); if (LIGHT) u.searchParams.delete("light"); else u.searchParams.set("light", "0");
				history.replaceState(history.state, "", u);
			};
			paint(); bar.append(lb);
			document.body.append(bar);
			// 距離の物差し（2026-12-21 Kenji「距離スケールは欲しい」）：エンジンは全体表示（.world＝星空の舞台）で紙の計器として隠す＝月の頁は全 z で出す。長さは月の半径（1737.4 km）で測っている
			const st = document.createElement("style");
			// 右上の空の時計（#sky-clock）も出さない（2026-12-21 Kenji「右上の時刻は不要」）＝日時は上の欄で見る
			st.textContent = ":is(.qm, #map).world #scale { opacity: 1; pointer-events: auto; } #sky-clock { display: none !important; }";
			document.head.append(st);
		}
		// 現在地（GPS）とコンパス（北上げ）は載せない（2026-12-21 Kenji「月に現在地表示はいらない。ノースアップも、表・裏があるからいらない」）
		(window as unknown as { __map: unknown }).__map = map;
	} catch (e) { console.error("[moon] startup failed", e); dismissBoot(); }
})();
