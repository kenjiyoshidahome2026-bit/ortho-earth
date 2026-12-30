// 道具（kit/）の文言。英語 → その言語の表 public/kit.json は、初めて使う時に読む（元は v2 の訳。tools/make-kit.mjs が作る）
import { asset } from "../src/home.ts";
export type Words = (text: string, ...fill: (string | number)[]) => string;
let table: Promise<Record<string, Record<string, string>>> | undefined;
export async function wordsOf(lang: string): Promise<Words> {
	const l =
		lang === "en"
			? {}
			: ((
					await (table ??= fetch(asset("kit.json")).then((r) => r.json())).catch(() => {
						table = undefined;
						return {} as Record<string, Record<string, string>>;
					})
				)[lang] ?? {});
	return (text, ...fill) => (l[text] ?? text).replace(/\$(\d)/g, (_: string, i: string) => String(fill[+i - 1] ?? ""));
}
