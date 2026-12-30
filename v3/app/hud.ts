// 頁の計器：右下の出典と、左下のスケールと、設定の画面に入る星の並び。
import { make } from "../kit/make.ts";
import type { Say } from "../kit/say.ts";
import type { Credit } from "../src/globe.ts";

/** 目録の文は他人の物＝HTML としては読まず、https の行き先だけをリンクにする */
const link = (text: string, href?: string): Node | string =>
	href && /^https:\/\//.test(href) ? make("a", { href, target: "_blank", rel: "noopener", textContent: text }) : text;
/** 文の中の https の URL をリンクにする */
export const linked = (text: string): (Node | string)[] =>
	text.split(/(https:\/\/[\w\-.~:/?#@!$&*+,;=%]+)/).map((s, i) => (i % 2 ? link(s, s) : s));
/** V3 のロゴ D（EqualTiles の升目の球）。16px で読めるよう、favicon の絵を線だけに直した物 */
const LOGO = `<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46"/><path d="M82 50L50 20M84 20L77 14L68 9L59 6L50 5M82 50L87 42L89 34L88 27L84 20M50 20L50 5M16 20L23 14L32 9L41 6L50 5M18 50L13 42L11 34L12 27L16 20M18 50L50 20M50 80L18 50M50 80L82 50M84 80L88 73L89 66L87 58L82 50M16 80L12 73L11 66L13 58L18 50M50 95L50 80M50 95L59 94L68 91L77 86L84 80M50 95L41 94L32 91L23 86L16 80"/></svg>`,
	YEARS = "© 2026–2027 ";

/** 出典：いつも出すのは 1 行の銘だけ。「データ一覧」を押すと、出典の全文の札が上に開く（v2 の #attr と同じ形） */
export function showCredit(el: HTMLElement, list: Credit[], t: Say): void {
	const from = t("Source:"),
		say = {
			more: t("Data sources"),
			close: t("Close"),
			from: from.endsWith("：") ? from : from + " ",
			note: t("(processed from each source)") + " ",
		};
	const body = make("div", {}, say.from),
		shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: say.close }),
		full = make("div", { id: "sources", hidden: true }, shut, body);
	list.forEach((c, i) =>
		body.append(i ? " · " : "", link(c.text, c.href), ...(c.licence ? [" (", link(t("licence"), c.licence), ")"] : [])),
	);
	body.append(make("br"), say.note, YEARS, link("Kenji Yoshida", "https://www.ortho-earth.com/docs/introduction.html"));
	const brand = link("ortho-earth", "https://www.ortho-earth.com/") as HTMLAnchorElement;
	brand.className = "brand";
	brand.insertAdjacentHTML("afterbegin", LOGO);
	const more = make("button", { type: "button", className: "more", textContent: say.more, ariaExpanded: "false" });
	more.setAttribute("aria-controls", "sources");
	const open = (on: boolean): void => {
		full.hidden = !on;
		more.ariaExpanded = String(on);
	};
	more.onclick = () => open(!!full.hidden);
	shut.onclick = () => {
		open(false);
		more.focus();
	};
	el.onkeydown = (e) => {
		if (e.key === "Escape" && !full.hidden) {
			e.preventDefault();
			open(false);
			more.focus();
		}
	};
	el.replaceChildren(full, make("div", { className: "bar" }, YEARS, brand, more));
}

/** スケールの長さ：max 画素に収まる、一番長い 1・2・5 の並び → [m, 画素, 目盛りの分け方] */
export function scaleLength(metres: number, max: number): { length: number; px: number; parts: number } {
	const step = 10 ** Math.floor(Math.log10(metres * max)),
		k = [5, 2, 1].find((k) => k * step <= metres * max * (1 + 1e-9)) ?? 1;
	return { length: k * step, px: (k * step) / metres, parts: k === 5 ? 5 : 4 };
}
/** 細い物差し：白と墨の交互の目盛りと、右端の距離・左端に zoom */
export function showScale(el: HTMLElement, metres: number, zoom: number): void {
	const { length, px, parts } = scaleLength(metres, innerWidth < 480 ? 90 : 130),
		km = length >= 1000;
	if (!el.firstChild) el.append(make("span"), make("i"), make("b"));
	const [text, bar, z] = el.children as unknown as HTMLElement[];
	z.textContent = `z ${zoom.toFixed(1)}`;
	text.replaceChildren(
		String(km ? length / 1000 : length).replace(/\B(?=(\d{3})+(?!\d))/g, ","),
		make("small", { textContent: km ? "km" : "m" }),
	);
	bar.style.width = px.toFixed(1) + "px";
	bar.style.setProperty("--part", 200 / parts + "%");
}

/** 太陽系の並び：太陽から近い順。押すとその星へ飛ぶ */
const LINE = ["sun", "mercury", "venus", "earth", "moon", "mars", "jupiter", "saturn", "uranus", "neptune", "pluto"];
export function buildBodies(el: HTMLElement, names: Record<string, string>, go: (id: string) => void): (now: string) => void {
	const all = LINE.map((id) => {
		const b = make("button", { type: "button", textContent: names[id] ?? id });
		b.onclick = () => go(id);
		return b;
	});
	el.replaceChildren(...all);
	return (now) =>
		all.forEach((b, i) => {
			b.ariaCurrent = String(LINE[i] === now);
		});
}
