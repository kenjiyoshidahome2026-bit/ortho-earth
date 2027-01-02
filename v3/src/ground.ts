// 地面の 1 枚（worker の中）：標高に沿った格子と、そこへ貼る地図の絵を作る。
// 絵はタイルの番地ごとに描き直す＝束の一番細かい段より寄っても、線は鋭いまま。
import type { Overlays } from "./overlay.ts";
import type { Data, Feature, Found, Heights, Layer } from "./data.ts";
import { clamp, ecef, frameAt, dot, smoothstep, sub, tilePoint, tileSide } from "./math.ts";
import type { V3 } from "./math.ts";
import { buildLines, kindOf } from "./lines.ts";
import { cover, portals } from "./tunnel.ts";
import type { Lines } from "./lines.ts";
import type { Words } from "./sheet.ts";
import { metersPerPixel } from "./camera.ts";
import { BARE, GREEN, GREENS, LAKES_TO, LAND, LITE, RIVER, RIVERS, ROADS, SATELLITE, TUNNEL, WATER, at } from "./style.ts";

/** 絵の 1 辺（画素）と、格子の分割 */
export const TEX = 512,
	GRID = 64;
/** 1 頂点＝位置（f32×3・タイルの中心から）＋絵の位置（unorm16×2）＋標高（f32・海は深さ＝色を塗るのは shaders.ts） */
export const GROUND_STRIDE = 20;

export interface Ground {
	vertices: ArrayBuffer;
	/** 道を描き込まない時は 1 枚。描き込む時は、道の有る絵・その半分の絵・道の無い小さな絵（LITE.pave.bare の段） */ picture: ImageBitmap[];
	/** 衛星の絵（引いた段だけ・海だけのタイルには無い） */ photo?: ImageBitmap;
	/** 重ねるデータの絵（透明の上・何も無いタイルには無い） */ over?: ImageBitmap;
	/** 読めなかった衛星の絵か、重ねるデータが在る＝後で作り直す */ lost?: boolean;
	slope: Slope;
	/** 格子の高さ（m・(GRID+1)²・行＝v） */ heights: Float32Array;
	min: number;
	max: number;
	lines: Lines | null;
	/** 外の style の字（使っている時だけ） */ words?: Words;
}

/** 地球の他の星：標高はそのまま（海が無い）・絵は色の束から */
async function bareGround(data: Data, order: number, npix: number): Promise<Ground> {
	const [pic, dem] = await Promise.all([data.picture(order, npix), data.heights(order, npix)]),
		heights = surface(dem, () => true);
	const cv = new OffscreenCanvas(TEX, TEX),
		g = cv.getContext("2d", { alpha: false })!;
	g.fillStyle = BARE;
	g.fillRect(0, 0, TEX, TEX);
	if (pic) {
		const w = windowOf(order, npix, pic.order, TEX);
		g.imageSmoothingQuality = "high";
		g.drawImage(pic.data, w.x, w.y, w.s, w.s);
	}
	let min = Infinity,
		max = -Infinity;
	for (const h of heights) {
		if (h < min) min = h;
		if (h > max) max = h;
	}
	return {
		vertices: mesh(order, npix, heights, dem),
		lines: null,
		picture: [cv.transferToImageBitmap()],
		slope: slopeOf(dem, order, npix),
		heights,
		min,
		max,
	};
}
export async function buildGround(
	data: Data,
	order: number,
	npix: number,
	dpr: number,
	satellite = true,
	overlays: Overlays | null = null,
	/** 道を、線ではなく地面の絵に描き込む（低スペックモード） */ pave = false,
): Promise<Ground> {
	if (data.bare) return bareGround(data, order, npix);
	const high = data.heights(order, npix);
	let slope: Slope | undefined;
	const slopes = (dem: Heights): Slope => (slope ??= slopeOf(dem, order, npix)),
		land: Land = () => high.then((dem) => ({ at: (u, v) => dem.at(u, v), slope: slopes(dem) }));
	const [layers, dem, photo, over] = await Promise.all([
		data.layers(order, npix),
		high,
		satellite && hasPhoto(order, dpr) ? data.photo(order, npix, TEX) : null,
		overlays?.picture(order, npix, dpr, land),
	]);
	const heights = surface(dem, landMask(layers, order, npix));
	let min = Infinity,
		max = -Infinity;
	for (const h of heights) {
		if (h < min) min = h;
		if (h > max) max = h;
	}
	const vertices = mesh(order, npix, heights, dem),
		roads = [layers.get("roads"), layers.get("lines"), layers.get("aerialways")],
		paved = pave && !over?.image && tileZoom(order, dpr) >= LITE.pave.from; // 重ねるデータの絵は地面の絵の上＝道を隠さないよう、線のまま
	// 線のまま残す物
	const line = paved ? keepsLine((w, f) => depths(f, w, order, npix, (u, v) => dem.at(u, v))) : undefined;
	return {
		words: over?.words?.((u, v) => dem.at(u, v)),
		vertices,
		lines: buildLines(roads, order, npix, dpr, vertices, line),
		picture: paint(layers, order, npix, dpr, data.plain, paved ? roads : [], line, pave),
		photo: photo?.image?.transferToImageBitmap(),
		over: over?.image ?? undefined,
		lost: photo?.lost || over?.lost,
		slope: slopes(dem),
		heights,
		min,
		max,
	};
}

