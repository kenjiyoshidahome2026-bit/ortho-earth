// 惑星の色の束（面ごとの PMTiles・WebP）を EqualTiles の番地（z＝Norder・x＝面×2^z＋ix・y＝iy）で画像タイル層へ渡す口（unmap-equaltiles の夜の灯と同じ作り）
import { PMTiles } from "pmtiles";

/** map.raster.add(id, { port }, …) に渡す MessagePort。base＝face{f}.pmtiles の置き場 */
export function planetColorPort(base: string, maxOrder: number, attribution: string | null = null, name = "Planet colour"): MessagePort {
	base = base.replace(/\/?$/, "/");
	const ch = new MessageChannel(), port = ch.port1, arch = new Map<number, PMTiles>(), live = new Set<number>();
	const face = (f: number): PMTiles => { if (!arch.has(f)) arch.set(f, new PMTiles(`${base}face${f}.pmtiles`)); return arch.get(f)!; };
	port.postMessage({ type: "info", info: { hpx: true, tileSize: 256, minZoom: 0, maxZoom: maxOrder, bbox: null, attribution, name } });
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
