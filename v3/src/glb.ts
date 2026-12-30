// GLB（glTF 2.0）1 つ → 描ける網（worker の中）。建物の細かい形（models.ts）が使う。
// 読むのは、圧縮の無い三角形と、基本の色・基本の色の絵だけ。知らない拡張が要る物・アニメーションは扱わない（読めなければ、タイルの建物がそのまま見える）。
import { cross, ecef, frameAt, sub, unit } from "./math.ts";
import type { V3 } from "./math.ts";

/** 1 頂点＝位置（f32×3・原点から）＋法線（f32×3）＋絵の座標（f32×2）＋色（unorm8×4） */
export const MODEL_STRIDE = 36;
export interface Model {
	vertices: ArrayBuffer;
	indices: Uint32Array;
	/** 絵ごとの三角形。image＝images の番号（-1＝色だけ） */ parts: {
		first: number;
		count: number;
		image: number;
		/** 透ける（奥の物の上に重ねる） */ thin?: boolean;
	}[];
	images: ImageBitmap[];
	/** 絵を GPU に渡した後も閉じない＝同じ模型を何度も置く側が持つ */
	keep?: boolean;
}
/** 原点の置き場所：経度・緯度・海抜（m）。東＝+X・上＝+Y・南＝+Z */
export interface Spot {
	lon: number;
	lat: number;
	ground: number;
}

/** 読める拡張（材質の細かい見え方は使わないので、無視して読める物も含む） */
const KNOWN = new Set([
	"KHR_mesh_quantization",
	"KHR_materials_unlit",
	"KHR_texture_transform",
	"EXT_texture_webp",
	"EXT_texture_avif",
	"KHR_materials_specular",
	"KHR_materials_ior",
]);
/** 絵の 1 辺の上限（画素） */
export const LARGEST = 2048;
/** これより遠い座標（m）は、地球の中心から測った物とみなす */
const FAR = 1e5;
export type M4 = number[];
export const ONE: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export const mul = (a: M4, b: M4): M4 =>
	Array.from({ length: 16 }, (_, i) => {
		const r = i % 4,
			c = i - r;
		return a[r] * b[c] + a[r + 4] * b[c + 1] + a[r + 8] * b[c + 2] + a[r + 12] * b[c + 3];
	});
export interface Node {
	matrix?: M4;
	translation?: V3;
	rotation?: [number, number, number, number];
	scale?: V3;
	children?: number[];
	mesh?: number;
	skin?: number;
}
export const local = (n: Node): M4 => {
	if (n.matrix) return n.matrix;
	const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1],
		[a, b, c] = n.scale ?? [1, 1, 1],
		t = n.translation ?? [0, 0, 0];
	return [
		(1 - 2 * (y * y + z * z)) * a,
		2 * (x * y + z * w) * a,
		2 * (x * z - y * w) * a,
		0,
		2 * (x * y - z * w) * b,
		(1 - 2 * (x * x + z * z)) * b,
		2 * (y * z + x * w) * b,
		0,
		2 * (x * z + y * w) * c,
		2 * (y * z - x * w) * c,
		(1 - 2 * (x * x + y * y)) * c,
		0,
		...t,
		1,
	];
};
const srgb = (v: number): number => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.min(1, v) ** (1 / 2.4) - 0.055));

const SIZE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const READ: Record<number, [number, (v: DataView, o: number) => number, number]> = {
	// 型 → [バイト, 読み方, 正規化の割り算]
	5120: [1, (v, o) => v.getInt8(o), 127],
	5121: [1, (v, o) => v.getUint8(o), 255],
	5122: [2, (v, o) => v.getInt16(o, true), 32767],
	5123: [2, (v, o) => v.getUint16(o, true), 65535],
	5125: [4, (v, o) => v.getUint32(o, true), 1],
	5126: [4, (v, o) => v.getFloat32(o, true), 1],
};

