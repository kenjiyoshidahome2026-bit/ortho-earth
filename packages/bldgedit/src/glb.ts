// 建物と GLB（glTF 2.0）の行き来。依存なし・ブラウザと Node の両方で動く。
//   GLB の中は glTF の決まりどおり m・上＝+Y・東＝+X・北＝−Z。原点＝錨（経緯度と海抜）。錨と建物の番号は extras に入れる
//   ＝Blender などで直して（Custom Properties を付けて）戻せば、元の場所の元の建物に当たる。
//   タイルは形だけを持つ＝材質と画像は読まない。
import { cloneMesh, weldMesh, zRange } from "./mesh.ts";
import type { EditMesh } from "./mesh.ts";
import type { TileFrame } from "./frame.ts";

export const GLB_KEY = "equaltiles";
/** 原点の場所。order・npix・sha＝書き出した時のタイルの版（番号で当ててよいのは同じ版だけ） */
export interface GlbAnchor { lon: number; lat: number; ground: number; order?: number; npix?: number; sha?: string }
export interface GlbItem { id: string; mesh: EditMesh }
/** 読んだ形。座標は東・北・上（m・GLB の原点から）。id＝書き出した時の建物の番号 */
export interface GlbPart { id: string | null; name: string; mesh: EditMesh }
export interface GlbRead { anchor: GlbAnchor | null; parts: GlbPart[]; textured: boolean }

/** 建物（複数可）を 1 つの GLB に。anchor の海抜からの高さで置く */
export function writeGlb(items: readonly GlbItem[], frame: TileFrame, anchor: GlbAnchor, copyright = ""): Uint8Array<ArrayBuffer> {
	const [e0, n0] = frame.fromLonLat(anchor.lon, anchor.lat), chunks: ArrayBufferView[] = [], views: object[] = [], accessors: object[] = [], meshes: object[] = [], nodes: object[] = []; let at = 0;
	const add = (a: Float32Array | Uint32Array, target: number): number => { views.push({ buffer: 0, byteOffset: at, byteLength: a.byteLength, target }); chunks.push(a); at += a.byteLength; return views.length - 1; };
	for (const it of items) {
		const m = weldMesh(it.mesh), n = m.p.length / 3; if (!m.t.length) continue; const pos = new Float32Array(m.p.length), dz = m.ground - anchor.ground, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
		for (let i = 0; i < n; i++) { pos[3 * i] = m.p[3 * i] - e0; pos[3 * i + 1] = m.p[3 * i + 2] + dz; pos[3 * i + 2] = n0 - m.p[3 * i + 1]; for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], pos[3 * i + k]); hi[k] = Math.max(hi[k], pos[3 * i + k]); } }
		accessors.push({ bufferView: add(pos, 34962), componentType: 5126, count: n, type: "VEC3", min: lo, max: hi }, { bufferView: add(Uint32Array.from(m.t), 34963), componentType: 5125, count: m.t.length, type: "SCALAR" });
		meshes.push({ name: it.id, primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1, material: 0 }] });   // 法線なし＝面ごとの平らな陰影（glTF の決まり）
		nodes.push({ name: it.id, mesh: meshes.length - 1, extras: { [GLB_KEY]: { ...anchor, id: it.id } } });
	}
	if (!nodes.length) throw new Error("書き出す形が無い");
	const json = new TextEncoder().encode(JSON.stringify({
		asset: { version: "2.0", generator: "@ortho-earth/bldgedit", ...(copyright ? { copyright } : {}), extras: { [GLB_KEY]: anchor } }, scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, accessors, bufferViews: views, buffers: [{ byteLength: at }],
		materials: [{ name: "building", doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.8, 0.82, 0.83, 1], metallicFactor: 0, roughnessFactor: 0.9 } }],
	}));
	const jl = (json.length + 3) & ~3, out = new Uint8Array(28 + jl + at), v = new DataView(out.buffer);
	for (const [o, x] of [[0, 0x46546c67], [4, 2], [8, out.length], [12, jl], [16, 0x4e4f534a], [20 + jl, at], [24 + jl, 0x004e4942]]) v.setUint32(o, x, true);
	out.fill(0x20, 20, 20 + jl); out.set(json, 20); let o = 28 + jl; for (const c of chunks) { out.set(new Uint8Array(c.buffer, c.byteOffset, c.byteLength), o); o += c.byteLength; }
	return out;
}

