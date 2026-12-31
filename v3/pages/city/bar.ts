// 盤の見出しの並び：街の選び・検索・言語。検索は V3 の本体と同じ窓（app/search.ts）に、この街の台帳を足した物。
import { Finder } from "../../app/find.ts";
import type { Hit } from "../../app/find.ts";
import { Recent } from "../../app/recent.ts";
import { buildSearch } from "../../app/search.ts";
import { sayIn } from "../../kit/say.ts";
import { make } from "../../part/index.ts";
import type { Globe } from "../../part/index.ts";
import { asset } from "../../src/home.ts";
import { share } from "../words.ts";
import type { Twin } from "./twin.ts";

const LANGS = "en ar bn de el es fa fr he hi hu id it ja ko nl pl pt ru sv th tr uk ur vi zh".split(" "),
	svg = (d: string): string =>
		`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${d}</svg>`;
/** その言語での、その言語の名 */
const own = (l: string): string => new Intl.DisplayNames([l], { type: "language" }).of(l) ?? l;

/** 本体と同じ履歴から、地球の場所だけを見せる（他の星の履歴も、消さずに残す） */
const earthly = (all: Recent): Recent =>
	Object.create(all, {
		list: { get: () => all.list.filter((h) => !h.body) },
		add: { value: (h: Hit) => all.add(h) },
	});

export function buildBar(globe: Globe, lang: string, town: HTMLElement, twin: Twin): void {
	const say = sayIn(lang),
		find = make("button", {
			type: "button",
			className: "find",
			ariaExpanded: "false",
			innerHTML: svg('<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>'),
		}),
		box = make("div", { id: "search", hidden: true }),
		tongue = make(
			"select",
			{ ariaLabel: say("Change language"), title: say("Change language") },
			...LANGS.map((value) => make("option", { value, lang: value, textContent: own(value) })),
		),
		// 印の上に、透けた選びを重ねる
		wrap = make("span", {
			className: "lang",
			innerHTML: svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18"/>'),
		});
	wrap.append(tongue);
	tongue.value = LANGS.includes(lang) ? lang : "en";
	tongue.onchange = () => {
		share({ lang: tongue.value });
		location.reload();
	};
	document.querySelector(".oe-panel-fold")!.before(town, find, wrap);
	document.querySelector(".oe-panel-head")!.after(box);
	box.addEventListener("focusin", () => twin.stopTour());
	const finder = new Finder(lang, {});
	Object.assign(finder, { planets: async () => () => [] }); // 月や惑星の地名は探さない
	finder.saved = (q) => twin.find(q);
	find.disabled = true; // 言葉の表が届くまで（届く前に押しても、何も起きないため）
	void (lang === "en" ? Promise.resolve({}) : fetch(asset("sky/ui.json")).then((r) => r.json()))
		.then(
			(u: Record<string, Record<string, string>>) => u[lang] ?? {},
			() => ({}),
		)
		.then((words) => {
			buildSearch(find, box, globe, finder, earthly(new Recent()), words, () => find.focus({ preventScroll: true }));
			find.disabled = false;
		});
}
