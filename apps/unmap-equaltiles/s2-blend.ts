// 地図⇔写真のスライダー（試し・2026-12-17 Kenji「航空写真とストリートが、切り替えではなく、スライド等でシームレスにかければ面白い」）。
// ?s2=<束の置き場>（既定 /local/s2＝face{f}.pmtiles を面ごとに）で出る。写真は EqualTiles のタイルのまま貼る画像の層（port の源・hpx）。
//   写真は塗り・陰影の上（order "over"）・道・線・名前の下＝写真の不透明度 t を上げると、陸・森・畑の塗りが写真に置き換わり、道と名前は最後まで残る。
//   自動＝引くと写真・寄ると地図（z6 で 1・z10 で 0）。
import { PMTiles } from "pmtiles";
import { S2_LEAD, s2FadeRange } from "./s2-fade.ts";
import { NIGHT_END, NIGHT_FULL, rasterDprBias } from "./night.ts";   // ?s2dpr=1＝写真も device px で段を選ぶ（試し・枚数は約 4 倍）

const ATTR = "Sentinel-2 cloudless: ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium";
/** 写真の時の海の段彩（引いた地球の写実の海を 1500 m 深い側へずらした色＝hpxhypso の REAL_SEA と同じ並び）。陸（標高 0 以上）は透明 */
export const S2_SEA_COLOR: unknown[] = ["interpolate", ["linear"], ["elevation"], -5500, "rgb(5,18,54)", -1500, "rgb(10,38,92)", -0.01, "rgb(16,55,111)", 0, "rgba(0,0,0,0)"];
/** ?s2only：標高 0〜60 m で写真の無い所（港の水路）も海の色で埋める＝写真の下。写真が薄れ始めたらすぐ退く（低い陸に青が残らない） */
export const S2_LOW_COLOR: unknown[] = ["interpolate", ["linear"], ["elevation"], -0.02, "rgba(16,55,111,0)", -0.01, "rgb(16,55,111)", 60, "rgb(16,55,111)", 60.01, "rgba(16,55,111,0)"];
/** 写真がいっぱいの間は、地図の面（陸・土地利用・水）を描かない（同「地帯や湖も要らなくなる」）。戻す閾は少し下 */
const FILLS = ["earth", "landuse-grass", "landuse-forest", "landuse-park", "water"], HIDE_AT = 0.98, SHOW_AT = 0.95;
const pair = (k: string, d: [number, number]): [number, number] => { const v = (new URLSearchParams(location.search).get(k) || "").split(",").map(Number); return v.length === 2 && v.every(Number.isFinite) && v[1] > v[0] ? [v[0], v[1]] : d; };
const [AUTO_FAR, AUTO_NEAR] = pair("s2auto", [6, 10]);   // 12/17 Kenji「もっと早めにOSMに切り替わっていいかも」（前 7〜13）・?s2auto=a,b
// 写真の上限の z（12/20 Kenji「z=11 ぐらい以降は、sentinel は不要」）：自動でも手動でも END_FULL から薄くし END で 0＝層を止める（タイルを頼まない）。?s2end=a,b
const [END_FULL, END] = pair("s2end", [10, 11]);
/** ?s2only＝幅は s2-fade.ts（=all は上限なし）・つまみも国境も出さない・陰影を写真の上へ */
const ONLY = /[?&]s2only(=|&|$)/.test(location.search), PURE = /[?&]s2only=all(&|$)/.test(location.search), [FADE_A, FADE_B] = s2FadeRange();
const ceilAt = (z: number): number => PURE ? 1 : ONLY ? Math.max(0, Math.min(1, (FADE_B - z) / (FADE_B - FADE_A))) : Math.max(0, Math.min(1, (END - z) / (END - END_FULL)));

/** EqualTiles の番地（z＝Norder・x＝面×2^z＋ix・y＝iy）で頼まれ、面ごとの PMTiles（z＝Norder・x＝ix・y＝iy）から WebP を返す口 */
/** 置き場の目録（index.json・R2 は gzip のまま返る＝頭の 1f8b を見て解く）。faces＝上がっている面・maxOrder＝束の最も細かい段。読めない（手元の置き場）＝null＝全部の面を聞く */
export async function s2Index(base: string): Promise<{ faces: Set<number>; maxOrder: number } | null> {
	try {
		const r = await fetch(`${base.replace(/\/+$/, "")}/index.json?t=${Date.now()}`, { cache: "no-store" });   // 面が上がれば頁を開き直すだけで写真になる（キャッシュ避け）
		if (!r.ok) return null;
		let b = new Uint8Array(await r.arrayBuffer());
		if (b[0] === 0x1f && b[1] === 0x8b) b = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
		const j = JSON.parse(new TextDecoder().decode(b)) as { faces?: { face: number }[]; maxOrder?: number };
		if (!Array.isArray(j.faces)) return null;
		return { faces: new Set(j.faces.map(f => f.face)), maxOrder: Number.isFinite(j.maxOrder) ? j.maxOrder! : 11 };
	} catch { return null; }
}

