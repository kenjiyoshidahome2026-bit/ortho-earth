// 地図の外枠と、ファイル・保存・上演の文言。英語 → その言語の表 public/words/<言語>.json を 1 つだけ読む。
// 使い方：頁の始めに await loadWords(lang)、後は sayIn(lang)。表の無い言語と、まだ読めていない間は、英語のまま。
import { asset } from "../src/home.ts";
export type Say = (text: string, ...fill: unknown[]) => string;
const tables = new Map<string, Record<string, string>>();
/** 読めなくても投げない（英語で続ける） */
export async function loadWords(lang: string): Promise<void> {
	if (tables.has(lang) || !/^[a-z]{2}$/.test(lang) || lang === "en") return;
	const table = await fetch(asset(`words/${lang}.json`))
		.then((r) => (r.ok ? r.json() : null))
		.catch(() => null);
	if (table) tables.set(lang, table);
}
/** {0}・{1}… に、渡した物を順に入れる */
export const sayIn =
	(lang: string): Say =>
	(text, ...fill) =>
		(tables.get(lang)?.[text] ?? text).replace(/\{(\d)\}/g, (all, i: string) => ((+i) in fill ? String(fill[+i]) : all));