/** 海の上は 0 m（深さは色だけで見せる）。陸は海面より低くてもそのまま（死海・干拓地） */
function surface(dem: Heights, land: (i: number) => boolean): Float32Array {
	const n = GRID + 1,
		out = new Float32Array(n * n);
	for (let r = 0, i = 0; r < n; r++)
		for (let c = 0; c < n; c++, i++) {
			const h = dem.at(c / GRID, r / GRID);
			out[i] = h < 0 && !land(i) ? 0 : h;
		}
	return out;
}
function landMask(layers: Map<string, Found<Layer>>, order: number, npix: number): (i: number) => boolean {
	const earth = layers.get("earth"),
		n = GRID + 1;
	if (!earth) return () => false;
	const g = new OffscreenCanvas(n, n).getContext("2d", { willReadFrequently: true })!,
		w = windowOf(order, npix, earth.order, GRID, 0.5);
	for (const f of earth.data.features)
		if (f.type === 2) {
			trace(g, f, w);
			g.fill("evenodd");
		}
	const px = g.getImageData(0, 0, n, n).data;
	return (i) => px[i * 4 + 3] > 127;
}

/** 格子の頂点。縁には、隣の段との隙間を塞ぐ裾を下ろす（添字は gridIndices） */
function mesh(order: number, npix: number, heights: Float32Array, dem: Heights): ArrayBuffer {
	const n = GRID + 1,
		total = n * n + 4 * n,
		buf = new ArrayBuffer(total * GROUND_STRIDE),
		f = new Float32Array(buf),
		u16 = new Uint16Array(buf);
	const at = tilePoint(order, npix),
		center = tileCenter(order, npix),
		skirt = (tileSide(order) / GRID) * 1.5 + 5;
	let k = 0;
	const put = (c: number, r: number, drop: number) => {
		const [lon, lat] = at(c / GRID, r / GRID),
			p = sub(ecef(lon, lat, heights[r * n + c] - drop), center);
		f[k * 5] = p[0];
		f[k * 5 + 1] = p[1];
		f[k * 5 + 2] = p[2];
		f[k * 5 + 4] = dem.at(c / GRID, r / GRID);
		u16[k * 10 + 6] = Math.round((c / GRID) * 65535);
		u16[k * 10 + 7] = Math.round((r / GRID) * 65535);
		k++;
	};
	for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) put(c, r, 0);
	for (const [c0, r0, dc, dr] of EDGES) for (let i = 0; i < n; i++) put(c0 + dc * i, r0 + dr * i, skirt);
	return buf;
}
const EDGES = [
	[0, 0, 1, 0],
	[GRID, 0, 0, 1],
	[GRID, GRID, -1, 0],
	[0, GRID, 0, -1],
] as const;
/** 全部のタイルで同じ添字。step＝格子を何個おきに使うか */
export function gridIndices(step = 1): Uint16Array {
	const n = GRID + 1,
		out: number[] = [];
	const S = step,
		N = n * S;
	for (let r = 0; r < GRID; r += S)
		for (let c = 0; c < GRID; c += S) {
			const a = r * n + c;
			out.push(a, a + S, a + N, a + S, a + N + S, a + N);
		}
	EDGES.forEach(([c0, r0, dc, dr], e) => {
		for (let i = 0; i < GRID; i += S) {
			const a = (r0 + dr * i) * n + c0 + dc * i,
				b = (r0 + dr * (i + S)) * n + c0 + dc * (i + S),
				s = n * n + e * n + i;
			out.push(a, s, b, b, s, s + S);
		}
	});
	return new Uint16Array(out);
}
export function tileCenter(order: number, npix: number): V3 {
	const [lon, lat] = tilePoint(order, npix)(0.5, 0.5);
	return ecef(lon, lat);
}

