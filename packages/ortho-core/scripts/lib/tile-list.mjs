// タイルの一覧（Norder{k}/Dir{d}/Npix{n}.ext の相対パスの列）を index.json の外へ書く・読む（2026-12-07）。
// 全球の Overture の建物（1,815 万枚）で、一覧を index.json の 1 つの JSON 文字列に入れると Node の文字列の上限（約 512 MB）を超えて
// 焼き手が最後に落ちた。→ 一覧が大きい時は tiles.txt（1 行 1 枚）に流し書きし、index.json には tileList（ファイル名）と tiles（枚数）だけを書く。
// 小さい束は従来どおり index.json の tiles に配列で入れる（読む台本・検定が多い）。読む側は readTileList で両方を受ける。
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

export const TILE_LIST_FILE = "tiles.txt";
export const TILE_LIST_INLINE_MAX = 1_000_000;   // これを超えたら tiles.txt へ

// → index.json に混ぜる項目：{ tiles: [...] } か { tiles: <枚数>, tileList: "tiles.txt" }
export function writeTileList(dir, list, inlineMax = TILE_LIST_INLINE_MAX) {
	const file = path.join(dir, TILE_LIST_FILE);
	if (list.length <= inlineMax) { fs.rmSync(file, { force: true }); return { tiles: list }; }
	const fd = fs.openSync(file, "w");
	for (let i = 0; i < list.length; i += 65536) fs.writeSync(fd, list.slice(i, i + 65536).join("\n") + "\n");
	fs.closeSync(fd);
	return { tiles: list.length, tileList: TILE_LIST_FILE };
}

// index.json（読んだ物）と置き場 → 相対パスの配列
export async function readTileList(dir, idx) {
	if (Array.isArray(idx.tiles)) return idx.tiles;
	if (!idx.tileList) return [];
	const out = [];
	for await (const l of readline.createInterface({ input: fs.createReadStream(path.join(dir, idx.tileList)), crlfDelay: Infinity })) if (l) out.push(l);
	if (typeof idx.tiles === "number" && out.length !== idx.tiles) throw new Error(`${idx.tileList} の行数 ${out.length} が index.json の tiles ${idx.tiles} と合わない`);
	return out;
}
