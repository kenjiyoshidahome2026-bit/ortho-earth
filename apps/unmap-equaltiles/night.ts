// 夜の地球（試し・2026-12-18 Kenji「z<8 ぐらいでサンプルを作ってみてください」「Black Marble で十分かも」）。?nightz=a,b で切り替えの z。
// ?night（色版）／?night=gray（灰色版を描く側で暖かい灯の色に塗る）で出る。束＝NASA Black Marble 2016（3 km）を EqualTiles の N0〜N4 に焼いた
// face{f}.pmtiles（既定 /local/night/color・/local/night/gray）。N4 より寄った所は読む側で引き伸ばす。
//   z<NIGHT_FULL は夜の灯だけ（写真・地図の面を覆う・order over）→ NIGHT_FULL〜NIGHT_END で普通の地球（写真＋地図）へなめらかに移り、NIGHT_END より寄ると 0。
//   夜の間、道・川・鉄道・地名は暗い背景に合う控えめな色（薄い灰〜白）へ。色は z で補間＝NIGHT_END で昼の色に戻る（nightifyStyle）。
import { PMTiles } from "pmtiles";

/** 切り替えの範囲（?nightz=a,b・前の既定 2,3＝Kenji 12/18「z=2〜3 で切り替えて構いません。3〜4 がいいか 4〜6 ぐらいがいいか試せるといい」） */
export let NIGHT_FULL = 2.5, NIGHT_END = 3.5;   // 12/18 Kenji「z=2.5〜3.5 切り替わりを既定に」（前 2,3）
export function setNightZoom(a: number, b: number): void { if (Number.isFinite(a) && Number.isFinite(b) && b > a) { NIGHT_FULL = a; NIGHT_END = b; } }
const ATTR = "NASA Earth Observatory / Black Marble 2016 (Suomi NPP VIIRS)";
const MAX_ORDER = 4;
const DEBUG = typeof location !== "undefined" && /[?&]nightdebug/.test(location.search);

/** 灰色版の色付け：暗い所＝黒に近い紺、明るい所＝橙→白（0〜255 の明るさ → RGB） */
const RAMP: [number, [number, number, number]][] = [[0, [3, 6, 16]], [10, [6, 10, 26]], [40, [70, 34, 10]], [90, [190, 92, 20]], [150, [250, 160, 50]], [210, [255, 220, 140]], [255, [255, 252, 235]]];
const LUT = (() => {
	const t = new Uint8Array(256 * 3);
	for (let v = 0; v < 256; v++) {
		let i = 1; while (i < RAMP.length - 1 && v > RAMP[i][0]) i++;
		const [a, ca] = RAMP[i - 1], [b, cb] = RAMP[i], k = Math.max(0, Math.min(1, (v - a) / (b - a)));
		for (let c = 0; c < 3; c++) t[v * 3 + c] = Math.round(ca[c] + (cb[c] - ca[c]) * k);
	}
	return t;
})();

/** 引いた段の灯の持ち上げ：粗い段は子の平均＝点の灯が薄まる（z3.5 で 1 画素 約 20 km・焼きの冪平均 --pool-power=3 に足して、GPU の縮小でも薄まる分）。暗い所（海・陸の地色 ≲24）は動かさず、その上だけ倍にする。
 *  段ごとの倍率（Norder 0..4）。?nightgain=0 で持ち上げなし（k＝倍率の増し分に掛ける） */
const GAIN = [1.8, 1.6, 1.4, 1.2, 1.0];
let GAIN_K = 1;
export function setNightGain(k: number): void { if (Number.isFinite(k) && k >= 0) GAIN_K = k; }
const FLOOR = 24;
const gainLut = (z: number): Uint8Array => {
	const g = 1 + (GAIN[Math.min(z, GAIN.length - 1)] - 1) * GAIN_K, t = new Uint8Array(256);
	for (let v = 0; v < 256; v++) t[v] = Math.min(255, Math.round(v <= FLOOR ? v : FLOOR + (v - FLOOR) * g));
	return t;
};