// ───────── 絵 ─────────

type Ctx = OffscreenCanvasRenderingContext2D;
/** 祖先のタイルの座標（0〜1）→ この絵の画素 */
export interface Window {
	s: number;
	x: number;
	y: number;
	/** この絵が占める範囲（祖先の座標・縁に少し余り） */ box: [number, number, number, number];
}
export function windowOf(order: number, npix: number, from: number, size: number, pad = 0): Window {
	const d = order - from,
		n = 2 ** d;
	let ix = 0,
		iy = 0;
	for (let j = 0, q = npix; j < d; j++, q = Math.floor(q / 4)) {
		ix += ((q % 4) & 1) * 2 ** j;
		iy += ((q % 4) >> 1) * 2 ** j;
	}
	const m = 24 / size;
	return { s: size * n, x: pad - ix * size, y: pad - iy * size, box: [(ix - m) / n, (iy - m) / n, (ix + 1 + m) / n, (iy + 1 + m) / n] };
}
const inside = (f: Feature, w: Window): boolean =>
	f.box[0] <= w.box[2] && f.box[2] >= w.box[0] && f.box[1] <= w.box[3] && f.box[3] >= w.box[1];
function trace(g: Ctx, f: Feature, w: Window): void {
	g.beginPath();
	for (const p of f.parts) {
		for (let i = 0; i < p.length; i += 2) {
			const x = p[i] * w.s + w.x,
				y = p[i + 1] * w.s + w.y;
			if (i) g.lineTo(x, y);
			else g.moveTo(x, y);
		}
		if (f.type === 2) g.closePath();
	}
}
/** 絵の座標（u, v）→ 東・北（m）の 2×2。HEALPix の升は場所によって斜めに歪む＝線の太さと光の向きはこれで直す */
export function jacobian(order: number, npix: number, u = 0.5, v = 0.5, d = 0.05): [number, number, number, number] {
	const at = tilePoint(order, npix),
		c = at(u, v),
		o = ecef(...c),
		{ e, n } = frameAt(...c);
	const x = sub(ecef(...at(u + d, v)), o),
		y = sub(ecef(...at(u, v + d)), o);
	return [dot(x, e) / d, dot(x, n) / d, dot(y, e) / d, dot(y, n) / d];
}

/** 絵の 1 画素＝画面の 1 画素になる zoom */
export const tileZoom = (order: number, dpr: number): number => Math.log2(metersPerPixel(0) / ((tileSide(order) / TEX) * dpr));

/** 衛星の絵を見せる zoom に出る段か（傾けた時の手前の分も見込む） */
export const hasPhoto = (order: number, dpr: number): boolean => tileZoom(order - 1, dpr) < SATELLITE.fade[1] + 0.35;

/** 道を絵に描き込むタイルで、線のまま描く物：高速道路と境（数が少ない。絵に描くと、橋や高架の形に隠れる）と、深いトンネル（傾けると山の中で消える） */
export const keepsLine =
	(depth: (w: Window, f: Feature) => number) =>
	(f: Feature, w: Window): boolean =>
		f.props.is_tunnel ? !!f.props.tun && depth(w, f) > LITE.pave.deep : !LITE.pave.kinds.includes(f.props.kind);
