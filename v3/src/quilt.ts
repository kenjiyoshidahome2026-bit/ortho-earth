// 何段もの絵を重ねた大きな絵（KML の SuperOverlay）：タイルに掛かる、その細かさで要る絵だけを開いて描く（worker の中）。
import { apply3, drawImageQuad, quadMapping } from "geopbf/edit/imagequad";
import type { Corners, QuadImage } from "geopbf/edit/imagequad";
import { Lru } from "./data.ts";
import { mercX, mercY } from "./mercator.ts";

type Ctx = OffscreenCanvasRenderingContext2D;
/** ZIP の中の 1 つ。まだ読んでいない */
export interface Zipped {
	/** 頭と、縮めたままの中身（後ろに余りが付く） */ raw: Blob;
	/** 縮めたままの長さ */ length: number;
	/** 解いた後の長さ */ full: number;
	deflated: boolean;
}
export async function unzip({ raw, length, full, deflated }: Zipped): Promise<Blob> {
	const h = new DataView(await raw.slice(0, 30).arrayBuffer());
	if (h.byteLength < 30 || h.getUint32(0, true) !== 0x04034b50) throw new Error("the ZIP is broken");
	const first = 30 + h.getUint16(26, true) + h.getUint16(28, true),
		body = raw.slice(first, first + length);
	if (!deflated) return body;
	let got = 0;
	const guard = new TransformStream<Uint8Array, Uint8Array>({
		transform(b, out) {
			if ((got += b.byteLength) > full) throw new Error("the ZIP is broken"); // 書いてある長さを超えて膨らむ物は、途中で止める
			out.enqueue(b);
		},
	});
	return new Response(body.stream().pipeThrough(new DecompressionStream("deflate-raw")).pipeThrough(guard)).blob();
}
export interface Piece {
	image: Blob | Zipped;
	corners: Corners;
	alpha: number;
	/** 世界の 1 辺がこの画素数より粗い時は出さない（0＝いつも出す） */ from: number;
	/** メルカトルの範囲（0〜1。日付変更線をまたげば 1 を超える） */ box: [number, number, number, number];
}
/** 後ろほど上に重ねる */
export interface Pieces {
	/** これより細かい段を、ここから描く */ above: number;
	list: Piece[];
}
export const open = async (i: Piece["image"]): Promise<ImageBitmap> => createImageBitmap("raw" in i ? await unzip(i) : i);
/** 四隅で置いた絵を、1 辺 S 画素のタイル z/x/y に描く */
export function stamp(g: Ctx, im: ImageBitmap, corners: Corners, alpha: number, z: number, x: number, y: number, S: number): void {
	const { H } = quadMapping(corners),
		{ width: w, height: h } = im,
		k = S * 2 ** z,
		at = (u: number, v: number): [number, number] => {
			const p = apply3(H, u, v);
			return [p[0] * k - x * S, p[1] * k - y * S];
		};
	if (Math.abs(H[6]) + Math.abs(H[7]) < 1e-6) {
		// 平行四辺形＝1 度で貼れる
		const [a, b] = at(0, 0),
			[c, d] = at(1, 0),
			[e, f] = at(0, 1);
		g.save();
		g.globalAlpha = alpha;
		g.setTransform((c - a) / w, (d - b) / w, (e - a) / h, (f - b) / h, a, b);
		g.drawImage(im, 0, 0);
		g.restore();
	} else drawImageQuad(g, im as QuadImage, corners, (lon, lat) => [mercX(lon) * k - x * S, mercY(lat) * k - y * S], { alpha });
}
/** タイル z/x/y に、1 辺 S 画素で描く時に要る絵と、そのタイルの x（日付変更線の向こうなら、1 周先） */
export function wanted(list: Piece[], z: number, x: number, y: number, S: number): { p: Piece; x: number }[] {
	const n = 2 ** z;
	return list.flatMap((p) => {
		if (p.from > S * n || p.box[1] * n >= y + 1 || p.box[3] * n <= y) return [];
		const u = [x, x + n, x - n].find((u) => p.box[0] * n < u + 1 && p.box[2] * n > u);
		return u === undefined ? [] : [{ p, x: u }];
	});
}
export class Quilt {
	private images = new Lru<ImageBitmap | null>(64);
	private list: Piece[];
	constructor(list: Piece[]) {
		this.list = list;
	}
	async tile(z: number, x: number, y: number, S: number): Promise<ImageBitmap | null> {
		const need = await Promise.all(
			wanted(this.list, z, x, y, S).map(async (w) => ({
				...w,
				// 読めない絵は、無い物とする（下の粗い絵が見える）
				im: await this.images.get(String(this.list.indexOf(w.p)), () => open(w.p.image).catch(() => null)),
			})),
		);
		if (!need.some((w) => w.im)) return null;
		const c = new OffscreenCanvas(S, S),
			g = c.getContext("2d")!;
		g.imageSmoothingQuality = "high";
		for (const { p, x, im } of need) if (im) stamp(g, im, p.corners, p.alpha, z, x, y, S);
		return c.transferToImageBitmap();
	}
}
