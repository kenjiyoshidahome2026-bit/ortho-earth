// EqualTiles の kind "surfels"（点群から作った円盤の束・SPEC 7 節・encoding "surfel-block-v6"）を読む（worker の中）。円盤は、平たい Gaussian splat として描く。
// 読み方は v2（sdk/splat/src/surfel-block.ts・surfel-worker.ts）と同じ。
import { lonLatToXYF, nestOf } from "equaltiles";
import { openBundle } from "equaltiles/reader";
import type { Bundle } from "equaltiles/reader";
import { dot, ecef, frameAt, len, sub } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { build } from "./splats.ts";
import type { Raw } from "./splat-files.ts";
import type { Tile3D } from "./tile3d.ts";
import type { Knot, Source } from "./tree.ts";

const FRAME = 0xd0,
	CLASSES = 0xd1,
	HEAD = 40,
	REC = 12;

/** 解いた円盤。u・v＝タイルの中の 0〜1、z＝標高（m）、s＝標準偏差（m）を 3 つずつ、rot（17 bit）と rgb（18 bit）は詰めたまま */
export interface Discs {
	n: number;
	alpha: number;
	u: Float64Array;
	v: Float64Array;
	z: Float64Array;
	s: Float32Array;
	rot: Uint32Array;
	rgb: Uint32Array;
}
/** タイル＝[長さ（varint）][札][中身] の並び。知らない札は、使う側が飛ばす */
export function framesOf(tile: Uint8Array): Map<number, Uint8Array> {
	const out = new Map<number, Uint8Array>();
	for (let p = 0; p < tile.length;) {
		let size = 0,
			mul = 1,
			b = 128;
		for (let k = 0; b & 128; k++) {
			if (p >= tile.length || k > 4) throw new Error("surfels: bad frame size");
			b = tile[p++];
			size += (b & 127) * mul;
			mul *= 128;
		}
		if (size < 1 || p + size > tile.length) throw new Error("surfels: a frame runs past the tile");
		if (!out.has(tile[p])) out.set(tile[p], tile.subarray(p + 1, p + size));
		p += size;
	}
	return out;
}
/** 円盤 1 つ＝12 byte（下の位から）：x13 y13 z14 sx7 sy7 sz7 回転17 r6 g6 b6 */
export function discsOf(b: Uint8Array): Discs {
	const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
	if (b.length < HEAD || v.getUint32(0, true) !== 0x46525344) throw new Error("surfels: not a surfel block");
	if (v.getUint16(4, true) !== 6 || v.getUint16(6, true) !== REC) throw new Error("surfels: unsupported version");
	const n = v.getUint32(8, true),
		levels = v.getUint32(12, true),
		z0 = v.getFloat64(16, true),
		dz = v.getFloat64(24, true),
		s0 = v.getFloat32(32, true),
		start = HEAD + 4 * levels;
	if (levels < 1 || levels > 64 || b.length !== start + REC * n) throw new Error("surfels: the length does not match the header");
	if (![z0, dz, s0].every(Number.isFinite) || dz <= 0) throw new Error("surfels: bad heights or sizes");
	const size = Float32Array.from({ length: 128 }, (_, c) => 2 ** (s0 + c / 6)),
		o: Discs = {
			n,
			alpha: b[36],
			u: new Float64Array(n),
			v: new Float64Array(n),
			z: new Float64Array(n),
			s: new Float32Array(3 * n),
			rot: new Uint32Array(n),
			rgb: new Uint32Array(n),
		};
	for (let i = 0, p = start; i < n; i++, p += REC) {
		const a = v.getUint32(p, true),
			c = v.getUint32(p + 4, true),
			d = v.getUint32(p + 8, true);
		o.u[i] = (a & 8191) / 8192;
		o.v[i] = ((a >>> 13) & 8191) / 8192;
		o.z[i] = z0 + ((a >>> 26) | ((c & 255) << 6)) * dz;
		for (let k = 0; k < 3; k++) o.s[3 * i + k] = size[(c >>> (8 + 7 * k)) & 127];
		o.rot[i] = (c >>> 29) | ((d & 16383) << 3);
		o.rgb[i] = d >>> 14;
	}
	return o;
}
/** 詰めた回転 → 四元数 (x, y, z, w)。束の軸は東・南・上なので、東・北・上へ直す（y を裏返す＝x と z の符号が替わる） */
export function turnOf(rot: number): [number, number, number, number] {
	const most = rot & 3,
		q = [0, 0, 0, 0];
	let rest = 1;
	for (let k = 0, sh = 2; k < 4; k++) {
		if (k === most) continue;
		q[k] = ((((rot >>> sh) & 31) - 15) / 15) * Math.SQRT1_2;
		rest -= q[k] ** 2;
		sh += 5;
	}
	q[most] = Math.sqrt(Math.max(0, rest));
	const l = Math.hypot(...q) || 1;
	return [-q[1] / l, q[2] / l, -q[3] / l, q[0] / l];
}
/** 分類（0xD1）：円盤ごとに 1 byte */
async function classesOf(b: Uint8Array, n: number): Promise<Uint8Array> {
	const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
	if (b.length < 12 || v.getUint32(0, true) !== 0x534c4344 || b[4] !== 1 || b[5] > 1) throw new Error("surfels: bad classes");
	const body = b.slice(12),
		out = b[5]
			? new Uint8Array(await new Response(new Blob([body]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())
			: body;
	if (out.length !== n) throw new Error("surfels: the number of classes differs");
	return out;
}

/** 円盤は「標準偏差の 2 倍までの詰まった楕円」。描く時は縁へ薄れるので、隙間が透けないように広げる */
const SPREAD = 1.5,
	/** 樹木＝空からの点のうち、返りが複数の物。ほかの植生の符号（3〜5）は、車から測った橋の路面にも付いているので消さない */ TREE = 64,
	/** 画面でタイルの対角がこれより大きければ、1 段細かく（CSS px） */ FINE = 512,
	/** 地図の地面が、これだけ手前に在っても隠れない（m）。円盤も同じ地面を持っていて、標高の元が違うので */ AHEAD = 12;
interface Cell {
	order: number;
	face: number;
	ix: number;
	iy: number;
	/** 高さの真ん中と、幅の半分（読むまでは親の値） */ z: number;
	tall: number;
	/** 読んだら、タイルが無かった */ bare?: boolean;
	read?: boolean;
	got?: Promise<Discs | null>;
	classes?: Uint8Array;
}

export class Surfels implements Source {
	readonly name: string;
	readonly credit: string | undefined;
	readonly ellipsoidal = false;
	private bundle: Bundle;
	private trees: boolean;
	private cells: Cell[] = [];
	private held: Cell[] = [];
	private box: [number, number, number, number];
	private constructor(name: string, bundle: Bundle, trees: boolean) {
		this.name = name;
		this.bundle = bundle;
		this.trees = trees;
		this.credit = bundle.attribution || undefined;
		const [w, s, e, n] = (this.box = bundle.catalog.bounds),
			order = bundle.minOrder,
			K = 2 ** order,
			seen = new Set<string>(),
			step = 0.4 * (58.6 / K), // 升の辺の半分より細かく拾う（基の升の辺は約 58.6°）
			nx = Math.ceil((e - w) / step) + 1,
			ny = Math.ceil((n - s) / step) + 1;
		for (let i = 0; i <= nx; i++)
			for (let j = 0; j <= ny; j++) {
				const p = lonLatToXYF(w + ((e - w) * i) / nx, s + ((n - s) * j) / ny),
					ix = Math.min(K - 1, Math.floor(p.x * K)),
					iy = Math.min(K - 1, Math.floor(p.y * K)),
					key = `${p.face}/${ix}/${iy}`;
				if (seen.has(key)) continue;
				seen.add(key);
				this.cells.push({ order, face: p.face, ix, iy, z: 0, tall: 0 });
			}
	}
	/** 束のフォルダーか index.json の URL */
	static async open(url: string, trees: boolean): Promise<Surfels> {
		const base = url.replace(/index\.json([?#].*)?$/, ""),
			bundle = await openBundle(base);
		if (bundle.kind !== "surfels") throw new Error(`the bundle is ${JSON.stringify(bundle.kind)}, not "surfels"`);
		if (bundle.catalog.encoding !== "surfel-block-v6") throw new Error(`the encoding ${bundle.catalog.encoding} is not supported`);
		return new Surfels(decodeURIComponent(new URL(base).pathname.split("/").filter(Boolean).at(-1) ?? "surfels"), bundle, trees);
	}
	/** 0＝全部の親（中身なし）、i＝cells の i - 1 番目 */
	async knot(i: number): Promise<Knot> {
		if (!i) {
			const [w, s, e, n] = this.box,
				at: V3 = [(w + e) / 2, (s + n) / 2, 0];
			return { index: 0, at, r: len(sub(ecef(w, s, 0), ecef(...at))) + 1000, px: 0, more: true, mesh: false };
		}
		const c = this.cells[i - 1],
			K = 2 ** c.order,
			at = (x: number, y: number): V3 => ecef(...this.bundle.faceToLonLat(c.face, (c.ix + x) / K, (c.iy + y) / K), c.z),
			half = Math.max(len(sub(at(0, 0), at(1, 1))), len(sub(at(1, 0), at(0, 1)))) / 2,
			r = Math.hypot(half, c.tall);
		return {
			index: i,
			at: [...this.bundle.faceToLonLat(c.face, (c.ix + 0.5) / K, (c.iy + 0.5) / K), c.z],
			r,
			px: (FINE * r) / half,
			more: c.order < this.bundle.maxOrder,
			mesh: true,
		};
	}
	async kids(i: number): Promise<number[]> {
		if (!i) return this.cells.map((_, k) => k + 1);
		const c = this.cells[i - 1];
		if (!c.read) await this.read(c);
		if (c.bare) return [];
		return [0, 1, 2, 3].map((k) =>
			this.cells.push({
				order: c.order + 1,
				face: c.face,
				ix: 2 * c.ix + (k & 1),
				iy: 2 * c.iy + (k >> 1),
				z: c.z,
				tall: c.tall,
			}),
		);
	}
	/** 円盤を読む。枝と中身の両方から頼まれるので、しばらく持っておく */
	private read(c: Cell): Promise<Discs | null> {
		if (c.got) return c.got;
		c.got = (async () => {
			const { order: o } = c,
				tile = await this.bundle.tile(o, nestOf(o, c.face, c.ix, c.iy)),
				frames = tile && framesOf(tile),
				body = frames?.get(FRAME),
				d = body ? discsOf(body) : null;
			if (d?.n) {
				let lo = Infinity,
					hi = -Infinity;
				for (const z of d.z) {
					if (z < lo) lo = z;
					if (z > hi) hi = z;
				}
				c.z = (lo + hi) / 2;
				c.tall = (hi - lo) / 2;
				const k = frames!.get(CLASSES);
				if (k && !this.trees) c.classes = await classesOf(k, d.n);
			}
			c.bare = !d?.n;
			c.read = true;
			return d?.n ? d : null;
		})();
		c.got.catch(() => (c.got = undefined));
		this.held.push(c);
		if (this.held.length > 12) this.held.shift()!.got = undefined;
		return c.got;
	}
	async mesh(i: number): Promise<Tile3D> {
		const none: Tile3D = { solids: [], dots: [], splats: [], grids: [], credits: [] },
			c = this.cells[i - 1],
			d = await this.read(c),
			keep = d && Uint32Array.from({ length: d.n }, (_, k) => k).filter((k) => c.classes?.[k] !== TREE);
		c.got = c.classes = undefined;
		this.held = this.held.filter((h) => h !== c);
		if (!d || !keep?.length) return none;
		const n = keep.length,
			K = 2 ** c.order,
			mid = this.bundle.faceToLonLat(c.face, (c.ix + 0.5) / K, (c.iy + 0.5) / K),
			o = ecef(...mid, c.z),
			{ e, n: north, u } = frameAt(...mid),
			raw: Raw = {
				n,
				axes: "y",
				positions: new Float32Array(3 * n),
				scales: new Float32Array(3 * n),
				rotations: new Float32Array(4 * n),
				colors: new Uint8Array(4 * n),
			};
		keep.forEach((k, j) => {
			const p = sub(ecef(...this.bundle.faceToLonLat(c.face, (c.ix + d.u[k]) / K, (c.iy + d.v[k]) / K), d.z[k]), o);
			raw.positions.set([dot(p, e), dot(p, north), dot(p, u)], 3 * j);
			for (let m = 0; m < 3; m++) {
				raw.scales[3 * j + m] = d.s[3 * k + m] * SPREAD;
				raw.colors[4 * j + m] = Math.round((((d.rgb[k] >>> (6 * m)) & 63) * 255) / 63);
			}
			raw.colors[4 * j + 3] = d.alpha;
			raw.rotations.set(turnOf(d.rot[k]), 4 * j);
		});
		return { ...none, splats: [{ ...build(raw, [...e, 0, ...north, 0, ...u, 0, ...o, 1]), ahead: AHEAD }] };
	}
}
