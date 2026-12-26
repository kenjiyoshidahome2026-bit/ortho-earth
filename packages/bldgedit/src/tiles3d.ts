// 升の建物と橋など → 3D Tiles 1.1（tileset.json と GLB）。依存なし・ブラウザと Node の両方で動く。
//   位置：root.transform＝升の中心の東・北・上 → 地心直交座標（EPSG:4978）。頂点は 1 点ずつ地心直交座標を通す＝升の端で 5 cm ほどになる地球の丸みも合う
//   高さ：標高（海抜）＋ジオイド高 ＝ 楕円体高。ジオイド高は呼ぶ側が渡す
//   属性：EXT_mesh_features（棟の番号）と EXT_structural_metadata（id・kind・lod・ground・height）
//   法線：面ごとに付ける（無いと CesiumJS は陰影を付けない）
import type { TileFrame } from "./frame.ts";
import type { Lod } from "./lod.ts";
import type { EditMesh } from "./mesh.ts";
import { zRange } from "./mesh.ts";

const D = Math.PI / 180, A = 6378137, E2 = 0.00669437999014;
/** 経緯度・楕円体高 → 地心直交座標（WGS84） */
export function toEcef(lon: number, lat: number, h: number): [number, number, number] { const s = Math.sin(lat * D), c = Math.cos(lat * D), n = A / Math.sqrt(1 - E2 * s * s); return [(n + h) * c * Math.cos(lon * D), (n + h) * c * Math.sin(lon * D), (n * (1 - E2) + h) * s]; }

export interface TilesetOptions { /** ジオイド高（m）：楕円体高 − 標高 */ geoid: (lon: number, lat: number) => number; copyright?: string }
/** kind＝building（省いた時）か、建物以外の層の名前（bridges3d など）。lod は建物だけ */
export interface TilesetShape { id: string; mesh: EditMesh; lod?: Lod; kind?: string }
/** 粗い順に並べた段（1 段だけでもよい）。後ろほど近くで見せる */
export interface TilesetLevel { name: string; shapes: readonly TilesetShape[] }

/** 戻り：置き場の中の道 → 中身。tileset.json と、段ごとの {name}.glb */
export function writeTileset(levels: readonly TilesetLevel[], frame: TileFrame, opt: TilesetOptions): Map<string, Uint8Array> {
	const live = levels.filter(l => l.shapes.some(s => s.mesh.t.length)); if (!live.length) throw new Error("書き出す建物が無い");
	const gs = live[0].shapes.map(s => s.mesh.ground).sort((a, b) => a - b), z0 = gs[gs.length >> 1], N = (lon: number, lat: number): number => { const v = opt.geoid(lon, lat); if (!Number.isFinite(v)) throw new Error("ジオイド高が引けない"); return v; };
	const o = toEcef(frame.lon, frame.lat, z0 + N(frame.lon, frame.lat)), sl = Math.sin(frame.lon * D), cl = Math.cos(frame.lon * D), sp = Math.sin(frame.lat * D), cp = Math.cos(frame.lat * D), E = [-sl, cl, 0], No = [-sp * cl, -sp * sl, cp], U = [cp * cl, cp * sl, sp];
	/** 升の中の点（東・北・標高）→ 中心の東・北・上（m） */
	const enu = (e: number, n: number, z: number): [number, number, number] => { const [lon, lat] = frame.toLonLat(e, n), q = toEcef(lon, lat, z + N(lon, lat)), d = [q[0] - o[0], q[1] - o[1], q[2] - o[2]], k = (v: number[]): number => v[0] * d[0] + v[1] * d[1] + v[2] * d[2]; return [k(E), k(No), k(U)]; };
	const files = new Map<string, Uint8Array>(), made = live.map(l => { const g = contentGlb(l.shapes, enu, opt.copyright ?? ""); files.set(`${l.name}.glb`, g.bytes); return { ...l, ...g }; });
	// 粗い段の誤差＝次の段との高さの違いの一番大きい所（5〜50 m に収める）。最後の段は 0
	const top = (l: TilesetLevel): Map<string, number> => new Map(l.shapes.map(s => [s.id, zRange(s.mesh)[1]]));
	const err = made.map((l, i) => { if (i === made.length - 1) return 0; const a = top(l), b = top(made[i + 1]); let m = 5; for (const [id, z] of b) m = Math.max(m, Math.abs(z - (a.get(id) ?? 0))); return Math.min(50, m); });
	const r6 = (v: number): number => Math.round(v * 1e6) / 1e6; let node: Record<string, unknown> | null = null, box: Box | null = null;
	for (let i = made.length - 1; i >= 0; i--) {   // 親の箱は子を含む
		const b = made[i].box; box = box ? b.map((v, k) => k < 3 ? Math.min(v, box![k]) : Math.max(v, box![k])) as Box : b; const c = [0, 1, 2].map(k => (box![k] + box![k + 3]) / 2), half = [0, 1, 2].map(k => (box![k + 3] - box![k]) / 2 + 0.01);
		node = { boundingVolume: { box: [...c, half[0], 0, 0, 0, half[1], 0, 0, 0, half[2]].map(r6) }, geometricError: err[i], refine: "REPLACE", content: { uri: `${made[i].name}.glb` }, ...(node ? { children: [node] } : {}) };
	}
	const tileset = { asset: { version: "1.1", ...(opt.copyright ? { extras: { attribution: opt.copyright } } : {}) }, geometricError: 500, root: { transform: [...E, 0, ...No, 0, ...U, 0, ...o, 1], ...node } };
	files.set("tileset.json", new TextEncoder().encode(JSON.stringify(tileset, null, 1))); return files;
}

