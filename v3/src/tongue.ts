// 名前をどの言語で見せるか。地名（labels.ts）と線の名前（streets.ts）が同じ決まりを使う。
// その言語の名前（束の name:<言語>・言語ごとの表＝words.ts）→ 土地の名前（その言語の文字で書かれていれば、そのまま）→ 英語 → 土地の名前。
import type { Words } from "./words.ts";

/** ラテン文字でない言語の文字 */
const SCRIPTS: Record<string, string> = {
	ja: "Han Hiragana Katakana",
	zh: "Han",
	ko: "Hangul",
	el: "Greek",
	he: "Hebrew",
	th: "Thai",
	bn: "Bengali",
};
for (const [s, l] of [
	["Cyrillic", "ru uk be bg sr mk kk ky mn"],
	["Arabic", "ar fa ur"],
	["Devanagari", "hi mr ne"],
])
	for (const k of l.split(" ")) SCRIPTS[k] = s;
const tests = new Map<string, RegExp>();
/** その言語の人が読める字か。初めの字で決める（数字や記号だけの名前は、誰でも読める） */
export function readable(name: string, lang: string): boolean {
	const c = /\p{L}/u.exec(name)?.[0],
		s = SCRIPTS[lang] ?? "Latin";
	let r = tests.get(s);
	if (!r) tests.set(s, (r = new RegExp(`[${s.replace(/\w+/g, "\\p{Script=$&}").replace(/ /g, "")}]`, "u")));
	return !c || r.test(c);
}
/** 見せる名前。lang＝"local" はいつも土地の名前 */
export function say(names: Readonly<Record<string, unknown>>, lang: string, words?: Words | null): string {
	const text = (k: string): string => (names[k] as string | undefined) ?? "",
		local = text("name"),
		q = text("wikidata");
	if (lang === "local") return local;
	return (
		text("name:" + lang) ||
		(words && Object.hasOwn(words, q) && words[q]) ||
		(local && readable(local, lang) ? local : text("name:en") || local)
	);
}
