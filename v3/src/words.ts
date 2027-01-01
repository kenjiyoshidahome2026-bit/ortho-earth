// 言語ごとの地名の表（wikidata の番号 → 名前）。使う時に読む。
// 表（tools/make-place-words.mjs が作る）は、tongue.ts の決まりだけでは出ない名前しか持たない＝表が無くても、読めない字にはなりにくい。

/** 表の在る言語。他は、出どころ（OSM）に名前が少なく、決まりだけの時とほとんど変わらない */
export const WORDED: ReadonlySet<string> = new Set("ru zh ko ja uk ar fa de el hi fr ur pl vi he".split(" "));
export type Words = Readonly<Record<string, string>>;
/** 表を読む。無い言語は null、読めなければ投げる */
export async function loadWords(base: string, lang: string): Promise<Words | null> {
	if (!WORDED.has(lang)) return null;
	const r = await fetch(`${base}${lang}.json`);
	if (!r.ok) throw new Error(`HTTP ${r.status} for ${lang}.json`);
	const b = new Uint8Array(await r.arrayBuffer()); // 置き場は gzip のまま返すことがある
	return new Response(
		b[0] === 0x1f && b[1] === 0x8b ? new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip")) : b,
	).json() as Promise<Words>;
}
