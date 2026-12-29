// 設定の画面：Esc か右上のボタンで開き、もう一度 Esc で閉じる。表示の入り切りや数の設定は、地図の上には置かず、すべてここに足す。
import type { Globe } from "../src/globe.ts";
import { linked, make } from "./hud.ts";
import type { Recent } from "./recent.ts";

const MAC = /Mac/.test(navigator.platform), MOD = MAC ? "⌘" : "Ctrl", ARROWS = "← ↑ ↓ →";
/** 操作法：[手の動き, 起きる事]。割り当ては src/input.ts。字の無い物（キー）は訳さない */
const TOUCH: [string[], string][] = [[["drag"], "pan"], [["spread / pinch"], "zoom"], [["twist"], "rotate"], [["pull up / down"], "3D view"]];
const MOUSE: [string[], string][] = [[["drag"], "pan"], [["wheel"], "zoom"], [["double-click"], "zoom"], [[MOD, "wheel"], "rotate"], [["right drag"], "3D view"], [["Shift", "drag"], "zoom to the box"],
	[[ARROWS], "pan"], [["Shift", "↑ ↓"], "zoom"], [["Shift", "← →"], "rotate"], [[MOD, "↑ ↓"], "3D view"], [["N"], "North up, flat"], [["/"], "Search places and addresses"], [["Esc"], "Settings"]];
