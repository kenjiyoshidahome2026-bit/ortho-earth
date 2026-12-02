// 標高の 1 枚から陰影・段彩の絵を作る worker（2026-12-03）＝絵づくりをメインスレッドから外す。
// EqualTiles の番地のままの陰影は 1 枚（512²）ごとに勾配を東・北へ直す（core の hpxTileGrad）＝画素ごとの三角関数が重く、低級機ではメインスレッドが数秒止まった。
// 所有者は main（relief-bake.ts）。受け口＝{ id, kind: "shade" | "relief", h（転送）, n, … }・返事＝{ id, bitmap }（転送）| { id, bitmap: null, error? }
import { hpxTileGrad } from "@ortho-earth/core/raster-hpx";
import { shadeTile, reliefTile } from "./relief-pure.ts";
import type { ReliefJob } from "./relief-bake.ts";

const post = (m: unknown, tr: Transferable[] = []) => (self as unknown as { postMessage(m: unknown, tr: Transferable[]): void }).postMessage(m, tr);
self.onmessage = async (e: MessageEvent) => {
	const m = e.data as ReliefJob & { id: number; h: Float32Array };
	try {
		let rgba: Uint8ClampedArray<ArrayBuffer> | null = null;
		if (m.kind === "shade") {
			const g = hpxTileGrad(m.z, m.x, m.y, m.h, m.n);
			if (g) rgba = shadeTile({ h: m.h, n: m.n, z: m.zEq, lat0: 0, lat1: 0, grad: g, p: m.p });
		} else rgba = reliefTile(m.h, m.n, m.ramp) as Uint8ClampedArray<ArrayBuffer>;
		if (!rgba) { post({ id: m.id, bitmap: null }); return; }
		const bitmap = await createImageBitmap(new ImageData(rgba, m.n, m.n), { premultiplyAlpha: "none" });
		post({ id: m.id, bitmap }, [bitmap]);
	} catch (err) { post({ id: m.id, bitmap: null, error: String((err as Error)?.message || err) }); }
};
