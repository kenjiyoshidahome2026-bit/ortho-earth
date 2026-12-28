// 編集の記録をファイルで運ぶ：公開版（ブラウザの中）と手元の版の間・ほかの端末との間。画面は main.ts
import { PACK_EXT, editCount, glbShas, hasEdits, packEdits, unpackEdits } from "@ortho-earth/bldgedit";
import type { EditPack, TileEdits } from "@ortho-earth/bldgedit";
import * as api from "./api.ts";

/** ok＝そのまま入る・same＝もう同じ物がある・clash＝ここにも別の編集がある・moved＝編集の後に置き場のタイルが変わった・back＝前の版に戻す用意（公開版では扱えない）・order＝升の段が違う */
export type Fit = "ok" | "same" | "clash" | "moved" | "back" | "order";
export interface Arrival { edits: TileEdits; count: number; fit: Fit; /** ここにある編集の数（clash） */ mine: number }

/** 全部の升の編集を 1 つのファイルに */
export async function pack(cells: readonly number[], log: (s: string) => void): Promise<{ bytes: Uint8Array<ArrayBuffer>; name: string }> {
	const list: TileEdits[] = []; for (const n of cells) { const e = await api.getEdits(n); if (e && hasEdits(e)) list.push(e); } if (!list.length) throw new Error("書き出す編集がありません。");
	const glbs = new Map<string, Uint8Array>(), shas = glbShas(list); for (const s of shas) { log(`LoD3 の GLB を集めています（${glbs.size + 1}／${shas.length}）…`); glbs.set(s, await api.getGlb(s)); }
	const now = new Date(), two = (n: number): string => String(n).padStart(2, "0"); return { bytes: packEdits({ made: now.toISOString(), cells: list, glbs }), name: `studio-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}-${list.length}cells${PACK_EXT}` };
}
/** キーの並びの違いは、違いと数えない */
const flat = (x: unknown): string => JSON.stringify(x, (_k, v: unknown) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);
/** ファイルを読み、升ごとに、ここへ入れられるかを見る */
export async function inspect(file: Uint8Array, order: number, log: (s: string) => void): Promise<{ pack: EditPack; list: Arrival[] }> {
	const p = await unpackEdits(file), list: Arrival[] = []; if (!p.cells.length) throw new Error("このファイルには編集が入っていません。");
	for (const [i, e] of p.cells.entries()) {
		log(`いまの升と突き合わせています（${i + 1}／${p.cells.length}）…`); let fit: Fit = "ok", mine = 0;
		if (e.order !== order) fit = "order"; else if (e.restore && __STUDIO_WEB__) fit = "back"; else if (await api.tileSha(e.npix) !== e.sha) fit = "moved";
		else { const m = await api.getEdits(e.npix); if (m && hasEdits(m)) { mine = editCount(m); fit = flat(m) === flat(e) ? "same" : "clash"; } } list.push({ edits: e, count: editCount(e), fit, mine });
	}
	return { pack: p, list };
}
/** 選んだ升を入れる。GLB を先に置く＝途中で止まっても、指す先の無い記録を残さない */
export async function accept(p: EditPack, chosen: readonly TileEdits[]): Promise<void> {
	for (const s of glbShas(chosen)) { const r = await api.putGlb(p.glbs.get(s)!); if (r.sha !== s) throw new Error("GLB の中身が変わりました。"); }
	for (const e of chosen) await api.saveEdits(e);
}
