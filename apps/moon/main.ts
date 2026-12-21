// 月の EqualTiles（試作・2026-12-21・Kenji「月を標高入りの HEALPix で作る」）。
// 地形＝標高の束（hpxd 版 3・画素 order 15＝約 54 m）・色＝影なしのアルベド（SVS CGI Moon Kit 2025・画素 order 12＝約 434 m）を色の層で貼り、
// 同じ標高から陰影を重ねる。空は黒（大気なし）＋星・太陽・地球（その時刻の月の自転で月に固定・どのズームでも）。地球の世界帯・地図・夜面・大気は出さない。
// 束の置き場＝既定は R2（https://tiles.equaltiles.org/moon-dem/・moon-color/＝bucket の GIS/hpx/moon-dem・moon-color・uploader の「月の束」で置く）。
// ?data=<URL>＝手元の焼き（dem-hpxd-pm/ と color-o12-pm/ の親・dev は /local/moon/＝MOON_DATA）。?shade=0..1＝陰影の濃さ。?sun=方位,高度（度）
import { dismissBoot } from "@ortho-earth/globe/boot/screen.js";
import { PMTiles } from "pmtiles";
import { orientation, bodyPos, moonGeo, EPS, type Mat3 } from "@ortho-earth/ephem";

const Q = new URLSearchParams(location.search);
const DATA = Q.get("data") ? new URL(Q.get("data")!.replace(/\/?$/, "/"), location.href).href : null;
const TILES = "https://tiles.equaltiles.org/";
const DEM = DATA ? DATA + "dem-hpxd-pm/" : TILES + "moon-dem/", COLOR = DATA ? DATA + "color-o12-pm/" : TILES + "moon-color/";
const DEM_ATTR = "LOLA: NASA LRO LOLA Team · SLDEM2015: NASA/JAXA (Barker et al. 2016) · South pole: Barker et al. 2023";
const COLOR_ATTR = "Colour: NASA SVS CGI Moon Kit (LROC: NASA/GSFC/ASU)";
const SHADE = Math.max(0, Math.min(1, +(Q.get("shade") ?? 0.9)));
const [SUN_AZ, SUN_ALT] = (Q.get("sun") || "315,30").split(",").map(Number);

/** 月の空（2026-12-21 Kenji「空も」）：その時刻の月の向き（IAU の自転＝ephem の orientation）で、天球・太陽・地球を月固定の向きへ。
 *  engine の軸は [cosφ·cosλ, sinφ, cosφ·sinλ]＝標準の (X, Y, Z)（Z＝北極）の Y と Z を入れ替えた物（P）。
 *  天球（赤道 J2000）→月固定＝P·Qᵀ·P（Q＝月固定→赤道＝Rx(ε)·O・O＝orientation＝月固定→黄道）。太陽・地球は黄道の向き→Oᵀ→P */
function moonSky(date: Date): { m: number[][]; sun: number[]; earth: number[]; earthK: number } {
	const O: Mat3 = orientation("moon", date), ce = Math.cos(EPS), se = Math.sin(EPS);
	const tO = (v: number[]): number[] => [0, 1, 2].map(i => O[0][i] * v[0] + O[1][i] * v[1] + O[2][i] * v[2]);   // Oᵀ·v（黄道→月固定）
	const eqToEcl = (v: number[]): number[] => [v[0], ce * v[1] + se * v[2], -se * v[1] + ce * v[2]];   // 赤道→黄道（標準の軸）
	const P = (v: number[]): number[] => [v[0], v[2], v[1]];
	const unit = (v: number[]): number[] => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
	// 天球の基底（engine の軸の e_j）を月固定へ＝m の列
	const cols = [0, 1, 2].map(j => { const e = [0, 0, 0]; e[j] = 1; return P(tO(eqToEcl(P(e)))); });
	const m = [0, 1, 2].map(i => cols.map(c => c[i]));
	const moonH = bodyPos("moon", date), geo = moonGeo(date);                       // 日心の月・地心の月（黄道 AU）
	const sun = P(tO(unit(moonH.map(v => -v)))), earth = P(tO(unit(geo.map(v => -v))));   // 月から見た太陽・地球
	const eToSun = unit(moonH.map((v, i) => geo[i] - v)), eToMoon = unit(geo);      // 地球から見た太陽・月
	const earthK = (1 + eToSun[0] * eToMoon[0] + eToSun[1] * eToMoon[1] + eToSun[2] * eToMoon[2]) / 2;   // 月から見た地球の輝面比
	return { m, sun, earth, earthK };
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
	const { setLang } = await import("@ortho-earth/globe/i18n.js");
	await setLang();
	try {
		const { createGlobe } = await import("@ortho-earth/globe");
		const colorIdx = await fetch(COLOR + "index.json").then(r => r.json()).catch(() => null) as { maxOrder?: number } | null;
		const terrain = { source: { type: "equaltiles-dem" as const, url: DEM, attribution: DEM_ATTR } };
		const map = await createGlobe({
			target: "#map", view: location.hash || "#2/0/0",
			region: null,
			style: { version: 8, sources: {}, layers: [{ id: "regolith", type: "background", paint: { "background-color": "#7a7a78" } }] },
			terrain, night: false, worldContent: false, coastline: false, mesh: false, chips: false,
			// 大気なし＝縁の光・霞・霧を出さない（テーマの大気の強さ 0・fog false）。空は黒＋星
			theme: { atmo: [0, 0, 0, 0] }, fog: false, atmosphere: false,
			stars: true, sky: false, bodySky: moonSky, render: { atmosphere: false }, clearColor: "#000000",
			zoomMax: 16, instruments: ["pos", "attr", "scale"], urlHash: true, persistView: false,
			debugGlobals: Q.get("debug") === "1",
		} as never) as unknown as {
			raster: { add(id: string, spec: { port: MessagePort }, opts: Record<string, unknown>): Promise<unknown> };
			addSource(id: string, src: unknown): void; addLayer(l: unknown): void;
			gadget: Record<string, () => unknown>;
		};
		dismissBoot();
		await map.raster.add("moon-color", { port: colorPort(COLOR, colorIdx?.maxOrder ?? 4) }, { order: "under", opacity: 1, poleCaps: false, hideFills: false });
		if (SHADE > 0) {
			map.addSource("moon-dem", terrain.source);
			map.addLayer({ id: "moon-shade", type: "hillshade", source: "moon-dem",
				// 引いた所（z<4）は勾配の強めが効きすぎて全面が灰色になる＝陰影を薄くして色（海の暗さ）を見せる。寄るほど濃く
				paint: { "hillshade-exaggeration": ["interpolate", ["linear"], ["zoom"], 2, SHADE * 0.3, 5, SHADE], "hillshade-illumination-direction": SUN_AZ, "hillshade-illumination-altitude": SUN_ALT,
					"hillshade-shadow-color": "#000000", "hillshade-highlight-color": "rgba(255,255,255,0.6)", "hillshade-accent-color": "rgba(0,0,0,0.6)" } });
		}
		map.gadget.cpos?.();
		map.gadget.compass?.();
		(window as unknown as { __map: unknown }).__map = map;
	} catch (e) { console.error("[moon] startup failed", e); dismissBoot(); }
})();
