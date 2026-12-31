// 位置を付けた IIIF の絵（古地図など。Allmaps と同じ注記）を、メルカトルのタイルに引き直す（worker の中）。写像と段の選び方は V2 と同じ geopbf/georef。
import { georefMapping, iiifImage } from "geopbf/georef";
import { again, Lru } from "./data.ts";

export type Georeference = Parameters<typeof georefMapping>[0];
export type IiifInfo = Parameters<typeof iiifImage>[0];
/** 注記の 1 枚と、その絵の info.json（at＝読んだ所） */
export interface Chart {
	map: Georeference;
	info: IiifInfo;
	at: string;
}
const S = 256,
	G = 16,
	K = G + 1;
const inside = (x: number, y: number, p: number[][]): boolean => {
	let c = false;
	for (let i = 0, j = p.length - 1; i < p.length; j = i++)
		if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
	return c;
};
/** 開いた絵：読み口・写像・範囲と、絵の画素が揃うズーム */
export interface OpenChart {
	img: ReturnType<typeof iiifImage>;
	m: ReturnType<typeof georefMapping>;
	box: number[];
	native: number;
}
/** 絵の読み口と写像 */
export function openChart({ map, info, at }: Chart): OpenChart {
	const img = iiifImage(info, { base: at }),
		m = georefMapping({ ...map, image: { ...map.image, width: map.image.width || img.width, height: map.image.height || img.height } });
	if (!m.worldBox) throw new Error("no georeference");
	return {
		img,
		m,
		box: m.worldBox,
		native: Math.log2(Math.max(img.width, img.height) / Math.max(m.worldBox[2] - m.worldBox[0], m.worldBox[3] - m.worldBox[1]) / S),
	};
}
export class Charts {
	private list: OpenChart[];
	private tiles = new Lru<ImageData>(128);
	constructor(charts: Chart[]) {
		this.list = charts.map(openChart);
	}
	private get(url: string): Promise<ImageData> {
		return this.tiles.get(url, async () => {
			const r = await again(() => fetch(url, { credentials: "omit" }));
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			const im = await createImageBitmap(await r.blob()),
				g = new OffscreenCanvas(im.width, im.height).getContext("2d", { willReadFrequently: true })!;
			g.drawImage(im, 0, 0);
			return g.getImageData(0, 0, im.width, im.height);
		});
	}
	async tile(z: number, x: number, y: number): Promise<ImageBitmap | null> {
		const out = new ImageData(S, S);
		let any = false;
		for (const c of this.list) if (await this.draw(c, z, x, y, out.data)) any = true;
		return any ? createImageBitmap(out) : null;
	}
	private async draw(
		{ img, m, box }: ReturnType<typeof openChart>,
		z: number,
		tx: number,
		ty: number,
		o: Uint8ClampedArray,
	): Promise<boolean> {
		const n = 2 ** z,
			{ width: W, height: H } = img;
		if ((tx + 1) / n < box[0] || tx / n > box[2] || (ty + 1) / n < box[1] || ty / n > box[3]) return false;
		const X = new Float64Array(K * K),
			Y = new Float64Array(K * K);
		let x0 = Infinity,
			y0 = Infinity,
			x1 = -Infinity,
			y1 = -Infinity; // 正しい位置は 16 画素ごとに出し、間は 1 次で埋める
		for (let j = 0, k = 0; j < K; j++)
			for (let i = 0; i < K; i++, k++) {
				const [a, b] = m.toResource([(tx + i / G) / n, (ty + j / G) / n]);
				X[k] = a;
				Y[k] = b;
				x0 = Math.min(x0, a);
				x1 = Math.max(x1, a);
				y0 = Math.min(y0, b);
				y1 = Math.max(y1, b);
			}
		if (x1 < 0 || y1 < 0 || x0 > W || y0 > H) return false;
		const c = (G / 2) * K + G / 2,
			L = img.levelFor(Math.max(Math.hypot(X[c + 1] - X[c], Y[c + 1] - Y[c]), Math.hypot(X[c + K] - X[c], Y[c + K] - Y[c])) / G),
			s = L.scale,
			w = Math.ceil(W / s),
			h = Math.ceil(H / s),
			tw = L.tiled ? L.tw : w,
			th = L.tiled ? L.th : h;
		const got = new Map<number, ImageData>();
		await Promise.all(
			img.tilesIn(L, [x0 - 2 * s, y0 - 2 * s, x1 + 2 * s, y1 + 2 * s]).map(async ([a, b]) => {
				got.set(b * L.cols + a, await this.get(img.tile(L, a, b).url));
			}),
		);
		const add = (i: number, j: number, k: number, to: Float64Array): boolean => {
				i = Math.max(0, Math.min(w - 1, i));
				j = Math.max(0, Math.min(h - 1, j));
				const a = Math.floor(i / tw),
					b = Math.floor(j / th),
					p = got.get(b * L.cols + a);
				if (!p) return false;
				const u = L.tiled ? i - a * tw : Math.round((i * p.width) / w),
					v = L.tiled ? j - b * th : Math.round((j * p.height) / h),
					q = (Math.min(p.height - 1, v) * p.width + Math.min(p.width - 1, u)) * 4;
				for (let d = 0; d < 4; d++) to[d] += p.data[q + d] * k;
				return true;
			},
			sum = new Float64Array(4);
		let any = false;
		for (let j = 0; j < S; j++)
			for (let i = 0; i < S; i++) {
				const gi = ((i + 0.5) * G) / S,
					gj = ((j + 0.5) * G) / S,
					a = Math.floor(gi),
					b = Math.floor(gj),
					u = gi - a,
					v = gj - b,
					k = b * K + a,
					mix = (A: Float64Array) => (A[k] * (1 - u) + A[k + 1] * u) * (1 - v) + (A[k + K] * (1 - u) + A[k + K + 1] * u) * v,
					x = mix(X),
					y = mix(Y);
				if (!(x >= 0 && y >= 0 && x <= W && y <= H) || (m.mask && !inside(x, y, m.mask))) continue;
				const fx = x / s - 0.5,
					fy = y / s - 0.5,
					ix = Math.floor(fx),
					iy = Math.floor(fy),
					p = fx - ix,
					q = fy - iy;
				sum.fill(0);
				if (
					add(ix, iy, (1 - p) * (1 - q), sum) &&
					add(ix + 1, iy, p * (1 - q), sum) &&
					add(ix, iy + 1, (1 - p) * q, sum) &&
					add(ix + 1, iy + 1, p * q, sum) &&
					sum[3] > 0
				) {
					o.set(sum, (j * S + i) * 4);
					any = true;
				}
			}
		return any;
	}
}