type Mat = number[];   // 列優先 4×4
const IDENT: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mul = (a: Mat, b: Mat): Mat => { const o = new Array<number>(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[4 * c + r] = a[r] * b[4 * c] + a[4 + r] * b[4 * c + 1] + a[8 + r] * b[4 * c + 2] + a[12 + r] * b[4 * c + 3]; return o; };
interface GNode { name?: string; mesh?: number; children?: number[]; matrix?: Mat; translation?: number[]; rotation?: number[]; scale?: number[]; extras?: Record<string, unknown> }
interface GAccessor { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean; sparse?: unknown }
interface GDoc { asset?: { extras?: Record<string, unknown> }; scene?: number; scenes?: { nodes?: number[] }[]; nodes?: GNode[]; meshes?: { primitives: { attributes: Record<string, number>; indices?: number; mode?: number }[] }[]; accessors?: GAccessor[]; bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[]; buffers?: { uri?: string }[]; textures?: unknown[]; extensionsRequired?: string[]; extensions?: Record<string, unknown> }
function local(n: GNode): Mat {
	if (n.matrix) return n.matrix; const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1], [a, b, c] = n.scale ?? [1, 1, 1], [tx, ty, tz] = n.translation ?? [0, 0, 0];
	return [(1 - 2 * (y * y + z * z)) * a, 2 * (x * y + z * w) * a, 2 * (x * z - y * w) * a, 0, 2 * (x * y - z * w) * b, (1 - 2 * (x * x + z * z)) * b, 2 * (y * z + x * w) * b, 0, 2 * (x * z + y * w) * c, 2 * (y * z - x * w) * c, (1 - 2 * (x * x + y * y)) * c, 0, tx, ty, tz, 1];
}
const SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }, READABLE = new Set(["KHR_mesh_quantization", "KHR_materials_unlit", "KHR_texture_transform", "EXT_texture_webp", "KHR_texture_basisu", "KHR_materials_specular", "KHR_materials_ior"]);
function anchorOf(e: Record<string, unknown> | undefined): (GlbAnchor & { id?: unknown }) | null { const a = e?.[GLB_KEY] as (GlbAnchor & { id?: unknown }) | undefined; return a && [a.lon, a.lat, a.ground].every(Number.isFinite) && Math.abs(a.lat) <= 90 && Math.abs(a.lon) <= 180 ? a : null; }

