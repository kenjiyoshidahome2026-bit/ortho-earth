// 開いたファイルか重ねるデータの、押した地物の札：名前と属性の一覧。値はどれも外から来た字＝HTML として入れない。注釈の吹き出し（@pop・@tip）だけは、許した札だけを残した HTML で出す。
import { sanitizeHTML } from "geopbf/sanitize";
import { make } from "../kit/make.ts";
import { sayIn } from "../kit/say.ts";
import { STYLES } from "../src/looks.ts";
import type { Globe } from "../src/globe.ts";

const TITLES = ["name", "title", "名称", "名前", "label"],
	LOOKS = new Set<string>(STYLES);
/** 値 → 見せる字。空なら ""。KML の説明などの HTML は、字だけにする */
export function show(v: unknown): string {
	if (v === null || v === undefined) return "";
	if (typeof v === "object") return JSON.stringify(v);
	const s = String(v).trim();
	if (!/<\/?[a-z][^>]*>/i.test(s)) return s;
	const { body } = new DOMParser().parseFromString(
		s.replace(/<(br|\/p|\/tr|\/div|\/li|\/h\d)\b[^>]*>/gi, "\n$&").replace(/<\/t[dh]>/gi, " $&"),
		"text/html",
	);
	for (const e of body.querySelectorAll("script, style")) e.remove();
	return body
		.textContent!.replace(/[ \t]+/g, " ")
		.replace(/\s*\n\s*/g, "\n")
		.trim();
}
/** 題と、残りの属性。色の属性は絵に出ているので、__eid は編集の部品が付けた内部の番号なので、並べない */
export function rows(props: Record<string, unknown>): { title: string; rows: [string, string][] } {
	const all = Object.entries(props)
			.filter(([k]) => !LOOKS.has(k) && !k.startsWith("@") && k !== "__eid")
			.map(([k, v]): [string, string] => [k, show(v)])
			.filter(([, v]) => v),
		at = TITLES.map((t) => all.findIndex(([k]) => k.toLowerCase() === t)).find((i) => i >= 0) ?? -1;
	return { title: at < 0 ? "" : all[at][1], rows: all.filter((_, i) => i !== at) };
}
export function buildCard(box: HTMLElement, globe: Globe, lang: string): void {
	const t = sayIn(lang),
		title = make("b", {}),
		from = make("small", {}),
		list = make("dl", { tabIndex: 0 }),
		words = make("div", { className: "balloon", tabIndex: 0 }),
		into = make("button", { type: "button", className: "into", textContent: t("Enter the photo") }),
		close = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") });
	box.replaceChildren(title, from, into, words, list, close);
	close.onclick = () => globe.unpick();
	/** 開いている札の写真（drop/photos.ts が受け取る） */ let shot = -1;
	into.onclick = () => document.dispatchEvent(new CustomEvent("photo", { detail: shot }));
	addEventListener(
		"keydown",
		(e) => {
			if (e.key === "Escape" && !box.hidden && !e.defaultPrevented && !document.querySelector("dialog[open]")) {
				e.preventDefault();
				globe.unpick();
			}
		},
		true,
	); // 後から読まれるので、設定より先に聞く
	globe.on("feature", (f) => {
		box.hidden = !f;
		if (!f) return;
		const r = f.title ? { title: f.title, rows: rows(f.props).rows } : rows(f.props),
			file = f.from ?? (f.layer !== undefined ? `${globe.mercator?.name ?? ""} · ${f.layer}` : (globe.local?.name ?? ""));
		const pop = [f.props["@pop"], f.props["@tip"]].find((v) => typeof v === "string" && v.trim()),
			named = r.title || show(f.props["@text"]);
		const photo = String(f.props["@photo"] ?? ""),
			seen = photo.startsWith("data:image/") ? photo : "";
		shot = Number(f.props["@shot"] ?? -1);
		into.hidden = shot < 0;
		words.hidden = !pop && !seen;
		words.replaceChildren();
		if (pop) {
			const t = make("template", { innerHTML: sanitizeHTML(pop) });
			for (const i of t.content.querySelectorAll("img")) i.referrerPolicy = "no-referrer";
			words.append(t.content);
			words.scrollTop = 0;
		}
		if (seen) words.prepend(make("img", { src: seen, alt: r.title }));
		title.textContent = named || file;
		from.textContent = named ? file : pop || r.rows.length ? "" : t("No attributes");
		from.hidden = !from.textContent;
		list.hidden = !!pop || !r.rows.length;
		list.scrollTop = 0;
		list.replaceChildren(
			...r.rows.flatMap(([k, v]) => {
				const d = make("dd", {});
				if (/^https?:\/\/\S+$/.test(v))
					d.append(make("a", { href: v, target: "_blank", rel: "noopener noreferrer", textContent: v }));
				else d.textContent = v;
				return [make("dt", { textContent: k }), d];
			}),
		);
	});
}