const INNER = new Set(["mercury", "venus"]);
/** words＝英語 → その言語（無ければ英語のまま）。戻り値＝閉じる */
export function buildSettings(button: HTMLElement, box: HTMLDialogElement, list: HTMLElement, help: HTMLElement, globe: Globe, recent: Recent, /** 衛星の絵の束が在る */ pictures: boolean, words: Record<string, string>, lang: string, back: () => void): () => void {
	const t = (s: string) => words[s] ?? s, pad = (n: number) => String(n).padStart(2, "0"), rtl = /^(ar|fa|he|ur)$/.test(lang);
	const row = (name: string, title: string, ...kids: Node[]) => make("div", { className: "row", title }, make("span", { textContent: t(name) }), ...kids);
	const toggle = (name: string, title: string, set: (on: boolean) => void): [HTMLElement, HTMLInputElement] => { const i = make("input", { type: "checkbox" }); i.setAttribute("role", "switch"); i.onchange = () => set(i.checked); return [make("label", { className: "row", title: t(title) }, make("span", { textContent: t(name) }), i), i]; };
	const label = t("Year, month, day, hour, minute (local time)"), when = make("input", { type: "datetime-local", step: "60", min: "1800-01-01T00:00", max: "2049-12-31T23:59", title: label, ariaLabel: label }), zone = make("small"), now = make("button", { type: "button", textContent: t("Now"), title: t("Back to the current time (follows real time)") });
	const [sunRow, sun] = toggle("Sunlight", "Real sunlight on/off (off = evenly lit everywhere)", on => globe.setLight(on)), [figuresRow, figures] = toggle("Constellations", "Show / hide constellations and Messier objects", on => globe.setFigures(on)), [satelliteRow, satellite] = toggle("Satellite images", "Satellite images", on => globe.setSatellite(on)), [overRow, over] = toggle(globe.overlayNames.filter(Boolean).join(" · ") || "Overlay", "", on => globe.setOverlays(on)), [cloudRow, clouds] = toggle("Clouds", "Clouds", on => globe.setClouds(on)), [recentRow, past] = toggle("Recent searches", "Recent searches", on => recent.set(on)); recentRow.hidden = !recent.usable;
	const [flatRow, flat] = toggle("Flat world map", "Equal Earth", on => { close(); void globe.setFlat(on); });   // 開いて平らになる所が見えるよう、画面を閉じる
	const notes = make("details", { className: "notes" }, make("summary", { textContent: t("Sources and notes") }), ...globe.overlayNotes.map(n => make("p", { dir: "auto" }, ...linked(n))));
	const front = make("button", { type: "button" }), far = make("button", { type: "button", textContent: t("Far side") }), faces = make("div", { className: "row" }, front, far);
	const shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") });
	button.title = `${t("Settings")} (Esc)`; button.ariaLabel = box.ariaLabel = t("Settings"); box.dir = rtl ? "rtl" : "ltr";
	list.replaceChildren(make("header", {}, make("h2", { textContent: t("Settings") }), shut), row("Date and time", "", zone, now), when, sunRow, figuresRow, satelliteRow, overRow, notes, flatRow, cloudRow, recentRow, faces);
	help.replaceChildren(make("summary", { textContent: t("Controls") }), make("dl", {}, ...(matchMedia("(pointer: coarse)").matches ? TOUCH : MOUSE).flatMap(([by, does]) => [make("dt", {}, ...by.flatMap((k, i) => [...i ? ["＋"] : [], make("kbd", { textContent: t(k) })])), make("dd", { textContent: t(does) })])));

	let editing = false, wait: ReturnType<typeof setTimeout> | undefined;
	const show = (): void => {
		button.classList.toggle("changed", !globe.live);   // 時刻を止めている間は、ボタンに印を付ける
		if (!box.open) return; const d = new Date(globe.time), { body } = globe;
		if (!editing) when.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
		zone.textContent = new Intl.DateTimeFormat(lang, { timeZoneName: "short" }).formatToParts(d).find(p => p.type === "timeZoneName")?.value ?? "";
		now.ariaPressed = String(globe.live); sun.checked = globe.light; figures.checked = globe.figures; satellite.checked = globe.satellite; over.checked = globe.overlays; clouds.checked = globe.clouds; flat.checked = globe.flat; past.checked = recent.on;
		sunRow.title = t(body === "moon" ? "Real sunlight + earthshine on/off (off = evenly lit everywhere)" : "Real sunlight on/off (off = evenly lit everywhere)");
		front.textContent = t(body === "moon" ? "Near side" : INNER.has(body) ? "Earth side" : "Day side"); sunRow.hidden = body === "sun"; faces.hidden = body === "sun" || body === "earth" && globe.view.zoom > 3.2; cloudRow.hidden = flatRow.hidden = body !== "earth"; overRow.hidden = !globe.overlayNames.length || body !== "earth"; notes.hidden = overRow.hidden || !globe.overlayNotes.length; satelliteRow.hidden = !pictures || body !== "earth";
	};
	const apply = (): void => { const v = new Date(when.value).getTime(); if (Number.isFinite(v) && v !== globe.time) globe.setTime(v); };
	const close = (): void => box.close(), open = (): void => { box.showModal(); show(); };
	when.onfocus = () => { editing = true; }; when.onblur = () => { editing = false; show(); };
	when.oninput = () => { clearTimeout(wait); wait = setTimeout(apply, 300); }; when.onchange = () => { clearTimeout(wait); apply(); };
	now.onclick = () => { editing = false; globe.setTime(null); }; front.onclick = () => void globe.showFace(); far.onclick = () => void globe.showFace(true);
	button.onclick = e => { e.stopPropagation(); open(); }; shut.onclick = close; box.onclose = () => { editing = false; if (!document.activeElement?.closest("input, textarea")) back(); };   // close は遅れて届く。もう検索の欄へ移っていたら、焦点を奪わない
	box.addEventListener("pointerdown", e => { const r = box.getBoundingClientRect(); if (e.target === box && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) close(); });   // 外を押しても閉じる
	// 検索の欄・出典・建物の札が開いている時の Esc は、先にそれを閉じる（閉じた側が preventDefault する）。開いている時の Esc は dialog が自分で閉じる
	addEventListener("keydown", e => { if (e.key === "Escape" && !e.defaultPrevented && !e.repeat && !e.isComposing && !box.open) { e.preventDefault(); open(); } });
	globe.on("sky", show); globe.on("body", show); setInterval(() => { if (box.open && globe.live && !document.hidden) show(); }, 30e3); show();
	return close;
}
