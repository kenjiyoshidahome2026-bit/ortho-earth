// 地図⇔写真のスライダー（試し・2026-12-17 Kenji「航空写真とストリートが、切り替えではなく、スライド等でシームレスにかければ面白い」）。
// ?s2=<束の置き場>（既定 /local/s2＝face{f}.pmtiles を面ごとに）で出る。写真は EqualTiles のタイルのまま貼る画像の層（port の源・hpx）。
//   写真は塗り・陰影の上（order "over"）・道・線・名前の下＝写真の不透明度 t を上げると、陸・森・畑の塗りが写真に置き換わり、道と名前は最後まで残る。
//   自動＝引くと写真・寄ると地図（z6 で 1・z10 で 0）。
import { PMTiles } from "pmtiles";
import { xyfToLonLat } from "@ortho-earth/core/healpix";

const ATTR = "Sentinel-2 cloudless: ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium";
/** 写真の時の海＝0 m の色 1 色（引いた地球の写実の浅い海と同じ・2026-12-17 Kenji「写真になれば、0m」）。写真の透明な所（海）と、写真の範囲（南緯 60°〜北緯 82.75°）で束に無いタイル（全部が海）をこの色で塗る */
const SEA0 = "rgb(12,44,98)"   /* 引いた地球の写実の海の深さ 2500 m の色（hpxhypso の REAL_SEA）＝同日「海の色がビビッド過ぎる、もっと深く」 */, LAT_N = 82.75, LAT_S = -60;
/** 写真がいっぱいの間は、地図の面（陸・土地利用・水）を描かない（同「地帯や湖も要らなくなる」）。戻す閾は少し下 */
const FILLS = ["earth", "landuse-grass", "landuse-forest", "landuse-park", "water"], HIDE_AT = 0.98, SHOW_AT = 0.95;
const AUTO_FAR = 6, AUTO_NEAR = 10;   // 12/17 Kenji「もっと早めにOSMに切り替わっていいかも」（前 7〜13）

/** EqualTiles の番地（z＝Norder・x＝面×2^z＋ix・y＝iy）で頼まれ、面ごとの PMTiles（z＝Norder・x＝ix・y＝iy）から WebP を返す口 */
function s2Port(base: string, maxOrder: number): MessagePort {
	const ch = new MessageChannel(), port = ch.port1, arch = new Map<number, PMTiles | null>(), live = new Set<number>();
	const face = (f: number): PMTiles | null => {
		if (!arch.has(f)) arch.set(f, new PMTiles(`${base}/face${f}.pmtiles`));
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
			const cv = new OffscreenCanvas(256, 256), cx = cv.getContext("2d")!;
			if (!r) {   // 束に無い＝写真の範囲の中なら全部が海（海の透明化で消したタイル）・外（南極・北の果て）は何も出さない
				const ll = xyfToLonLat(f, (ix + 0.5) / n, (y + 0.5) / n);
				if (arch.get(f) === null || !(ll[1] < LAT_N && ll[1] > LAT_S)) { port.postMessage({ id, bitmap: null }); return; }
				cx.fillStyle = SEA0; cx.fillRect(0, 0, 256, 256);
			} else {
				const bm = await createImageBitmap(new Blob([r.data], { type: "image/webp" }), { premultiplyAlpha: "none" });
				cx.fillStyle = SEA0; cx.fillRect(0, 0, 256, 256); cx.drawImage(bm, 0, 0); bm.close();
			}
			const bitmap = cv.transferToImageBitmap();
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
	getLayer(id: string): unknown;
	onFrame(cb: () => void): () => void;
	mapEl: unknown;
}

export async function mountS2Blend(map: BlendMap, base: string, start: number, maxOrder = 11): Promise<void> {
	await map.raster.add("s2", { port: s2Port(base.replace(/\/+$/, ""), maxOrder) }, { order: "over", opacity: start, visible: start > 0, rank: 1000, poleCaps: false });
	const box = document.createElement("div");
	box.id = "s2-blend";
	box.style.cssText = "position:absolute;left:50%;bottom:28px;transform:translateX(-50%);z-index:20;display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:20px;background:rgba(255,255,255,.88);box-shadow:0 1px 6px rgba(0,0,0,.25);font:13px system-ui,sans-serif;color:#222;user-select:none";
	box.innerHTML = `<span>Map</span><input id="s2-t" type="range" min="0" max="100" step="1" style="width:220px"><span>Photo</span>`
		+ `<label style="margin-left:8px;display:flex;align-items:center;gap:4px"><input id="s2-auto" type="checkbox">Auto</label>`;
	(map.mapEl as HTMLElement).append(box);
	const slider = box.querySelector<HTMLInputElement>("#s2-t")!, auto = box.querySelector<HTMLInputElement>("#s2-auto")!;
	let t = -1, fillsHidden = false;
	const apply = (v: number): void => {
		v = Math.max(0, Math.min(1, v));
		if (Math.abs(v - t) < 0.002) return;
		t = v; slider.value = String(Math.round(v * 100));
		map.raster.set("s2", { opacity: v, visible: v > 0.001 });
		const hide = fillsHidden ? v > SHOW_AT : v >= HIDE_AT;
		if (hide !== fillsHidden) { fillsHidden = hide; for (const id of FILLS) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", hide ? "none" : "visible"); }
	};
	apply(start);
	slider.addEventListener("input", () => { auto.checked = false; apply(+slider.value / 100); });
	map.onFrame(() => { if (auto.checked) apply((AUTO_NEAR - map.cam.zoom) / (AUTO_NEAR - AUTO_FAR)); });
	(globalThis as Record<string, unknown>).__s2 = { set: (v: number) => { auto.checked = false; apply(v); }, auto: (on = true) => { auto.checked = on; } };
}
