// 頁の言葉と URL。地球儀を読まずに使える（地図を後から開く頁のため、page.ts と分けてある）。
import { asset } from "../src/home.ts";

export type Words = (text: string, ...fill: (string | number)[]) => string;
const q = new URLSearchParams(location.search);
export const lang = (q.get("lang") ?? navigator.language).split("-")[0].toLowerCase();
/** public/pages/<file> の言葉の表（言語 → 英語 → 訳。名前に {lang} が在れば、その言語だけの表）を読む。無い言葉は英語のまま。to＝頁が 1 つの言語だけの時の、その言語 */
export async function wordsIn(file: string | null, to = lang): Promise<Words> {
	const own = !!file?.includes("{lang}"),
		all: Record<string, never> =
			!file || to === "en"
				? {}
				: await fetch(asset(`pages/${file.replace("{lang}", to)}`))
						.then((r) => (r.ok ? r.json() : {}))
						.catch(() => ({})),
		l: Record<string, string> = (own ? all : all[to]) ?? {};
	// 訳の無い言葉は英語の鍵のまま出す（" ##…" は同じ綴りを分ける印なので落とす）
	return (text, ...fill) => (l[text] ?? text.replace(/ ?##.*$/, "")).replace(/\$(\d)/g, (_, i: string) => String(fill[+i - 1] ?? ""));
}
/** URL の ? を書き換える（null＝消す） */
export const share = (set: Record<string, string | null>): void => {
	const u = new URL(location.href);
	for (const [k, v] of Object.entries(set)) v === null ? u.searchParams.delete(k) : u.searchParams.set(k, v);
	history.replaceState(null, "", u);
};
