// Wikipedia：記事の冒頭を取り、記事を頁の上の枠で読む。頁は COEP credentialless なので、枠も credentialless に対応したブラウザ（Chrome・Edge）だけ。ほかは別のタブで開く。
import { make } from "../kit/make.ts";

export type Titles = Record<string, string | undefined>;
/** 自分の言語 → 英語 → 日本語の順で、最初に在る記事 */
export const articleOf = (titles: Titles | undefined, lang: string): { lang: string; title: string } | null => {
	for (const l of [lang, "en", "ja"]) if (titles && Object.hasOwn(titles, l) && titles[l]) return { lang: l, title: titles[l] };
	return null;
};
const path = (title: string): string => encodeURIComponent(title.trim().replaceAll(" ", "_"));
/** 言語は URL の ?lang= から来るので、ホストの名前に入れる前に、文字を確かめる */
export const articleUrl = ({ lang, title }: { lang: string; title: string }, mobile = false): string =>
	`https://${/^[a-z]{2,3}$/.test(lang) ? lang : "en"}${mobile ? ".m" : ""}.wikipedia.org/wiki/${path(title)}`;
const read = new Map<string, Promise<string>>();
/** 記事の冒頭。取れなければ空 */
export function summaryOf(a: { lang: string; title: string }): Promise<string> {
	const url = `https://${a.lang}.wikipedia.org/api/rest_v1/page/summary/${path(a.title)}`;
	let p = read.get(url);
	if (!p) {
		p = fetch(url, { credentials: "omit" })
			.then((r) => (r.ok ? r.json() : {}))
			.then((j: { extract?: string }) => j.extract ?? "")
			.catch(() => "");
		read.set(url, p);
		void p.then((s) => s || read.delete(url));
	}
	return p;
}
/** 記事の枠。link＝枠で開くリンクを作る */
export function buildReader(words: { tab: string; close: string }): {
	link(text: string, a: { lang: string; title: string }): HTMLAnchorElement;
	close(): boolean;
} {
	const can = "credentialless" in HTMLIFrameElement.prototype,
		title = make("b"),
		tab = make("a", { target: "_blank", rel: "noopener", textContent: "↗", title: words.tab }),
		shut = make("button", { type: "button", textContent: "×", ariaLabel: words.close }),
		frame = make("iframe", { title: "Wikipedia", referrerPolicy: "no-referrer" }),
		el = make("section", { id: "reader", hidden: true }, make("header", {}, title, tab, shut), frame);
	frame.setAttribute("credentialless", "");
	document.body.append(el);
	const close = (): boolean => {
		if (el.hidden) return false;
		el.hidden = true;
		frame.src = "about:blank";
		return true;
	};
	shut.onclick = close;
	return {
		close,
		link(text, a) {
			const l = make("a", { href: articleUrl(a), target: "_blank", rel: "noopener", textContent: text });
			l.onclick = (e) => {
				if (!can || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
				e.preventDefault();
				title.textContent = a.title;
				tab.href = l.href;
				frame.src = articleUrl(a, true);
				el.hidden = false;
			};
			return l;
		},
	};
}