// ---- 昼夜（?night=sun・gray-sun・12/18 Kenji「おっと地球全体が夜ですね？」）：太陽の高さで画素ごとに夜の灯の濃さを決める（昼の側は透明＝下の写真＋地図）。
// 太陽直下点はエンジンの夜面と同じ ephem/sun の sunSubpoint。薄明＝太陽高度 TWI[0]°（灯 0）〜 TWI[1]°（灯いっぱい）の間を smoothstep
const TWI = [0, -12];
// HEALPix の面内座標 → 経緯度（等積緯度）＝bake-healpix-nightlights.py の xyf2ll と同じ
const JRLL = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4], JPLL = [1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7];
const AUTH_INV = [0.0022392089963541137, 0.000002883197804937909, 5.086220665351937e-9, 1.0201876552175052e-11];
function xyf2ll(x: number, y: number, f: number): [number, number] {
	const jr = JRLL[f] - x - y, nr = jr < 1 ? jr : jr > 3 ? 4 - jr : 1;
	const zc = jr < 1 ? 1 - nr * nr / 3 : jr > 3 ? nr * nr / 3 - 1 : (2 - jr) * 2 / 3;
	const t = (((JPLL[f] * nr + x - y) % 8) + 8) % 8, phi = nr < 1e-15 ? 0 : Math.PI / 4 * t / nr;
	const xi = Math.asin(Math.max(-1, Math.min(1, zc)));
	return [xi + AUTH_INV[0] * Math.sin(2 * xi) + AUTH_INV[1] * Math.sin(4 * xi) + AUTH_INV[2] * Math.sin(6 * xi) + AUTH_INV[3] * Math.sin(8 * xi), phi];   // [緯度, 経度]（rad）
}
export interface SunAt { lon: number; lat: number }   // 太陽直下点（rad）

// ---- 月明かりの雲（?clouds=0 で切る・?cloudop=0..1＝濃い雲の濃さ・既定 0.4）。雲量（0〜255）の EqualTiles を夜の灯の上に塗り重ねる＝
//   雲の下の灯は滲んで（ぼかした灯と混ぜる）暗くなり、その上に暗い青灰色の雲。夜の層と同じタイルに焼き込む＝nightz の a〜b で夜と一緒に消える
export interface CloudOpts { base: string; op: number }
const CLOUD_RGB = [92, 104, 128];
async function decodeData(buf: ArrayBuffer, W: number): Promise<Uint8ClampedArray> {
	const bm = await createImageBitmap(new Blob([buf], { type: "image/webp" }));
	const cv = new OffscreenCanvas(W, W), cx = cv.getContext("2d", { willReadFrequently: true })!;
	cx.drawImage(bm, 0, 0, W, W); bm.close();
	return cx.getImageData(0, 0, W, W).data;
}

async function tint(bm: ImageBitmap, z: number, gray: boolean, tile?: { f: number; ix: number; iy: number }, sun?: SunAt, cloud?: { data: Uint8ClampedArray; op: number } | null): Promise<ImageBitmap> {
	const G = gainLut(z);
	const cv = new OffscreenCanvas(bm.width, bm.height), cx = cv.getContext("2d", { willReadFrequently: true })!;
	cx.drawImage(bm, 0, 0); bm.close();
	const im = cx.getImageData(0, 0, cv.width, cv.height), d = im.data;
	if (gray) for (let i = 0; i < d.length; i += 4) { const v = G[d[i]] * 3; d[i] = LUT[v]; d[i + 1] = LUT[v + 1]; d[i + 2] = LUT[v + 2]; d[i + 3] = 255; }
	else for (let i = 0; i < d.length; i += 4) {   // 色版：暖かい灯（赤 > 青）だけ持ち上げる＝雪や氷（青白い月明かり）は持ち上げない
		const r = d[i], g = d[i + 1], b = d[i + 2], w = Math.max(0, Math.min(1, (r - b) / 32));
		if (w > 0) { d[i] = r + (G[r] - r) * w; d[i + 1] = g + (G[g] - g) * w; d[i + 2] = b + (G[b] - b) * w; }
	}
	if (cloud) {
		const W = cv.width, bl = new OffscreenCanvas(W, W), bx = bl.getContext("2d", { willReadFrequently: true })!;
		cx.putImageData(im, 0, 0); bx.filter = `blur(${Math.max(1.5, 4 - z * 0.5)}px)`; bx.drawImage(cv, 0, 0);   // 雲の下で滲む灯（引いた段ほど 1 画素が広い＝ぼかしは小さく）
		const B = bx.getImageData(0, 0, W, W).data, C = cloud.data;
		for (let i = 0; i < d.length; i += 4) {
			const c = C[i] / 255; if (c <= 0.004) continue;
			const dim = 1 - 0.45 * c;
			for (let k = 0; k < 3; k++) d[i + k] = (d[i + k] * (1 - c) + B[i + k] * c) * dim;   // 雲の色そのものは別の層（mountClouds）
		}
	}
	if (sun && tile) {   // 昼の側を透明に（灯の濃さ＝太陽高度の smoothstep）
		const W = cv.width, n = W * 2 ** z, sd = Math.sin(sun.lat), cdl = Math.cos(sun.lat);
		const s0 = Math.sin(TWI[0] * Math.PI / 180), s1 = Math.sin(TWI[1] * Math.PI / 180);
		for (let r = 0; r < W; r++) for (let c = 0; c < W; c++) {
			const [la, lo] = xyf2ll((tile.ix * W + c + 0.5) / n, (tile.iy * W + r + 0.5) / n, tile.f);
			const sa = Math.sin(la) * sd + Math.cos(la) * cdl * Math.cos(lo - sun.lon);   // sin(太陽高度)
			const k = Math.max(0, Math.min(1, (sa - s0) / (s1 - s0))), a = k * k * (3 - 2 * k);
			d[(r * W + c) * 4 + 3] = Math.round(a * 255);
		}
	}
	cx.putImageData(im, 0, 0);
	return createImageBitmap(cv, { premultiplyAlpha: "none" });
}

