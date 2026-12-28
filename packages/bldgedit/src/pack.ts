// 編集の記録を 1 つのファイルにまとめる（公開版のブラウザと手元の版の間で移す・控えに取る）。依存は fflate だけ・ブラウザと Node の両方で動く。
//   中身（gzip）＝ "OESTUDIO"・頭の長さ（u32 LE）・頭（JSON）・LoD3 の GLB を頭の順に続けた物。
//   zip にしない訳：Safari は落とした zip を勝手に開いてしまい、読み込むファイルが無くなる。
import { gunzipSync, gzipSync } from "fflate";
import { checkEdits, hasEdits } from "./edits.ts";
import type { TileEdits } from "./edits.ts";

export const PACK_EXT = ".oestudio";
const MAGIC = "OESTUDIO", VERSION = 1, HEAD = MAGIC.length + 4;
interface Head { version: number; made: string; cells: TileEdits[]; glbs: { sha: string; bytes: number }[] }
export interface EditPack { /** 書き出した時刻（ISO） */ made: string; cells: TileEdits[]; /** 名前（sha256 の頭 16 桁）→ GLB */ glbs: Map<string, Uint8Array> }

/** 編集が指している GLB の名前 */
export const glbShas = (cells: readonly TileEdits[]): string[] => [...new Set(cells.flatMap(e => Object.values(e.items).flatMap(i => i.mesh && i.glb ? [i.glb.sha] : [])))];
const sha16 = async (b: Uint8Array): Promise<string> => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>))].slice(0, 8).map(x => x.toString(16).padStart(2, "0")).join("");

export function packEdits(p: EditPack): Uint8Array<ArrayBuffer> {
	const glbs = glbShas(p.cells).map(sha => { const b = p.glbs.get(sha); if (!b) throw new Error(`LoD3 の GLB ${sha} が無い`); return { sha, b }; });
	const head = new TextEncoder().encode(JSON.stringify({ version: VERSION, made: p.made, cells: p.cells, glbs: glbs.map(g => ({ sha: g.sha, bytes: g.b.length })) } satisfies Head));
	const out = new Uint8Array(HEAD + head.length + glbs.reduce((n, g) => n + g.b.length, 0)); out.set(new TextEncoder().encode(MAGIC)); new DataView(out.buffer).setUint32(MAGIC.length, head.length, true); out.set(head, HEAD);
	let at = HEAD + head.length; for (const g of glbs) { out.set(g.b, at); at += g.b.length; } return gzipSync(out) as Uint8Array<ArrayBuffer>;
}

/** 読んで、記録の形と GLB の中身まで確かめる。悪ければ訳を投げる */
export async function unpackEdits(file: Uint8Array): Promise<EditPack> {
	const no = (s: string): never => { throw new Error(s); }, broken = "ファイルが途中で切れているか、壊れています。";
	if (file[0] !== 0x1f || file[1] !== 0x8b) no("Studio の編集のファイルではありません。");
	let b: Uint8Array; try { b = gunzipSync(file); } catch { return no(broken); }
	if (b.length < HEAD || new TextDecoder().decode(b.subarray(0, MAGIC.length)) !== MAGIC) no("Studio の編集のファイルではありません。");
	const end = HEAD + new DataView(b.buffer, b.byteOffset).getUint32(MAGIC.length, true); if (end > b.length) no(broken);
	let head: Head; try { head = JSON.parse(new TextDecoder().decode(b.subarray(HEAD, end))) as Head; } catch { return no(broken); }
	if (head.version > VERSION) no("新しい版の Studio で書き出したファイルです。この Studio を新しくしてください。");
	if (head.version !== VERSION || !Array.isArray(head.cells) || !Array.isArray(head.glbs)) no(broken);
	const cells = head.cells.map(checkEdits).filter(hasEdits), glbs = new Map<string, Uint8Array>(); if (new Set(cells.map(e => e.npix)).size !== cells.length) no(broken);
	let at = end; for (const g of head.glbs) { const x = b.slice(at, at += g.bytes); if (x.length !== g.bytes || await sha16(x) !== g.sha) no(broken); glbs.set(g.sha, x); }
	for (const s of glbShas(cells)) if (!glbs.has(s)) no(broken); return { made: String(head.made), cells, glbs };
}
