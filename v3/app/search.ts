// 検索の欄：ボタンか / キーで開き、候補を選ぶとそこへ飛ぶ。探す中身は find.ts。
import type { Globe } from "../src/globe.ts";
import { fit } from "./find.ts";
import type { Finder, Hit } from "./find.ts";

export function buildSearch(button: HTMLElement, box: HTMLElement, globe: Globe, finder: Finder, words: Record<string, string>, back: () => void): void {
	const t = (s: string) => words[s] ?? s, input = document.createElement("input"), list = document.createElement("ul"), label = t("Search places and addresses");
	Object.assign(input, { type: "search", placeholder: label, ariaLabel: label, autocomplete: "off", spellcheck: false, enterKeyHint: "search" }); button.title = label + " (/)"; button.ariaLabel = label;
	list.id = "hits"; list.setAttribute("role", "listbox"); list.hidden = true; input.setAttribute("role", "combobox"); input.setAttribute("aria-controls", "hits"); input.ariaExpanded = "false"; box.replaceChildren(input, list);
	let hits: Hit[] = [], at = -1, asked = "", ask: AbortController | null = null, wait: ReturnType<typeof setTimeout> | undefined;
	const mark = (i: number): void => { at = i; [...list.querySelectorAll("[role=option]")].forEach((e, k) => { e.ariaSelected = String(k === i); if (k === i) e.scrollIntoView({ block: "nearest" }); }); if (i < 0) input.removeAttribute("aria-activedescendant"); else input.setAttribute("aria-activedescendant", "hit" + i); };
	const show = (h: Hit[], say = ""): void => {
		hits = h;
		list.replaceChildren(...h.map((x, i) => {
			const li = document.createElement("li"), note = document.createElement("small"); li.id = "hit" + i; li.setAttribute("role", "option"); note.textContent = x.note; li.append(x.title, note);
			li.onpointerdown = e => e.preventDefault(); li.onclick = () => go(x); return li;   // 欄から焦点を奪わない
		}), ...say || h.some(x => x.gsi) ? [Object.assign(document.createElement("li"), { className: "say", textContent: say || "国土地理院" })] : []);
		list.hidden = !list.childElementCount; input.ariaExpanded = String(!!h.length); mark(-1);
	};
	const close = (): void => { clearTimeout(wait); ask?.abort(); box.hidden = true; button.ariaExpanded = "false"; input.value = asked = ""; input.blur(); show([]); };
	const open = (): void => { box.hidden = false; button.ariaExpanded = "true"; input.focus(); };
	const look = async (): Promise<void> => {
		clearTimeout(wait); const q = input.value.trim(); if (q === asked) return; asked = q; ask?.abort(); if (!q) return show([]);
		const { signal } = ask = new AbortController();
		try { const h = await finder.find(q, signal); show(h, h.length ? "" : t("No results")); }
		catch { if (!signal.aborted) { asked = ""; show([], t("Search failed (please check your connection)")); } }
	};
	const go = (h: Hit): void => {
		close(); back(); if (h.body) return void globe.goTo(h.body);
		const v = h.box ? fit(h.box, innerWidth, innerHeight) : { lon: h.lon, lat: h.lat, zoom: h.zoom ?? 12 }; void globe.goTo("earth", { ...v, pitch: h.pitch ?? 0 });
	};
	button.onclick = e => { e.stopPropagation(); if (box.hidden) open(); else { close(); back(); } };
	// 変換中の字では探さない。変換を確定する Enter も、選んだことにしない
	input.addEventListener("input", e => { if ((e as InputEvent).isComposing) return; clearTimeout(wait); wait = setTimeout(look, 280); });
	input.addEventListener("compositionend", () => { clearTimeout(wait); wait = setTimeout(look, 0); });
	input.addEventListener("keydown", async e => {
		if (e.isComposing || e.keyCode === 229) return;
		if (e.key === "Enter") { e.preventDefault(); const q = input.value.trim(); await look(); if (input.value.trim() === q && asked === q && hits.length) go(hits[Math.max(0, at)]); }
		else if (e.key === "Escape") { e.preventDefault(); close(); back(); }
		else if (/^Arrow(Up|Down)$/.test(e.key) && hits.length) { e.preventDefault(); const n = hits.length; mark(e.key === "ArrowDown" ? (at + 1) % n : at < 1 ? n - 1 : at - 1); }
	});
	addEventListener("keydown", e => { if (e.key === "/" && !document.querySelector("dialog[open]") && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target as Element).closest?.("input, textarea, select")) { e.preventDefault(); open(); } });
	addEventListener("pointerdown", e => { if (!box.hidden && !box.contains(e.target as Node) && !button.contains(e.target as Node)) close(); }, true);
}
