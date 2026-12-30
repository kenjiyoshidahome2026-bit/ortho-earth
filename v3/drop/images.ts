// 位置の付いた絵を、メルカトルのタイルにして敷く口：GeoTIFF・置いた写真・KML の重ね絵（@image）。どれも 1 度だけ小さいタイルの束に焼く＝描く worker は要る 1 枚だけを読む。
// 大きい GeoTIFF は、引いた時の分だけを焼き、寄った時は元のファイルから要る所だけを読む（src/mercator.ts の cog）。
import { openCog } from "geopbf/cog";
import { apply3, drawImageQuad, placeCorners, quadMapping } from "geopbf/edit/imagequad";
import type { Corners, QuadImage } from "geopbf/edit/imagequad";
import { mercX, mercY, renewing } from "../src/mercator.ts";
import type { Mercator } from "../src/mercator.ts";
import { boundsOf, gather, plain } from "./tiles.ts";

/** 焼く絵の長い辺の上限（画素・v2 の画像の上限と同じ） */
const LONG = 4096;
type Ctx = OffscreenCanvasRenderingContext2D;
/** box＝メルカトルの範囲（0〜1。日付変更線をまたげば 1 を超える）・paint＝タイル z/x/y を 1 辺 S 画素で描く。何も無ければ false */
export interface Plate {
	box: [number, number, number, number];
	paint: (g: Ctx, z: number, x: number, y: number, S: number) => boolean | Promise<boolean>;
}

/** 範囲に掛かるタイルの番地（右と下の端ちょうどは含めない） */
export function tilesOf([x0, y0, x1, y1]: Plate["box"], z: number): [number, number][] {
	const n = 2 ** z,
		out: [number, number][] = [],
		end = (v: number) => Math.ceil(v * n - 1e-9) - 1;
	for (let y = Math.max(0, Math.floor(y0 * n + 1e-9)); y <= Math.min(n - 1, end(y1)); y++)
		for (let x = Math.floor(x0 * n + 1e-9); x <= end(x1); x++) out.push([x, y]);
	return out;
}
/** 元の細かさ（世界の 1 辺の画素数）から、焼く段とタイルの 1 辺。長い辺が long 画素を超えるなら粗くする */
export function levelOf(world: number, boxes: Plate["box"][], long = LONG): { z: number; S: number } {
	const span = Math.max(...boxes.map((b) => Math.max(b[2] - b[0], b[3] - b[1])));
	let w = Math.min(world, long / span, 256 * 2 ** 24);
	for (;;) {
		const z = Math.max(0, Math.floor(Math.log2(w / 256))),
			S = Math.max(64, Math.min(512, Math.round(w / 2 ** z)));
		if (!z || new Set(boxes.flatMap((b) => tilesOf(b, z).map(String))).size <= 400) return { z, S };
		w /= 1.5;
	}
}
/** 段 z を焼き、粗い段はその 4 枚ずつを縮めて作る（引いた時に絵がちらつかない） */
async function bake(plates: Plate[], z: number, S: number): Promise<Pick<Mercator, "type" | "minZoom" | "maxZoom" | "size" | "packed">> {
	const make = (): Ctx => {
			const g = new OffscreenCanvas(S, S).getContext("2d")!;
			g.imageSmoothingQuality = "high";
			return g;
		},
		all: { z: number; x: number; y: number; g: Ctx }[] = [],
		span = Math.max(...plates.map((p) => Math.max(p.box[2] - p.box[0], p.box[3] - p.box[1])));
	let level = new Map<string, { x: number; y: number; g: Ctx }>();
	const n = 2 ** z;
	for (const p of plates)
		for (const [x, y] of tilesOf(p.box, z)) {
			const u = ((x % n) + n) % n,
				key = u + "/" + y,
				had = level.get(key),
				g = had?.g ?? make();
			if ((await p.paint(g, z, x, y, S)) && !had) level.set(key, { x: u, y, g });
		}
	let k = z;
	for (; level.size; k--) {
		for (const t of level.values()) all.push({ z: k, ...t });
		if (!k || span * 2 ** k * S < 16) break;
		const up: typeof level = new Map();
		for (const { x, y, g } of level.values()) {
			const key = (x >> 1) + "/" + (y >> 1);
			let t = up.get(key);
			if (!t) up.set(key, (t = { x: x >> 1, y: y >> 1, g: make() }));
			t.g.drawImage(g.canvas, ((x & 1) * S) / 2, ((y & 1) * S) / 2, S / 2, S / 2);
		}
		level = up;
	}
	const done = await Promise.all(
			all.map(
				async (t) => new Uint8Array(await (await t.g.canvas.convertToBlob({ type: "image/webp", quality: 0.92 })).arrayBuffer()),
			),
		),
		{ packed } = gather(
			all.map(({ z, x, y }, i) => ({ z, x, y, id: i })),
			(t) => done[t.id as number],
		);
	return { type: "image", minZoom: k, maxZoom: z, size: S, packed };
}