/** トンネルの、このタイルの中で一番深い所（m）。w は格子（GRID）の目盛り */
function depths(f: Feature, w: Window, order: number, npix: number, ground: (u: number, v: number) => number): number {
	const q = portals(f.props.tun),
		place = tilePoint(order, npix);
	let most = 0;
	if (q)
		for (const p of f.parts)
			for (let i = 0; i < p.length; i += 2) {
				const u = clamp((p[i] * w.s + w.x) / GRID, 0, 1),
					v = clamp((p[i + 1] * w.s + w.y) / GRID, 0, 1);
				most = Math.max(most, cover(q, ...place(u, v), ground(u, v)) ?? 0);
			}
	return most;
}

function paint(
	layers: Map<string, Found<Layer>>,
	order: number,
	npix: number,
	dpr: number,
	plain = WATER,
	roads: (Found<Layer> | undefined)[],
	skip?: (f: Feature, w: Window) => boolean,
	/** 絵を CPU で描く（低スペックモード）：Canvas は GPU で描かれ、タイルを作るたびに地図のコマを止める（2027-01-02 Mali-G615 で、寄る場面が 43 → 58 fps） */ soft = false,
): ImageBitmap[] {
	const size = TEX,
		cv = new OffscreenCanvas(size, size),
		g = cv.getContext("2d", { alpha: !!roads.length, willReadFrequently: soft })!;
	const side = tileSide(order),
		z = tileZoom(order, dpr);
	const each = (name: string, type: number, fn: (f: Feature, w: Window) => void) => {
		const l = layers.get(name);
		if (!l) return;
		const w = windowOf(order, npix, l.order, size);
		for (const f of l.data.features) if (f.type === type && inside(f, w)) fn(f, w);
	};
	// 海 → 陸 → 緑 → 水（道は lines.ts。標高の色と陰影は描く時に掛ける＝段の違うタイルの間に色の境が出ない）
	g.fillStyle = plain;
	g.fillRect(0, 0, size, size);
	g.save();
	g.beginPath();
	each("earth", 2, (f, w) => {
		for (const p of f.parts) {
			for (let i = 0; i < p.length; i += 2) {
				const x = p[i] * w.s + w.x,
					y = p[i + 1] * w.s + w.y;
				if (i) g.lineTo(x, y);
				else g.moveTo(x, y);
			}
			g.closePath();
		}
	});
	g.fillStyle = LAND;
	g.fill("evenodd");
	g.clip("evenodd");
	each("landuse", 2, (f, w) => {
		trace(g, f, w);
		g.globalAlpha = f.props.kind === "forest" ? 1 : GREENS.small[Math.min(2, Math.max(0, order - GREENS.smallOrder))];
		g.fillStyle = GREEN[f.props.kind] ?? GREEN.grass;
		g.fill("evenodd");
	});
	g.globalAlpha = 1;
	g.restore();

	const [a, b, c, d] = jacobian(order, npix).map((v) => v / side),
		det = a * d - b * c;
	/** 太さを地面の上で同じにして引く：形は絵の座標でなぞり、ペン先だけ升の歪みの逆に変える */
	const stroke = (g: Ctx, color: string, width: number) => {
		g.save();
		g.setTransform(d / det, -b / det, -c / det, a / det, 0, 0);
		g.strokeStyle = color;
		g.lineWidth = width * dpr;
		g.stroke();
		g.restore();
	};
	g.lineCap = g.lineJoin = "round";
	each("water", 1, (f, w) => {
		const r = RIVERS[f.props.kind];
		if (r && z >= r.from - 0.5) {
			trace(g, f, w);
			stroke(g, RIVER, at(r.width, z));
		}
	});
	each("water", 2, (f, w) => {
		trace(g, f, w);
		g.fillStyle = WATER;
		g.fill("evenodd");
	});
	// 湖は引いた絵だけ（寄れば地図の束の水が細かい）。段 0 の絵には無い＝zoom 2 より引けば素の地球（tiles.ts）
	if (z < LAKES_TO)
		each("lakes", 2, (f, w) => {
			if (z < f.props.minzoom - 1.2) return;
			trace(g, f, w);
			g.fillStyle = f.props.kind === "island" ? LAND : WATER;
			g.fill("evenodd");
		});

	if (!roads.length) return [cv.transferToImageBitmap()];

	// 遠くの道は、この絵の色へ溶ける（shaders.ts の GROUND）
	const bare = reduced(cv, LITE.pave.bare, soft),
		half = reduced(cv, 1, soft);
	const over: [Feature, Window][][] = ROADS.map(() => []),
		holes: typeof over = ROADS.map(() => []), // 地面の上の短いトンネル
		under: typeof over = ROADS.map(() => []);
	for (const l of roads) {
		if (!l) continue;
		const w = windowOf(order, npix, l.order, size),
			grid = windowOf(order, npix, l.order, GRID);
		for (const f of l.data.features) {
			if (f.type !== 1 || !inside(f, w) || z < (+f.props.minzoom || 0) - 1.2 || skip?.(f, grid)) continue;
			(f.props.is_tunnel ? (portals(f.props.tun) ? under : holes) : over)[kindOf(f)]?.push([f, w]);
		}
	}
	/** 道（線で描く物の他＝keepsLine）を、別の絵に描いてから to に重ねる。半分の絵でも描き直す＝道がその段の zoom の太さになり、隣の粗いタイルとそろう */
	const pave = (to: OffscreenCanvas, level: number): void => {
		const cv = new OffscreenCanvas(to.width, to.height),
			g = cv.getContext("2d", { willReadFrequently: soft })!,
			k = 1 / 2 ** level;
		g.lineCap = g.lineJoin = "round";
		const draw = (fs: [Feature, Window][], kind: number, edge: boolean, dashed: boolean) => {
			const r = ROADS[kind];
			if (!fs.length || (edge && !r.casing) || (dashed && z - level < TUNNEL.from)) return;
			const q = z - level - (r.from >= 14 ? LITE.pave.late : 0);
			let width = at(r.width, q) * smoothstep(r.from - (r.soft ?? 1), r.from, q) * (1 - smoothstep(r.to ?? 99, (r.to ?? 99) + 1, q));
			if (edge) width = (width + at(r.casing!.add, q)) * smoothstep(r.casing!.from, r.casing!.from + 0.5, q);
			if (width < 0.05) return;
			g.beginPath();
			for (const [f, w] of fs)
				for (const p of f.parts)
					for (let i = 0; i < p.length; i += 2) {
						const x = (p[i] * w.s + w.x) * k,
							y = (p[i + 1] * w.s + w.y) * k;
						if (i) g.lineTo(x, y);
						else g.moveTo(x, y);
					}
			width *= LITE.pave.bold;
			g.save();
			if (dashed) {
				g.lineCap = "butt";
				g.setLineDash([TUNNEL.on * width * dpr, TUNNEL.off * width * dpr]);
				g.globalAlpha = TUNNEL.strength;
			}
			stroke(g, edge ? r.casing!.color : r.color, width);
			g.restore();
		};
		// 地中の点線を一番下に、縁を全部敷いてから、種類の低い順に中を塗る。種類ごとに 1 つの形にまとめる＝交わる所を 2 度塗らない
		under.forEach((fs, k) => draw(fs, k, false, true));
		over.forEach((fs, k) => draw(fs, k, true, false));
		over.forEach((fs, k) => {
			draw(fs, k, false, false);
			draw(holes[k], k, false, true);
		});
		const t = to.getContext("2d")!;
		t.drawImage(cv, 0, 0);
		// 道の印：少しだけ透かす（色は変わらない）。遠くで溶かし、夜は街灯で照らす
		t.globalCompositeOperation = "destination-out";
		t.globalAlpha = 0.25;
		t.drawImage(cv, 0, 0);
	};
	pave(cv, 0);
	pave(half, 1);
	return [cv, half, bare].map((c) => c.transferToImageBitmap());
}
/** 2 の level 乗分の 1 に縮めた写し */
function reduced(from: OffscreenCanvas, level: number, soft: boolean): OffscreenCanvas {
	const n = from.width >> level,
		cv = new OffscreenCanvas(n, n),
		g = cv.getContext("2d", { willReadFrequently: soft })!;
	g.imageSmoothingQuality = "high";
	g.drawImage(from, 0, 0, n, n);
	return cv;
}