function s2Port(base: string, maxOrder: number, faces: Set<number> | null = null): MessagePort {
	const ch = new MessageChannel(), port = ch.port1, arch = new Map<number, PMTiles | null>(), live = new Set<number>();
	const face = (f: number): PMTiles | null => {
		if (!arch.has(f)) arch.set(f, faces && !faces.has(f) ? null : new PMTiles(`${base}/face${f}.pmtiles`));   // 目録に無い面は聞かない＝透明（下は今の写実の色）
		return arch.get(f)!;
	};
	port.postMessage({ type: "info", info: { hpx: true, tileSize: 256, minZoom: 0, maxZoom: maxOrder, bbox: null, attribution: ATTR, name: "Sentinel-2 2021" } });
	port.onmessage = async e => {
		const { id, z, x, y, abort } = (e.data || {}) as { id: number; z: number; x: number; y: number; abort?: boolean };
		if (abort) { live.delete(id); return; }
		live.add(id);
		const n = 2 ** z, f = Math.floor(x / n), ix = x - f * n;
		try {
			const pm = face(f), r = pm ? await pm.getZxy(z, ix, y).catch(() => { arch.set(f, null); return undefined; }) : undefined;   // 読めない＝その面の束がまだ無い
			if (!live.delete(id)) return;
			if (!r) { port.postMessage({ id, bitmap: null }); return; }   // 束に無い＝全部が海か写真の外＝透明（海は下の段彩 s2-sea）
			const bitmap = await createImageBitmap(new Blob([r.data], { type: "image/webp" }), { premultiplyAlpha: "none" });
			port.postMessage({ id, bitmap }, [bitmap]);
		} catch (err) {
			live.delete(id);
			if (/404|Bad response|Wrong magic/i.test(String(err))) arch.set(f, null);   // その面の束がまだ無い＝以後は聞かない
			port.postMessage({ id, bitmap: null });
		}
	};
	return ch.port2;
}

interface BlendMap {
	raster: { add(id: string, spec: { port: MessagePort }, opts: Record<string, unknown>): Promise<unknown>; set(id: string, opts: Record<string, unknown>): boolean };
	cam: { zoom: number };
	setLayoutProperty(id: string, name: string, value: unknown): unknown;
	addGint(pbf: never, opts?: object): unknown;
	setPaintProperty(id: string, name: string, value: unknown, o?: { transition?: boolean }): unknown;
	getLayer(id: string): unknown;
	onFrame(cb: () => void): () => void;
	requestDraw?(): void;
	mapEl: unknown;
}

/** 写真の時の国境（海岸線は描かない＝写真と海の段彩が見せる・2026-12-17 Kenji「写真なら、海岸線不要」「国境線は必要」）。
 *  エンジンの世界の線（admin0）は国の面の辺＝海岸線と国境が同じ線なので切って、陸の国境だけの線（NE admin_0_boundary_lines_land）を足す */