/** glTF の中身：JSON と、buffers の並び */
export interface Gltf {
	json: any;
	buffers: Uint8Array[];
}
export function openGlb(glb: Uint8Array): Gltf {
	const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
	if (glb.length < 20 || dv.getUint32(0, true) !== 0x46546c67 || dv.getUint32(4, true) !== 2) throw new Error("not a glTF 2.0 binary");
	const jl = dv.getUint32(12, true);
	return { json: JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jl))), buffers: [glb.subarray(20 + jl + 8)] };
}
/** 点の集まり（置く前の座標 +X 東・+Y 北・+Z 上 と、色） */
export interface GltfDots {
	p: Float64Array;
	c: Uint8Array;
	prim: any;
	read: GltfRead;
}
/** Gaussian splat の点の集まり（読み方は drop/splats.ts）。m＝節の行列・read＝accessor の数・bytes＝bufferView の中身 */
export interface GltfSplats {
	prim: any;
	m: ArrayLike<number>;
	read(accessor: number): { n: number; k: number; a: Float64Array };
	bytes(view: number): Uint8Array;
}
/** 節 1 つが持つ頂点の区間（動く模型だけが使う・drop/rig.ts）。joints・weights＝骨の番号と重み（1 頂点に 4 つずつ） */
export interface GltfSpan {
	node: number;
	first: number;
	count: number;
	skin: number;
	joints?: Uint16Array;
	weights?: Float32Array;
	/** 元の primitive と、頂点を分けた時の元の番号（地物の番号を読む時に使う） */ prim: any;
	from?: ArrayLike<number>;
}
export type GltfRead = (accessor: number) => { n: number; k: number; a: Float64Array };
export type Read = Omit<Model, "images"> & {
	images: Blob[];
	/** at が null の時：引いた原点と、残りの箱（東・北・上） */ origin: V3;
	box: [V3, V3];
	spans: GltfSpan[];
	read: GltfRead;
};
export const readGlb = (glb: Uint8Array, at: Spot): Read => readGltf(openGlb(glb), at);
/** 三角形の番号の並び。帯と扇は三角形に開き、線と点は null */
function triangles(mode: number, l: number[]): number[] | null {
	if (mode === 4) return l;
	if (mode !== 5 && mode !== 6) return null;
	const out: number[] = [];
	for (let i = 0; i + 2 < l.length; i++)
		out.push(...(mode === 6 ? [l[0], l[i + 1], l[i + 2]] : i % 2 ? [l[i + 1], l[i], l[i + 2]] : [l[i], l[i + 1], l[i + 2]]));
	return out;
}
/** 絵はまだ開かない（bytes のまま返す）。at が null なら、向きは +X 東・+Y 北・+Z 上（置く向きは描く時に回す）で、大きい座標（地球の中心から測った物）は箱の真ん中を引く */
/** dots を渡すと（3D Tiles の中身）、点も読んで足し、絵を貼った面と照らさない材質は、面ごとの向きを作らず法線を 0 のまま返す */
export function readGltf(
	{ json: J, buffers }: Gltf,
	at: Spot | null,
	dots?: GltfDots[],
	splats?: GltfSplats[],
	/** 格子（ボクセル） */ grids?: GltfSplats[],
): Read {
	const odd = (J.extensionsRequired ?? []).filter(
		(e: string) =>
			!KNOWN.has(e) &&
			!(splats && e.startsWith("KHR_gaussian_splatting")) &&
			!(grids && /^(EXT_primitive_voxels|KHR_implicit_shapes|EXT_implicit_(ellipsoid|cylinder)_region)$/.test(e)),
	);
	if (odd.length) throw new Error(`needs ${odd.join(", ")}`);
	const place = (i: number, most = 0): { b: Uint8Array; o: number; step?: number } => {
		const v = J.bufferViews[i],
			b = buffers[v.buffer ?? 0],
			o = v.byteOffset ?? 0;
		if (!b || o + Math.max(v.byteLength, most) > b.length) throw new Error("the data is cut short");
		return { b, o, step: v.byteStride };
	};
	const read = (i: number): { n: number; k: number; a: Float64Array } => {
		const c = J.accessors[i],
			k = SIZE[c.type],
			[w, get, max] = READ[c.componentType] ?? [];
		if (!k || !w || c.sparse || c.bufferView === undefined) throw new Error("unsupported vertex data");
		const v = place(c.bufferView),
			step = v.step ?? k * w,
			o = v.o + (c.byteOffset ?? 0),
			dv = new DataView(v.b.buffer, v.b.byteOffset, v.b.byteLength),
			a = new Float64Array(c.count * k),
			d = c.normalized ? max! : 1;
		for (let p = 0; p < c.count; p++)
			for (let q = 0; q < k; q++) {
				const x = get!(dv, o + p * step + q * w) / d;
				a[p * k + q] = c.normalized && x < -1 ? -1 : x;
			}
		return { n: c.count, k, a };
	};
	// 使う絵だけを、使う順に並べる
	const used: number[] = [],
		imageOf = (t?: { index: number }): number => {
			if (!t) return -1;
			const x = J.textures?.[t.index],
				s = x?.extensions?.EXT_texture_webp?.source ?? x?.extensions?.EXT_texture_avif?.source ?? x?.source;
			if (s === undefined) return -1;
			if (!used.includes(s)) used.push(s);
			return used.indexOf(s);
		};
	const f = at && frameAt(at.lon, at.lat),
		turn = (x: number, y: number, z: number): V3 =>
			f
				? [f.e[0] * x + f.u[0] * y - f.n[0] * z, f.e[1] * x + f.u[1] * y - f.n[1] * z, f.e[2] * x + f.u[2] * y - f.n[2] * z]
				: [x, -z, y];
	/** 1 頂点 12 個の数：位置・法線・絵の座標・色 */
	const lists: {
			prim: any;
			image: number;
			v: Float64Array;
			idx: ArrayLike<number>;
			node: number;
			skin: number;
			bones?: [Float64Array, Float64Array];
			/** 頂点を分けた時の、元の番号 */ from?: ArrayLike<number>;
		}[] = [],
		W = 12;
	let lines = false;
	const add = (id: number, M: M4, node: number, skin: number): void => {
		for (const P of J.meshes[id].primitives) {
			const m = J.materials?.[P.material],
				pbr = m?.pbrMetallicRoughness ?? {},
				tex = pbr.baseColorTexture,
				move = tex?.extensions?.KHR_texture_transform,
				image = imageOf(tex),
				base = pbr.baseColorFactor ?? [1, 1, 1, 1];
			if (splats && P.extensions?.KHR_gaussian_splatting) {
				splats.push({
					prim: P,
					m: M,
					read,
					bytes: (i) => {
						const { b, o } = place(i);
						return b.slice(o, o + J.bufferViews[i].byteLength);
					},
				});
				continue;
			}
			if (grids && (P.extensions?.EXT_primitive_voxels || P.mode === 2147483647)) {
				grids.push({ prim: P, m: M, read, bytes: () => new Uint8Array() });
				continue;
			}
			if (dots && P.mode === 0) {
				const q = read(P.attributes.POSITION),
					col = P.attributes.COLOR_0 === undefined ? null : read(P.attributes.COLOR_0),
					p = new Float64Array(q.n * 3),
					c = new Uint8Array(q.n * 3);
				for (let i = 0; i < q.n; i++) {
					const [x, y, z] = [0, 1, 2].map((k) => q.a[3 * i + k]);
					p.set(
						turn(
							M[0] * x + M[4] * y + M[8] * z + M[12],
							M[1] * x + M[5] * y + M[9] * z + M[13],
							M[2] * x + M[6] * y + M[10] * z + M[14],
						),
						3 * i,
					);
					for (let k = 0; k < 3; k++) c[3 * i + k] = srgb(base[k] * (col ? col.a[i * col.k + k] : 1));
				}
				dots.push({ p, c, prim: P, read });
				continue;
			}
			const pos = read(P.attributes.POSITION),
				idx = triangles(
					P.mode ?? 4,
					P.indices === undefined ? Array.from({ length: pos.n }, (_, i) => i) : Array.from(read(P.indices).a),
				);
			if (!idx) {
				lines = true;
				continue;
			}
			const bare = !!dots && (!!m?.extensions?.KHR_materials_unlit || (P.attributes.NORMAL === undefined && image >= 0)),
				nor = bare || P.attributes.NORMAL === undefined ? null : read(P.attributes.NORMAL),
				uv = image < 0 ? undefined : P.attributes[`TEXCOORD_${move?.texCoord ?? tex.texCoord ?? 0}`],
				st = uv === undefined ? null : read(uv),
				col = P.attributes.COLOR_0 === undefined ? null : read(P.attributes.COLOR_0);
			if (idx.some((i) => i >= pos.n)) throw new Error("an index is out of range");
			const [ox, oy] = move?.offset ?? [0, 0],
				[sx, sy] = move?.scale ?? [1, 1],
				cs = Math.cos(move?.rotation ?? 0),
				sn = Math.sin(move?.rotation ?? 0);
			// 法線は逆転置で移す（行列の余因子）。裏返しの行列では三角形の向きも返る
			const [a, b, c, , d, f, g, , h, i, j] = M,
				C = [
					f * j - g * i,
					g * h - d * j,
					d * i - f * h,
					c * i - b * j,
					a * j - c * h,
					b * h - a * i,
					b * g - c * f,
					c * d - a * g,
					a * f - b * d,
				],
				det = a * C[0] + b * C[1] + c * C[2],
				side = Math.sign(det) || 1;
			if (det < 0) for (let q = 0; q + 2 < idx.length; q += 3) [idx[q + 1], idx[q + 2]] = [idx[q + 2], idx[q + 1]];
			const v = new Float64Array(pos.n * W);
			for (let q = 0; q < pos.n; q++) {
				const x = pos.a[3 * q],
					y = pos.a[3 * q + 1],
					z = pos.a[3 * q + 2],
					s = st ? st.a[2 * q] * sx : 0,
					t = st ? st.a[2 * q + 1] * sy : 0,
					o = q * W;
				v.set(turn(a * x + d * y + h * z + M[12], b * x + f * y + i * z + M[13], c * x + g * y + j * z + M[14]), o);
				if (nor) {
					const k = nor.a[3 * q],
						l = nor.a[3 * q + 1],
						w = nor.a[3 * q + 2];
					v.set(
						unit(
							turn(
								(C[0] * k + C[3] * l + C[6] * w) * side,
								(C[1] * k + C[4] * l + C[7] * w) * side,
								(C[2] * k + C[5] * l + C[8] * w) * side,
							),
						),
						o + 3,
					);
				}
				v[o + 6] = ox + cs * s + sn * t;
				v[o + 7] = oy - sn * s + cs * t;
				for (let r = 0; r < 4; r++) {
					const p = base[r] * (col && r < col.k ? col.a[q * col.k + r] : 1);
					v[o + 8 + r] = r < 3 ? srgb(p) : Math.round(255 * Math.min(1, p));
				}
			}
			const bones: [Float64Array, Float64Array] | undefined =
					skin >= 0 && !dots && P.attributes.JOINTS_0 !== undefined && P.attributes.WEIGHTS_0 !== undefined
						? [read(P.attributes.JOINTS_0).a, read(P.attributes.WEIGHTS_0).a]
						: undefined,
				own = { prim: P, image, node, skin, bones };
			if (nor || bare) {
				lists.push({ ...own, v, idx });
				continue;
			}
			// 法線が無ければ、面ごとの向き（頂点を分ける）
			const flat = new Float64Array(idx.length * W);
			idx.forEach((q, i) => flat.set(v.subarray(q * W, q * W + W), i * W));
			for (let q = 0; q + 2 < idx.length; q += 3) {
				const [A, B, D] = [0, 1, 2].map((i) => flat.subarray((q + i) * W, (q + i) * W + 3)),
					N = unit(cross([B[0] - A[0], B[1] - A[1], B[2] - A[2]], [D[0] - A[0], D[1] - A[1], D[2] - A[2]]));
				for (let i = 0; i < 3; i++) flat.set(N, (q + i) * W + 3);
			}
			lists.push({ ...own, v: flat, idx: Array.from(idx, (_, q) => q), from: idx });
		}
	};
	const visit = (id: number, M: M4, deep: number): void => {
		if (deep > 32) throw new Error("the nodes are nested too deep");
		const n: Node = J.nodes[id],
			m = mul(M, local(n));
		if (n.mesh !== undefined) add(n.mesh, m, id, n.skin ?? -1);
		for (const c of n.children ?? []) visit(c, m, deep + 1);
	};
	const under = new Set((J.nodes ?? []).flatMap((n: Node) => n.children ?? [])),
		roots: number[] =
			(J.scenes?.[J.scene ?? 0] ?? J.scenes?.[0])?.nodes ??
			(J.nodes ?? []).map((_: Node, i: number) => i).filter((i: number) => !under.has(i));
	for (const n of roots) visit(n, ONE, 0);
	if (!lists.some((l) => l.idx.length) && !dots?.length && !splats?.length && !grids?.length)
		throw new Error(lines ? "only triangles can be read" : "there are no triangles");
	const lo: V3 = [Infinity, Infinity, Infinity],
		hi: V3 = [-Infinity, -Infinity, -Infinity];
	for (const { v } of lists)
		for (let o = 0; o < v.length; o += W)
			for (let k = 0; k < 3; k++) {
				const x = v[o + k];
				if (x < lo[k]) lo[k] = x;
				if (x > hi[k]) hi[k] = x;
			}
	const mid = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as V3,
		origin: V3 = !at && Math.hypot(...mid) > FAR ? mid : [0, 0, 0];
	const count = lists.reduce((s, l) => s + l.v.length / W, 0),
		out = new DataView(new ArrayBuffer(count * MODEL_STRIDE)),
		indices = new Uint32Array(lists.reduce((s, l) => s + l.idx.length, 0)),
		start: number[] = [];
	let o = 0;
	for (const { v } of lists) {
		start.push(o / MODEL_STRIDE);
		for (let q = 0; q < v.length; q += W) {
			for (let i = 0; i < 8; i++) out.setFloat32(o + 4 * i, i < 3 ? v[q + i] - origin[i] : v[q + i], true);
			for (let i = 0; i < 4; i++) out.setUint8(o + 32 + i, v[q + 8 + i]);
			o += MODEL_STRIDE;
		}
	}
	const parts: Model["parts"] = [];
	let n = 0;
	const kinds = lists.map(({ prim, image, v }) => {
		const { alphaMode } = J.materials?.[prim.material] ?? {};
		let thin = false;
		if (alphaMode === "BLEND") for (let q = 11; q < v.length && !thin; q += W) thin = v[q] < 250;
		return image + (thin ? "+" : "");
	});
	for (const kind of new Set(kinds)) {
		const first = n,
			thin = kind.endsWith("+");
		lists.forEach((t, i) => {
			if (kinds[i] === kind) for (let q = 0; q < t.idx.length; q++) indices[n++] = t.idx[q] + start[i];
		});
		parts.push({ first, count: n - first, image: parseInt(kind), ...(thin && { thin }) });
	}
	const spans = lists.map(({ prim, node, skin, bones, from, v }, i): GltfSpan => {
		const c = v.length / W,
			q = <T extends Uint16Array | Float32Array>(a: Float64Array, to: T): T => {
				for (let p = 0; p < c; p++) for (let k = 0; k < 4; k++) to[4 * p + k] = a[4 * (from ? from[p] : p) + k];
				return to;
			};
		return {
			prim,
			from,
			node,
			skin,
			first: start[i],
			count: c,
			...(bones && { joints: q(bones[0], new Uint16Array(4 * c)), weights: q(bones[1], new Float32Array(4 * c)) }),
		};
	});
	return {
		spans,
		read,
		vertices: out.buffer,
		indices,
		parts,
		origin,
		box: [sub(lo, origin), sub(hi, origin)],
		images: used.map((i) => {
			const im = J.images[i];
			if (im.bufferView === undefined) throw new Error("a picture is outside the file");
			const { b, o } = place(im.bufferView);
			return new Blob([b.slice(o, o + J.bufferViews[im.bufferView].byteLength)], { type: im.mimeType });
		}),
	};
}
/** 原点（描く時の中心） */
export const originOf = (s: Spot): V3 => ecef(s.lon, s.lat, s.ground);
/** 絵を開く。大きすぎれば縮める */
export const openImages = (l: Blob[]): Promise<ImageBitmap[]> =>
	Promise.all(
		l.map(async (b) => {
			const o: ImageBitmapOptions = { premultiplyAlpha: "none", colorSpaceConversion: "none" },
				im = await createImageBitmap(b, o),
				{ width, height } = im, // 閉じると 0 になる
				k = LARGEST / Math.max(width, height);
			if (k >= 1) return im;
			im.close();
			return createImageBitmap(b, {
				...o,
				resizeWidth: Math.max(1, Math.round(width * k)),
				resizeHeight: Math.max(1, Math.round(height * k)),
				resizeQuality: "high",
			});
		}),
	);

export async function loadModel(url: string, at: Spot): Promise<Model> {
	const r = await fetch(url, { credentials: "omit" });
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	const { vertices, indices, parts, images } = readGlb(new Uint8Array(await r.arrayBuffer()), at);
	return { vertices, indices, parts, images: await openImages(images) };
}