/** GLB を読む。節の移動・回転・拡大・入れ子は全部当てる。読めない圧縮（Draco・meshopt）は、そう言って投げる */
export function readGlb(buf: Uint8Array): GlbRead {
	const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); if (buf.length < 20 || v.getUint32(0, true) !== 0x46546c67) throw new Error("GLB ではないファイルです"); if (v.getUint32(4, true) !== 2) throw new Error("glTF 2.0 の GLB だけを読めます");
	let J: GDoc | null = null, bin = -1, binEnd = 0; for (let o = 12; o + 8 <= buf.length;) { const len = v.getUint32(o, true), type = v.getUint32(o + 4, true); if (o + 8 + len > buf.length) throw new Error("GLB が途中で切れています"); if (type === 0x4e4f534a) J = JSON.parse(new TextDecoder().decode(buf.subarray(o + 8, o + 8 + len))) as GDoc; else if (type === 0x004e4942 && bin < 0) { bin = o + 8; binEnd = bin + len; } o += 8 + len; }
	if (!J) throw new Error("GLB の中身（JSON）がありません"); const g = J; if (g.extensions?.CESIUM_RTC) throw new Error("CESIUM_RTC で位置を埋め込んだ GLB は読めません"); const bad = (g.extensionsRequired ?? []).filter(x => !READABLE.has(x));
	if (bad.length) throw new Error(`圧縮などの拡張（${bad.join("、")}）は読めません。圧縮なしで書き出してください`);
	const read = (k: number, width: number): Float64Array => {
		const a = g.accessors?.[k]; if (!a) throw new Error("GLB の中の参照が壊れています"); if (a.sparse) throw new Error("sparse の座標は読めません。普通の形で書き出してください");
		const out = new Float64Array(a.count * width); if (a.bufferView === undefined) return out; const b = g.bufferViews![a.bufferView]; if (g.buffers?.[b.buffer]?.uri || bin < 0) throw new Error("外のファイルを参照しています。1 つの GLB にまとめて書き出してください");
		const s = SIZE[a.componentType], o = bin + (b.byteOffset ?? 0) + (a.byteOffset ?? 0), st = b.byteStride ?? s * width; if (!s || o + (a.count - 1) * st + s * width > binEnd) throw new Error("GLB の中の長さが合いません");
		const get = (p: number): number => { switch (a.componentType) { case 5120: { const x = v.getInt8(p); return a.normalized ? Math.max(-1, x / 127) : x; } case 5121: return v.getUint8(p) / (a.normalized ? 255 : 1); case 5122: { const x = v.getInt16(p, true); return a.normalized ? Math.max(-1, x / 32767) : x; } case 5123: return v.getUint16(p, true) / (a.normalized ? 65535 : 1); case 5125: return v.getUint32(p, true); default: return v.getFloat32(p, true); } };
		for (let i = 0; i < a.count; i++) for (let w = 0; w < width; w++) out[i * width + w] = get(o + i * st + w * s); return out;
	};
	const parts: GlbPart[] = []; let anchor: GlbAnchor | null = anchorOf(g.asset?.extras);
	const walk = (i: number, M: Mat, id: string | null, depth: number): void => {
		const n = g.nodes?.[i]; if (!n || depth > 64) throw new Error("GLB の節のつながりが壊れています"); const m = mul(M, local(n)), a = anchorOf(n.extras); anchor ??= a; if (typeof a?.id === "string") id = a.id;
		if (n.mesh !== undefined) {
			const p: number[] = [], t: number[] = [], flip = m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]) < 0;
			for (const q of g.meshes?.[n.mesh]?.primitives ?? []) {
				const mode = q.mode ?? 4; if (mode < 4 || q.attributes.POSITION === undefined) continue;   // 点と線は飛ばす
				const pos = read(q.attributes.POSITION, 3), base = p.length / 3, ix = q.indices === undefined ? Float64Array.from({ length: pos.length / 3 }, (_, k) => k) : read(q.indices, 1);
				for (let k = 0; k < pos.length; k += 3) { const x = pos[k], y = pos[k + 1], z = pos[k + 2]; p.push(m[0] * x + m[4] * y + m[8] * z + m[12], -(m[2] * x + m[6] * y + m[10] * z + m[14]), m[1] * x + m[5] * y + m[9] * z + m[13]); }
				const tri = (x: number, y: number, z: number): void => { if (Math.max(x, y, z) >= pos.length / 3) throw new Error("GLB の三角形の番号が範囲の外です"); t.push(base + x, base + (flip ? z : y), base + (flip ? y : z)); };
				if (mode === 4) for (let k = 0; k + 2 < ix.length; k += 3) tri(ix[k], ix[k + 1], ix[k + 2]); else for (let k = 0; k + 2 < ix.length; k++) if (mode === 5) tri(ix[k], ix[k + 1 + k % 2], ix[k + 2 - k % 2]); else tri(ix[0], ix[k + 1], ix[k + 2]);
			}
			if (p.some(x => !Number.isFinite(x))) throw new Error("座標に数でない値があります"); if (t.length) parts.push({ id, name: n.name ?? "", mesh: { p, t, ground: 0 } });
		}
		for (const c of n.children ?? []) walk(c, m, id, depth + 1);
	};
	const top = g.scenes?.[g.scene ?? 0]?.nodes ?? (g.nodes ?? []).map((_, i) => i).filter(i => !g.nodes!.some(n => n.children?.includes(i))); for (const n of top) walk(n, IDENT, null, 0);
	if (!parts.length) throw new Error("GLB に面がありません"); return { anchor, parts, textured: !!g.textures?.length };
}