/** EqualTiles の番地（z＝Norder・x＝面×2^z＋ix・y＝iy）で頼まれ、面ごとの PMTiles から WebP を返す口（s2-blend の写真の口と同じ作り） */
function nightPort(base: string, gray: boolean, sun?: SunAt, clouds?: CloudOpts | null): MessagePort {
	const ch = new MessageChannel(), port = ch.port1, arch = new Map<number, PMTiles>(), live = new Set<number>();
	const face = (f: number): PMTiles => { if (!arch.has(f)) arch.set(f, new PMTiles(`${base}/face${f}.pmtiles`)); return arch.get(f)!; };
	const carch = new Map<number, PMTiles>(), cface = (f: number): PMTiles => { if (!carch.has(f)) carch.set(f, new PMTiles(`${clouds!.base}/face${f}.pmtiles`)); return carch.get(f)!; };
	port.postMessage({ type: "info", info: { hpx: true, tileSize: 256, minZoom: 0, maxZoom: MAX_ORDER, bbox: null, attribution: ATTR, name: "Black Marble 2016" } });
	port.onmessage = async e => {
		const { id, z, x, y, abort } = (e.data || {}) as { id: number; z: number; x: number; y: number; abort?: boolean };
		if (abort) { live.delete(id); return; }
		live.add(id);
		const n = 2 ** z, f = Math.floor(x / n), ix = x - f * n;
		try {
			const [r, cr] = await Promise.all([face(f).getZxy(z, ix, y), clouds ? cface(f).getZxy(z, ix, y).catch(() => undefined) : undefined]);
			if (!live.delete(id)) return;
			if (DEBUG) console.log(`[night] z${z} f${f} ix${ix} y${y} ${r ? r.data.byteLength : 'null'}`);
			if (!r) { port.postMessage({ id, bitmap: null }); return; }
			let bitmap = await createImageBitmap(new Blob([r.data], { type: "image/webp" }), { premultiplyAlpha: "none" });
			const cloud = cr && clouds ? { data: await decodeData(cr.data, bitmap.width), op: clouds.op } : null;
			if (gray || GAIN_K > 0 || sun || cloud) bitmap = await tint(bitmap, z, gray, { f, ix, iy: y }, sun, cloud);
			port.postMessage({ id, bitmap }, [bitmap]);
		} catch {
			live.delete(id);
			port.postMessage({ id, bitmap: null });
		}
	};
	return ch.port2;
}

interface NightMap {
	raster: { add(id: string, spec: { port: MessagePort }, opts: Record<string, unknown>): Promise<unknown>; set(id: string, opts: Record<string, unknown>): boolean };
	cam: { zoom: number };
	onFrame(cb: () => void): () => void;
	mapEl: unknown;
}

/** 画像の層の段を device px で選ぶ（12/18 Kenji「dpr を合わさないとボケますね」）。エンジンはタイルの割りを CSS px で数える（selCss・既定）＝
 *  Retina（dpr 2）では 256 px のタイルが画面の 512 device px まで伸びてから割れる＝画像は 1 device px あたり 0.5〜1 画素しか無くボケる。
 *  ベクタは描き直すので CSS px で十分だが、画像は tileBias＝1/dpr で打ち消して device px で数える（枚数は約 4 倍）。?rasterdpr=0＝しない */
