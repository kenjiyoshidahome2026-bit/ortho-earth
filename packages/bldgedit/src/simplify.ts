// 三角形を減らす（形のずれ error m まで）。読み込んだ細かいモデルをタイルに合う重さにする
import { MeshoptSimplifier } from "meshoptimizer";
import { weldMesh } from "./mesh.ts";
import type { EditMesh } from "./mesh.ts";

export async function simplifyMesh(m0: EditMesh, error: number): Promise<EditMesh> {
	await MeshoptSimplifier.ready; const m = weldMesh(m0), [idx] = MeshoptSimplifier.simplify(Uint32Array.from(m.t), Float32Array.from(m.p), 3, 0, error, ["ErrorAbsolute"]);
	return idx.length ? weldMesh({ ...m, t: Array.from(idx) }) : m;
}
