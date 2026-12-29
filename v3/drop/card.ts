// 開いたファイルか重ねるデータの、押した地物の札：名前と属性の一覧。値はどれも外から来た字＝HTML として入れない。
import { make } from "../app/hud.ts";
import { STYLES } from "../src/overlay.ts";
import type { Globe } from "../src/globe.ts";

const TITLES = ["name", "title", "名称", "名前", "label"], LOOKS = new Set<string>(STYLES);
/** 値 → 見せる字。空なら ""。KML の説明などの HTML は、字だけにする */
export function show(v: unknown): string {
	if (v === null || v === undefined) return ""; if (typeof v === "object") return JSON.stringify(v); const s = String(v).trim(); if (!/<\/?[a-z][^>]*>/i.test(s)) return s;
	const { body } = new DOMParser().parseFromString(s.replace(/<(br|\/p|\/tr|\/div|\/li|\/h\d)\b[^>]*>/gi, "\n$&").replace(/<\/t[dh]>/gi, " $&"), "text/html"); for (const e of body.querySelectorAll("script, style")) e.remove(); return body.textContent!.replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}
/** 題と、残りの属性。色の属性は、絵に出ているので並べない */
export function rows(props: Record<string, unknown>): { title: string; rows: [string, string][] } {
	const all = Object.entries(props).filter(([k]) => !LOOKS.has(k)).map(([k, v]): [string, string] => [k, show(v)]).filter(([, v]) => v), at = TITLES.map(t => all.findIndex(([k]) => k.toLowerCase() === t)).find(i => i >= 0) ?? -1;
	return { title: at < 0 ? "" : all[at][1], rows: all.filter((_, i) => i !== at) };
}
export function buildCard(box: HTMLElement, globe: Globe, lang: string): void {
	const title = make("b", {}), from = make("small", {}), list = make("dl", { tabIndex: 0 }), close = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: lang === "ja" ? "閉じる" : "Close" });
	box.replaceChildren(title, from, list, close); close.onclick = () => globe.unpick();
	addEventListener("keydown", e => { if (e.key === "Escape" && !box.hidden && !e.defaultPrevented && !document.querySelector("dialog[open]")) { e.preventDefault(); globe.unpick(); } });
	globe.on("feature", f => {
		box.hidden = !f; if (!f) return; const r = f.title ? { title: f.title, rows: rows(f.props).rows } : rows(f.props), file = f.from ?? (f.layer !== undefined ? `${globe.mercator?.name ?? ""} · ${f.layer}` : globe.local?.name ?? "");
		title.textContent = r.title || file; from.textContent = r.title ? file : r.rows.length ? "" : lang === "ja" ? "属性はありません" : "No attributes"; from.hidden = !from.textContent; list.hidden = !r.rows.length; list.scrollTop = 0;
		list.replaceChildren(...r.rows.flatMap(([k, v]) => { const d = make("dd", {}); if (/^https?:\/\/\S+$/.test(v)) d.append(make("a", { href: v, target: "_blank", rel: "noopener noreferrer", textContent: v })); else d.textContent = v; return [make("dt", { textContent: k }), d]; }));
	});
}