export function rasterDprBias(): { tileBias?: number } {
	if (/[?&]rasterdpr=0/.test(location.search)) return {};
	const d = Math.min(2, globalThis.devicePixelRatio || 1);   // エンジンの既定の描く解像度と同じ上限
	return d > 1 ? { tileBias: 1 / d } : {};
}

/** 夜の灯の層を足し、z で不透明度を動かす */
export async function mountNight(map: NightMap, base: string, gray: boolean, sunMs: number | null = null, clouds: CloudOpts | null = null): Promise<void> {
	let sun: SunAt | undefined;
	if (sunMs != null) { const { sunSubpoint } = await import("@ortho-earth/ephem/sun"); const [lon, lat] = sunSubpoint(sunMs); sun = { lon, lat }; }
	const op = (): number => Math.max(0, Math.min(1, (NIGHT_END - map.cam.zoom) / (NIGHT_END - NIGHT_FULL)));
	let o = op();
	await map.raster.add("night", { port: nightPort(base.replace(/\/+$/, ""), gray, sun, clouds) }, { order: "over", opacity: o, visible: o > 0.001, rank: 1001, poleCaps: false, hideFills: false, ...rasterDprBias() });
	const tag = document.createElement("div");
	tag.style.cssText = "position:absolute;left:8px;bottom:8px;z-index:20;padding:2px 8px;border-radius:8px;background:rgba(0,0,0,.55);color:#eee;font:11px ui-monospace,monospace;pointer-events:none";
	if (/[?&]night(=|&|$)/.test(location.search)) (map.mapEl as HTMLElement).append(tag);   // 計器の札は ?night を付けた試しの時だけ
	let zs = "";
	map.onFrame(() => { const t = `z ${map.cam.zoom.toFixed(2)} · nightz ${NIGHT_FULL},${NIGHT_END}${gray ? " · gray" : " · color"}${clouds ? ` · clouds ${clouds.op}` : ""}${sunMs != null ? ` · sun ${new Date(sunMs).toISOString().slice(0, 16)}Z` : ""}`; if (t !== zs) { zs = t; tag.textContent = t; } });
	(globalThis as Record<string, unknown>).__night = { set: (v: number) => { map.raster.set("night", { opacity: v, visible: v > 0.001 }); } };
	map.onFrame(() => { const v = op(); if (Math.abs(v - o) < 0.002) return; o = v; map.raster.set("night", { opacity: v, visible: v > 0.001 }); });
}

/** 夜の間の線と字の色（薄い灰〜白・控えめ）。昼の色へは NIGHT_FULL〜NIGHT_END で z の補間 */
const NIGHT_LINE: Record<string, string> = { road: "rgba(230,225,215,0.45)", highway: "rgba(255,225,180,0.6)", rail: "rgba(210,210,225,0.4)", water: "rgba(140,175,215,0.55)" };
const NIGHT_TEXT = "#e8e6e0", NIGHT_HALO = "rgba(0,0,0,0.75)";
type Layer = Record<string, unknown> & { id: string; type: string; paint?: Record<string, unknown> };
const zmix = (night: string, day: unknown): unknown[] => ["interpolate", ["linear"], ["zoom"], NIGHT_FULL, night, NIGHT_END, day];
export function nightifyStyle<S extends { layers: Layer[] }>(style: S): S {
	for (const L of style.layers) {
		const p = L.paint; if (!p) continue;
		if (L.type === "line" && typeof p["line-color"] === "string") {
			const id = L.id, c = /water|river|canal|stream/.test(id) ? NIGHT_LINE.water : /highway/.test(id) ? NIGHT_LINE.highway : /rail/.test(id) ? NIGHT_LINE.rail : NIGHT_LINE.road;
			p["line-color"] = zmix(c, p["line-color"]);
		} else if (L.type === "symbol") {
			if (typeof p["text-color"] === "string") p["text-color"] = zmix(NIGHT_TEXT, p["text-color"]);
			if (typeof p["text-halo-color"] === "string") p["text-halo-color"] = zmix(NIGHT_HALO, p["text-halo-color"]);
		}
	}
	return style;
}