/** 標高の傾き（東・北へ 1 m ごとの上がり）の絵：half float の組・縁の外に 1 画素ずつ余分に持つ＝引き伸ばしても隣のタイルとつながる。
 *  陰影は描く時に、画素の zoom で濃さを決めて付ける（shaders.ts）＝段の違うタイルの間で濃さが変わらない */
/** 重ねる絵が使う、このタイルの標高と傾き（使う時にだけ計算する） */
export type Land = () => Promise<{ at(u: number, v: number): number; slope: Slope }>;
export interface Slope {
	/** 1 辺の画素（余分も入れて） */ size: number;
	data: Uint16Array;
}
function slopeOf(dem: Heights, order: number, npix: number): Slope {
	// TEX の半分まで：標高の画素のまま（512）にすると、引いた時に山がざらつき、メモリーも 3 割ほど増える（2026-12-28 実データで比べた）
	const n = clamp(Math.round(dem.pixels * 2), 32, TEX / 2),
		m = n + 2,
		h = new Float32Array(m * m),
		data = new Uint16Array(m * m * 2);
	for (let r = 0, i = 0; r < m; r++) for (let c = 0; c < m; c++, i++) h[i] = dem.at((c - 0.5) / n, (r - 0.5) / n);
	const B = 8,
		step = Math.max(1, Math.ceil(m / B)),
		J: number[][] = [];
	for (let r = 0; r < B; r++)
		for (let c = 0; c < B; c++)
			J.push(jacobian(order, npix, clamp(((c + 0.5) * step) / n, 0.05, 0.9), clamp(((r + 0.5) * step) / n, 0.05, 0.9)));
	const us = Array.from({ length: m }, (_, i) => dem.clampU((i - 0.5) / n)),
		vs = Array.from({ length: m }, (_, i) => dem.clampV((i - 0.5) / n));
	// 差を取る両隣。標高のタイルの縁の外は縁へ丸めてある＝同じ場所どうしになったら、内側へ 1 つずらす（ずらさないと縁に明るい線が出る）
	const pair = (x: number[], i: number): [number, number] => {
		let a = Math.max(0, i - 1),
			b = Math.min(m - 1, i + 1);
		if (x[a] === x[b]) {
			if (a > 0) a--;
			else b++;
		}
		return [a, b];
	};
	const cols = us.map((_, c) => pair(us, c)),
		rows = vs.map((_, r) => pair(vs, r));
	for (let r = 0, i = 0; r < m; r++)
		for (let c = 0; c < m; c++, i++) {
			const [c0, c1] = cols[c],
				[r0, r1] = rows[r],
				hu = (h[r * m + c1] - h[r * m + c0]) / (us[c1] - us[c0] || 1),
				hv = (h[r1 * m + c] - h[r0 * m + c]) / (vs[r1] - vs[r0] || 1);
			const [ue, un, ve, vn] = J[Math.min(B - 1, (r / step) | 0) * B + Math.min(B - 1, (c / step) | 0)],
				det = ue * vn - un * ve;
			data[2 * i] = half((hu * vn - hv * un) / det);
			data[2 * i + 1] = half((hv * ue - hu * ve) / det);
		}
	return { size: m, data };
}
const F32 = new Float32Array(1),
	U32 = new Uint32Array(F32.buffer);
/** float → half float（丸めは切り捨て・小さすぎる数は 0） */
export function half(v: number): number {
	F32[0] = v;
	const b = U32[0],
		e = ((b >>> 23) & 255) - 112,
		s = (b >>> 16) & 0x8000;
	return e <= 0 ? s : e >= 31 ? s | 0x7bff : s | (e << 10) | ((b >>> 13) & 0x3ff);
}