async function addBorders(map: BlendMap): Promise<void> {
	const { geopbf } = await import("geopbf");
	const NAME = "ne_10m_admin_0_boundary_lines_land";
	let pbf = await geopbf(NAME).catch(() => null);
	if (!pbf?.unPackGint) pbf = await geopbf(`https://naturalearth.s3.amazonaws.com/10m_cultural/${NAME}.zip`, { name: NAME }).catch(e => { console.warn("[s2] borders", e); return null; });
	if (!pbf) return;
	const table = (a: number): Float32Array => { const t = new Float32Array(256 * 4); t.set([1, 1, 1, a]); t.set([1, 1, 1, a], 4); return t; };
	// 夜の灯（?night 系）の間は描かない（12/18 Kenji「夜付きでは国境線を消しましょう」）：夜が薄れる nightz の a〜b で一緒に出てくる
	const night = /[?&]night(=|&|$)/.test(location.search), alphaAt = (z: number): number => night ? 0.75 * Math.max(0, Math.min(1, (z - NIGHT_FULL) / (NIGHT_END - NIGHT_FULL))) : 0.75;
	let a = alphaAt(map.cam.zoom);
	const h = map.addGint(pbf as never, { order: -10, interactive: false, maxZoom: 9, style: { styleTable: table(a), lineWidth: 0.8 } }) as { style(s: object): void } | null;
	if (h && night) map.onFrame(() => { const v = alphaAt(map.cam.zoom); if (Math.abs(v - a) < 0.01 && !(v === 0 && a > 0) && !(v === 0.75 && a < 0.75)) return; a = v; h.style({ styleTable: table(v), lineWidth: 0.8 }); });
}
export async function mountS2Blend(map: BlendMap, base: string, start: number, maxOrder = 11): Promise<void> {
	const idx = await s2Index(base);
	if (idx) console.log(`[s2] ${base}: faces ${[...idx.faces].join(",")} · Norder ≤ ${idx.maxOrder}`);
	await map.raster.add("s2", { port: s2Port(base.replace(/\/+$/, ""), Math.min(maxOrder, idx?.maxOrder ?? maxOrder), idx?.faces ?? null) }, { order: "over", opacity: Math.min(start, ceilAt(map.cam.zoom)), visible: Math.min(start, ceilAt(map.cam.zoom)) > 0.001, rank: 1000, poleCaps: false, ...(/[?&]s2dpr=1/.test(location.search) ? rasterDprBias() : {}) });
	const box = document.createElement("div");
	box.id = "s2-blend";
	box.style.cssText = "position:absolute;left:50%;bottom:28px;transform:translateX(-50%);z-index:20;display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:20px;background:rgba(255,255,255,.88);box-shadow:0 1px 6px rgba(0,0,0,.25);font:13px system-ui,sans-serif;color:#222;user-select:none";
	box.innerHTML = `<span>Map</span><input id="s2-t" type="range" min="0" max="100" step="1" style="width:220px"><span>Photo</span>`
		+ `<label style="margin-left:8px;display:flex;align-items:center;gap:4px"><input id="s2-auto" type="checkbox">Auto</label>`;
	if (!ONLY) (map.mapEl as HTMLElement).append(box);
	const slider = box.querySelector<HTMLInputElement>("#s2-t")!, auto = box.querySelector<HTMLInputElement>("#s2-auto")!;
	let want = start, t = -1, fillsHidden = false;   // want＝つまみ（自動なら z から）の濃さ・t＝上限の z を掛けて実際に出している濃さ
	// ?s2only：OSM が画面を覆うまでは写真を薄くしない（速く寄ると地図が間に合わず、下地が見えた）。覆ったら 0.4 秒で z どおりの濃さへ。4 秒待っても来なければ諦める
	let ready = !ONLY || PURE || map.cam.zoom >= FADE_B, hold = 0, since = 0, tick = performance.now();
	const holdAt = (): number => {
		if (!ONLY || PURE) return 0;
		const now = performance.now(), dt = now - tick, z = map.cam.zoom; tick = now;
		if (z < FADE_A - S2_LEAD) { ready = false; since = 0; return hold = 1; }
		if (!ready) {
			since ||= now;
			const s = (globalThis as { __hpxvt?: { stats(): { shown: number; blank: number } } }).__hpxvt?.stats();
			ready = !!s && s.shown > 0 && s.blank < 0.02 || now - since > 4000;
			return hold = 1;
		}
		return hold = Math.max(0, hold - Math.min(dt, 50) / 400);
	};
	const apply = (w: number): void => {
		want = Math.max(0, Math.min(1, w));
		const pos = String(Math.round(want * 100)); if (slider.value !== pos) slider.value = pos;
		const c = ceilAt(map.cam.zoom), v = Math.max(Math.min(want, c), holdAt());
		if (hold > 0 && map.cam.zoom >= FADE_A - S2_LEAD) map.requestDraw?.();   // 待っている間・薄れている間は描き続ける
		if (slider.disabled !== (c === 0)) { slider.disabled = c === 0; box.style.opacity = c === 0 ? "0.5" : "1"; }
		if (v === t || Math.abs(v - t) < 0.002 && v > 0 && v < 1) return;
		t = v;
		map.raster.set("s2", { opacity: v, visible: v > 0.001 });
		if (map.getLayer("s2-sea")) map.setPaintProperty("s2-sea", "color-relief-opacity", v, { transition: false });
		if (map.getLayer("s2-low")) map.setPaintProperty("s2-low", "color-relief-opacity", v ** 8, { transition: false });
		if (ONLY && !PURE) map.raster.set("relief-shade", { opacity: 1 - 0.5 * v });   // 写真の上では陰影を半分に・地図になったら普段の強さ
		const hide = fillsHidden ? v > SHOW_AT : v >= HIDE_AT;
		if (hide !== fillsHidden) { fillsHidden = hide; for (const id of FILLS) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", hide ? "none" : "visible"); }
	};
	apply(start);
	if (!ONLY) void addBorders(map);
	else { let done = false; map.onFrame(() => { if (!done) done = map.raster.set("relief-shade", { rank: 1001, ...(PURE ? {} : { opacity: 1 - 0.5 * t }) }); }); }   // 陰影の層は後から来る＝来た時に 1 回だけ写真（rank 1000）の上へ
	slider.addEventListener("input", () => { auto.checked = false; apply(+slider.value / 100); });
	map.onFrame(() => apply(auto.checked ? (AUTO_NEAR - map.cam.zoom) / (AUTO_NEAR - AUTO_FAR) : want));
	(globalThis as Record<string, unknown>).__s2 = { set: (v: number) => { auto.checked = false; apply(v); }, auto: (on = true) => { auto.checked = on; }, refresh: () => { t = -1; apply(want); } };
}
