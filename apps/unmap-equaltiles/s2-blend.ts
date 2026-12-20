// 地図⇔写真のスライダー（試し・2026-12-17 Kenji「航空写真とストリートが、切り替えではなく、スライド等でシームレスにかければ面白い」）。
// ?s2=<束の置き場>（既定 /local/s2＝face{f}.pmtiles を面ごとに）で出る。写真は EqualTiles のタイルのまま貼る画像の層（port の源・hpx）。
//   写真は塗り・陰影の上（order "over"）・道・線・名前の下＝写真の不透明度 t を上げると、陸・森・畑の塗りが写真に置き換わり、道と名前は最後まで残る。
//   自動＝引くと写真・寄ると地図（z6 で 1・z10 で 0）。
import { PMTiles } from "pmtiles";
import { s2FadeRange, s2TilesFrom } from "./s2-fade.ts";
import { rasterDprBias } from "./night.ts";   // 写真も device px で段を選ぶ（12/20 Kenji「荒く感じます」）。?s2dpr=0＝前の CSS px

const ATTR = "Sentinel-2 cloudless: ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium";
/** 写真の時の海の段彩（引いた地球の写実の海を 1500 m 深い側へずらした色＝hpxhypso の REAL_SEA と同じ並び）。陸（標高 0 以上）は透明 */
export const S2_SEA_COLOR: unknown[] = ["interpolate", ["linear"], ["elevation"], -5500, "rgb(5,18,54)", -1500, "rgb(10,38,92)", -0.01, "rgb(16,55,111)", 0, "rgba(0,0,0,0)"];
/** ?s2only：標高 0〜60 m で写真の無い所（港の水路）も海の色で埋める＝写真の下。写真が薄れ始めたらすぐ退く（低い陸に青が残らない） */
export const S2_LOW_COLOR: unknown[] = ["interpolate", ["linear"], ["elevation"], -0.02, "rgba(16,55,111,0)", -0.01, "rgb(16,55,111)", 60, "rgb(16,55,111)", 60.01, "rgba(16,55,111,0)"];
/** 写真がいっぱいの間は、地図の面（陸・土地利用・水）を描かない（同「地帯や湖も要らなくなる」）。戻す閾は少し下 */
const FILLS = ["earth", "landuse-grass", "landuse-forest", "landuse-park", "water"], HIDE_AT = 0.98, SHOW_AT = 0.95;
const [AUTO_FAR, AUTO_NEAR] = s2FadeRange();
// 写真の上限の z：自動でも手動でも s2-fade.ts の幅で薄くし、終わりで 0＝層を止める（タイルを頼まない）。12/20 Kenji：z11 → z6.5
/** ?s2only＝幅は s2-fade.ts（=all は上限なし）・つまみも国境も出さない・陰影を写真の上へ */
const ONLY = /[?&]s2only(=|&|$)/.test(location.search), PURE = /[?&]s2only=all(&|$)/.test(location.search), [FADE_A, FADE_B] = s2FadeRange(), FROM = s2TilesFrom();
const ceilAt = (z: number): number => PURE ? 1 : Math.max(0, Math.min(1, (FADE_B - z) / (FADE_B - FADE_A)));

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
	setPaintProperty(id: string, name: string, value: unknown, o?: { transition?: boolean }): unknown;
	getLayer(id: string): unknown;
	onFrame(cb: () => void): () => void;
	requestDraw?(): void;
	mapEl: unknown;
}