// ---- 全球の雲の層（2026-12-18 Kenji「雲は全球入れていいんじゃない？」）：夜の灯とは別の raster の層（同じ雲量の束）。
//   昼＝白い雲（濃い所で DAY_OP）・夜＝暗い青灰色（濃い所で op＝?cloudop）。mode：day＝全部昼・night＝全部夜・sun＝太陽高度で混ぜる（薄明 0°〜−12°）。
//   寄ると ?cloudz=a,b（既定 2.5,3.5）で消える。北極の撮っていない所は雲なし
export let CLOUD_FULL = 2.5, CLOUD_END = 3.5;   // 12/18 Kenji「雲も夜と同じ(2.5〜3.5)でいいんじゃ」（前 3.5,5）
export function setCloudZoom(a: number, b: number): void { if (Number.isFinite(a) && Number.isFinite(b) && b > a) { CLOUD_FULL = a; CLOUD_END = b; } }
const DAY_RGB = [250, 251, 253], DAY_OP = 0.82, CLOUD_ATTR = "Clouds: NASA GIBS / Suomi NPP VIIRS 2016-09-20";
function cloudPort(base: string, mode: "day" | "night" | "sun", nightOp: number, sun?: SunAt): MessagePort {
	const ch = new MessageChannel(), port = ch.port1, arch = new Map<number, PMTiles>(), live = new Set<number>();
	const face = (f: number): PMTiles => { if (!arch.has(f)) arch.set(f, new PMTiles(`${base}/face${f}.pmtiles`)); return arch.get(f)!; };
	port.postMessage({ type: "info", info: { hpx: true, tileSize: 256, minZoom: 0, maxZoom: MAX_ORDER, bbox: null, attribution: CLOUD_ATTR, name: "Clouds" } });
	const s0 = Math.sin(TWI[0] * Math.PI / 180), s1 = Math.sin(TWI[1] * Math.PI / 180);
	port.onmessage = async e => {
		const { id, z, x, y, abort } = (e.data || {}) as { id: number; z: number; x: number; y: number; abort?: boolean };
		if (abort) { live.delete(id); return; }
		live.add(id);
		const n = 2 ** z, f = Math.floor(x / n), ix = x - f * n;
		try {
			const r = await face(f).getZxy(z, ix, y);
			if (!live.has(id)) return;
			if (!r) { live.delete(id); port.postMessage({ id, bitmap: null }); return; }
			const W = 256, C = await decodeData(r.data, W), cv = new OffscreenCanvas(W, W), cx = cv.getContext("2d")!, im = cx.createImageData(W, W), d = im.data;
			const N = W * n, sd = sun ? Math.sin(sun.lat) : 0, cdl = sun ? Math.cos(sun.lat) : 0;
			for (let row = 0; row < W; row++) for (let col = 0; col < W; col++) {
				const i = (row * W + col) * 4, c = C[i] / 255; if (c <= 0.004) continue;
				let nw = mode === "night" ? 1 : 0;
				if (mode === "sun" && sun) {
					const [la, lo] = xyf2ll((ix * W + col + 0.5) / N, (y * W + row + 0.5) / N, f);
					const sa = Math.sin(la) * sd + Math.cos(la) * cdl * Math.cos(lo - sun.lon), k = Math.max(0, Math.min(1, (sa - s0) / (s1 - s0)));
					nw = k * k * (3 - 2 * k);
				}
				for (let k = 0; k < 3; k++) d[i + k] = DAY_RGB[k] + (CLOUD_RGB[k] - DAY_RGB[k]) * nw;
				d[i + 3] = Math.round(255 * c * (DAY_OP + (nightOp - DAY_OP) * nw));
			}
			cx.putImageData(im, 0, 0);
			const bitmap = await createImageBitmap(cv, { premultiplyAlpha: "none" });
			if (!live.delete(id)) { bitmap.close(); return; }
			port.postMessage({ id, bitmap }, [bitmap]);
		} catch { live.delete(id); port.postMessage({ id, bitmap: null }); }
	};
	return ch.port2;
}
export async function mountClouds(map: NightMap, base: string, mode: "day" | "night" | "sun", nightOp: number, sunMs: number | null = null): Promise<void> {
	let sun: SunAt | undefined;
	if (mode === "sun" && sunMs != null) { const { sunSubpoint } = await import("@ortho-earth/ephem/sun"); const [lon, lat] = sunSubpoint(sunMs); sun = { lon, lat }; }
	const op = (): number => Math.max(0, Math.min(1, (CLOUD_END - map.cam.zoom) / (CLOUD_END - CLOUD_FULL)));
	let o = op();
	await map.raster.add("clouds", { port: cloudPort(base.replace(/\/+$/, ""), mode, nightOp, sun) }, { order: "over", opacity: o, visible: o > 0.001, rank: 1002, poleCaps: false, hideFills: false, ...rasterDprBias() });
	map.onFrame(() => { const v = op(); if (Math.abs(v - o) < 0.002) return; o = v; map.raster.set("clouds", { opacity: v, visible: v > 0.001 }); });
}
