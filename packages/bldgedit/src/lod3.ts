// LoD3＝建物ごとの GLB（2026-12-27 Kenji「建物ごとのGLBに分ける」）。タイルには減らした形を残し、GLB と目録を隣の置き場（buildings-lod3/）に出す。
//   <base>/buildings-lod3/index.json＝Lod3Index・<base>/buildings-lod3/<npix>/<sha の頭 16 字>.glb（中身の名前＝上書きしない）
//   GLB は自分の場所を持つ：asset.extras.orthoEarth（docs/notes/unity-roundtrip.md §2.3・エンジンの map.gadget.model がそのまま読む）
//   地図の側は、寄った時に目録の bbox で GLB を選び、footprint の中に中心があるタイルの立体を隠して入れ替える。
import { centre, inParts } from "./attach.ts";
import { GLB_KEY } from "./glb.ts";
import type { TileFrame } from "./frame.ts";
import { boxOf } from "./glb.ts";
import { outlineOf, zRange } from "./mesh.ts";
import type { EditMesh, Rings } from "./mesh.ts";

export const LOD3 = "buildings-lod3";
/** 編集の記録が指す GLB と置き方：GLB の点（東・北・上）→ scale 倍・deg 回す（左回り）→ (e, n) と足元からの z を足す */
export interface GlbRef { sha: string; bytes: number; scale: number; deg: number; e: number; n: number; z: number }
export interface Lod3Item {
	/** 置き場の中の道 */ file: string; bytes: number; order: number; npix: number;
	/** GLB の原点（足元の海抜 ground・m） */ lon: number; lat: number; ground: number; height: number; triangles: number;
	/** [西, 南, 東, 北]（度） */ bbox: [number, number, number, number];
	/** 真上から見た外形（度・輪の組）＝タイルの立体を隠す範囲 */ footprint: [number, number][][][]; source?: string;
}
export interface Lod3Index { version: 1; made: string; items: Lod3Item[] }

const turn = (deg: number): [number, number] => [Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180)];
/** 建物の動き（about のまわりに deg 回して (de, dn) ずらす）に GLB を付いて行かせる */
export function moveRef(r: GlbRef, about: readonly [number, number], de: number, dn: number, deg: number): GlbRef { const [c, s] = turn(deg), u = r.e - about[0], v = r.n - about[1]; return { ...r, deg: ((r.deg + deg) % 360 + 360) % 360, e: about[0] + u * c - v * s + de, n: about[1] + u * s + v * c + dn }; }
/** GLB の素の形に置き方を当てる */
export function applyRef(m0: EditMesh, r: GlbRef, ground: number): EditMesh { const [c, s] = turn(r.deg), p = new Array<number>(m0.p.length); for (let i = 0; i < p.length; i += 3) { const x = m0.p[i] * r.scale, y = m0.p[i + 1] * r.scale; p[i] = x * c - y * s + r.e; p[i + 1] = x * s + y * c + r.n; p[i + 2] = m0.p[i + 2] * r.scale + r.z; } return { p, t: m0.t.slice(), ground }; }
/** 置き方を glTF の行列（列優先・Y が上）に。(e0, n0)＝原点にする所 */
export function refMatrix(r: GlbRef, e0 = 0, n0 = 0): number[] { const [c, s] = turn(r.deg), k = r.scale; return [k * c, 0, -k * s, 0, 0, k, 0, 0, k * s, 0, k * c, 0, r.e - e0, r.z, -(r.n - n0), 1]; }

