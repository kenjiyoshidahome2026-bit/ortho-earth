// 建物の束のタイル（MLT・層 buildings＝足形、buildings3d＝立体）↔ 編集する形。
// 番号（id）＝"層|地物の番号"＝そのタイルのバイト列の中の並び＝同じバイト列にだけ通じる（保存の時に sha256 で確かめる）。
import type { MltTile, MltFeature } from "@ortho-earth/tile-formats/decode";
import type { MltMesh } from "@ortho-earth/tile-formats/mlt-mesh";
import { simplifyFlat } from "@ortho-earth/tile-formats/mesh-tidy";
import { tileFrame } from "./frame.ts";
import type { TileFrame } from "./frame.ts";
import { classifyMesh } from "./lod.ts";
import type { LodInfo } from "./lod.ts";
import { cleanRing, orientMesh, ringArea, weldMesh } from "./mesh.ts";
import type { EditMesh, Rings } from "./mesh.ts";
import { buildBox } from "./roof.ts";
import { readTrees, TREE_LAYER } from "./trees.ts";
import type { TileTree } from "./trees.ts";

export const FLAT_LAYER = "buildings", MESH_LAYER = "buildings3d", MESH_EXTENT = 16384, Z_UNIT = 0.01;
/** 高さの属性が無い足形を立てる高さ（地図の描き手の既定と同じ） */
export const DEFAULT_HEIGHT = 10;

export interface TileBuilding { id: string; layer: string; index: number; props: Record<string, unknown>; mesh: EditMesh; info: LodInfo; /** 足形（層 buildings だけ） */ rings?: Rings[] }
/** 建物以外の立体（橋など）。同じ立体の形式の層なら、名前を問わず読む。編集は edits.ts の editedStructures で当てる */
export interface TileStructure { id: string; layer: string; mesh: EditMesh }
export interface TileModel { frame: TileFrame; buildings: TileBuilding[]; structures: TileStructure[]; trees: TileTree[]; /** 読まない層の名前と地物の数 */ other: Record<string, number> }

const num = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) ? v : null;

/** 足形の地物の輪 → 多角形の列（外周ごと）。タイルの座標は面の x, y（右手系）＝MVT と同じ巻きの決まり（最初の輪が外周・同じ向き＝次の外周） */
function footprint(f: MltFeature, extent: number, fr: TileFrame): Rings[] {
	const c = f.geom.coords, out: Rings[] = []; let s = 0, sign = 0;
	for (const e of f.geom.ends) {
		const r: [number, number][] = []; for (let i = s; i + 1 < e; i += 2) r.push(fr.toLocal(c[i] / extent, c[i + 1] / extent)); s = e;
		const ring = cleanRing(r, 0.02), a = ringArea(ring); if (ring.length < 3 || Math.abs(a) < 0.1) continue;
		if (!sign) sign = Math.sign(a);
		if (Math.sign(a) === sign) out.push([a > 0 ? ring : ring.reverse()]); else out[out.length - 1].push(a < 0 ? ring : ring.reverse());
	}
	return out;
}

/** 解いたタイル（decodeMLT の返り）→ 建物の列 */
export function readBuildings(tile: MltTile, order: number, npix: number): TileModel {
	const frame = tileFrame(order, npix), buildings: TileBuilding[] = [], structures: TileStructure[] = [], other: Record<string, number> = {}; let trees: TileTree[] = [];
	const meshOf = (f: MltFeature, extent: number, ground: number): EditMesh => { const c = f.geom.coords, g = f.geom.mesh!, p: number[] = new Array(g.z.length * 3); for (let i = 0; i < g.z.length; i++) { const q = frame.toLocal(c[2 * i] / extent, c[2 * i + 1] / extent); p[3 * i] = q[0]; p[3 * i + 1] = q[1]; p[3 * i + 2] = g.z[i] * g.unit; } return { p, t: Array.from(g.tris), ground }; };
	for (const layer in tile) {
		const L = tile[layer];
		if (layer === TREE_LAYER) { trees = readTrees(L.features, L.extent, frame); continue; }
		if (layer !== FLAT_LAYER && layer !== MESH_LAYER) {
			L.features.forEach((f, i) => { if (f.geom.mesh) structures.push({ id: `${layer}|${i}`, layer, mesh: meshOf(f, L.extent, num(f.props.ground) ?? 0) }); else other[layer] = (other[layer] ?? 0) + 1; }); continue;
		}
		L.features.forEach((f, index) => {
			const id = `${layer}|${index}`, props = f.props, ground = num(props.ground) ?? 0, g = f.geom.mesh;
			if (g) {
				const mesh = meshOf(f, L.extent, ground); buildings.push({ id, layer, index, props, mesh, info: classifyMesh(mesh) });
			} else if (f.type === "Polygon") {
				const rings = footprint(f, L.extent, frame); if (!rings.length) return;
				const h = num(props.height) ?? DEFAULT_HEIGHT, z0 = num(props.min_height) ?? 0, mesh = buildBox(rings, Math.max(h, z0 + 0.1), ground, z0);
				buildings.push({ id, layer, index, props, mesh, rings, info: { ...classifyMesh(mesh), lod: 0 } });
			}
		});
	}
	return { frame, buildings, structures, trees, other };
}

/** 地面の高さを 1/128 m 刻みに（ずれは 4 mm まで＝z の刻み 1 cm より細かい）。float32 の下の桁が 0 になり、gzip がよく効く */
export const roundGround = (g: number): number => Math.round(g * 128) / 128;
/** 編集した形 → 束の中のメッシュ（整数の格子・巻きは外向き）。格子でつぶれて何も残らなければ null。
 *  flat＝平らな面・まっすぐな辺の途中にある余分な頂点を、格子へ丸める前に外す時のずれの上限（m・0＝外さない＝既定。東京の 20 升で 2% しか縮まず、面が最大 2 mm 動くので使わない） */
export function toTileMesh(m: EditMesh, frame: TileFrame, extent = MESH_EXTENT, flat = 0): MltMesh | null {
	const o = orientMesh(weldMesh(m)), s = flat ? simplifyFlat(o, flat) : o, w = s.t.length ? s : o, key = new Map<string, number>(), xy: number[] = [], z: number[] = [], tris: number[] = [];
	const map = Array.from({ length: w.p.length / 3 }, (_, i) => {
		const q = frame.toTile(w.p[3 * i], w.p[3 * i + 1]), x = Math.round(q[0] * extent), y = Math.round(q[1] * extent), h = Math.round(w.p[3 * i + 2] / Z_UNIT), k = `${x},${y},${h}`;
		let j = key.get(k); if (j === undefined) { key.set(k, j = z.length); xy.push(x, y); z.push(h); } return j;
	});
	for (let i = 0; i < w.t.length; i += 3) { const a = map[w.t[i]], b = map[w.t[i + 1]], c = map[w.t[i + 2]]; if (a !== b && b !== c && c !== a) tris.push(a, b, c); }
	return tris.length ? { xy: Int32Array.from(xy), z: Int32Array.from(z), tris: Uint32Array.from(tris) } : null;
}
