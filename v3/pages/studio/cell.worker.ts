// 升の建物を読む worker。束の読み方は本体と同じ（src/data.ts）。最後に読んだ升だけを持つ。
import { Data } from "../../src/data.ts";
import type { SourceNote, Sources } from "../../src/globe.ts";
import type { V3 } from "../../src/math.ts";
import { Cell } from "./cell.ts";
import type { CellModel, Found } from "./cell.ts";
import type { Kind } from "./lod.ts";

export interface Read extends Partial<CellModel> {
	sources: Record<string, SourceNote>;
	attribution: string[];
}
export type Ask =
	| { id: number; open: Sources }
	| { id: number; order: number; npix: number }
	| { id: number; eye: V3; dir: V3; far: number; hidden: Kind[] };
let data: Promise<Data> | null = null,
	cell: Cell | null = null,
	last = 0;
async function answer(q: Ask): Promise<Read | Found | null> {
	if ("open" in q) {
		data = (async () => {
			// 要るのは建物と標高だけ
			const d = new Data({ map: [], places: null, dem: q.open.dem, buildings: q.open.buildings });
			await d.open();
			return d;
		})();
		await data;
		return null;
	}
	if ("eye" in q) return cell?.pick(q.eye, q.dir, q.far, q.hidden) ?? null;
	last = q.id;
	cell = null;
	const d = await data!,
		{ sources, attribution, problems, order } = await d.houses();
	if (order < 0) throw new Error(problems.join("; ") || "no buildings");
	const read = await Cell.read(d, q.order, q.npix);
	if (last === q.id) cell = read;
	return { sources: sources as Record<string, SourceNote>, attribution, ...read?.build() };
}
onmessage = async ({ data: q }: MessageEvent<Ask>): Promise<void> => {
	try {
		const out = await answer(q),
			models = !out ? [] : "model" in out ? [out.model] : (out.models ?? []);
		postMessage({ id: q.id, out }, { transfer: models.flatMap((m) => (m ? [m.vertices, m.indices.buffer as ArrayBuffer] : [])) });
	} catch (e) {
		postMessage({ id: q.id, error: (e as Error).message });
	}
};
