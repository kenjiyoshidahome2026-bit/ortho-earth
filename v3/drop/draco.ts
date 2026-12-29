// Draco で縮めた三角形を解く。復号器（wasm）は、Draco の入った模型を初めて開いた時にだけ読む。
import make from "draco3dgltf/draco_decoder_gltf_nodejs.js";
import wasm from "draco3dgltf/draco_decoder_gltf.wasm?url";

export interface Loose { count: number; indices: Uint32Array; attributes: Record<string, Float32Array> }
/** ids＝属性の名前 → Draco の中の番号 */
export type Undraco = (b: Uint8Array, ids: Record<string, number>) => Loose;
let ready: Promise<Undraco> | null = null;
export const draco = (): Promise<Undraco> => ready ??= (async (): Promise<Undraco> => {
	const r = await fetch(wasm); if (!r.ok) throw new Error(`HTTP ${r.status}`); const m = await make({ wasmBinary: await r.arrayBuffer() });
	return (b, ids) => {
		const d = new m.Decoder(), mesh = new m.Mesh(), buf = new m.DecoderBuffer();
		try {
			buf.Init(b, b.length); const s = d.DecodeBufferToMesh(buf, mesh); if (!s.ok()) throw new Error(`Draco: ${s.error_msg()}`); const count = mesh.num_points(), n = mesh.num_faces() * 3, attributes: Loose["attributes"] = {};
			const take = <T extends Float32Array | Uint32Array>(k: number, heap: string, make: new (b: ArrayBuffer) => T, get: (at: number, bytes: number) => boolean): T => { const at = m._malloc(k * 4); try { if (!get(at, k * 4)) throw new Error("Draco"); return new make(m[heap].buffer.slice(at, at + k * 4)); } finally { m._free(at); } };
			const indices = take(n, "HEAPU32", Uint32Array, (at, bytes) => d.GetTrianglesUInt32Array(mesh, bytes, at));
			for (const [name, id] of Object.entries(ids)) if (/^(POSITION|NORMAL|TEXCOORD_\d|COLOR_0)$/.test(name)) { const a = d.GetAttributeByUniqueId(mesh, id); attributes[name] = take(count * a.num_components(), "HEAPF32", Float32Array, (at, bytes) => d.GetAttributeDataArrayForAllPoints(mesh, a, m.DT_FLOAT32, bytes, at)); }
			return { count, indices, attributes };
		} finally { m.destroy(buf); m.destroy(mesh); m.destroy(d); }
	};
})().catch(e => { ready = null; throw e; });