/** 置き方を焼き込み、自分の場所を持つ GLB にする。中身（形・材質・画像）のバイト列は変えない */
export function wrapGlb(glb: Uint8Array, ref: GlbRef, frame: TileFrame, at: readonly [number, number], ground: number, extra: Record<string, unknown> = {}): Uint8Array<ArrayBuffer> {
	const v = new DataView(glb.buffer, glb.byteOffset, glb.byteLength), jl = v.getUint32(12, true), J = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jl))) as { asset: { extras?: Record<string, unknown> }; scene?: number; scenes?: { nodes?: number[] }[]; nodes: { matrix?: number[]; children?: number[]; name?: string; extras?: Record<string, unknown> }[] };
	const [lon, lat] = frame.toLonLat(at[0], at[1]), scene = J.scenes?.[J.scene ?? 0]; if (!scene?.nodes?.length) throw new Error("GLB に場面がありません");
	for (const n of J.nodes) if (n.extras && GLB_KEY in n.extras) { const { [GLB_KEY]: _, ...rest } = n.extras; n.extras = rest; }   // 前の番号と錨は残さない
	J.nodes.push({ name: "building", matrix: refMatrix(ref, at[0], at[1]), children: scene.nodes, extras: { [GLB_KEY]: { lon, lat, ground, ...extra } } }); J.scene = J.scenes!.indexOf(scene); scene.nodes = [J.nodes.length - 1];
	J.asset.extras = { ...J.asset.extras, [GLB_KEY]: { lon, lat, ground, ...extra }, orthoEarth: { version: 1, anchor: { lon, lat }, frame: "enu", heading: 0 } };
	const js = new TextEncoder().encode(JSON.stringify(J)), nl = (js.length + 3) & ~3, rest = glb.subarray(20 + jl), out = new Uint8Array(20 + nl + rest.length), o = new DataView(out.buffer);
	out.set(glb.subarray(0, 12)); o.setUint32(8, out.length, true); o.setUint32(12, nl, true); o.setUint32(16, 0x4e4f534a, true); out.fill(0x20, 20, 20 + nl); out.set(js, 20); out.set(rest, 20 + nl); return out;
}

/** 目録の 1 行（file・bytes は出す側が入れる） */
export function lod3Item(mesh: EditMesh, frame: TileFrame, triangles: number): Omit<Lod3Item, "file" | "bytes"> {
	const [lon, lat] = frame.toLonLat(...centre(mesh)), b = boxOf(mesh), sw = frame.toLonLat(b[0], b[1]), ne = frame.toLonLat(b[2], b[3]), r7 = (x: number): number => Math.round(x * 1e7) / 1e7;
	return { order: frame.order, npix: frame.npix, lon, lat, ground: mesh.ground, height: Math.round(zRange(mesh)[1] * 100) / 100, triangles, bbox: [r7(sw[0]), r7(sw[1]), r7(ne[0]), r7(ne[1])], footprint: outlineOf(mesh).map(p => p.map(ring => ring.map(([e, n]) => frame.toLonLat(e, n).map(r7) as [number, number]))) };
}
/** 目録の 1 行に当たる建物（中心が外形の中・足元が同じ・一番大きい物）。無ければ null */
export function lod3Owner<T extends { mesh: EditMesh }>(item: Lod3Item, frame: TileFrame, buildings: readonly T[]): T | null {
	const f: Rings[] = item.footprint.map(p => p.map(r => r.map(([lo, la]) => frame.fromLonLat(lo, la)))); let best: T | null = null, size = 0;
	for (const b of buildings) { if (Math.abs(b.mesh.ground - item.ground) > 0.05) continue; const [x, y] = centre(b.mesh), at = frame.fromLonLat(item.lon, item.lat); if (Math.hypot(x - at[0], y - at[1]) > 1 && !inParts(f, x, y)) continue; const k = boxOf(b.mesh), s = (k[2] - k[0]) * (k[3] - k[1]) * (zRange(b.mesh)[1] - zRange(b.mesh)[0]); if (s > size) { size = s; best = b; } }
	return best;
}
/** 公開した GLB の置き方（wrapGlb で原点と向きは焼き込み済み） */
export const itemRef = (it: Lod3Item, frame: TileFrame): GlbRef => { const [e, n] = frame.fromLonLat(it.lon, it.lat); return { sha: it.file.split("/").pop()!.replace(".glb", ""), bytes: it.bytes, scale: 1, deg: 0, e, n, z: 0 }; };