const NO_LOD = 255;
type Box = [number, number, number, number, number, number];
function contentGlb(shapes: readonly TilesetShape[], enu: (e: number, n: number, z: number) => [number, number, number], copyright: string): { bytes: Uint8Array<ArrayBuffer>; box: Box } {
	const pos: number[] = [], nor: number[] = [], fid: number[] = [], idx: number[] = [], box: Box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], live = shapes.filter(s => s.mesh.t.length);
	live.forEach((s, f) => {
		const m = s.mesh, q: [number, number, number][] = [], seen = new Map<string, number>(); for (let i = 0; i < m.p.length; i += 3) q.push(enu(m.p[i], m.p[i + 1], m.p[i + 2] + m.ground));
		for (let i = 0; i < m.t.length; i += 3) {
			const v = [q[m.t[i]], q[m.t[i + 1]], q[m.t[i + 2]]], u = [0, 1, 2].map(k => v[1][k] - v[0][k]), w = [0, 1, 2].map(k => v[2][k] - v[0][k]), n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n); if (!(l > 1e-9)) continue;
			const a = n.map(x => Math.round(x / l * 1000) / 1000), al = Math.hypot(...a);   // 同じ向きの面は頂点を使い回す
			for (let k = 0; k < 3; k++) {
				const key = `${m.t[i + k]}|${a.join()}`; let j = seen.get(key);
				if (j === undefined) { j = pos.length / 3; seen.set(key, j); const [x, y, z] = v[k]; pos.push(x, z, -y); nor.push(a[0] / al, a[2] / al, -a[1] / al); fid.push(f); for (let c = 0; c < 3; c++) { box[c] = Math.min(box[c], v[k][c]); box[c + 3] = Math.max(box[c + 3], v[k][c]); } }
				idx.push(j);
			}
		}
	});
	if (!idx.length) throw new Error("書き出す面が無い");
	const chunks: { at: number; b: Uint8Array }[] = [], views: object[] = []; let at = 0;
	const add = (a: ArrayBufferView, target?: number): number => { at = (at + 7) & ~7; views.push({ buffer: 0, byteOffset: at, byteLength: a.byteLength, ...(target ? { target } : {}) }); chunks.push({ at, b: new Uint8Array(a.buffer, a.byteOffset, a.byteLength) }); at += a.byteLength; return views.length - 1; };
	const P = Float32Array.from(pos), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < P.length; i++) { lo[i % 3] = Math.min(lo[i % 3], P[i]); hi[i % 3] = Math.max(hi[i % 3], P[i]); }
	const n = P.length / 3, accessors = [
		{ bufferView: add(P, 34962), componentType: 5126, count: n, type: "VEC3", min: lo, max: hi }, { bufferView: add(Float32Array.from(nor), 34962), componentType: 5126, count: n, type: "VEC3" },
		{ bufferView: add(Float32Array.from(fid), 34962), componentType: 5126, count: n, type: "SCALAR", min: [0], max: [fid[fid.length - 1]] }, { bufferView: add(Uint32Array.from(idx), 34963), componentType: 5125, count: idx.length, type: "SCALAR" }];
	const text = (of: (s: TilesetShape) => string): { values: number; stringOffsets: number } => { const b = live.map(s => new TextEncoder().encode(of(s))), off = new Uint32Array(b.length + 1); b.forEach((x, i) => { off[i + 1] = off[i] + x.length; }); const all = new Uint8Array(off[b.length]); b.forEach((x, i) => all.set(x, off[i])); return { values: add(all), stringOffsets: add(off) }; };
	const table = { class: "building", count: live.length, properties: { id: text(s => s.id), kind: text(s => s.kind ?? "building"), lod: { values: add(Uint8Array.from(live, s => s.lod ?? NO_LOD)) }, ground: { values: add(Float32Array.from(live, s => s.mesh.ground)) }, height: { values: add(Float32Array.from(live, s => zRange(s.mesh)[1])) } } };
	const json = new TextEncoder().encode(JSON.stringify({
		asset: { version: "2.0", generator: "@ortho-earth/bldgedit", ...(copyright ? { copyright } : {}) }, extensionsUsed: ["EXT_mesh_features", "EXT_structural_metadata"], scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
		meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, _FEATURE_ID_0: 2 }, indices: 3, material: 0, extensions: { EXT_mesh_features: { featureIds: [{ featureCount: live.length, attribute: 0, propertyTable: 0 }] } } }] }],
		materials: [{ name: "building", doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.8, 0.82, 0.83, 1], metallicFactor: 0, roughnessFactor: 0.9 } }], accessors, bufferViews: views, buffers: [{ byteLength: (at + 7) & ~7 }],
		extensions: { EXT_structural_metadata: { schema: { id: "bldgedit", classes: { building: { properties: {
			id: { type: "STRING", description: "タイルの中の番号（層|並び）" }, kind: { type: "STRING", description: "building か、建物以外の層の名前" }, lod: { type: "SCALAR", componentType: "UINT8", noData: NO_LOD, description: "建物の形の LoD" }, ground: { type: "SCALAR", componentType: "FLOAT32", description: "足元の標高（m）" }, height: { type: "SCALAR", componentType: "FLOAT32", description: "足元から一番上まで（m）" } } } } }, propertyTables: [table] } },
	}));
	const jl = (json.length + 7) & ~7, bl = (at + 7) & ~7, js = jl % 8 === 4 ? jl : jl + 4, out = new Uint8Array(28 + js + bl), v = new DataView(out.buffer);   // 中身の頭も 8 の倍数に（属性の表の決まり）
	for (const [k, x] of [[0, 0x46546c67], [4, 2], [8, out.length], [12, js], [16, 0x4e4f534a], [20 + js, bl], [24 + js, 0x004e4942]]) v.setUint32(k, x, true);
	out.fill(0x20, 20, 20 + js); out.set(json, 20); for (const c of chunks) out.set(c.b, 28 + js + c.at); return { bytes: out, box };
}