export interface Placed {
	image: Blob;
	corners: Corners;
	alpha?: number;
}
/** 四隅で置いた絵。何枚でも 1 つの束に焼く */
export async function fromPictures(list: Placed[], name: string, credit?: string): Promise<Mercator> {
	const plates: Plate[] = [],
		open: ImageBitmap[] = [];
	let world = 0;
	for (const { image, corners, alpha = 1 } of list) {
		const im = await createImageBitmap(image),
			m = quadMapping(corners),
			{ width: w, height: h } = im,
			d = (a: number, b: number) => Math.hypot(m.merc[a][0] - m.merc[b][0], m.merc[a][1] - m.merc[b][1]);
		open.push(im);
		world = Math.max(world, w / Math.max(d(0, 1), d(3, 2), 1e-9), h / Math.max(d(0, 3), d(1, 2), 1e-9));
		plates.push({
			box: m.mercBox,
			paint(g, z, x, y, S) {
				const k = S * 2 ** z,
					at = (u: number, v: number): [number, number] => {
						const p = apply3(m.H, u, v);
						return [p[0] * k - x * S, p[1] * k - y * S];
					};
				if (Math.abs(m.H[6]) + Math.abs(m.H[7]) < 1e-6) {
					const [a, b] = at(0, 0),
						[c, d] = at(1, 0),
						[e, f] = at(0, 1);
					g.save();
					g.globalAlpha = alpha;
					g.setTransform((c - a) / w, (d - b) / w, (e - a) / h, (f - b) / h, a, b);
					g.drawImage(im, 0, 0);
					g.restore();
				} // 平行四辺形＝1 度で貼れる
				else drawImageQuad(g, im as QuadImage, corners, (lon, lat) => [mercX(lon) * k - x * S, mercY(lat) * k - y * S], { alpha });
				return true;
			},
		});
	}
	const boxes = plates.map((p) => p.box),
		{ z, S } = levelOf(world, boxes),
		out = await bake(plates, z, S);
	open.forEach((i) => i.close());
	const deg = list.map((l) => quadMapping(l.corners).bbox);
	return {
		name,
		...out,
		credit,
		bounds: boundsOf([
			Math.min(...deg.map((b) => b[0])),
			Math.min(...deg.map((b) => b[1])),
			Math.max(...deg.map((b) => b[2])),
			Math.max(...deg.map((b) => b[3])),
		]),
	};
}
/** 位置を持たない写真：落とした所を真ん中に、横 width メートル・北を上にして置く（v2 と同じ） */
export async function fromPhoto(
	file: Blob,
	name: string,
	at: [number, number],
	width: number,
): Promise<{ tiles: Mercator; corners: Corners }> {
	const im = await createImageBitmap(file),
		aspect = im.height / im.width;
	im.close();
	const corners = placeCorners(at, Math.min(2e6, Math.max(5, width)), aspect);
	return { corners, tiles: await fromPictures([{ image: file, corners }], name) };
}

/** 絵の見せ方と、切れる URL の作り直し方（src/mercator.ts の cog と同じ）・出典 */
export type CogLook = Pick<NonNullable<Mercator["cog"]>, "look" | "renew"> & { credit?: string };
/** GeoTIFF（COG も普通の物も）。from＝手元のファイルか URL */
export async function fromTiff(from: Blob | string, name: string, { look, renew, credit }: CogLook = {}): Promise<Mercator> {
	const cog = await openCog(from, { worker: false, ...look, ...(renew && { fetch: renewing(renew) }) }),
		[w, s, e, n] = cog.bboxLL,
		box: Plate["box"] = [mercX(w), Math.max(0, mercY(n)), mercX(e), Math.min(1, mercY(s))],
		stretch = await cog.ensureStretch();
	const across = box[2] - box[0],
		down = box[3] - box[1];
	if (!(across > 0 && down > 0)) throw new Error("no shapes");
	const last = Math.min(24, Math.max(0, Math.ceil(Math.log2(Math.max(cog.width / across, cog.height / down) / 256) - 0.1))),
		fits = (long: number) => Math.max(0, Math.floor(Math.log2(long / Math.max(across, down) / 256) + 1e-9)),
		z = last <= fits(LONG) ? last : Math.min(last, fits(LONG / 2));
	const out = await bake(
		[
			{
				box,
				async paint(g, z, x, y) {
					const im = (await cog.renderXYZ(z, x, y, { size: 256, format: "bitmap" })) as ImageBitmap | null;
					if (!im) return false;
					g.drawImage(im, 0, 0);
					im.close();
					return true;
				},
			},
		],
		z,
		256,
	);
	cog.close();
	return {
		name,
		...out,
		credit: credit ?? plain(typeof from === "string" ? new URL(from).host : undefined),
		maxZoom: last,
		bounds: boundsOf([w, s, e, n]),
		...(z < last && { cog: { from, above: z, stretch, look, renew } }),
	};
}