export async function mountS2Blend(map: BlendMap, base: string, start: number, maxOrder = 11): Promise<void> {
	const idx = await s2Index(base);
	if (idx) console.log(`[s2] ${base}: faces ${[...idx.faces].join(",")} · Norder ≤ ${idx.maxOrder}`);
	await map.raster.add("s2", { port: s2Port(base.replace(/\/+$/, ""), Math.min(maxOrder, idx?.maxOrder ?? maxOrder), idx?.faces ?? null) }, { order: "over", opacity: Math.min(start, ceilAt(map.cam.zoom)), visible: Math.min(start, ceilAt(map.cam.zoom)) > 0.001, rank: 1000, poleCaps: false, ...(/[?&]s2dpr=0/.test(location.search) ? {} : rasterDprBias()) });
	const box = document.createElement("div");
	box.id = "s2-blend";
	box.style.cssText = "position:absolute;left:50%;bottom:28px;transform:translateX(-50%);z-index:20;display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:20px;background:rgba(255,255,255,.88);box-shadow:0 1px 6px rgba(0,0,0,.25);font:13px system-ui,sans-serif;color:#222;user-select:none";
	box.innerHTML = `<span>Map</span><input id="s2-t" type="range" min="0" max="100" step="1" style="width:220px"><span>Photo</span>`
		+ `<label style="margin-left:8px;display:flex;align-items:center;gap:4px"><input id="s2-auto" type="checkbox">Auto</label>`;
	if (!ONLY) (map.mapEl as HTMLElement).append(box);
	const slider = box.querySelector<HTMLInputElement>("#s2-t")!, auto = box.querySelector<HTMLInputElement>("#s2-auto")!;
	let want = start, t = -1, fillsHidden = false;   // want＝つまみ（自動なら z から）の濃さ・t＝上限の z を掛けて実際に出している濃さ
	// ?s2only：OSM が画面を覆うまでは写真を薄くしない（速く寄ると地図が間に合わず、下地が見えた）。覆ったら 0.4 秒で z どおりの濃さへ。4 秒待っても来なければ諦める
	let ready = PURE || map.cam.zoom >= FADE_B, hold = 0, since = 0, tick = performance.now();
	const holdAt = (): number => {
		if (PURE) return 0;
		const now = performance.now(), dt = now - tick, z = map.cam.zoom; tick = now;
		if (z < FROM) { ready = false; since = 0; return hold = 1; }
		if (!ready) {
			since ||= now;
			const s = (globalThis as { __hpxvt?: { stats(): { shown: number; blank: number } } }).__hpxvt?.stats();
			ready = !!s && s.shown > 0 && s.blank < 0.02 || now - since > 4000;
			return hold = 1;
		}
		return hold = Math.max(0, hold - Math.min(dt, 50) / 400);
	};
	// 引いている間は、切り替わりの 1 段手前から写真を見えない濃さで読み始める（速く引くと写真が間に合わず、陸の下地が見えた）。止まっていれば読まない
	let lastZ = map.cam.zoom, outUntil = 0, pre = false;
	const preload = (): boolean => { const z = map.cam.zoom, now = performance.now(); if (z < lastZ - 1e-4) outUntil = now + 1000; lastZ = z; return now < outUntil && z < FADE_B + 1; };
	const apply = (w: number): void => {
		want = Math.max(0, Math.min(1, w));
		const pos = String(Math.round(want * 100)); if (slider.value !== pos) slider.value = pos;
		const c = ceilAt(map.cam.zoom), v = Math.max(Math.min(want, c), want * holdAt());
		if (hold > 0 && map.cam.zoom >= FROM) map.requestDraw?.();   // 待っている間・薄れている間は描き続ける
		if (slider.disabled !== (c === 0)) { slider.disabled = c === 0; box.style.opacity = c === 0 ? "0.5" : "1"; }
		const p = v <= 0.001 && want > 0 && preload(); if (v > 0.001) preload();
		if (p !== pre) { pre = p; map.raster.set("s2", { opacity: Math.max(0, v), visible: p || v > 0.001 }); if (p) setTimeout(() => map.requestDraw?.(), 1100); }
		if (v === t || Math.abs(v - t) < 0.002 && v > 0 && v < 1) return;
		t = v;
		map.raster.set("s2", { opacity: v, visible: p || v > 0.001 });
		if (map.getLayer("s2-sea")) map.setPaintProperty("s2-sea", "color-relief-opacity", v, { transition: false });
		if (map.getLayer("s2-low")) map.setPaintProperty("s2-low", "color-relief-opacity", v ** 8, { transition: false });
		if (!PURE) map.raster.set("relief-hypso", { visible: want < 1 || v < 1 });   // 写真の下で見えない段彩は描かない（画像の層の予算を空ける）
		if (!PURE) map.raster.set("relief-shade", { opacity: 1 - 0.5 * v });   // 写真の上では陰影を半分に・地図になったら普段の強さ
		const hide = fillsHidden ? v > SHOW_AT : v >= HIDE_AT;
		if (hide !== fillsHidden) { fillsHidden = hide; for (const id of FILLS) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", hide ? "none" : "visible"); }
	};
	apply(start);
	{ let done = false, hyp = PURE; map.onFrame(() => { if (!hyp) hyp = map.raster.set("relief-hypso", { visible: t < 1 }); if (!done) done = map.raster.set("relief-shade", { rank: 1001, ...(PURE ? {} : { opacity: 1 - 0.5 * t }) }); }); }   // 陰影の層は後から来る＝来た時に 1 回だけ写真（rank 1000）の上へ
	slider.addEventListener("input", () => { auto.checked = false; apply(+slider.value / 100); });
	map.onFrame(() => apply(auto.checked ? (AUTO_NEAR - map.cam.zoom) / (AUTO_NEAR - AUTO_FAR) : want));
	(globalThis as Record<string, unknown>).__s2 = { set: (v: number) => { auto.checked = false; apply(v); }, auto: (on = true) => { auto.checked = on; }, refresh: () => { t = -1; apply(want); } };
}