/** 読んだ形（まとめて 1 棟）をつなぐ */
export function mergeParts(parts: readonly GlbPart[]): EditMesh { const p: number[] = [], t: number[] = []; for (const { mesh } of parts) { const o = p.length / 3; for (const x of mesh.p) p.push(x); for (const x of mesh.t) t.push(x + o); } return weldMesh({ p, t, ground: 0 }); }
/** 錨のとおりにタイルの中へ置く。ground＝その棟の足元の海抜 */
export function placeAtAnchor(m0: EditMesh, frame: TileFrame, anchor: GlbAnchor, ground = anchor.ground): EditMesh { const m = cloneMesh(m0), [e, n] = frame.fromLonLat(anchor.lon, anchor.lat), dz = anchor.ground - ground; for (let i = 0; i < m.p.length; i += 3) { m.p[i] += e; m.p[i + 1] += n; m.p[i + 2] += dz; } m.ground = ground; return m; }
/** 外形の中心を (e, n) に、一番下を足元に合わせて置く。scale＝単位の換算 */
export function placeAtPoint(m0: EditMesh, e: number, n: number, ground: number, scale = 1): EditMesh { const m = cloneMesh(m0), b = boxOf(m), lo = zRange(m)[0]; for (let i = 0; i < m.p.length; i += 3) { m.p[i] = (m.p[i] - (b[0] + b[2]) / 2) * scale + e; m.p[i + 1] = (m.p[i + 1] - (b[1] + b[3]) / 2) * scale + n; m.p[i + 2] = (m.p[i + 2] - lo) * scale; } m.ground = ground; return m; }
/** 真上から見た外形 [西, 南, 東, 北] */
export function boxOf(m: Pick<EditMesh, "p">): [number, number, number, number] { const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity]; for (let i = 0; i < m.p.length; i += 3) { b[0] = Math.min(b[0], m.p[i]); b[1] = Math.min(b[1], m.p[i + 1]); b[2] = Math.max(b[2], m.p[i]); b[3] = Math.max(b[3], m.p[i + 1]); } return b; }
/** 直していない形か（tol m の目で、互いの頂点が全部重なるか。頂点の並びは見ない） */
export function sameShape(a0: EditMesh, b0: EditMesh, tol = 0.01): boolean {
	const a = weldMesh(a0), b = weldMesh(b0); if (a.t.length !== b.t.length) return false;
	const key = (m: EditMesh): Set<string> => { const s = new Set<string>(); for (let i = 0; i < m.p.length; i += 3) for (const dx of [0, 1]) for (const dy of [0, 1]) for (const dz of [0, 1]) s.add([Math.floor(m.p[i] / tol + dx - 0.5), Math.floor(m.p[i + 1] / tol + dy - 0.5), Math.floor((m.p[i + 2] + m.ground) / tol + dz - 0.5)].join()); return s; };
	const near = (m: EditMesh, s: Set<string>): boolean => { for (let i = 0; i < m.p.length; i += 3) if (![0, 1].some(dx => [0, 1].some(dy => [0, 1].some(dz => s.has([Math.floor(m.p[i] / tol + dx - 0.5), Math.floor(m.p[i + 1] / tol + dy - 0.5), Math.floor((m.p[i + 2] + m.ground) / tol + dz - 0.5)].join()))))) return false; return true; };
	return near(b, key(a)) && near(a, key(b));
}
