// 頁の計器：右下の出典と、左下のスケール。と、宇宙から見る時の上の欄（星の並び・表と裏・日時・太陽光）。
import type { Credit, Globe } from "../src/globe.ts";

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, set: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] => { const e = Object.assign(document.createElement(tag), set); e.append(...kids); return e; };
/** 目録の文は他人の物＝HTML としては読まず、https の行き先だけをリンクにする */
const link = (text: string, href?: string): Node | string => href && /^https:\/\//.test(href) ? make("a", { href, target: "_blank", rel: "noopener", textContent: text }) : text;
const LOGO = `<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="45"/><ellipse cx="50" cy="50" rx="25" ry="45"/><path d="M11 28H88M11 72H88M50 5V95M5 50H95"/></svg>`;

/** 出典：いつも出すのは 1 行の銘だけ。「データ一覧」を押すと、出典の全文の札が上に開く（v2 の #attr と同じ形） */
export function showCredit(el: HTMLElement, list: Credit[], ja: boolean): void {
	const say = ja ? { more: "データ一覧", close: "閉じる", from: "出典：", note: "（各データを加工して作成）" } : { more: "Data sources", close: "Close", from: "Source: ", note: "(processed from each source) " };
	const body = make("div", {}, say.from), shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: say.close }), full = make("div", { id: "sources", hidden: true }, shut, body);
	list.forEach((c, i) => body.append(i ? " · " : "", link(c.text, c.href), ...c.licence ? [" (", link(ja ? "ライセンス" : "licence", c.licence), ")"] : []));
	body.append(make("br"), say.note, "© 2026 ", link("Kenji Yoshida", "https://www.ortho-earth.com/docs/introduction.html"));
	const brand = link("ortho-earth", "https://www.ortho-earth.com/") as HTMLAnchorElement; brand.className = "brand"; brand.insertAdjacentHTML("afterbegin", LOGO);
	const more = make("button", { type: "button", className: "more", textContent: say.more, ariaExpanded: "false" });
	more.setAttribute("aria-controls", "sources");
	const open = (on: boolean): void => { full.hidden = !on; more.ariaExpanded = String(on); };
	more.onclick = () => open(!!full.hidden); shut.onclick = () => { open(false); more.focus(); };
	el.onkeydown = e => { if (e.key === "Escape" && !full.hidden) { open(false); more.focus(); } };
	el.replaceChildren(full, make("div", { className: "bar" }, "© 2026 ", brand, more));
}

/** スケールの長さ：max 画素に収まる、一番長い 1・2・5 の並び → [m, 画素, 目盛りの分け方] */
export function scaleLength(metres: number, max: number): { length: number; px: number; parts: number } {
	const step = 10 ** Math.floor(Math.log10(metres * max)), k = [5, 2, 1].find(k => k * step <= metres * max * (1 + 1e-9)) ?? 1;
	return { length: k * step, px: k * step / metres, parts: k === 5 ? 5 : 4 };
}
/** 細い物差し：白と墨の交互の目盛りと、右端の距離 */
export function showScale(el: HTMLElement, metres: number): void {
	const { length, px, parts } = scaleLength(metres, innerWidth < 480 ? 90 : 130), km = length >= 1000;
	if (!el.firstChild) el.append(make("span"), make("i"));
	const [text, bar] = el.children as unknown as [HTMLElement, HTMLElement];
	text.replaceChildren(String(km ? length / 1000 : length).replace(/\B(?=(\d{3})+(?!\d))/g, ","), make("small", { textContent: km ? "km" : "m" }));
	bar.style.width = px.toFixed(1) + "px"; bar.style.setProperty("--part", 200 / parts + "%");
}

/** 太陽系の並び：太陽から近い順。押すとその星へ飛ぶ */
const LINE = ["sun", "mercury", "venus", "earth", "moon", "mars", "jupiter", "saturn", "uranus", "neptune", "pluto"], INNER = new Set(["mercury", "venus"]);
export function buildBodies(el: HTMLElement, names: Record<string, string>, go: (id: string) => void): (now: string) => void {
	const all = LINE.map(id => { const b = make("button", { type: "button", textContent: names[id] ?? id }); b.onclick = () => go(id); return b; }); el.replaceChildren(...all);
	return now => all.forEach((b, i) => { b.ariaCurrent = String(LINE[i] === now); });
}
/** 表・裏・日時・今・太陽光（v2 の月・惑星の頁と同じ並び）。words＝英語 → その言語（無ければ英語のまま） */
export function buildSky(el: HTMLElement, globe: Globe, words: Record<string, string>, lang: string): () => void {
	const t = (s: string) => words[s] ?? s, pad = (n: number) => String(n).padStart(2, "0"), label = t("Year, month, day, hour, minute (local time)"); el.dir = /^(ar|fa|he|ur)$/.test(lang) ? "rtl" : "ltr";
	const front = make("button", { type: "button", className: "side" }), back = make("button", { type: "button", className: "side", textContent: t("Far side") }), sun = make("button", { type: "button" }), figures = make("button", { type: "button", textContent: t("Constellations"), title: t("Show / hide constellations and Messier objects") }), zone = make("small");
	const when = make("input", { type: "datetime-local", step: "60", min: "1800-01-01T00:00", max: "2049-12-31T23:59", title: label, ariaLabel: label }), now = make("button", { type: "button", textContent: t("Now"), title: t("Back to the current time (follows real time)") });
	let editing = false, wait: ReturnType<typeof setTimeout> | undefined;
	const show = (): void => {
		const d = new Date(globe.time), { body } = globe;
		if (!editing) when.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
		zone.textContent = new Intl.DateTimeFormat(lang, { timeZoneName: "short" }).formatToParts(d).find(p => p.type === "timeZoneName")?.value ?? "";
		now.ariaPressed = String(globe.live); figures.ariaPressed = String(globe.figures); sun.ariaPressed = String(globe.light); sun.textContent = t(globe.light ? "Sunlight ON" : "Sunlight OFF");
		sun.title = t(body === "moon" ? "Real sunlight + earthshine on/off (off = evenly lit everywhere)" : "Real sunlight on/off (off = evenly lit everywhere)");
		front.textContent = t(body === "moon" ? "Near side" : INNER.has(body) ? "Earth side" : "Day side"); front.hidden = back.hidden = sun.hidden = body === "sun";
	};
	const apply = (): void => { const v = new Date(when.value).getTime(); if (Number.isFinite(v) && v !== globe.time) globe.setTime(v); };
	front.onclick = () => void globe.showFace(); back.onclick = () => void globe.showFace(true); sun.onclick = () => globe.setLight(!globe.light); figures.onclick = () => globe.setFigures(!globe.figures);
	when.onfocus = () => { editing = true; }; when.onblur = () => { editing = false; show(); };
	when.oninput = () => { clearTimeout(wait); wait = setTimeout(apply, 300); }; when.onchange = () => { clearTimeout(wait); apply(); };
	now.onclick = () => { editing = false; globe.setTime(null); };
	el.replaceChildren(front, back, when, zone, now, sun, figures); setInterval(() => { if (globe.live && !document.hidden) show(); }, 30e3); show();
	return show;
}
